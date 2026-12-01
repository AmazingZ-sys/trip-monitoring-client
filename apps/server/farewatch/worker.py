import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from threading import Event, Thread
from time import time as timestamp
from urllib.parse import urlencode

from .db import Database, TEST_TITLE
from .notify import NotificationError, configured_channels, send_notification
from .push_settings import load_settings
from .providers.flight import lookup_flight
from .providers.rail import lookup_rail
from .providers.ticket_monitor import TicketMonitorCalendar
from .source_settings import load_source_keys


SHANGHAI = timezone(timedelta(hours=8), 'Asia/Shanghai')
QUERY_RETRIES = (300, 1200)
PUSH_RETRIES = (60, 300, 1800, 7200)
NAMES = {'flight': '机票', 'rail': '动车'}
LINKS = {
    'flight': 'https://flights.ctrip.com/online/list/oneway-kmg-bjs',
    'rail': 'https://www.12306.cn/',
}
LOGGER = logging.getLogger(__name__)


def shanghai_now():
    return datetime.now(SHANGHAI)


def quote_text(kind, result, travel_date):
    if not result:
        return '未查询'
    current = result
    prefix = ''
    if result.get('stale'):
        current = result['stale']
        checked = datetime.fromtimestamp(current['checked_at'], SHANGHAI).strftime('%m-%d %H:%M')
        prefix = f'历史报价（{checked}）'
    quote = current.get('quote') or {}
    message = result.get('message') or ''
    reference = result.get('reference')
    ref_text = ''
    if isinstance(reference, dict) and reference.get('price'):
        ref_source = reference.get('source') or 'OTA'
        ref_url = f" · {reference['url']}" if reference.get('url') else ''
        ref_text = f"（参考价 ¥{reference['price']} · {ref_source}，含税口径及余票待核实{ref_url}）"
    if not quote.get('total'):
        link = LINKS[kind]
        if kind == 'flight':
            link += '?' + urlencode({'depdate': travel_date, 'adult': 1})
        base_msg = f"{message or '暂无可购报价'} · {link}"
        return f"{base_msg} {ref_text}".strip() if ref_text else base_msg
    trip = ' '.join(part for part in (quote.get('service'), quote.get('seat')) if part)
    line = f"{prefix}¥{quote['total']} · {trip}"
    if quote.get('departure'):
        line += f" · {quote['departure']} 出发"
    if kind == 'flight':
        parts = [f"{label} ¥{quote[key]}" for key, label in
                 (('base', '票面'), ('airport_fee', '机建'), ('fuel_fee', '燃油')) if quote.get(key) is not None]
        if len(parts) < 3:
            parts.append('来源未返回完整分项')
        if quote.get('other_fees') and Decimal(quote['other_fees']) > 0:
            parts.append(f"其他税费 ¥{quote['other_fees']}")
        line += f"（{' / '.join(parts)}）"
    if current.get('source'):
        line += f" · {current['source']}"
    if message:
        line += f" · {'本次查询：' if prefix else ''}{message}"
    if quote.get('url'):
        line += f" · {quote['url']}"
    if ref_text:
        line += f" · {ref_text}"
    return line


def daily_report(schedule_day, rows, demo=False):
    title = f'昆明 → 北京 · {schedule_day} 票价日报'
    if demo:
        title = f'演示 · {title}'
    sections = ['单人单程人民币报价 · 北京时间']
    for row in rows:
        lines = [row['date']]
        for kind, label in NAMES.items():
            lines.append(f"{label} {quote_text(kind, row['results'].get(kind), row['date'])}")
        sections.append('\n'.join(lines))
    return title, '\n\n'.join(sections)


def demo_quote(kind, travel_date):
    modifier = travel_date.day % 11 * 10
    if kind == 'flight':
        quote = {'total': str(585 + modifier), 'base': str(505 + modifier), 'airport_fee': '50', 'fuel_fee': '30',
                 'service': 'MU 0000', 'seat': '经济舱', 'departure': '08:10', 'arrival': '11:25',
                 'from_station': '昆明长水', 'to_station': '北京大兴', 'url': None}
    else:
        quote = {'total': '870.00', 'base': None, 'airport_fee': None, 'fuel_fee': None, 'service': 'D940',
                 'seat': '动卧', 'departure': '18:58', 'arrival': '09:56', 'from_station': '昆明南',
                 'to_station': '北京西', 'url': None, 'arrival_day_offset': 1}
    return {'status': 'ok', 'source': '演示数据', 'message': '', 'quote': quote}


