export type OtaPlatformId = 'ctrip' | 'fliggy' | 'ly' | 'qunar';

export type OtaLoginState =
  | 'unknown'
  | 'not_logged_in'
  | 'logged_in'
  | 'needs_login'
  | 'verification_required';

export interface ScrapeRouteRequest {
  from: string;
  to: string;
  date: string;
  fromName: string;
  toName: string;
  fromAirports?: string[];
  toAirports?: string[];
}

export interface ScrapedFlightOffer {
  channel: OtaPlatformId;
  channel_name: string;
  price: string;
  tax_included: boolean;
  tax_amount?: string | null;
  airport_fee?: string | null;
  fuel_fee?: string | null;
  flight_no: string;
  airline: string;
  from_code: string;
  to_code: string;
  departure: string;
  arrival: string;
  cabin: string;
  url: string;
}

export interface OtaPlatformMeta {
  id: OtaPlatformId;
  name: string;
  description: string;
  partition: string;
  loginUrl: string;
  cookieDomains: string[];
  authCookieNames: string[];
  buildSearchUrl: (req: ScrapeRouteRequest) => string;
}

export const OTA_PLATFORM_IDS: OtaPlatformId[] = ['ctrip', 'fliggy', 'ly', 'qunar'];

const CTRIP_CODE_OVERRIDES: Record<string, string> = {
  XIY: 'sia',
};

function ctripCityCode(code: string): string {
  const upper = code.trim().toUpperCase();
  return CTRIP_CODE_OVERRIDES[upper] || upper.toLowerCase();
}

export const OTA_PLATFORMS: Record<OtaPlatformId, OtaPlatformMeta> = {
  ctrip: {
    id: 'ctrip',
    name: '携程',
    description: '国内/国际机票覆盖最全，建议登录后查询',
    partition: 'persist:ota-ctrip',
    loginUrl: 'https://passport.ctrip.com/user/login?BackUrl=https%3A%2F%2Fflights.ctrip.com%2Fonline%2Fchannel%2Fdomestic',
    cookieDomains: ['ctrip.com'],
    authCookieNames: ['cticket', 'login_uid', 'AHeadUserInfo', 'DUID'],
    buildSearchUrl: (req) => {
      const fromSlug = ctripCityCode(req.from);
      const toSlug = ctripCityCode(req.to);
      return `https://flights.ctrip.com/online/list/oneway-${fromSlug}-${toSlug}?depdate=${encodeURIComponent(req.date)}&adult=1&cabin=y_s_c_f`;
    },
  },
  fliggy: {
    id: 'fliggy',
    name: '飞猪',
    description: '阿里系特价航司/券后价参考（支持淘宝扫码）',
    partition: 'persist:ota-fliggy',
    loginUrl: 'https://login.taobao.com/member/login.jhtml?redirectURL=https%3A%2F%2Fwww.fliggy.com%2F',
    cookieDomains: ['fliggy.com', 'taobao.com'],
    authCookieNames: ['cookie2', 'unb', 'lgc', 'tracknick', 'csg', '_tb_token_'],
    buildSearchUrl: (req) => {
      const params = new URLSearchParams({
        tripType: '0',
        depCity: req.from,
        arrCity: req.to,
        depCityName: req.fromName || req.from,
        arrCityName: req.toName || req.to,
        depDate: req.date,
      });
      return `https://sjipiao.fliggy.com/flight_search_result.htm?${params.toString()}`;
    },
  },
  ly: {
    id: 'ly',
    name: '同程旅行',
    description: '同程国内机票渠道，常有航司直连优惠',
    partition: 'persist:ota-ly',
    loginUrl: 'https://passport.ly.com/?pageurl=https%3A%2F%2Fwww.ly.com%2FFlightQuery.aspx',
    cookieDomains: ['ly.com'],
    authCookieNames: ['CNUser', 'ly_uid', 'memberId', 'UserInfo', 'loginName'],
    buildSearchUrl: (req) => {
      const params = new URLSearchParams({
        date: req.date,
        from: req.fromName || req.from,
        to: req.toName || req.to,
      });
      return `https://www.ly.com/flights/itinerary/oneway/${encodeURIComponent(req.from)}-${encodeURIComponent(req.to)}?${params.toString()}`;
    },
  },
  qunar: {
    id: 'qunar',
    name: '去哪儿',
    description: '多代理商低价聚合渠道',
    partition: 'persist:ota-qunar',
    loginUrl: 'https://user.qunar.com/passport/login.jsp?ret=https%3A%2F%2Fflight.qunar.com%2F',
    cookieDomains: ['qunar.com'],
    authCookieNames: ['_q', '_v', '_t', 'QN25', 'QN42'],
    buildSearchUrl: (req) => {
      const params = new URLSearchParams({
        searchDepartureAirport: req.fromName || req.from,
        searchArrivalAirport: req.toName || req.to,
        searchDepartureTime: req.date,
        nextNDays: '0',
        startSearch: 'true',
        fromCode: req.from,
        toCode: req.to,
      });
      return `https://flight.qunar.com/site/oneway_list.htm?${params.toString()}`;
    },
  },
};

