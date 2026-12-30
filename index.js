// 局域网同步 LAN Sync：多设备连接同一酒馆时，自动跟进其他设备的改动
const MODULE = 'lan_sync';
const API = '/api/plugins/lan-sync';
const DEFAULTS = { enabled: true, interval: 15, autoReloadChat: true, checkSettings: true, showToast: true };

const ctx = () => SillyTavern.getContext();
const state = {
    pluginOk: null,
    chatKey: '',
    chatSig: null,
    settingsSig: null,
    pendingSaves: 0,
    saveSeq: 0,
    lastSaveAt: 0,
    generating: false,
    checking: false,
    pendingChatUpdate: false,
    settingsNotified: false,
    lastCheck: null,
    timer: null,
    log: [],
};

function settings() {
    const es = ctx().extensionSettings;
    es[MODULE] = Object.assign({}, DEFAULTS, es[MODULE] || {});
    return es[MODULE];
}

const fmtTime = (d = new Date()) => d.toLocaleTimeString('zh-CN', { hour12: false });

function addLog(msg) {
    state.log.unshift(`[${fmtTime()}] ${msg}`);
    state.log.length = Math.min(state.log.length, 30);
    $('#lan_sync_log').html(state.log.map(x => `<div>${$('<span>').text(x).html()}</div>`).join(''));
}

function setStatus(kind, text) {
    $('#lan_sync_dot').attr('class', 'lan-sync-dot ' + kind);
    $('#lan_sync_status_text').text(text);
}

function refreshStatus() {
    const s = settings();
    if (!s.enabled) return setStatus('off', '已停用');
    if (state.pluginOk === false) return setStatus('warn', '服务端组件未加载（重启酒馆后生效），当前用兼容模式');
    if (state.pendingChatUpdate) return setStatus('warn', '检测到其他设备的更新，等你编辑/生成结束后同步');
    const t = state.lastCheck ? `上次检查 ${fmtTime(state.lastCheck)}` : '等待首次检查';
    setStatus('ok', `同步中 · 每 ${s.interval} 秒 · ${t}`);
}

// ---------- 当前聊天定位 ----------
function currentChat() {
    const c = ctx();
    if (c.groupId) {
        const chatId = c.chatId;
        return chatId ? { key: 'g:' + chatId, query: { group: chatId }, group: chatId } : null;
    }
    const ch = c.characters?.[c.characterId];
    if (!ch || !ch.chat) return null;
    return { key: `c:${ch.avatar}/${ch.chat}`, query: { avatar: ch.avatar, file: ch.chat }, ch };
}

// ---------- 读取服务端签名 ----------
async function fetchSigs() {
    const cur = currentChat();
    if (state.pluginOk !== false) {
        try {
            const qs = new URLSearchParams(cur ? cur.query : {}).toString();
            const r = await origFetch(`${API}/stat?${qs}`, { headers: ctx().getRequestHeaders(), cache: 'no-store' });
            if (r.ok) {
                const d = await r.json();
                state.pluginOk = true;
                const sig = x => (x ? `${x.mtime}:${x.size}` : 'none');
                return { key: cur?.key || '', chat: cur ? sig(d.chat) : null, settings: sig(d.settings) };
            }
            if (r.status === 404) state.pluginOk = false;
        } catch { /* 网络错误 */ }
        if (state.pluginOk !== false) throw new Error('服务端无响应');
    }
    // 兼容模式：拉取完整聊天比对（不检测设置）
    let chat = null;
    if (cur) {
        const url = cur.group ? '/api/chats/group/get' : '/api/chats/get';
        const body = cur.group ? { id: cur.group } : { ch_name: cur.ch.name, file_name: cur.ch.chat, avatar_url: cur.ch.avatar };
        const r = await origFetch(url, { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body), cache: 'no-store' });
        const data = r.ok ? await r.json() : [];
        const msgs = Array.isArray(data) ? data.slice(1) : [];
        const last = msgs[msgs.length - 1] || {};
        chat = `${msgs.length}|${last.send_date}|${last.swipe_id}|${(last.mes || '').length}|${(last.mes || '').slice(-64)}`;
    }
    return { key: cur?.key || '', chat, settings: null };
}

