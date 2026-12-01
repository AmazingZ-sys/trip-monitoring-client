"""City/route catalog, dynamic route validation, and search URL builders."""

from copy import deepcopy
import re
from urllib.parse import urlencode


CITY_CATALOG = [
    {
        'code': 'KMG',
        'name': '昆明',
        'airports': ['KMG'],
        'airport_names': {'KMG': '昆明长水'},
        'rail_code': 'KMM',
        'ctrip_code': 'kmg',
    },
    {
        'code': 'BJS',
        'name': '北京',
        'airports': ['PEK', 'PKX'],
        'airport_names': {'PEK': '北京首都', 'PKX': '北京大兴'},
        'rail_code': 'BJP',
        'ctrip_code': 'bjs',
    },
    {
        'code': 'SHA',
        'name': '上海',
        'airports': ['SHA', 'PVG'],
        'airport_names': {'SHA': '上海虹桥', 'PVG': '上海浦东'},
        'rail_code': 'SHH',
        'ctrip_code': 'sha',
    },
    {
        'code': 'CAN',
        'name': '广州',
        'airports': ['CAN'],
        'airport_names': {'CAN': '广州白云'},
        'rail_code': 'GZQ',
        'ctrip_code': 'can',
    },
    {
        'code': 'SZX',
        'name': '深圳',
        'airports': ['SZX'],
        'airport_names': {'SZX': '深圳宝安'},
        'rail_code': 'SZQ',
        'ctrip_code': 'szx',
    },
    {
        'code': 'CTU',
        'name': '成都',
        'airports': ['CTU', 'TFU'],
        'airport_names': {'CTU': '成都双流', 'TFU': '成都天府'},
        'rail_code': 'CDW',
        'ctrip_code': 'ctu',
    },
    {
        'code': 'HGH',
        'name': '杭州',
        'airports': ['HGH'],
        'airport_names': {'HGH': '杭州萧山'},
        'rail_code': 'HZH',
        'ctrip_code': 'hgh',
    },
    {
        'code': 'CKG',
        'name': '重庆',
        'airports': ['CKG'],
        'airport_names': {'CKG': '重庆江北'},
        'rail_code': 'CQW',
        'ctrip_code': 'ckg',
    },
    {
        'code': 'XIY',
        'name': '西安',
        'airports': ['XIY'],
        'airport_names': {'XIY': '西安咸阳'},
        'rail_code': 'XAY',
        'ctrip_code': 'sia',
    },
    {
        'code': 'NKG',
        'name': '南京',
        'airports': ['NKG'],
        'airport_names': {'NKG': '南京禄口'},
        'rail_code': 'NJH',
        'ctrip_code': 'nkg',
    },
    {
        'code': 'WUH',
        'name': '武汉',
        'airports': ['WUH'],
        'airport_names': {'WUH': '武汉天河'},
        'rail_code': 'WHN',
        'ctrip_code': 'wuh',
    },
    {
        'code': 'CSX',
        'name': '长沙',
        'airports': ['CSX'],
        'airport_names': {'CSX': '长沙黄花'},
        'rail_code': 'CSQ',
        'ctrip_code': 'csx',
    },
    {
        'code': 'TSN',
        'name': '天津',
        'airports': ['TSN'],
        'airport_names': {'TSN': '天津滨海'},
        'rail_code': 'TJP',
        'ctrip_code': 'tsn',
    },
    {
        'code': 'XMN',
        'name': '厦门',
        'airports': ['XMN'],
        'airport_names': {'XMN': '厦门高崎'},
        'rail_code': 'XMS',
        'ctrip_code': 'xmn',
    },
    {
        'code': 'TAO',
        'name': '青岛',
        'airports': ['TAO'],
        'airport_names': {'TAO': '青岛胶东'},
        'rail_code': 'QDK',
        'ctrip_code': 'tao',
    },
    {
        'code': 'SYX',
        'name': '三亚',
        'airports': ['SYX'],
        'airport_names': {'SYX': '三亚凤凰'},
        'rail_code': 'SEQ',
        'ctrip_code': 'syx',
    },
    {
        'code': 'HAK',
        'name': '海口',
        'airports': ['HAK'],
        'airport_names': {'HAK': '海口美兰'},
        'rail_code': 'VUQ',
        'ctrip_code': 'hak',
    },
    {
        'code': 'DLC',
        'name': '大连',
        'airports': ['DLC'],
        'airport_names': {'DLC': '大连周水子'},
        'rail_code': 'DLT',
        'ctrip_code': 'dlc',
    },
    {
        'code': 'SHE',
        'name': '沈阳',
        'airports': ['SHE'],
        'airport_names': {'SHE': '沈阳桃仙'},
        'rail_code': 'SYT',
        'ctrip_code': 'she',
    },
    {
        'code': 'HRB',
        'name': '哈尔滨',
        'airports': ['HRB'],
        'airport_names': {'HRB': '哈尔滨太平'},
        'rail_code': 'HBB',
        'ctrip_code': 'hrb',
    },
    {
        'code': 'CGQ',
        'name': '长春',
        'airports': ['CGQ'],
        'airport_names': {'CGQ': '长春龙嘉'},
        'rail_code': 'CCT',
        'ctrip_code': 'cgq',
    },
    {
        'code': 'TNA',
        'name': '济南',
        'airports': ['TNA'],
        'airport_names': {'TNA': '济南遥墙'},
        'rail_code': 'JNK',
        'ctrip_code': 'tna',
    },
    {
        'code': 'CGO',
        'name': '郑州',
        'airports': ['CGO'],
        'airport_names': {'CGO': '郑州新郑'},
        'rail_code': 'ZZF',
        'ctrip_code': 'cgo',
    },
    {
        'code': 'NNG',
        'name': '南宁',
        'airports': ['NNG'],
        'airport_names': {'NNG': '南宁吴圩'},
        'rail_code': 'NNZ',
        'ctrip_code': 'nng',
    },
    {
        'code': 'KWE',
        'name': '贵阳',
        'airports': ['KWE'],
        'airport_names': {'KWE': '贵阳龙洞堡'},
        'rail_code': 'GIW',
        'ctrip_code': 'kwe',
    },
    {
        'code': 'LJG',
        'name': '丽江',
        'airports': ['LJG'],
        'airport_names': {'LJG': '丽江三义'},
        'rail_code': 'LHM',
        'ctrip_code': 'ljg',
    },
    {
        'code': 'DLU',
        'name': '大理',
        'airports': ['DLU'],
        'airport_names': {'DLU': '大理凤仪'},
        'rail_code': 'DKM',
        'ctrip_code': 'dlu',
    },
    {
        'code': 'JHG',
        'name': '西双版纳',
        'airports': ['JHG'],
        'airport_names': {'JHG': '西双版纳嘎洒'},
        'rail_code': 'WKM',
        'ctrip_code': 'jhg',
    },
    {
        'code': 'TYN',
        'name': '太原',
        'airports': ['TYN'],
        'airport_names': {'TYN': '太原武宿'},
        'rail_code': 'TYV',
        'ctrip_code': 'tyn',
    },
    {
        'code': 'LHW',
        'name': '兰州',
        'airports': ['LHW'],
        'airport_names': {'LHW': '兰州中川'},
        'rail_code': 'LZJ',
        'ctrip_code': 'lhw',
    },
    {
        'code': 'URC',
        'name': '乌鲁木齐',
        'airports': ['URC'],
        'airport_names': {'URC': '乌鲁木齐天山'},
        'rail_code': 'WMR',
        'ctrip_code': 'urc',
    },
    {
        'code': 'FOC',
        'name': '福州',
        'airports': ['FOC'],
        'airport_names': {'FOC': '福州长乐'},
        'rail_code': 'FZS',
        'ctrip_code': 'foc',
    },
    {
        'code': 'KHN',
        'name': '南昌',
        'airports': ['KHN'],
        'airport_names': {'KHN': '南昌昌北'},
        'rail_code': 'NCG',
        'ctrip_code': 'khn',
    },
    {
        'code': 'HFE',
        'name': '合肥',
        'airports': ['HFE'],
        'airport_names': {'HFE': '合肥新桥'},
        'rail_code': 'HFH',
        'ctrip_code': 'hfe',
    },
    {
        'code': 'NGB',
        'name': '宁波',
        'airports': ['NGB'],
        'airport_names': {'NGB': '宁波栎社'},
        'rail_code': 'NGH',
        'ctrip_code': 'ngb',
    },
    {
        'code': 'WNZ',
        'name': '温州',
        'airports': ['WNZ'],
        'airport_names': {'WNZ': '温州龙湾'},
        'rail_code': 'RZH',
        'ctrip_code': 'wnz',
    },
    {
        'code': 'SJW',
        'name': '石家庄',
        'airports': ['SJW'],
        'airport_names': {'SJW': '石家庄正定'},
        'rail_code': 'SJP',
        'ctrip_code': 'sjw',
    },
    {
        'code': 'HET',
        'name': '呼和浩特',
        'airports': ['HET'],
        'airport_names': {'HET': '呼和浩特白塔'},
        'rail_code': 'HHC',
        'ctrip_code': 'het',
    },
    {
        'code': 'INC',
        'name': '银川',
        'airports': ['INC'],
        'airport_names': {'INC': '银川河东'},
        'rail_code': 'YIJ',
        'ctrip_code': 'inc',
    },
    {
        'code': 'XNN',
        'name': '西宁',
        'airports': ['XNN'],
        'airport_names': {'XNN': '西宁曹家堡'},
        'rail_code': 'XNO',
        'ctrip_code': 'xnn',
    },
    {
        'code': 'LXA',
        'name': '拉萨',
        'airports': ['LXA'],
        'airport_names': {'LXA': '拉萨贡嘎'},
        'rail_code': 'LSO',
        'ctrip_code': 'lxa',
    },
    {
        'code': 'ZUH',
        'name': '珠海',
        'airports': ['ZUH'],
        'airport_names': {'ZUH': '珠海金湾'},
        'rail_code': 'ZHQ',
        'ctrip_code': 'zuh',
    },
    {
        'code': 'KWL',
        'name': '桂林',
        'airports': ['KWL'],
        'airport_names': {'KWL': '桂林两江'},
        'rail_code': 'GLZ',
        'ctrip_code': 'kwl',
    },
]

