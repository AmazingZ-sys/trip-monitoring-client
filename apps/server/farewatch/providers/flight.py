"""Tax-inclusive quotes for one adult in economy across configurable city routes."""

import json
import re
from datetime import date
from decimal import Decimal
from http.client import HTTPException
from threading import Lock
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from ..routes import AIRPORT_NAMES, DEFAULT_ROUTE, airport_label, ctrip_search_url, google_flights_url
from ..source_settings import environment_keys, environment_ticket_monitor_settings
from .ticket_monitor import TicketMonitorError, lookup_ticket_monitor_detailed


SERPAPI_URL = "https://serpapi.com/search.json"
DAOYOU_URL = "https://daoyouapi.com/api/zair/index"
APISH_URL = "https://api.api.sh/tripcom/v1/flights"
AIRPORTS = AIRPORT_NAMES
DESTINATIONS = ("PEK", "PKX")
HTTP_TIMEOUT = 15
APISH_TIMEOUT = 30
MAX_RESPONSE_BYTES = 6 * 1024 * 1024
DAOYOU_INTERVAL = 3.1
_daoyou_lock = Lock()
_daoyou_last_start = float("-inf")


class FlightSourceError(Exception):
    """A source did not provide usable prices."""

    def __init__(self, message, http_status=None):
        super().__init__(message)
        self.http_status = http_status


class _NoRedirects(HTTPRedirectHandler):
    # Keep query-string and header credentials on their intended hosts.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _build_comparisons(api_comparisons: list[dict], tm_comparisons: list[dict]) -> list[dict]:
    """Deduplicate per-platform offers, keeping the lowest price per channel."""
    best_by_channel: dict[str, dict] = {}
    for entry in [*api_comparisons, *tm_comparisons]:
        key = str(entry.get("channel") or entry.get("channel_name") or "").strip().lower()
        if not key:
            continue
        current = best_by_channel.get(key)
        entry_price = Decimal(entry["price"])
        if current is None:
            best_by_channel[key] = entry
            continue
        cur_price = Decimal(current["price"])
        if (entry_price, not entry.get("tax_included")) < (cur_price, not current.get("tax_included")):
            best_by_channel[key] = entry
    return sorted(
        best_by_channel.values(),
        key=lambda item: (Decimal(item["price"]), not item.get("tax_included"), item.get("channel_name", "")),
    )


def lookup_flight(travel_date: date, *, keys=None, route=None) -> dict:
    """Compare configured sources and return the lowest verifiable CNY total plus comparisons."""
    effective_route = route or DEFAULT_ROUTE
    providers = []
    if keys is None:
        tm = environment_ticket_monitor_settings()
        keys = {
            **environment_keys(),
            'ticket_monitor_url': tm['url'],
            'ticket_monitor_token': tm['token'],
            'ticket_monitor_estimate_tax': tm['estimate_tax'],
            'ticket_monitor_airport_fee': tm['airport_fee'],
            'ticket_monitor_fuel_fee': tm['fuel_fee'],
        }
    serpapi_key = keys.get("serpapi")
    daoyou_key = keys.get("daoyou")
    apish_key = keys.get("apish")
    tm_url = keys.get("ticket_monitor_url")
    if apish_key:
        providers.append(("apish", "Trip.com（API.SH）", _apish_quotes, (apish_key, travel_date, effective_route)))
    if serpapi_key:
        providers.append(("serpapi", "Google Flights（SerpApi）", _serpapi_quotes, (serpapi_key, travel_date, effective_route)))
    if daoyou_key:
        for origin in effective_route.get("from_airports") or [effective_route["from_code"]]:
            for destination in effective_route.get("to_airports") or [effective_route["to_code"]]:
                dest_label = AIRPORT_NAMES.get(destination, destination)
                providers.append((
                    "daoyou",
                    f"道友 API · 国航 · {dest_label}",
                    _daoyou_quotes,
                    (daoyou_key, travel_date, origin, destination, effective_route),
                ))
    if not providers and not tm_url:
        return _result("unconfigured", "", "请在「数据源设置」中配置至少一个机票数据源。")

    offers = []
    api_comparisons = []
    issues = []
    tm_reference = None
    tm_comparisons = []
    for channel_key, name, search, arguments in providers:
        try:
            channel_quotes = search(*arguments)
            for quote in channel_quotes:
                offers.append((quote, name))
                api_comparisons.append({
                    "channel": channel_key,
                    "channel_name": name.split(" · ")[0],
                    "price": quote["total"],
                    "bare_price": quote.get("base"),
                    "tax_included": True,
                    "estimated_tax": False,
                    "service": quote["service"],
                    "departure": quote["departure"],
                    "arrival": quote["arrival"],
                    "from_station": quote["from_station"],
                    "to_station": quote["to_station"],
                    "seat": quote["seat"],
                    "url": quote["url"],
                })
        except FlightSourceError as exc:
            issues.append(f"{name}：{exc}")

    if tm_url:
        try:
            tm_offers, tm_reference, tm_comparisons = lookup_ticket_monitor_detailed(
                travel_date, keys=keys, route=effective_route
            )
            offers.extend(tm_offers)
        except TicketMonitorError as exc:
            issues.append(f"ticket-monitoring：{exc}")

    comparisons = _build_comparisons(api_comparisons, tm_comparisons)

    if offers:
        quote, source = min(
            offers,
            key=lambda offer: (
                Decimal(offer[0]["total"]),
                -sum(offer[0][field] is not None for field in ("base", "airport_fee", "fuel_fee")),
            ),
        )
        message = "已获取含税总价。"
        if any(quote[field] is None for field in ("base", "airport_fee", "fuel_fee")):
            message += "该报价未提供完整费用明细。"
        if quote["other_fees"] and Decimal(quote["other_fees"]) > 0:
            message += "总价另含其他税费。"
        if issues:
            message += "部分来源查询失败：" + "；".join(issues) + "。"
        return _result("ok", source, message, quote, reference=tm_reference, comparisons=comparisons)

    names_list = [name for _, name, _, _ in providers]
    if tm_url:
        names_list.append("ticket-monitoring")
    names = " / ".join(names_list)
    if issues:
        return _result("error", names, "；".join(issues) + "。", reference=tm_reference, comparisons=comparisons)
    if tm_reference:
        return _result(
            "empty",
            names,
            "仅获取到不含机建燃油的 OTA 参考裸价。",
            reference=tm_reference,
            comparisons=comparisons,
        )
    return _result("empty", names, "当前来源未查到符合条件的可报价航班。", comparisons=comparisons)