export interface CookieLike {
  name: string;
  value?: string;
  domain?: string;
}

export function hasLoginCookie(platformId: OtaPlatformId, cookies: CookieLike[]): boolean {
  const meta = OTA_PLATFORMS[platformId];
  const authNames = new Set(meta.authCookieNames);
  return cookies.some((cookie) => {
    if (!cookie.value || !authNames.has(cookie.name)) return false;
    if (!cookie.domain) return true;
    const normalized = cookie.domain.replace(/^\./, '').toLowerCase();
    return meta.cookieDomains.some((d) => normalized === d || normalized.endsWith(`.${d}`));
  });
}

export function detectAuthOrVerificationWall(
  _platformId: OtaPlatformId,
  currentUrl: string,
  pageTitle: string,
  bodySnippet: string,
): 'needs_login' | 'verification_required' | null {
  const url = (currentUrl || '').toLowerCase();
  const title = (pageTitle || '').toLowerCase();
  const body = (bodySnippet || '').toLowerCase();

  if (
    url.includes('passport.ctrip.com') ||
    url.includes('login.taobao.com') ||
    url.includes('passport.ly.com') ||
    url.includes('user.qunar.com/passport') ||
    url.includes('/login') ||
    title.includes('登录') ||
    title.includes('sign in')
  ) {
    return 'needs_login';
  }

  const verifyKeywords = [
    '滑动验证',
    '拖动滑块',
    '安全验证',
    '人机验证',
    '行为验证',
    'captcha',
    'baxia',
    'sec_verify',
    'verify.html',
    'anti-spider',
    '访问验证',
    '请完成验证',
  ];
  if (verifyKeywords.some((kw) => url.includes(kw) || title.includes(kw) || body.includes(kw))) {
    return 'verification_required';
  }
  return null;
}

function normalizeClock(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const text = String(raw).trim();
  const match = text.match(/(?:^|[^0-9])([01][0-9]|2[0-3]):([0-5][0-9])/);
  return match ? `${match[1]}:${match[2]}` : '';
}

function parsePrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 50 || raw > 50000) return null;
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[,¥￥元\s]/g, '');
    if (!/^\d{2,5}(?:\.\d{1,2})?$/.test(cleaned)) return null;
    const val = Number(cleaned);
    if (!Number.isFinite(val) || val < 50 || val > 50000) return null;
    return val;
  }
  return null;
}

function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

function validFlightNo(raw: unknown): string {
  const text = cleanText(raw).toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9]{2}\d{3,4}[A-Z]?$/.test(text) ? text : '';
}

function resolveAirportCode(raw: unknown, allowed: Set<string>, fallback: string): string {
  const code = cleanText(raw).toUpperCase();
  if (/^[A-Z]{3}$/.test(code) && (allowed.size === 0 || allowed.has(code))) {
    return code;
  }
  return fallback;
}

