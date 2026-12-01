from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database, SCHEMA
from farewatch.notify import CHANNEL_ORDER, NotificationError
from farewatch.web import create_app
from farewatch.worker import SHANGHAI, Worker, demo_quote


NOW = datetime(2026, 11, 30, 8, 5, tzinfo=SHANGHAI)
STAMP = int(NOW.timestamp())
TODAY = NOW.date().isoformat()
DAYS = ['2026-12-04', '2026-12-06']
API_HEADERS = {'X-Farewatch': '1'}


class WorkflowTests(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Database(Path(directory.name) / 'test.db')
        for path, value in (('farewatch.worker.shanghai_now', NOW), ('farewatch.worker.timestamp', STAMP),
                            ('farewatch.web.shanghai_now', NOW), ('farewatch.web.time', STAMP)):
            context = patch(path, return_value=value)
            context.start()
            self.addCleanup(context.stop)
        self.worker = Worker(self.db, time(8), demo=True)

    def drain_checks(self, worker):
        with ThreadPoolExecutor(max_workers=2) as pool:
            for _ in range(8):
                if not worker.query_tick(pool):
                    return
        self.fail('query worker did not finish its due tasks')

    def test_multiple_dates_daily_report_and_restart(self):
        client = create_app(self.db, self.worker).test_client()
        response = client.post('/api/dates', json={'dates': [*DAYS, DAYS[0]]}, headers=API_HEADERS)
        self.assertEqual(response.status_code, 201)
        self.drain_checks(self.worker)
        self.assertTrue(self.worker.push_tick())
        self.assertFalse(self.worker.push_tick())

        restarted = Worker(Database(self.db.path), time(8), demo=True)
        self.drain_checks(restarted)
        state = client.get('/api/state').json
        self.assertEqual([day['date'] for day in state['dates']], DAYS)
        self.assertEqual(state['run']['count'], 4)
        self.assertEqual(state['run']['finished'], 4)
        self.assertEqual(len(state['notifications']), 1)
        notice = state['notifications'][0]
        self.assertEqual(notice['status'], 'local')
        self.assertIn('动卧', notice['body'])
        self.assertIn('机建 ¥50', notice['body'])
        self.assertTrue(all(day in notice['body'] for day in DAYS))

    def test_failed_quote_exposes_stale_price_and_schedules_retry(self):
        self.db.add_dates(DAYS[:1], TODAY, 60)
        self.drain_checks(self.worker)
        self.worker.demo = False

        def failed_lookup(_date):
            return {'status': 'error', 'message': '供应方超时', 'source': 'test', 'quote': None}

        self.worker.providers['flight'] = failed_lookup
        self.worker.providers['rail'] = lambda day: demo_quote('rail', day)
        run_id, status = self.db.enqueue_run('manual', TODAY, STAMP + 10)
        self.assertEqual(status, 'queued')
        with patch('farewatch.worker.timestamp', return_value=STAMP + 10), patch(
            'farewatch.worker.shanghai_now', return_value=datetime.fromtimestamp(STAMP + 10, SHANGHAI)
        ):
            self.drain_checks(self.worker)
        state = self.db.state(TODAY)
        flight = state['dates'][0]['results']['flight']
        self.assertEqual(flight['status'], 'error')
        self.assertEqual(flight['stale']['checked_at'], STAMP)
        self.assertEqual(state['run']['next_at'], STAMP + 310)
        self.assertEqual(self.db.enqueue_run('manual', TODAY, STAMP + 11), (run_id, 'active'))

    def test_incomplete_provider_payload_becomes_a_query_error(self):
        self.db.add_dates(DAYS[:1], TODAY, 60)
        self.worker.demo = False
        self.worker.providers['flight'] = lambda _day: {
            'status': 'ok', 'source': 'test', 'message': '', 'quote': {'total': '500'},
        }
        self.worker.providers['rail'] = lambda day: demo_quote('rail', day)
        with self.assertLogs('farewatch.worker', level='WARNING'):
            self.drain_checks(self.worker)
        result = self.db.state(TODAY)['dates'][0]['results']['flight']
        self.assertEqual(result['status'], 'error')
        self.assertIsNone(result['quote'])

    @patch('farewatch.worker.configured_channels', return_value=['feishu'])
    @patch('farewatch.worker.send_notification')
    def test_notification_retry_preserves_event_identity(self, send, _channels):
        self.assertTrue(self.db.enqueue_test(STAMP))
        self.assertFalse(self.db.enqueue_test(STAMP + 1))
        send.side_effect = [NotificationError('临时错误', retryable=True), 'feishu']
        self.assertTrue(self.worker.push_tick())
        waiting = self.db.state(TODAY)['notifications'][0]
        self.assertEqual(waiting['status'], 'retrying')
        self.assertEqual(waiting['next_at'], STAMP + 60)
        self.assertFalse(self.worker.push_tick())
        with patch('farewatch.worker.timestamp', return_value=STAMP + 60):
            self.assertTrue(self.worker.push_tick())
        sent = self.db.state(TODAY)['notifications'][0]
        self.assertEqual(sent['status'], 'sent')
        self.assertEqual(sent['attempts'], 2)
        self.assertEqual(send.call_args_list[0], send.call_args_list[1])

    @patch('farewatch.worker.configured_channels', return_value=['webhook'])
    @patch('farewatch.worker.send_notification')
    def test_unexpected_delivery_error_does_not_block_other_events(self, send, _channels):
        self.worker.demo = False
        self.assertTrue(self.db.enqueue_test(STAMP - 40))
        self.assertTrue(self.db.enqueue_test(STAMP))
        send.side_effect = [ValueError('credential from malformed response'), 'webhook']
        with self.assertLogs('farewatch.worker', level='ERROR'):
            self.assertTrue(self.worker.push_tick())
        self.assertTrue(self.worker.push_tick())
        sent, waiting = self.db.state(TODAY)['notifications']
        self.assertEqual(sent['status'], 'sent')
        self.assertEqual(waiting['status'], 'retrying')
        self.assertEqual(waiting['detail'], '推送渠道暂时异常')

    def test_password_and_input_validation(self):
        client = create_app(self.db, self.worker, password='本地测试').test_client()
        self.assertEqual(client.get('/', headers={'Host': 'other.example'}).status_code, 400)
        self.assertEqual(client.get('/api/state').status_code, 401)
        self.assertEqual(client.get('/api/notify/settings').status_code, 401)
        self.assertEqual(client.post('/api/login', json={'password': '本地测试'}).status_code, 403)
        self.assertEqual(client.post('/api/login', json={'password': '本地测试'}, headers=API_HEADERS).status_code, 200)
        self.assertEqual(client.post('/api/dates', json={'dates': ['2026-02-30']}, headers=API_HEADERS).status_code, 400)
        self.assertEqual(client.post('/api/dates', json={'dates': ['2026-11-29']}, headers=API_HEADERS).status_code, 400)
        self.assertEqual(client.post('/api/dates', json={'dates': DAYS}, headers=API_HEADERS).status_code, 201)
        self.assertEqual(client.delete(f'/api/dates/{DAYS[1]}', headers=API_HEADERS).status_code, 200)
        self.assertEqual([day['date'] for day in client.get('/api/state').json['dates']], DAYS[:1])

    @patch.dict(os.environ, {'FEISHU_WEBHOOK_URL': 'https://open.feishu.cn/open-apis/bot/v2/hook/env-example'}, clear=True)
    @patch('farewatch.worker.send_notification', return_value='telegram')
    def test_push_secrets_persist_masked_and_selected_test_bypasses_daily_order(self, send):
        token = '123456789:FAKE_TOKEN_1234567890123456789012345678901234'
        order = ['telegram', *[name for name in CHANNEL_ORDER if name != 'telegram']]
        client = create_app(self.db, self.worker).test_client()
        initial = client.get('/api/notify/settings').json
        self.assertEqual(initial['channels']['feishu']['fields']['webhook_url'], {'set': True, 'value': ''})
        payload = {'order': order, 'channels': {'telegram': {'enabled': False, 'fields': {'bot_token': token, 'chat_id': '-12345'}}}}
        self.assertEqual(client.put('/api/notify/settings', json=payload).status_code, 403)
        saved = client.put('/api/notify/settings', json=payload, headers=API_HEADERS)
        self.assertEqual(saved.status_code, 200)
        self.assertNotIn(token, saved.get_data(as_text=True))
        self.assertNotIn('env-example', saved.get_data(as_text=True))
        self.assertEqual(saved.json['order'], order)
        self.assertEqual(saved.json['channels']['telegram']['fields']['chat_id']['value'], '-12345')
        self.assertEqual(saved.json['channels']['telegram']['fields']['bot_token'], {'set': True, 'value': ''})
        self.assertEqual(client.get('/api/state').json['channels'], ['feishu'])

        reopened = Database(self.db.path)
        self.assertEqual(reopened.get_push_settings()['channels']['telegram']['bot_token'], token)
        self.assertEqual(client.post('/api/notify/test', json={'channel': 'telegram'}, headers=API_HEADERS).status_code, 202)
        self.assertTrue(self.worker.push_tick())
        self.assertEqual(send.call_args.kwargs['channel'], 'telegram')
        self.assertEqual(client.get('/api/state').json['notifications'][0]['target_channel'], 'telegram')

        payload['channels']['telegram']['fields'] = {}
        kept = client.put('/api/notify/settings', json=payload, headers=API_HEADERS)
        self.assertTrue(kept.json['channels']['telegram']['fields']['bot_token']['set'])
        payload['channels']['telegram']['fields'] = {'bot_token': ''}
        cleared = client.put('/api/notify/settings', json=payload, headers=API_HEADERS)
        self.assertFalse(cleared.json['channels']['telegram']['fields']['bot_token']['set'])
        self.assertEqual(client.post('/api/notify/test', json={'channel': 'telegram'}, headers=API_HEADERS).status_code, 400)

    def test_push_settings_reject_invalid_order_and_relay_url(self):
        client = create_app(self.db, self.worker).test_client()
        invalid = {'order': [None] * len(CHANNEL_ORDER), 'channels': {}}
        self.assertEqual(client.put('/api/notify/settings', json=invalid, headers=API_HEADERS).status_code, 400)
        for url in ('http://example.com', 'https://example.com?', 'https://example.com#'):
            invalid = {'order': list(CHANNEL_ORDER), 'channels': {'telegram': {'enabled': True, 'fields': {'api_base_url': url}}}}
            self.assertEqual(client.put('/api/notify/settings', json=invalid, headers=API_HEADERS).status_code, 400)
        self.assertIsNone(self.db.get_push_settings())

    def test_migrates_legacy_notification_rows_without_resetting_database(self):
        legacy = self.db.path.with_name('legacy.db')
        with sqlite3.connect(legacy) as conn:
            conn.executescript(SCHEMA.replace(',\n    target_channel TEXT', ''))
            conn.execute('INSERT INTO notifications (id, title, body, created_at, next_at) VALUES (?, ?, ?, ?, ?)',
                         ('legacy-id', '已有日报', '日报内容', STAMP, STAMP))
        migrated = Database(legacy)
        notice = migrated.due_notification(STAMP)
        self.assertEqual(notice['id'], 'legacy-id')
        self.assertIsNone(notice['target_channel'])
