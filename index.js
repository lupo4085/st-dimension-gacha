import {
    DEFAULT_SETTINGS, DEFAULT_RULES, normalizeSettings,
    computeState, buildStatePrompt, stripTags, hasTags,
    fmtTime, refreshText, remainingText,
} from './core.js';

const MODULE = 'dimension_gacha';
const PROMPT_KEY = 'DIMENSION_GACHA';
const LOG = '[脑海抽卡系统]';
const CARD_KEY = 'dimension_gacha'; // 角色卡 data.extensions 中的绑定标记，随卡导出

let current = { state: null, warnings: [], lastPanelIndex: -1 };
let panelOpen = false;
let lastAutoOpened = -1;

const ctx = () => SillyTavern.getContext();

function settings() {
    // 原地补齐缺省值，保证始终返回同一个对象（设置页绑定的引用不会失效）
    const all = ctx().extensionSettings;
    if (!all[MODULE] || typeof all[MODULE] !== 'object') all[MODULE] = {};
    const s = all[MODULE];
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) if (!(k in s)) s[k] = v;
    return s;
}

function save() {
    ctx().saveSettingsDebounced();
}

// ───────────────── 生效判断 ─────────────────

// 当前聊天涉及的角色：单人聊天是当前角色，群聊是全部成员
function chatCharacters() {
    const c = ctx();
    if (c.groupId != null && c.groupId !== '') {
        const g = (c.groups || []).find(x => String(x.id) === String(c.groupId));
        return (g?.members || []).map(av => (c.characters || []).find(ch => ch.avatar === av)).filter(Boolean);
    }
    const ch = c.characterId != null ? c.characters?.[c.characterId] : null;
    return ch ? [ch] : [];
}

function isBound(ch) {
    return !!ch?.data?.extensions?.[CARD_KEY]?.bound;
}

// 插件在当前聊天中是否生效
function isActive() {
    const s = settings();
    if (!s.enabled) return false;
    if (s.scope === 'all') return chatCharacters().length > 0;
    return chatCharacters().some(isBound);
}

function inactiveReason() {
    const s = settings();
    if (!s.enabled) return '脑海抽卡系统未启用（扩展设置中勾选「启用」）';
    if (!chatCharacters().length) return '请先打开一个角色聊天';
    return '当前角色卡未绑定脑海抽卡系统（扩展设置中点「绑定到当前角色卡」，或把生效范围改为「所有角色」）';
}

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// ───────────────── 状态计算与注入 ─────────────────

function recompute() {
    const s = settings();
    const c = ctx();
    current = computeState(c.chat || [], s);
    if (current.warnings.length) console.warn(LOG, current.warnings);

    const types = c.extension_prompt_types || { IN_CHAT: 1 };
    const roles = c.extension_prompt_roles || { SYSTEM: 0 };
    const active = isActive();
    if (!active) {
        c.setExtensionPrompt(PROMPT_KEY, '', types.IN_CHAT, 0);
    } else {
        let text = (s.rulesPrompt || DEFAULT_RULES) + '\n\n' + buildStatePrompt(current.state, s);
        if (typeof c.substituteParams === 'function') text = c.substituteParams(text);
        c.setExtensionPrompt(PROMPT_KEY, text, types.IN_CHAT, normalizeSettings(s).injectDepth, false, roles.SYSTEM);
    }
    if (panelOpen && !active) closePanel();
    if (panelOpen) renderPanel();
    updateBallBadge();
    updateSettingsInfo();
    updateBindUI();
    updateMenuButton();
    layoutBall();
}

// ───────────────── 隐藏聊天中的数据标签 ─────────────────

function hideTagsIn(id) {
    const s = settings();
    if (!s.hideTags || !isActive()) return; // 未生效时不改动聊天显示
    const c = ctx();
    const msg = c.chat?.[id];
    if (!msg || !hasTags(msg.mes)) return;
    const mesEl = document.querySelector(`#chat .mes[mesid="${id}"]`);
    if (!mesEl || mesEl.querySelector('.edit_textarea')) return; // 编辑中不动
    const textEl = mesEl.querySelector('.mes_text');
    if (!textEl || typeof c.messageFormatting !== 'function') return;
    textEl.innerHTML = c.messageFormatting(stripTags(msg.mes), msg.name, msg.is_system, msg.is_user, Number(id));
}

