import { addDays, eachDayOfInterval, format, isAfter, isBefore, parseISO, startOfDay } from 'date-fns';
import { CalendarPlus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DayPicker, type DateRange } from 'react-day-picker';
import { zhCN } from 'react-day-picker/locale';

type PickerMode = 'single' | 'range' | 'multiple';

interface DatePickerPanelProps {
  today?: string;
  existingDates: string[];
  onAddDates: (dates: string[]) => Promise<{ ok: boolean; error?: string; count?: number }>;
}

const MODE_LABELS: Array<{ id: PickerMode; label: string }> = [
  { id: 'single', label: '单选' },
  { id: 'range', label: '区间批量' },
  { id: 'multiple', label: '多选批量' },
];

function toIso(d: Date): string {
  return format(d, 'yyyy-MM-dd');
}

export function DatePickerPanel({ today, existingDates, onAddDates }: DatePickerPanelProps) {
  const [mode, setMode] = useState<PickerMode>('range');
  const [single, setSingle] = useState<Date | undefined>(undefined);
  const [range, setRange] = useState<DateRange | undefined>(undefined);
  const [multiple, setMultiple] = useState<Date[] | undefined>([]);
  const [bulkText, setBulkText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  const minDate = useMemo(() => {
    if (today) {
      const parsed = parseISO(today);
      if (!Number.isNaN(parsed.getTime())) return startOfDay(parsed);
    }
    return startOfDay(new Date());
  }, [today]);

  const watchedDates = useMemo(
    () =>
      existingDates
        .map((d) => parseISO(d))
        .filter((d) => !Number.isNaN(d.getTime())),
    [existingDates],
  );

  const existingSet = useMemo(() => new Set(existingDates), [existingDates]);

  const calendarSelectedIso = useMemo(() => {
    if (mode === 'single') {
      return single ? [toIso(single)] : [];
    }
    if (mode === 'range') {
      if (!range?.from) return [];
      const from = range.from;
      const to = range.to && !isBefore(range.to, from) ? range.to : from;
      const days = eachDayOfInterval({ start: from, end: to });
      return days.slice(0, 60).map(toIso);
    }
    return Array.from(new Set((multiple || []).map(toIso))).sort();
  }, [mode, single, range, multiple]);

  const textSelectedIso = useMemo(
    () =>
      bulkText
        .split(/[\s,，、；;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [bulkText],
  );

  const allSelectedIso = useMemo(
    () => Array.from(new Set([...calendarSelectedIso, ...textSelectedIso])).sort(),
    [calendarSelectedIso, textSelectedIso],
  );

  const newDatesToAdd = useMemo(
    () => allSelectedIso.filter((d) => !existingSet.has(d)),
    [allSelectedIso, existingSet],
  );

  function applyQuickRange(daysAheadStart: number, daysAheadEnd: number) {
    const start = addDays(minDate, daysAheadStart);
    const end = addDays(minDate, daysAheadEnd);
    setMode('range');
    setRange({ from: start, to: end });
    setFeedback({ text: '', error: false });
  }

  function applyWeekend(nextWeek: boolean) {
    const dow = minDate.getDay(); // 0=Sun..6=Sat
    let daysUntilSat = (6 - dow + 7) % 7;
    if (nextWeek) daysUntilSat += 7;
    const sat = addDays(minDate, daysUntilSat);
    const sun = addDays(sat, 1);
    setMode('range');
    setRange({ from: sat, to: sun });
    setFeedback({ text: '', error: false });
  }

  function clearSelection() {
    setSingle(undefined);
    setRange(undefined);
    setMultiple([]);
    setBulkText('');
    setFeedback({ text: '', error: false });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!allSelectedIso.length) {
      setFeedback({ text: '请在日历中选择或输入至少一个出发日期', error: true });
      return;
    }
    setSubmitting(true);
    setFeedback({ text: '', error: false });
    const res = await onAddDates(allSelectedIso);
    setSubmitting(false);
    if (res.ok) {
      clearSelection();
      setFeedback({ text: `已保存 ${res.count ?? allSelectedIso.length} 个监控日期`, error: false });
    } else {
      setFeedback({ text: res.error || '添加失败', error: true });
    }
  }

  const sharedDayPickerProps = {
    locale: zhCN,
    disabled: { before: minDate },
    modifiers: { watched: watchedDates },
    modifiersClassNames: { watched: 'rdp-watched' },
    showOutsideDays: true,
    weekStartsOn: 1 as const,
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarPlus className="w-4 h-4 text-slate-700" />
          <h2 className="text-base font-bold text-slate-900">添加监控日期</h2>
        </div>
        {allSelectedIso.length > 0 && (
          <button
            type="button"
            onClick={clearSelection}
            className="text-xs text-slate-500 hover:text-slate-800"
          >
            清空已选
          </button>
        )}
      </div>

      <div className="grid grid-cols-3 rounded-xl bg-slate-100 p-1 text-xs font-medium">
        {MODE_LABELS.map((tab) => {
          const active = mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                setFeedback({ text: '', error: false });
              }}
              className={`rounded-lg py-1.5 transition ${
                active ? 'bg-white text-slate-900 shadow-sm font-semibold' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {mode === 'range' && (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => applyQuickRange(0, 6)}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            未来 7 天
          </button>
          <button
            type="button"
            onClick={() => applyQuickRange(0, 14)}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            未来 15 天
          </button>
          <button
            type="button"
            onClick={() => applyWeekend(false)}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            本周末
          </button>
          <button
            type="button"
            onClick={() => applyWeekend(true)}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            下周末
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="farewatch-calendar rounded-xl border border-slate-200/90 bg-slate-50/40 p-2.5">
          {mode === 'single' && (
            <DayPicker
              {...sharedDayPickerProps}
              mode="single"
              selected={single}
              onSelect={setSingle}
            />
          )}
          {mode === 'range' && (
            <DayPicker
              {...sharedDayPickerProps}
              mode="range"
              selected={range}
              max={60}
              onSelect={setRange}
            />
          )}
          {mode === 'multiple' && (
            <DayPicker
              {...sharedDayPickerProps}
              mode="multiple"
              selected={multiple}
              max={60}
              onSelect={setMultiple}
            />
          )}
          <div className="mt-1.5 px-1 flex items-center justify-between text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
              绿点表示已在监控中
            </span>
            <span>
              {mode === 'range' && '点选起止日期'}
              {mode === 'multiple' && '点击切换多选'}
              {mode === 'single' && '点选单个日期'}
            </span>
          </div>
        </div>

        {allSelectedIso.length > 0 && (
          <div className="rounded-xl border border-sky-200/80 bg-sky-50/60 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-sky-900">
              <span className="font-medium">
                已选 {allSelectedIso.length} 天
                {newDatesToAdd.length < allSelectedIso.length && `（含 ${newDatesToAdd.length} 个新日期）`}
              </span>
              {mode === 'range' && range?.from && (
                <span className="font-mono text-[11px] text-sky-700">
                  {toIso(range.from)}
                  {range.to && isAfter(range.to, range.from) ? ` ~ ${toIso(range.to)}` : ''}
                </span>
              )}
            </div>
            {mode === 'multiple' && multiple && multiple.length > 0 && (
              <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                {multiple
                  .slice()
                  .sort((a, b) => a.getTime() - b.getTime())
                  .map((d) => {
                    const iso = toIso(d);
                    return (
                      <span
                        key={iso}
                        className="inline-flex items-center gap-1 rounded-md bg-white border border-sky-200 px-1.5 py-0.5 text-[11px] font-mono text-slate-700"
                      >
                        {iso.slice(5)}
                        <button
                          type="button"
                          aria-label={`取消 ${iso}`}
                          onClick={() => setMultiple((prev) => (prev || []).filter((item) => toIso(item) !== iso))}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
              </div>
            )}
          </div>
        )}

        <details className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-slate-700 select-none">
            粘贴文本批量导入（可选）
          </summary>
          <textarea
            rows={2}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder="YYYY-MM-DD，每行或逗号分隔"
            className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
          />
        </details>

        <button
          type="submit"
          disabled={submitting || allSelectedIso.length === 0}
          className="w-full rounded-xl bg-slate-900 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
        >
          {submitting
            ? '保存中…'
            : allSelectedIso.length > 0
              ? `添加所选 ${allSelectedIso.length} 个日期`
              : '请选择出发日期'}
        </button>

        {feedback.text && (
          <p className={`text-xs ${feedback.error ? 'text-rose-600' : 'text-emerald-700'}`}>{feedback.text}</p>
        )}
      </form>
    </section>
  );
}