async function refreshBaseline(what = 'all') {
    try {
        const s = await fetchSigs();
        if (what !== 'settings') { state.chatKey = s.key; state.chatSig = s.chat; state.pendingChatUpdate = false; }
        if (what !== 'chat') { state.settingsSig = s.settings; state.settingsNotified = false; }
    } catch { /* ignore */ }
    refreshStatus();
}

// ---------- 安全判断 ----------
function isBusy() {
    if (state.generating) return '正在生成';
    if ($('#mes_stop').is(':visible')) return '正在生成';
    if ($('#curEditTextarea').is(':visible') || $('.reasoning_edit_textarea').length) return '正在编辑消息';
    return '';
}

// ---------- 主检查 ----------
async function check(manual = false) {
    const s = settings();
    if (!s.enabled && !manual) return;
    if (state.checking || state.pendingSaves > 0) return;
    if (Date.now() - state.lastSaveAt < 1500 && !manual) return;
    state.checking = true;
    const seq = state.saveSeq;
    try {
        const sig = await fetchSigs();
        state.lastCheck = new Date();
        if (seq !== state.saveSeq || state.pendingSaves > 0) return; // 期间本机保存过，作废

        // 聊天
        if (sig.key !== state.chatKey) {
            state.chatKey = sig.key; state.chatSig = sig.chat; state.pendingChatUpdate = false;
        } else if (sig.chat !== null && state.chatSig !== null && sig.chat !== state.chatSig) {
            const busy = isBusy();
            if (!s.autoReloadChat) {
                if (!state.pendingChatUpdate) {
                    addLog('其他设备更新了当前聊天（自动刷新已关闭）');
                    if (s.showToast) toastr.info('其他设备更新了当前聊天，点「立即同步」或刷新查看', '局域网同步');
                }
                state.pendingChatUpdate = true;
                if (manual) await doReloadChat(sig.chat);
            } else if (busy) {
                if (!state.pendingChatUpdate) addLog(`检测到聊天更新，${busy}，稍后同步`);
                state.pendingChatUpdate = true;
            } else {
                await doReloadChat(sig.chat);
            }
        } else if (manual) {
            addLog('当前聊天已是最新');
        }

        // 设置
        if (s.checkSettings && sig.settings && state.settingsSig && sig.settings !== state.settingsSig && !state.settingsNotified) {
            state.settingsNotified = true;
            addLog('其他设备修改了设置/扩展配置');
            const t = toastr.warning('其他设备修改了设置。点此刷新页面载入最新设置，否则本机下次保存会覆盖对方的改动。', '局域网同步', { timeOut: 0, extendedTimeOut: 0, closeButton: true, tapToDismiss: false });
            t?.on?.('click', () => location.reload());
        }
    } catch (e) {
        setStatus('err', '连接失败：' + (e?.message || e));
        if (manual) toastr.error('无法连接酒馆服务', '局域网同步');
        return;
    } finally {
        state.checking = false;
    }
    refreshStatus();
}

async function doReloadChat(newSig) {
    await ctx().reloadCurrentChat();
    state.chatSig = newSig;
    state.pendingChatUpdate = false;
    addLog('已同步来自其他设备的聊天更新');
    if (settings().showToast) toastr.success('已同步来自其他设备的聊天更新', '局域网同步', { timeOut: 2000 });
}

function restartTimer() {
    clearInterval(state.timer);
    const s = settings();
    if (!s.enabled) return refreshStatus();
    const sec = Math.min(Math.max(Number(s.interval) || 15, 3), 600);
    state.timer = setInterval(() => { if (!document.hidden) check(); }, sec * 1000);
    refreshStatus();
}

