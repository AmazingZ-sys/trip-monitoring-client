from datetime import date
from hashlib import sha256
from hmac import compare_digest, digest
from pathlib import Path
from threading import Thread
from time import time

from flask import Flask, jsonify, render_template, request, send_from_directory, session

from .auth import (
    AuthConfigError,
    LoginThrottle,
    build_updated_auth_config,
    check_credentials,
    issue_token,
    load_effective_auth,
    public_auth_settings,
    verify_token,
)
from .cors import apply_cors_headers, parse_cors_origins
from .notify import CHANNEL_FIELDS, channel_ready, configured_channels, environment_settings
from .providers.ticket_monitor import proxy_ota_request, sync_watch_dates
from .push_settings import load_settings, public_settings, validate_update
from .routes import CITY_CATALOG, ctrip_search_url, load_route_settings, route_key, validate_route_update
from .schedule_settings import load_schedule_settings, parse_clock, public_schedule_settings, validate_schedule_update
from .source_settings import (
    load_source_keys,
    public_source_settings,
    public_ticket_monitor_settings,
    validate_source_update,
    validate_ticket_monitor_update,
)
from .version import APP_VERSION
from .worker import shanghai_now


MAX_DATES = 60
MAX_REQUEST_SIZE = 512 * 1024
PUBLIC_API_PATHS = frozenset({'/api/auth/status', '/api/auth/login', '/api/login'})


