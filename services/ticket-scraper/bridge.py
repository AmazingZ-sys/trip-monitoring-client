"""Lightweight bridge service adapting dengmeiluan/ticket-monitoring and Electron OTA data for farewatch."""

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from threading import Lock
from urllib.error import URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen


DEFAULT_HOST = '127.0.0.1'
DEFAULT_PORT = 8766
DEFAULT_MAX_AGE = 21600  # 6 hours
DEFAULT_LIVE_TTL = 1800  # 30 minutes for live Electron scraping

CITY_AIRPORTS = {
    'BJS': ('PEK', 'PKX', 'BJS'),
    'SHA': ('SHA', 'PVG', 'SHA'),
    'CTU': ('CTU', 'TFU', 'CTU'),
}

_watch_lock = Lock()
_scrape_lock = Lock()


def detect_browser_channel() -> str | None:
    """Detect installed desktop Chrome/Edge or Playwright Chromium without bundling extra 200MB."""
    configured = os.environ.get('BROWSER_CHANNEL', 'auto').strip().lower()
    if configured in {'chrome', 'msedge'}:
        return configured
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
        for cmd, channel in (('google-chrome', 'chrome'), ('microsoft-edge', 'msedge'), ('chromium', 'chromium')):
            if shutil.which(cmd):
                return channel
    return None


def _connect_db(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS watched_routes (
            travel_date TEXT NOT NULL,
            from_code TEXT NOT NULL,
            to_code TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (travel_date, from_code, to_code)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS scraped_offers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            travel_date TEXT NOT NULL,
            from_code TEXT NOT NULL,
            to_code TEXT NOT NULL,
            channel TEXT NOT NULL,
            channel_name TEXT NOT NULL,
            price TEXT NOT NULL,
            tax_included INTEGER NOT NULL DEFAULT 0,
            tax_amount TEXT,
            airport_fee TEXT,
            fuel_fee TEXT,
            flight_no TEXT,
            airline TEXT,
            departure TEXT,
            arrival TEXT,
            cabin TEXT,
            url TEXT,
            fetched_at INTEGER NOT NULL
        )
        """
    )
    conn.commit()
    return conn


def _expand_codes(code: str, explicit_airports: list[str] | None = None) -> tuple[str, ...]:
    codes: list[str] = []
    upper = (code or '').strip().upper()
    if upper:
        codes.append(upper)
        for item in CITY_AIRPORTS.get(upper, ()):
            if item not in codes:
                codes.append(item)
    for item in explicit_airports or []:
        c = item.strip().upper()
        if c and c not in codes:
            codes.append(c)
    return tuple(codes) or ('',)


def query_local_offers(
    db_path: Path,
    from_code: str,
    to_code: str,
    travel_date: str,
    max_age: int,
    *,
    from_airports: list[str] | None = None,
    to_airports: list[str] | None = None,
) -> list[dict]:
    if not db_path.exists():
        return []
    now = int(datetime.now(timezone.utc).timestamp())
    cutoff = now - max(0, max_age)
    from_codes = _expand_codes(from_code, from_airports)
    to_codes = _expand_codes(to_code, to_airports)
    from_ph = ','.join('?' for _ in from_codes)
    to_ph = ','.join('?' for _ in to_codes)
    with _connect_db(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM scraped_offers
            WHERE travel_date = ? AND from_code IN ({from_ph}) AND to_code IN ({to_ph}) AND fetched_at >= ?
            ORDER BY CAST(price AS REAL) ASC, fetched_at DESC
            """,
            (travel_date, *from_codes, *to_codes, cutoff),
        ).fetchall()
    return [
        {
            'channel': row['channel'],
            'channel_name': row['channel_name'],
            'price': row['price'],
            'tax_included': bool(row['tax_included']),
            'tax_amount': row['tax_amount'],
            'airport_fee': row['airport_fee'],
            'fuel_fee': row['fuel_fee'],
            'flight_no': row['flight_no'] or '',
            'airline': row['airline'] or '',
            'from_code': row['from_code'],
            'to_code': 'PEK' if row['to_code'] == 'BJS' else row['to_code'],
            'departure': row['departure'] or '',
            'arrival': row['arrival'] or '',
            'cabin': row['cabin'] or '经济舱',
            'url': row['url'] or '',
            'fetched_at': row['fetched_at'],
        }
        for row in rows
    ]


