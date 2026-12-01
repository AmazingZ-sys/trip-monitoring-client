"""Adapter for dengmeiluan/ticket-monitoring scraper service (Sidecar or local Electron engine)."""

from datetime import date
from decimal import Decimal, InvalidOperation
from http.client import HTTPException
import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


AIRPORTS = {'KMG': '昆明长水', 'PEK': '北京首都', 'PKX': '北京大兴'}
DESTINATIONS = ('PEK', 'PKX')
HTTP_TIMEOUT = 12
MAX_RESPONSE_BYTES = 4 * 1024 * 1024


class TicketMonitorError(Exception):
    """Raised when the ticket-monitoring service fails or returns invalid data."""


class _NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _request_json(url: str, *, method: str = 'GET', token: str = '', body: dict | None = None) -> dict:
    headers = {'Accept': 'application/json', 'User-Agent': 'trip-monitoring-client/2.0'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    data = None
    if body is not None:
        headers['Content-Type'] = 'application/json; charset=utf-8'
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with build_opener(_NoRedirects()).open(req, timeout=HTTP_TIMEOUT) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except HTTPError as exc:
        code = exc.code
        exc.close()
        raise TicketMonitorError(f'采集服务 HTTP {code}') from None
    except (URLError, OSError, HTTPException):
        raise TicketMonitorError('无法连接采集服务或请求超时') from None

    if len(raw) > MAX_RESPONSE_BYTES:
        raise TicketMonitorError('采集服务响应过大')
    try:
        payload = json.loads(raw, parse_float=Decimal)
    except (ValueError, RecursionError):
        raise TicketMonitorError('采集服务未返回有效 JSON') from None
    if not isinstance(payload, dict):
        raise TicketMonitorError('采集服务响应结构异常')
    return payload


def _money(value) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    raw = str(value).strip()
    if not re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,2}0*)?', raw):
        return None
    amount = Decimal(raw)
    return amount if amount > 0 else None


def _text(value) -> str:
    return ' '.join(value.split())[:100] if isinstance(value, str) else ''


def _clock(value) -> str:
    text = _text(value)
    match = re.search(r'(?<![0-9])([01][0-9]|2[0-3]):[0-5][0-9]', text)
    return match.group() if match else ''


