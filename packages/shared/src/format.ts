const shortTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const weekdayFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  weekday: 'long',
});

export function formatTimestamp(seconds: number): string {
  return shortTimeFormatter.format(seconds * 1000);
}

export function formatWeekday(isoDate: string): string {
  return weekdayFormatter.format(new Date(`${isoDate}T12:00:00+08:00`));
}

export function safeHttpsUrl(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

export function buildFlightSearchUrl(base: string, travelDate: string): string {
  const safeBase = safeHttpsUrl(base) || 'https://flights.ctrip.com/online/list/oneway-kmg-bjs';
  const url = new URL(safeBase);
  url.searchParams.set('depdate', travelDate);
  url.searchParams.set('adult', '1');
  return url.href;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('服务器地址仅支持 http:// 或 https://');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}
