import os
import unittest
from datetime import date
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from farewatch.providers import flight


DAY = date(2027, 1, 18)


def google_offer(total, number, destination="PEK", departure_day=DAY.isoformat()):
    return {
        "price": total,
        "flights": [{
            "departure_airport": {"id": "KMG", "time": f"{departure_day} 11:10"},
            "arrival_airport": {"id": destination, "time": f"{departure_day} 14:25"},
            "flight_number": number,
            "airline": "测试航司",
        }],
    }


def google_response(best=(), others=(), currency="CNY"):
    return {
        "search_metadata": {"status": "Success"},
        "search_parameters": {"currency": currency},
        "best_flights": list(best),
        "other_flights": list(others),
    }


def air_china_fare(base, fuel_fee):
    return {
        "cabin_code": "5",
        "cabin_name": "经济舱",
        "price": base,
        "tax_amount": 50 + fuel_fee,
        "total_price": base + 50 + fuel_fee,
        "taxes": [
            {"code": "CN", "name": "机场建设费", "amount": 50},
            {"code": "YQ", "name": "燃油附加费", "amount": fuel_fee},
        ],
    }


def air_china_response(fares, destination="PEK", day=DAY.isoformat()):
    return {
        "code": 200,
        "data": {
            "date": day,
            "flights": [{
                "flight_no": "CA1234",
                "origin": {"code": "KMG", "time": "09:05"},
                "destination": {"code": destination, "time": "12:30"},
                "fares": fares,
            }],
        },
    }


def trip_com_offer(total, taxes, number, **overrides):
    return {
        "price": total,
        "taxes": taxes,
        "currency": "CNY",
        "seats_left": 4,
        "cabin": "Economy class",
        "departure": f"{DAY.isoformat()}T08:20:00",
        "arrival": f"{DAY.isoformat()}T12:20:00",
        "from": "KMG",
        "to": "PKX",
        "segments": [{"flight_number": number, "airline": "测试航司"}],
        **overrides,
    }


