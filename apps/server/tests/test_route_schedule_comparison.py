from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database
from farewatch.providers import flight, rail, ticket_monitor
from farewatch.web import create_app
from farewatch.worker import SHANGHAI, Worker, daily_report, demo_quote


NOW = datetime(2026, 12, 1, 9, 15, tzinfo=SHANGHAI)
STAMP = int(NOW.timestamp())
TODAY = NOW.date().isoformat()
DAY = date(2026, 12, 10)
API_HEADERS = {'X-Farewatch': '1'}


class RouteScheduleAndComparisonTests(TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db = Database(Path(directory) / 'test.db')
        self.worker = Worker(self.db, time(8), demo=False)
        self.enterContext(patch('farewatch.worker.shanghai_now', return_value=NOW))
        self.enterContext(patch('farewatch.worker.timestamp', return_value=STAMP))
        self.enterContext(patch('farewatch.web.shanghai_now', return_value=NOW))
        self.enterContext(patch('farewatch.web.time', return_value=STAMP))

    def test_custom_route_updates_providers_and_clears_old_observations(self):
        client = create_app(self.db, self.worker).test_client()
        self.db.add_dates([DAY.isoformat()], TODAY, 60)
        run_id, _ = self.db.enqueue_run('manual', TODAY, STAMP)
        for item in self.db.due_items(STAMP, TODAY):
            self.db.save_observation(item, demo_quote(item['kind'], DAY), STAMP, None)
        self.db.finish_run(run_id, STAMP + 1, None)

        initial = client.get('/api/route').json
        self.assertEqual(initial['route']['from_code'], 'KMG')
        self.assertEqual(initial['route']['to_code'], 'BJS')
        self.assertGreater(len(initial['cities']), 20)

        res = client.put('/api/route', json={'from_code': 'SHA', 'to_code': 'CTU'}, headers=API_HEADERS)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json['cleared_cache'])
        self.assertEqual(res.json['route']['from_name'], '上海')
        self.assertEqual(res.json['route']['to_name'], '成都')
        self.assertEqual(res.json['route']['from_rail_code'], 'SHH')
        self.assertEqual(res.json['route']['to_rail_code'], 'CDW')

        state = client.get('/api/state').json
        self.assertEqual(state['route']['from_code'], 'SHA')
        self.assertEqual(state['dates'][0]['results'], {})

        with patch.object(rail, '_railway_trains', return_value=iter([])) as rail_mock:
            rail.lookup_rail(DAY, keys={}, route=res.json['route'])
        rail_mock.assert_called_once()

    def test_custom_schedule_controls_daily_and_manual_notifications(self):
        client = create_app(self.db, self.worker).test_client()
        bad = client.put('/api/schedule', json={'check_at': '25:99'}, headers=API_HEADERS)
        self.assertEqual(bad.status_code, 400)

        updated = client.put(
            '/api/schedule',
            json={'check_at': '09:00', 'daily_enabled': True, 'notify_on_manual': True},
            headers=API_HEADERS,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json['check_at'], '09:00')
        self.assertTrue(updated.json['notify_on_manual'])

        self.db.add_dates([DAY.isoformat()], TODAY, 60)
        self.worker.demo = True
        run_id, status = self.db.enqueue_run('manual', TODAY, STAMP)
        self.assertEqual(status, 'queued')
        with ThreadPoolExecutor(max_workers=2) as pool:
            for _ in range(5):
                if not self.worker.query_tick(pool):
                    break
        notices = client.get('/api/state').json['notifications']
        self.assertGreaterEqual(len(notices), 1)
        self.assertIn('多平台比价', notices[0]['body'])

    def test_multi_platform_comparisons_and_report_formatting(self):
        bridge_payload = {
            'ok': True,
            'offers': [
                {
                    'channel': 'ctrip',
                    'channel_name': '携程',
                    'price': '480.00',
                    'tax_included': False,
                    'flight_no': 'MU5701',
                    'airline': '东航',
                    'from_code': 'KMG',
                    'to_code': 'PKX',
                    'departure': '08:15',
                    'arrival': '11:30',
                },
                {
                    'channel': 'qunar',
                    'channel_name': '去哪儿',
                    'price': '465.00',
                    'tax_included': False,
                    'flight_no': 'CA1402',
                    'airline': '国航',
                    'from_code': 'KMG',
                    'to_code': 'PEK',
                    'departure': '10:00',
                    'arrival': '13:20',
                },
                {
                    'channel': 'fliggy',
                    'channel_name': '飞猪',
                    'price': '540.00',
                    'tax_included': True,
                    'flight_no': 'CZ6162',
                    'airline': '南航',
                    'from_code': 'KMG',
                    'to_code': 'PKX',
                    'departure': '14:10',
                    'arrival': '17:25',
                },
            ],
        }
        keys = {
            'ticket_monitor_url': 'http://127.0.0.1:8766',
            'ticket_monitor_token': '',
            'ticket_monitor_estimate_tax': False,
            'ticket_monitor_airport_fee': '50',
            'ticket_monitor_fuel_fee': '20',
        }
        with patch.object(ticket_monitor, '_request_json', return_value=bridge_payload):
            result = flight.lookup_flight(DAY, keys=keys)

        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['quote']['total'], '540.00')
        self.assertEqual([c['channel'] for c in result['comparisons']], ['qunar', 'ctrip', 'fliggy'])

        title, body = daily_report(
            TODAY,
            [{'date': DAY.isoformat(), 'results': {'flight': result, 'rail': demo_quote('rail', DAY)}}],
        )
        self.assertIn('昆明 → 北京', title)
        self.assertIn('多平台比价：', body)
        self.assertIn('去哪儿 ¥465.00(裸价', body)
        self.assertIn('携程 ¥480.00(裸价', body)
        self.assertIn('飞猪 ¥540.00(含税', body)
