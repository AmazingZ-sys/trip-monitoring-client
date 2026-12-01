import {
  Bell,
  CalendarPlus,
  Database as DatabaseIcon,
  Download,
  ExternalLink,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  CHANNEL_LABELS,
  PUSH_STATE_LABELS,
  formatTimestamp,
  type AppState,
  type FarewatchClient,
  type NotifyChannelId,
} from '@farewatch/shared';
import { DateQuoteCard } from '../components/QuoteCard';
import { isDesktopApp, openExternalUrl, type AppUpdateState, type ConnectionMode } from '../platform/bridge';

interface DashboardPageProps {
  client: FarewatchClient;
  connectionMode: ConnectionMode;
  appVersion: string;
  updateState: AppUpdateState | null;
  onOpenSources: () => void;
  onOpenNotify: () => void;
  onOpenAuth: () => void;
  onOpenServer: () => void;
  onOpenUpdate: () => void;
  onLogout: () => void;
  refreshTick: number;
}

export function DashboardPage({
  client,
  connectionMode,
  appVersion,
  updateState,
  onOpenSources,
  onOpenNotify,
  onOpenAuth,
  onOpenServer,
  onOpenUpdate,
  onLogout,
  refreshTick,
}: DashboardPageProps) {
  const [bannerDismissedVersion, setBannerDismissedVersion] = useState<string | null>(null);
  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [singleDate, setSingleDate] = useState('');
  const [bulkDates, setBulkDates] = useState('');
  const [dateFeedback, setDateFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [checkFeedback, setCheckFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [pushFeedback, setPushFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [checking, setChecking] = useState(false);
  const [testingPush, setTestingPush] = useState(false);

  const fetchState = useCallback(async () => {
    try {
      const next = await client.getState();
      setState(next);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '读取监控状态失败，正在重连…');
    }
  }, [client]);

  useEffect(() => {
    fetchState();
    const timer = setInterval(fetchState, 3500);
    return () => clearInterval(timer);
  }, [fetchState, refreshTick]);

  async function handleAddDates(event: React.FormEvent) {
    event.preventDefault();
    const values = Array.from(
      new Set([singleDate, ...bulkDates.split(/[\s,，、；;]+/)].map((s) => s.trim()).filter(Boolean)),
    );
    if (!values.length) {
      setDateFeedback({ text: '请输入或选择出发日期', error: true });
      return;
    }
    try {
      const res = await client.addDates(values);
      setSingleDate('');
      setBulkDates('');
      setDateFeedback({ text: `已保存 ${res.dates.length} 个日期`, error: false });
      await fetchState();
    } catch (err) {
      setDateFeedback({ text: err instanceof Error ? err.message : '添加失败', error: true });
    }
  }

  async function handleRemoveDate(day: string) {
    try {
      await client.removeDate(day);
      setCheckFeedback({ text: `已移除 ${day}`, error: false });
      await fetchState();
    } catch (err) {
      setCheckFeedback({ text: err instanceof Error ? err.message : '移除失败', error: true });
    }
  }

  async function handleCheckNow() {
    setChecking(true);
    setCheckFeedback({ text: '', error: false });
    try {
      await client.triggerCheck();
      await fetchState();
    } catch (err) {
      setCheckFeedback({ text: err instanceof Error ? err.message : '发起查询失败', error: true });
    } finally {
      setChecking(false);
    }
  }

  async function handleTestPush() {
    setTestingPush(true);
    setPushFeedback({ text: '', error: false });
    try {
      await client.testPush();
      setPushFeedback({ text: '测试通知已加入发送队列', error: false });
      await fetchState();
    } catch (err) {
      setPushFeedback({ text: err instanceof Error ? err.message : '发送失败', error: true });
    } finally {
      setTestingPush(false);
    }
  }

  const activeDates = state ? state.dates.filter((d) => d.date >= state.today).length : 0;
  const run = state?.run;
  const isRunning = Boolean(run && !run.completed_at);

  let runStatusText = loadError || '正在读取监控状态…';
  if (state && !loadError) {
    if (!run) runStatusText = '尚未执行查询';
    else if (run.completed_at) runStatusText = `最近查询完成于 ${formatTimestamp(run.completed_at)}`;
    else {
      const retryText =
        run.next_at && run.next_at * 1000 > Date.now() + 3000 ? ` · ${formatTimestamp(run.next_at)} 重试` : '';
      runStatusText = `查询中 · ${run.finished}/${run.count} 项已处理${retryText}`;
    }
  }

  const hasUpdate = Boolean(
    updateState && (updateState.status === 'available' || updateState.status === 'downloaded'),
  );
  const showUpdateBanner = Boolean(
    hasUpdate && updateState?.latestVersion && bannerDismissedVersion !== updateState.latestVersion,
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <img src="./icon.svg" alt="出行票价监控" className="h-8 w-8 rounded-xl shadow-sm" />
            <div>
              <span className="font-bold text-slate-900 text-sm sm:text-base">出行票价监控</span>
              {state?.demo && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  演示数据
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <span className="hidden md:inline text-xs text-slate-500 mr-1">
              {state ? `${state.today} · 北京时间` : '北京时间 UTC+8'}
            </span>
            <button
              type="button"
              onClick={onOpenUpdate}
              title="版本信息与检查更新"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                hasUpdate
                  ? 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {hasUpdate ? <Sparkles className="w-3.5 h-3.5 text-sky-600" /> : <Download className="w-3.5 h-3.5" />}
              <span className="tabular-nums">v{appVersion}</span>
              {hasUpdate && (
                <span className="rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] font-semibold text-white leading-none">
                  {updateState?.status === 'downloaded' ? '待安装' : '新版本'}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenServer}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Server className="w-3.5 h-3.5" />
              <span>{isDesktopApp() ? (connectionMode === 'local' ? '本机引擎' : '远程服务') : '连接'}</span>
            </button>
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{state?.auth_enabled ? `安全 · ${state.username || '已保护'}` : '安全（免登）'}</span>
            </button>
            {state?.can_logout && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 py-6 space-y-6">
        {showUpdateBanner && updateState?.latestVersion && (
          <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 text-xs text-sky-950">
              <Sparkles className="w-4 h-4 text-sky-600 shrink-0" />
              <span>
                {updateState.status === 'downloaded'
                  ? `新版本 v${updateState.latestVersion} 已下载完成，可立即安装。`
                  : `检测到新版本 v${updateState.latestVersion}（当前 v${appVersion}）。`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenUpdate}
                className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                {updateState.status === 'downloaded' ? '立即安装' : '查看并更新'}
              </button>
              <button
                type="button"
                aria-label="关闭更新提示"
                onClick={() => setBannerDismissedVersion(updateState.latestVersion)}
                className="rounded-lg p-1 text-sky-700 hover:bg-sky-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        <section className="rounded-2xl bg-slate-900 text-white p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-sky-300 tracking-wide uppercase">单人单程人民币 · 机票 + 12306 动车</p>
            <h1 className="text-2xl sm:text-3xl font-bold mt-1 flex items-center gap-2">
              <span>昆明</span>
              <span className="text-sky-400">→</span>
              <span>北京</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              机票核验含税总价与 OTA 采集参考 · 铁路 12306 动卧优先比价
            </p>
          </div>
          <div className="flex items-center gap-6 sm:gap-8">
            <div>
              <p className="text-xs text-slate-400">每日查询</p>
              <p className="text-xl font-bold tabular-nums">{state?.schedule || '—'}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">监控日期</p>
              <p className="text-xl font-bold tabular-nums">{state ? activeDates : '—'}</p>
            </div>
          </div>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-8 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">出发日期与实时报价</h2>
                <p className={`text-xs mt-0.5 ${loadError ? 'text-rose-600' : 'text-slate-500'}`}>{runStatusText}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenSources}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <DatabaseIcon className="w-3.5 h-3.5" />
                  <span>数据源设置</span>
                </button>
                <button
                  type="button"
                  disabled={!activeDates || isRunning || checking}
                  onClick={handleCheckNow}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRunning || checking ? 'animate-spin' : ''}`} />
                  <span>{isRunning ? '查询中' : '立即查询'}</span>
                </button>
              </div>
            </div>

            {checkFeedback.text && (
              <p className={`text-xs ${checkFeedback.error ? 'text-rose-600' : 'text-emerald-700'}`}>{checkFeedback.text}</p>
            )}

            <div className="space-y-3.5">
              {state && state.dates.length > 0 ? (
                state.dates.map((row) => (
                  <DateQuoteCard
                    key={row.date}
                    row={row}
                    today={state.today}
                    links={state.links}
                    onRemove={handleRemoveDate}
                  />
                ))
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-1.5">
                  <p className="text-sm font-semibold text-slate-800">还没有监控日期</p>
                  <p className="text-xs text-slate-500">在右侧添加一个或多个出发日期后即可开始查询机票与 12306 动车票价。</p>
                </div>
              )}
            </div>
          </section>

          <aside className="lg:col-span-4 space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5">
              <div className="flex items-center gap-2">
                <CalendarPlus className="w-4 h-4 text-slate-700" />
                <h2 className="text-base font-bold text-slate-900">添加监控日期</h2>
              </div>
              <form onSubmit={handleAddDates} className="space-y-3">
                <div>
                  <label htmlFor="single-date" className="block text-xs font-medium text-slate-700 mb-1">
                    出发日期
                  </label>
                  <input
                    id="single-date"
                    type="date"
                    min={state?.today}
                    value={singleDate}
                    onChange={(e) => setSingleDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <details className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-slate-700 select-none">批量添加日期</summary>
                  <textarea
                    rows={3}
                    value={bulkDates}
                    onChange={(e) => setBulkDates(e.target.value)}
                    placeholder="YYYY-MM-DD，每行或逗号分隔"
                    className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
                  />
                </details>
                <button
                  type="submit"
                  className="w-full rounded-xl border border-slate-300 bg-white py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                >
                  添加日期
                </button>
                {dateFeedback.text && (
                  <p className={`text-xs ${dateFeedback.error ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {dateFeedback.text}
                  </p>
                )}
              </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-slate-700" />
                  <h2 className="text-base font-bold text-slate-900">推送记录</h2>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={testingPush}
                    onClick={handleTestPush}
                    className="text-sky-700 hover:underline disabled:opacity-40"
                  >
                    测试推送
                  </button>
                  <span className="text-slate-300">·</span>
                  <button type="button" onClick={onOpenNotify} className="text-sky-700 hover:underline">
                    推送设置
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-500">
                {state?.channels.length
                  ? `已启用：${state.channels.map((ch) => CHANNEL_LABELS[ch as NotifyChannelId] || ch).join(' → ')}`
                  : '未配置外部推送，日报保留在站内记录。'}
              </p>

              {pushFeedback.text && (
                <p className={`text-xs ${pushFeedback.error ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {pushFeedback.text}
                </p>
              )}

              <div className="space-y-2 max-h-96 overflow-y-auto pr-0.5">
                {state?.notifications.length ? (
                  state.notifications.map((item) => {
                    const ch = (item.channel || item.target_channel) as NotifyChannelId | null;
                    return (
                      <details key={item.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs">
                        <summary className="cursor-pointer font-medium text-slate-800 space-y-1">
                          <div>{item.title}</div>
                          <div className="text-[11px] font-normal text-slate-500">
                            {formatTimestamp(item.created_at)} · {PUSH_STATE_LABELS[item.status] || item.status}
                            {ch ? ` · ${CHANNEL_LABELS[ch] || ch}` : ''}
                          </div>
                        </summary>
                        {item.detail && (
                          <p className="mt-2 text-amber-700">
                            {item.detail}
                            {item.status === 'retrying' ? ` · ${formatTimestamp(item.next_at)} 重试` : ''}
                          </p>
                        )}
                        <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-600 leading-relaxed">{item.body}</pre>
                      </details>
                    );
                  })
                ) : (
                  <p className="text-xs text-slate-400 py-2">暂无推送记录</p>
                )}
              </div>
            </section>
          </aside>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            出行票价监控 v{appVersion} · 单人单程人民币报价，实际成交请以航司/OTA 及 12306 支付页为准。
          </span>
          <div className="flex items-center gap-4">
            {state?.links.flight && (
              <button
                type="button"
                onClick={() => openExternalUrl(state.links.flight)}
                className="inline-flex items-center gap-1 hover:text-slate-800"
              >
                <span>携程查机票</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
            {state?.links.rail && (
              <button
                type="button"
                onClick={() => openExternalUrl(state.links.rail)}
                className="inline-flex items-center gap-1 hover:text-slate-800"
              >
                <span>12306 查动车</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