def _result(status, source, message, quote=None, *, reference=None, comparisons=None):
    payload = {"status": status, "source": source, "message": message, "quote": quote}
    if reference is not None:
        payload["reference"] = reference
    if comparisons:
        payload["comparisons"] = comparisons
    return payload


def _get_json(endpoint, params, *, headers=None, timeout=HTTP_TIMEOUT):
    request = Request(
        f"{endpoint}?{urlencode(params)}",
        headers={"Accept": "application/json", "User-Agent": "jingkun-fare-watch/1.0", **(headers or {})},
    )
    try:
        with build_opener(_NoRedirects()).open(request, timeout=timeout) as response:
            content = response.read(MAX_RESPONSE_BYTES + 1)
    except HTTPError as exc:
        exc.close()
        raise FlightSourceError(f"接口 HTTP {exc.code}", exc.code) from None
    except (URLError, OSError, HTTPException):
        raise FlightSourceError("连接失败或请求超时") from None

    if len(content) > MAX_RESPONSE_BYTES:
        raise FlightSourceError("接口响应过大")
    try:
        payload = json.loads(content, parse_float=Decimal)
    except (ValueError, RecursionError):
        raise FlightSourceError("接口未返回有效 JSON") from None
    if not isinstance(payload, dict):
        raise FlightSourceError("接口响应结构异常")
    return payload


