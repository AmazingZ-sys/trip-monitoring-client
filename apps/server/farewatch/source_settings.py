from decimal import Decimal, InvalidOperation
import os
from urllib.parse import urlsplit


SOURCE_ENV = {
    'apish': 'APISH_KEY',
    'serpapi': 'SERPAPI_KEY',
    'daoyou': 'DAOYOU_FLIGHT_KEY',
    'rail_juhe': 'RAIL_JUHE_API_KEY',
}
MAX_KEY_LENGTH = 1024
DEFAULT_AIRPORT_FEE = '50'
DEFAULT_FUEL_FEE = '20'


def _parse_bool(value, default=False):
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {'1', 'true', 'yes', 'on'}:
            return True
        if lowered in {'0', 'false', 'no', 'off'}:
            return False
    return default


def _parse_fee(value, default):
    raw = str(value).strip() if value is not None else ''
    if not raw:
        return default
    try:
        amount = Decimal(raw)
    except InvalidOperation:
        return default
    if not amount.is_finite() or amount < 0 or amount > Decimal('2000'):
        return default
    return format(amount.normalize(), 'f') if '.' in str(amount) else str(amount)


def environment_keys():
    return {name: os.environ.get(variable, '').strip() for name, variable in SOURCE_ENV.items()}


def environment_ticket_monitor_settings():
    return {
        'url': os.environ.get('TICKET_MONITOR_URL', '').strip(),
        'token': os.environ.get('TICKET_MONITOR_TOKEN', '').strip(),
        'estimate_tax': _parse_bool(os.environ.get('TICKET_MONITOR_ESTIMATE_TAX', ''), False),
        'airport_fee': _parse_fee(os.environ.get('TICKET_MONITOR_AIRPORT_FEE'), DEFAULT_AIRPORT_FEE),
        'fuel_fee': _parse_fee(os.environ.get('TICKET_MONITOR_FUEL_FEE'), DEFAULT_FUEL_FEE),
    }


def load_ticket_monitor_settings(db):
    env_defaults = environment_ticket_monitor_settings()
    saved = db.get_ticket_monitor_settings() if db else {}
    merged = {**env_defaults}
    for field in ('url', 'token', 'airport_fee', 'fuel_fee'):
        if field in saved:
            merged[field] = saved[field]
    if 'estimate_tax' in saved and isinstance(saved['estimate_tax'], bool):
        merged['estimate_tax'] = saved['estimate_tax']
    return merged


def load_source_keys(db):
    tm = load_ticket_monitor_settings(db)
    return {
        **environment_keys(),
        **db.get_source_keys(),
        'ticket_monitor_url': tm['url'],
        'ticket_monitor_token': tm['token'],
        'ticket_monitor_estimate_tax': tm['estimate_tax'],
        'ticket_monitor_airport_fee': tm['airport_fee'],
        'ticket_monitor_fuel_fee': tm['fuel_fee'],
    }


def public_source_settings(saved):
    defaults = environment_keys()
    sources = {}
    for name in SOURCE_ENV:
        configured = bool(saved.get(name, defaults[name]))
        origin = ('saved' if name in saved else 'environment') if configured else None
        sources[name] = {'configured': configured, 'origin': origin}
    return {'sources': sources}


def public_ticket_monitor_settings(db):
    env_defaults = environment_ticket_monitor_settings()
    saved = db.get_ticket_monitor_settings() if db else {}
    effective = load_ticket_monitor_settings(db)
    url = effective['url']
    url_origin = ('saved' if 'url' in saved else 'environment') if url else None
    token_set = bool(effective['token'])
    token_origin = ('saved' if 'token' in saved else 'environment') if token_set else None
    return {
        'url': url,
        'url_origin': url_origin,
        'token_set': token_set,
        'token_origin': token_origin,
        'estimate_tax': bool(effective['estimate_tax']),
        'airport_fee': str(effective['airport_fee']),
        'fuel_fee': str(effective['fuel_fee']),
        'configured': bool(url),
    }


def validate_source_update(data):
    changes = data.get('sources') if isinstance(data, dict) else None
    if not isinstance(changes, dict) or not changes:
        raise ValueError('请选择要保存的数据源')

    keys = {}
    for name, raw in changes.items():
        if name not in SOURCE_ENV:
            raise ValueError('数据源无效')
        if not isinstance(raw, str):
            raise ValueError('API Key 必须是文本')
        value = raw.strip(' ')
        if (len(value) > MAX_KEY_LENGTH or (raw and not value)
                or any(not 33 <= ord(char) <= 126 for char in value)):
            raise ValueError('API Key 过长或包含空格、换行等无效字符')
        keys[name] = value
    return keys


def validate_ticket_monitor_update(data):
    if not isinstance(data, dict) or not data:
        raise ValueError('请提供采集服务配置')
    allowed = {'url', 'token', 'estimate_tax', 'airport_fee', 'fuel_fee'}
    unknown = set(data) - allowed
    if unknown:
        raise ValueError('采集服务配置包含未知字段')

    changes = {}
    if 'url' in data:
        raw_url = data['url']
        if not isinstance(raw_url, str):
            raise ValueError('服务地址必须是文本')
        url = raw_url.strip().rstrip('/')
        if len(url) > 2048 or any(ord(ch) < 32 or ord(ch) == 127 or ch.isspace() for ch in url):
            raise ValueError('服务地址格式无效')
        if url:
            try:
                parsed = urlsplit(url)
                if parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username is not None or '#' in url or '?' in url:
                    raise ValueError
                _ = parsed.port
            except ValueError:
                raise ValueError('服务地址需为有效的 http/https 地址') from None
        changes['url'] = url

    if 'token' in data:
        raw_token = data['token']
        if not isinstance(raw_token, str):
            raise ValueError('访问令牌必须是文本')
        token = raw_token.strip(' ')
        if len(token) > MAX_KEY_LENGTH or (raw_token and not token) or any(not 33 <= ord(ch) <= 126 for ch in token):
            raise ValueError('访问令牌包含空格或无效字符')
        changes['token'] = token

    if 'estimate_tax' in data:
        if type(data['estimate_tax']) is not bool:
            raise ValueError('估算含税开关必须为布尔值')
        changes['estimate_tax'] = data['estimate_tax']

    for fee_field in ('airport_fee', 'fuel_fee'):
        if fee_field in data:
            raw_fee = data[fee_field]
            if not isinstance(raw_fee, (str, int, float)) or isinstance(raw_fee, bool):
                raise ValueError('税费金额格式无效')
            text = str(raw_fee).strip()
            try:
                amount = Decimal(text)
            except InvalidOperation:
                raise ValueError('税费金额格式无效') from None
            if not amount.is_finite() or amount < 0 or amount > Decimal('2000'):
                raise ValueError('税费金额需在 0 至 2000 元之间')
            changes[fee_field] = format(amount, '.2f') if '.' in text else str(int(amount))

    return changes