function hideAllTags() {
    document.querySelectorAll('#chat .mes[mesid]').forEach(el => hideTagsIn(Number(el.getAttribute('mesid'))));
}

// ───────────────── 面板 ─────────────────

const RULES_HTML = `
<ul class="dg-rule-list">
  <li><strong>自愿原则：</strong>目标生灵降临前将浮现跨界契约，须由本人自主确认方可传送降临。</li>
  <li><strong>停留期限制：</strong>单次降临默认享有7天停留期，期满自动遣返；仅在获得召唤师授权且契约者同意时可延期或永居。</li>
  <li><strong>灵魂温养：</strong>现代都市主位面具备灵魂滋养特性，契约者在留期间灵魂将持续获得缓慢修复。</li>
  <li><strong>双向传送门：</strong>召唤师掌控通道开关权限；召唤师若欲前往异界，须事先征得对应契约者许可。</li>
</ul>`;

function ensurePanel() {
    if (document.getElementById('dg-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'dg-overlay';
    overlay.innerHTML = `
<div class="dg-wrapper" role="dialog" aria-label="脑海抽卡系统">
  <button class="dg-close" title="关闭">✕</button>
  <div class="dg-top-bar">
    <div class="dg-time" id="dg-time"></div>
    <div class="dg-count" id="dg-count"></div>
  </div>
  <div class="dg-refresh" id="dg-refresh"></div>

  <div class="dg-vortex-stage">
    <div class="dg-vortex-ring"><div class="dg-vortex-core"><span>DIMENSION</span><span>CORE</span></div></div>
  </div>

  <div class="dg-wish-panel">
    <div class="dg-wish-label">
      <span>✦ 许愿锚定模块 (可选)</span>
      <span class="dg-muted">范围: 年龄 / 体型 / 风格</span>
    </div>
    <input type="text" id="dg-wish" class="dg-wish-input" placeholder="输入许愿特征，留空则完全随机抽取...">
    <div class="dg-btn-group">
      <button class="dg-btn dg-btn-summon" id="dg-summon">启动跨界召唤</button>
      <button class="dg-btn dg-btn-lumi" id="dg-lumi">呼唤露米</button>
    </div>
  </div>

  <div class="dg-fold">
    <div class="dg-fold-header" data-fold="dg-roster"><span id="dg-roster-title"></span><span class="dg-fold-icon">▼</span></div>
    <div id="dg-roster" class="dg-fold-content active"></div>
  </div>

  <div class="dg-fold">
    <div class="dg-fold-header" data-fold="dg-rules"><span>❖ 万界契约法则</span><span class="dg-fold-icon">▶</span></div>
    <div id="dg-rules" class="dg-fold-content">${RULES_HTML}</div>
  </div>
</div>`;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', e => { if (e.target === overlay) closePanel(); });
    overlay.querySelector('.dg-close').addEventListener('click', closePanel);
    overlay.querySelectorAll('.dg-fold-header').forEach(h => h.addEventListener('click', () => {
        const el = document.getElementById(h.dataset.fold);
        const open = el.classList.toggle('active');
        h.querySelector('.dg-fold-icon').textContent = open ? '▼' : '▶';
    }));
    overlay.querySelector('#dg-summon').addEventListener('click', () => {
        if (!current.state || current.state.charges <= 0) return;
        const wish = overlay.querySelector('#dg-wish').value.trim();
        overlay.querySelector('#dg-wish').value = '';
        sendAsUser(wish
            ? `*在脑海中向系统许愿锚定特征：“${wish}”，随后启动跨界召唤。*`
            : '*不附加特定许愿条件，直接点击星璇核心启动跨界召唤。*');
    });
    overlay.querySelector('#dg-lumi').addEventListener('click', () => {
        sendAsUser('*在意识中呼唤系统精灵露米出来，咨询关于抽卡与许愿的细节。*');
    });
    overlay.querySelector('#dg-roster').addEventListener('click', e => {
        const card = e.target.closest('.dg-card');
        if (card) flipCard(card);
    });
}

function flipCard(card) {
    const inner = card.querySelector('.dg-card-inner');
    const front = card.querySelector('.dg-front');
    const back = card.querySelector('.dg-back');
    const flipped = card.classList.toggle('flipped');
    // 两面高度不同：按当前朝向的那一面调整容器高度
    inner.style.height = (flipped ? back.offsetHeight : front.offsetHeight) + 'px';
}

function renderPanel() {
    ensurePanel();
    const st = current.state;
    document.getElementById('dg-time').textContent = fmtTime(st.now);
    document.getElementById('dg-count').textContent = `可用召唤: ${st.charges}`;
    document.getElementById('dg-refresh').textContent = `下次刷新倒计时: ${refreshText(st)}`;

    const summon = document.getElementById('dg-summon');
    summon.disabled = st.charges <= 0;
    summon.textContent = st.charges > 0 ? '启动跨界召唤' : '召唤次数不足';

    document.getElementById('dg-roster-title').textContent = `❖ 契约名录 (${st.roster.length})`;
    const roster = document.getElementById('dg-roster');
    if (!st.roster.length) {
        roster.innerHTML = '<div class="dg-empty">当前暂无缔结契约的跨界生灵</div>';
        return;
    }
    const flippedNames = new Set([...roster.querySelectorAll('.dg-card.flipped')].map(el => el.dataset.name));
    roster.innerHTML = st.roster.map(c => `
<div class="dg-card${c.status === '已返回' ? ' dg-returned' : ''}${flippedNames.has(c.name) ? ' flipped' : ''}" data-name="${esc(c.name)}">
  <div class="dg-card-inner">
    <div class="dg-face dg-front">
      <span class="dg-name">${esc(c.name)}</span>
      <span class="dg-status">${esc(c.status)}</span>
    </div>
    <div class="dg-face dg-back">
      <div class="dg-back-name">${esc(c.name)}</div>
      <dl>
        <dt>身世背景</dt><dd>${esc(c.background)}</dd>
        <dt>原生世界观</dt><dd>${esc(c.world)}</dd>
        <dt>契约原因</dt><dd>${esc(c.reason)}</dd>
        <dt>剩余停留时间</dt><dd>${esc(remainingText(c, st.now))}</dd>
      </dl>
    </div>
  </div>
</div>`).join('');
    roster.querySelectorAll('.dg-card').forEach(card => {
        const face = card.querySelector(card.classList.contains('flipped') ? '.dg-back' : '.dg-front');
        card.querySelector('.dg-card-inner').style.height = face.offsetHeight + 'px';
    });
}

function openPanel() {
    if (!isActive()) {
        globalThis.toastr?.info(inactiveReason(), '脑海抽卡系统');
        return;
    }
    // 收起手机键盘：酒馆在手机上会随键盘缩小页面，键盘开着时打开面板只有半屏空间
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
    if (!current.state) recompute();
    ensurePanel();
    panelOpen = true;
    const overlay = document.getElementById('dg-overlay');
    overlay.classList.add('open');
    fitOverlay();
    overlay.scrollTop = 0;
    renderPanel();
    requestAnimationFrame(fitOverlay);
    layoutBall();
}

// 让遮罩层精确覆盖手机的可见区域。
// 酒馆给 <html> 加了 transform，固定定位会随页面滚动偏移；键盘弹出时页面也会缩放或滚动。
// 这里先放到 0，再按实测偏差修正，不依赖具体是哪种原因。
function fitOverlay() {
    const o = document.getElementById('dg-overlay');
    if (!o || !panelOpen) return;
    const vv = window.visualViewport;
    o.style.bottom = 'auto';
    o.style.height = (vv ? vv.height : window.innerHeight) + 'px';
    o.style.top = '0px';
    const shift = (vv ? vv.offsetTop : 0) - o.getBoundingClientRect().top;
    if (Math.abs(shift) > 0.5) o.style.top = shift + 'px';
}

function closePanel() {
    panelOpen = false;
    document.getElementById('dg-overlay')?.classList.remove('open');
    layoutBall();
}

function sendAsUser(text) {
    const ta = document.getElementById('send_textarea');
    const btn = document.getElementById('send_but');
    if (!ta || !btn) return;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    closePanel();
    btn.click();
}

// ───────────────── 悬浮球 ─────────────────

const BALL = 48;
const EDGE = 6;

function ensureBall() {
    let ball = document.getElementById('dg-ball');
    if (ball) return ball;
    ball = document.createElement('div');
    ball.id = 'dg-ball';
    ball.title = '脑海抽卡系统';
    ball.innerHTML = '<div class="dg-ball-ring"></div><div class="dg-ball-core">✦</div><div class="dg-ball-badge"></div>';
    document.body.appendChild(ball);

    let start = null; // {x, y, left, top}
    let dragging = false;
    ball.addEventListener('pointerdown', e => {
        if (e.button !== undefined && e.button !== 0) return;
        const r = ball.getBoundingClientRect();
        start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
        dragging = false;
        ball.setPointerCapture?.(e.pointerId);
    });
    ball.addEventListener('pointermove', e => {
        if (!start) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!dragging && Math.hypot(dx, dy) < 6) return;
        dragging = true;
        ball.classList.add('dragging');
        placeBall(start.left + dx, start.top + dy);
    });
    const end = e => {
        if (!start) return;
        ball.releasePointerCapture?.(e.pointerId);
        start = null;
        if (!dragging) { openPanel(); return; }
        dragging = false;
        ball.classList.remove('dragging');
        // 吸附到最近的左右边缘，并按屏幕比例记住高度（横竖屏切换也不会跑丢）
        const r = ball.getBoundingClientRect();
        const { w, h } = viewSize();
        const s = settings();
        s.ballPos = {
            side: r.left + BALL / 2 < w / 2 ? 'left' : 'right',
            yr: Math.min(1, Math.max(0, (r.top - EDGE) / Math.max(1, h - BALL - EDGE * 2))),
        };
        save();
        layoutBall();
    };
    ball.addEventListener('pointerup', end);
    ball.addEventListener('pointercancel', end);
    return ball;
}

function viewSize() {
    const vv = window.visualViewport;
    return { w: vv ? vv.width : window.innerWidth, h: vv ? vv.height : window.innerHeight, ox: vv ? vv.offsetLeft : 0, oy: vv ? vv.offsetTop : 0 };
}

// 把球放到可见区域内的 (x, y)；与面板一样实测修正 html transform 带来的偏移
function placeBall(x, y) {
    const ball = document.getElementById('dg-ball');
    if (!ball) return;
    const { w, h, ox, oy } = viewSize();
    x = Math.min(Math.max(x, EDGE), w - BALL - EDGE) + ox;
    y = Math.min(Math.max(y, EDGE), h - BALL - EDGE) + oy;
    ball.style.left = '0px';
    ball.style.top = '0px';
    const r = ball.getBoundingClientRect();
    ball.style.left = (x - r.left) + 'px';
    ball.style.top = (y - r.top) + 'px';
}

function layoutBall() {
    const s = settings();
    const ball = document.getElementById('dg-ball');
    if (ball?.classList.contains('dragging')) return; // 拖动中不重新定位
    if (!s.showBall || panelOpen || !isActive()) { ball?.classList.add('hidden'); return; }
    ensureBall().classList.remove('hidden');
    const pos = s.ballPos || { side: 'right', yr: 0.35 };
    const { w, h } = viewSize();
    placeBall(pos.side === 'left' ? EDGE : w - BALL - EDGE, EDGE + pos.yr * (h - BALL - EDGE * 2));
    updateBallBadge();
}

function updateBallBadge() {
    const badge = document.querySelector('#dg-ball .dg-ball-badge');
    if (!badge || !current.state) return;
    badge.textContent = current.state.charges;
    badge.classList.toggle('empty', current.state.charges <= 0);
}

// ───────────────── 设置页 ─────────────────

function buildSettingsUI() {
    const s = settings();
    const html = `
<div class="dg-settings">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>脑海抽卡系统</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <label class="checkbox_label"><input type="checkbox" id="dg-set-enabled"> 启用（总开关：关闭后悬浮球、菜单入口和注入全部停用）</label>
      <div class="dg-set-row">
        <label>生效范围
          <select id="dg-set-scope" class="text_pole">
            <option value="bound">仅绑定的角色卡</option>
            <option value="all">所有角色</option>
          </select>
        </label>
      </div>
      <div class="dg-set-row dg-bind-row">
        <span id="dg-bind-status"></span>
        <div class="menu_button" id="dg-bind-btn"></div>
      </div>
      <label class="checkbox_label"><input type="checkbox" id="dg-set-autoopen"> AI 输出 &lt;sys_panel/&gt; 时自动弹出面板</label>
      <label class="checkbox_label"><input type="checkbox" id="dg-set-ball"> 显示悬浮球（可拖动，点击打开面板）</label>
      <label class="checkbox_label"><input type="checkbox" id="dg-set-hide"> 在聊天中隐藏数据标签</label>
      <div class="dg-set-row">
        <label>召唤上限 <input type="number" min="1" id="dg-set-max" class="text_pole"></label>
        <label>刷新周期(天) <input type="number" min="1" id="dg-set-cycle" class="text_pole"></label>
        <label>默认停留(天) <input type="number" min="1" id="dg-set-stay" class="text_pole"></label>
        <label>注入深度 <input type="number" min="0" id="dg-set-depth" class="text_pole"></label>
      </div>
      <label>规则提示词（留空使用默认）</label>
      <textarea id="dg-set-rules" class="text_pole" rows="8"></textarea>
      <div class="dg-set-row">
        <div class="menu_button" id="dg-set-fill">填入默认规则</div>
        <div class="menu_button" id="dg-set-open">打开面板</div>
        <div class="menu_button" id="dg-set-ballreset">悬浮球归位</div>
      </div>
      <small id="dg-set-info"></small>
    </div>
  </div>
</div>`;
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    host.insertAdjacentHTML('beforeend', html);

    const bind = (id, key, type) => {
        const el = document.getElementById(id);
        if (type === 'check') el.checked = !!s[key]; else el.value = s[key];
        el.addEventListener(type === 'check' ? 'change' : 'input', () => {
            s[key] = type === 'check' ? el.checked : type === 'num' ? Math.max(0, Number(el.value) || 0) : el.value;
            save();
            recompute();
            if (key === 'hideTags' && s.hideTags) hideAllTags();
        });
    };
    bind('dg-set-enabled', 'enabled', 'check');
    bind('dg-set-autoopen', 'autoOpen', 'check');
    bind('dg-set-hide', 'hideTags', 'check');
    bind('dg-set-ball', 'showBall', 'check');
    bind('dg-set-max', 'maxCharges', 'num');
    bind('dg-set-cycle', 'cycleDays', 'num');
    bind('dg-set-stay', 'stayDays', 'num');
    bind('dg-set-depth', 'injectDepth', 'num');
    bind('dg-set-rules', 'rulesPrompt', 'text');
    bind('dg-set-scope', 'scope', 'text');
    document.getElementById('dg-set-scope').addEventListener('change', e => e.target.dispatchEvent(new Event('input')));
    document.getElementById('dg-bind-btn').addEventListener('click', toggleBind);
    document.getElementById('dg-set-fill').addEventListener('click', () => {
        const ta = document.getElementById('dg-set-rules');
        ta.value = DEFAULT_RULES;
        ta.dispatchEvent(new Event('input'));
    });
    document.getElementById('dg-set-open').addEventListener('click', openPanel);
    document.getElementById('dg-set-ballreset').addEventListener('click', () => { s.ballPos = null; save(); layoutBall(); });
}

async function toggleBind() {
    const c = ctx();
    const btn = document.getElementById('dg-bind-btn');
    if (btn?.classList.contains('disabled')) return;
    if (typeof c.writeExtensionField !== 'function') {
        globalThis.toastr?.error('当前酒馆版本不支持写入角色卡，请更新酒馆', '脑海抽卡系统');
        return;
    }
    const ch = c.characters?.[c.characterId];
    if (!ch) return;
    const bound = isBound(ch);
    try {
        await c.writeExtensionField(c.characterId, CARD_KEY, bound ? (c.constants?.unset ?? { bound: false }) : { bound: true, version: 1 });
        globalThis.toastr?.success(bound ? `已解除与「${ch.name}」的绑定` : `已绑定到「${ch.name}」，导出角色卡时会一并带上`, '脑海抽卡系统');
    } catch (err) {
        console.error(LOG, err);
        globalThis.toastr?.error('写入角色卡失败：' + (err?.message || err), '脑海抽卡系统');
    }
    recompute();
    setTimeout(hideAllTags, 0);
}

function updateBindUI() {
    const status = document.getElementById('dg-bind-status');
    const btn = document.getElementById('dg-bind-btn');
    if (!status || !btn) return;
    const c = ctx();
    const inGroup = c.groupId != null && c.groupId !== '';
    const ch = !inGroup && c.characterId != null ? c.characters?.[c.characterId] : null;
    btn.classList.remove('disabled');
    if (inGroup) {
        const names = chatCharacters().filter(isBound).map(x => x.name);
        status.textContent = names.length ? `群聊：已绑定成员 ${names.join('、')}` : '群聊：没有已绑定的成员（请在单人聊天中绑定）';
        btn.textContent = '绑定到当前角色卡';
        btn.classList.add('disabled');
    } else if (!ch) {
        status.textContent = '当前没有打开角色';
        btn.textContent = '绑定到当前角色卡';
        btn.classList.add('disabled');
    } else {
        const b = isBound(ch);
        status.textContent = `当前角色：${ch.name}（${b ? '已绑定' : '未绑定'}）`;
        btn.textContent = b ? '解除绑定' : '绑定到当前角色卡';
    }
    const scope = document.getElementById('dg-set-scope');
    if (scope && scope.value !== settings().scope) scope.value = settings().scope;
}

function updateMenuButton() {
    const item = document.getElementById('dg-menu-item');
    if (item) item.style.display = isActive() ? '' : 'none';
}

function updateSettingsInfo() {
    const el = document.getElementById('dg-set-info');
    if (!el) return;
    el.textContent = current.warnings.length
        ? `解析提示（${current.warnings.length}）：${current.warnings.slice(-3).join('；')}`
        : '解析正常';
}

// ───────────────── 入口 ─────────────────

function addMenuButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    const item = document.createElement('div');
    item.id = 'dg-menu-item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-hurricane extensionsMenuExtensionButton"></div>脑海抽卡系统';
    item.addEventListener('click', openPanel);
    menu.appendChild(item);
}

