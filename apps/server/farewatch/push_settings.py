from urllib.parse import urlsplit

from .notify import CHANNEL_FIELDS, CHANNEL_ORDER, channel_ready, environment_settings


SECRET_FIELDS = frozenset({'webhook_url', 'signing_secret', 'bot_token', 'device_key', 'url', 'token', 'client_secret'})
URL_FIELDS = frozenset({'webhook_url', 'url', 'server_url', 'api_base_url'})


def load_settings(db):
    settings = db.get_push_settings()
    return settings if settings is not None else environment_settings()


def public_settings(settings):
    order = list(settings['order'])
    order.extend(name for name in CHANNEL_ORDER if name not in order)
    channels = {}
    for name in order:
        values = settings['channels'].get(name, {})
        fields = {}
        for field in CHANNEL_FIELDS[name]:
            existing = values.get(field, '')
            fields[field] = {'set': bool(existing), 'value': '' if field in SECRET_FIELDS else existing}
        channels[name] = {'enabled': bool(values.get('enabled')), 'configured': channel_ready(name, values), 'fields': fields}
    return {'order': order, 'channels': channels}


def validate_update(data):
    if not isinstance(data, dict) or not isinstance(data.get('channels'), dict):
        raise ValueError('请选择要保存的推送渠道')
    order = data.get('order')
    if (not isinstance(order, list) or len(order) != len(CHANNEL_ORDER)
            or not all(isinstance(name, str) for name in order) or set(order) != set(CHANNEL_ORDER)):
        raise ValueError('渠道顺序必须包含全部渠道且不可重复')
    changes = {}
    for name, channel in data['channels'].items():
        if name not in CHANNEL_FIELDS or not isinstance(channel, dict) or type(channel.get('enabled')) is not bool:
            raise ValueError('推送渠道或启用状态无效')
        fields = channel.get('fields', {})
        if not isinstance(fields, dict) or any(key not in CHANNEL_FIELDS[name] for key in fields):
            raise ValueError('推送渠道含有未知参数')
        values = {field: validate_field(name, field, raw) for field, raw in fields.items()}
        changes[name] = {**values, 'enabled': channel['enabled']}
    return order, changes


def validate_field(channel, field, raw):
    if not isinstance(raw, str):
        raise ValueError('推送参数必须是文本')
    value = raw.strip()
    max_length = 2048 if field in URL_FIELDS else 1024
    if len(value) > max_length or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError('推送参数过长或包含换行等控制字符')
    if value and field in URL_FIELDS:
        try:
            parsed = urlsplit(value)
            https_only = field == 'api_base_url' or (channel == 'dingtalk' and field == 'webhook_url')
            allowed = {'https'} if https_only else {'http', 'https'}
            if (parsed.scheme not in allowed or not parsed.hostname or parsed.username is not None
                    or '#' in value or any(char.isspace() for char in value)):
                raise ValueError
            if field in {'api_base_url', 'server_url'} and '?' in value:
                raise ValueError
            _ = parsed.port
        except ValueError:
            raise ValueError('推送地址格式无效，请检查网址协议及参数') from None
    return value
