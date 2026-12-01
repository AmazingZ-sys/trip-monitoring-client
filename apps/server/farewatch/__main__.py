import fcntl
import logging
import os
import sys
import threading
from datetime import time
from pathlib import Path

from waitress import serve

from .db import Database
from .web import MAX_REQUEST_SIZE, create_app
from .worker import Worker


def _start_parent_stdin_watchdog() -> None:
    if os.environ.get('WATCH_PARENT_STDIN', '').strip() != '1':
        return

    def _watch() -> None:
        try:
            while sys.stdin.buffer.read(1):
                pass
        except Exception:
            pass
        logging.info('父进程管道已关闭，自动退出本地后端')
        os._exit(0)

    threading.Thread(target=_watch, name='parent-stdin-watchdog', daemon=True).start()


def _parse_port(raw: str | None) -> int:
    try:
        port = int(raw) if raw else 8787
    except ValueError:
        raise SystemExit('APP_PORT 必须是 1-65535 之间的整数') from None
    if not 1 <= port <= 65535:
        raise SystemExit('APP_PORT 必须是 1-65535 之间的整数')
    return port


def main():
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    _start_parent_stdin_watchdog()
    demo = os.environ.get('DEMO_MODE', 'false').lower() in ('1', 'true')
    database = Path(os.environ.get('DATABASE_PATH', './data/farewatch.db')).resolve()
    if demo:
        database = database.with_name(f'{database.stem}.demo{database.suffix}')
    database.parent.mkdir(parents=True, exist_ok=True)
    schedule = os.environ.get('CHECK_AT', '08:00')
    try:
        clock = time.fromisoformat(schedule)
        if clock.strftime('%H:%M') != schedule:
            raise ValueError
    except ValueError:
        raise SystemExit('CHECK_AT 必须使用 24 小时制 HH:MM 格式') from None

    with database.with_suffix(database.suffix + '.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('此数据库已经由一个票价监控实例使用') from None

        db = Database(database)
        if os.environ.get('AUTH_RESET', '').strip().lower() in ('1', 'true', 'yes'):
            db.clear_auth_config()
            logging.info('已按 AUTH_RESET 清除数据库中的登录设置')

        worker = Worker(db, clock, demo=demo)
        hosts = ['localhost', '127.0.0.1', '[::1]']
        hosts.extend(host.strip() for host in os.environ.get('ADMIN_HOSTS', '').split(',') if host.strip())

        serve_static = os.environ.get('SERVE_STATIC', 'true').strip().lower() not in ('0', 'false', 'no')
        static_dir = os.environ.get('STATIC_DIR', '').strip() or None if serve_static else None
        port = _parse_port(os.environ.get('APP_PORT', '').strip())

        app = create_app(
            db,
            worker,
            secure_cookie=os.environ.get('SECURE_COOKIE', 'false').lower() in ('1', 'true'),
            trusted_hosts=hosts,
            cors_origins=os.environ.get('CORS_ORIGINS', ''),
            static_dir=static_dir,
        )
        worker.start()
        try:
            serve(
                app,
                host=os.environ.get('APP_HOST', '127.0.0.1'),
                port=port,
                threads=6,
                max_request_body_size=MAX_REQUEST_SIZE,
                expose_tracebacks=False,
                ident='farewatch',
            )
        finally:
            worker.stop()


if __name__ == '__main__':
    main()