def _safe_https_url(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parsed = urlsplit(text)
    except ValueError:
        return None
    if parsed.scheme == 'https' and parsed.hostname and parsed.username is None and parsed.password is None:
        return text
    return None


def _ctrip_fallback_url(day: str) -> str:
    return 'https://flights.ctrip.com/online/list/oneway-kmg-bjs?' + urlencode({'depdate': day, 'adult': 1})


def _normalize_offer(raw: dict, travel_day: str) -> dict | None:
    if not isinstance(raw, dict):
        return None
    from_code = _text(raw.get('from_code') or raw.get('from') or 'KMG').upper()
    to_code = _text(raw.get('to_code') or raw.get('to') or 'PEK').upper()
    if from_code != 'KMG' or to_code not in DESTINATIONS:
        return None
    price = _money(raw.get('price') or raw.get('total_price') or raw.get('fare'))
    if price is None:
        return None

    channel_name = _text(raw.get('channel_name') or raw.get('channel') or raw.get('source') or 'OTA采集')
    flight_no = _text(raw.get('flight_no') or raw.get('flight_number'))
    airline = _text(raw.get('airline'))
    service = ' '.join(part for part in (flight_no, airline) if part) or channel_name
    departure = _clock(raw.get('departure') or raw.get('dep_time'))
    arrival = _clock(raw.get('arrival') or raw.get('arr_time'))
    tax_included = bool(raw.get('tax_included'))
    tax_amount = _money(raw.get('tax_amount'))
    airport_fee = _money(raw.get('airport_fee'))
    fuel_fee = _money(raw.get('fuel_fee'))
    url = _safe_https_url(raw.get('url')) or _ctrip_fallback_url(travel_day)

    return {
        'channel': _text(raw.get('channel') or channel_name),
        'channel_name': channel_name,
        'price': price,
        'tax_included': tax_included,
        'tax_amount': tax_amount,
        'airport_fee': airport_fee,
        'fuel_fee': fuel_fee,
        'service': service,
        'departure': departure,
        'arrival': arrival,
        'from_code': from_code,
        'to_code': to_code,
        'cabin': _text(raw.get('cabin')) or '经济舱',
        'url': url,
    }


def _extract_offers_from_native_state(payload: dict, travel_day: str) -> list[dict]:
    """Fallback parser if TICKET_MONITOR_URL points directly to upstream ticket-monitoring /api/state."""
    rows = payload.get('flights') or payload.get('rows') or payload.get('prices') or []
    if not isinstance(rows, list):
        return []
    offers = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        dep_date = _text(item.get('date') or item.get('dep_date') or item.get('travel_date'))
        if dep_date and dep_date[:10] != travel_day:
            continue
        normalized = _normalize_offer(item, travel_day)
        if normalized:
            offers.append(normalized)
    return offers


def fetch_offers(travel_date: date, *, base_url: str, token: str = '') -> list[dict]:
    """Fetch normalized flight offers from ticket-monitoring bridge or native /api/state."""
    if not base_url:
        return []
    day = travel_date.isoformat()
    base = base_url.rstrip('/')
    query = urlencode({'from': 'KMG', 'to': 'BJS', 'date': day})
    try:
        payload = _request_json(f'{base}/api/flights?{query}', token=token)
        raw_offers = payload.get('offers')
        if isinstance(raw_offers, list):
            return [offer for item in raw_offers if (offer := _normalize_offer(item, day))]
    except TicketMonitorError as exc:
        if 'HTTP 404' not in str(exc):
            raise
    state_payload = _request_json(f'{base}/api/state', token=token)
    return _extract_offers_from_native_state(state_payload, day)


def _to_quote_tuple(offer: dict, *, estimate_tax: bool, est_airport: Decimal, est_fuel: Decimal):
    """Convert an offer into (quote_dict, source_label, is_verified_or_estimated)."""
    price = offer['price']
    if offer['tax_included']:
        airport = offer['airport_fee']
        fuel = offer['fuel_fee']
        if airport is not None and fuel is not None:
            base = price - airport - fuel
        elif offer['tax_amount'] is not None:
            base = price - offer['tax_amount']
        else:
            base = None
        if base is not None and base < 0:
            base = None
        quote = {
            'total': format(price, '.2f'),
            'base': format(base, '.2f') if base is not None else None,
            'airport_fee': format(airport, '.2f') if airport is not None else None,
            'fuel_fee': format(fuel, '.2f') if fuel is not None else None,
            'other_fees': None,
            'service': offer['service'],
            'departure': offer['departure'],
            'arrival': offer['arrival'],
            'from_station': f"{AIRPORTS[offer['from_code']]} ({offer['from_code']})",
            'to_station': f"{AIRPORTS[offer['to_code']]} ({offer['to_code']})",
            'seat': offer['cabin'],
            'url': offer['url'],
        }
        return quote, f"{offer['channel_name']}（ticket-monitoring）"

    if estimate_tax:
        total = price + est_airport + est_fuel
        quote = {
            'total': format(total, '.2f'),
            'base': format(price, '.2f'),
            'airport_fee': format(est_airport, '.2f'),
            'fuel_fee': format(est_fuel, '.2f'),
            'other_fees': '0.00',
            'service': offer['service'],
            'departure': offer['departure'],
            'arrival': offer['arrival'],
            'from_station': f"{AIRPORTS[offer['from_code']]} ({offer['from_code']})",
            'to_station': f"{AIRPORTS[offer['to_code']]} ({offer['to_code']})",
            'seat': offer['cabin'],
            'url': offer['url'],
        }
        return quote, f"{offer['channel_name']}（ticket-monitoring · 估算含税）"

    return None, None


def lookup_ticket_monitor(travel_date: date, *, keys: dict) -> tuple[list[tuple[dict, str]], dict | None]:
    """Return (verifiable_or_estimated_quotes, cheapest_bare_reference)."""
    base_url = (keys or {}).get('ticket_monitor_url', '').strip()
    if not base_url:
        return [], None
    token = (keys or {}).get('ticket_monitor_token', '').strip()
    estimate_tax = bool((keys or {}).get('ticket_monitor_estimate_tax', False))
    try:
        est_airport = Decimal(str((keys or {}).get('ticket_monitor_airport_fee', '50')))
        est_fuel = Decimal(str((keys or {}).get('ticket_monitor_fuel_fee', '20')))
    except InvalidOperation:
        est_airport, est_fuel = Decimal('50'), Decimal('20')

    offers = fetch_offers(travel_date, base_url=base_url, token=token)
    quotes = []
    bare_offers = []
    for offer in offers:
        quote, source = _to_quote_tuple(
            offer,
            estimate_tax=estimate_tax,
            est_airport=est_airport,
            est_fuel=est_fuel,
        )
        if quote and source:
            quotes.append((quote, source))
        if not offer['tax_included']:
            bare_offers.append(offer)

    reference = None
    if bare_offers:
        cheapest_bare = min(bare_offers, key=lambda item: item['price'])
        reference = {
            'price': format(cheapest_bare['price'], '.2f'),
            'source': cheapest_bare['channel_name'],
            'url': cheapest_bare['url'],
            'service': cheapest_bare['service'],
            'departure': cheapest_bare['departure'],
            'arrival': cheapest_bare['arrival'],
            'to_station': f"{AIRPORTS[cheapest_bare['to_code']]} ({cheapest_bare['to_code']})",
            'tax_included': False,
        }
    return quotes, reference


class TicketMonitorCalendar:
    """Reference calendar adapter used by Worker when no tax-inclusive flight quote is available."""

    def __init__(self, keys_loader):
        self._keys_loader = keys_loader

    def lookup(self, travel_date: date, *, today: date | None = None) -> dict | None:
        if today is not None and travel_date < today:
            return None
        keys = self._keys_loader()
        if not keys.get('ticket_monitor_url'):
            return None
        try:
            _, reference = lookup_ticket_monitor(travel_date, keys=keys)
            return reference
        except TicketMonitorError:
            return None


def sync_watch_dates(dates: list[str], *, keys: dict) -> None:
    """Best-effort sync of watched dates to ticket-scraper sidecar."""
    base_url = (keys or {}).get('ticket_monitor_url', '').strip()
    if not base_url:
        return
    token = (keys or {}).get('ticket_monitor_token', '').strip()
    try:
        _request_json(
            f"{base_url.rstrip('/')}/api/watch-dates",
            method='POST',
            token=token,
            body={'dates': dates, 'from': 'KMG', 'to': 'BJS'},
        )
    except TicketMonitorError:
        pass