class Worker:
    def __init__(self, db: Database, schedule: time, demo=False):
        self.db = db
        self.schedule = schedule
        self.demo = demo
        self.halt = Event()
        self.check_wake = Event()
        self.push_wake = Event()
        self.last_scheduled = None
        self.calendar = TicketMonitorCalendar(lambda: load_source_keys(self.db))
        self.providers = {
            'flight': lambda day: lookup_flight(day, keys=load_source_keys(self.db)),
            'rail': lambda day: lookup_rail(day, keys=load_source_keys(self.db)),
        }

    def start(self):
        Thread(target=self._query_loop, name='fare-lookups', daemon=True).start()
        Thread(target=self._push_loop, name='fare-notifications', daemon=True).start()

    def stop(self):
        self.halt.set()
        self.check_wake.set()
        self.push_wake.set()

    def _query_loop(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            while not self.halt.is_set():
                try:
                    if self.query_tick(pool):
                        continue
                except Exception as exc:
                    LOGGER.error('查询任务异常（%s）', type(exc).__name__)
                self.check_wake.wait(2)
                self.check_wake.clear()

    def query_tick(self, pool):
        dt = shanghai_now()
        today = dt.date().isoformat()
        now = int(dt.timestamp())
        if self.last_scheduled != today and dt.time() >= self.schedule:
            _, outcome = self.db.enqueue_run('daily', today, now)
            if outcome != 'no_dates':
                self.last_scheduled = today
        due = self.db.due_items(now, today)
        # A batch may contain the same type from separate runs. Run those in order.
        if len(due) == 2 and due[0]['kind'] == due[1]['kind']:
            due = due[:1]
        list(pool.map(self._query_item, due))
        for run in self.db.ready_runs():
            report = None
            if run['trigger'] == 'daily':
                rows = self.db.run_results(run['id'])
                if rows:
                    report = daily_report(run['schedule_date'], rows, self.demo)
            self.db.finish_run(run['id'], int(timestamp()), report)
            if report:
                self.push_wake.set()
        return bool(due)

    def _query_item(self, item):
        day = date.fromisoformat(item['travel_date'])
        kind = item['kind']
        try:
            result = demo_quote(kind, day) if self.demo else self.providers[kind](day)
            validate_result(result)
            if kind == 'flight' and not self.demo and result['status'] != 'ok' and 'reference' not in result:
                reference = self.calendar.lookup(day, today=shanghai_now().date())
                if isinstance(reference, dict) and reference.get('price'):
                    result['reference'] = reference
        except Exception as exc:
            LOGGER.warning('%s 查询异常（%s）', NAMES[kind], type(exc).__name__)
            result = {'status': 'error', 'source': '', 'message': '查询暂时失败', 'quote': None}
        attempt = item['attempts']
        retry_delay = QUERY_RETRIES[attempt] if result['status'] == 'error' and attempt < len(QUERY_RETRIES) else None
        self.db.save_observation(item, result, int(timestamp()), retry_delay)

    def _push_loop(self):
        while not self.halt.is_set():
            try:
                if self.push_tick():
                    continue
            except Exception as exc:
                LOGGER.error('推送队列异常（%s）', type(exc).__name__)
            self.push_wake.wait(2)
            self.push_wake.clear()

    def push_tick(self):
        notice = self.db.due_notification(int(timestamp()))
        if not notice:
            return False
        event_id = notice['id']
        target = notice['target_channel']
        settings = load_settings(self.db)
        if (not target and not configured_channels(settings)) or (self.demo and notice['title'] != TEST_TITLE):
            self.db.update_notification(event_id, 'local', int(timestamp()))
            return True
        try:
            channel = send_notification(notice['title'], notice['body'], event_id, settings=settings, channel=target)
        except NotificationError as exc:
            self._push_failed(notice, str(exc), exc.retryable)
        except Exception as exc:
            LOGGER.error('推送渠道异常（%s）', type(exc).__name__)
            self._push_failed(notice, '推送渠道暂时异常', True)
        else:
            self.db.update_notification(event_id, 'sent', int(timestamp()), channel=channel)
        return True

    def _push_failed(self, notice, detail, retryable):
        attempt = notice['attempts']
        if retryable and attempt < len(PUSH_RETRIES):
            self.db.update_notification(notice['id'], 'retrying', int(timestamp()) + PUSH_RETRIES[attempt], detail=detail)
        else:
            self.db.update_notification(notice['id'], 'failed', int(timestamp()), detail=detail)


def validate_result(result):
    if result['status'] not in {'ok', 'error', 'unconfigured', 'empty'}:
        raise ValueError('invalid provider status')
    if not all(isinstance(result[field], str) for field in ('source', 'message')):
        raise ValueError('invalid provider metadata')
    if result['status'] != 'ok':
        if result['quote'] is not None:
            raise ValueError('unexpected quote')
        return
    quote = result['quote']
    if not all(isinstance(quote[field], str) for field in ('total', 'service', 'seat', 'departure', 'arrival', 'from_station', 'to_station')):
        raise ValueError('invalid quote metadata')
    try:
        total = Decimal(quote['total'])
        parts = [Decimal(quote[key]) for key in ('base', 'airport_fee', 'fuel_fee', 'other_fees') if quote.get(key) is not None]
        if not total.is_finite() or total <= 0 or any(not part.is_finite() or part < 0 for part in parts):
            raise ValueError('invalid fare')
        if sum(parts) > total:
            raise ValueError('fare components exceed total')
    except (InvalidOperation, TypeError) as exc:
        raise ValueError('invalid fare') from exc
