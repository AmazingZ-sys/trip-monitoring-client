import { CheckCircle2, RefreshCw, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { normalizeServerUrl } from '@farewatch/shared';
import { isDesktopApp, type ConnectionMode } from '../platform/bridge';
import { Modal } from './Modal';

interface ServerSettingsDialogProps {
  open: boolean;
  mode: ConnectionMode;
  remoteUrl: string;
  onClose: () => void;
  onApply: (mode: ConnectionMode, remoteUrl: string) => Promise<void>;
}

export function ServerSettingsDialog({
  open,
  mode: initialMode,
  remoteUrl: initialRemoteUrl,
  onClose,
  onApply,
}: ServerSettingsDialogProps) {
  const desktop = isDesktopApp();
  const [mode, setMode] = useState<ConnectionMode>(initialMode);
  const [remoteUrl, setRemoteUrl] = useState(initialRemoteUrl);
  const [engineInfo, setEngineInfo] = useState<{
    running: boolean;
    serverUrl: string | null;
    scraperUrl: string | null;
    error: string | null;
  } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setRemoteUrl(initialRemoteUrl);
    setFeedback({ text: '', error: false });
    if (desktop && window.desktopBridge) {
      window.desktopBridge.getLocalEngineStatus().then(setEngineInfo).catch(() => {});
    }
  }, [open, initialMode, initialRemoteUrl, desktop]);

  async function handleTest() {
    setTesting(true);
    setFeedback({ text: '', error: false });
    try {
      let target = '';
      if (desktop && mode === 'local') {
        target = engineInfo?.serverUrl || (await window.desktopBridge?.getLocalEngineUrl()) || '';
      } else {
        target = normalizeServerUrl(remoteUrl);
      }
      const res = await fetch(`${target}/healthz`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { status?: string; version?: string };
      setFeedback({
        text: `连接正常（${json.status || 'ok'}${json.version ? ` · v${json.version}` : ''}）`,
        error: false,
      });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? `连接失败：${err.message}` : '连接失败', error: true });
    } finally {
      setTesting(false);
    }
  }

  async function handleRestartEngine() {
    if (!window.desktopBridge) return;
    setFeedback({ text: '正在重启本地引擎…', error: false });
    const status = await window.desktopBridge.restartLocalEngine();
    setEngineInfo(status);
    setFeedback({
      text: status.running ? '本地引擎已就绪' : status.error || '本地引擎启动失败',
      error: !status.running,
    });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      const normalized = mode === 'remote' ? normalizeServerUrl(remoteUrl) : remoteUrl.trim();
      await onApply(mode, normalized);
      onClose();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '保存连接配置失败', error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} title="服务器与连接设置" onClose={onClose} disableClose={saving} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {desktop && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700">运行模式</p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setMode('local')}
                  className={`rounded-xl border p-3 text-left transition ${
                    mode === 'local' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <p className="text-sm font-semibold">本机独立模式</p>
                  <p className={`text-xs mt-0.5 ${mode === 'local' ? 'text-slate-300' : 'text-slate-500'}`}>
                    内置引擎 · 数据存本机
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('remote')}
                  className={`rounded-xl border p-3 text-left transition ${
                    mode === 'remote' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <p className="text-sm font-semibold">远程服务器模式</p>
                  <p className={`text-xs mt-0.5 ${mode === 'remote' ? 'text-slate-300' : 'text-slate-500'}`}>
                    连接 Docker 24h 服务端
                  </p>
                </button>
              </div>
            </div>
          )}

          {desktop && mode === 'local' && engineInfo && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                  <Server className="w-3.5 h-3.5 text-emerald-600" />
                  内置后端状态：{engineInfo.running ? '运行中' : '未运行'}
                </span>
                <button
                  type="button"
                  onClick={handleRestartEngine}
                  className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                >
                  <RefreshCw className="w-3 h-3" /> 重启引擎
                </button>
              </div>
              {engineInfo.serverUrl && <p className="text-slate-500">后端地址：{engineInfo.serverUrl}</p>}
              {engineInfo.scraperUrl && <p className="text-slate-500">OTA 采集桥接：{engineInfo.scraperUrl}</p>}
              {engineInfo.error && <p className="text-rose-600">{engineInfo.error}</p>}
            </div>
          )}

          {(!desktop || mode === 'remote') && (
            <div className="space-y-1.5">
              <label htmlFor="server-remote-url" className="block text-xs font-medium text-slate-700">
                后端 API 地址（Web 同源或 Vercel 代理可留空）
              </label>
              <input
                id="server-remote-url"
                type="text"
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                placeholder={desktop ? 'http://127.0.0.1:8787 或 https://api.example.com' : '留空使用同源 /api 代理，或填后端地址'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={testing}
              onClick={handleTest}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{testing ? '检测中…' : '测试连通性'}</span>
            </button>
          </div>
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
          <p className={`text-xs ${feedback.error ? 'text-rose-600' : 'text-slate-600'}`}>{feedback.text}</p>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
          >
            {saving ? '应用中…' : '应用设置'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