CITY_BY_CODE = {item['code']: item for item in CITY_CATALOG}
AIRPORT_NAMES = {}
for _city in CITY_CATALOG:
    AIRPORT_NAMES.update(_city['airport_names'])

DEFAULT_ROUTE = {
    'from_code': 'KMG',
    'from_name': '昆明',
    'from_airports': ['KMG'],
    'from_rail_code': 'KMM',
    'from_ctrip_code': 'kmg',
    'to_code': 'BJS',
    'to_name': '北京',
    'to_airports': ['PEK', 'PKX'],
    'to_rail_code': 'BJP',
    'to_ctrip_code': 'bjs',
}

_IATA_RE = re.compile(r'^[A-Z]{3}$')
_RAIL_RE = re.compile(r'^[A-Z]{3}$')
_CTRIP_RE = re.compile(r'^[a-z]{3,8}$')


def airport_label(code: str, fallback_city: str = '') -> str:
    upper = (code or '').strip().upper()
    if not upper:
        return fallback_city
    name = AIRPORT_NAMES.get(upper) or fallback_city or upper
    return f'{name} ({upper})'


def _normalize_airports(raw_airports, fallback_code: str) -> list[str]:
    if isinstance(raw_airports, str):
        items = [part.strip().upper() for part in re.split(r'[\s,，]+', raw_airports) if part.strip()]
    elif isinstance(raw_airports, list):
        items = [str(part).strip().upper() for part in raw_airports if str(part).strip()]
    else:
        items = []
    valid = []
    for code in items:
        if _IATA_RE.fullmatch(code) and code not in valid:
            valid.append(code)
    return valid or [fallback_code]