def _apish_quotes(api_key, travel_date, route=None):
    effective = route or DEFAULT_ROUTE
    from_code = effective["from_code"]
    to_code = effective["to_code"]
    allowed_from = {from_code, *(effective.get("from_airports") or [])}
    allowed_to = {to_code, *(effective.get("to_airports") or [])}
    day = travel_date.isoformat()
    try:
        payload = _get_json(
            APISH_URL,
            {"from": from_code, "to": to_code, "date": day, "adults": 1, "currency": "CNY",
             "sort": "cheapest", "limit": 200, "fresh": 1, "raw": 0},
            headers={"x-api-key": api_key},
            timeout=APISH_TIMEOUT,
        )
    except FlightSourceError as exc:
        if exc.http_status == 404:
            return []
        raise

    if payload.get("success") is False or payload.get("cached") is True:
        raise FlightSourceError("未取得 Trip.com 实时报价")
    if payload.get("date") != day or payload.get("currency") != "CNY":
        raise FlightSourceError("接口未确认目标日期及人民币币种")
    flights = payload.get("flights")
    if not isinstance(flights, list):
        raise FlightSourceError("航班列表结构异常")

    quotes = []
    unexpected_offer = False
    for entry in map(_mapping, flights):
        start, end = _text(entry.get("departure")), _text(entry.get("arrival"))
        entry_from = entry.get("from")
        entry_to = entry.get("to")
        if (entry_from not in allowed_from or entry_to not in allowed_to
                or start[:10] != day or entry.get("currency") != "CNY"):
            unexpected_offer = True
            continue
        cabin = _text(entry.get("cabin")).casefold()
        if not cabin:
            unexpected_offer = True
            continue
        if cabin not in {"economy", "economy class", "经济舱"} or entry.get("seats_left") in (0, "0"):
            continue

        total = _money(entry.get("price"))
        taxes = _money(entry.get("taxes"))
        if not total or (taxes is not None and taxes > total):
            unexpected_offer = True
            continue
        segments = entry.get("segments")
        services = [
            _service(segment.get("flight_number"), segment.get("airline"))
            for segment in map(_mapping, segments)
        ] if isinstance(segments, list) else []
        quotes.append(_quote(
            total, total - taxes if taxes is not None else None, None, None,
            " / ".join(services) or "航班", _clock(start), _clock(end, day),
            entry_from, entry_to, ctrip_search_url(effective, day), route=effective,
        ))
    if not quotes and unexpected_offer:
        raise FlightSourceError("未取得该日期及航线的可核验总价")
    return quotes


def _serpapi_quotes(api_key, travel_date, route=None):
    effective = route or DEFAULT_ROUTE
    from_airports = effective.get("from_airports") or [effective["from_code"]]
    to_airports = effective.get("to_airports") or [effective["to_code"]]
    allowed_from = {effective["from_code"], *from_airports}
    allowed_to = {effective["to_code"], *to_airports}

    payload = _get_json(SERPAPI_URL, {
        "api_key": api_key,
        "engine": "google_flights",
        "departure_id": ",".join(from_airports),
        "arrival_id": ",".join(to_airports),
        "outbound_date": travel_date.isoformat(),
        "adults": 1,
        "type": 2,
        "travel_class": 1,
        "currency": "CNY",
        "gl": "cn",
        "hl": "zh-cn",
        "sort_by": 2,
        "show_hidden": "true",
        "deep_search": "true",
        "no_cache": "true",
    })
    metadata = _mapping(payload.get("search_metadata"))
    error = payload.get("error")
    if metadata.get("status") != "Success":
        raise FlightSourceError("航班查询未成功，请检查密钥及调用额度")
    if error in ("Google hasn't returned any results for this query.",
                 "Google Flights hasn't returned any results for this query."):
        return []
    if error:
        raise FlightSourceError("航班查询未成功，请检查密钥及调用额度")
    if _mapping(payload.get("search_parameters")).get("currency") != "CNY":
        raise FlightSourceError("接口未确认价格币种为人民币")

    entries = []
    for field in ("best_flights", "other_flights"):
        values = payload.get(field, [])
        if not isinstance(values, list):
            raise FlightSourceError("航班列表结构异常")
        entries.extend(values)

    quotes = []
    day = travel_date.isoformat()
    for entry in map(_mapping, entries):
        total = _money(entry.get("price"))
        legs = entry.get("flights")
        if not total or not isinstance(legs, list) or not legs:
            continue
        segments = list(map(_mapping, legs))
        departure = _mapping(segments[0].get("departure_airport"))
        arrival = _mapping(segments[-1].get("arrival_airport"))
        from_code, to_code = departure.get("id"), arrival.get("id")
        start, end = _text(departure.get("time")), _text(arrival.get("time"))
        if from_code not in allowed_from or to_code not in allowed_to or start[:10] != day:
            continue
        service = " / ".join(_service(segment.get("flight_number"), segment.get("airline")) for segment in segments)
        quotes.append(_quote(
            total, None, None, None, service, _clock(start), _clock(end, day),
            from_code, to_code, google_flights_url(effective, day), route=effective,
        ))
    if entries and not quotes:
        raise FlightSourceError("未取得该日期及航线的可核验总价")
    return quotes