// ---------- 拦截本机保存，更新基线 ----------
const origFetch = window.fetch.bind(window);
window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input?.url || '');
    const isChatSave = /\/api\/chats\/(group\/)?save\b/.test(url);
    const isSettingsSave = /\/api\/settings\/save\b/.test(url);
    if (!isChatSave && !isSettingsSave) return origFetch(input, init);
    state.pendingSaves++; state.saveSeq++;
    try {
        const res = await origFetch(input, init);
        if (res.ok) setTimeout(() => refreshBaseline(isChatSave ? 'chat' : 'settings'), 300);
        return res;
    } finally {
        state.pendingSaves--; state.lastSaveAt = Date.now();
    }
};

// ---------- 设置面板 ----------
function buildPanel() {
    const s = settings();
    const html = `
<div class="lan-sync-panel">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>局域网同步 LAN Sync</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="lan-sync-status"><span id="lan_sync_dot" class="lan-sync-dot"></span><span id="lan_sync_status_text">初始化中…</span></div>
      <div class="lan-sync-row"><label><input type="checkbox" id="lan_sync_enabled"> 启用同步</label></div>
      <div class="lan-sync-row"><label><input type="checkbox" id="lan_sync_auto"> 自动刷新当前聊天</label></div>
      <div class="lan-sync-row"><label><input type="checkbox" id="lan_sync_settings"> 设置被其他设备修改时提醒</label></div>
      <div class="lan-sync-row"><label><input type="checkbox" id="lan_sync_toast"> 显示同步弹窗提示</label></div>
      <div class="lan-sync-row">检查间隔 <input type="number" id="lan_sync_interval" class="text_pole" min="3" max="600"> 秒</div>
      <div class="lan-sync-buttons">
        <div id="lan_sync_now" class="menu_button"><i class="fa-solid fa-rotate"></i> 立即同步</div>
        <div id="lan_sync_reload" class="menu_button"><i class="fa-solid fa-arrows-rotate"></i> 刷新整页</div>
      </div>
      <div class="lan-sync-hint">切回页面时会立即检查一次；生成或编辑消息时不会自动刷新。</div>
      <b style="font-size:.85em">同步记录</b>
      <div id="lan_sync_log" class="lan-sync-log"></div>
    </div>
  </div>
</div>`;
    $('#extensions_settings2').append(html);
    $('#lan_sync_enabled').prop('checked', s.enabled).on('change', function () { s.enabled = this.checked; save(); restartTimer(); if (s.enabled) check(); });
    $('#lan_sync_auto').prop('checked', s.autoReloadChat).on('change', function () { s.autoReloadChat = this.checked; save(); });
    $('#lan_sync_settings').prop('checked', s.checkSettings).on('change', function () { s.checkSettings = this.checked; save(); });
    $('#lan_sync_toast').prop('checked', s.showToast).on('change', function () { s.showToast = this.checked; save(); });
    $('#lan_sync_interval').val(s.interval).on('change', function () { s.interval = Math.min(Math.max(Number(this.value) || 15, 3), 600); this.value = s.interval; save(); restartTimer(); });
    $('#lan_sync_now').on('click', () => check(true));
    $('#lan_sync_reload').on('click', () => location.reload());
}

function save() { ctx().saveSettingsDebounced(); }

// ---------- 启动 ----------
jQuery(async () => {
    buildPanel();
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.GENERATION_STARTED, () => { state.generating = true; });
    const done = () => { state.generating = false; if (state.pendingChatUpdate) setTimeout(() => check(), 1500); };
    eventSource.on(eventTypes.GENERATION_ENDED, done);
    if (eventTypes.GENERATION_STOPPED) eventSource.on(eventTypes.GENERATION_STOPPED, done);
    eventSource.on(eventTypes.CHAT_CHANGED, () => setTimeout(() => refreshBaseline('chat'), 500));
    $(document).on('focusout', '#curEditTextarea', () => { if (state.pendingChatUpdate) setTimeout(() => check(), 1500); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    window.addEventListener('focus', () => check());
    await refreshBaseline('all');
    addLog(state.pluginOk ? '已连接服务端组件' : '服务端组件未加载，使用兼容模式');
    restartTimer();
});