function buildOffer(
  platformId: OtaPlatformId,
  req: ScrapeRouteRequest,
  fields: {
    price: number;
    flightNo?: string;
    airline?: string;
    fromCode?: string;
    toCode?: string;
    departure?: string;
    arrival?: string;
    taxIncluded?: boolean;
    cabin?: string;
  },
): ScrapedFlightOffer {
  const meta = OTA_PLATFORMS[platformId];
  const allowedFrom = new Set([req.from, ...(req.fromAirports || [])]);
  const allowedTo = new Set([req.to, ...(req.toAirports || [])]);
  const defaultFrom = req.fromAirports?.[0] || req.from;
  const defaultTo = req.toAirports?.[0] || req.to;
  return {
    channel: platformId,
    channel_name: meta.name,
    price: fields.price.toFixed(2),
    tax_included: Boolean(fields.taxIncluded),
    flight_no: fields.flightNo || '',
    airline: fields.airline || '',
    from_code: resolveAirportCode(fields.fromCode, allowedFrom, defaultFrom),
    to_code: resolveAirportCode(fields.toCode, allowedTo, defaultTo),
    departure: fields.departure || '',
    arrival: fields.arrival || '',
    cabin: fields.cabin || '经济舱',
    url: meta.buildSearchUrl(req),
  };
}

function extractCtripJson(payload: Record<string, unknown>, req: ScrapeRouteRequest): ScrapedFlightOffer[] {
  const offers: ScrapedFlightOffer[] = [];
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const list =
    (Array.isArray(data.flightItineraryList) && data.flightItineraryList) ||
    (Array.isArray(data.routeList) && data.routeList) ||
    [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const segments = Array.isArray(row.flightSegments) ? row.flightSegments : [];
    const firstSeg = (segments[0] && typeof segments[0] === 'object' ? segments[0] : row) as Record<string, unknown>;
    const flightList = Array.isArray(firstSeg.flightList) ? firstSeg.flightList : [];
    const leg = (flightList[0] && typeof flightList[0] === 'object' ? flightList[0] : firstSeg) as Record<string, unknown>;

    const priceList = Array.isArray(row.priceList) ? row.priceList : [];
    let bestPrice: number | null = parsePrice(row.lowestPrice ?? row.price ?? row.adultPrice);
    for (const p of priceList) {
      if (!p || typeof p !== 'object') continue;
      const pObj = p as Record<string, unknown>;
      const candidate = parsePrice(pObj.adultPrice ?? pObj.price ?? pObj.salePrice);
      if (candidate !== null && (bestPrice === null || candidate < bestPrice)) {
        bestPrice = candidate;
      }
    }
    if (bestPrice === null) continue;

    const flightNo = validFlightNo(leg.flightNo ?? leg.flightNumber ?? row.flightNo);
    const airline = cleanText(leg.airlineName ?? leg.marketAirlineName ?? row.airlineName);
    const depTime = normalizeClock(leg.departureDateTime ?? leg.depTime ?? leg.departureTime ?? row.departureTime);
    const arrTime = normalizeClock(leg.arrivalDateTime ?? leg.arrTime ?? leg.arrivalTime ?? row.arrivalTime);
    const fromCode = cleanText(leg.departureAirportCode ?? leg.dPort ?? row.fromCode);
    const toCode = cleanText(leg.arrivalAirportCode ?? leg.aPort ?? row.toCode);

    if (!flightNo && !depTime) continue;
    offers.push(
      buildOffer('ctrip', req, {
        price: bestPrice,
        flightNo,
        airline,
        fromCode,
        toCode,
        departure: depTime,
        arrival: arrTime,
      }),
    );
  }
  return offers;
}

function extractFliggyJson(payload: Record<string, unknown>, req: ScrapeRouteRequest): ScrapedFlightOffer[] {
  const offers: ScrapedFlightOffer[] = [];
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const list =
    (Array.isArray(data.flight) && data.flight) ||
    (Array.isArray(data.flights) && data.flights) ||
    (Array.isArray(data.owFlights) && data.owFlights) ||
    (Array.isArray(data.flightList) && data.flightList) ||
    [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const price = parsePrice(
      row.minPrice ?? row.lowestPrice ?? row.price ?? row.cabinPrice ?? row.adultPrice,
    );
    if (price === null) continue;
    const flightNo = validFlightNo(row.flightNo ?? row.flightNumber ?? row.code);
    const airline = cleanText(row.airlineName ?? row.airLineName ?? row.airline);
    const depTime = normalizeClock(row.depTime ?? row.depTimeStr ?? row.departureTime ?? row.startTime);
    const arrTime = normalizeClock(row.arrTime ?? row.arrTimeStr ?? row.arrivalTime ?? row.endTime);
    const fromCode = cleanText(row.depAirport ?? row.depCityCode ?? row.orgAirport);
    const toCode = cleanText(row.arrAirport ?? row.arrCityCode ?? row.dstAirport);
    if (!flightNo && !depTime) continue;
    offers.push(
      buildOffer('fliggy', req, {
        price,
        flightNo,
        airline,
        fromCode,
        toCode,
        departure: depTime,
        arrival: arrTime,
      }),
    );
  }
  return offers;
}

