import { ArrowLeftRight, MapPin } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CityOption, FarewatchClient, RouteSettings } from '@farewatch/shared';
import { Modal } from './Modal';

interface RouteSettingsDialogProps {
  open: boolean;
  client: FarewatchClient;
  onClose: () => void;
  onSaved: () => void;
}

const POPULAR_ROUTES: Array<[string, string, string]> = [
  ['KMG', 'BJS', '昆明 → 北京'],
  ['SHA', 'BJS', '上海 → 北京'],
  ['BJS', 'CTU', '北京 → 成都'],
  ['CAN', 'SHA', '广州 → 上海'],
  ['SZX', 'CTU', '深圳 → 成都'],
  ['HGH', 'SYX', '杭州 → 三亚'],
];

export function RouteSettingsDialog({ open, client, onClose, onSaved }: RouteSettingsDialogProps) {
  const [cities, setCities] = useState<CityOption[]>([]);
  const [savedRoute, setSavedRoute] = useState<RouteSettings | null>(null);

  const [fromCode, setFromCode] = useState('KMG');
  const [fromName, setFromName] = useState('昆明');
  const [fromAirports, setFromAirports] = useState('KMG');
  const [fromRailCode, setFromRailCode] = useState('KMM');
  const [fromCtripCode, setFromCtripCode] = useState('kmg');
  const [fromQuery, setFromQuery] = useState('');

  const [toCode, setToCode] = useState('BJS');
  const [toName, setToName] = useState('北京');
  const [toAirports, setToAirports] = useState('PEK,PKX');
  const [toRailCode, setToRailCode] = useState('BJP');
  const [toCtripCode, setToCtripCode] = useState('bjs');
  const [toQuery, setToQuery] = useState('');

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  function hydrateRoute(route: RouteSettings) {
    setSavedRoute(route);
    setFromCode(route.from_code);
    setFromName(route.from_name);
    setFromAirports(route.from_airports.join(','));
    setFromRailCode(route.from_rail_code);
    setFromCtripCode(route.from_ctrip_code);

    setToCode(route.to_code);
    setToName(route.to_name);
    setToAirports(route.to_airports.join(','));
    setToRailCode(route.to_rail_code);
    setToCtripCode(route.to_ctrip_code);
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setFromQuery('');
    setToQuery('');
    setFeedback({ text: '正在读取航线配置…', error: false });
    client
      .getRouteSettings()
      .then((res) => {
        if (!active) return;
        setCities(res.cities);
        hydrateRoute(res.route);
        setFeedback({ text: '', error: false });
      })
      .catch((err) => {
        if (!active) return;
        setFeedback({ text: err instanceof Error ? err.message : '读取航线失败', error: true });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, client]);

  const cityMap = useMemo(() => new Map(cities.map((c) => [c.code, c])), [cities]);

  const filteredFromCities = useMemo(() => {
    const q = fromQuery.trim().toLowerCase();
    if (!q) return cities;
    return cities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.airports.some((a) => a.toLowerCase().includes(q)),
    );
  }, [cities, fromQuery]);

  const filteredToCities = useMemo(() => {
    const q = toQuery.trim().toLowerCase();
    if (!q) return cities;
    return cities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.airports.some((a) => a.toLowerCase().includes(q)),
    );
  }, [cities, toQuery]);

  function selectFromCity(code: string) {
    const city = cityMap.get(code);
    setFromCode(code);
    if (city) {
      setFromName(city.name);
      setFromAirports(city.airports.join(','));
      setFromRailCode(city.rail_code);
      setFromCtripCode(city.ctrip_code);
    }
  }

  function selectToCity(code: string) {
    const city = cityMap.get(code);
    setToCode(code);
    if (city) {
      setToName(city.name);
      setToAirports(city.airports.join(','));
      setToRailCode(city.rail_code);
      setToCtripCode(city.ctrip_code);
    }
  }

  function swapCities() {
    setFromCode(toCode);
    setFromName(toName);
    setFromAirports(toAirports);
    setFromRailCode(toRailCode);
    setFromCtripCode(toCtripCode);

    setToCode(fromCode);
    setToName(fromName);
    setToAirports(fromAirports);
    setToRailCode(fromRailCode);
    setToCtripCode(fromCtripCode);
  }

  const hasChanges =
    Boolean(savedRoute) &&
    (fromCode.trim().toUpperCase() !== savedRoute!.from_code ||
      fromName.trim() !== savedRoute!.from_name ||
      fromAirports.trim().toUpperCase() !== savedRoute!.from_airports.join(',') ||
      fromRailCode.trim().toUpperCase() !== savedRoute!.from_rail_code ||
      fromCtripCode.trim().toLowerCase() !== savedRoute!.from_ctrip_code ||
      toCode.trim().toUpperCase() !== savedRoute!.to_code ||
      toName.trim() !== savedRoute!.to_name ||
      toAirports.trim().toUpperCase() !== savedRoute!.to_airports.join(',') ||
      toRailCode.trim().toUpperCase() !== savedRoute!.to_rail_code ||
      toCtripCode.trim().toLowerCase() !== savedRoute!.to_ctrip_code);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!hasChanges || saving) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      const res = await client.updateRouteSettings({
        from_code: fromCode.trim().toUpperCase(),
        from_name: fromName.trim(),
        from_airports: fromAirports
          .split(/[\s,，]+/)
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        from_rail_code: fromRailCode.trim().toUpperCase(),
        from_ctrip_code: fromCtripCode.trim().toLowerCase(),
        to_code: toCode.trim().toUpperCase(),
        to_name: toName.trim(),
        to_airports: toAirports
          .split(/[\s,，]+/)
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        to_rail_code: toRailCode.trim().toUpperCase(),
        to_ctrip_code: toCtripCode.trim().toLowerCase(),
      });
      hydrateRoute(res.route);
      setFeedback({
        text: res.cleared_cache ? '航线已切换，正在重新查询新航线报价…' : '航线配置已更新',
        error: false,
      });
      onSaved();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '保存航线失败', error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} title="自定义监控航线" onClose={onClose} disableClose={saving} maxWidthClass="max-w-2xl">
      <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500">正在加载城市目录…</div>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-600">热门航线快捷切换</p>
                <div className="flex flex-wrap gap-2">
                  {POPULAR_ROUTES.map(([f, t, label]) => {
                    const active = fromCode === f && toCode === t;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          selectFromCity(f);
                          selectToCity(t);
                        }}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                          active
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-11 gap-3 items-start">
                <div className="md:col-span-5 space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-sky-600" /> 出发城市
                    </span>
                    <span className="text-xs font-mono text-slate-500">{fromCode}</span>
                  </div>
                  <input
                    type="text"
                    value={fromQuery}
                    onChange={(e) => setFromQuery(e.target.value)}
                    placeholder="搜索城市名或三字码（如 上海 / SHA）"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
                  />
                  <select
                    size={6}
                    value={cityMap.has(fromCode) ? fromCode : ''}
                    onChange={(e) => selectFromCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-slate-800 focus:border-sky-500 focus:outline-none"
                  >
                    {filteredFromCities.map((city) => (
                      <option key={city.code} value={city.code} className="py-1">
                        {city.name} ({city.code}) · {city.airports.join('/')}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-1 flex items-center justify-center md:pt-16">
                  <button
                    type="button"
                    onClick={swapCities}
                    title="互换出发地与目的地"
                    className="rounded-xl border border-slate-300 bg-white p-2.5 text-slate-700 hover:bg-slate-50 shadow-sm"
                  >
                    <ArrowLeftRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="md:col-span-5 space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-emerald-600" /> 到达城市
                    </span>
                    <span className="text-xs font-mono text-slate-500">{toCode}</span>
                  </div>
                  <input
                    type="text"
                    value={toQuery}
                    onChange={(e) => setToQuery(e.target.value)}
                    placeholder="搜索城市名或三字码（如 成都 / CTU）"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
                  />
                  <select
                    size={6}
                    value={cityMap.has(toCode) ? toCode : ''}
                    onChange={(e) => selectToCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-slate-800 focus:border-sky-500 focus:outline-none"
                  >
                    {filteredToCities.map((city) => (
                      <option key={city.code} value={city.code} className="py-1">
                        {city.name} ({city.code}) · {city.airports.join('/')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5 space-y-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="text-xs font-semibold text-slate-700 hover:text-slate-900"
                >
                  {showAdvanced ? '▾ 收起高级自定义代码（小众城市 / 手动机场码）' : '▸ 高级：自定义城市/机场三字码与 12306 站点码'}
                </button>
                {showAdvanced && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-700">出发地详情</p>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-xs text-slate-600">
                          城市代码
                          <input
                            type="text"
                            maxLength={3}
                            value={fromCode}
                            onChange={(e) => setFromCode(e.target.value.toUpperCase())}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          城市名称
                          <input
                            type="text"
                            value={fromName}
                            onChange={(e) => setFromName(e.target.value)}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          机场代码（逗号分隔）
                          <input
                            type="text"
                            value={fromAirports}
                            onChange={(e) => setFromAirports(e.target.value.toUpperCase())}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          12306 站码（选填）
                          <input
                            type="text"
                            maxLength={3}
                            value={fromRailCode}
                            onChange={(e) => setFromRailCode(e.target.value.toUpperCase())}
                            placeholder="如 KMM"
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-700">目的地详情</p>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-xs text-slate-600">
                          城市代码
                          <input
                            type="text"
                            maxLength={3}
                            value={toCode}
                            onChange={(e) => setToCode(e.target.value.toUpperCase())}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          城市名称
                          <input
                            type="text"
                            value={toName}
                            onChange={(e) => setToName(e.target.value)}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          机场代码（逗号分隔）
                          <input
                            type="text"
                            value={toAirports}
                            onChange={(e) => setToAirports(e.target.value.toUpperCase())}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                        <label className="text-xs text-slate-600">
                          12306 站码（选填）
                          <input
                            type="text"
                            maxLength={3}
                            value={toRailCode}
                            onChange={(e) => setToRailCode(e.target.value.toUpperCase())}
                            placeholder="如 BJP"
                            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200/80 rounded-xl px-3 py-2">
                切换航线后会自动清空旧航线的历史缓存报价（已添加的监控日期会保留），请点击「立即查询」获取新航线实时报价。
              </p>
            </>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
          <p className={`text-xs ${feedback.error ? 'text-rose-600' : 'text-slate-600'}`}>
            {feedback.text || (hasChanges ? `将切换为 ${fromName} (${fromCode}) → ${toName} (${toCode})` : '当前已保存')}
          </p>
          <button
            type="submit"
            disabled={!hasChanges || saving}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
          >
            {saving ? '保存中…' : '保存航线'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
