import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatTimestamp } from '@farewatch/shared';
import {
  GITHUB_RELEASES_API,
  GITHUB_RELEASES_PAGE,
  isDesktopApp,
  openExternalUrl,
  type AppUpdateState,
  type UpdatePreferences,
} from '../platform/bridge';
import { Modal } from './Modal';

interface UpdateDialogProps {
  open: boolean;
  appVersion: string;
  serverVersion?: string | null;
  updateState: AppUpdateState | null;
  onUpdateStateChange: (next: AppUpdateState | null) => void;
  onClose: () => void;
}

interface GitHubReleaseLite {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatPlatform(platform?: string, arch?: string): string {
  if (!platform) return 'Web 浏览器';
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'macOS · Apple Silicon (arm64)' : 'macOS · Intel (x64)';
  }
  if (platform === 'win32') return `Windows (${arch || 'x64'})`;
  if (platform === 'linux') return `Linux (${arch || 'x64'})`;
  return `${platform} (${arch || 'unknown'})`;
}

function parseSemverTuple(raw: string): { major: number; minor: number; patch: number; pre: string[] } | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0];
  const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.').filter(Boolean) : [],
  };
}

function compareSemverClient(aRaw: string, bRaw: string): number {
  const a = parseSemverTuple(aRaw);
  const b = parseSemverTuple(bRaw);
  if (!a || !b) return aRaw.localeCompare(bRaw);
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const sa = a.pre[i];
    const sb = b.pre[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? Number(sa) : null;
    const nb = /^\d+$/.test(sb) ? Number(sb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) return -1;
    else if (nb !== null) return 1;
    else {
      const cmp = sa.localeCompare(sb);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function UpdateDialog({
  open,
  appVersion,
  serverVersion,
  updateState,
  onUpdateStateChange,
  onClose,
}: UpdateDialogProps) {
  const desktop = isDesktopApp();
  const [webChecking, setWebChecking] = useState(false);
  const [webRelease, setWebRelease] = useState<{
    status: 'idle' | 'available' | 'not-available' | 'error';
    latestVersion: string | null;
    releaseName: string | null;
    releaseNotes: string | null;
    releaseUrl: string;
    publishedAt: string | null;
    isPrerelease: boolean;
    error: string | null;
  }>({
    status: 'idle',
    latestVersion: null,
    releaseName: null,
    releaseNotes: null,
    releaseUrl: GITHUB_RELEASES_PAGE,
    publishedAt: null,
    isPrerelease: false,
    error: null,
  });
  const [installError, setInstallError] = useState('');
  const [proxyInput, setProxyInput] = useState('');
  const [proxyFeedback, setProxyFeedback] = useState('');
  const [savingProxy, setSavingProxy] = useState(false);

  useEffect(() => {
    setProxyInput(updateState?.proxyUrl ?? '');
    setProxyFeedback('');
  }, [updateState?.proxyUrl, open]);

  async function handleCheckUpdates() {
    setInstallError('');
    if (desktop && window.desktopBridge?.checkForUpdates) {
      const next = await window.desktopBridge.checkForUpdates();
      if (next) onUpdateStateChange(next);
      return;
    }

    setWebChecking(true);
    try {
      const res = await fetch(GITHUB_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = (await res.json()) as GitHubReleaseLite[];
      const valid = list.filter((r) => !r.draft && parseSemverTuple(r.tag_name));
      valid.sort((a, b) => compareSemverClient(b.tag_name, a.tag_name));
      const latest = valid[0];
      if (!latest || compareSemverClient(latest.tag_name, appVersion) <= 0) {
        setWebRelease({
          status: 'not-available',
          latestVersion: appVersion,
          releaseName: null,
          releaseNotes: null,
          releaseUrl: GITHUB_RELEASES_PAGE,
          publishedAt: null,
          isPrerelease: false,
          error: null,
        });
      } else {
        setWebRelease({
          status: 'available',
          latestVersion: latest.tag_name.replace(/^v/i, ''),
          releaseName: latest.name || latest.tag_name,
          releaseNotes: latest.body?.trim() || '暂无更新说明',
          releaseUrl: latest.html_url || GITHUB_RELEASES_PAGE,
          publishedAt: latest.published_at || null,
          isPrerelease: Boolean(latest.prerelease),
          error: null,
        });
      }
    } catch (err) {
      setWebRelease((prev) => ({
        ...prev,
        status: 'error',
        error: err instanceof Error ? err.message : '检查 GitHub Releases 失败',
      }));
    } finally {
      setWebChecking(false);
    }
  }

  async function handlePrefChange(prefs: Partial<UpdatePreferences>) {
    if (!desktop || !window.desktopBridge?.setUpdatePreferences) return;
    const next = await window.desktopBridge.setUpdatePreferences(prefs);
    if (next) onUpdateStateChange(next);
  }

  async function handleSaveProxy(rawValue: string) {
    if (!desktop || !window.desktopBridge?.setUpdatePreferences || savingProxy) return;
    setSavingProxy(true);
    setProxyFeedback('');
    try {
      const trimmed = rawValue.trim();
      const next = await window.desktopBridge.setUpdatePreferences({ proxyUrl: trimmed });
      if (next) {
        onUpdateStateChange(next);
        if (!next.error) {
          setProxyInput(next.proxyUrl ?? '');
          setProxyFeedback(next.proxyUrl ? `已保存代理：${next.proxyUrl}` : '已恢复跟随系统代理');
        }
      }
    } finally {
      setSavingProxy(false);
    }
  }

  async function handleDownload() {
    setInstallError('');
    if (!desktop || !window.desktopBridge?.downloadUpdate) return;
    const next = await window.desktopBridge.downloadUpdate();
    if (next) onUpdateStateChange(next);
  }

  async function handleCancelDownload() {
    if (!desktop || !window.desktopBridge?.cancelUpdateDownload) return;
    const next = await window.desktopBridge.cancelUpdateDownload();
    if (next) onUpdateStateChange(next);
  }

  async function handleInstall() {
    setInstallError('');
    if (!desktop || !window.desktopBridge?.installUpdate) return;
    const res = await window.desktopBridge.installUpdate();
    if (!res.ok) {
      setInstallError(res.error || '打开安装程序失败');
    }
  }

  async function handleReveal() {
    if (!desktop || !window.desktopBridge?.revealUpdateFile) return;
    await window.desktopBridge.revealUpdateFile();
  }

  const status = desktop ? updateState?.status ?? 'idle' : webChecking ? 'checking' : webRelease.status;
  const latestVersion = desktop ? updateState?.latestVersion : webRelease.latestVersion;
  const releaseName = desktop ? updateState?.releaseName : webRelease.releaseName;
  const releaseNotes = desktop ? updateState?.releaseNotes : webRelease.releaseNotes;
  const releaseUrl = (desktop ? updateState?.releaseUrl : webRelease.releaseUrl) || GITHUB_RELEASES_PAGE;
  const publishedAt = desktop ? updateState?.publishedAt : webRelease.publishedAt;
  const isPrerelease = desktop ? Boolean(updateState?.isPrerelease) : webRelease.isPrerelease;
  const errorText = installError || (desktop ? updateState?.error : webRelease.error);
  const progress = desktop ? updateState?.progress : null;
  const isChecking = status === 'checking';
  const isDownloading = status === 'downloading';
  const normalizedCurrent = (updateState?.currentVersion ?? appVersion).trim().replace(/^v/i, '');
  const hasDiscoveredUpdate = Boolean(latestVersion && latestVersion !== normalizedCurrent);

  return (
    <Modal open={open} title="版本信息与检查更新" onClose={onClose} maxWidthClass="max-w-xl">
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* App identity & version summary */}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img src="./icon.svg" alt="出行票价监控" className="h-12 w-12 rounded-2xl shadow-sm shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-slate-900">出行票价监控</h3>
                <span className="rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-semibold text-white tabular-nums">
                  v{appVersion}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                运行环境：{formatPlatform(updateState?.platform ?? window.desktopBridge?.platform, updateState?.arch ?? window.desktopBridge?.arch)}
                {serverVersion ? ` · 后端 v${serverVersion}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isChecking || isDownloading}
            onClick={handleCheckUpdates}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
            <span>{isChecking ? '检查中…' : '检查更新'}</span>
          </button>
        </div>

        {/* Desktop preferences */}
        {desktop && updateState && (
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-slate-800">启动时自动检查 GitHub Releases 更新</p>
                <p className="text-[11px] text-slate-500">应用启动 5 秒后在后台静默检查新版本</p>
              </div>
              <input
                type="checkbox"
                checked={updateState.autoCheckUpdates}
                onChange={(e) => handlePrefChange({ autoCheckUpdates: e.target.checked })}
                className="h-4 w-4 accent-slate-900"
              />
            </label>
            <div className="border-t border-slate-100 pt-2.5">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-slate-800">接收测试版更新（Beta / Pre-release）</p>
                  <p className="text-[11px] text-slate-500">关闭后仅接收正式稳定版发布</p>
                </div>
                <input
                  type="checkbox"
                  checked={updateState.allowPrerelease}
                  onChange={(e) => handlePrefChange({ allowPrerelease: e.target.checked })}
                  className="h-4 w-4 accent-slate-900"
                />
              </label>
            </div>
            <div className="border-t border-slate-100 pt-2.5 space-y-2">
              <div>
                <p className="text-xs font-semibold text-slate-800">更新代理（留空默认跟随系统代理）</p>
                <p className="text-[11px] text-slate-500">
                  支持 http://、https://、socks5://，也可读取系统代理与 HTTPS_PROXY 环境变量
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={proxyInput}
                  disabled={isChecking || isDownloading || savingProxy}
                  onChange={(e) => {
                    setProxyInput(e.target.value);
                    if (proxyFeedback) setProxyFeedback('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveProxy(proxyInput);
                    }
                  }}
                  placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890"
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none disabled:bg-slate-100"
                />
                <button
                  type="button"
                  disabled={isChecking || isDownloading || savingProxy}
                  onClick={() => handleSaveProxy(proxyInput)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 shrink-0"
                >
                  {savingProxy ? '保存中…' : '保存'}
                </button>
                {(proxyInput.trim() || updateState.proxyUrl) && (
                  <button
                    type="button"
                    disabled={isChecking || isDownloading || savingProxy}
                    onClick={() => {
                      setProxyInput('');
                      void handleSaveProxy('');
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-40 shrink-0"
                  >
                    清除
                  </button>
                )}
              </div>
              {proxyFeedback && <p className="text-[11px] text-emerald-700">{proxyFeedback}</p>}
            </div>
          </div>
        )}

        {/* Update status card */}
        {status === 'idle' && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-600 flex items-center justify-between gap-2">
            <span>点击右上角「检查更新」从 GitHub Releases 获取最新版本信息。</span>
            {updateState?.checkedAt && (
              <span className="text-slate-400 shrink-0">上次检查：{formatTimestamp(updateState.checkedAt)}</span>
            )}
          </div>
        )}

        {status === 'checking' && (
          <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-4 text-xs text-sky-900 flex items-center gap-2.5">
            <RefreshCw className="w-4 h-4 animate-spin text-sky-600 shrink-0" />
            <span>正在连接 GitHub Releases 检查最新版本…</span>
          </div>
        )}

        {status === 'not-available' && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>当前已是最新版本（v{appVersion}）。</span>
            </div>
            {updateState?.checkedAt && (
              <span className="text-[11px] text-emerald-700/80 shrink-0">
                检查于 {formatTimestamp(updateState.checkedAt)}
              </span>
            )}
          </div>
        )}

        {(status === 'available' || status === 'downloading' || status === 'downloaded' || (status === 'error' && hasDiscoveredUpdate)) && latestVersion && (
          <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Sparkles className="w-4 h-4 text-sky-600" />
                  <span className="text-sm font-bold text-slate-900">
                    发现新版本 v{latestVersion}
                  </span>
                  {isPrerelease && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      测试版
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {releaseName || `v${latestVersion}`}
                  {publishedAt ? ` · 发布于 ${publishedAt.slice(0, 10)}` : ''}
                </p>
              </div>

              <button
                type="button"
                onClick={() => openExternalUrl(releaseUrl)}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline shrink-0"
              >
                <span>Release 详情</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>

            {releaseNotes && (
              <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-3 font-sans text-xs text-slate-700 leading-relaxed">
                {releaseNotes}
              </pre>
            )}

            {desktop && updateState?.assetName && (
              <p className="text-[11px] text-slate-500">
                匹配安装包：<code className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-800">{updateState.assetName}</code>
                {updateState.assetSize ? ` (${formatBytes(updateState.assetSize)})` : ''}
              </p>
            )}

            {/* Download progress */}
            {status === 'downloading' && progress && (
              <div className="space-y-1.5">
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-sky-600 transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(2, progress.percent))}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                  <span>
                    {progress.percent.toFixed(1)}% · {formatBytes(progress.transferred)}
                    {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}
                  </span>
                  <span>{progress.bytesPerSecond > 0 ? `${formatBytes(progress.bytesPerSecond)}/s` : '准备中…'}</span>
                </div>
              </div>
            )}

            {/* Action buttons */}
            <div className="flex items-center flex-wrap gap-2 pt-1">
              {desktop && (status === 'available' || status === 'error') && updateState?.assetUrl && (
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{status === 'error' ? '重新下载更新' : '立即下载更新'}</span>
                </button>
              )}

              {desktop && (status === 'available' || status === 'error') && !updateState?.assetUrl && (
                <button
                  type="button"
                  onClick={() => openExternalUrl(releaseUrl)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>前往 GitHub 下载安装包</span>
                </button>
              )}

              {desktop && status === 'downloading' && (
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>取消下载</span>
                </button>
              )}

              {desktop && status === 'downloaded' && (
                <>
                  <button
                    type="button"
                    onClick={handleInstall}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{updateState?.installMode === 'auto' ? '重启并安装更新' : '打开安装包'}</span>
                  </button>
                  {updateState?.downloadedFilePath && (
                    <button
                      type="button"
                      onClick={handleReveal}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>在文件夹中显示</span>
                    </button>
                  )}
                </>
              )}

              {!desktop && (
                <button
                  type="button"
                  onClick={() => openExternalUrl(releaseUrl)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>前往 GitHub Releases 下载</span>
                </button>
              )}
            </div>

            {desktop && status === 'downloaded' && updateState?.platform === 'darwin' && (
              <p className="rounded-lg bg-amber-50 border border-amber-200/80 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
                macOS 提示：替换安装后如首次打开提示「无法验证开发者」或「已损坏」，请在终端执行一次{' '}
                <code className="rounded bg-amber-100 px-1 py-0.5">xattr -cr &quot;/Applications/出行票价监控.app&quot;</code>{' '}
                即可正常启动。
              </p>
            )}
          </div>
        )}

        {errorText && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1">
              <p>{errorText}</p>
              <button
                type="button"
                onClick={() => openExternalUrl(GITHUB_RELEASES_PAGE)}
                className="inline-flex items-center gap-1 font-medium text-rose-700 hover:underline"
              >
                <span>打开 GitHub Releases 页面</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
        <button
          type="button"
          onClick={() => openExternalUrl(GITHUB_RELEASES_PAGE)}
          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
        >
          <span>GitHub Releases</span>
          <ExternalLink className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          关闭
        </button>
      </footer>
    </Modal>
  );
}
