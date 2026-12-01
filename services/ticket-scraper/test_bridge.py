from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import bridge


class ScraperBridgeTests(unittest.TestCase):
    def test_health_watch_dates_and_local_offers(self):
        with TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'scraper.db'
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

            old_db = bridge.os.environ.get('SCRAPER_DB_PATH')
            bridge.os.environ['SCRAPER_DB_PATH'] = str(db_path)
            try:
                code, health = bridge.dispatch_request('GET', '/healthz')
                self.assertEqual(code, 200)
                self.assertEqual(health['status'], 'ok')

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
            finally:
                if old_db is None:
                    bridge.os.environ.pop('SCRAPER_DB_PATH', None)
                else:
                    bridge.os.environ['SCRAPER_DB_PATH'] = old_db

    def test_post_offers_and_electron_scraper_fallback(self):
        with TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'scraper.db'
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
                    'url': 'https://sjipiao.fliggy.com/',
                }
            ]
            with patch.dict(
                bridge.os.environ,
                {
                    'SCRAPER_DB_PATH': str(db_path),
                    'ELECTRON_SCRAPER_URL': 'http://127.0.0.1:49999',
                    'ELECTRON_SCRAPER_TOKEN': 'tok',
                },
            ):
                with patch.object(bridge, 'trigger_electron_scrape', return_value=scraped_mock) as trigger:
                    code, flights_res = bridge.dispatch_request(
                        'GET',
                        '/api/flights?from=SHA&to=BJS&date=2027-02-01&from_name=上海&to_name=北京&from_airports=SHA,PVG&to_airports=PEK,PKX',
                    )
                self.assertEqual(code, 200)
                trigger.assert_called_once()
                self.assertEqual(len(flights_res['offers']), 1)
                self.assertEqual(flights_res['offers'][0]['channel'], 'fliggy')

                post_body = json.dumps({
                    'from': 'SHA',
                    'to': 'BJS',
                    'date': '2027-02-01',
                    'from_airports': ['SHA', 'PVG'],
                    'to_airports': ['PEK', 'PKX'],
                    'offers': [{
                        'channel': 'qunar',
                        'channel_name': '去哪儿',
                        'price': '499.00',
                        'tax_included': False,
                        'flight_no': 'CA1502',
                        'from_code': 'PVG',
                        'to_code': 'PKX',
                    }],
                }).encode('utf-8')
                code, post_res = bridge.dispatch_request('POST', '/api/offers', raw_body=post_body)
                self.assertEqual(code, 200)
                self.assertEqual(post_res['saved'], 1)

                code, cached_res = bridge.dispatch_request(
                    'GET',
                    '/api/flights?from=SHA&to=BJS&date=2027-02-01&from_airports=SHA,PVG&to_airports=PEK,PKX',
                )
                self.assertEqual(code, 200)
                self.assertEqual([o['channel'] for o in cached_res['offers']], ['qunar', 'fliggy'])


if __name__ == '__main__':
    unittest.main()
