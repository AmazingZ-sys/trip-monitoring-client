"""Send a plain-text report to the first available push channel."""

import base64
import hmac
import json
import os
import re
import time
from dataclasses import dataclass
from http.client import HTTPException
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


CHANNEL_FIELDS = {
    "feishu": ("webhook_url", "signing_secret"),
    "bark": ("device_key", "server_url"),
    "webhook": ("url", "token"),
    "dingtalk": ("webhook_url", "signing_secret", "client_id", "client_secret", "robot_code", "conversation_id"),
    "telegram": ("bot_token", "chat_id", "api_base_url"),
}
CHANNEL_ORDER = tuple(CHANNEL_FIELDS)
_REQUIRED_FIELDS = {
    "feishu": ("webhook_url",),
    "bark": ("device_key",),
    "webhook": ("url",),
    "dingtalk": ("webhook_url",),
    "telegram": ("bot_token", "chat_id"),
}
_DINGTALK_APP_FIELDS = ("client_id", "client_secret", "conversation_id")
_BARK_BASE = "https://api.day.app"
_TELEGRAM_BASE = "https://api.telegram.org"
_DINGTALK_API = "https://api.dingtalk.com/v1.0"


class NotificationError(Exception):
    """A delivery failure whose message is safe to store or display."""

    def __init__(self, message: str, *, retryable: bool = True, status: int | None = None):
        super().__init__(message)
        self.retryable = retryable
        self.status = status


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = build_opener(_NoRedirect())
_TIMEOUT_SECONDS = 8
_MAX_RESPONSE_BYTES = 65536


@dataclass(frozen=True, repr=False)
class _DingTalkAccess:
    credentials: tuple[str, str]
    token: str
    valid_until: float


_dingtalk_access: _DingTalkAccess | None = None
_dingtalk_lock = Lock()


def _value(values: dict, field: str) -> str:
    value = values.get(field)
    if isinstance(value, str):
        return value.strip()
    if field == "chat_id" and type(value) is int:
        return str(value)
    return ""


def _dingtalk_app_ready(values: dict) -> bool:
    return all(_value(values, key) for key in _DINGTALK_APP_FIELDS)


def channel_ready(name: str, channel_values: dict) -> bool:
    """Check that the channel has the fields required to attempt delivery."""
    if name not in _REQUIRED_FIELDS or not isinstance(channel_values, dict):
        return False
    if name == "dingtalk" and _dingtalk_app_ready(channel_values):
        return True
    return all(_value(channel_values, key) for key in _REQUIRED_FIELDS[name])


def environment_settings() -> dict:
    """Read channel defaults from the current process environment."""
    channels = {}
    defaults = {("bark", "server_url"): _BARK_BASE, ("telegram", "api_base_url"): _TELEGRAM_BASE}
    for name, fields in CHANNEL_FIELDS.items():
        prefix = "NOTIFY_WEBHOOK" if name == "webhook" else name.upper()
        values = {field: os.getenv(f"{prefix}_{field.upper()}", "").strip() or defaults.get((name, field), "")
                  for field in fields}
        channels[name] = {"enabled": channel_ready(name, values), **values}
    return {"order": list(CHANNEL_ORDER), "channels": channels}


def configured_channels(settings: dict | None = None) -> list[str]:
    """Return configured channel IDs in the order they will be tried."""
    settings = environment_settings() if settings is None else settings
    channels = settings.get("channels", {})
    order = dict.fromkeys(name for name in settings.get("order", CHANNEL_ORDER) if isinstance(name, str))
    return [name for name in order if channel_ready(name, channels.get(name)) and channels[name].get("enabled") is True]


def _preview(text: str, limit: int, encoding: str = "utf-8") -> str:
    encoded = text.encode(encoding)
    if len(encoded) <= limit:
        return text
    suffix = "\n…其余内容请查看监控后台。"
    clipped = encoded[: limit - len(suffix.encode(encoding))].decode(encoding, errors="ignore")
    return clipped.rstrip() + suffix


def _parse_url(url: str, *, https_only: bool = False, base: bool = False):
    schemes = ("https",) if https_only else ("http", "https")
    try:
        parsed = urlsplit(url)
        if (parsed.scheme not in schemes or not parsed.hostname or parsed.username is not None
                or (base and ("?" in url or "#" in url)) or any(char.isspace() or ord(char) < 32 for char in url)):
            raise ValueError
        _ = parsed.port
        return parsed
    except ValueError:
        raise NotificationError("推送地址无效。", retryable=False) from None