function extractTongchengJson(payload: Record<string, unknown>, req: ScrapeRouteRequest): ScrapedFlightOffer[] {
  const offers: ScrapedFlightOffer[] = [];
  const body = (payload.body && typeof payload.body === 'object' ? payload.body : payload) as Record<string, unknown>;
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
  const list =
    (Array.isArray(data.FlightInfoSimpleList) && data.FlightInfoSimpleList) ||
    (Array.isArray(data.flightList) && data.flightList) ||
    (Array.isArray(data.flights) && data.flights) ||
    [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const price = parsePrice(
      row.lowestPrice ?? row.minPrice ?? row.clientPrice ?? row.price ?? row.fare,
    );
    if (price === null) continue;
    const flightNo = validFlightNo(row.flightNo ?? row.FlightNo ?? row.flightNumber);
    const airline = cleanText(row.airCompanyName ?? row.airlineName ?? row.airline);
    const depTime = normalizeClock(row.flyOffTime ?? row.depTime ?? row.departureTime);
    const arrTime = normalizeClock(row.arrivalTime ?? row.arrTime ?? row.landTime);
    const fromCode = cleanText(row.originAirportCode ?? row.depAirportCode ?? row.fromCode);
    const toCode = cleanText(row.arriveAirportCode ?? row.arrAirportCode ?? row.toCode);
    if (!flightNo && !depTime) continue;
    offers.push(
      buildOffer('ly', req, {
        price,
        flightNo,
        airline,
        fromCode,
        toCode,
        departure: depTime,
        arrival: arrTime,
      }),
    );
  }
  return offers;
}

function extractQunarJson(payload: Record<string, unknown>, req: ScrapeRouteRequest): ScrapedFlightOffer[] {
  const offers: ScrapedFlightOffer[] = [];
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const list =
    (Array.isArray(data.flights) && data.flights) ||
    (Array.isArray(data.flightList) && data.flightList) ||
    [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const binfo = (row.binfo && typeof row.binfo === 'object' ? row.binfo : row) as Record<string, unknown>;
    const price = parsePrice(
      row.minPrice ?? row.barePrice ?? row.lowPrice ?? row.price ?? binfo.price,
    );
    if (price === null) continue;
    const flightNo = validFlightNo(binfo.airCode ?? binfo.flightNo ?? row.flightNo ?? row.code);
    const airline = cleanText(binfo.fullName ?? binfo.shortName ?? binfo.airline ?? row.airline);
    const depTime = normalizeClock(binfo.depTime ?? row.depTime ?? row.departureTime);
    const arrTime = normalizeClock(binfo.arrTime ?? row.arrTime ?? row.arrivalTime);
    const fromCode = cleanText(binfo.depAirport ?? row.depCode);
    const toCode = cleanText(binfo.arrAirport ?? row.arrCode);
    if (!flightNo && !depTime) continue;
    offers.push(
      buildOffer('qunar', req, {
        price,
        flightNo,
        airline,
        fromCode,
        toCode,
        departure: depTime,
        arrival: arrTime,
      }),
    );
  }
  return offers;
}

