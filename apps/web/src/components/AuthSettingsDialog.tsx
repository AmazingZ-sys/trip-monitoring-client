import { useEffect, useState } from 'react';
import type { AuthSettings, FarewatchClient } from '@farewatch/shared';
import { Modal } from './Modal';

interface AuthSettingsDialogProps {
  open: boolean;
  client: FarewatchClient;
  onClose: () => void;
  onAuthChanged: (token: string | null) => void;
}

export function AuthSettingsDialog({ open, client, onClose, onAuthChanged }: AuthSettingsDialogProps) {
  const [current, setCurrent] = useState<AuthSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [revokeTokens, setRevokeTokens] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setPassword('');
    setCurrentPassword('');
    setRevokeTokens(false);
    setFeedback({ text: '', error: false });

    client
      .getAuthSettings()
      .then((res) => {
        if (!active) return;
        setCurrent(res);
        setEnabled(res.enabled);
        setUsername(res.username);
      })
      .catch((err) => {
        if (!active) return;
        setFeedback({ text: err instanceof Error ? err.message : '读取登录设置失败', error: true });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, client]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !current) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      const res = await client.updateAuthSettings({
        enabled,
        username: username.trim(),
        password: password || undefined,
        current_password: current.enabled ? currentPassword : undefined,
        revoke_tokens: revokeTokens,
      });
      setCurrent(res);
      setPassword('');
      setCurrentPassword('');
      setRevokeTokens(false);
      await onAuthChanged(res.token ?? null);
      setFeedback({ text: res.enabled ? '登录保护已更新（当前会话保持登录）' : '已关闭登录保护', error: false });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '保存失败', error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} title="安全与登录设置" onClose={onClose} disableClose={saving} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading || !current ? (
            <div className="py-8 text-center text-sm text-slate-500">正在读取安全设置…</div>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">启用账号密码登录</p>
                  <p className="text-xs text-slate-500">
                    默认关闭（本机免登直用）；公网或 Vercel 访问建议开启。
                  </p>
                </div>
                <input
                  type="checkbox"
                  disabled={saving || Boolean(current.locked_by_override)}
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="h-4 w-4 accent-slate-900"
                />
              </div>

              {current.locked_by_override && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  当前实例通过启动参数锁定密码，请在运行参数或环境变量中调整。
                </p>
              )}

              {current.enabled && (
                <div>
                  <label htmlFor="auth-current-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                    当前密码（修改或关闭登录必填）
                  </label>
                  <input
                    id="auth-current-pwd"
                    type="password"
                    required
                    value={currentPassword}
                    disabled={saving}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="输入当前登录密码"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700 mb-1">
                  自定义登录账号
                </label>
                <input
                  id="auth-username"
                  type="text"
                  required
                  value={username}
                  disabled={saving || Boolean(current.locked_by_override)}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="例如 admin"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-new-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                  {current.password_set ? '新密码（留空则保留现有密码）' : '设置登录密码（至少 6 位）'}
                </label>
                <input
                  id="auth-new-pwd"
                  type="password"
                  value={password}
                  disabled={saving || Boolean(current.locked_by_override)}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={current.password_set ? '输入新密码以修改' : '至少 6 位字符'}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              {current.enabled && enabled && (
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revokeTokens}
                    onChange={(e) => setRevokeTokens(e.target.checked)}
                    className="h-4 w-4 accent-slate-900"
                  />
                  <span>同时使其他已登录设备的令牌失效</span>
                </label>
              )}
            </>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70">
          <p className={`text-xs ${feedback.error ? 'text-rose-600' : 'text-slate-600'}`}>{feedback.text}</p>
          <button
            type="submit"
            disabled={saving || loading || Boolean(current?.locked_by_override)}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
          >
            {saving ? '保存中…' : '保存登录设置'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
