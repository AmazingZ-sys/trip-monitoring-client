from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database
from farewatch.web import create_app
from farewatch.worker import SHANGHAI, Worker, demo_quote


NOW = datetime(2026, 12, 1, 8, 5, tzinfo=SHANGHAI)
STAMP = int(NOW.timestamp())
TODAY = NOW.date()
DAY = date(2026, 12, 15)
REFERENCE = {
    'price': '400.00',
    'source': '同程旅行',
    'url': 'https://m.ly.com/travel/flight/KMG-BJS?date=2026-12-15',
}


class CalendarWorkflowTests(TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db = Database(Path(directory) / 'test.db')
        self.db.add_dates([DAY.isoformat()], TODAY.isoformat(), 60)
        self.worker = Worker(self.db, time(8))
        self.worker.providers['rail'] = lambda day: demo_quote('rail', day)
        self.enterContext(patch('farewatch.worker.shanghai_now', return_value=NOW))
        self.enterContext(patch('farewatch.worker.timestamp', return_value=STAMP))

    def run_checks(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertTrue(self.worker.query_tick(pool))
            self.assertFalse(self.worker.query_tick(pool))

    def test_reference_stays_separate_from_verified_fare_and_appears_in_report(self):
        old_quote = demo_quote('flight', DAY)
        previous, _ = self.db.enqueue_run('manual', TODAY.isoformat(), STAMP - 60)
        for item in self.db.due_items(STAMP - 60, TODAY.isoformat()):
            self.db.save_observation(item, demo_quote(item['kind'], DAY), STAMP - 60, None)
        self.db.finish_run(previous, STAMP - 59, None)

        lookup_result = {'status': 'unconfigured', 'source': '', 'message': '请配置机票数据源', 'quote': None}
        with (
            patch('farewatch.worker.lookup_flight', return_value=lookup_result),
            patch.object(self.worker.calendar, 'lookup', return_value=REFERENCE) as calendar_lookup,
        ):
            self.run_checks()
        calendar_lookup.assert_called_once_with(DAY, today=TODAY)

        reopened = Database(self.db.path)
        client = create_app(reopened, self.worker).test_client()
        with patch('farewatch.web.shanghai_now', return_value=NOW):
            state = client.get('/api/state').json
        flight = state['dates'][0]['results']['flight']
        self.assertEqual(flight['status'], 'unconfigured')
        self.assertIsNone(flight['quote'])
        self.assertEqual(flight['reference'], REFERENCE)
        self.assertEqual(flight['stale']['quote'], old_quote['quote'])
        self.assertEqual(flight['stale']['checked_at'], STAMP - 60)

        report = state['notifications'][0]['body']
        self.assertIn('历史报价', report)
        self.assertIn('参考价', report)
        self.assertIn('400', report)
        self.assertIn(REFERENCE['url'], report)

    def test_verified_fare_skips_calendar(self):
        live_quote = demo_quote('flight', DAY)
        with (
            patch('farewatch.worker.lookup_flight', return_value=live_quote),
            patch.object(self.worker.calendar, 'lookup') as calendar_lookup,
        ):
            self.run_checks()
        calendar_lookup.assert_not_called()
        flight = self.db.state(TODAY.isoformat())['dates'][0]['results']['flight']
        self.assertEqual(flight['quote'], live_quote['quote'])
        self.assertNotIn('reference', flight)
