import { ArrowDown, ArrowUp, Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  CHANNEL_LABELS,
  NOTIFY_CHANNEL_HELP,
  NOTIFY_FIELD_GROUPS,
  type FarewatchClient,
  type NotifyChannelId,
  type NotifyDraft,
  type NotifySettings,
  type ScheduleSettings,
} from '@farewatch/shared';
import { Modal } from './Modal';

interface NotifySettingsDialogProps {
  open: boolean;
  client: FarewatchClient;
  onClose: () => void;
  onSaved: () => void;
}

const TIME_PRESETS = ['07:30', '08:00', '09:00', '12:00', '18:00', '21:00'];

export function NotifySettingsDialog({ open, client, onClose, onSaved }: NotifySettingsDialogProps) {
  const [saved, setSaved] = useState<NotifySettings | null>(null);
  const [draft, setDraft] = useState<NotifyDraft | null>(null);
  const [savedSchedule, setSavedSchedule] = useState<ScheduleSettings | null>(null);
  const [checkAt, setCheckAt] = useState('08:00');
  const [dailyEnabled, setDailyEnabled] = useState(true);
  const [notifyOnManual, setNotifyOnManual] = useState(false);

  const [activeChannel, setActiveChannel] = useState<NotifyChannelId>('feishu');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  function hydrate(settings: NotifySettings) {
    setSaved(settings);
    setDraft({
      order: [...settings.order],
      channels: Object.fromEntries(
        settings.order.map((ch) => [ch, { enabled: settings.channels[ch].enabled, fields: {} }]),
      ) as NotifyDraft['channels'],
    });
    if (!settings.order.includes(activeChannel)) {
      setActiveChannel(settings.order[0]);
    }
  }

  function hydrateSchedule(sched: ScheduleSettings) {
    setSavedSchedule(sched);
    setCheckAt(sched.check_at);
    setDailyEnabled(sched.daily_enabled);
    setNotifyOnManual(sched.notify_on_manual);
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setFeedback({ text: '正在读取推送与定时配置…', error: false });
    Promise.all([client.getNotifySettings(), client.getScheduleSettings()])
      .then(([notifyRes, schedRes]) => {
        if (!active) return;
        hydrate(notifyRes);
        hydrateSchedule(schedRes);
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

  const hasChannelChanges =
    Boolean(saved && draft) &&
    (draft!.order.some((ch, idx) => ch !== saved!.order[idx]) ||
      draft!.order.some(
        (ch) =>
          draft!.channels[ch].enabled !== saved!.channels[ch].enabled ||
          Object.keys(draft!.channels[ch].fields).length > 0,
      ));

  const hasScheduleChanges =
    Boolean(savedSchedule) &&
    (checkAt !== savedSchedule!.check_at ||
      dailyEnabled !== savedSchedule!.daily_enabled ||
      notifyOnManual !== savedSchedule!.notify_on_manual);

  const hasChanges = hasChannelChanges || hasScheduleChanges;

  function moveChannel(direction: -1 | 1) {
    if (!draft) return;
    const pos = draft.order.indexOf(activeChannel);
    const nextPos = pos + direction;
    if (nextPos < 0 || nextPos >= draft.order.length) return;
    const nextOrder = [...draft.order];
    [nextOrder[pos], nextOrder[nextPos]] = [nextOrder[nextPos], nextOrder[pos]];
    setDraft({ ...draft, order: nextOrder });
    setFeedback({ text: '', error: false });
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || !hasChanges || saving) return;
    setSaving(true);
    setFeedback({ text: '', error: false });
    try {
      if (hasChannelChanges) {
        const updated = await client.updateNotifySettings(draft);
        hydrate(updated);
      }
      if (hasScheduleChanges) {
        const updatedSched = await client.updateScheduleSettings({
          check_at: checkAt,
          daily_enabled: dailyEnabled,
          notify_on_manual: notifyOnManual,
        });
        hydrateSchedule(updatedSched);
      }
      setFeedback({ text: '定时与推送设置已保存', error: false });
      onSaved();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '保存失败', error: true });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestChannel() {
    if (testing) return;
    setTesting(true);
    try {
      await client.testPush(activeChannel);
      setFeedback({ text: `${CHANNEL_LABELS[activeChannel]}测试通知已加入队列`, error: false });
      onSaved();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : '测试发送失败', error: true });
    } finally {
      setTesting(false);
    }
  }

  const activeSaved = saved?.channels[activeChannel];
  const activeDraft = draft?.channels[activeChannel];

  return (
    <Modal open={open} title="推送设置" onClose={onClose} disableClose={saving} maxWidthClass="max-w-3xl">
      <form onSubmit={handleSave} className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading || !draft || !saved ? (
            <div className="py-10 text-center text-sm text-slate-500">正在读取渠道与定时配置…</div>
          ) : (
            <>
              <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-slate-700" />
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">定时查询与通知时间（北京时间 UTC+8）</h3>
                      <p className="text-xs text-slate-500">每天到达设定时间后自动比价并推送多平台比价日报</p>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dailyEnabled}
                      disabled={saving}
                      onChange={(e) => setDailyEnabled(e.target.checked)}
                      className="h-4 w-4 accent-slate-900"
                    />
                    <span>启用每日定时通知</span>
                  </label>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                  <div className="flex items-center gap-2">
                    <label htmlFor="schedule-time" className="text-xs font-medium text-slate-700">
                      每天推送时间
                    </label>
                    <input
                      id="schedule-time"
                      type="time"
                      value={checkAt}
                      disabled={!dailyEnabled || saving}
                      onChange={(e) => setCheckAt(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm font-mono text-slate-900 focus:border-sky-500 focus:outline-none disabled:bg-slate-100"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {TIME_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={!dailyEnabled || saving}
                        onClick={() => setCheckAt(preset)}
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-mono transition disabled:opacity-40 ${
                          checkAt === preset
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs cursor-pointer">
                  <div>
                    <span className="font-medium text-slate-800">手动点击「立即查询」完成后也发送通知</span>
                    <p className="text-[11px] text-slate-500">开启后每次手动触发查询完成也会把多平台比价结果推送到已启用渠道</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={notifyOnManual}
                    disabled={saving}
                    onChange={(e) => setNotifyOnManual(e.target.checked)}
                    className="h-4 w-4 accent-slate-900"
                  />
                </label>
              </section>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
              <div className="md:col-span-4 space-y-2.5">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">渠道顺序</h3>
                  <p className="text-xs text-slate-500">按顺序依次尝试，首个送达后停止。</p>
                </div>
                <ol className="space-y-1.5">
                  {draft.order.map((ch, idx) => {
                    const enabled = draft.channels[ch].enabled;
                    const configured = saved.channels[ch].configured;
                    const label = !enabled ? '已停用' : configured ? '已启用' : '待配置';
                    const active = ch === activeChannel;
                    return (
                      <li key={ch}>
                        <button
                          type="button"
                          onClick={() => setActiveChannel(ch)}
                          className={`w-full flex items-center justify-between rounded-xl border px-3 py-2 text-left text-sm transition ${
                            active
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300'
                          }`}
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <span className={`text-xs ${active ? 'text-slate-300' : 'text-slate-400'}`}>{idx + 1}</span>
                            <span>{CHANNEL_LABELS[ch]}</span>
                          </span>
                          <span
                            className={`text-xs ${
                              active ? 'text-slate-200' : enabled && configured ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {label}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={draft.order.indexOf(activeChannel) === 0}
                    onClick={() => moveChannel(-1)}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ArrowUp className="w-3.5 h-3.5" /> 上移
                  </button>
                  <button
                    type="button"
                    disabled={draft.order.indexOf(activeChannel) === draft.order.length - 1}
                    onClick={() => moveChannel(1)}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ArrowDown className="w-3.5 h-3.5" /> 下移
                  </button>
                </div>
              </div>

              <div className="md:col-span-8 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <h3 className="text-base font-semibold text-slate-900">{CHANNEL_LABELS[activeChannel]}</h3>
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(activeDraft?.enabled)}
                      onChange={(e) => {
                        setDraft({
                          ...draft,
                          channels: {
                            ...draft.channels,
                            [activeChannel]: {
                              ...draft.channels[activeChannel],
                              enabled: e.target.checked,
                            },
                          },
                        });
                      }}
                      className="h-4 w-4 accent-slate-900"
                    />
                    <span>启用渠道</span>
                  </label>
                </div>

                {NOTIFY_CHANNEL_HELP[activeChannel] && (
                  <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-600">
                    {NOTIFY_CHANNEL_HELP[activeChannel]}
                  </p>
                )}

                <div className="space-y-4">
                  {NOTIFY_FIELD_GROUPS[activeChannel].map((group, groupIdx) => (
                    <section key={groupIdx} className="space-y-3 rounded-xl border border-slate-200 p-3.5 bg-slate-50/40">
                      {group.title && <h4 className="text-xs font-semibold text-slate-700">{group.title}</h4>}
                      {group.fields.map((field) => {
                        const savedField = activeSaved?.fields[field.name];
                        const draftFields = activeDraft?.fields || {};
                        const hasDraft = Object.hasOwn(draftFields, field.name);
                        const clearing = hasDraft && draftFields[field.name] === '';
                        const value = hasDraft
                          ? draftFields[field.name]
                          : field.secret
                            ? ''
                            : savedField?.value || '';

                        return (
                          <div key={field.name} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <label htmlFor={`nf-${field.name}`} className="font-medium text-slate-700">
                                {field.label}
                              </label>
                              <div className="flex items-center gap-2">
                                <span
                                  className={
                                    clearing
                                      ? 'text-rose-600'
                                      : hasDraft
                                        ? 'text-amber-700 font-medium'
                                        : savedField?.set
                                          ? 'text-emerald-700'
                                          : 'text-slate-400'
                                  }
                                >
                                  {clearing ? '待清除' : hasDraft ? '待保存' : savedField?.set ? '已配置' : '未配置'}
                                </span>
                                {savedField?.set && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const nextFields = { ...draftFields };
                                      if (clearing) delete nextFields[field.name];
                                      else nextFields[field.name] = '';
                                      setDraft({
                                        ...draft,
                                        channels: {
                                          ...draft.channels,
                                          [activeChannel]: {
                                            ...draft.channels[activeChannel],
                                            fields: nextFields,
                                          },
                                        },
                                      });
                                    }}
                                    className="text-sky-700 hover:underline"
                                  >
                                    {clearing ? '撤销清除' : '清除'}
                                  </button>
                                )}
                              </div>
                            </div>
                            <input
                              id={`nf-${field.name}`}
                              type={field.secret ? 'password' : field.url ? 'url' : 'text'}
                              disabled={clearing || saving}
                              value={value}
                              placeholder={field.secret && savedField?.set ? '输入新值即可替换' : field.placeholder}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                const baseline = field.secret ? '' : savedField?.value || '';
                                const nextFields = { ...draftFields };
                                if (nextVal === baseline) delete nextFields[field.name];
                                else nextFields[field.name] = nextVal;
                                setDraft({
                                  ...draft,
                                  channels: {
                                    ...draft.channels,
                                    [activeChannel]: {
                                      ...draft.channels[activeChannel],
                                      fields: nextFields,
                                    },
                                  },
                                });
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-sky-500 focus:outline-none disabled:bg-slate-100"
                            />
                          </div>
                        );
                      })}
                    </section>
                  ))}
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    disabled={testing || !activeSaved?.configured}
                    onClick={handleTestChannel}
                    className="rounded-xl border border-slate-300 px-3.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                  >
                    {testing ? '发送中…' : '测试已保存配置'}
                  </button>
                  {!activeSaved?.configured && <span className="text-xs text-slate-400">请先保存完整配置后再测试</span>}
                </div>
              </div>
            </div>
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