def create_app(db, worker, password='', secure_cookie=False, trusted_hosts=None, cors_origins=None, static_dir=None):
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=db.session_key,
        MAX_CONTENT_LENGTH=MAX_REQUEST_SIZE,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE='Lax',
        SESSION_COOKIE_SECURE=secure_cookie,
        TRUSTED_HOSTS=trusted_hosts or ['localhost', '127.0.0.1', '[::1]'],
    )
    cors_allowed = parse_cors_origins(cors_origins)
    throttle = LoginThrottle()
    static_root = Path(static_dir).resolve() if static_dir else None
    has_built_spa = bool(static_root and (static_root / 'index.html').is_file())

    def session_tag_for(auth_cfg: dict) -> str:
        raw = f"{auth_cfg['username']}:{auth_cfg['token_version']}".encode('utf-8')
        return digest(bytes.fromhex(db.session_key), raw, sha256).hex()

    def authorized(auth_cfg: dict | None = None) -> bool:
        cfg = load_effective_auth(db, password) if auth_cfg is None else auth_cfg
        if not cfg['enabled']:
            return True
        header = request.headers.get('Authorization', '')
        if header.startswith('Bearer '):
            token = header[7:].strip()
            return bool(token) and bool(verify_token(db.session_key, token, cfg))
        saved = session.get('admin', '')
        return bool(saved) and compare_digest(saved, session_tag_for(cfg))

    @app.before_request
    def access():
        if request.method == 'OPTIONS' and (request.path.startswith('/api/') or request.path == '/healthz'):
            return '', 204
        if not request.path.startswith('/api/'):
            return None
        if request.method not in ('GET', 'HEAD', 'OPTIONS') and request.headers.get('X-Farewatch') != '1':
            return jsonify(error='请求校验失败，请刷新页面'), 403
        if request.path in PUBLIC_API_PATHS:
            return None
        cfg = load_effective_auth(db, password)
        if not authorized(cfg):
            return jsonify(error='请先登录'), 401

    @app.after_request
    def response_headers(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; connect-src 'self' http: https:; img-src 'self' data:; "
            "style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        if request.endpoint != 'static' and not (has_built_spa and request.path.startswith('/assets/')):
            response.headers['Cache-Control'] = 'no-store'
        return apply_cors_headers(response, request.headers.get('Origin'), cors_allowed)

    @app.get('/')
    def index():
        if has_built_spa:
            return send_from_directory(static_root, 'index.html')
        template_file = Path(app.root_path, app.template_folder or 'templates', 'index.html')
        if template_file.is_file():
            return render_template('index.html', login=not authorized(), demo=worker.demo)
        return {'service': 'trip-monitoring-client', 'status': 'ok', 'version': APP_VERSION}

    @app.get('/<path:asset_path>')
    def spa_or_asset(asset_path):
        if asset_path.startswith('api/') or asset_path == 'healthz':
            return jsonify(error='Not found'), 404
        if has_built_spa:
            candidate = (static_root / asset_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(static_root):
                return send_from_directory(static_root, asset_path)
            return send_from_directory(static_root, 'index.html')
        return jsonify(error='Not found'), 404

    @app.get('/healthz')
    def health():
        with db.connection() as conn:
            conn.execute('SELECT COUNT(*) FROM settings').fetchone()
        return {'status': 'ok', 'version': APP_VERSION}

    @app.get('/api/auth/status')
    def auth_status():
        cfg = load_effective_auth(db, password)
        authed = authorized(cfg)
        return {
            'auth_enabled': cfg['enabled'],
            'authenticated': authed,
            'username': cfg['username'] if authed else None,
            'demo': worker.demo,
            'version': APP_VERSION,
        }

    def _handle_login():
        client_key = request.remote_addr or 'local'
        retry_after = throttle.check(client_key)
        if retry_after > 0:
            return jsonify(error=f'登录失败次数过多，请 {retry_after} 秒后再试'), 429
        cfg = load_effective_auth(db, password)
        if not cfg['enabled']:
            return {'ok': True, 'auth_enabled': False, 'username': cfg['username'], 'token': None, 'expires_at': None}
        data = request.get_json(silent=True)
        provided_password = data.get('password') if isinstance(data, dict) else None
        provided_username = data.get('username') if isinstance(data, dict) else None
        if provided_username is not None and not isinstance(provided_username, str):
            return jsonify(error='账号格式无效'), 400
        if not isinstance(provided_password, str) or not check_credentials(cfg, provided_username, provided_password):
            throttle.record_failure(client_key)
            return jsonify(error='账号或密码不正确'), 401
        throttle.reset(client_key)
        session.clear()
        session['admin'] = session_tag_for(cfg)
        token, expires_at = issue_token(db.session_key, cfg)
        return {
            'ok': True,
            'auth_enabled': True,
            'username': cfg['username'],
            'token': token,
            'expires_at': expires_at,
        }

    @app.post('/api/auth/login')
    def auth_login():
        return _handle_login()

    @app.post('/api/login')
    def legacy_login():
        return _handle_login()

    def _handle_logout():
        data = request.get_json(silent=True) if request.is_json else {}
        revoke_all = isinstance(data, dict) and bool(data.get('revoke_all'))
        if revoke_all and not password:
            cfg = load_effective_auth(db, '')
            if cfg['enabled']:
                db.update_auth_config({
                    'enabled': True,
                    'username': cfg['username'],
                    'password_hash': cfg['password_hash'],
                    'token_version': int(cfg['token_version']) + 1,
                })
        session.clear()
        return {'ok': True}

    @app.post('/api/auth/logout')
    def auth_logout():
        return _handle_logout()

    @app.post('/api/logout')
    def legacy_logout():
        return _handle_logout()

    @app.get('/api/auth/settings')
    def get_auth_settings():
        cfg = load_effective_auth(db, password)
        return {**public_auth_settings(cfg), 'locked_by_override': bool(password)}

    @app.put('/api/auth/settings')
    def set_auth_settings():
        if password:
            return jsonify(error='当前由启动参数锁定密码，请在环境变量中修改'), 400
        current = load_effective_auth(db, '')
        try:
            new_cfg, _ = build_updated_auth_config(current, request.get_json(silent=True))
        except AuthConfigError as exc:
            return jsonify(error=str(exc)), 400
        db.update_auth_config(new_cfg)
        effective = load_effective_auth(db, '')
        token = None
        expires_at = None
        if effective['enabled']:
            token, expires_at = issue_token(db.session_key, effective)
            session['admin'] = session_tag_for(effective)
        else:
            session.clear()
        return {**public_auth_settings(effective), 'token': token, 'expires_at': expires_at}

    @app.get('/api/state')
    def state():
        cfg = load_effective_auth(db, password)
        route = load_route_settings(db)
        sched = load_schedule_settings(db, getattr(worker, 'default_schedule', worker.schedule))
        return {
            **db.state(shanghai_now().date().isoformat()),
            'schedule': sched['check_at'],
            'schedule_settings': sched,
            'route': route,
            'channels': configured_channels(load_settings(db)),
            'links': {
                'flight': ctrip_search_url(route),
                'rail': 'https://www.12306.cn/',
            },
            'can_logout': cfg['enabled'],
            'auth_enabled': cfg['enabled'],
            'username': cfg['username'] if cfg['enabled'] else None,
            'demo': worker.demo,
        }

    @app.get('/api/route')
    def get_route_settings():
        return {'route': load_route_settings(db), 'cities': CITY_CATALOG}

    @app.put('/api/route')
    def set_route_settings():
        previous = load_route_settings(db)
        try:
            next_route = validate_route_update(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        changed = route_key(previous) != route_key(next_route)
        saved = db.update_route_settings(next_route)
        if changed:
            db.clear_observations_for_route_change(int(time()))
            today = shanghai_now().date().isoformat()
            active_days = [row['date'] for row in db.state(today)['dates'] if row['date'] >= today]
            if active_days:
                keys = load_source_keys(db)
                if keys.get('ticket_monitor_url'):
                    Thread(
                        target=sync_watch_dates,
                        args=(active_days,),
                        kwargs={'keys': keys, 'route': saved},
                        daemon=True,
                    ).start()
            worker.check_wake.set()
        return {'route': saved, 'cleared_cache': changed}

    @app.get('/api/schedule')
    def get_schedule_settings():
        return public_schedule_settings(db, getattr(worker, 'default_schedule', worker.schedule))

    @app.put('/api/schedule')
    def set_schedule_settings():
        try:
            changes = validate_schedule_update(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        db.update_schedule_settings(changes)
        updated = public_schedule_settings(db, getattr(worker, 'default_schedule', worker.schedule))
        worker.schedule = parse_clock(updated['check_at'])
        worker.check_wake.set()
        return updated

    @app.post('/api/dates')
    def add_dates():
        data = request.get_json(silent=True)
        values = data.get('dates') if isinstance(data, dict) else None
        if not isinstance(values, list) or not 1 <= len(values) <= MAX_DATES:
            return jsonify(error=f'请提供 1 至 {MAX_DATES} 个出发日期'), 400
        today = shanghai_now().date().isoformat()
        try:
            days = sorted({parse_day(value) for value in values})
            if days[0] < today:
                return jsonify(error='出发日期不能早于今天'), 400
            db.add_dates(days, today, MAX_DATES)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        worker.check_wake.set()
        keys = load_source_keys(db)
        if keys.get('ticket_monitor_url'):
            route = load_route_settings(db)
            Thread(target=sync_watch_dates, args=(days,), kwargs={'keys': keys, 'route': route}, daemon=True).start()
        return {'dates': days}, 201

    @app.delete('/api/dates/<day>')
    def remove_date(day):
        try:
            db.delete_date(parse_day(day))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        worker.check_wake.set()
        return {'ok': True}

    @app.post('/api/check')
    def check():
        now = shanghai_now()
        run_id, status = db.enqueue_run('manual', now.date().isoformat(), int(now.timestamp()))
        if not run_id:
            return jsonify(error='请先添加未过期的出发日期'), 400
        worker.check_wake.set()
        return {'id': run_id, 'status': status}, 202

    @app.post('/api/notify/test')
    def test_push():
        channel = None
        if request.is_json:
            body = request.get_json(silent=True)
            if not isinstance(body, dict):
                return jsonify(error='测试推送参数无效'), 400
            channel = body.get('channel')
        if channel is not None:
            if not isinstance(channel, str) or channel not in CHANNEL_FIELDS:
                return jsonify(error='请选择有效的测试渠道'), 400
            settings = load_settings(db)
            if not channel_ready(channel, settings['channels'].get(channel, {})):
                return jsonify(error='请先保存该渠道所需的配置'), 400
        route = load_route_settings(db)
        test_title = f"{route['from_name']} → {route['to_name']} · 测试推送"
        if not db.enqueue_test(int(time()), target_channel=channel, title=test_title):
            return jsonify(error='请间隔 30 秒再发送测试推送'), 429
        worker.push_wake.set()
        return {'ok': True}, 202

    @app.get('/api/notify/settings')
    def get_notify_settings():
        return public_settings(load_settings(db))

    @app.put('/api/notify/settings')
    def set_notify_settings():
        try:
            order, changes = validate_update(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        saved = db.update_push_settings(order, changes, environment_settings())
        worker.push_wake.set()
        return public_settings(saved)

    @app.get('/api/source-settings')
    def get_source_settings():
        return public_source_settings(db.get_source_keys())

    @app.put('/api/source-settings')
    def set_source_settings():
        try:
            changes = validate_source_update(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        return public_source_settings(db.update_source_keys(changes))

    @app.get('/api/ticket-monitor/settings')
    def get_ticket_monitor_settings():
        return public_ticket_monitor_settings(db)

    @app.put('/api/ticket-monitor/settings')
    def set_ticket_monitor_settings():
        try:
            changes = validate_ticket_monitor_update(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        db.update_ticket_monitor_settings(changes)
        return public_ticket_monitor_settings(db)

    def _ota_proxy(bridge_path: str, method: str = 'POST', body: dict | None = None):
        keys = load_source_keys(db)
        if not keys.get('ticket_monitor_url'):
            return jsonify(error='请先配置采集服务地址'), 400
        code, payload = proxy_ota_request(bridge_path, method=method, body=body, keys=keys)
        return jsonify(payload), code

    @app.get('/api/ticket-monitor/ota/status')
    def get_ota_status():
        keys = load_source_keys(db)
        if not keys.get('ticket_monitor_url'):
            return {
                'ok': False,
                'configured': False,
                'engine': 'dengmeiluan/ticket-monitoring',
                'engine_ready': False,
                'engine_error': '未配置采集服务地址',
                'gui_available': False,
                'browser_channel': None,
                'proxy': '',
                'platforms': [],
            }
        code, payload = proxy_ota_request('/api/ota/status', method='GET', keys=keys)
        if code == 200 and 'configured' not in payload:
            payload['configured'] = True
        return jsonify(payload), code

    @app.put('/api/ticket-monitor/ota/platforms')
    def update_ota_platforms():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify(error='请求体格式无效'), 400
        return _ota_proxy('/api/ota/platforms', method='PUT', body=data)

    @app.post('/api/ticket-monitor/ota/login/start')
    def start_ota_login():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not str(data.get('slot') or '').strip():
            return jsonify(error='请指定登录槽位'), 400
        return _ota_proxy('/api/ota/login/start', body={'slot': str(data['slot']).strip()})

    @app.post('/api/ticket-monitor/ota/login/finish')
    def finish_ota_login():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not str(data.get('slot') or '').strip():
            return jsonify(error='请指定登录槽位'), 400
        return _ota_proxy('/api/ota/login/finish', body={'slot': str(data['slot']).strip()})

    @app.post('/api/ticket-monitor/ota/session/import')
    def import_ota_session():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not str(data.get('slot') or '').strip():
            return jsonify(error='请指定登录槽位'), 400
        return _ota_proxy(
            '/api/ota/session/import',
            body={
                'slot': str(data['slot']).strip(),
                'raw': str(data.get('raw') or data.get('cookies') or ''),
            },
        )

    @app.post('/api/ticket-monitor/ota/session/export')
    def export_ota_session():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not str(data.get('slot') or '').strip():
            return jsonify(error='请指定登录槽位'), 400
        return _ota_proxy('/api/ota/session/export', body={'slot': str(data['slot']).strip()})

    @app.post('/api/ticket-monitor/ota/session/clear')
    def clear_ota_session():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not str(data.get('slot') or '').strip():
            return jsonify(error='请指定登录槽位'), 400
        return _ota_proxy('/api/ota/session/clear', body={'slot': str(data['slot']).strip()})

    @app.post('/api/ticket-monitor/ota/test-scrape')
    def test_ota_scrape():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify(error='请求体格式无效'), 400
        travel_date = str(data.get('date') or '').strip()[:10]
        if not travel_date:
            return jsonify(error='请指定测试出发日期'), 400
        route = load_route_settings(db)
        body = {
            'from': str(data.get('from') or route['from_code']).upper(),
            'to': str(data.get('to') or route['to_code']).upper(),
            'date': travel_date,
            'from_airports': data.get('from_airports') or route['from_airports'],
            'to_airports': data.get('to_airports') or route['to_airports'],
            'platforms': data.get('platforms'),
        }
        return _ota_proxy('/api/ota/test-scrape', body=body)

    return app


def parse_day(value):
    try:
        parsed = date.fromisoformat(value).isoformat()
        if parsed == value:
            return parsed
    except (TypeError, ValueError):
        pass
    raise ValueError('日期格式应为 YYYY-MM-DD，例如 2026-12-04')
