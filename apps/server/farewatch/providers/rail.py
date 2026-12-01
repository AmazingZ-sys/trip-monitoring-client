"""Read-only city-to-city adult rail fares and availability."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from http.client import HTTPException
import json
import os
import re
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from ..routes import DEFAULT_ROUTE
from ..source_settings import environment_keys


SHANGHAI = timezone(timedelta(hours=8), "Asia/Shanghai")
BOOKING_URL = "https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc"
RAILWAY_PRICES = "https://kyfw.12306.cn/otn/leftTicketPrice/query"
JUHE_QUERY = "https://apis.juhe.cn/fapigw/train/query"
MAX_RESPONSE_BYTES = 1_048_576
RAILWAY_SEATS = (
    ("srrb", "动卧"),
    ("gr", "高级软卧"),
    ("rw", "软卧"),
    ("yw", "硬卧"),
    ("swz", "商务座"),
    ("tz", "特等座"),
    ("zy", "一等座"),
    ("ze", "二等座"),
    ("rz", "软座"),
    ("yz", "硬座"),
    ("wz", "无座"),
)


class RailSourceError(Exception):
    """A source did not provide a verifiable answer."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _request_json(url: str, params: dict, *, post: bool = False) -> dict:
    encoded = urlencode(params)
    headers = {"Accept": "application/json", "User-Agent": "JingkunFareWatch/1.0"}
    request = (
        Request(url, data=encoded.encode("ascii"), headers=headers)
        if post
        else Request(f"{url}?{encoded}", headers=headers)
    )
    try:
        with build_opener(_NoRedirect).open(request, timeout=8) as response:
            data = response.read(MAX_RESPONSE_BYTES + 1)
        if len(data) > MAX_RESPONSE_BYTES:
            raise RailSourceError("服务响应超出大小限制")
        payload = json.loads(data, parse_float=Decimal)
    except HTTPError as exc:
        exc.close()
        raise RailSourceError(f"服务返回 HTTP {exc.code}") from exc
    except (HTTPException, OSError, ValueError) as exc:
        raise RailSourceError("网络连接失败或服务响应不是有效 JSON") from exc
    if not isinstance(payload, dict):
        raise RailSourceError("响应结构无法识别")
    return payload


def _is_available(stock: object) -> bool:
    value = str(stock).strip()
    return value in {"有", "有票"} or (
        re.fullmatch(r"[0-9]{1,6}", value) is not None and int(value) > 0
    )


def _price(raw: object, *, railway_units: bool = False) -> Decimal | None:
    pattern = r"[0-9]{1,8}" if railway_units else r"[0-9]{1,6}(?:\.[0-9]{1,2})?"
    value = str(raw).strip()
    if re.fullmatch(pattern, value) is None:
        return None
    amount = Decimal(value)
    if amount <= 0:
        return None
    # The 12306 fare page displays its integer price fields divided by ten.
    return amount / 10 if railway_units else amount


def _train_time(value: object) -> str:
    if isinstance(value, str) and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        return value
    return ""


def _arrival_offset(value: object, duration: object, departure: str, arrival: str) -> int | None:
    if str(value) in {"0", "1", "2", "3"}:
        return int(value)
    match = re.fullmatch(r"([0-9]{1,3}):([0-5][0-9])", str(duration))
    if match is None or not departure or not arrival:
        return None
    departure_hour, departure_minute = map(int, departure.split(":"))
    arrival_hour, arrival_minute = map(int, arrival.split(":"))
    elapsed_hour, elapsed_minute = map(int, match.groups())
    elapsed = (departure_hour + elapsed_hour) * 60 + departure_minute + elapsed_minute
    days, minutes = divmod(elapsed, 1440)
    return days if minutes == arrival_hour * 60 + arrival_minute else None


def _details(service: object, origin: object, destination: object, departure: object,
             arrival: object, offset: object, duration: object) -> dict:
    departure = _train_time(departure)
    arrival = _train_time(arrival)
    return {
        "service": service,
        "from_station": origin if isinstance(origin, str) else "",
        "to_station": destination if isinstance(destination, str) else "",
        "departure": departure,
        "arrival": arrival,
        "arrival_day_offset": _arrival_offset(offset, duration, departure, arrival),
        "url": BOOKING_URL,
    }


def _is_emu(service: object) -> bool:
    return isinstance(service, str) and re.fullmatch(r"[GDC][0-9]{1,5}", service) is not None


def _railway_trains(travel_date: date, route: dict | None = None):
    effective = route or DEFAULT_ROUTE
    payload = _request_json(RAILWAY_PRICES, {
        "leftTicketDTO.train_date": travel_date.isoformat(),
        "leftTicketDTO.from_station": effective.get("from_rail_code") or "KMM",
        "leftTicketDTO.to_station": effective.get("to_rail_code") or "BJP",
        "leftTicketDTO.ticket_type": "1",
        "randCode": "",
    })
    rows = payload.get("data")
    if payload.get("status") is not True or not isinstance(rows, list):
        raise RailSourceError("服务未返回有效的车次与票价数据")
    for row in rows:
        train = row.get("queryLeftNewDTO") if isinstance(row, dict) else None
        if not isinstance(train, dict) or not train.get("station_train_code"):
            raise RailSourceError("车次结构无法识别")
        if not _is_emu(train["station_train_code"]):
            continue
        if train.get("controlled_train_flag") in ("1", "2") or train.get("canWebBuy") in ("N", "IS_TIME_NOT_BUY"):
            continue
        if not any(f"{code}_num" in train for code, _ in RAILWAY_SEATS):
            raise RailSourceError("车次缺少可核验的余票数据")
        details = _details(
            train["station_train_code"], train.get("from_station_name"), train.get("to_station_name"),
            train.get("start_time"), train.get("arrive_time"), train.get("day_difference"), train.get("lishi"),
        )
        seats = [
            (seat, _price(train.get(f"{code}_price"), railway_units=True))
            for code, seat in RAILWAY_SEATS
            if _is_available(train.get(f"{code}_num"))
        ]
        yield details, seats


