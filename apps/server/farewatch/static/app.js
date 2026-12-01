'use strict';

const byId = (id) => document.getElementById(id);
const html = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const shortTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'long' });
const channels = { feishu: '飞书', bark: 'Bark', webhook: 'Webhook', dingtalk: '钉钉', telegram: 'Telegram' };
const pushStates = { local: '站内', queued: '待推送', retrying: '等待重试', failed: '推送失败', sent: '已发送' };
const notifyFields = {
    feishu: [{ fields: [
        { name: 'webhook_url', label: '机器人 Webhook 地址', secret: true, placeholder: 'https://open.feishu.cn/...' },
        { name: 'signing_secret', label: '签名密钥（选填）', secret: true },
    ] }],
    bark: [{ fields: [
        { name: 'device_key', label: '设备密钥', secret: true },
        { name: 'server_url', label: 'Bark 服务器地址（选填）', placeholder: 'https://api.day.app', url: true },
    ] }],
    webhook: [{ fields: [
        { name: 'url', label: '接收地址', secret: true, placeholder: 'https://...' },
        { name: 'token', label: 'Bearer 令牌（选填）', secret: true },
    ] }],
    dingtalk: [
        { title: '企业应用机器人', fields: [
            { name: 'client_id', label: 'Client ID（AppKey）' },
            { name: 'client_secret', label: 'Client Secret', secret: true },
            { name: 'robot_code', label: 'Robot Code（选填）', placeholder: '默认使用 Client ID' },
            { name: 'conversation_id', label: '群 OpenConversationId' },
        ] },
        { title: '群自定义机器人', fields: [
            { name: 'webhook_url', label: '机器人 Webhook 地址', secret: true, placeholder: 'https://oapi.dingtalk.com/...' },
            { name: 'signing_secret', label: '加签密钥（选填）', secret: true },
        ] },
    ],
    telegram: [{ fields: [
        { name: 'bot_token', label: 'Bot Token', secret: true },
        { name: 'chat_id', label: 'Chat ID', placeholder: '例如 -1001234567890' },
        { name: 'api_base_url', label: 'Bot API 地址（选填）', placeholder: 'https://api.telegram.org', url: true },
    ] }],
};
const notifyHelp = {
    dingtalk: '任选一种机器人。企业应用凭据齐全时优先使用企业应用机器人。',
    telegram: '服务器无法直连 Telegram 时，可填写自建的 HTTPS Bot API 中转地址。',
};

async function api(path, method = 'GET', data) {
    const options = { method, headers: { 'X-Farewatch': '1' } };
    if (data !== undefined) {
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(data);
    }
    const response = await fetch(path, options);
    const payload = await response.json();
    if (response.status === 401 && path !== '/api/login') location.reload();
    if (!response.ok) throw new Error(payload.error || '请求失败，请稍后再试');
    return payload;
}

function feedback(id, text = '', error = false) {
    const output = byId(id);
    output.textContent = text;
    output.dataset.error = String(error);
}

