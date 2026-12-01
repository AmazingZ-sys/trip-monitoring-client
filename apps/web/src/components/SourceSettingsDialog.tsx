import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  SOURCE_META,
  type FarewatchClient,
  type SourceId,
  type SourceSettingsResponse,
  type TicketMonitorSettings,
} from '@farewatch/shared';
import { openExternalUrl } from '../platform/bridge';
import { Modal } from './Modal';

interface SourceSettingsDialogProps {
  open: boolean;
  demo: boolean;
  client: FarewatchClient;
  onClose: () => void;
}

export function SourceSettingsDialog({ open, demo, client, onClose }: SourceSettingsDialogProps) {
  const [savedSources, setSavedSources] = useState<SourceSettingsResponse['sources'] | null>(null);
  const [inputs, setInputs] = useState<Partial<Record<SourceId, string>>>({});
  const [removals, setRemovals] = useState<Set<SourceId>>(new Set());

  const [tmSaved, setTmSaved] = useState<TicketMonitorSettings | null>(null);
  const [tmUrl, setTmUrl] = useState('');
  const [tmToken, setTmToken] = useState('');
  const [tmClearToken, setTmClearToken] = useState(false);
  const [tmEstimateTax, setTmEstimateTax] = useState(false);
  const [tmAirportFee, setTmAirportFee] = useState('50');
  const [tmFuelFee, setTmFuelFee] = useState('20');

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setFeedback({ text: '正在读取数据源设置…', error: false });
    setInputs({});
    setRemovals(new Set());
    setTmToken('');
    setTmClearToken(false);

    Promise.all([client.getSourceSettings(), client.getTicketMonitorSettings()])
      .then(([srcRes, tmRes]) => {
        if (!active) return;
        setSavedSources(srcRes.sources);
        setTmSaved(tmRes);
        setTmUrl(tmRes.url);
        setTmEstimateTax(tmRes.estimate_tax);
        setTmAirportFee(tmRes.airport_fee);
        setTmFuelFee(tmRes.fuel_fee);
        setFeedback({ text: '', error: false });
      })
      .catch((err) => {
        if (!active) return;
        setFeedback({ text: err instanceof Error ? err.message : '读取失败', error: true });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, client]);

  const sourceChanges: Partial<Record<SourceId, string>> = {};
  for (const meta of SOURCE_META) {
    if (removals.has(meta.id)) {
      sourceChanges[meta.id] = '';
    } else if (inputs[meta.id]?.trim()) {
      sourceChanges[meta.id] = inputs[meta.id]!.trim();
    }
  }

  const tmChanges: Record<string, unknown> = {};
  if (tmSaved) {
    if (tmUrl.trim().replace(/\/+$/, '') !== tmSaved.url) {
      tmChanges.url = tmUrl.trim();
    }
    if (tmClearToken) {
      tmChanges.token = '';
    } else if (tmToken.trim()) {
      tmChanges.token = tmToken.trim();
    }
    if (tmEstimateTax !== tmSaved.estimate_tax) {
      tmChanges.estimate_tax = tmEstimateTax;
    }
    if (tmAirportFee.trim() !== tmSaved.airport_fee) {
      tmChanges.airport_fee = tmAirportFee.trim();
    }
    if (tmFuelFee.trim() !== tmSaved.fuel_fee) {
      tmChanges.fuel_fee = tmFuelFee.trim();
    }
  }

  const hasChanges = Object.keys(sourceChanges).length > 0 || Object.keys(tmChanges).length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!hasChanges || saving) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      if (Object.keys(sourceChanges).length > 0) {
        const res = await client.updateSourceSettings(sourceChanges);
        setSavedSources(res.sources);
        setInputs({});
        setRemovals(new Set());
      }
      if (Object.keys(tmChanges).length > 0) {
        const tmRes = await client.updateTicketMonitorSettings(tmChanges);
        setTmSaved(tmRes);
        setTmUrl(tmRes.url);
        setTmToken('');
        setTmClearToken(false);
        setTmEstimateTax(tmRes.estimate_tax);
        setTmAirportFee(tmRes.airport_fee);
        setTmFuelFee(tmRes.fuel_fee);
      }
      setFeedback({ text: '数据源设置已保存', error: false });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '保存失败', error: true });
    } finally {
      setSaving(false);
    }
  }

  const flightSources = SOURCE_META.filter((item) => item.group === 'flight');
  const railSources = SOURCE_META.filter((item) => item.group === 'rail');

  return (
    <Modal open={open} title="数据源设置" onClose={onClose} disableClose={saving}>
      <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <p className="text-xs text-slate-600 leading-relaxed">
            机票任选一个来源即可；火车票默认直连铁路 12306 公开接口（免密钥）。
            {demo ? ' 当前处于演示模式。' : ' 保存后下次查询立即生效。'}
          </p>

          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500">正在读取配置…</div>
          ) : (
            <>
              <section className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">机票 API 数据源</h3>
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50/40">
                  {flightSources.map((meta) => {
                    const status = savedSources?.[meta.id];
                    const clearing = removals.has(meta.id);
                    const pending = Boolean(inputs[meta.id]?.trim()) || clearing;
                    return (
                      <div key={meta.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <label htmlFor={`src-${meta.id}`} className="text-sm font-medium text-slate-900">
                            {meta.name}
                          </label>
                          <p className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                            <span>{meta.description}</span>
                            <button
                              type="button"
                              onClick={() => openExternalUrl(meta.url)}
                              className="inline-flex items-center gap-0.5 text-sky-700 hover:underline"
                            >
                              获取密钥 <ExternalLink className="w-3 h-3" />
                            </button>
                          </p>
                        </div>
                        <div className="sm:w-64 space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className={pending ? 'text-amber-700 font-medium' : status?.configured ? 'text-emerald-700' : 'text-slate-400'}>
                              {clearing
                                ? '待清除'
                                : inputs[meta.id]?.trim()
                                  ? '待保存'
                                  : status?.configured
                                    ? status.origin === 'environment'
                                      ? '已配置 · 环境变量'
                                      : '已配置 · 后台'
                                    : '未配置'}
                            </span>
                            {status?.configured && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRemovals((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(meta.id)) next.delete(meta.id);
                                    else {
                                      next.add(meta.id);
                                      setInputs((cur) => ({ ...cur, [meta.id]: '' }));
                                    }
                                    return next;
                                  });
                                }}
                                className="text-sky-700 hover:underline"
                              >
                                {clearing ? '撤销清除' : '清除'}
                              </button>
                            )}
                          </div>
                          <input
                            id={`src-${meta.id}`}
                            type="password"
                            disabled={clearing || saving}
                            value={inputs[meta.id] || ''}
                            onChange={(e) => setInputs((prev) => ({ ...prev, [meta.id]: e.target.value }))}
                            placeholder={clearing ? '保存后停用此来源' : status?.configured ? '输入新密钥以替换' : '输入 API Key'}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none disabled:bg-slate-100"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">OTA 多渠道采集（ticket-monitoring）</h3>
                  <span className={`text-xs font-medium ${tmSaved?.configured ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {tmSaved?.configured ? '已接入采集服务' : '未配置'}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 space-y-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    对接 <code className="rounded bg-slate-200/70 px-1 py-0.5">dengmeiluan/ticket-monitoring</code> 采集桥接服务（携程 / 飞猪 / 同程 / 途牛）。默认国内裸价仅作为参考裸价展示；开启「估算含税」后可折算机建燃油费参与比价。
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label htmlFor="tm-url" className="block text-xs font-medium text-slate-700 mb-1">
                        采集服务地址（Sidecar 或桌面本地引擎）
                      </label>
                      <input
                        id="tm-url"
                        type="url"
                        value={tmUrl}
                        disabled={saving}
                        onChange={(e) => setTmUrl(e.target.value)}
                        placeholder="例如 http://ticket-scraper:8766 或 http://127.0.0.1:8766"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <label htmlFor="tm-token" className="font-medium text-slate-700">
                          采集服务访问令牌（选填）
                        </label>
                        {tmSaved?.token_set && (
                          <button
                            type="button"
                            onClick={() => {
                              setTmClearToken((prev) => !prev);
                              setTmToken('');
                            }}
                            className="text-sky-700 hover:underline"
                          >
                            {tmClearToken ? '撤销清除' : '清除令牌'}
                          </button>
                        )}
                      </div>
                      <input
                        id="tm-token"
                        type="password"
                        disabled={tmClearToken || saving}
                        value={tmToken}
                        onChange={(e) => setTmToken(e.target.value)}
                        placeholder={
                          tmClearToken
                            ? '保存后清除令牌'
                            : tmSaved?.token_set
                              ? '已保存，输入新令牌以替换'
                              : '无鉴权可留空'
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2 flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                      <div>
                        <p className="text-sm font-medium text-slate-900">国内裸价开启「估算含税」</p>
                        <p className="text-xs text-slate-500">关闭时仅作为参考裸价展示，不污染含税总价对比</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={tmEstimateTax}
                        disabled={saving}
                        onChange={(e) => setTmEstimateTax(e.target.checked)}
                        className="h-4 w-4 accent-slate-900"
                      />
                    </div>
                    {tmEstimateTax && (
                      <>
                        <div>
                          <label htmlFor="tm-airport-fee" className="block text-xs font-medium text-slate-700 mb-1">
                            估算机建费（元）
                          </label>
                          <input
                            id="tm-airport-fee"
                            type="number"
                            min="0"
                            max="2000"
                            step="1"
                            value={tmAirportFee}
                            onChange={(e) => setTmAirportFee(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label htmlFor="tm-fuel-fee" className="block text-xs font-medium text-slate-700 mb-1">
                            估算燃油附加费（元）
                          </label>
                          <input
                            id="tm-fuel-fee"
                            type="number"
                            min="0"
                            max="2000"
                            step="1"
                            value={tmFuelFee}
                            onChange={(e) => setTmFuelFee(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">动车 / 火车票数据源</h3>
                  <span className="text-xs text-slate-500">12306 主源免密钥默认启用</span>
                </div>
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50/40">
                  {railSources.map((meta) => {
                    const status = savedSources?.[meta.id];
                    const clearing = removals.has(meta.id);
                    const pending = Boolean(inputs[meta.id]?.trim()) || clearing;
                    return (
                      <div key={meta.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <label htmlFor={`src-${meta.id}`} className="text-sm font-medium text-slate-900">
                            {meta.name}
                          </label>
                          <p className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                            <span>{meta.description}</span>
                            <button
                              type="button"
                              onClick={() => openExternalUrl(meta.url)}
                              className="inline-flex items-center gap-0.5 text-sky-700 hover:underline"
                            >
                              获取密钥 <ExternalLink className="w-3 h-3" />
                            </button>
                          </p>
                        </div>
                        <div className="sm:w-64 space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className={pending ? 'text-amber-700 font-medium' : status?.configured ? 'text-emerald-700' : 'text-slate-400'}>
                              {clearing
                                ? '待清除'
                                : inputs[meta.id]?.trim()
                                  ? '待保存'
                                  : status?.configured
                                    ? status.origin === 'environment'
                                      ? '已配置 · 环境变量'
                                      : '已配置 · 后台'
                                    : '未配置'}
                            </span>
                            {status?.configured && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRemovals((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(meta.id)) next.delete(meta.id);
                                    else {
                                      next.add(meta.id);
                                      setInputs((cur) => ({ ...cur, [meta.id]: '' }));
                                    }
                                    return next;
                                  });
                                }}
                                className="text-sky-700 hover:underline"
                              >
                                {clearing ? '撤销清除' : '清除'}
                              </button>
                            )}
                          </div>
                          <input
                            id={`src-${meta.id}`}
                            type="password"
                            disabled={clearing || saving}
                            value={inputs[meta.id] || ''}
                            onChange={(e) => setInputs((prev) => ({ ...prev, [meta.id]: e.target.value }))}
                            placeholder={clearing ? '保存后停用此来源' : status?.configured ? '输入新密钥以替换' : '输入 API Key'}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none disabled:bg-slate-100"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
          <p className={`text-xs ${feedback.error ? 'text-rose-600' : 'text-slate-600'}`}>
            {feedback.text || (hasChanges ? '有未保存的更改' : '')}
          </p>
          <button
            type="submit"
            disabled={!hasChanges || saving}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
          >
            {saving ? '保存中…' : '保存设置'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