def _retryable_status(status: int) -> bool:
    return status in (408, 425, 429) or 500 <= status < 600


def _post(url: str, payload: dict, headers: dict, *, expect_json: bool) -> dict:
    _parse_url(url)
    try:
        headers = {"Content-Type": "application/json; charset=utf-8", **headers}
        request = Request(url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers)
    except ValueError:
        raise NotificationError("推送地址或请求无效。", retryable=False) from None

    try:
        with _OPENER.open(request, timeout=_TIMEOUT_SECONDS) as response:
            if not expect_json:
                return {}
            raw = response.read(_MAX_RESPONSE_BYTES + 1)
    except HTTPError as error:
        error.close()
        raise NotificationError(f"HTTP {error.code}", retryable=_retryable_status(error.code), status=error.code) from None
    except (URLError, OSError, HTTPException):
        raise NotificationError("连接失败或请求超时。") from None
    except ValueError:
        raise NotificationError("推送地址或请求无效。", retryable=False) from None

    try:
        if len(raw) <= _MAX_RESPONSE_BYTES:
            data = json.loads(raw)
            if isinstance(data, dict):
                return data
    except (ValueError, RecursionError):
        pass
    raise NotificationError("推送服务返回了无效响应。")


def _dingtalk_token(values: dict) -> str:
    global _dingtalk_access
    credentials = (_value(values, "client_id"), _value(values, "client_secret"))
    with _dingtalk_lock:
        now = time.monotonic()
        if _dingtalk_access and _dingtalk_access.credentials == credentials and now < _dingtalk_access.valid_until:
            return _dingtalk_access.token
        result = _post(f"{_DINGTALK_API}/oauth2/accessToken", {"appKey": credentials[0], "appSecret": credentials[1]},
                       {}, expect_json=True)
        token = result.get("accessToken")
        if not isinstance(token, str) or not token or not token.isascii() or any(char.isspace() for char in token):
            raise NotificationError("未获得有效的钉钉应用访问凭证。")
        expires = result.get("expireIn")
        if type(expires) is int and expires > 30:
            _dingtalk_access = _DingTalkAccess(credentials, token, now + min(expires, 7200) - 30)
        return token


def _deliver_dingtalk_app(values: dict, content: str) -> None:
    global _dingtalk_access
    token = _dingtalk_token(values)
    payload = {
        "robotCode": _value(values, "robot_code") or _value(values, "client_id"),
        "openConversationId": _value(values, "conversation_id"),
        "msgKey": "sampleText",
        "msgParam": json.dumps({"content": content}, ensure_ascii=False),
    }
    try:
        result = _post(f"{_DINGTALK_API}/robot/groupMessages/send", payload,
                       {"x-acs-dingtalk-access-token": token}, expect_json=True)
    except NotificationError as error:
        if error.status != 401:
            raise
        with _dingtalk_lock:
            if _dingtalk_access and _dingtalk_access.token == token:
                _dingtalk_access = None
        raise NotificationError("钉钉应用访问凭证已失效，将重新获取。") from None
    if not isinstance(result.get("processQueryKey"), str) or not result["processQueryKey"]:
        raise NotificationError("钉钉未返回群消息受理标识。")


def _deliver_dingtalk(values: dict, title: str, body: str) -> None:
    content = _preview(f"{title}\n\n{body}", 2000)
    if _dingtalk_app_ready(values):
        _deliver_dingtalk_app(values, content)
        return
    url = _value(values, "webhook_url")
    secret = _value(values, "signing_secret")
    parsed = _parse_url(url, https_only=True)
    if secret:
        timestamp = str(int(time.time() * 1000))
        signature = hmac.digest(secret.encode("utf-8"), f"{timestamp}\n{secret}".encode("utf-8"), "sha256")
        query = [(name, value) for name, value in parse_qsl(parsed.query, keep_blank_values=True)
                 if name not in {"timestamp", "sign"}]
        query.extend([("timestamp", timestamp), ("sign", base64.b64encode(signature).decode("ascii"))])
        url = parsed._replace(query=urlencode(query)).geturl()
    result = _post(url, {"msgtype": "text", "text": {"content": content}}, {}, expect_json=True)
    raw_code = result.get("errcode")
    code = str(raw_code) if type(raw_code) in (str, int) else ""
    if code == "0":
        return
    if code in {"410100", "45009"}:
        raise NotificationError("钉钉机器人发送频率受限。")
    if code in {"310000", "40035", "40034", "40014"}:
        raise NotificationError("请核对钉钉机器人的地址、签名、关键词和 IP 设置。", retryable=False)
    raise NotificationError("钉钉拒绝请求或返回了无效状态。")