function bindSourceSettings() {
    const dialog = byId('source-dialog');
    const form = byId('source-settings-form');
    const opener = byId('open-source-settings');
    const close = byId('close-source-settings');
    const save = byId('save-source-settings');
    const retry = byId('retry-source-settings');
    const rows = Array.from(form.querySelectorAll('[data-source-id]'), (row) => ({
        id: row.dataset.sourceId,
        name: row.querySelector('label').textContent,
        input: row.querySelector('[data-source-key]'),
        status: row.querySelector('[data-source-status]'),
        clear: row.querySelector('[data-source-clear]'),
    }));
    const pendingRemovals = new Set();
    let saved = null;
    let saving = false;
    let loadFailed = false;
    let version = 0;

    function changes() {
        const values = {};
        for (const { id, input } of rows) {
            const value = input.value.trim();
            if (pendingRemovals.has(id)) values[id] = '';
            else if (value) values[id] = value;
        }
        return values;
    }

    function update() {
        const edited = saved ? changes() : {};
        const dirty = Object.keys(edited).length > 0;
        byId('source-settings-body').hidden = !saved;
        byId('source-settings-fields').disabled = !saved || saving;
        byId('source-unsaved').hidden = !dirty;
        save.hidden = loadFailed;
        save.disabled = !dirty || saving;
        save.textContent = saving ? '保存中…' : '保存设置';
        close.disabled = saving;
        retry.hidden = !loadFailed;
        if (!saved) return;

        for (const { id, name, input, status, clear } of rows) {
            const { configured, origin } = saved[id];
            const clearing = pendingRemovals.has(id);
            const changed = Object.hasOwn(edited, id);
            if (clearing) status.textContent = '待清除';
            else if (changed) status.textContent = '待保存';
            else if (configured) status.textContent = origin === 'environment' ? '已配置 · 环境变量' : '已配置 · 后台';
            else status.textContent = '未配置';
            status.dataset.pending = String(changed);
            status.dataset.configured = String(configured);
            input.disabled = clearing;
            input.placeholder = '输入 API Key';
            if (clearing) input.placeholder = '保存后停用此来源';
            else if (configured) input.placeholder = '输入新密钥以替换';
            clear.hidden = !configured;
            clear.textContent = clearing ? '撤销清除' : '清除';
            clear.setAttribute('aria-label', `${clear.textContent} ${name}`);
        }
    }

    async function load() {
        const requestVersion = ++version;
        loadFailed = false;
        update();
        feedback('source-dialog-feedback', '正在读取设置…');
        try {
            const settings = await api('/api/source-settings');
            if (requestVersion !== version || !dialog.open) return;
            saved = settings.sources;
            update();
            feedback('source-dialog-feedback');
        } catch (error) {
            if (requestVersion === version && dialog.open) {
                saved = null;
                loadFailed = true;
                update();
                feedback('source-dialog-feedback', error.message, true);
            }
        }
    }

    opener.addEventListener('click', () => {
        if (dialog.open) return;
        dialog.showModal();
        load();
    });
    retry.addEventListener('click', () => {
        close.focus();
        load();
    });
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', (event) => {
        if (saving) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
        version++;
        saved = null;
        loadFailed = false;
        pendingRemovals.clear();
        form.reset();
        update();
        opener.focus();
    });
    for (const { id, input, clear } of rows) {
        input.addEventListener('input', () => {
            feedback('source-dialog-feedback');
            update();
        });
        clear.addEventListener('click', () => {
            if (pendingRemovals.has(id)) pendingRemovals.delete(id);
            else {
                pendingRemovals.add(id);
                input.value = '';
            }
            feedback('source-dialog-feedback');
            update();
        });
    }
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const sources = changes();
        if (!saved || saving || !Object.keys(sources).length) return;
        saving = true;
        feedback('source-dialog-feedback');
        update();
        try {
            const settings = await api('/api/source-settings', 'PUT', { sources });
            saved = settings.sources;
            pendingRemovals.clear();
            form.reset();
            feedback('source-dialog-feedback', '数据源设置已保存');
        } catch (error) {
            feedback('source-dialog-feedback', error.message, true);
        } finally {
            saving = false;
            update();
            (save.disabled ? close : save).focus();
        }
    });
}

let notifySaved = null;
let notifyDraft = null;
let notifyActive = '';
let notifyLoading = false;
let notifySaving = false;
let notifyTesting = false;
let notifyVersion = 0;

function loadNotifySettings(settings) {
    const order = [...new Set([...settings.order, ...Object.keys(channels)]
        .filter((channel) => Object.hasOwn(channels, channel)))];
    notifySaved = { ...settings, order };
    notifyDraft = {
        order: [...order],
        channels: Object.fromEntries(order.map((channel) => [
            channel, { enabled: Boolean(settings.channels[channel].enabled), fields: {} },
        ])),
    };
    if (!order.includes(notifyActive)) notifyActive = order[0];
}

function updateNotifyActions() {
    const ready = Boolean(notifyDraft);
    const changed = ready && (notifyDraft.order.some((channel, index) => channel !== notifySaved.order[index]) ||
        Object.entries(notifyDraft.channels).some(([channel, draft]) =>
            draft.enabled !== notifySaved.channels[channel].enabled || Object.keys(draft.fields).length));
    byId('notify-settings-fields').disabled = !ready || notifySaving;
    byId('notify-settings-body').hidden = !ready;
    byId('notify-unsaved').hidden = !changed;
    byId('save-notify-settings').disabled = !changed || notifySaving;
    byId('save-notify-settings').textContent = notifySaving ? '保存中…' : '保存设置';
    byId('close-notify-settings').disabled = notifySaving;
    if (!ready) return;
    const position = notifyDraft.order.indexOf(notifyActive);
    byId('notify-up').disabled = position === 0;
    byId('notify-down').disabled = position === notifyDraft.order.length - 1;
    const test = byId('notify-test-channel');
    test.disabled = notifyTesting || !notifySaved.channels[notifyActive].configured;
}