def normalize_route(saved: dict | None) -> dict:
    if not isinstance(saved, dict):
        return deepcopy(DEFAULT_ROUTE)
    base = deepcopy(DEFAULT_ROUTE)
    from_code = str(saved.get('from_code') or base['from_code']).strip().upper()
    to_code = str(saved.get('to_code') or base['to_code']).strip().upper()
    if not _IATA_RE.fullmatch(from_code) or not _IATA_RE.fullmatch(to_code) or from_code == to_code:
        return deepcopy(DEFAULT_ROUTE)

    from_city = CITY_BY_CODE.get(from_code)
    to_city = CITY_BY_CODE.get(to_code)

    from_name = str(saved.get('from_name') or (from_city['name'] if from_city else from_code)).strip()[:24]
    to_name = str(saved.get('to_name') or (to_city['name'] if to_city else to_code)).strip()[:24]

    from_airports = _normalize_airports(
        saved.get('from_airports') if 'from_airports' in saved else (from_city['airports'] if from_city else [from_code]),
        from_code,
    )
    to_airports = _normalize_airports(
        saved.get('to_airports') if 'to_airports' in saved else (to_city['airports'] if to_city else [to_code]),
        to_code,
    )

    from_rail = str(
        saved['from_rail_code'] if 'from_rail_code' in saved else (from_city['rail_code'] if from_city else '')
    ).strip().upper()
    to_rail = str(
        saved['to_rail_code'] if 'to_rail_code' in saved else (to_city['rail_code'] if to_city else '')
    ).strip().upper()

    from_ctrip = str(
        saved.get('from_ctrip_code') or (from_city['ctrip_code'] if from_city else from_code.lower())
    ).strip().lower()
    to_ctrip = str(
        saved.get('to_ctrip_code') or (to_city['ctrip_code'] if to_city else to_code.lower())
    ).strip().lower()

    return {
        'from_code': from_code,
        'from_name': from_name or from_code,
        'from_airports': from_airports,
        'from_rail_code': from_rail if _RAIL_RE.fullmatch(from_rail) else '',
        'from_ctrip_code': from_ctrip if _CTRIP_RE.fullmatch(from_ctrip) else from_code.lower(),
        'to_code': to_code,
        'to_name': to_name or to_code,
        'to_airports': to_airports,
        'to_rail_code': to_rail if _RAIL_RE.fullmatch(to_rail) else '',
        'to_ctrip_code': to_ctrip if _CTRIP_RE.fullmatch(to_ctrip) else to_code.lower(),
    }


