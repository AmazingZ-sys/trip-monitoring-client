from datetime import time
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database
from farewatch.web import create_app
from farewatch.worker import Worker


API_HEADERS = {'X-Farewatch': '1'}


class AuthAndCorsTests(TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db = Database(Path(directory) / 'test.db')
        self.worker = Worker(self.db, time(8), demo=True)
        self.enterContext(patch.dict(os.environ, {}, clear=True))

    def test_auth_disabled_by_default_allows_direct_access(self):
        client = create_app(self.db, self.worker).test_client()
        status = client.get('/api/auth/status')
        self.assertEqual(status.status_code, 200)
        self.assertFalse(status.json['auth_enabled'])
        self.assertTrue(status.json['authenticated'])
        self.assertEqual(client.get('/api/state').status_code, 200)
        self.assertEqual(client.get('/healthz').json['status'], 'ok')

    def test_env_custom_username_password_and_bearer_token_flow(self):
        env = {'AUTH_ENABLED': 'true', 'AUTH_USERNAME': 'zhix', 'AUTH_PASSWORD': 'secret-password'}
        with patch.dict(os.environ, env, clear=True):
            client = create_app(self.db, self.worker).test_client()
            status = client.get('/api/auth/status').json
            self.assertTrue(status['auth_enabled'])
            self.assertFalse(status['authenticated'])
            self.assertEqual(client.get('/api/state').status_code, 401)

            wrong = client.post('/api/auth/login', json={'username': 'admin', 'password': 'secret-password'}, headers=API_HEADERS)
            self.assertEqual(wrong.status_code, 401)

            ok = client.post('/api/auth/login', json={'username': 'zhix', 'password': 'secret-password'}, headers=API_HEADERS)
            self.assertEqual(ok.status_code, 200)
            token = ok.json['token']
            self.assertTrue(token)
            self.assertEqual(ok.json['username'], 'zhix')

            # Fresh client without cookie uses Bearer token
            api_client = create_app(self.db, self.worker).test_client()
            self.assertEqual(api_client.get('/api/state').status_code, 401)
            authed = api_client.get('/api/state', headers={'Authorization': f'Bearer {token}'})
            self.assertEqual(authed.status_code, 200)
            self.assertEqual(authed.json['username'], 'zhix')

    def test_dynamic_toggle_and_custom_account_revokes_old_tokens(self):
        client = create_app(self.db, self.worker).test_client()
        # Enable auth dynamically from unauthenticated mode
        bad = client.put('/api/auth/settings', json={'enabled': True, 'username': 'alice', 'password': '123'}, headers=API_HEADERS)
        self.assertEqual(bad.status_code, 400)

        enabled = client.put('/api/auth/settings', json={
            'enabled': True,
            'username': 'alice',
            'password': 'alice-password-1',
        }, headers=API_HEADERS)
        self.assertEqual(enabled.status_code, 200)
        token1 = enabled.json['token']
        self.assertTrue(enabled.json['enabled'])

        # Unauthenticated client now gets 401
        fresh = create_app(self.db, self.worker).test_client()
        self.assertEqual(fresh.get('/api/state').status_code, 401)
        self.assertEqual(fresh.get('/api/state', headers={'Authorization': f'Bearer {token1}'}).status_code, 200)

        # Updating password without current_password fails
        reject = fresh.put('/api/auth/settings', json={
            'enabled': True,
            'username': 'alice',
            'password': 'alice-password-2',
        }, headers={**API_HEADERS, 'Authorization': f'Bearer {token1}'})
        self.assertEqual(reject.status_code, 400)

        # Updating with valid current_password issues token2 and invalidates token1
        updated = fresh.put('/api/auth/settings', json={
            'enabled': True,
            'username': 'bob',
            'password': 'bob-password-2',
            'current_password': 'alice-password-1',
        }, headers={**API_HEADERS, 'Authorization': f'Bearer {token1}'})
        self.assertEqual(updated.status_code, 200)
        token2 = updated.json['token']
        self.assertEqual(fresh.get('/api/state', headers={'Authorization': f'Bearer {token1}'}).status_code, 401)
        self.assertEqual(fresh.get('/api/state', headers={'Authorization': f'Bearer {token2}'}).status_code, 200)

        # Disabling auth restores open access
        disabled = fresh.put('/api/auth/settings', json={
            'enabled': False,
            'username': 'bob',
            'current_password': 'bob-password-2',
        }, headers={**API_HEADERS, 'Authorization': f'Bearer {token2}'})
        self.assertEqual(disabled.status_code, 200)
        self.assertFalse(disabled.json['enabled'])
        self.assertEqual(create_app(self.db, self.worker).test_client().get('/api/state').status_code, 200)

    def test_login_rate_limit(self):
        with patch.dict(os.environ, {'AUTH_ENABLED': 'true', 'AUTH_PASSWORD': 'correct-password'}, clear=True):
            client = create_app(self.db, self.worker).test_client()
            for _ in range(5):
                res = client.post('/api/auth/login', json={'username': 'admin', 'password': 'wrong'}, headers=API_HEADERS)
                self.assertEqual(res.status_code, 401)
            blocked = client.post('/api/auth/login', json={'username': 'admin', 'password': 'correct-password'}, headers=API_HEADERS)
            self.assertEqual(blocked.status_code, 429)

    def test_cors_headers_and_preflight(self):
        client = create_app(self.db, self.worker, cors_origins='https://trip.vercel.app').test_client()
        preflight = client.open('/api/state', method='OPTIONS', headers={'Origin': 'https://trip.vercel.app'})
        self.assertEqual(preflight.status_code, 204)
        self.assertEqual(preflight.headers.get('Access-Control-Allow-Origin'), 'https://trip.vercel.app')

        rejected = client.get('/healthz', headers={'Origin': 'https://evil.example'})
        self.assertEqual(rejected.status_code, 200)
        self.assertIsNone(rejected.headers.get('Access-Control-Allow-Origin'))