function renderNotifyOrder() {
    byId('notify-channel-list').innerHTML = notifyDraft.order.map((channel, index) => {
        const enabled = notifyDraft.channels[channel].enabled;
        const status = !enabled ? '已停用' : notifySaved.channels[channel].configured ? '已启用' : '待配置';
        return `<li><button class="notify-channel" id="notify-select-${channel}" data-notify-channel="${channel}" type="button" aria-pressed="${channel === notifyActive}">
            <span class="notify-position" aria-hidden="true">${index + 1}</span>
            <span>${channels[channel]}</span>
            <span class="notify-channel-status" data-enabled="${enabled}">${status}</span>
        </button></li>`;
    }).join('');
}

function notifyFieldMarkup(field) {
    const id = `notify-field-${field.name}`;
    const saved = notifySaved.channels[notifyActive].fields[field.name];
    const changes = notifyDraft.channels[notifyActive].fields;
    const value = field.secret ? '' : (changes[field.name] ?? saved.value);
    const placeholder = field.secret && saved.set ? '输入新值即可替换' : field.placeholder;
    const type = field.secret ? 'password' : field.url ? 'url' : 'text';
    return `<div class="notify-field" data-field-row="${field.name}">
        <div class="notify-field-head">
            <label for="${id}">${field.label}</label>
            <div class="notify-field-tools">
                <span id="${id}-status" class="notify-field-status" data-field-state></span>
                <button class="link-button" type="button" data-clear-field="${field.name}" hidden></button>
            </div>
        </div>
        <input id="${id}" data-notify-field="${field.name}" type="${type}" value="${html(value)}"
            placeholder="${html(placeholder)}" aria-describedby="${id}-status"
            autocomplete="${field.secret ? 'new-password' : 'off'}" spellcheck="false" autocapitalize="off">
    </div>`;
}

function describeNotifyField(row) {
    const key = row.dataset.fieldRow;
    const saved = notifySaved.channels[notifyActive].fields[key];
    const fields = notifyDraft.channels[notifyActive].fields;
    const pending = Object.hasOwn(fields, key);
    const clearing = pending && fields[key] === '';
    const status = row.querySelector('[data-field-state]');
    status.textContent = clearing ? '待清除' : pending ? '待保存' : saved.set ? '已配置' : '未配置';
    status.dataset.pending = String(pending);
    const clear = row.querySelector('[data-clear-field]');
    clear.hidden = !saved.set;
    clear.textContent = clearing ? '撤销清除' : '清除';
    clear.setAttribute('aria-label', `${clear.textContent} ${row.querySelector('label').textContent}`);
}

function renderNotifyEditor() {
    const active = notifyDraft.channels[notifyActive];
    const saved = notifySaved.channels[notifyActive];
    const editor = byId('notify-channel-editor');
    editor.innerHTML = `<div class="notify-editor-head">
        <h3>${channels[notifyActive]}</h3>
        <label class="notify-toggle"><input id="notify-enabled" type="checkbox"${active.enabled ? ' checked' : ''}>启用渠道</label>
    </div>
    ${notifyHelp[notifyActive] ? `<p class="notify-channel-help">${notifyHelp[notifyActive]}</p>` : ''}
    ${notifyFields[notifyActive].map((group) => `<section class="notify-field-group">
        ${group.title ? `<h4>${group.title}</h4>` : ''}
        ${group.fields.map(notifyFieldMarkup).join('')}
    </section>`).join('')}
    <div class="notify-editor-actions">
        <button class="button outline" id="notify-test-channel" type="button">测试已保存配置</button>
        ${saved.configured ? '' : '<small>请先保存完整配置</small>'}
    </div>`;
    editor.querySelectorAll('input[type="password"]').forEach((input) => {
        input.value = active.fields[input.dataset.notifyField] ?? '';
    });
    editor.querySelectorAll('[data-field-row]').forEach(describeNotifyField);
}

function renderNotifySettings() {
    renderNotifyOrder();
    renderNotifyEditor();
    updateNotifyActions();
}

function moveNotifyChannel(direction) {
    const order = notifyDraft.order;
    const position = order.indexOf(notifyActive);
    const destination = position + direction;
    if (destination < 0 || destination >= order.length) return;
    const control = document.activeElement;
    [order[position], order[destination]] = [order[destination], order[position]];
    renderNotifyOrder();
    feedback('notify-dialog-feedback');
    updateNotifyActions();
    if (control?.disabled) byId(`notify-select-${notifyActive}`).focus();
}