def _deliver_telegram(values: dict, title: str, body: str) -> None:
    base = _value(values, "api_base_url") or _TELEGRAM_BASE
    _parse_url(base, https_only=True, base=True)
    token = quote(_value(values, "bot_token"), safe=":")
    chat_id = _value(values, "chat_id")
    if re.fullmatch(r"-?[0-9]{1,16}", chat_id):
        chat_id = int(chat_id)
    elif not re.fullmatch(r"@[A-Za-z0-9_]{1,32}", chat_id):
        raise NotificationError("Telegram Chat ID 格式无效。", retryable=False)
    payload = {
        "chat_id": chat_id,
        "text": _preview(f"{title}\n\n{body}", 8000, "utf-16-le"),
        "link_preview_options": {"is_disabled": True},
    }
    result = _post(f"{base.rstrip('/')}/bot{token}/sendMessage", payload, {}, expect_json=True)
    if result.get("ok") is True:
        return
    code = result.get("error_code")
    if type(code) is int and 400 <= code < 600:
        retryable = _retryable_status(code)
        raise NotificationError(f"Telegram API 状态 {code}。", retryable=retryable)
    raise NotificationError("Telegram 拒绝请求或返回了无效状态。")


def _deliver(channel: str, values: dict, title: str, body: str, event_id: str) -> None:
    if channel == "dingtalk":
        return _deliver_dingtalk(values, title, body)
    if channel == "telegram":
        return _deliver_telegram(values, title, body)
    if channel == "feishu":
        payload = {"msg_type": "text", "content": {"text": _preview(f"{title}\n\n{body}", 9000)}}
        secret = _value(values, "signing_secret")
        if secret:
            timestamp = str(int(time.time()))
            signing_key = f"{timestamp}\n{secret}".encode("utf-8")
            signature = hmac.digest(signing_key, b"", "sha256")
            payload.update(timestamp=timestamp, sign=base64.b64encode(signature).decode("ascii"))
        result = _post(_value(values, "webhook_url"), payload, {}, expect_json=True)
        code = result.get("code", result.get("StatusCode"))
        if type(code) is int and code == 0:
            return
        errors = {
            9499: "消息格式错误",
            19001: "机器人地址无效",
            19021: "签名校验失败",
            19022: "IP 校验失败",
            19024: "未匹配机器人关键词",
            11232: "发送频率受限",
        }
        reason = errors.get(code, "服务拒绝请求") if type(code) is int else "响应缺少状态码"
        retryable = type(code) is not int or code not in errors or code == 11232
        raise NotificationError(f"{reason}。", retryable=retryable)

    if channel == "bark":
        base = _value(values, "server_url") or _BARK_BASE
        _parse_url(base, base=True)
        payload = {
            "title": _preview(title, 128),
            "body": _preview(body, 2400),
            "device_key": _value(values, "device_key"),
            "group": "出行票价监控",
        }
        result = _post(base.rstrip("/") + "/push", payload, {}, expect_json=True)
        if result.get("code") != 200:
            raise NotificationError("服务拒绝请求或返回了无效状态。")
        return

    payload = {"title": title, "body": body, "event_id": event_id}
    headers = {"Idempotency-Key": event_id}
    token = _value(values, "token")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    _post(_value(values, "url"), payload, headers, expect_json=False)


def send_notification(title: str, body: str, event_id: str, settings: dict | None = None,
                      channel: str | None = None) -> str:
    """Try channels in order and return the ID of the channel that accepted the report."""
    settings = environment_settings() if settings is None else settings
    values = settings.get("channels", {})
    if channel is not None:
        if not channel_ready(channel, values.get(channel)):
            raise NotificationError("所选推送渠道未完成配置。", retryable=False)
        channels = [channel]
    else:
        channels = configured_channels(settings)
    if not channels:
        raise NotificationError("未配置外部推送渠道。", retryable=False)

    failures = []
    retryable = False
    for name in channels:
        try:
            _deliver(name, values[name], title, body, event_id)
        except NotificationError as error:
            failures.append(f"{name} {error}")
            retryable = retryable or error.retryable
        else:
            return name

    raise NotificationError("外部推送失败。" + " / ".join(failures), retryable=retryable)