class FlightLookupTests(unittest.TestCase):
    def setUp(self):
        interval = patch.object(flight, "DAOYOU_INTERVAL", 0)
        interval.start()
        self.addCleanup(interval.stop)

    def test_unconfigured(self):
        with patch.dict(os.environ, {}, clear=True):
            result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "unconfigured")
        self.assertIsNone(result["quote"])

    def test_google_compares_both_groups_and_verifies_day_and_airports(self):
        payload = google_response(
            best=[google_offer(550, "MU1234"), google_offer(99, "ZZ001", "TSN")],
            others=[
                google_offer(470, "CA1234", "PKX"),
                google_offer(99, "ZZ002", "PKX", "2027-01-17"),
            ],
        )
        with patch.dict(os.environ, {"SERPAPI_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", return_value=payload) as request:
                result = flight.lookup_flight(DAY)
        _, params = request.call_args.args
        self.assertEqual(params["arrival_id"], "PEK,PKX")
        self.assertEqual(params["type"], 2)
        self.assertEqual(params["currency"], "CNY")
        self.assertEqual(params["no_cache"], "true")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["quote"]["total"], "470.00")
        self.assertIn("PKX", result["quote"]["to_station"])
        self.assertIn("CA1234", result["quote"]["service"])
        self.assertIsNone(result["quote"]["airport_fee"])
        self.assertIn("未提供完整费用明细", result["message"])
        query = parse_qs(urlsplit(result["quote"]["url"]).query)
        self.assertIn(DAY.isoformat(), query["q"][0])
        self.assertNotIn("api_key", query)

    def test_google_currency_must_be_cny(self):
        payload = google_response(others=[google_offer(470, "CA1234")], currency="USD")
        with patch.dict(os.environ, {"SERPAPI_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", return_value=payload):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "error")
        self.assertIsNone(result["quote"])
        self.assertIn("人民币", result["message"])

    def test_tripcom_uses_total_instead_of_adding_tax_twice(self):
        payload = {
            "date": DAY.isoformat(),
            "currency": "CNY",
            "cached": False,
            "flights": [
                trip_com_offer(460, 80, "CA0000", seats_left=0),
                trip_com_offer(450, 90, "CA0001", currency="USD"),
                trip_com_offer(430, 90, "CA0002", cabin="Business class"),
                trip_com_offer(490, 110, "CA1234"),
            ],
        }
        with patch.dict(os.environ, {"APISH_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", return_value=payload) as request:
                result = flight.lookup_flight(DAY)
        endpoint, params = request.call_args.args
        self.assertEqual(endpoint, flight.APISH_URL)
        self.assertEqual(params["fresh"], 1)
        self.assertEqual(params["to"], "BJS")
        self.assertNotIn("key", params)
        self.assertEqual(request.call_args.kwargs["headers"], {"x-api-key": "key"})
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["quote"]["total"], "490.00")
        self.assertEqual(result["quote"]["base"], "380.00")
        self.assertIsNone(result["quote"]["fuel_fee"])
        self.assertIn("CA1234", result["quote"]["service"])

    def test_tripcom_stale_response_falls_back_to_live_google_quote(self):
        payload = {"cached": True}
        google = google_response(others=[google_offer(510, "CA1234")])
        with patch.dict(os.environ, {"APISH_KEY": "key", "SERPAPI_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=[payload, google]):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["source"], "Google Flights（SerpApi）")
        self.assertIn("部分来源查询失败", result["message"])

    def test_partial_failure_uses_other_valid_source(self):
        def request(endpoint, params):
            if endpoint == flight.SERPAPI_URL:
                raise flight.FlightSourceError("连接失败")
            if params["arrival"] == "PKX":
                raise flight.FlightSourceError("接口限流")
            return air_china_response([air_china_fare(380, 40)])

        with patch.dict(os.environ, {"SERPAPI_KEY": "key", "DAOYOU_FLIGHT_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=request):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["quote"]["total"], "470.00")
        self.assertEqual(result["quote"]["base"], "380.00")
        self.assertEqual(result["quote"]["airport_fee"], "50.00")
        self.assertEqual(result["quote"]["fuel_fee"], "40.00")
        self.assertEqual(result["quote"]["other_fees"], "0.00")
        self.assertIn("部分来源查询失败", result["message"])
        self.assertIn("北京大兴", result["message"])

    def test_lowest_total_across_sources_with_breakdown_preferred_on_equal_total(self):
        def request(endpoint, params):
            if endpoint == flight.SERPAPI_URL:
                return google_response(others=[google_offer(510, "CZ9001", "PKX")])
            if params["arrival"] == "PKX":
                return air_china_response([air_china_fare(370, 100)], "PKX")
            return air_china_response([air_china_fare(400, 60)], "PEK")

        with patch.dict(os.environ, {"SERPAPI_KEY": "key", "DAOYOU_FLIGHT_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=request):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["quote"]["total"], "510.00")
        self.assertEqual(result["quote"]["base"], "400.00")
        self.assertIn("道友 API", result["source"])

    def test_disallows_bare_or_inconsistent_fares(self):
        bare = {"cabin_code": "5", "price": 300}
        inconsistent = {**air_china_fare(390, 20), "total_price": 390}
        with patch.dict(os.environ, {"DAOYOU_FLIGHT_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=[
                air_china_response([bare, inconsistent]),
                {"code": 404},
            ]):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "error")
        self.assertIsNone(result["quote"])

    def test_other_taxes_remain_in_total(self):
        fare = air_china_fare(400, 60)
        fare["taxes"].append({"code": "XT", "name": "其他税", "amount": 10})
        fare["tax_amount"] += 10
        fare["total_price"] += 10
        with patch.dict(os.environ, {"DAOYOU_FLIGHT_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=[air_china_response([fare]), {"code": 404}]):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["quote"]["total"], "520.00")
        self.assertEqual(result["quote"]["other_fees"], "10.00")
        self.assertIn("其他税费", result["message"])

    def test_successful_empty_sources_do_not_report_error(self):
        response = {**google_response(), "error": "Google hasn't returned any results for this query."}
        with patch.dict(os.environ, {"SERPAPI_KEY": "key", "DAOYOU_FLIGHT_KEY": "key"}, clear=True):
            with patch.object(flight, "_get_json", side_effect=[response, {"code": 404}, {"code": 404}]):
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "empty")
        self.assertIsNone(result["quote"])

    def test_http_error_does_not_emit_api_key_or_request_url(self):
        secret_url = "https://serpapi.com/search.json?api_key=secret"
        failure = flight.HTTPError(secret_url, 401, secret_url, None, None)
        with patch.dict(os.environ, {"SERPAPI_KEY": "secret"}, clear=True):
            with patch.object(flight, "build_opener") as build_opener:
                build_opener.return_value.open.side_effect = failure
                result = flight.lookup_flight(DAY)
        self.assertEqual(result["status"], "error")
        self.assertIn("401", result["message"])
        self.assertNotIn("secret", result["message"])


if __name__ == "__main__":
    unittest.main()