async function openNotifySettings() {
    const dialog = byId('notify-dialog');
    if (dialog.open || notifyLoading) return;
    const version = ++notifyVersion;
    notifyLoading = true;
    dialog.showModal();
    feedback('notify-dialog-feedback', '正在读取设置…');
    updateNotifyActions();
    try {
        const settings = await api('/api/notify/settings');
        if (version !== notifyVersion) return;
        loadNotifySettings(settings);
        renderNotifySettings();
        feedback('notify-dialog-feedback');
    } catch (error) {
        if (version === notifyVersion) feedback('notify-dialog-feedback', error.message, true);
    } finally {
        if (version === notifyVersion) notifyLoading = false;
    }
}

function bindNotifySettings() {
    const dialog = byId('notify-dialog');
    const editor = byId('notify-channel-editor');
    byId('open-notify-settings').addEventListener('click', openNotifySettings);
    byId('close-notify-settings').addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', (event) => {
        if (notifySaving) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
        notifyVersion++;
        notifyLoading = false;
        notifySaved = notifyDraft = null;
        notifyActive = '';
        editor.replaceChildren();
        byId('notify-channel-list').replaceChildren();
    });
    byId('notify-channel-list').addEventListener('click', (event) => {
        const button = event.target.closest('[data-notify-channel]');
        if (!button || button.dataset.notifyChannel === notifyActive) return;
        notifyActive = button.dataset.notifyChannel;
        byId('notify-channel-list').querySelectorAll('[data-notify-channel]').forEach((item) =>
            item.setAttribute('aria-pressed', String(item === button)));
        renderNotifyEditor();
        updateNotifyActions();
    });
    byId('notify-up').addEventListener('click', () => moveNotifyChannel(-1));
    byId('notify-down').addEventListener('click', () => moveNotifyChannel(1));
    editor.addEventListener('change', (event) => {
        if (event.target.id !== 'notify-enabled') return;
        notifyDraft.channels[notifyActive].enabled = event.target.checked;
        renderNotifyOrder();
        feedback('notify-dialog-feedback');
        updateNotifyActions();
    });
    editor.addEventListener('input', (event) => {
        const input = event.target;
        const key = input.dataset.notifyField;
        if (!key) return;
        const fields = notifyDraft.channels[notifyActive].fields;
        const saved = notifySaved.channels[notifyActive].fields[key];
        const baseline = input.type === 'password' ? '' : saved.value;
        if (input.value === baseline) delete fields[key];
        else fields[key] = input.value;
        describeNotifyField(input.closest('[data-field-row]'));
        feedback('notify-dialog-feedback');
        updateNotifyActions();
    });
    editor.addEventListener('click', async (event) => {
        const target = event.target.closest('button');
        if (!target) return;
        const key = target.dataset.clearField;
        if (key) {
            const row = target.closest('[data-field-row]');
            const input = row.querySelector('input');
            const fields = notifyDraft.channels[notifyActive].fields;
            if (fields[key] === '') {
                delete fields[key];
                input.value = input.type === 'password' ? '' : notifySaved.channels[notifyActive].fields[key].value;
            } else {
                fields[key] = '';
                input.value = '';
            }
            describeNotifyField(row);
            feedback('notify-dialog-feedback');
            updateNotifyActions();
            return;
        }
        if (target.id !== 'notify-test-channel') return;
        const version = notifyVersion;
        const channel = notifyActive;
        notifyTesting = true;
        updateNotifyActions();
        try {
            await api('/api/notify/test', 'POST', { channel });
            if (version === notifyVersion) {
                feedback('notify-dialog-feedback', `${channels[channel]}测试已加入队列，结果见推送记录。`);
            }
            await refresh();
        } catch (error) {
            if (version === notifyVersion) feedback('notify-dialog-feedback', error.message, true);
        } finally {
            notifyTesting = false;
            updateNotifyActions();
        }
    });
    byId('notify-settings-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!notifyDraft || notifySaving) return;
        notifySaving = true;
        feedback('notify-dialog-feedback');
        updateNotifyActions();
        try {
            loadNotifySettings(await api('/api/notify/settings', 'PUT', notifyDraft));
            renderNotifySettings();
            feedback('notify-dialog-feedback', '推送设置已保存');
            await refresh();
        } catch (error) {
            feedback('notify-dialog-feedback', error.message, true);
        } finally {
            notifySaving = false;
            updateNotifyActions();
        }
    });
}

function httpsUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Leave missing or malformed links blank. */ }
    return '';
}

function timestamp(value) {
    return shortTime.format(value * 1000);
}