function extractGenericFlightNodes(
  platformId: OtaPlatformId,
  node: unknown,
  req: ScrapeRouteRequest,
  depth = 0,
): ScrapedFlightOffer[] {
  if (depth > 6 || !node || typeof node !== 'object') return [];
  const results: ScrapedFlightOffer[] = [];
  if (Array.isArray(node)) {
    for (const child of node.slice(0, 120)) {
      results.push(...extractGenericFlightNodes(platformId, child, req, depth + 1));
    }
    return results;
  }

  const obj = node as Record<string, unknown>;
  const flightNo = validFlightNo(obj.flightNo ?? obj.flightNumber ?? obj.airCode ?? obj.FlightNo);
  const price = parsePrice(
    obj.lowestPrice ?? obj.minPrice ?? obj.adultPrice ?? obj.barePrice ?? obj.salePrice ?? obj.price,
  );
  const depTime = normalizeClock(
    obj.depTime ?? obj.departureTime ?? obj.departureDateTime ?? obj.flyOffTime ?? obj.startTime,
  );
  const arrTime = normalizeClock(obj.arrTime ?? obj.arrivalTime ?? obj.arrivalDateTime ?? obj.endTime);
  if (flightNo && price !== null && depTime) {
    results.push(
      buildOffer(platformId, req, {
        price,
        flightNo,
        airline: cleanText(obj.airlineName ?? obj.airline ?? obj.airCompanyName),
        fromCode: cleanText(obj.depAirportCode ?? obj.departureAirportCode ?? obj.depAirport ?? obj.fromCode),
        toCode: cleanText(obj.arrAirportCode ?? obj.arrivalAirportCode ?? obj.arrAirport ?? obj.toCode),
        departure: depTime,
        arrival: arrTime,
      }),
    );
  }

  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      results.push(...extractGenericFlightNodes(platformId, value, req, depth + 1));
    }
  }
  return results;
}

export function extractOffersFromApiJson(
  platformId: OtaPlatformId,
  _url: string,
  bodyText: string,
  req: ScrapeRouteRequest,
): ScrapedFlightOffer[] {
  if (!bodyText || bodyText.length > 4 * 1024 * 1024) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const payload = parsed as Record<string, unknown>;

  let offers: ScrapedFlightOffer[] = [];
  if (platformId === 'ctrip') offers = extractCtripJson(payload, req);
  else if (platformId === 'fliggy') offers = extractFliggyJson(payload, req);
  else if (platformId === 'ly') offers = extractTongchengJson(payload, req);
  else if (platformId === 'qunar') offers = extractQunarJson(payload, req);

  if (offers.length === 0) {
    offers = extractGenericFlightNodes(platformId, payload, req);
  }
  return dedupeAndSortOffers(offers);
}

export interface DomFlightCardInput {
  text: string;
  flightNo?: string;
  airline?: string;
  departure?: string;
  arrival?: string;
  price?: string | number;
}

export function extractOffersFromDomItems(
  platformId: OtaPlatformId,
  domItems: DomFlightCardInput[],
  req: ScrapeRouteRequest,
): ScrapedFlightOffer[] {
  const offers: ScrapedFlightOffer[] = [];
  for (const item of domItems) {
    if (!item || typeof item.text !== 'string') continue;
    const text = item.text.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 500) continue;

    const flightMatch = text.match(/\b([A-Z0-9]{2}\d{3,4}[A-Z]?)\b/);
    const flightNo = validFlightNo(item.flightNo) || (flightMatch ? validFlightNo(flightMatch[1]) : '');
    const timeMatches = text.match(/\b([01]\d|2[0-3]):[0-5]\d\b/g) || [];
    const departure = normalizeClock(item.departure) || timeMatches[0] || '';
    const arrival = normalizeClock(item.arrival) || timeMatches[1] || '';

    let price = parsePrice(item.price);
    if (price === null) {
      const priceMatches = Array.from(text.matchAll(/[¥￥]\s*(\d{2,5}(?:\.\d{1,2})?)/g));
      const candidates = priceMatches
        .map((m) => parsePrice(m[1]))
        .filter((v): v is number => v !== null);
      if (candidates.length > 0) {
        price = Math.min(...candidates);
      }
    }
    if (price === null || (!flightNo && !departure)) continue;

    offers.push(
      buildOffer(platformId, req, {
        price,
        flightNo,
        airline: cleanText(item.airline),
        departure,
        arrival,
      }),
    );
  }
  return dedupeAndSortOffers(offers);
}

export function dedupeAndSortOffers(offers: ScrapedFlightOffer[]): ScrapedFlightOffer[] {
  const seen = new Set<string>();
  const valid: ScrapedFlightOffer[] = [];
  for (const offer of offers) {
    const num = Number(offer.price);
    if (!Number.isFinite(num) || num < 50 || num > 50000) continue;
    const key = `${offer.channel}|${offer.flight_no}|${offer.departure}|${offer.price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(offer);
  }
  valid.sort((a, b) => Number(a.price) - Number(b.price));
  return valid.slice(0, 15);
}
