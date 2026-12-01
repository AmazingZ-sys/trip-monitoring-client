from datetime import date, time
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from farewatch.db import Database
from farewatch.providers import flight, ticket_monitor
from farewatch.web import create_app
from farewatch.worker import Worker


DAY = date(2027, 1, 18)
API_HEADERS = {'X-Farewatch': '1'}


class TicketMonitorTests(TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db = Database(Path(directory) / 'test.db')
        self.worker = Worker(self.db, time(8))
        self.enterContext(patch.dict(os.environ, {}, clear=True))

    def test_bare_fare_becomes_reference_by_default(self):
        bridge_payload = {
            'ok': True,
            'offers': [{
                'channel': 'ctrip',
                'channel_name': '携程',
                'price': '420.00',
                'tax_included': False,
                'flight_no': 'MU5701',
                'airline': '东方航空',
                'from_code': 'KMG',
                'to_code': 'PKX',
                'departure': '08:15',
                'arrival': '11:30',
                'url': 'https://flights.ctrip.com/online/list/oneway-kmg-bjs',
            }],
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
        self.assertEqual(result['status'], 'empty')
        self.assertIsNone(result['quote'])
        self.assertEqual(result['reference']['price'], '420.00')
        self.assertEqual(result['reference']['source'], '携程')
        self.assertFalse(result['reference']['tax_included'])

    def test_estimated_tax_mode_and_tax_inclusive_offers(self):
        bridge_payload = {
            'ok': True,
            'offers': [{
                'channel': 'tongcheng',
                'channel_name': '同程',
                'price': '400.00',
                'tax_included': False,
                'flight_no': 'CA1402',
                'airline': '国航',
                'from_code': 'KMG',
                'to_code': 'PEK',
                'departure': '10:00',
                'arrival': '13:20',
                'url': 'https://www.ly.com/flights/home',
            }],
        }
        keys = {
            'ticket_monitor_url': 'http://127.0.0.1:8766',
            'ticket_monitor_token': 'secret',
            'ticket_monitor_estimate_tax': True,
            'ticket_monitor_airport_fee': '50',
            'ticket_monitor_fuel_fee': '30',
        }
        with patch.object(ticket_monitor, '_request_json', return_value=bridge_payload) as req:
            result = flight.lookup_flight(DAY, keys=keys)
        self.assertEqual(req.call_args.kwargs['token'], 'secret')
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['quote']['total'], '480.00')
        self.assertEqual(result['quote']['base'], '400.00')
        self.assertEqual(result['quote']['airport_fee'], '50.00')
        self.assertEqual(result['quote']['fuel_fee'], '30.00')
        self.assertIn('估算含税', result['source'])

    def test_ticket_monitor_settings_api_masks_token(self):
        client = create_app(self.db, self.worker).test_client()
        saved = client.put('/api/ticket-monitor/settings', json={
            'url': 'http://ticket-scraper:8766/',
            'token': 'tm-secret-token',
            'estimate_tax': True,
            'airport_fee': '50',
            'fuel_fee': '20',
        }, headers=API_HEADERS)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json['url'], 'http://ticket-scraper:8766')
        self.assertTrue(saved.json['token_set'])
        self.assertTrue(saved.json['estimate_tax'])
        self.assertNotIn('tm-secret-token', saved.get_data(as_text=True))

    def test_ota_proxy_endpoints_and_large_session_import(self):
        client = create_app(self.db, self.worker).test_client()

        unconfigured = client.get('/api/ticket-monitor/ota/status')
        self.assertEqual(unconfigured.status_code, 200)
        self.assertFalse(unconfigured.json['configured'])

        client.put('/api/ticket-monitor/settings', json={'url': 'http://ticket-scraper:8766'}, headers=API_HEADERS)

        large_cookie_payload = 'cnUser=' + ('x' * 24000)
        with patch('farewatch.web.proxy_ota_request', return_value=(200, {'ok': True, 'cookie_count': 1})) as proxy_mock:
            imported = client.post(
                '/api/ticket-monitor/ota/session/import',
                json={'slot': 'tongcheng', 'raw': large_cookie_payload},
                headers=API_HEADERS,
            )
            self.assertEqual(imported.status_code, 200)
            self.assertEqual(proxy_mock.call_args.args[0], '/api/ota/session/import')

            toggled = client.put(
                '/api/ticket-monitor/ota/platforms',
                json={'enabled_platforms': {'ctrip': True, 'tuniu': False}},
                headers=API_HEADERS,
            )
            self.assertEqual(toggled.status_code, 200)
            self.assertEqual(proxy_mock.call_args.kwargs['method'], 'PUT')

            tested = client.post(
                '/api/ticket-monitor/ota/test-scrape',
                json={'date': '2027-01-18', 'platforms': ['ctrip']},
                headers=API_HEADERS,
            )
            self.assertEqual(tested.status_code, 200)
            self.assertEqual(proxy_mock.call_args.args[0], '/api/ota/test-scrape')
            self.assertEqual(proxy_mock.call_args.kwargs['body']['from'], 'KMG')
            self.assertEqual(proxy_mock.call_args.kwargs['body']['platforms'], ['ctrip'])