function flightLink(base, date) {
    const url = new URL(base);
    url.searchParams.set('depdate', date);
    url.searchParams.set('adult', '1');
    return url.href;
}

function showFareReference(reference) {
    if (!reference?.price) return '';
    const page = httpsUrl(reference.url);
    const link = page ? `<a href="${html(page)}" target="_blank" rel="noopener noreferrer">同程查价 ↗</a>` : '';
    return `<div class="fare-reference">
        <p class="fare-reference-line"><span>同程参考价</span> <strong>¥${html(reference.price)}</strong></p>
        <small>含税口径及余票待核实</small>${link}
    </div>`;
}

function showQuote(kind, result, fallback, title) {
    const visible = result?.stale || result;
    const quote = visible?.quote;
    const isFlight = kind === 'flight';
    const tag = result?.stale ? '<span class="tag stale">历史报价</span>' :
        quote && !isFlight && quote.seat === '动卧' ? '<span class="tag">动卧</span>' : '';
    const source = quote ? `${visible.source} · ${timestamp(visible.checked_at)}` : '';
    const checked = result && (!quote || result.stale) ? ` · ${timestamp(result.checked_at)}` : '';
    const page = httpsUrl(quote?.url) || httpsUrl(fallback);
    const link = `<a href="${html(page)}" target="_blank" rel="noopener noreferrer">${isFlight ? '打开机票查询' : '打开动车查询'} ↗</a>`;
    let body;
    if (quote) {
        const fees = [['票面', 'base'], ['机建', 'airport_fee'], ['燃油', 'fuel_fee']];
        if (quote.other_fees !== undefined && Number(quote.other_fees) > 0) fees.push(['其他', 'other_fees']);
        const breakdown = isFlight ? `<small>${fees.map(([label, field]) => `${label} ${quote[field] == null ? '—' : `¥${html(quote[field])}`}`).join(' · ')}${fees.some(([, field]) => quote[field] == null) ? '（来源缺分项）' : ''}</small>` : '';
        const arrivalDay = quote.arrival_day_offset === 1 ? '次日 ' : quote.arrival_day_offset > 1 ? `+${Number(quote.arrival_day_offset)} 天 ` : '';
        const segment = [quote.from_station, quote.to_station].filter(Boolean).map(html).join(' → ');
        body = `<p class="price"><span>¥</span>${html(quote.total)}</p>
            <p class="quote-line">${html(quote.service)} ${html(quote.seat)}${quote.departure ? ` · ${html(quote.departure)}` : ''}${quote.arrival ? `–${arrivalDay}${html(quote.arrival)}` : ''}</p>
            ${segment ? `<small>${segment}</small>` : ''}${breakdown}<small>${html(source)}</small>
            ${result.message ? `<small>${html(result.message)}${html(checked)}</small>` : ''}`;
    } else {
        const states = { empty: '暂无可购报价', error: '查询失败', unconfigured: '待配置数据源' };
        body = `<p class="quote-state">${states[result?.status] || '待查询'}</p>${result?.message ? `<small>${html(result.message)}${html(checked)}</small>` : ''}`;
    }
    const reference = isFlight ? showFareReference(result?.reference) : '';
    return `<div class="quote"><div class="quote-label">${title}${tag}</div>${body}${link}${reference}</div>`;
}

function dateCard(day, today, links) {
    const expired = day.date < today;
    return `<article class="date-card${expired ? ' past' : ''}">
        <div class="date-head"><h3><time datetime="${html(day.date)}">${html(day.date)}</time><span>${weekday.format(new Date(`${day.date}T12:00:00+08:00`))}${expired ? ' · 已过期' : ''}</span></h3>
        <button class="link-button" type="button" data-remove="${html(day.date)}" aria-label="移除 ${html(day.date)}">移除</button></div>
        <div class="quote-grid">${showQuote('flight', day.results.flight, flightLink(links.flight, day.date), '机票订单总价')}
        ${showQuote('rail', day.results.rail, links.rail, '动车票价')}</div></article>`;
}

let datesKey = '';
let noticesKey = '';
let refreshing = false;

