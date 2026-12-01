from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import bridge
import tm_engine


class ScraperBridgeTests(unittest.TestCase):
    def test_parse_cookie_input_and_normalize_flight_prices(self):
        raw_state = tm_engine.parse_cookie_input('tongcheng', 'cnUser=u123; other=abc')
        self.assertEqual(len(raw_state['cookies']), 2)
        self.assertEqual(raw_state['cookies'][0]['domain'], '.ly.com')
        self.assertTrue(tm_engine.is_state_auth_valid('tongcheng', raw_state))

        arr_state = tm_engine.parse_cookie_input(
            'ctrip',
            json.dumps([
                {'name': 'cticket', 'value': 'xyz', 'domain': '.ctrip.com', 'expirationDate': 4102444800},
            ]),
        )
        self.assertTrue(tm_engine.is_state_auth_valid('ctrip', arr_state))

        playwright_state = tm_engine.parse_cookie_input(
            'fliggy_h5',
            json.dumps({
                'cookies': [{'name': 'unb', 'value': '10001', 'domain': '.taobao.com'}],
                'origins': [],
            }),
        )
        self.assertTrue(tm_engine.is_state_auth_valid('fliggy_h5', playwright_state))

        normalized = tm_engine.normalize_flight_prices(
            'tongcheng',
            [
                {
                    'platform': 'tongcheng',
                    'from_city': 'KMG',
                    'to_city': 'BJS',
                    'depart_date': '2027-01-18',
                    'price': 480,
                    'extra': json.dumps([
                        {'code': 'MU5701', 'name': '东航', 'depTime': '08:15', 'arrTime': '11:30', 'price': 480},
                        {'code': 'CA1402', 'name': '国航', 'depTime': '10:00', 'arrTime': '13:20', 'price': 520},
                    ]),
                },
            ],
            'KMG',
            'BJS',
            '2027-01-18',
        )
        self.assertEqual(len(normalized), 2)
        self.assertEqual(normalized[0]['channel'], 'tongcheng')
        self.assertEqual(normalized[0]['flight_no'], 'MU5701')
        self.assertEqual(normalized[0]['price'], '480.00')

    def test_health_watch_dates_and_local_offers(self):
        with TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'scraper.db'
            user_data_dir = Path(tmp) / 'user_data'
            now = int(datetime.now(timezone.utc).timestamp())
            with bridge._connect_db(db_path) as conn:
                conn.execute(
                    """
                    INSERT INTO scraped_offers (
                        travel_date, from_code, to_code, channel, channel_name,
                        price, tax_included, flight_no, airline, departure, arrival, cabin, url, fetched_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        '2027-01-18', 'KMG', 'PKX', 'ctrip', '携程',
                        '430.00', 0, 'MU5701', '东方航空', '08:15', '11:30', '经济舱',
                        'https://flights.ctrip.com/online/list/oneway-kmg-bjs', now,
                    ),
                )
                conn.commit()

            with patch.dict(
                bridge.os.environ,
                {
                    'SCRAPER_DB_PATH': str(db_path),
                    'USER_DATA_DIR': str(user_data_dir),
                },
            ):
                code, health = bridge.dispatch_request('GET', '/healthz')
                self.assertEqual(code, 200)
                self.assertEqual(health['status'], 'ok')
                self.assertEqual(health['engine'], 'dengmeiluan/ticket-monitoring')

                body = json.dumps({'dates': ['2027-01-18'], 'from': 'KMG', 'to': 'BJS'}).encode('utf-8')
                code, watch_res = bridge.dispatch_request('POST', '/api/watch-dates', raw_body=body)
                self.assertEqual(code, 200)
                self.assertEqual(watch_res['count'], 1)

                code, status_res = bridge.dispatch_request('GET', '/api/status')
                self.assertEqual(code, 200)
                self.assertEqual(status_res['watched_routes'], 1)
                self.assertEqual(status_res['cached_offers'], 1)

                code, flights_res = bridge.dispatch_request('GET', '/api/flights?from=KMG&to=BJS&date=2027-01-18')
                self.assertEqual(code, 200)
                self.assertTrue(flights_res['ok'])
                self.assertEqual(len(flights_res['offers']), 1)
                self.assertEqual(flights_res['offers'][0]['price'], '430.00')
                self.assertFalse(flights_res['offers'][0]['tax_included'])

    def test_ota_management_and_live_scrape(self):
        with TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'scraper.db'
            user_data_dir = Path(tmp) / 'user_data'
            scraped_mock = [
                {
                    'channel': 'fliggy',
                    'channel_name': '飞猪',
                    'price': '520.00',
                    'tax_included': False,
                    'flight_no': 'MU5101',
                    'airline': '东方航空',
                    'from_code': 'SHA',
                    'to_code': 'PEK',
                    'departure': '09:00',
                    'arrival': '11:20',
                    'url': 'https://www.fliggy.com/',
                }
            ]
            with patch.dict(
                bridge.os.environ,
                {
                    'SCRAPER_DB_PATH': str(db_path),
                    'USER_DATA_DIR': str(user_data_dir),
                },
            ):
                code, ota_status = bridge.dispatch_request('GET', '/api/ota/status')
                self.assertEqual(code, 200)
                self.assertEqual(ota_status['engine'], 'dengmeiluan/ticket-monitoring')
                self.assertEqual([p['id'] for p in ota_status['platforms']], ['ctrip', 'fliggy', 'tongcheng', 'tuniu'])

                code, updated = bridge.dispatch_request(
                    'PUT',
                    '/api/ota/platforms',
                    raw_body=json.dumps({
                        'enabled_platforms': {'tuniu': False},
                        'proxy': 'http://127.0.0.1:7890',
                    }).encode('utf-8'),
                )
                self.assertEqual(code, 200)
                self.assertEqual(updated['proxy'], 'http://127.0.0.1:7890')
                tuniu = next(p for p in updated['platforms'] if p['id'] == 'tuniu')
                self.assertFalse(tuniu['enabled'])

                code, imported = bridge.dispatch_request(
                    'POST',
                    '/api/ota/session/import',
                    raw_body=json.dumps({'slot': 'tongcheng', 'raw': 'cnUser=test_uid; sid=1'}).encode('utf-8'),
                )
                self.assertEqual(code, 200)
                self.assertTrue(imported['auth_valid'])
                tc = next(p for p in imported['status']['platforms'] if p['id'] == 'tongcheng')
                self.assertEqual(tc['login_state'], 'logged_in')

                code, exported = bridge.dispatch_request(
                    'POST',
                    '/api/ota/session/export',
                    raw_body=json.dumps({'slot': 'tongcheng'}).encode('utf-8'),
                )
                self.assertEqual(code, 200)
                self.assertEqual(len(exported['state']['cookies']), 2)

                code, cleared = bridge.dispatch_request(
                    'POST',
                    '/api/ota/session/clear',
                    raw_body=json.dumps({'slot': 'tongcheng'}).encode('utf-8'),
                )
                self.assertEqual(code, 200)
                tc_after = next(p for p in cleared['status']['platforms'] if p['id'] == 'tongcheng')
                self.assertEqual(tc_after['login_state'], 'not_logged_in')

                engine = tm_engine.get_engine()
                with patch.object(
                    engine,
                    'scrape_route',
                    return_value={'ok': True, 'offers': scraped_mock, 'status': ota_status},
                ) as scrape_mock:
                    code, flights_res = bridge.dispatch_request(
                        'GET',
                        '/api/flights?from=SHA&to=BJS&date=2027-02-01&from_airports=SHA,PVG&to_airports=PEK,PKX',
                    )
                self.assertEqual(code, 200)
                scrape_mock.assert_called_once_with('SHA', 'BJS', '2027-02-01')
                self.assertEqual(len(flights_res['offers']), 1)
                self.assertEqual(flights_res['offers'][0]['channel'], 'fliggy')

                with patch.object(
                    engine,
                    'scrape_route',
                    return_value={'ok': True, 'offers': scraped_mock, 'status': ota_status},
                ):
                    code, test_res = bridge.dispatch_request(
                        'POST',
                        '/api/ota/test-scrape',
                        raw_body=json.dumps({'from': 'SHA', 'to': 'BJS', 'date': '2027-02-02'}).encode('utf-8'),
                    )
                self.assertEqual(code, 200)
                self.assertTrue(test_res['ok'])
                self.assertEqual(len(test_res['offers']), 1)


if __name__ == '__main__':
    unittest.main()
