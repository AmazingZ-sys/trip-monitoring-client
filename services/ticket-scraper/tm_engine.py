"""Unified runtime adapter wrapping vendored dengmeiluan/ticket-monitoring."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
from typing import Any


VENDOR_ROOT = Path(__file__).resolve().parent / 'vendor' / 'ticket_monitoring'
DEFAULT_CACHE_TTL = 1800

PLATFORM_ALIASES = {
    'ly': 'tongcheng',
}

PLATFORM_ORDER = ('ctrip', 'fliggy', 'tongcheng', 'tuniu')

PLATFORM_META: dict[str, dict[str, Any]] = {
    'ctrip': {
        'id': 'ctrip',
        'name': '携程',
        'description': 'dengmeiluan/ticket-monitoring 携程渠道（PC + H5 双端，支持机票明细采集）',
        'slots': ('ctrip', 'ctrip_h5'),
        'search_url': 'https://flights.ctrip.com/online/channel/domestic',
    },
    'fliggy': {
        'id': 'fliggy',
        'name': '飞猪',
        'description': 'dengmeiluan/ticket-monitoring 飞猪渠道（PC + H5 双端，淘宝系登录态）',
        'slots': ('fliggy', 'fliggy_h5'),
        'search_url': 'https://www.fliggy.com/',
    },
    'tongcheng': {
        'id': 'tongcheng',
        'name': '同程旅行',
        'description': 'dengmeiluan/ticket-monitoring 同程渠道（PC + H5 双端，直连优惠航线）',
        'slots': ('tongcheng', 'tongcheng_h5'),
        'search_url': 'https://www.ly.com/flights/home',
    },
    'tuniu': {
        'id': 'tuniu',
        'name': '途牛',
        'description': 'dengmeiluan/ticket-monitoring 途牛渠道（PC + H5 双端）',
        'slots': ('tuniu', 'tuniu_h5'),
        'search_url': 'https://flight.tuniu.com/',
    },
}

SLOT_META: dict[str, dict[str, Any]] = {
    'ctrip': {
        'slot': 'ctrip',
        'platform': 'ctrip',
        'surface': 'pc',
        'surface_label': 'PC',
        'name': '携程 PC',
        'profile': 'ctrip',
        'login_url': 'https://passport.ctrip.com/user/login',
        'default_domain': '.ctrip.com',
        'auth_cookies': ('cticket',),
    },
    'ctrip_h5': {
        'slot': 'ctrip_h5',
        'platform': 'ctrip',
        'surface': 'h5',
        'surface_label': 'H5',
        'name': '携程 H5',
        'profile': 'ctrip_h5',
        'login_url': 'https://m.ctrip.com/',
        'default_domain': '.ctrip.com',
        'auth_cookies': ('cticket',),
    },
    'fliggy': {
        'slot': 'fliggy',
        'platform': 'fliggy',
        'surface': 'pc',
        'surface_label': 'PC',
        'name': '飞猪 PC',
        'profile': 'fliggy',
        'login_url': 'https://www.fliggy.com/',
        'default_domain': '.fliggy.com',
        'auth_cookies': ('unb',),
    },
    'fliggy_h5': {
        'slot': 'fliggy_h5',
        'platform': 'fliggy',
        'surface': 'h5',
        'surface_label': 'H5',
        'name': '飞猪 H5',
        'profile': 'fliggy_h5',
        'login_url': 'https://market.m.taobao.com/app/trip/rx-traffic-search/pages/index?biz=flight&defaultBiz=flight',
        'default_domain': '.taobao.com',
        'auth_cookies': ('unb', 'tracknick'),
    },
    'tongcheng': {
        'slot': 'tongcheng',
        'platform': 'tongcheng',
        'surface': 'pc',
        'surface_label': 'PC',
        'name': '同程 PC',
        'profile': 'tongcheng',
        'login_url': 'https://www.ly.com/',
        'default_domain': '.ly.com',
        'auth_cookies': ('memberIdNew', 'cnUser'),
    },
    'tongcheng_h5': {
        'slot': 'tongcheng_h5',
        'platform': 'tongcheng',
        'surface': 'h5',
        'surface_label': 'H5',
        'name': '同程 H5',
        'profile': 'tongcheng_h5',
        'login_url': 'https://m.ly.com/',
        'default_domain': '.ly.com',
        'auth_cookies': ('memberIdNew', 'cnUser'),
    },
    'tuniu': {
        'slot': 'tuniu',
        'platform': 'tuniu',
        'surface': 'pc',
        'surface_label': 'PC',
        'name': '途牛 PC',
        'profile': 'tuniu',
        'login_url': 'https://passport.tuniu.com/login',
        'default_domain': '.tuniu.com',
        'auth_cookies': ('ssoUser', 'TUNIUmuser', 'tuniuuser'),
    },
    'tuniu_h5': {
        'slot': 'tuniu_h5',
        'platform': 'tuniu',
        'surface': 'h5',
        'surface_label': 'H5',
        'name': '途牛 H5',
        'profile': 'tuniu_h5',
        'login_url': 'https://m.tuniu.com/flight/',
        'default_domain': '.tuniu.com',
        'auth_cookies': ('ssoUser', 'TUNIUmuser', 'tuniuuser'),
    },
}

_UPSTREAM_LOCK = threading.Lock()
_UPSTREAM_CACHE: dict[str, Any] = {'loaded': False, 'error': None, 'mods': None}


def canonical_platform_id(platform_id: str) -> str:
    key = str(platform_id or '').strip().lower()
    return PLATFORM_ALIASES.get(key, key)


def load_upstream() -> tuple[bool, str | None, dict[str, Any] | None]:
    """Lazy-import vendored dengmeiluan/ticket-monitoring modules."""
    with _UPSTREAM_LOCK:
        if _UPSTREAM_CACHE['loaded']:
            return True, None, _UPSTREAM_CACHE['mods']
        if not VENDOR_ROOT.is_dir():
            err = f'未找到 ticket-monitoring 运行时目录: {VENDOR_ROOT}'
            _UPSTREAM_CACHE['error'] = err
            return False, err, None
        vendor_str = str(VENDOR_ROOT)
        if vendor_str not in sys.path:
            sys.path.insert(0, vendor_str)
        try:
            from crawlers import REGISTRY
            from crawlers.base import channel_slot
            from core.login_slots import LOGIN_SLOTS, slot_crawler, slot_profile
            mods = {
                'REGISTRY': REGISTRY,
                'channel_slot': channel_slot,
                'LOGIN_SLOTS': LOGIN_SLOTS,
                'slot_crawler': slot_crawler,
                'slot_profile': slot_profile,
            }
            _UPSTREAM_CACHE['loaded'] = True
            _UPSTREAM_CACHE['error'] = None
            _UPSTREAM_CACHE['mods'] = mods
            return True, None, mods
        except Exception as exc:
            err = f'{type(exc).__name__}: {exc}'
            _UPSTREAM_CACHE['error'] = err
            return False, err, None


def is_gui_available() -> bool:
    override = os.environ.get('TM_ALLOW_GUI', '').strip().lower()
    if override in {'0', 'false', 'no'}:
        return False
    if override in {'1', 'true', 'yes'}:
        return True
    if sys.platform in {'darwin', 'win32'}:
        return True
    return bool(os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY'))


def detect_browser_channel() -> str | None:
    """Detect installed desktop Chrome/Edge when GUI mode is enabled."""
    configured = os.environ.get('BROWSER_CHANNEL', 'auto').strip().lower()
    if configured in {'chrome', 'msedge'}:
        return configured
    if configured in {'', 'chromium', 'none'}:
        return None
    if not is_gui_available():
        return None
    if sys.platform == 'darwin':
        if Path('/Applications/Google Chrome.app').exists():
            return 'chrome'
        if Path('/Applications/Microsoft Edge.app').exists():
            return 'msedge'
    elif sys.platform == 'win32':
        for candidate in (
            Path(os.environ.get('PROGRAMFILES', ''), 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            Path(os.environ.get('PROGRAMFILES(X86)', ''), 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            Path(os.environ.get('PROGRAMFILES', ''), 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ):
            if str(candidate) and candidate.exists():
                return 'msedge' if 'Edge' in str(candidate) else 'chrome'
    else:
        for cmd, channel in (('google-chrome', 'chrome'), ('microsoft-edge', 'msedge')):
            if shutil.which(cmd):
                return channel
    return None


def _normalize_same_site(raw: Any) -> str:
    val = str(raw or '').strip().lower()
    if val in {'strict'}:
        return 'Strict'
    if val in {'none', 'no_restriction'}:
        return 'None'
    return 'Lax'


def _normalize_cookie_entry(item: dict[str, Any], default_domain: str) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    name = str(item.get('name') or '').strip()
    if not name:
        return None
    value = '' if item.get('value') is None else str(item.get('value'))
    domain = str(item.get('domain') or default_domain).strip()
    if not domain:
        domain = default_domain
    path = str(item.get('path') or '/').strip() or '/'
    raw_exp = item.get('expires')
    if raw_exp is None:
        raw_exp = item.get('expirationDate')
    expires: float = -1
    if raw_exp is not None and not isinstance(raw_exp, bool):
        try:
            expires = float(raw_exp)
        except (TypeError, ValueError):
            expires = -1
    return {
        'name': name,
        'value': value,
        'domain': domain,
        'path': path,
        'expires': expires,
        'httpOnly': bool(item.get('httpOnly')),
        'secure': bool(item.get('secure', True)),
        'sameSite': _normalize_same_site(item.get('sameSite')),
    }


def parse_cookie_input(slot: str, raw_text: str) -> dict[str, Any]:
    """Parse Playwright storage_state JSON, EditThisCookie JSON array, or raw Cookie header."""
    meta = SLOT_META.get(slot)
    if not meta:
        raise ValueError(f'未知登录槽位: {slot}')
    text = str(raw_text or '').strip()
    if not text:
        raise ValueError('Cookie 内容不能为空')

    default_domain = str(meta['default_domain'])
    cookies: list[dict[str, Any]] = []
    origins: list[Any] = []

    if text.startswith('{') or text.startswith('['):
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            raise ValueError(f'JSON 解析失败: {exc}') from None
        if isinstance(parsed, dict):
            raw_cookies = parsed.get('cookies')
            if not isinstance(raw_cookies, list):
                raise ValueError('session-state JSON 缺少 cookies 数组')
            for item in raw_cookies:
                norm = _normalize_cookie_entry(item, default_domain)
                if norm:
                    cookies.append(norm)
            if isinstance(parsed.get('origins'), list):
                origins = parsed['origins']
        elif isinstance(parsed, list):
            for item in parsed:
                norm = _normalize_cookie_entry(item, default_domain)
                if norm:
                    cookies.append(norm)
        else:
            raise ValueError('不支持的 JSON Cookie 格式')
    else:
        header = text
        if header.lower().startswith('cookie:'):
            header = header[7:].strip()
        for part in header.split(';'):
            chunk = part.strip()
            if not chunk or '=' not in chunk:
                continue
            name, value = chunk.split('=', 1)
            name = name.strip()
            value = value.strip()
            if not name:
                continue
            cookies.append({
                'name': name,
                'value': value,
                'domain': default_domain,
                'path': '/',
                'expires': -1,
                'httpOnly': False,
                'secure': True,
                'sameSite': 'Lax',
            })

    if not cookies:
        raise ValueError('未解析到有效的 Cookie 键值')

    return {
        'cookies': cookies,
        'origins': origins,
    }


def is_state_auth_valid(slot: str, state: dict[str, Any], auth_cookies: tuple[str, ...] | None = None) -> bool:
    meta = SLOT_META.get(slot)
    want = tuple(auth_cookies or (meta['auth_cookies'] if meta else ()))
    if not want or not isinstance(state, dict):
        return False
    now = time.time()
    for cookie in state.get('cookies') or []:
        if not isinstance(cookie, dict):
            continue
        if cookie.get('name') not in want:
            continue
        if not str(cookie.get('value') or '').strip():
            continue
        try:
            exp = float(cookie.get('expires', -1))
        except (TypeError, ValueError):
            exp = -1
        if exp > 0 and exp <= now:
            continue
        return True
    return False


def _clean_clock(raw: Any) -> str:
    text = str(raw or '').strip()
    if not text:
        return ''
    for token in text.split():
        if ':' in token:
            parts = token.split(':')
            if len(parts) >= 2 and parts[0].isdigit() and parts[1][:2].isdigit():
                h, m = int(parts[0]), int(parts[1][:2])
                if 0 <= h <= 23 and 0 <= m <= 59:
                    return f'{h:02d}:{m:02d}'
    return ''


def normalize_flight_prices(
    platform_id: str,
    prices: list[Any],
    from_code: str,
    to_code: str,
    travel_date: str,
) -> list[dict[str, Any]]:
    """Convert upstream FlightPrice objects into standardized ticket-scraper offer dicts."""
    plat = canonical_platform_id(platform_id)
    meta = PLATFORM_META.get(plat, {})
    channel_name = str(meta.get('name') or plat)
    default_url = str(meta.get('search_url') or '')
    offers: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str]] = set()

    def _push(row: dict[str, Any]):
        try:
            price_val = float(row.get('price') or 0)
        except (TypeError, ValueError):
            return
        if price_val <= 0:
            return
        price_str = f'{price_val:.2f}'
        flight_no = str(row.get('flight_no') or '').strip().upper()
        departure = _clean_clock(row.get('departure'))
        key = (plat, flight_no, departure, price_str)
        if key in seen:
            return
        seen.add(key)
        offers.append({
            'channel': plat,
            'channel_name': channel_name,
            'price': price_str,
            'tax_included': bool(row.get('tax_included')),
            'tax_amount': row.get('tax_amount'),
            'airport_fee': row.get('airport_fee'),
            'fuel_fee': row.get('fuel_fee'),
            'flight_no': flight_no,
            'airline': str(row.get('airline') or '').strip()[:40],
            'from_code': str(row.get('from_code') or from_code).strip().upper()[:3] or from_code,
            'to_code': str(row.get('to_code') or to_code).strip().upper()[:3] or to_code,
            'departure': departure,
            'arrival': _clean_clock(row.get('arrival')),
            'cabin': str(row.get('cabin') or '经济舱').strip()[:24] or '经济舱',
            'url': str(row.get('url') or default_url),
        })

    for item in prices or []:
        if isinstance(item, dict):
            dep_date = str(item.get('depart_date') or '')[:10]
            base_from = str(item.get('from_city') or from_code).upper()
            base_to = str(item.get('to_city') or to_code).upper()
            base_price = item.get('price')
            base_airline = item.get('airline') or ''
            base_fno = item.get('flight_no') or ''
            base_dep = item.get('depart_time') or ''
            base_arr = item.get('arrive_time') or ''
            extra_raw = item.get('extra') or ''
        else:
            dep_date = str(getattr(item, 'depart_date', '') or '')[:10]
            base_from = str(getattr(item, 'from_city', '') or from_code).upper()
            base_to = str(getattr(item, 'to_city', '') or to_code).upper()
            base_price = getattr(item, 'price', None)
            base_airline = getattr(item, 'airline', '') or ''
            base_fno = getattr(item, 'flight_no', '') or ''
            base_dep = getattr(item, 'depart_time', '') or ''
            base_arr = getattr(item, 'arrive_time', '') or ''
            extra_raw = getattr(item, 'extra', '') or ''

        if dep_date and travel_date and dep_date != travel_date:
            continue

        expanded = False
        if isinstance(extra_raw, str) and extra_raw.strip():
            try:
                parsed_extra = json.loads(extra_raw)
            except ValueError:
                parsed_extra = None
            if isinstance(parsed_extra, list) and parsed_extra:
                for sub in parsed_extra:
                    if not isinstance(sub, dict):
                        continue
                    _push({
                        'price': sub.get('price') or base_price,
                        'flight_no': sub.get('code') or sub.get('flight_no') or sub.get('flightNo') or base_fno,
                        'airline': sub.get('name') or sub.get('airline') or sub.get('airlineName') or base_airline,
                        'departure': sub.get('depTime') or sub.get('departure') or sub.get('dep_time') or base_dep,
                        'arrival': sub.get('arrTime') or sub.get('arrival') or sub.get('arr_time') or base_arr,
                        'from_code': sub.get('depAirport') or sub.get('from_code') or sub.get('depCode') or base_from,
                        'to_code': sub.get('arrAirport') or sub.get('to_code') or sub.get('arrCode') or base_to,
                        'cabin': sub.get('cabin') or '经济舱',
                        'tax_included': bool(sub.get('tax_included') or sub.get('taxIncluded')),
                        'tax_amount': sub.get('tax_amount'),
                        'airport_fee': sub.get('airport_fee'),
                        'fuel_fee': sub.get('fuel_fee'),
                        'url': sub.get('url') or default_url,
                    })
                    expanded = True

        if not expanded:
            _push({
                'price': base_price,
                'flight_no': base_fno,
                'airline': base_airline,
                'departure': base_dep,
                'arrival': base_arr,
                'from_code': base_from,
                'to_code': base_to,
                'cabin': '经济舱',
                'tax_included': False,
                'url': default_url,
            })

    offers.sort(key=lambda o: float(o['price']))
    return offers


class TicketMonitoringEngine:
    """Thread-safe controller for upstream crawlers and login slots."""

    def __init__(self, user_data_dir: Path | None = None):
        raw_dir = user_data_dir or Path(os.environ.get('USER_DATA_DIR', './user_data'))
        self.user_data_dir = raw_dir.resolve()
        self.user_data_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._logger = logging.getLogger('ticket_monitoring_bridge')
        if not self._logger.handlers:
            handler = logging.StreamHandler()
            handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
            self._logger.addHandler(handler)
            self._logger.setLevel(logging.INFO)
        self._login_sessions: dict[str, dict[str, Any]] = {}
        self._platform_runtime: dict[str, dict[str, Any]] = {
            pid: {'scraping': False, 'last_scrape_at': None, 'last_offer_count': 0, 'last_error': None, 'last_wall': None}
            for pid in PLATFORM_ORDER
        }

    def _config_path(self) -> Path:
        return self.user_data_dir / 'ota_config.json'

    def _load_config(self) -> dict[str, Any]:
        default_enabled = {pid: True for pid in PLATFORM_ORDER}
        env_proxy = os.environ.get('TICKET_MONITOR_PROXY', '').strip()
        try:
            raw = json.loads(self._config_path().read_text('utf-8'))
        except (OSError, ValueError):
            return {'enabled_platforms': default_enabled, 'proxy': env_proxy}
        enabled = dict(default_enabled)
        if isinstance(raw.get('enabled_platforms'), dict):
            for pid in PLATFORM_ORDER:
                if pid in raw['enabled_platforms']:
                    enabled[pid] = bool(raw['enabled_platforms'][pid])
        proxy = str(raw.get('proxy') if 'proxy' in raw else env_proxy).strip()
        return {'enabled_platforms': enabled, 'proxy': proxy}

    def _save_config(self, cfg: dict[str, Any]) -> None:
        self.user_data_dir.mkdir(parents=True, exist_ok=True)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(
                mode='w', encoding='utf-8', dir=self.user_data_dir, prefix='.ota-cfg-', suffix='.tmp', delete=False
            ) as fh:
                tmp = fh.name
                json.dump(cfg, fh, ensure_ascii=False, indent=2)
            os.replace(tmp, self._config_path())
        finally:
            if tmp and os.path.exists(tmp):
                os.unlink(tmp)

    def _build_crawler_config(self) -> dict[str, Any]:
        os.environ['TM_USER_DATA_DIR'] = str(self.user_data_dir)
        render_dir = self.user_data_dir / '_render'
        render_dir.mkdir(parents=True, exist_ok=True)
        os.environ['TM_RENDER_DIR'] = str(render_dir)
        cfg = self._load_config()
        browser_channel = detect_browser_channel() or ''
        return {
            'headless': not is_gui_available(),
            'timeout_seconds': 45,
            'delay_min': 1.5,
            'delay_max': 3.5,
            'debug': False,
            'user_data_dir': str(self.user_data_dir),
            'proxy': cfg.get('proxy', ''),
            'stealth': True,
            'browser_channel': browser_channel,
            'web': {
                'login_split_profiles': True,
                'login_inherit_pc_session': False,
            },
        }

    def _session_file(self, slot: str) -> Path:
        meta = SLOT_META[slot]
        return self.user_data_dir / meta['profile'] / 'session-state.json'

    def _read_slot_state(self, slot: str) -> dict[str, Any] | None:
        path = self._session_file(slot)
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text('utf-8'))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def _slot_status(self, slot: str) -> dict[str, Any]:
        meta = SLOT_META[slot]
        state = self._read_slot_state(slot)
        cookies = state.get('cookies', []) if isinstance(state, dict) and isinstance(state.get('cookies'), list) else []
        saved_at = 0
        if isinstance(state, dict):
            try:
                saved_at = int(float(state.get('saved_at') or 0))
            except (TypeError, ValueError):
                saved_at = 0
        auth_valid = is_state_auth_valid(slot, state or {})
        with self._lock:
            sess = self._login_sessions.get(slot)
            active_login = bool(sess and sess.get('thread') and sess['thread'].is_alive())
            login_phase = str(sess.get('phase') or '') if sess else ''
            login_error = sess.get('error') if sess else None
        return {
            'slot': slot,
            'platform': meta['platform'],
            'surface': meta['surface'],
            'surface_label': meta['surface_label'],
            'name': meta['name'],
            'login_url': meta['login_url'],
            'saved': state is not None,
            'auth_valid': auth_valid,
            'saved_at': saved_at,
            'cookie_count': len(cookies),
            'active_login': active_login,
            'login_phase': login_phase,
            'error': login_error,
        }

    def get_status(self) -> dict[str, Any]:
        ready, err, _ = load_upstream()
        cfg = self._load_config()
        platforms: list[dict[str, Any]] = []
        for pid in PLATFORM_ORDER:
            meta = PLATFORM_META[pid]
            slots = [self._slot_status(slot) for slot in meta['slots']]
            with self._lock:
                rt = dict(self._platform_runtime[pid])
            if any(s['auth_valid'] for s in slots):
                login_state = 'logged_in'
            elif rt.get('last_wall') in {'needs_login', 'verification_required'}:
                login_state = str(rt['last_wall'])
            else:
                login_state = 'not_logged_in'
            platforms.append({
                'id': pid,
                'name': meta['name'],
                'description': meta['description'],
                'enabled': bool(cfg['enabled_platforms'].get(pid, True)),
                'login_state': login_state,
                'scraping': bool(rt.get('scraping')),
                'last_scrape_at': rt.get('last_scrape_at'),
                'last_offer_count': int(rt.get('last_offer_count') or 0),
                'last_error': rt.get('last_error'),
                'slots': slots,
            })
        return {
            'ok': True,
            'configured': True,
            'engine': 'dengmeiluan/ticket-monitoring',
            'engine_ready': ready,
            'engine_error': err,
            'gui_available': is_gui_available(),
            'browser_channel': detect_browser_channel(),
            'proxy': cfg.get('proxy', ''),
            'platforms': platforms,
        }

    def update_config(
        self,
        *,
        enabled_platforms: dict[str, Any] | None = None,
        proxy: str | None = None,
    ) -> dict[str, Any]:
        cfg = self._load_config()
        if isinstance(enabled_platforms, dict):
            for raw_id, val in enabled_platforms.items():
                pid = canonical_platform_id(raw_id)
                if pid in PLATFORM_ORDER:
                    cfg['enabled_platforms'][pid] = bool(val)
        if proxy is not None:
            cleaned = str(proxy).strip()
            if cleaned and not (
                cleaned.startswith('http://')
                or cleaned.startswith('https://')
                or cleaned.startswith('socks5://')
            ):
                raise ValueError('代理地址必须以 http://、https:// 或 socks5:// 开头')
            cfg['proxy'] = cleaned
        self._save_config(cfg)
        return self.get_status()

    def import_session(self, slot: str, raw_text: str) -> dict[str, Any]:
        if slot not in SLOT_META:
            raise ValueError(f'未知登录槽位: {slot}')
        state = parse_cookie_input(slot, raw_text)
        auth_valid = is_state_auth_valid(slot, state)
        state['saved_at'] = time.time()
        session_path = self._session_file(slot)
        session_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(
                mode='w', encoding='utf-8', dir=session_path.parent, prefix='.session-state-', suffix='.tmp', delete=False
            ) as fh:
                tmp = fh.name
                json.dump(state, fh, ensure_ascii=False)
            os.replace(tmp, session_path)
        finally:
            if tmp and os.path.exists(tmp):
                os.unlink(tmp)

        plat = SLOT_META[slot]['platform']
        wall_file = self.user_data_dir / plat / 'login_wall.json'
        if wall_file.exists():
            wall_file.unlink(missing_ok=True)
        with self._lock:
            self._platform_runtime[plat]['last_wall'] = None
            if auth_valid:
                self._platform_runtime[plat]['last_error'] = None

        return {
            'ok': True,
            'slot': slot,
            'cookie_count': len(state['cookies']),
            'auth_valid': auth_valid,
            'warning': None if auth_valid else f'已保存 Cookie，但未检测到 {SLOT_META[slot]["name"]} 关键登录凭证，建议导入完整会话',
            'status': self.get_status(),
        }

    def export_session(self, slot: str) -> dict[str, Any]:
        if slot not in SLOT_META:
            raise ValueError(f'未知登录槽位: {slot}')
        state = self._read_slot_state(slot)
        if not state:
            raise FileNotFoundError(f'{SLOT_META[slot]["name"]} 尚无已保存会话')
        return {'ok': True, 'slot': slot, 'state': state}

    def clear_session(self, slot: str) -> dict[str, Any]:
        if slot not in SLOT_META:
            raise ValueError(f'未知登录槽位: {slot}')
        with self._lock:
            sess = self._login_sessions.get(slot)
            if sess and sess.get('done_evt'):
                sess['done_evt'].set()
        session_file = self._session_file(slot)
        if session_file.exists():
            session_file.unlink(missing_ok=True)
        plat = SLOT_META[slot]['platform']
        wall_file = self.user_data_dir / plat / 'login_wall.json'
        if wall_file.exists():
            wall_file.unlink(missing_ok=True)
        return {'ok': True, 'slot': slot, 'status': self.get_status()}

    def start_login(self, slot: str) -> dict[str, Any]:
        if slot not in SLOT_META:
            raise ValueError(f'未知登录槽位: {slot}')
        if not is_gui_available():
            return {
                'ok': False,
                'error': '当前为无头服务器环境，无法弹出登录窗口；请使用「导入 Cookie / 会话」',
                'status': self.get_status(),
            }
        ready, err, mods = load_upstream()
        if not ready or mods is None:
            return {'ok': False, 'error': f'采集引擎未就绪: {err}', 'status': self.get_status()}

        with self._lock:
            existing = self._login_sessions.get(slot)
            if existing and existing.get('thread') and existing['thread'].is_alive():
                return {
                    'ok': False,
                    'error': '登录窗口已打开，请在窗口中完成登录后点击「我已登录完成」',
                    'status': self.get_status(),
                }
            done_evt = threading.Event()
            ready_evt = threading.Event()
            session = {
                'done_evt': done_evt,
                'ready_evt': ready_evt,
                'phase': 'opening',
                'error': None,
                'saved': False,
                'thread': None,
            }
            self._login_sessions[slot] = session

        cfg = self._build_crawler_config()
        cfg['headless'] = False
        plat = SLOT_META[slot]['platform']
        slot_crawler = mods['slot_crawler']
        channel_slot = mods['channel_slot']

        def _worker():
            try:
                crawler = slot_crawler(slot, cfg, self._logger)
                with channel_slot(plat):
                    session['phase'] = 'waiting_user'
                    confirmed = crawler._login_window(done_evt, idx=0, timeout_s=600, ready_evt=ready_evt)
                session['saved'] = bool(confirmed)
                session['phase'] = 'saved' if confirmed else 'closed'
                if not confirmed:
                    session['error'] = '登录窗口已关闭，未点「我已登录完成」确认保存'
            except Exception as exc:
                session['error'] = str(exc)
                session['phase'] = 'error'
            finally:
                ready_evt.set()

        thread = threading.Thread(target=_worker, name=f'tm-login-{slot}', daemon=True)
        session['thread'] = thread
        thread.start()
        ready_evt.wait(timeout=15)

        if session.get('error') and not thread.is_alive():
            return {'ok': False, 'error': session['error'], 'status': self.get_status()}
        return {'ok': True, 'slot': slot, 'status': self.get_status()}

    def finish_login(self, slot: str) -> dict[str, Any]:
        if slot not in SLOT_META:
            raise ValueError(f'未知登录槽位: {slot}')
        with self._lock:
            session = self._login_sessions.get(slot)
        if not session:
            state = self._read_slot_state(slot)
            if state and is_state_auth_valid(slot, state):
                return {'ok': True, 'slot': slot, 'saved': True, 'status': self.get_status()}
            return {'ok': False, 'error': '当前没有正在进行的登录窗口', 'status': self.get_status()}

        session['phase'] = 'saving'
        session['done_evt'].set()
        thread = session.get('thread')
        if thread:
            thread.join(timeout=15)

        saved = bool(session.get('saved'))
        err = session.get('error')
        if not thread or not thread.is_alive():
            with self._lock:
                self._login_sessions.pop(slot, None)
        return {
            'ok': saved and not err,
            'slot': slot,
            'saved': saved,
            'error': err,
            'status': self.get_status(),
        }

    def scrape_route(
        self,
        from_code: str,
        to_code: str,
        travel_date: str,
        platforms: list[str] | None = None,
    ) -> dict[str, Any]:
        ready, err, mods = load_upstream()
        if not ready or mods is None:
            return {'ok': False, 'error': f'采集引擎未就绪: {err}', 'offers': [], 'status': self.get_status()}

        cfg = self._load_config()
        crawler_cfg = self._build_crawler_config()
        if platforms:
            targets = [canonical_platform_id(p) for p in platforms]
            targets = [p for p in targets if p in PLATFORM_ORDER]
        else:
            targets = [p for p in PLATFORM_ORDER if cfg['enabled_platforms'].get(p, True)]

        REGISTRY = mods['REGISTRY']
        channel_slot = mods['channel_slot']
        all_offers: list[dict[str, Any]] = []

        for pid in targets:
            crawler_cls = REGISTRY.get(pid)
            if crawler_cls is None:
                continue
            with self._lock:
                self._platform_runtime[pid]['scraping'] = True
                self._platform_runtime[pid]['last_error'] = None
            try:
                crawler = crawler_cls(crawler_cfg, self._logger)
                with channel_slot(pid):
                    raw_prices = crawler.safe_fetch(from_code, to_code, [travel_date]) or []
                offers = normalize_flight_prices(pid, raw_prices, from_code, to_code, travel_date)
                all_offers.extend(offers)

                paths = getattr(crawler, 'paths', None) or []
                has_login_wall = any(isinstance(p, dict) and p.get('status') == 'login' for p in paths)
                has_block_wall = any(isinstance(p, dict) and p.get('status') == 'blocked' for p in paths)
                last_detail = next(
                    (
                        str(p.get('detail') or '')
                        for p in reversed(paths)
                        if isinstance(p, dict) and p.get('detail')
                    ),
                    '',
                )
                with self._lock:
                    rt = self._platform_runtime[pid]
                    rt['last_scrape_at'] = int(datetime.now(timezone.utc).timestamp())
                    rt['last_offer_count'] = len(offers)
                    if offers:
                        rt['last_wall'] = None
                        rt['last_error'] = None
                    elif has_login_wall:
                        rt['last_wall'] = 'needs_login'
                        rt['last_error'] = last_detail or '需要登录平台账号'
                    elif has_block_wall:
                        rt['last_wall'] = 'verification_required'
                        rt['last_error'] = last_detail or '触发安全验证或风控拦截'
                    else:
                        rt['last_wall'] = None
                        rt['last_error'] = last_detail or '暂未采集到报价（可能无直飞或需刷新登录态）'
            except Exception as exc:
                with self._lock:
                    rt = self._platform_runtime[pid]
                    rt['last_scrape_at'] = int(datetime.now(timezone.utc).timestamp())
                    rt['last_offer_count'] = 0
                    rt['last_error'] = str(exc)[:180]
            finally:
                with self._lock:
                    self._platform_runtime[pid]['scraping'] = False

        all_offers.sort(key=lambda o: float(o['price']))
        return {'ok': True, 'offers': all_offers, 'status': self.get_status()}


_ENGINE_LOCK = threading.Lock()
_ENGINE_CACHE: tuple[Path, TicketMonitoringEngine] | None = None


def get_engine() -> TicketMonitoringEngine:
    global _ENGINE_CACHE
    target = Path(os.environ.get('USER_DATA_DIR', './user_data')).resolve()
    with _ENGINE_LOCK:
        if _ENGINE_CACHE is None or _ENGINE_CACHE[0] != target:
            _ENGINE_CACHE = (target, TicketMonitoringEngine(target))
        return _ENGINE_CACHE[1]
