import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from secrets import token_hex
from uuid import uuid4


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watched_dates (
    travel_date TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    trigger TEXT NOT NULL,
    schedule_date TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
);
CREATE TABLE IF NOT EXISTS run_items (
    run_id TEXT NOT NULL REFERENCES runs(id),
    travel_date TEXT NOT NULL,
    kind TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, travel_date, kind)
);
CREATE TABLE IF NOT EXISTS observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id),
    travel_date TEXT NOT NULL,
    kind TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_recent
    ON observations(travel_date, kind, id DESC);
CREATE INDEX IF NOT EXISTS observations_success
    ON observations(travel_date, kind, id DESC) WHERE status = 'ok';
CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    channel TEXT,
    detail TEXT,
    target_channel TEXT
);
"""

KINDS = ('flight', 'rail')
TEST_TITLE = '昆明 → 北京 · 测试推送'


class Database:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as conn:
            conn.execute('PRAGMA journal_mode=WAL')
            conn.executescript(SCHEMA)
            conn.execute('BEGIN IMMEDIATE')
            if 'target_channel' not in {row['name'] for row in conn.execute('PRAGMA table_info(notifications)')}:
                conn.execute('ALTER TABLE notifications ADD COLUMN target_channel TEXT')
            conn.execute('INSERT OR IGNORE INTO settings VALUES (?, ?)', ('session_key', token_hex(32)))
            self.session_key = conn.execute("SELECT value FROM settings WHERE key = 'session_key'").fetchone()[0]

    @contextmanager
    def connection(self):
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA foreign_keys=ON')
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def add_dates(self, dates, today, limit):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            conn.executemany('INSERT OR IGNORE INTO watched_dates VALUES (?)', [(day,) for day in dates])
            count = conn.execute('SELECT COUNT(*) FROM watched_dates WHERE travel_date >= ?', (today,)).fetchone()[0]
            if count > limit:
                raise ValueError(f'最多同时监控 {limit} 个未过期日期')

    @staticmethod
    def _read_json_setting(conn, key):
        setting = conn.execute('SELECT value FROM settings WHERE key = ?', (key,)).fetchone()
        return json.loads(setting['value']) if setting else None

    @staticmethod
    def _write_json_setting(conn, key, value):
        conn.execute('''INSERT INTO settings (key, value) VALUES (?, ?)
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value''', (key, json.dumps(value)))

    def get_push_settings(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'push_channels')

    def update_push_settings(self, order, changes, defaults):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            settings = self._read_json_setting(conn, 'push_channels') or defaults
            settings['order'] = order
            for name, values in changes.items():
                settings['channels'].setdefault(name, {}).update(values)
            self._write_json_setting(conn, 'push_channels', settings)
            return settings

    def get_source_keys(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'source_keys') or {}

    def update_source_keys(self, changes):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            settings = self._read_json_setting(conn, 'source_keys') or {}
            settings.update(changes)
            self._write_json_setting(conn, 'source_keys', settings)
            return settings

    def get_auth_config(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'auth_config')

    def update_auth_config(self, config):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            self._write_json_setting(conn, 'auth_config', config)
            return config

    def clear_auth_config(self):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            conn.execute("DELETE FROM settings WHERE key = 'auth_config'")

    def get_ticket_monitor_settings(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'ticket_monitor') or {}

    def update_ticket_monitor_settings(self, changes):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            settings = self._read_json_setting(conn, 'ticket_monitor') or {}
            settings.update(changes)
            self._write_json_setting(conn, 'ticket_monitor', settings)
            return settings

    def get_route_settings(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'route')

    def update_route_settings(self, route):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            self._write_json_setting(conn, 'route', route)
            return route

    def clear_observations_for_route_change(self, now):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            conn.execute('DELETE FROM observations')
            conn.execute('UPDATE run_items SET done = 1 WHERE done = 0')
            conn.execute('UPDATE runs SET completed_at = ? WHERE completed_at IS NULL', (now,))

    def get_schedule_settings(self):
        with self.connection() as conn:
            return self._read_json_setting(conn, 'schedule')

    def update_schedule_settings(self, changes):
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            settings = self._read_json_setting(conn, 'schedule') or {}
            settings.update(changes)
            self._write_json_setting(conn, 'schedule', settings)
            return settings

    def delete_date(self, day):
        with self.connection() as conn:
            conn.execute('DELETE FROM watched_dates WHERE travel_date = ?', (day,))
            # A lookup already in progress may add an observation, but no further requests are made.
            conn.execute('''UPDATE run_items SET done = 1 WHERE travel_date = ? AND done = 0''', (day,))

    def enqueue_run(self, trigger, today, now):
        schedule_day = today if trigger == 'daily' else None
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            if schedule_day and conn.execute('SELECT 1 FROM runs WHERE schedule_date = ?', (schedule_day,)).fetchone():
                return None, 'scheduled'
            if trigger == 'manual':
                active = conn.execute('SELECT id FROM runs WHERE completed_at IS NULL ORDER BY created_at DESC LIMIT 1').fetchone()
                if active:
                    return active['id'], 'active'
            dates = conn.execute('SELECT travel_date FROM watched_dates WHERE travel_date >= ? ORDER BY travel_date', (today,)).fetchall()
            if not dates:
                return None, 'no_dates'
            run_id = uuid4().hex
            conn.execute('INSERT INTO runs (id, trigger, schedule_date, created_at) VALUES (?, ?, ?, ?)',
                         (run_id, trigger, schedule_day, now))
            conn.executemany('INSERT INTO run_items (run_id, travel_date, kind, next_at) VALUES (?, ?, ?, ?)',
                             [(run_id, row['travel_date'], kind, now) for row in dates for kind in KINDS])
            return run_id, 'queued'

    def due_items(self, now, today):
        with self.connection() as conn:
            conn.execute('UPDATE run_items SET done = 1 WHERE done = 0 AND travel_date < ?', (today,))
            rows = conn.execute('''SELECT i.* FROM run_items i JOIN runs r ON r.id = i.run_id
                                   WHERE i.done = 0 AND i.next_at <= ?
                                   ORDER BY i.next_at, r.created_at, i.travel_date, i.kind LIMIT 2''', (now,)).fetchall()
            return [dict(row) for row in rows]

    def save_observation(self, item, payload, now, retry_delay):
        with self.connection() as conn:
            updated = conn.execute('''UPDATE run_items SET attempts = attempts + 1, done = ?, next_at = ?
                                      WHERE run_id = ? AND travel_date = ? AND kind = ? AND done = 0''',
                                   (retry_delay is None, now + (retry_delay or 0), item['run_id'], item['travel_date'], item['kind']))
            if updated.rowcount:
                conn.execute('''INSERT INTO observations (run_id, travel_date, kind, checked_at, status, payload)
                                VALUES (?, ?, ?, ?, ?, ?)''',
                             (item['run_id'], item['travel_date'], item['kind'], now, payload['status'], json.dumps(payload, ensure_ascii=False)))

    def ready_runs(self):
        with self.connection() as conn:
            return [dict(row) for row in conn.execute('''SELECT r.* FROM runs r WHERE r.completed_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM run_items i WHERE i.run_id = r.id AND i.done = 0)
                    ORDER BY r.created_at''')]

    def finish_run(self, run_id, now, report):
        with self.connection() as conn:
            finished = conn.execute('UPDATE runs SET completed_at = ? WHERE id = ? AND completed_at IS NULL', (now, run_id))
            if finished.rowcount and report:
                self._add_notification(conn, run_id, *report, now)

    def _results(self, conn, day, run_id=None):
        results = {}
        for kind in KINDS:
            where = 'travel_date = ? AND kind = ?'
            args = (day, kind)
            if run_id:
                where += ' AND run_id = ?'
                args += (run_id,)
            row = conn.execute(f'SELECT * FROM observations WHERE {where} ORDER BY id DESC LIMIT 1', args).fetchone()
            if not row:
                continue
            result = json.loads(row['payload'])
            result['checked_at'] = row['checked_at']
            if result['status'] in ('error', 'unconfigured'):
                cached = conn.execute('''SELECT * FROM observations WHERE travel_date = ? AND kind = ? AND status = 'ok'
                                         AND id < ? ORDER BY id DESC LIMIT 1''', (day, kind, row['id'])).fetchone()
                if cached:
                    previous = json.loads(cached['payload'])
                    result['stale'] = {'quote': previous['quote'], 'source': previous['source'], 'checked_at': cached['checked_at']}
            results[kind] = result
        return results

    def run_results(self, run_id):
        with self.connection() as conn:
            dates = conn.execute('''SELECT DISTINCT i.travel_date FROM run_items i JOIN watched_dates w USING (travel_date)
                                    WHERE i.run_id = ? ORDER BY i.travel_date''', (run_id,)).fetchall()
            return [{'date': row[0], 'results': self._results(conn, row[0], run_id)} for row in dates]

    def state(self, today):
        with self.connection() as conn:
            conn.execute('BEGIN')
            dates = [dict(row) for row in conn.execute('SELECT travel_date AS date FROM watched_dates ORDER BY travel_date')]
            for day in dates:
                day['results'] = self._results(conn, day['date'])
            last_run = conn.execute('''SELECT r.id, r.trigger, r.created_at, r.completed_at,
                    COUNT(*) AS count, SUM(i.done) AS finished, MIN(CASE WHEN i.done = 0 THEN i.next_at END) AS next_at
                    FROM runs r JOIN run_items i ON i.run_id = r.id
                    GROUP BY r.id ORDER BY (r.completed_at IS NULL) DESC, r.created_at DESC, r.rowid DESC LIMIT 1''').fetchone()
            notices = [dict(row) for row in conn.execute('SELECT * FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT 15')]
            return {'dates': dates, 'run': dict(last_run) if last_run else None, 'notifications': notices, 'today': today}

    @staticmethod
    def _add_notification(conn, event_id, title, body, now, target_channel=None):
        conn.execute('''INSERT INTO notifications (id, title, body, created_at, next_at, target_channel)
                        VALUES (?, ?, ?, ?, ?, ?)''', (event_id, title, body, now, now, target_channel))

    def enqueue_test(self, now, target_channel=None, title=None):
        event_title = title or TEST_TITLE
        with self.connection() as conn:
            conn.execute('BEGIN IMMEDIATE')
            prior = conn.execute('''SELECT created_at FROM notifications WHERE title = ? AND target_channel IS ?
                                    ORDER BY created_at DESC LIMIT 1''', (event_title, target_channel)).fetchone()
            if prior and now - prior['created_at'] < 30:
                return False
            self._add_notification(conn, uuid4().hex, event_title, '这是一条来自出行票价监控的测试通知。', now, target_channel)
            return True

    def due_notification(self, now):
        with self.connection() as conn:
            row = conn.execute('''SELECT * FROM notifications WHERE status IN ('queued', 'retrying') AND next_at <= ?
                                  ORDER BY next_at, created_at LIMIT 1''', (now,)).fetchone()
            return dict(row) if row else None

    def update_notification(self, event_id, status, now, channel=None, detail=None):
        with self.connection() as conn:
            conn.execute('''UPDATE notifications SET status = ?, next_at = ?, channel = ?, detail = ?, attempts = attempts + 1
                            WHERE id = ?''', (status, now, channel, detail, event_id))