def load_route_settings(db) -> dict:
    saved = db.get_route_settings() if db else None
    return normalize_route(saved)


def _validate_side(prefix: str, label: str, data: dict) -> dict:
    raw_code = data.get(f'{prefix}_code')
    if not isinstance(raw_code, str):
        raise ValueError(f'{label}城市三字码无效')
    code = raw_code.strip().upper()
    if not _IATA_RE.fullmatch(code):
        raise ValueError(f'{label}城市三字码需为 3 位大写字母，例如 KMG、BJS')

    preset = CITY_BY_CODE.get(code)
    raw_name = data.get(f'{prefix}_name')
    if raw_name is None:
        name = preset['name'] if preset else code
    elif not isinstance(raw_name, str) or not raw_name.strip() or len(raw_name.strip()) > 24:
        raise ValueError(f'{label}城市名称不能为空且不超过 24 个字符')
    else:
        name = ' '.join(raw_name.split())

    raw_airports = data.get(f'{prefix}_airports')
    if raw_airports is None:
        airports = list(preset['airports']) if preset else [code]
    else:
        if isinstance(raw_airports, str):
            parts = [p.strip().upper() for p in re.split(r'[\s,，]+', raw_airports) if p.strip()]
        elif isinstance(raw_airports, list):
            parts = [str(p).strip().upper() for p in raw_airports if str(p).strip()]
        else:
            raise ValueError(f'{label}机场三字码格式无效')
        if not parts or any(not _IATA_RE.fullmatch(p) for p in parts):
            raise ValueError(f'{label}机场三字码需为 3 位大写字母（多机场用逗号分隔）')
        airports = list(dict.fromkeys(parts))

    if f'{prefix}_rail_code' in data:
        raw_rail = data[f'{prefix}_rail_code']
        if raw_rail is None:
            rail_code = ''
        elif not isinstance(raw_rail, str):
            raise ValueError(f'{label} 12306 站点电报码格式无效')
        else:
            rail_code = raw_rail.strip().upper()
            if rail_code and not _RAIL_RE.fullmatch(rail_code):
                raise ValueError(f'{label} 12306 站点电报码需为 3 位大写字母（或留空）')
    else:
        rail_code = preset['rail_code'] if preset else ''

    raw_ctrip = data.get(f'{prefix}_ctrip_code')
    if raw_ctrip is None:
        ctrip_code = preset['ctrip_code'] if preset else code.lower()
    elif not isinstance(raw_ctrip, str) or not _CTRIP_RE.fullmatch(raw_ctrip.strip().lower()):
        raise ValueError(f'{label}携程城市代码格式无效')
    else:
        ctrip_code = raw_ctrip.strip().lower()

    return {
        f'{prefix}_code': code,
        f'{prefix}_name': name,
        f'{prefix}_airports': airports,
        f'{prefix}_rail_code': rail_code,
        f'{prefix}_ctrip_code': ctrip_code,
    }


def validate_route_update(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError('请提供出发地与目的地配置')
    from_part = _validate_side('from', '出发地', data)
    to_part = _validate_side('to', '目的地', data)
    if from_part['from_code'] == to_part['to_code']:
        raise ValueError('出发地与目的地不能相同')
    return {**from_part, **to_part}


def route_key(route: dict) -> tuple:
    return (
        route.get('from_code', ''),
        route.get('to_code', ''),
        tuple(route.get('from_airports') or ()),
        tuple(route.get('to_airports') or ()),
        route.get('from_rail_code', ''),
        route.get('to_rail_code', ''),
    )


def ctrip_search_url(route: dict | None, travel_date: str | None = None) -> str:
    effective = route or DEFAULT_ROUTE
    from_ctrip = (effective.get('from_ctrip_code') or effective.get('from_code') or 'kmg').lower()
    to_ctrip = (effective.get('to_ctrip_code') or effective.get('to_code') or 'bjs').lower()
    base = f'https://flights.ctrip.com/online/list/oneway-{from_ctrip}-{to_ctrip}'
    if travel_date:
        return base + '?' + urlencode({'depdate': travel_date, 'adult': 1})
    return base


def google_flights_url(route: dict | None, travel_date: str) -> str:
    effective = route or DEFAULT_ROUTE
    query = f"{effective['from_name']}到{effective['to_name']} {travel_date} 机票 单程"
    return 'https://www.google.com/travel/flights?' + urlencode({'q': query, 'curr': 'CNY', 'hl': 'zh-CN'})