def _daoyou_quotes(api_key, travel_date, origin, destination, route=None):
    global _daoyou_last_start

    effective = route or DEFAULT_ROUTE
    day = travel_date.isoformat()
    with _daoyou_lock:
        wait = _daoyou_last_start + DAOYOU_INTERVAL - monotonic()
        if wait > 0:
            sleep(wait)
        _daoyou_last_start = monotonic()
        payload = _get_json(DAOYOU_URL, {
            "key": api_key, "dep": origin, "arrival": destination,
            "date": day, "adult": 1, "child": 0, "baby": 0,
        })

    code = str(payload.get("code"))
    if code == "404":
        return []
    if code != "200":
        problem = f"（状态 {code}）" if code in {"400", "401", "403", "429", "500", "502"} else ""
        raise FlightSourceError(f"国航查询未成功{problem}")
    data = _mapping(payload.get("data"))
    flights = data.get("flights")
    if data.get("date") != day or not isinstance(flights, list):
        raise FlightSourceError("航班日期或列表结构异常")

    quotes = []
    incomplete_quote = False
    wrong_route = False
    for flight in map(_mapping, flights):
        departure = _mapping(flight.get("origin"))
        arrival = _mapping(flight.get("destination"))
        if departure.get("code") != origin or arrival.get("code") != destination:
            wrong_route = True
            continue
        fares = flight.get("fares")
        if not isinstance(fares, list):
            incomplete_quote = True
            continue
        for fare in map(_mapping, fares):
            if str(fare.get("cabin_code")) != "5" and fare.get("cabin_name") != "经济舱":
                if not fare.get("cabin_code") and not fare.get("cabin_name"):
                    incomplete_quote = True
                continue
            total = _money(fare.get("total_price"))
            base = _money(fare.get("price"))
            tax_amount = _money(fare.get("tax_amount"))
            if not total or base is None or tax_amount is None or base + tax_amount != total:
                incomplete_quote = True
                continue
            airport_fee, fuel_fee = _tax_breakdown(fare.get("taxes"), tax_amount)
            other_fees = tax_amount - airport_fee - fuel_fee if airport_fee is not None and fuel_fee is not None else None
            quotes.append(_quote(
                total, base, airport_fee, fuel_fee,
                _service(flight.get("flight_no"), "中国国际航空"),
                _clock(departure.get("time")), _clock(arrival.get("time"), day),
                origin, destination, ctrip_search_url(effective, day), other_fees=other_fees, route=effective,
            ))
    if not quotes and (incomplete_quote or wrong_route):
        raise FlightSourceError("未取得该日期及航线的可核验总价")
    return quotes


def _tax_breakdown(taxes, tax_amount):
    if not isinstance(taxes, list):
        return None, None
    airport, fuel = None, None
    listed = Decimal(0)
    for tax in map(_mapping, taxes):
        amount = _money(tax.get("amount"))
        if amount is None:
            return None, None
        listed += amount
        code = _text(tax.get("code")).upper()
        name = _text(tax.get("name"))
        if code == "CN" or any(label in name for label in ("机场建设费", "机建费", "民航发展基金")):
            airport = (airport or Decimal(0)) + amount
        elif code in {"YQ", "YR"} or "燃油附加费" in name or name == "燃油费":
            fuel = (fuel or Decimal(0)) + amount
    if listed > tax_amount:
        return None, None
    return airport, fuel


def _money(value):
    raw = str(value) if isinstance(value, (int, float, Decimal, str)) else ""
    if not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2}0*)?", raw):
        return None
    return Decimal(raw)


def _quote(total, base, airport_fee, fuel_fee, service, departure, arrival, from_code, to_code, url,
           *, other_fees=None, route=None):
    effective = route or DEFAULT_ROUTE
    return {
        "total": format(total, ".2f"),
        "base": format(base, ".2f") if base is not None else None,
        "airport_fee": format(airport_fee, ".2f") if airport_fee is not None else None,
        "fuel_fee": format(fuel_fee, ".2f") if fuel_fee is not None else None,
        "other_fees": format(other_fees, ".2f") if other_fees is not None else None,
        "service": service,
        "departure": departure,
        "arrival": arrival,
        "from_station": airport_label(from_code, effective.get("from_name", "")),
        "to_station": airport_label(to_code, effective.get("to_name", "")),
        "seat": "经济舱",
        "url": url,
    }


def _ctrip_link(day):
    return ctrip_search_url(DEFAULT_ROUTE, day)


def _search_link(day):
    return google_flights_url(DEFAULT_ROUTE, day)


def _clock(value, departure_day=""):
    value = _text(value)
    match = re.search(r"(?<![0-9])([01][0-9]|2[0-3]):[0-5][0-9]", value)
    if match is None:
        return ""
    if departure_day and match.start() >= 11 and value[:10] != departure_day:
        return f"{value[:10]} {match.group()}"
    return match.group()


def _service(number, airline):
    return " ".join(filter(None, (_text(number), _text(airline)))) or "航班"


def _text(value):
    return " ".join(value.split())[:100] if isinstance(value, str) else ""


def _mapping(value):
    return value if isinstance(value, dict) else {}
