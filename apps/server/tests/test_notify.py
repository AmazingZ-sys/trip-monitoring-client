import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit

from farewatch import notify


class NotificationTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict("os.environ", {}, clear=True))
        self.enterContext(patch.object(notify, "_dingtalk_access", None))
        self.open = self.enterContext(patch.object(notify._OPENER, "open"))

    def test_unconfigured(self):
        self.assertEqual(notify.configured_channels(), [])
        with self.assertRaises(notify.NotificationError) as failure:
            notify.send_notification("票价监控", "测试正文", "test-1")
        self.assertFalse(failure.exception.retryable)
        self.open.assert_not_called()

    @patch.object(notify.time, "time", return_value=1599360473)
    def test_signed_feishu_stops_after_first_success(self, _mock_time):
        with patch.dict("os.environ", {
            "FEISHU_WEBHOOK_URL": "https://example.test/bot/token",
            "FEISHU_SIGNING_SECRET": "demo",
            "BARK_DEVICE_KEY": "backup-key",
        }):
            self.open.return_value = io.BytesIO(b'{"code": 0}')
            self.assertEqual(notify.configured_channels(), ["feishu", "bark"])
            self.assertEqual(notify.send_notification("票价监控", "测试正文", "test-2"), "feishu")

        self.open.assert_called_once()
        request = self.open.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data), {
            "msg_type": "text",
            "content": {"text": "票价监控\n\n测试正文"},
            "timestamp": "1599360473",
            "sign": "l1N0gAcBjdwBvGm1xMjOF0XSyaLRpR7tuO5dHfhAYc8=",
        })

    def test_feishu_application_error_falls_back_to_bark(self):
        with patch.dict("os.environ", {
            "FEISHU_WEBHOOK_URL": "https://example.test/bot/token",
            "BARK_DEVICE_KEY": "backup-key",
        }):
            self.open.side_effect = [io.BytesIO(b'{"code":19021,"StatusCode":0}'), io.BytesIO(b'{"code":200}')]
            self.assertEqual(notify.send_notification("票价监控", "机票和动车" * 500, "test-3"), "bark")

        request = self.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.day.app/push")
        payload = json.loads(request.data)
        self.assertEqual(payload["device_key"], "backup-key")
        self.assertLessEqual(len(payload["body"].encode("utf-8")), 2400)
        self.assertTrue(payload["body"].endswith("其余内容请查看监控后台。"))

    def test_bark_transport_error_falls_back_to_webhook_with_full_report(self):
        body = "机票和动车" * 1000
        with patch.dict("os.environ", {
            "BARK_DEVICE_KEY": "backup-key",
            "BARK_SERVER_URL": "https://example.test/bark/",
            "NOTIFY_WEBHOOK_URL": "https://example.test/webhook",
            "NOTIFY_WEBHOOK_TOKEN": "auth-token",
        }):
            self.open.side_effect = [URLError("network issue"), io.BytesIO()]
            self.assertEqual(notify.send_notification("票价监控", body, "test-4"), "webhook")

        self.assertEqual(self.open.call_args_list[0].args[0].full_url, "https://example.test/bark/push")
        request = self.open.call_args.args[0]
        self.assertEqual(request.get_header("Idempotency-key"), "test-4")
        self.assertEqual(request.get_header("Authorization"), "Bearer auth-token")
        self.assertEqual(json.loads(request.data), {"title": "票价监控", "body": body, "event_id": "test-4"})

    def test_transient_failure_is_retried_without_leaking_response_or_url(self):
        with patch.dict("os.environ", {
            "FEISHU_WEBHOOK_URL": "https://example.test/bot/sensitive-key",
            "NOTIFY_WEBHOOK_URL": "https://example.test/webhook",
        }):
            self.open.side_effect = [
                io.BytesIO(b'{"code":19024,"msg":"sensitive-key"}'),
                HTTPError("https://example.test/webhook", 429, "sensitive-key", {}, io.BytesIO()),
            ]
            with self.assertRaises(notify.NotificationError) as failure:
                notify.send_notification("票价监控", "测试正文", "test-5")

        self.assertTrue(failure.exception.retryable)
        self.assertIn("HTTP 429", str(failure.exception))
        self.assertNotIn("sensitive-key", str(failure.exception))

    def test_invalid_channel_address_is_permanent(self):
        with patch.dict("os.environ", {"NOTIFY_WEBHOOK_URL": "https://example.test:invalid"}):
            with self.assertRaises(notify.NotificationError) as failure:
                notify.send_notification("票价监控", "测试正文", "test-6")

        self.assertFalse(failure.exception.retryable)
        self.open.assert_not_called()

    def test_explicit_settings_override_environment_and_keep_channel_order(self):
        with patch.dict("os.environ", {
            "FEISHU_WEBHOOK_URL": "https://example.test/feishu",
            "TELEGRAM_BOT_TOKEN": "123:test-token",
            "TELEGRAM_CHAT_ID": "123",
        }):
            self.assertEqual(notify.configured_channels(), ["feishu", "telegram"])
            self.assertEqual(notify.configured_channels({}), [])

        settings = {
            "order": ["webhook", "telegram", "webhook", "feishu"],
            "channels": {
                "webhook": {"enabled": True, "url": "https://example.test/webhook"},
                "telegram": {"enabled": True, "bot_token": "123:test-token", "chat_id": "123"},
                "feishu": {"enabled": False, "webhook_url": "https://example.test/feishu"},
            },
        }
        self.assertEqual(notify.configured_channels(settings), ["webhook", "telegram"])
        self.assertTrue(notify.channel_ready("feishu", settings["channels"]["feishu"]))
        self.assertFalse(notify.channel_ready("telegram", {"bot_token": "123:test-token", "chat_id": " "}))

    def test_selected_channel_allows_a_disabled_draft_and_stops_on_failure(self):
        settings = {
            "order": ["webhook", "telegram"],
            "channels": {
                "webhook": {"enabled": True, "url": "https://example.test/webhook"},
                "telegram": {"enabled": False, "bot_token": "123:test-token", "chat_id": "-1001234567890"},
            },
        }
        self.open.return_value = io.BytesIO(b'{"ok":false,"error_code":400,"description":"123:test-token"}')
        with self.assertRaises(notify.NotificationError) as failure:
            notify.send_notification("票价监控", "测试正文", "test-7", settings, channel="telegram")
        self.assertFalse(failure.exception.retryable)
        self.assertNotIn("123:test-token", str(failure.exception))
        self.open.assert_called_once()
        request = self.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.telegram.org/bot123:test-token/sendMessage")
        self.assertEqual(json.loads(request.data)["chat_id"], -1001234567890)

    def test_telegram_custom_base_and_link_preview(self):
        with patch.dict("os.environ", {
            "TELEGRAM_BOT_TOKEN": "123:test-token",
            "TELEGRAM_CHAT_ID": "@testchannel",
            "TELEGRAM_API_BASE_URL": "https://example.test/bot-api/",
        }):
            self.open.return_value = io.BytesIO(b'{"ok":true,"result":{"message_id":3}}')
            self.assertEqual(notify.send_notification("票价监控", "测试正文", "test-8"), "telegram")
        request = self.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://example.test/bot-api/bot123:test-token/sendMessage")
        self.assertEqual(json.loads(request.data), {
            "chat_id": "@testchannel", "text": "票价监控\n\n测试正文", "link_preview_options": {"is_disabled": True},
        })

    def test_telegram_rejects_unsafe_base_urls_and_invalid_chat_id(self):
        channel = {"enabled": True, "bot_token": "123:test-token", "chat_id": "123"}
        for base in ("http://example.test", "https://user@example.test", "https://example.test?", "https://example.test#x"):
            with self.subTest(base=base), self.assertRaises(notify.NotificationError) as failure:
                settings = {"channels": {"telegram": {**channel, "api_base_url": base}}}
                notify.send_notification("票价监控", "测试正文", "test-9", settings)
            self.assertFalse(failure.exception.retryable)
            self.assertNotIn(base, str(failure.exception))
        with self.assertRaises(notify.NotificationError) as failure:
            settings = {"channels": {"telegram": {**channel, "chat_id": "--123"}}}
            notify.send_notification("票价监控", "测试正文", "test-9", settings)
        self.assertFalse(failure.exception.retryable)
        self.open.assert_not_called()

    @patch.object(notify.time, "time", return_value=1599360473)
    def test_dingtalk_webhook_signs_millisecond_timestamp_and_preserves_access_token(self, _mock_time):
        with patch.dict("os.environ", {
            "DINGTALK_WEBHOOK_URL": "https://oapi.dingtalk.com/robot/send?access_token=test%2Btoken&sign=old",
            "DINGTALK_SIGNING_SECRET": "SECdemo",
        }):
            self.open.return_value = io.BytesIO(b'{"errcode":"0","errmsg":"ok"}')
            self.assertEqual(notify.send_notification("票价监控", "测试正文", "test-10"), "dingtalk")

        request = self.open.call_args.args[0]
        self.assertEqual(parse_qs(urlsplit(request.full_url).query), {
            "access_token": ["test+token"], "timestamp": ["1599360473000"],
            "sign": ["tGWkA5eQOQNCNPDgphtxIoNLO+/gD8Lcb705KQoRzeY="],
        })
        self.assertEqual(json.loads(request.data), {"msgtype": "text", "text": {"content": "票价监控\n\n测试正文"}})

    def test_dingtalk_app_uses_documented_payload_and_reuses_access_token(self):
        settings = {"channels": {"dingtalk": {
            "enabled": True, "client_id": "app-id", "client_secret": "app-secret", "conversation_id": "cid-test",
            "webhook_url": "https://oapi.dingtalk.com/robot/send?access_token=test-token",
        }}}
        self.open.side_effect = [io.BytesIO(b'{"accessToken":"app-access","expireIn":7200}'),
                                 io.BytesIO(b'{"processQueryKey":"accepted-1"}'),
                                 io.BytesIO(b'{"processQueryKey":"accepted-2"}')]
        self.assertEqual(notify.send_notification("票价监控", "测试正文", "test-11", settings), "dingtalk")
        self.assertEqual(notify.send_notification("票价监控", "测试正文", "test-12", settings), "dingtalk")

        token, first, second = [call.args[0] for call in self.open.call_args_list]
        self.assertEqual(token.full_url, "https://api.dingtalk.com/v1.0/oauth2/accessToken")
        self.assertEqual(json.loads(token.data), {"appKey": "app-id", "appSecret": "app-secret"})
        self.assertEqual(first.full_url, "https://api.dingtalk.com/v1.0/robot/groupMessages/send")
        self.assertEqual(first.get_header("X-acs-dingtalk-access-token"), "app-access")
        self.assertEqual(second.full_url, first.full_url)
        body = json.loads(first.data)
        self.assertEqual(body["robotCode"], "app-id")
        self.assertEqual(body["openConversationId"], "cid-test")
        self.assertEqual(body["msgKey"], "sampleText")
        self.assertEqual(json.loads(body["msgParam"]), {"content": "票价监控\n\n测试正文"})

    def test_dingtalk_application_error_falls_back_to_telegram_without_leaking_credentials(self):
        settings = {
            "order": ["dingtalk", "telegram"],
            "channels": {
                "dingtalk": {"enabled": True, "webhook_url": "https://example.test/secret-url"},
                "telegram": {"enabled": True, "bot_token": "123:bot-secret", "chat_id": "123"},
            },
        }
        self.open.side_effect = [io.BytesIO(b'{"errcode":310000,"errmsg":"secret-url"}'),
                                 HTTPError("https://api.telegram.org/bot123:bot-secret/sendMessage", 429,
                                           "bot-secret", {}, io.BytesIO())]
        with self.assertRaises(notify.NotificationError) as failure:
            notify.send_notification("票价监控", "测试正文", "test-13", settings)

        self.assertTrue(failure.exception.retryable)
        self.assertIn("HTTP 429", str(failure.exception))
        self.assertNotIn("secret", str(failure.exception))
        self.assertEqual(self.open.call_count, 2)
