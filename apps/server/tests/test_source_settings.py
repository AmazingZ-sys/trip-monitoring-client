from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database
from farewatch.providers import flight, rail
from farewatch.web import create_app
from farewatch.worker import SHANGHAI, Worker


API = '/api/source-settings'
API_HEADERS = {'X-Farewatch': '1'}
NOW = datetime(2026, 12, 1, 7, 0, tzinfo=SHANGHAI)
STAMP = int(NOW.timestamp())
DAY = '2026-12-03'


class SourceSettingsTests(TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db = Database(Path(directory) / 'test.db')
        self.worker = Worker(self.db, time(8))
        self.client = create_app(self.db, self.worker).test_client()
        self.enterContext(patch.dict('os.environ', {}, clear=True))

    def save(self, changes):
        return self.client.put(API, json={'sources': changes}, headers=API_HEADERS)

    def test_uses_admin_session_and_write_header(self):
        client = create_app(self.db, self.worker, password='local-admin').test_client()
        payload = {'sources': {'serpapi': 'serp-auth-test'}}
        self.assertEqual(client.get(API).status_code, 401)
        self.assertEqual(client.put(API, json=payload, headers=API_HEADERS).status_code, 401)
        self.assertEqual(client.post('/api/login', json={'password': 'local-admin'}, headers=API_HEADERS).status_code, 200)
        self.assertEqual(client.get(API).status_code, 200)
        self.assertEqual(client.put(API, json=payload).status_code, 403)
        self.assertFalse(client.get(API).json['sources']['serpapi']['configured'])

    def test_persists_partial_changes_and_never_returns_keys(self):
        environment = {'APISH_KEY': 'ash-from-env', 'SERPAPI_KEY': 'serp-from-env'}
        with patch.dict('os.environ', environment):
            initial = self.client.get(API)
            self.assertEqual(initial.json, {'sources': {
                'apish': {'configured': True, 'origin': 'environment'},
                'serpapi': {'configured': True, 'origin': 'environment'},
                'daoyou': {'configured': False, 'origin': None},
                'rail_juhe': {'configured': False, 'origin': None},
            }})
            self.assertEqual(initial.headers['Cache-Control'], 'no-store')

            saved = self.save({'apish': 'ash-from-admin', 'rail_juhe': 'rail-from-admin'})
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(saved.json['sources']['apish'], {'configured': True, 'origin': 'saved'})
            self.assertEqual(saved.json['sources']['rail_juhe'], {'configured': True, 'origin': 'saved'})
            self.assertEqual(saved.json['sources']['serpapi'], {'configured': True, 'origin': 'environment'})

            cleared = self.save({'serpapi': ''})
            self.assertEqual(cleared.status_code, 200)
            self.assertEqual(cleared.json['sources']['serpapi'], {'configured': False, 'origin': None})
            self.assertEqual(cleared.json['sources']['apish'], saved.json['sources']['apish'])
            self.assertEqual(cleared.json['sources']['rail_juhe'], saved.json['sources']['rail_juhe'])

            reopened = Database(self.db.path)
            client = create_app(reopened, Worker(reopened, time(8))).test_client()
            restored = client.get(API)
            self.assertEqual(restored.json, cleared.json)
            for response in (initial, saved, cleared, restored, client.get('/api/state')):
                for key in (*environment.values(), 'ash-from-admin', 'rail-from-admin'):
                    self.assertNotIn(key, response.get_data(as_text=True))

    def test_invalid_updates_are_atomic(self):
        for changes in (
            {'apish': 'ash-valid', 'unknown': 'unknown-key'},
            {'apish': 'ash-valid', 'serpapi': None},
            {'apish': 'ash-valid', 'serpapi': 'bad\nkey'},
            {'apish': 'ash-valid', 'serpapi': 'bad key'},
            {'apish': 'ash-valid', 'serpapi': '\u007f'},
        ):
            with self.subTest(changes=changes):
                result = self.save(changes)
                self.assertEqual(result.status_code, 400)
                self.assertNotIn('ash-valid', result.get_data(as_text=True))
                self.assertFalse(self.client.get(API).json['sources']['apish']['configured'])
        self.assertEqual(self.client.put(API, json={'sources': []}, headers=API_HEADERS).status_code, 400)

    def test_next_lookup_uses_updated_keys_and_keeps_12306_primary(self):
        def rail_response(endpoint, _params, **_kwargs):
            if endpoint == rail.RAILWAY_PRICES:
                return {'status': False}
            return {'error_code': 0, 'result': []}

        with (
            patch.dict('os.environ', {'SERPAPI_KEY': 'serp-from-env', 'RAIL_JUHE_API_KEY': 'rail-from-env'}),
            patch('farewatch.web.shanghai_now', return_value=NOW),
            patch('farewatch.worker.shanghai_now', return_value=NOW),
            patch('farewatch.worker.timestamp', return_value=STAMP),
            patch.object(rail, 'datetime') as rail_clock,
            patch.object(rail, '_request_json', side_effect=rail_response) as rail_request,
            patch.object(flight, '_get_json', return_value={
                'search_metadata': {'status': 'Success'}, 'search_parameters': {'currency': 'CNY'},
            }) as flight_request,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            rail_clock.now.return_value = NOW
            self.assertEqual(self.client.post('/api/dates', json={'dates': [DAY]}, headers=API_HEADERS).status_code, 201)
            self.assertEqual(self.save({'serpapi': 'serp-from-admin', 'rail_juhe': 'rail-from-admin'}).status_code, 200)
            self.assertEqual(self.client.post('/api/check', headers=API_HEADERS).status_code, 202)
            self.assertTrue(self.worker.query_tick(pool))

            self.assertEqual(flight_request.call_args.args[0], flight.SERPAPI_URL)
            self.assertEqual(flight_request.call_args.args[1]['api_key'], 'serp-from-admin')
            self.assertEqual([call.args[0] for call in rail_request.call_args_list], [rail.RAILWAY_PRICES, rail.JUHE_QUERY])
            self.assertEqual(rail_request.call_args.args[1]['key'], 'rail-from-admin')

            flight_request.reset_mock()
            rail_request.reset_mock()
            self.assertEqual(self.save({'serpapi': '', 'rail_juhe': ''}).status_code, 200)
            self.assertEqual(self.client.post('/api/check', headers=API_HEADERS).status_code, 202)
            self.assertTrue(self.worker.query_tick(pool))
            flight_request.assert_not_called()
            self.assertEqual([call.args[0] for call in rail_request.call_args_list], [rail.RAILWAY_PRICES])
