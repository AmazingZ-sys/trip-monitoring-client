"""Custom daily check and notification schedule settings."""

from datetime import time


def parse_clock(raw: str) -> time:
    if not isinstance(raw, str):
        raise ValueError('推送时间必须使用 24 小时制 HH:MM 格式，例如 08:00')
    text = raw.strip()
    try:
        clock = time.fromisoformat(text)
        if clock.strftime('%H:%M') != text:
            raise ValueError
        return clock
    except ValueError:
        raise ValueError('推送时间必须使用 24 小时制 HH:MM 格式，例如 08:00') from None


def load_schedule_settings(db, default_clock: time) -> dict:
    saved = db.get_schedule_settings() if db else None
    saved = saved if isinstance(saved, dict) else {}
    default_str = default_clock.strftime('%H:%M')
    raw_time = saved.get('check_at', default_str)
    try:
        check_at = parse_clock(raw_time).strftime('%H:%M')
    except ValueError:
        check_at = default_str
    daily_enabled = saved['daily_enabled'] if isinstance(saved.get('daily_enabled'), bool) else True
    notify_on_manual = saved['notify_on_manual'] if isinstance(saved.get('notify_on_manual'), bool) else False
    return {
        'check_at': check_at,
        'daily_enabled': daily_enabled,
        'notify_on_manual': notify_on_manual,
    }


def public_schedule_settings(db, default_clock: time) -> dict:
    saved = db.get_schedule_settings() if db else None
    effective = load_schedule_settings(db, default_clock)
    return {
        **effective,
        'origin': 'saved' if isinstance(saved, dict) and saved else 'default',
    }


def validate_schedule_update(data) -> dict:
    if not isinstance(data, dict) or not data:
        raise ValueError('请提供定时与通知设置')
    allowed = {'check_at', 'daily_enabled', 'notify_on_manual'}
    unknown = set(data) - allowed
    if unknown:
        raise ValueError('定时设置包含未知字段')
    changes = {}
    if 'check_at' in data:
        changes['check_at'] = parse_clock(data['check_at']).strftime('%H:%M')
    if 'daily_enabled' in data:
        if type(data['daily_enabled']) is not bool:
            raise ValueError('每日定时开关必须为布尔值')
        changes['daily_enabled'] = data['daily_enabled']
    if 'notify_on_manual' in data:
        if type(data['notify_on_manual']) is not bool:
            raise ValueError('手动查询通知开关必须为布尔值')
        changes['notify_on_manual'] = data['notify_on_manual']
    if not changes:
        raise ValueError('请提供要修改的定时设置')
    return changes
