"""Lightweight bridge service adapting dengmeiluan/ticket-monitoring data for farewatch."""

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

_watch_lock = Lock()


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


def query_local_offers(db_path: Path, from_code: str, to_code: str, travel_date: str, max_age: int) -> list[dict]:
    if not db_path.exists():
        return []
    now = int(datetime.now(timezone.utc).timestamp())
    cutoff = now - max(0, max_age)
    to_codes = ('PEK', 'PKX', 'BJS') if to_code == 'BJS' else (to_code,)
    placeholders = ','.join('?' for _ in to_codes)
    with _connect_db(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM scraped_offers
            WHERE travel_date = ? AND from_code = ? AND to_code IN ({placeholders}) AND fetched_at >= ?
            ORDER BY CAST(price AS REAL) ASC, fetched_at DESC
            """,
            (travel_date, from_code, *to_codes, cutoff),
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


def query_upstream_ticket_monitoring(upstream_url: str, from_code: str, to_code: str, travel_date: str) -> list[dict]:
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
    allowed_to = {'PEK', 'PKX', 'BJS'} if to_code == 'BJS' else {to_code}
    offers = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        dep_date = str(item.get('date') or item.get('dep_date') or item.get('travel_date') or '')[:10]
        if dep_date and dep_date != travel_date:
            continue
        item_from = str(item.get('from_code') or item.get('from') or from_code).upper()
        item_to = str(item.get('to_code') or item.get('to') or 'PEK').upper()
        if item_from != from_code or item_to not in allowed_to:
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
    if method == 'GET' and parsed.path == '/healthz':
        return 200, {
            'status': 'ok',
            'browser_channel': detect_browser_channel(),
            'upstream_url': bool(os.environ.get('TICKET_MONITOR_UPSTREAM_URL', '').strip()),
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
                'watched_routes': watched,
                'cached_offers': cached,
            }

        if parsed.path == '/api/flights':
            qs = parse_qs(parsed.query)
            from_code = (qs.get('from', ['KMG'])[0] or 'KMG').upper()
            to_code = (qs.get('to', ['BJS'])[0] or 'BJS').upper()
            travel_date = (qs.get('date', [''])[0] or '').strip()
            try:
                max_age = int(qs.get('max_age', [str(DEFAULT_MAX_AGE)])[0])
            except ValueError:
                max_age = DEFAULT_MAX_AGE

            offers = query_local_offers(db_path, from_code, to_code, travel_date, max_age)
            upstream = os.environ.get('TICKET_MONITOR_UPSTREAM_URL', '').strip()
            if upstream:
                offers.extend(query_upstream_ticket_monitoring(upstream, from_code, to_code, travel_date))

            return 200, {
                'ok': True,
                'from': from_code,
                'to': to_code,
                'date': travel_date,
                'offers': offers,
            }

        return 404, {'error': 'Not found'}

    if method == 'POST' and parsed.path == '/api/watch-dates':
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
        length = min(int(self.headers.get('Content-Length', '0')), 65536)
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
