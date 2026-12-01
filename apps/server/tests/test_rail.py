from datetime import datetime, timedelta
import unittest
from unittest.mock import patch

from farewatch.providers import rail


def official_row(service="D940", **values):
    return {"queryLeftNewDTO": {
        "station_train_code": service,
        "from_station_name": "昆明南",
        "to_station_name": "北京西",
        "start_time": "16:18",
        "arrive_time": "06:10",
        "day_difference": "1",
        "controlled_train_flag": "0",
        "ze_num": "有",
        "ze_price": "08515",
        **values,
    }}


def official_response(*rows):
    return {"status": True, "data": list(rows)}


class RailTests(unittest.TestCase):
    def setUp(self):
        self.tomorrow = datetime.now(rail.SHANGHAI).date() + timedelta(days=1)
        env = patch.dict(rail.os.environ, {}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def test_prioritizes_cheapest_bookable_emu_sleeper(self):
        response = official_response(
            official_row("G308", ze_price="05000"),
            official_row("D942", srrb_price="09500", srrb_num="有"),
            official_row("D940", srrb_price="08700", srrb_num="2"),
            official_row("D954", srrb_price="05500", srrb_num="候补"),
            official_row("Z154", srrb_price="03700", srrb_num="3"),
        )
        with patch.object(rail, "_request_json", return_value=response) as request:
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["quote"]["service"], "D940")
        self.assertEqual(result["quote"]["seat"], "动卧")
        self.assertEqual(result["quote"]["total"], "870.00")
        self.assertEqual(result["quote"]["arrival_day_offset"], 1)
        self.assertEqual(request.call_args.args[1]["leftTicketDTO.ticket_type"], "1")

    def test_falls_back_to_available_seat_when_no_sleeper_remains(self):
        response = official_response(
            official_row("D940", srrb_price="08700", srrb_num="无"),
            official_row("G308", ze_price="13750"),
            official_row("Z154", ze_price="03000"),
        )
        with patch.object(rail, "_request_json", return_value=response):
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["quote"]["seat"], "二等座")
        self.assertEqual(result["quote"]["total"], "851.50")

    def test_available_sleeper_with_missing_price_is_not_silently_dropped(self):
        response = official_response(official_row("D940", srrb_num="有", srrb_price="--"))
        with patch.object(rail, "_request_json", return_value=response):
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["status"], "error")
        self.assertIsNone(result["quote"])
        self.assertIn("缺少可核验的票价", result["message"])

    def test_station_not_on_sale_and_waitlist_are_not_bookable(self):
        response = official_response(
            official_row("D940", canWebBuy="IS_TIME_NOT_BUY", srrb_num="有", srrb_price="08700"),
            official_row("G308", ze_num="候补"),
        )
        with patch.object(rail, "_request_json", return_value=response):
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["status"], "empty")
        self.assertIsNone(result["quote"])

    def test_departed_trains_are_excluded_on_travel_day(self):
        fixed_now = datetime(2026, 12, 4, 17, 0, tzinfo=rail.SHANGHAI)
        response = official_response(
            official_row("D940", srrb_num="有", srrb_price="08700"),
            official_row("D942", start_time="19:18", ze_price="09100"),
        )
        with patch.object(rail, "datetime") as clock, patch.object(rail, "_request_json", return_value=response):
            clock.now.return_value = fixed_now
            result = rail.lookup_rail(fixed_now.date())
        self.assertEqual(result["quote"]["service"], "D942")

    def test_waits_for_the_presale_window_without_network_access(self):
        fixed_now = datetime(2026, 12, 4, 12, 0, tzinfo=rail.SHANGHAI)
        with patch.object(rail, "datetime") as clock, patch.object(rail, "_request_json") as request:
            clock.now.return_value = fixed_now
            result = rail.lookup_rail(fixed_now.date() + timedelta(days=15))
        self.assertEqual(result["status"], "empty")
        self.assertIn("2026-12-05", result["message"])
        request.assert_not_called()

    def test_juhe_is_used_when_railway_returns_an_error(self):
        juhe = {"error_code": 0, "result": [{
            "train_no": "D940", "departure_station": "昆明南", "arrival_station": "北京西",
            "departure_time": "16:18", "arrival_time": "06:10", "duration": "13:52",
            "enable_booking": "Y", "prices": [
                {"seat_name": "动卧", "price": 870, "num": "有"},
                {"seat_name": "二等座", "price": 851.5, "num": "有"},
            ],
        }]}
        with (
            patch.dict(rail.os.environ, {"RAIL_JUHE_API_KEY": "test-key"}),
            patch.object(rail, "_request_json", side_effect=[{"status": False}, juhe]) as request,
        ):
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["source"], "聚合数据")
        self.assertEqual(result["quote"]["total"], "870.00")
        self.assertEqual(result["quote"]["arrival_day_offset"], 1)
        self.assertEqual(request.call_args.args[0], rail.JUHE_QUERY)
        self.assertTrue(request.call_args.kwargs["post"])

    def test_valid_railway_empty_result_does_not_call_juhe(self):
        with (
            patch.dict(rail.os.environ, {"RAIL_JUHE_API_KEY": "test-key"}),
            patch.object(rail, "_request_json", return_value=official_response()) as request,
        ):
            result = rail.lookup_rail(self.tomorrow)
        self.assertEqual(result["status"], "empty")
        self.assertEqual(result["source"], "铁路12306")
        request.assert_called_once()

    def test_no_source_is_reported_when_railway_is_disabled(self):
        with patch.dict(rail.os.environ, {"RAIL_12306_ENABLED": "false"}):
            self.assertEqual(rail.lookup_rail(self.tomorrow)["status"], "unconfigured")
