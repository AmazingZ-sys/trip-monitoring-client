import { Copy, ExternalLink, Globe, KeyRound, LogIn, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  SOURCE_META,
  formatTimestamp,
  type FarewatchClient,
  type OtaLoginState,
  type OtaManagerState,
  type OtaPlatformId,
  type RouteSettings,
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
  route?: RouteSettings;
  nextWatchDate?: string;
  onClose: () => void;
}

const LOGIN_BADGE: Record<OtaLoginState, { label: string; cls: string }> = {
  logged_in: { label: '已登录', cls: 'bg-emerald-100 text-emerald-800' },
  not_logged_in: { label: '未登录', cls: 'bg-slate-100 text-slate-600' },
  needs_login: { label: '需要登录', cls: 'bg-amber-100 text-amber-800' },
  verification_required: { label: '需安全验证', cls: 'bg-rose-100 text-rose-700' },
  unknown: { label: '检测中', cls: 'bg-slate-100 text-slate-500' },
};

function tomorrowIso(): string {
  const d = new Date(Date.now() + 86400_000);
  return d.toISOString().slice(0, 10);
}

export function SourceSettingsDialog({
  open,
  demo,
  client,
  route,
  nextWatchDate,
  onClose,
}: SourceSettingsDialogProps) {
  const [otaState, setOtaState] = useState<OtaManagerState | null>(null);
  const [otaProxyInput, setOtaProxyInput] = useState('');
  const [savingOtaProxy, setSavingOtaProxy] = useState(false);
  const [slotBusy, setSlotBusy] = useState<string | null>(null);
  const [activeImportSlot, setActiveImportSlot] = useState<string | null>(null);
  const [importRawText, setImportRawText] = useState('');
  const [testingOta, setTestingOta] = useState<OtaPlatformId | 'all' | null>(null);
  const [otaMessage, setOtaMessage] = useState<{ text: string; error: boolean }>({ text: '', error: false });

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
    setOtaMessage({ text: '', error: false });
    setActiveImportSlot(null);
    setImportRawText('');

    Promise.all([
      client.getSourceSettings(),
      client.getTicketMonitorSettings(),
      client.getOtaStatus().catch((err) => ({
        ok: false,
        configured: true,
        engine: 'dengmeiluan/ticket-monitoring',
        engine_ready: false,
        engine_error: err instanceof Error ? err.message : '无法读取采集引擎状态',
        gui_available: false,
        browser_channel: null,
        proxy: '',
        platforms: [],
      })),
    ])
      .then(([srcRes, tmRes, otaRes]) => {
        if (!active) return;
        setSavedSources(srcRes.sources);
        setTmSaved(tmRes);
        setTmUrl(tmRes.url);
        setTmEstimateTax(tmRes.estimate_tax);
        setTmAirportFee(tmRes.airport_fee);
        setTmFuelFee(tmRes.fuel_fee);
        setOtaState(otaRes);
        setOtaProxyInput(otaRes.proxy || '');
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

  async function refreshOtaStatus() {
    const next = await client.getOtaStatus();
    setOtaState(next);
    setOtaProxyInput(next.proxy || '');
  }

  async function handleOtaToggle(id: OtaPlatformId, enabled: boolean) {
    try {
      const next = await client.updateOtaPlatforms({ enabled_platforms: { [id]: enabled } });
      setOtaState(next);
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '更新渠道开关失败', error: true });
    }
  }

  async function handleSaveOtaProxy() {
    if (savingOtaProxy) return;
    setSavingOtaProxy(true);
    setOtaMessage({ text: '', error: false });
    try {
      const next = await client.updateOtaPlatforms({ proxy: otaProxyInput.trim() });
      setOtaState(next);
      setOtaProxyInput(next.proxy || '');
      setOtaMessage({ text: 'OTA 采集代理已保存', error: false });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '保存代理失败', error: true });
    } finally {
      setSavingOtaProxy(false);
    }
  }

  async function handleStartLogin(slot: string) {
    setSlotBusy(slot);
    setOtaMessage({ text: '', error: false });
    try {
      const res = await client.startOtaLogin(slot);
      if (res.status) setOtaState(res.status);
      setOtaMessage({
        text: res.ok ? '已弹出登录窗口，请在完成登录后点击「我已登录完成」' : res.error || '打开登录窗口失败',
        error: !res.ok,
      });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '打开登录窗口失败', error: true });
    } finally {
      setSlotBusy(null);
    }
  }

  async function handleFinishLogin(slot: string) {
    setSlotBusy(slot);
    setOtaMessage({ text: '', error: false });
    try {
      const res = await client.finishOtaLogin(slot);
      if (res.status) setOtaState(res.status);
      setOtaMessage({
        text: res.ok ? '登录会话已保存' : res.error || '未能保存登录会话',
        error: !res.ok,
      });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '保存登录会话失败', error: true });
    } finally {
      setSlotBusy(null);
    }
  }

  async function handleImportSession(slot: string) {
    if (!importRawText.trim()) {
      setOtaMessage({ text: '请先粘贴 Cookie 字符串或 session-state.json 内容', error: true });
      return;
    }
    setSlotBusy(slot);
    setOtaMessage({ text: '', error: false });
    try {
      const res = await client.importOtaSession(slot, importRawText.trim());
      if (res.status) setOtaState(res.status);
      setActiveImportSlot(null);
      setImportRawText('');
      setOtaMessage({
        text: res.warning || `已导入 ${res.cookie_count ?? 0} 条 Cookie`,
        error: false,
      });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '导入会话失败', error: true });
    } finally {
      setSlotBusy(null);
    }
  }

  async function handleExportSession(slot: string) {
    setSlotBusy(slot);
    setOtaMessage({ text: '', error: false });
    try {
      const res = await client.exportOtaSession(slot);
      const serialized = JSON.stringify(res.state, null, 2);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(serialized);
        setOtaMessage({ text: '已复制会话 JSON 到剪贴板，可直接粘贴到服务端 Web 端导入', error: false });
      } else {
        setActiveImportSlot(slot);
        setImportRawText(serialized);
        setOtaMessage({ text: '已将导出会话填入下方文本框，请手动复制', error: false });
      }
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '导出会话失败', error: true });
    } finally {
      setSlotBusy(null);
    }
  }

  async function handleClearSession(slot: string) {
    setSlotBusy(slot);
    setOtaMessage({ text: '', error: false });
    try {
      const res = await client.clearOtaSession(slot);
      if (res.status) setOtaState(res.status);
      setOtaMessage({ text: '已清除该槽位登录会话', error: false });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '清除会话失败', error: true });
    } finally {
      setSlotBusy(null);
    }
  }

  async function handleTestOtaScrape(platformId?: OtaPlatformId) {
    if (testingOta) return;
    setTestingOta(platformId || 'all');
    const targetDate = nextWatchDate || tomorrowIso();
    const fromCode = route?.from_code || 'KMG';
    const toCode = route?.to_code || 'BJS';
    const fromName = route?.from_name || '昆明';
    const toName = route?.to_name || '北京';
    setOtaMessage({ text: `正在使用 ticket-monitoring 采集 ${fromName} → ${toName}（${targetDate}）…`, error: false });
    try {
      const res = await client.testOtaScrape({
        from: fromCode,
        to: toCode,
        date: targetDate,
        from_airports: route?.from_airports,
        to_airports: route?.to_airports,
        platforms: platformId ? [platformId] : undefined,
      });
      if (res.status) setOtaState(res.status);
      setOtaMessage({
        text: res.ok
          ? `采集完成：共获取 ${res.offers.length} 条报价（已写入采集缓存，下次查询直接参与比价）`
          : res.error || '采集失败',
        error: !res.ok,
      });
    } catch (err) {
      setOtaMessage({ text: err instanceof Error ? err.message : '采集失败', error: true });
    } finally {
      setTestingOta(null);
    }
  }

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
        await refreshOtaStatus().catch(() => {});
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
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-sky-600" />
                    <h3 className="text-sm font-semibold text-slate-900">
                      OTA 多渠道采集（dengmeiluan/ticket-monitoring）
                    </h3>
                  </div>
                  {otaState && (
                    <span
                      className={`text-[11px] font-medium rounded-full px-2.5 py-0.5 border ${
                        otaState.engine_ready
                          ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                          : 'text-amber-700 bg-amber-50 border-amber-200'
                      }`}
                    >
                      {otaState.configured === false
                        ? '待接入采集服务'
                        : otaState.gui_available
                          ? `桌面可视化模式 · ${otaState.browser_channel || 'Chromium'}`
                          : '服务端无头模式 · Cookie 导入'}
                    </span>
                  )}
                </div>

                {otaState?.configured === false ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs text-slate-600">
                    请在下方「采集桥接参数」中填入并保存采集服务地址（Docker 模式为{' '}
                    <code className="rounded bg-slate-200/70 px-1 py-0.5">http://ticket-scraper:8766</code>
                    ）后，即可在此管理携程 / 飞猪 / 同程 / 去哪儿（途牛）渠道与登录会话。
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/40 divide-y divide-slate-200">
                    {otaState && !otaState.engine_ready && otaState.engine_error && (
                      <div className="p-3 bg-amber-50/80 text-xs text-amber-800">
                        采集引擎暂未就绪：{otaState.engine_error}
                      </div>
                    )}

                    {(otaState?.platforms || []).map((p) => {
                      const badge = LOGIN_BADGE[p.login_state] || LOGIN_BADGE.unknown;
                      return (
                        <div key={p.id} className="p-3.5 space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="flex items-start gap-2.5">
                              <input
                                type="checkbox"
                                checked={p.enabled}
                                onChange={(e) => handleOtaToggle(p.id, e.target.checked)}
                                aria-label={`启用${p.name}`}
                                className="mt-1 h-4 w-4 accent-slate-900"
                              />
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                                    {p.scraping ? '采集中…' : badge.label}
                                  </span>
                                  {p.last_scrape_at && (
                                    <span className="text-[11px] text-slate-500">
                                      最近采集 {p.last_offer_count} 条 · {formatTimestamp(p.last_scrape_at)}
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500">{p.description}</p>
                                {p.last_error && <p className="text-xs text-amber-700">{p.last_error}</p>}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={Boolean(testingOta) || !otaState?.engine_ready}
                              onClick={() => handleTestOtaScrape(p.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 shrink-0"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${testingOta === p.id ? 'animate-spin' : ''}`} />
                              <span>{testingOta === p.id ? '采集中…' : '单测此渠道'}</span>
                            </button>
                          </div>

                          <div className="pl-6 space-y-2">
                            {p.slots.map((slot) => {
                              const busy = slotBusy === slot.slot;
                              const importing = activeImportSlot === slot.slot;
                              return (
                                <div
                                  key={slot.slot}
                                  className="rounded-lg border border-slate-200/80 bg-white p-2.5 space-y-2"
                                >
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 flex-wrap text-xs">
                                      <span className="font-medium text-slate-800">{slot.name}</span>
                                      <span
                                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                          slot.auth_valid
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : slot.saved
                                              ? 'bg-amber-100 text-amber-800'
                                              : 'bg-slate-100 text-slate-500'
                                        }`}
                                      >
                                        {slot.active_login
                                          ? '等待登录确认…'
                                          : slot.auth_valid
                                            ? `凭证有效 (${slot.cookie_count})`
                                            : slot.saved
                                              ? `已存待验 (${slot.cookie_count})`
                                              : '未登录'}
                                      </span>
                                      {slot.saved_at > 0 && (
                                        <span className="text-[11px] text-slate-400">
                                          {formatTimestamp(slot.saved_at)}
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {otaState?.gui_available &&
                                        (slot.active_login ? (
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => handleFinishLogin(slot.slot)}
                                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40"
                                          >
                                            <KeyRound className="w-3 h-3" />
                                            <span>我已登录完成</span>
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={busy || !otaState.engine_ready}
                                            onClick={() => handleStartLogin(slot.slot)}
                                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                                          >
                                            <LogIn className="w-3 h-3" />
                                            <span>弹窗登录</span>
                                          </button>
                                        ))}

                                      {otaState?.gui_available && slot.saved && (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => handleExportSession(slot.slot)}
                                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                                        >
                                          <Copy className="w-3 h-3" />
                                          <span>导出会话</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => {
                                          setActiveImportSlot(importing ? null : slot.slot);
                                          setImportRawText('');
                                        }}
                                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-40"
                                      >
                                        <Upload className="w-3 h-3" />
                                        <span>{importing ? '收起导入' : '导入 Cookie'}</span>
                                      </button>

                                      {slot.saved && (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => handleClearSession(slot.slot)}
                                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                          <span>清除</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {slot.error && <p className="text-[11px] text-rose-600">{slot.error}</p>}

                                  {importing && (
                                    <div className="pt-1.5 border-t border-slate-100 space-y-2">
                                      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-500">
                                        <span>
                                          支持：桌面端「导出会话」JSON、Cookie-Editor JSON 数组或浏览器请求头 Cookie 字符串
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => openExternalUrl(slot.login_url)}
                                          className="inline-flex items-center gap-0.5 text-sky-700 hover:underline"
                                        >
                                          打开官网登录页 <ExternalLink className="w-3 h-3" />
                                        </button>
                                      </div>
                                      <textarea
                                        rows={3}
                                        value={importRawText}
                                        onChange={(e) => setImportRawText(e.target.value)}
                                        placeholder='粘贴 {"cookies":[...]} 或 [{"name":"..."}] 或 name1=val1; name2=val2'
                                        className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-500 focus:bg-white focus:outline-none"
                                      />
                                      <div className="flex justify-end gap-2">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setActiveImportSlot(null);
                                            setImportRawText('');
                                          }}
                                          className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy || !importRawText.trim()}
                                          onClick={() => handleImportSession(slot.slot)}
                                          className="rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-40"
                                        >
                                          {busy ? '导入中…' : '确认导入'}
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                    <div className="p-3.5 bg-white/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 flex-1">
                        <input
                          type="text"
                          value={otaProxyInput}
                          onChange={(e) => setOtaProxyInput(e.target.value)}
                          placeholder="可选采集代理，如 http://127.0.0.1:7890"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={savingOtaProxy}
                          onClick={handleSaveOtaProxy}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 shrink-0"
                        >
                          {savingOtaProxy ? '保存中…' : '应用代理'}
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(testingOta) || !otaState?.engine_ready}
                        onClick={() => handleTestOtaScrape()}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-40 shrink-0"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${testingOta === 'all' ? 'animate-spin' : ''}`} />
                        <span>{testingOta === 'all' ? '采集中…' : '测试全部已启用渠道'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {otaMessage.text && (
                  <p
                    className={`text-xs rounded-lg px-3 py-2 border ${
                      otaMessage.error
                        ? 'text-rose-700 bg-rose-50 border-rose-200'
                        : 'text-sky-800 bg-sky-50 border-sky-200'
                    }`}
                  >
                    {otaMessage.text}
                  </p>
                )}
              </section>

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
                  <h3 className="text-sm font-semibold text-slate-900">采集桥接与裸价折算设置</h3>
                  <span className={`text-xs font-medium ${tmSaved?.configured ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {tmSaved?.configured ? '已接入采集服务' : '未配置'}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 space-y-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    默认将 OTA 国内裸价作为参考裸价展示；开启「估算含税」后可折算机建燃油费参与比价。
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