function registerCommand() {
    const c = ctx();
    const help = '打开脑海抽卡系统面板';
    const cb = () => { openPanel(); return ''; };
    if (c.SlashCommandParser && c.SlashCommand) {
        c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({ name: 'gacha', callback: cb, helpString: help }));
    } else if (typeof c.registerSlashCommand === 'function') {
        c.registerSlashCommand('gacha', cb, [], help, true, true);
    }
}

jQuery(() => {
    const c = ctx();
    const ev = c.eventTypes || c.event_types;
    const on = (name, fn) => { if (name) c.eventSource.on(name, fn); };

    buildSettingsUI();
    addMenuButton();
    registerCommand();

    on(ev.CHAT_CHANGED, async () => {
        lastAutoOpened = -1;
        closePanel();
        recompute();
        // 角色懒加载时群成员的卡片数据可能还没完整读入，读完后再判断一次绑定
        const cc = ctx();
        if (cc.groupId != null && cc.groupId !== '' && typeof cc.unshallowGroupMembers === 'function') {
            try { await cc.unshallowGroupMembers(cc.groupId); recompute(); } catch (e) { console.warn(LOG, e); }
        }
        setTimeout(hideAllTags, 0);
    });
    for (const name of [ev.CHARACTER_EDITED, ev.GROUP_UPDATED]) on(name, () => { recompute(); setTimeout(hideAllTags, 0); });
    on(ev.MESSAGE_RECEIVED, () => {
        recompute();
        const s = settings();
        const last = (ctx().chat?.length ?? 0) - 1;
        if (isActive() && s.autoOpen && current.lastPanelIndex === last && last !== lastAutoOpened) {
            lastAutoOpened = last;
            openPanel();
        }
    });
    for (const name of [ev.MESSAGE_DELETED, ev.MESSAGE_SWIPED, ev.MESSAGE_EDITED, ev.MESSAGE_UPDATED, ev.GENERATION_STARTED]) {
        on(name, recompute);
    }
    on(ev.CHARACTER_MESSAGE_RENDERED, id => hideTagsIn(Number(id)));
    on(ev.MESSAGE_UPDATED, id => setTimeout(() => hideTagsIn(Number(id)), 0));
    on(ev.MESSAGE_EDITED, id => setTimeout(() => hideTagsIn(Number(id)), 0));
    on(ev.MESSAGE_SWIPED, id => setTimeout(() => hideTagsIn(Number(id)), 0));
    on(ev.MORE_MESSAGES_LOADED, () => setTimeout(hideAllTags, 0));

    document.addEventListener('keydown', e => { if (e.key === 'Escape' && panelOpen) closePanel(); });
    const relayout = () => { fitOverlay(); layoutBall(); };
    window.visualViewport?.addEventListener('resize', relayout);
    window.visualViewport?.addEventListener('scroll', relayout);
    window.addEventListener('resize', relayout);

    recompute();
    console.log(LOG, '已加载');
});