def save_scraped_offers(
    db_path: Path,
    from_code: str,
    to_code: str,
    travel_date: str,
    offers: list[dict],
    *,
    from_airports: list[str] | None = None,
    to_airports: list[str] | None = None,
) -> int:
    """Persist scraped offers into SQLite, replacing previous rows for the same route/date/channel."""
    if not travel_date or not isinstance(offers, list):
        return 0
    now = int(datetime.now(timezone.utc).timestamp())
    from_codes = _expand_codes(from_code, from_airports)
    to_codes = _expand_codes(to_code, to_airports)
    channels = sorted({str(item.get('channel') or 'ota').strip().lower() for item in offers if isinstance(item, dict)})

    rows_to_insert = []
    for item in offers:
        if not isinstance(item, dict):
            continue
        price = item.get('price')
        if price is None or str(price).strip() == '':
            continue
        channel = str(item.get('channel') or 'ota').strip().lower()
        channel_name = str(item.get('channel_name') or channel or 'OTA').strip()
        item_from = str(item.get('from_code') or from_code).strip().upper()
        item_to = str(item.get('to_code') or to_code).strip().upper()
        rows_to_insert.append((
            travel_date,
            item_from,
            item_to,
            channel,
            channel_name,
            str(price).strip(),
            1 if item.get('tax_included') else 0,
            str(item['tax_amount']) if item.get('tax_amount') is not None else None,
            str(item['airport_fee']) if item.get('airport_fee') is not None else None,
            str(item['fuel_fee']) if item.get('fuel_fee') is not None else None,
            str(item.get('flight_no') or ''),
            str(item.get('airline') or ''),
            str(item.get('departure') or ''),
            str(item.get('arrival') or ''),
            str(item.get('cabin') or '经济舱'),
            str(item.get('url') or ''),
            now,
        ))

    with _watch_lock, _connect_db(db_path) as conn:
        if channels:
            from_ph = ','.join('?' for _ in from_codes)
            to_ph = ','.join('?' for _ in to_codes)
            ch_ph = ','.join('?' for _ in channels)
            conn.execute(
                f"""
                DELETE FROM scraped_offers
                WHERE travel_date = ? AND from_code IN ({from_ph}) AND to_code IN ({to_ph}) AND channel IN ({ch_ph})
                """,
                (travel_date, *from_codes, *to_codes, *channels),
            )
        if rows_to_insert:
            conn.executemany(
                """
                INSERT INTO scraped_offers (
                    travel_date, from_code, to_code, channel, channel_name,
                    price, tax_included, tax_amount, airport_fee, fuel_fee,
                    flight_no, airline, departure, arrival, cabin, url, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
        conn.commit()
    return len(rows_to_insert)


def trigger_electron_scrape(
    electron_url: str,
    *,
    token: str = '',
    from_code: str,
    to_code: str,
    travel_date: str,
    from_name: str = '',
    to_name: str = '',
    from_airports: list[str] | None = None,
    to_airports: list[str] | None = None,
) -> list[dict]:
    if not electron_url or not travel_date:
        return []
    body = json.dumps({
        'from': from_code,
        'to': to_code,
        'date': travel_date,
        'from_name': from_name,
        'to_name': to_name,
        'from_airports': from_airports or [from_code],
        'to_airports': to_airports or [to_code],
    }, ensure_ascii=False).encode('utf-8')
    headers = {'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    req = Request(f"{electron_url.rstrip('/')}/scrape", data=body, headers=headers, method='POST')
    try:
        with urlopen(req, timeout=40) as resp:
            payload = json.loads(resp.read(4 * 1024 * 1024))
    except (URLError, OSError, ValueError):
        return []
    offers = payload.get('offers')
    return offers if isinstance(offers, list) else []


def query_upstream_ticket_monitoring(
    upstream_url: str,
    from_code: str,
    to_code: str,
    travel_date: str,
    *,
    from_airports: list[str] | None = None,
    to_airports: list[str] | None = None,
) -> list[dict]:
    """Read /api/state from a running dengmeiluan/ticket-monitoring instance if configured."""
    if not upstream_url:
        return []
    req = Request(f"{upstream_url.rstrip('/')}/api/state", headers={'Accept': 'application/json'})
    try:
        with urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read(4 * 1024 * 1024))
    except (URLError, OSError, ValueError):
        return []
    rows = payload.get('flights') or payload.get('rows') or payload.get('prices') or []
    if not isinstance(rows, list):
        return []
    allowed_from = set(_expand_codes(from_code, from_airports))
    allowed_to = set(_expand_codes(to_code, to_airports))
    offers = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        dep_date = str(item.get('date') or item.get('dep_date') or item.get('travel_date') or '')[:10]
        if dep_date and dep_date != travel_date:
            continue
        item_from = str(item.get('from_code') or item.get('from') or from_code).upper()
        item_to = str(item.get('to_code') or item.get('to') or to_code).upper()
        if item_from not in allowed_from or item_to not in allowed_to:
            continue
        price = item.get('price') or item.get('total_price') or item.get('fare')
        if price is None:
            continue
        offers.append({
            'channel': str(item.get('channel') or 'ota'),
            'channel_name': str(item.get('channel_name') or item.get('channel') or 'ticket-monitoring'),
            'price': str(price),
            'tax_included': bool(item.get('tax_included')),
            'tax_amount': item.get('tax_amount'),
            'airport_fee': item.get('airport_fee'),
            'fuel_fee': item.get('fuel_fee'),
            'flight_no': str(item.get('flight_no') or item.get('flight_number') or ''),
            'airline': str(item.get('airline') or ''),
            'from_code': item_from,
            'to_code': 'PEK' if item_to == 'BJS' else item_to,
            'departure': str(item.get('departure') or item.get('dep_time') or ''),
            'arrival': str(item.get('arrival') or item.get('arr_time') or ''),
            'cabin': str(item.get('cabin') or '经济舱'),
            'url': str(item.get('url') or ''),
        })
    return offers


def dispatch_request(method: str, raw_path: str, auth_header: str = '', raw_body: bytes = b'') -> tuple[int, dict]:
    parsed = urlsplit(raw_path)
    electron_url = os.environ.get('ELECTRON_SCRAPER_URL', '').strip()
    electron_token = os.environ.get('ELECTRON_SCRAPER_TOKEN', '').strip()

    if method == 'GET' and parsed.path == '/healthz':
        return 200, {
            'status': 'ok',
            'browser_channel': detect_browser_channel(),
            'upstream_url': bool(os.environ.get('TICKET_MONITOR_UPSTREAM_URL', '').strip()),
            'electron_scraper': bool(electron_url),
        }

    expected = os.environ.get('SCRAPER_TOKEN', '').strip()
    if expected and auth_header != f'Bearer {expected}':
        return 401, {'error': 'Unauthorized'}

    db_path = Path(os.environ.get('SCRAPER_DB_PATH', './data/scraper.db')).resolve()

    if method == 'GET':
        if parsed.path == '/api/status':
            with _connect_db(db_path) as conn:
                watched = conn.execute('SELECT COUNT(*) FROM watched_routes').fetchone()[0]
                cached = conn.execute('SELECT COUNT(*) FROM scraped_offers').fetchone()[0]
            return 200, {
                'ok': True,
                'browser_channel': detect_browser_channel(),
                'electron_scraper': bool(electron_url),
                'watched_routes': watched,
                'cached_offers': cached,
            }

        if parsed.path == '/api/flights':
            qs = parse_qs(parsed.query)
            from_code = (qs.get('from', ['KMG'])[0] or 'KMG').upper()
            to_code = (qs.get('to', ['BJS'])[0] or 'BJS').upper()
            travel_date = (qs.get('date', [''])[0] or '').strip()
            from_name = (qs.get('from_name', [''])[0] or '').strip()
            to_name = (qs.get('to_name', [''])[0] or '').strip()
            from_airports = [c for c in (qs.get('from_airports', [''])[0] or '').split(',') if c.strip()]
            to_airports = [c for c in (qs.get('to_airports', [''])[0] or '').split(',') if c.strip()]
            force_refresh = (qs.get('refresh', ['0'])[0] or '0') in {'1', 'true', 'yes'}
            default_ttl = int(os.environ.get('SCRAPER_CACHE_TTL', str(DEFAULT_LIVE_TTL))) if electron_url else DEFAULT_MAX_AGE
            try:
                max_age = int(qs.get('max_age', [str(default_ttl)])[0])
            except ValueError:
                max_age = default_ttl

            offers = (
                []
                if force_refresh
                else query_local_offers(
                    db_path,
                    from_code,
                    to_code,
                    travel_date,
                    max_age,
                    from_airports=from_airports,
                    to_airports=to_airports,
                )
            )

            if not offers and electron_url and travel_date:
                with _scrape_lock:
                    offers = (
                        []
                        if force_refresh
                        else query_local_offers(
                            db_path,
                            from_code,
                            to_code,
                            travel_date,
                            max_age,
                            from_airports=from_airports,
                            to_airports=to_airports,
                        )
                    )
                    if not offers:
                        fresh = trigger_electron_scrape(
                            electron_url,
                            token=electron_token,
                            from_code=from_code,
                            to_code=to_code,
                            travel_date=travel_date,
                            from_name=from_name,
                            to_name=to_name,
                            from_airports=from_airports,
                            to_airports=to_airports,
                        )
                        if fresh:
                            save_scraped_offers(
                                db_path,
                                from_code,
                                to_code,
                                travel_date,
                                fresh,
                                from_airports=from_airports,
                                to_airports=to_airports,
                            )
                            offers = query_local_offers(
                                db_path,
                                from_code,
                                to_code,
                                travel_date,
                                max_age,
                                from_airports=from_airports,
                                to_airports=to_airports,
                            )

            upstream = os.environ.get('TICKET_MONITOR_UPSTREAM_URL', '').strip()
            if upstream:
                offers.extend(
                    query_upstream_ticket_monitoring(
                        upstream,
                        from_code,
                        to_code,
                        travel_date,
                        from_airports=from_airports,
                        to_airports=to_airports,
                    )
                )

            return 200, {
                'ok': True,
                'from': from_code,
                'to': to_code,
                'date': travel_date,
                'offers': offers,
            }

        return 404, {'error': 'Not found'}

    if method == 'POST':
        if parsed.path == '/api/watch-dates':
            try:
                payload = json.loads(raw_body or b'{}')
            except ValueError:
                return 400, {'error': 'Invalid JSON'}

            dates = [str(d)[:10] for d in (payload.get('dates') or []) if isinstance(d, str)]
            from_code = str(payload.get('from') or 'KMG').upper()
            to_code = str(payload.get('to') or 'BJS').upper()
            now = int(datetime.now(timezone.utc).timestamp())
            with _watch_lock, _connect_db(db_path) as conn:
                conn.executemany(
                    """
                    INSERT INTO watched_routes (travel_date, from_code, to_code, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(travel_date, from_code, to_code) DO UPDATE SET updated_at = excluded.updated_at
                    """,
                    [(day, from_code, to_code, now) for day in dates],
                )
                conn.commit()
            return 200, {'ok': True, 'count': len(dates)}

        if parsed.path == '/api/offers':
            try:
                payload = json.loads(raw_body or b'{}')
            except ValueError:
                return 400, {'error': 'Invalid JSON'}
            from_code = str(payload.get('from') or 'KMG').upper()
            to_code = str(payload.get('to') or 'BJS').upper()
            travel_date = str(payload.get('date') or '').strip()[:10]
            offers = payload.get('offers')
            if not travel_date or not isinstance(offers, list):
                return 400, {'error': 'Missing date or offers'}
            saved = save_scraped_offers(
                db_path,
                from_code,
                to_code,
                travel_date,
                offers,
                from_airports=payload.get('from_airports') if isinstance(payload.get('from_airports'), list) else None,
                to_airports=payload.get('to_airports') if isinstance(payload.get('to_airports'), list) else None,
            )
            return 200, {'ok': True, 'saved': saved}

    return 404, {'error': 'Not found'}


class BridgeHandler(BaseHTTPRequestHandler):
    server_version = 'ticket-scraper-bridge/2.0'

    def log_message(self, format, *args):
        return

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        code, payload = dispatch_request('GET', self.path, self.headers.get('Authorization', ''))
        self._send_json(code, payload)

    def do_POST(self):
        length = min(int(self.headers.get('Content-Length', '0')), 1048576)
        raw = self.rfile.read(length) if length > 0 else b'{}'
        code, payload = dispatch_request('POST', self.path, self.headers.get('Authorization', ''), raw)
        self._send_json(code, payload)


def main():
    host = os.environ.get('SCRAPER_HOST', DEFAULT_HOST)
    port = int(os.environ.get('SCRAPER_PORT', str(DEFAULT_PORT)))
    db_path = Path(os.environ.get('SCRAPER_DB_PATH', './data/scraper.db')).resolve()
    _connect_db(db_path).close()
    server = ThreadingHTTPServer((host, port), BridgeHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