def _juhe_trains(travel_date: date, key: str, route: dict | None = None):
    effective = route or DEFAULT_ROUTE
    payload = _request_json(JUHE_QUERY, {
        "key": key,
        "search_type": "1",
        "departure_station": effective.get("from_name") or "昆明",
        "arrival_station": effective.get("to_name") or "北京",
        "date": travel_date.isoformat(),
        "enable_booking": "2",
    }, post=True)
    rows = payload.get("result")
    if payload.get("error_code") not in (0, "0") or not isinstance(rows, list):
        raise RailSourceError("服务未返回有效数据，请检查密钥、额度或服务状态")
    for train in rows:
        if not isinstance(train, dict) or not train.get("train_no"):
            raise RailSourceError("车次结构无法识别")
        if not _is_emu(train["train_no"]) or train.get("enable_booking") not in ("Y", None):
            continue
        prices = train.get("prices")
        if not isinstance(prices, list) or any(not isinstance(seat, dict) or "num" not in seat for seat in prices):
            raise RailSourceError("车次缺少可核验的价格或余票数据")
        details = _details(
            train["train_no"], train.get("departure_station"), train.get("arrival_station"),
            train.get("departure_time"), train.get("arrival_time"), None, train.get("duration"),
        )
        seats = [
            (seat.get("seat_name"), _price(seat.get("price")))
            for seat in prices
            if _is_available(seat.get("num"))
        ]
        yield details, seats


def _result(status: str, source: str, message: str, quote: dict | None = None) -> dict:
    return {"status": status, "source": source, "message": message, "quote": quote}


def _best_fare(trains, travel_date: date, now: datetime) -> dict | None:
    fares = []
    incomplete = {0: False, 1: False}
    current_time = now.strftime("%H:%M") if travel_date == now.date() else ""
    for details, seats in trains:
        if current_time and details["departure"] and details["departure"] <= current_time:
            continue
        for seat, price in seats:
            if not isinstance(seat, str) or not seat.strip():
                raise RailSourceError("有余票的席别名称缺失")
            priority = 0 if "动卧" in seat else 1
            if price is None or not all(details[field] for field in ("from_station", "to_station", "departure", "arrival")):
                incomplete[priority] = True
                continue
            fares.append((priority, price, details, seat))
    cheapest = min(fares, key=lambda fare: fare[:2], default=None)
    if incomplete[0] or (incomplete[1] and (cheapest is None or cheapest[0] == 1)):
        raise RailSourceError("有余票的席别缺少可核验的票价或行程信息")
    if cheapest is None:
        return None
    _, price, details, seat = cheapest
    return {
        **details, "seat": seat, "total": f"{price:.2f}",
        "base": None, "airport_fee": None, "fuel_fee": None,
    }


def lookup_rail(travel_date: date, *, keys=None, route=None) -> dict:
    """Get the cheapest bookable sleeper, then the cheapest available EMU fare."""
    effective = route or DEFAULT_ROUTE
    now = datetime.now(SHANGHAI)
    days = (travel_date - now.date()).days
    if days < 0:
        return _result("empty", "铁路预售规则", "出发日期已过")
    if days >= 15:
        first_day = travel_date - timedelta(days=14)
        return _result("empty", "铁路预售规则", f"尚未进入 15 天预售期，预计 {first_day.isoformat()} 起售")

    sources = []
    if os.environ.get("RAIL_12306_ENABLED", "true").strip().lower() not in {"false", "0", "no", "off"}:
        if effective.get("from_rail_code") and effective.get("to_rail_code"):
            sources.append(("铁路12306", _railway_trains(travel_date, effective)))
    keys = environment_keys() if keys is None else keys
    key = keys.get("rail_juhe")
    if key:
        sources.append(("聚合数据", _juhe_trains(travel_date, key, effective)))
    if not sources:
        if os.environ.get("RAIL_12306_ENABLED", "true").strip().lower() not in {"false", "0", "no", "off"}:
            return _result("empty", "铁路12306", "当前航线未配置 12306 站点代码，暂不查询动车")
        return _result("unconfigured", "铁路", "请启用铁路12306或配置聚合数据密钥")

    errors = []
    for source, trains in sources:
        try:
            quote = _best_fare(trains, travel_date, now)
        except RailSourceError as exc:
            errors.append(f"{source}：{exc}")
            continue
        if quote is None:
            return _result("empty", source, "当前无可购的直达动车席别，也可能尚未到车站起售时间")
        message = "当前可购的最低价动车席别，暂无可购动卧"
        if "动卧" in quote["seat"]:
            message = "当前可购的最低价动卧"
        return _result("ok", source, message, quote)
    return _result("error", " / ".join(source for source, _ in sources), "；".join(errors))
