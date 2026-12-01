import { ExternalLink, Plane, Train, Trash2 } from 'lucide-react';
import {
  buildFlightSearchUrl,
  formatTimestamp,
  formatWeekday,
  safeHttpsUrl,
  type DateRow,
  type QuoteKind,
  type QuoteResult,
} from '@farewatch/shared';
import { openExternalUrl } from '../platform/bridge';

interface QuoteCardProps {
  row: DateRow;
  today: string;
  links: { flight: string; rail: string };
  onRemove: (day: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  empty: '暂无可购报价',
  error: '查询失败',
  unconfigured: '待配置数据源',
};

function QuoteColumn({
  kind,
  result,
  fallbackUrl,
  title,
}: {
  kind: QuoteKind;
  result?: QuoteResult;
  fallbackUrl: string;
  title: string;
}) {
  const isFlight = kind === 'flight';
  const visible = result?.stale || result;
  const quote = visible?.quote;
  const isStale = Boolean(result?.stale);
  const targetUrl = safeHttpsUrl(quote?.url) || safeHttpsUrl(fallbackUrl);
  const reference = isFlight ? result?.reference : undefined;
  const comparisons = isFlight ? result?.comparisons || [] : [];
  const spread =
    comparisons.length >= 2
      ? Math.round(Number(comparisons[comparisons.length - 1].price) - Number(comparisons[0].price))
      : 0;

  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/60 p-4">
      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-600">
            {isFlight ? <Plane className="w-3.5 h-3.5 text-sky-600" /> : <Train className="w-3.5 h-3.5 text-emerald-600" />}
            <span>{title}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {isStale && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                历史报价
              </span>
            )}
            {quote && !isFlight && quote.seat === '动卧' && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                动卧
              </span>
            )}
          </div>
        </div>

        {quote ? (
          <div className="space-y-1.5">
            <div className="flex items-baseline gap-1">
              <span className="text-sm font-medium text-slate-500">¥</span>
              <span className="text-2xl font-bold tracking-tight text-slate-900">{quote.total}</span>
            </div>
            <p className="text-sm font-medium text-slate-800">
              {quote.service} {quote.seat}
              {quote.departure ? ` · ${quote.departure}` : ''}
              {quote.arrival
                ? `–${
                    quote.arrival_day_offset === 1
                      ? '次日 '
                      : quote.arrival_day_offset && quote.arrival_day_offset > 1
                        ? `+${quote.arrival_day_offset} 天 `
                        : ''
                  }${quote.arrival}`
                : ''}
            </p>
            {(quote.from_station || quote.to_station) && (
              <p className="text-xs text-slate-500">
                {[quote.from_station, quote.to_station].filter(Boolean).join(' → ')}
              </p>
            )}
            {isFlight && (
              <p className="text-xs text-slate-500">
                {[
                  ['票面', quote.base],
                  ['机建', quote.airport_fee],
                  ['燃油', quote.fuel_fee],
                  ...(quote.other_fees && Number(quote.other_fees) > 0 ? [['其他', quote.other_fees] as const] : []),
                ]
                  .map(([label, val]) => `${label} ${val == null ? '—' : `¥${val}`}`)
                  .join(' · ')}
                {[quote.base, quote.airport_fee, quote.fuel_fee].some((v) => v == null) ? '（来源缺分项）' : ''}
              </p>
            )}
            {visible && (
              <p className="text-xs text-slate-500">
                {visible.source} · {formatTimestamp(visible.checked_at)}
              </p>
            )}
            {result?.message && (
              <p className="text-xs text-slate-500">
                {result.message}
                {isStale && result.checked_at ? ` · ${formatTimestamp(result.checked_at)}` : ''}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-1 py-1">
            <p className="text-sm font-semibold text-slate-600">
              {result?.status ? STATUS_LABELS[result.status] || '待查询' : '待查询'}
            </p>
            {result?.message && (
              <p className="text-xs text-slate-500 leading-relaxed">
                {result.message}
                {result.checked_at ? ` · ${formatTimestamp(result.checked_at)}` : ''}
              </p>
            )}
          </div>
        )}

        {reference?.price && (
          <div className="mt-3 rounded-lg border border-sky-200/80 bg-sky-50/70 px-3 py-2 text-xs text-sky-900">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                {reference.source || 'OTA'} 参考裸价 <strong>¥{reference.price}</strong>
              </span>
              {safeHttpsUrl(reference.url) && (
                <button
                  type="button"
                  onClick={() => openExternalUrl(reference.url)}
                  className="inline-flex items-center gap-0.5 text-sky-700 hover:underline font-medium"
                >
                  核实 <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
            <p className="text-[11px] text-sky-700 mt-0.5">
              {reference.service ? `${reference.service} · ` : ''}含税口径及余票待核实
            </p>
          </div>
        )}

        {comparisons.length > 0 && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-white p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-700">多平台比价 · {comparisons.length} 个渠道</span>
              {spread > 0 && (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                  价差 ¥{spread}
                </span>
              )}
            </div>
            <div className="divide-y divide-slate-100">
              {comparisons.map((item, idx) => {
                const link = safeHttpsUrl(item.url);
                const taxLabel = item.estimated_tax ? '估算含税' : item.tax_included ? '含税' : '裸价';
                return (
                  <div key={`${item.channel}-${idx}`} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-slate-800 truncate">{item.channel_name}</span>
                        {idx === 0 && (
                          <span className="rounded bg-emerald-100 px-1 py-0.2 text-[10px] font-semibold text-emerald-800">
                            最低
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400">{taxLabel}</span>
                      </div>
                      {(item.service || item.departure) && (
                        <p className="text-[11px] text-slate-500 truncate">
                          {[item.service, item.departure].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-bold text-slate-900 tabular-nums">¥{item.price}</span>
                      {link && (
                        <button
                          type="button"
                          onClick={() => openExternalUrl(link)}
                          title={`打开 ${item.channel_name}`}
                          className="text-sky-600 hover:text-sky-800"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {targetUrl && (
        <div className="mt-3 pt-2.5 border-t border-slate-200/70">
          <button
            type="button"
            onClick={() => openExternalUrl(targetUrl)}
            className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-900 hover:underline"
          >
            <span>{isFlight ? '打开机票查询' : '打开 12306 查询'}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export function DateQuoteCard({ row, today, links, onRemove }: QuoteCardProps) {
  const expired = row.date < today;

  return (
    <article
      className={`rounded-2xl border bg-white p-4 sm:p-5 shadow-sm transition ${
        expired ? 'border-slate-200 opacity-65' : 'border-slate-200/90 hover:border-slate-300'
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-3.5">
        <div className="flex items-baseline gap-2.5 flex-wrap">
          <time dateTime={row.date} className="text-base font-bold text-slate-900 tabular-nums">
            {row.date}
          </time>
          <span className="text-xs font-medium text-slate-500">
            {formatWeekday(row.date)}
            {expired ? ' · 已过期' : ''}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onRemove(row.date)}
          aria-label={`移除 ${row.date}`}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>移除</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <QuoteColumn
          kind="flight"
          result={row.results.flight}
          fallbackUrl={buildFlightSearchUrl(links.flight, row.date)}
          title="机票订单总价"
        />
        <QuoteColumn
          kind="rail"
          result={row.results.rail}
          fallbackUrl={links.rail}
          title="动车票价（12306）"
        />
      </div>
    </article>
  );
}