async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
        const state = await api('/api/state');
        const activeDates = state.dates.filter((item) => item.date >= state.today).length;
        const run = state.run;
        byId('local-date').textContent = `${state.today} · 北京时间`;
        byId('travel-date').min = state.today;
        byId('logout').hidden = !state.can_logout;
        byId('schedule').textContent = state.schedule;
        byId('date-count').textContent = String(activeDates);
        byId('flight-link').href = httpsUrl(state.links.flight);
        byId('rail-link').href = httpsUrl(state.links.rail);
        byId('check').disabled = !activeDates || Boolean(run && !run.completed_at);
        if (!run) {
            byId('check-info').textContent = '尚未执行查询';
        } else if (run.completed_at) {
            byId('check-info').textContent = `最近查询完成于 ${timestamp(run.completed_at)}`;
        } else {
            const retry = run.next_at * 1000 > Date.now() + 3000 ? ` · ${timestamp(run.next_at)} 重试` : '';
            byId('check-info').textContent = `查询中 · ${run.finished}/${run.count} 项已处理${retry}`;
        }

        const dateData = JSON.stringify([state.today, state.dates]);
        if (dateData !== datesKey) {
            byId('date-list').innerHTML = state.dates.length ? state.dates.map((day) => dateCard(day, state.today, state.links)).join('') :
                '<div class="empty"><strong>还没有监控日期</strong><p>添加出发日期后即可查询两类车票。</p></div>';
            datesKey = dateData;
        }
        byId('channel-info').textContent = state.channels.length ? `已配置 ${state.channels.map((name) => channels[name] || name).join(' → ')}` : '外部推送未配置，日报保存在这里。';
        const noticeData = JSON.stringify(state.notifications);
        if (noticeData !== noticesKey) {
            const open = new Set(Array.from(byId('notice-list').querySelectorAll('details[open]'), (item) => item.dataset.id));
            byId('notice-list').innerHTML = state.notifications.map((item) => {
                const channel = item.channel || item.target_channel;
                return `<details class="notice" data-id="${html(item.id)}"${open.has(item.id) ? ' open' : ''}>
                <summary>${html(item.title)}
                    <span class="notice-time">${timestamp(item.created_at)} · ${html(pushStates[item.status])}${channel ? ` · ${html(channels[channel] || channel)}` : ''}</span>
                </summary>
                ${item.detail ? `<p class="notice-body">${html(item.detail)}${item.status === 'retrying' ? ` · ${timestamp(item.next_at)} 重试` : ''}</p>` : ''}
                <pre class="notice-body">${html(item.body)}</pre></details>`;
            }).join('') || '<p class="muted">暂无推送记录</p>';
            noticesKey = noticeData;
        }
    } catch {
        byId('check-info').textContent = '读取失败，正在重连…';
    } finally {
        refreshing = false;
    }
}

if (byId('login-form')) {
    byId('login-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
            await api('/api/login', 'POST', { password: byId('password').value });
            location.reload();
        } catch (error) {
            feedback('login-feedback', error.message, true);
        }
    });
} else {
    byId('logout').addEventListener('click', async () => {
        try {
            await api('/api/logout', 'POST');
            location.reload();
        } catch (error) {
            feedback('check-feedback', error.message, true);
        }
    });
    byId('date-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const date = byId('travel-date');
        const bulk = byId('bulk-dates');
        const values = [...new Set([date.value, ...bulk.value.split(/[\s,，、；;]+/)].filter(Boolean))];
        try {
            const saved = await api('/api/dates', 'POST', { dates: values });
            date.value = bulk.value = '';
            feedback('date-feedback', `已保存 ${saved.dates.length} 个日期`);
            await refresh();
        } catch (error) {
            feedback('date-feedback', error.message, true);
        }
    });
    byId('date-list').addEventListener('click', async (event) => {
        const button = event.target.closest('[data-remove]');
        if (!button) return;
        try {
            await api(`/api/dates/${encodeURIComponent(button.dataset.remove)}`, 'DELETE');
            feedback('check-feedback', `已移除 ${button.dataset.remove}`);
            await refresh();
        } catch (error) {
            feedback('check-feedback', error.message, true);
        }
    });
    byId('check').addEventListener('click', async () => {
        byId('check').disabled = true;
        try {
            await api('/api/check', 'POST');
            feedback('check-feedback');
        } catch (error) {
            feedback('check-feedback', error.message, true);
        }
        await refresh();
    });
    byId('test-push').addEventListener('click', async () => {
        byId('test-push').disabled = true;
        try {
            await api('/api/notify/test', 'POST');
            feedback('push-feedback', '测试通知已加入发送队列');
            await refresh();
        } catch (error) {
            feedback('push-feedback', error.message, true);
        } finally {
            byId('test-push').disabled = false;
        }
    });
    bindSourceSettings();
    bindNotifySettings();
    refresh();
    setInterval(refresh, 3500);
}
