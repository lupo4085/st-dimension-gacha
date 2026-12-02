// 纯逻辑模块：不依赖酒馆，可单独测试。
// 状态不单独存储，而是每次从聊天记录"重放"计算，
// 因此重新生成(swipe)、删楼、编辑消息后状态会自动正确回退。

export const DAY = 86400000;

export const DEFAULT_SETTINGS = {
    enabled: true,
    scope: 'bound',     // 生效范围：'bound' 仅绑定的角色卡 / 'all' 所有角色
    maxCharges: 1,      // 召唤次数上限（不累积）
    cycleDays: 7,       // 刷新周期
    stayDays: 7,        // 默认停留天数
    autoOpen: true,     // AI 输出 <sys_panel/> 时自动弹出面板
    hideTags: true,     // 在聊天显示中隐藏数据标签
    showBall: true,     // 显示悬浮球
    ballPos: null,      // 悬浮球位置 {side:'left'|'right', yr: 0~1}
    injectDepth: 1,     // 状态注入深度
    rulesPrompt: '',    // 为空时使用 DEFAULT_RULES
};

export const DEFAULT_RULES = `【脑海抽卡系统规则】
- 该系统是{{user}}脑海意识空间内的专属全息科技界面，仅{{user}}可见，其他角色无法感知。平时保持静默，不主动播报或弹窗，仅在{{user}}主动查看、抽卡或呼唤系统精灵时显现。
- 系统精灵名为露米，仅在{{user}}主动呼唤时回应。
- 抽卡召唤来自其他世界的角色。角色必须自主知情并确认契约，方可降临；拒绝则召唤失败，不消耗次数。
- 抽中角色的性格、外貌、背景、能力和行为须符合其原生世界观及个人设定，不得为迎合{{user}}而改变。
- 单次降临默认停留7天，期满自动遣返；{{user}}可授权延期或永久居留，但必须尊重契约者本人意愿。
- 主位面具有灵魂滋养特性，契约者停留期间灵魂缓慢修复。传送门由{{user}}掌控；反向前往异界须征得契约者同意。
- 召唤次数为0时无法召唤。次数、刷新时间、剩余停留时间均由系统自动计算，以下方【当前状态】为准。

【输出格式（必须遵守）】
1. 每次回复的最末尾输出剧情中主位面的当前时间：<sys_time>YYYY-MM-DD HH:mm</sys_time>
2. 有角色确认契约并降临时，输出：
<gacha_contract>
姓名：
身世背景：
原生世界观：
契约原因：
停留期限：7天
</gacha_contract>
3. 已有契约者资料变化时：<gacha_update name="姓名">字段：新值</gacha_update>
   可用字段：身世背景、原生世界观、契约原因、停留期限（如“延长7天”“永居”“至2025-09-20 18:00”）、状态（停留中/已返回）
4. 契约解除时：<gacha_release name="姓名"/>
5. {{user}}主动查看系统面板时：<sys_panel/>
不知道的信息写“未知”，不得编造。`;

const FIELD_MAP = {
    '姓名': 'name',
    '身世背景': 'background',
    '原生世界观': 'world',
    '契约原因': 'reason',
    '停留期限': 'stay',
    '剩余停留时间': 'stay',
    '状态': 'status',
};

// 匹配所有数据标签（用于解析和隐藏）
export const TAG_RE = /<sys_time>([\s\S]*?)<\/sys_time>|<gacha_contract>([\s\S]*?)<\/gacha_contract>|<gacha_update\s+name\s*=\s*["“']?([^"”'>]+?)["”']?\s*>([\s\S]*?)<\/gacha_update>|<gacha_release\s+name\s*=\s*["“']?([^"”'>/]+?)["”']?\s*\/?>(?:\s*<\/gacha_release>)?|<sys_panel\s*\/?>(?:\s*<\/sys_panel>)?/g;
const TAG_TEST = /<(sys_time|gacha_contract|gacha_update|gacha_release|sys_panel)\b/;

export function hasTags(text) {
    return TAG_TEST.test(String(text ?? ''));
}

export function stripTags(text) {
    return String(text ?? '').replace(TAG_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

// "2025-09-01 18:42" / "2025年9月1日 18:42" → 毫秒（按 UTC 处理，避免时区和夏令时干扰）
export function parseTime(s) {
    const m = String(s ?? '').match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2})\s*[:：时]\s*(\d{1,2}))?/);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
}

export function fmtTime(t) {
    if (t == null) return '未同步';
    const d = new Date(t);
    const p = n => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function fmtDuration(ms) {
    if (ms <= 0) return '0分';
    const d = Math.floor(ms / DAY);
    const h = Math.floor((ms % DAY) / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    return `${d}天 ${h}小时 ${m}分`;
}

// 解析 "字段：值" 块，值可以跨多行
export function parseFields(body) {
    const out = {};
    let cur = null;
    for (const raw of String(body ?? '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const m = line.match(/^[-*•]?\s*([^:：]{1,8})\s*[:：]\s*(.*)$/);
        if (m && FIELD_MAP[m[1].trim()]) {
            cur = FIELD_MAP[m[1].trim()];
            out[cur] = m[2].trim();
        } else if (cur) {
            out[cur] = (out[cur] ? out[cur] + '\n' : '') + line;
        }
    }
    return out;
}

function clean(v) {
    const s = String(v ?? '').trim();
    return s ? s : '暂无记录';
}

// 解析停留期限：返回 {permanent, departAt}；departAt 为 null 表示未知
export function parseStay(str, now, currentDepart, defaultDays) {
    const s = String(str ?? '').trim();
    if (/永/.test(s)) return { permanent: true, departAt: null };
    const abs = parseTime(s);
    if (abs != null) return { permanent: false, departAt: abs };
    const n = s.match(/(\d+(?:\.\d+)?)\s*天/);
    if (n) {
        const days = parseFloat(n[1]);
        if (/延|加|续/.test(s) && currentDepart != null) return { permanent: false, departAt: currentDepart + days * DAY };
        return { permanent: false, departAt: now != null ? now + days * DAY : null };
    }
    return { permanent: false, departAt: now != null ? now + defaultDays * DAY : null };
}

export function initialState(settings) {
    return {
        now: null,
        nextRefresh: null,
        charges: settings.maxCharges,
        roster: [],
    };
}

// 设置值兜底：防止 0、负数或非数字导致死循环或异常
export function normalizeSettings(s) {
    const n = (v, d, min) => { const x = Number(v); return Number.isFinite(x) && x >= min ? x : d; };
    return {
        ...s,
        maxCharges: Math.floor(n(s.maxCharges, DEFAULT_SETTINGS.maxCharges, 1)),
        cycleDays: n(s.cycleDays, DEFAULT_SETTINGS.cycleDays, 0.01),
        stayDays: n(s.stayDays, DEFAULT_SETTINGS.stayDays, 0.01),
        injectDepth: Math.floor(n(s.injectDepth, DEFAULT_SETTINGS.injectDepth, 0)),
    };
}

function applyTime(state, t, settings) {
    if (t == null) return;
    const cycle = settings.cycleDays * DAY;
    if (state.nextRefresh == null) state.nextRefresh = t + cycle;
    if (state.now != null && t < state.now) {
        // 时间倒退（回忆、写错等）：只更新显示，不触发刷新
        state.now = t;
        return;
    }
    if (t >= state.nextRefresh) {
        state.charges = settings.maxCharges; // 不累积：直接回满到上限
        const passed = Math.floor((t - state.nextRefresh) / cycle) + 1;
        state.nextRefresh += passed * cycle;
    }
    state.now = t;
    for (const c of state.roster) {
        if (c.status === '停留中' && !c.permanent && c.departAt != null && t >= c.departAt) {
            c.status = '已返回';
        }
    }
}

function findChar(state, name) {
    const n = String(name ?? '').trim();
    return state.roster.find(c => c.name === n);
}

// 重放整段聊天，返回最终状态
export function computeState(messages, rawSettings) {
    const settings = normalizeSettings(rawSettings);
    const state = initialState(settings);
    const warnings = [];
    let lastPanelIndex = -1;

    messages.forEach((msg, idx) => {
        // 注意：被 /hide 隐藏的消息也是 is_system，仍需解析，否则隐藏旧楼层会丢失名录
        if (!msg || msg.is_user) return;
        const text = String(msg.mes ?? '');
        if (!hasTags(text)) return;

        const events = [];
        let latestTime = null;
        TAG_RE.lastIndex = 0;
        let m;
        while ((m = TAG_RE.exec(text)) !== null) {
            if (m[1] !== undefined) {
                const t = parseTime(m[1]);
                if (t != null) latestTime = t;
                else warnings.push(`#${idx} 无法识别的时间：${m[1]}`);
            } else if (m[2] !== undefined) events.push({ type: 'contract', body: m[2] });
            else if (m[3] !== undefined) events.push({ type: 'update', name: m[3], body: m[4] });
            else if (m[5] !== undefined) events.push({ type: 'release', name: m[5] });
            else events.push({ type: 'panel' });
        }

        // 同一条消息内：先同步时间，再处理事件
        applyTime(state, latestTime, settings);

        for (const ev of events) {
            if (ev.type === 'panel') { lastPanelIndex = idx; continue; }

            if (ev.type === 'contract') {
                const f = parseFields(ev.body);
                if (!f.name) { warnings.push(`#${idx} 契约缺少姓名，已忽略`); continue; }
                const existing = findChar(state, f.name);
                if (existing) {
                    warnings.push(`#${idx} 「${f.name}」已在名录中，按资料更新处理`);
                    updateChar(existing, f, state, settings);
                    continue;
                }
                if (state.charges <= 0) warnings.push(`#${idx} 次数为0时出现了新契约「${f.name}」`);
                state.charges = Math.max(0, state.charges - 1);
                const stay = parseStay(f.stay, state.now, null, settings.stayDays);
                state.roster.push({
                    name: f.name.trim(),
                    background: clean(f.background),
                    world: clean(f.world),
                    reason: clean(f.reason),
                    permanent: stay.permanent,
                    departAt: stay.departAt,
                    status: '停留中',
                    joinedAt: state.now,
                });
                continue;
            }

            const c = findChar(state, ev.name);
            if (!c) { warnings.push(`#${idx} 名录中找不到「${ev.name}」`); continue; }
            if (ev.type === 'update') updateChar(c, parseFields(ev.body), state, settings);
            else if (ev.type === 'release') state.roster = state.roster.filter(x => x !== c);
        }
    });

    return { state, warnings, lastPanelIndex };
}

function updateChar(c, f, state, settings) {
    for (const k of ['background', 'world', 'reason']) if (f[k]) c[k] = clean(f[k]);
    if (f.stay) {
        const stay = parseStay(f.stay, state.now, c.departAt, settings.stayDays);
        c.permanent = stay.permanent;
        c.departAt = stay.departAt;
        if (c.status === '已返回' && (c.permanent || (c.departAt != null && state.now != null && c.departAt > state.now))) {
            c.status = '停留中';
        }
    }
    if (f.status) {
        if (/返回|离开|遣返/.test(f.status)) c.status = '已返回';
        else if (/停留|降临|在/.test(f.status)) {
            if (c.status !== '停留中' && !f.stay && !c.permanent) {
                c.departAt = state.now != null ? state.now + settings.stayDays * DAY : null;
            }
            c.status = '停留中';
        }
    }
}

export function remainingText(c, now) {
    if (c.status === '已返回') return '已返回原生世界（契约仍有效）';
    if (c.permanent) return '永久居留';
    if (c.departAt == null || now == null) return '未知';
    return fmtDuration(c.departAt - now) + `（${fmtTime(c.departAt)} 遣返）`;
}

export function refreshText(state) {
    if (state.now == null || state.nextRefresh == null) return '等待剧情时间同步';
    return `${fmtDuration(state.nextRefresh - state.now)} (${fmtTime(state.nextRefresh)})`;
}

// 注入给 AI 的状态摘要
export function buildStatePrompt(state, rawSettings) {
    const settings = normalizeSettings(rawSettings);
    const lines = [
        '【当前状态（系统自动计算，仅供叙事参考，勿在正文复述）】',
        `主位面时间：${fmtTime(state.now)}`,
        `可用召唤次数：${state.charges}/${settings.maxCharges}`,
        `下次刷新：${refreshText(state)}`,
        `契约名录（${state.roster.length}）：`,
    ];
    if (!state.roster.length) lines.push('（暂无）');
    for (const c of state.roster) {
        lines.push(`- ${c.name}｜${c.status}｜剩余停留：${remainingText(c, state.now)}｜原生世界观：${c.world}｜契约原因：${c.reason}`);
    }
    return lines.join('\n');
}
