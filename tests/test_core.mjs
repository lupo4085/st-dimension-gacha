import assert from 'node:assert/strict';
import * as core from '../core.js';

const S = { ...core.DEFAULT_SETTINGS };
const ai = mes => ({ mes, is_user: false });
const user = mes => ({ mes, is_user: true });

// 1. 初始状态
let r = core.computeState([], S);
assert.equal(r.state.charges, 1);
assert.equal(r.state.now, null);

// 2. 时间同步 + 召唤
const chat = [
    ai('开场。<sys_time>2025-09-01 18:42</sys_time>'),
    user('启动跨界召唤'),
    ai(`星璇转动……
<gacha_contract>
姓名：艾莉西亚
身世背景：北境王国的见习骑士，
家族没落。
原生世界观：剑与魔法
契约原因：寻找失踪的兄长
停留期限：7天
</gacha_contract>
<sys_time>2025-09-01 19:00</sys_time>`),
];
r = core.computeState(chat, S);
assert.equal(r.state.charges, 0);
assert.equal(r.state.roster.length, 1);
const a = r.state.roster[0];
assert.equal(a.name, '艾莉西亚');
assert.equal(a.background, '北境王国的见习骑士，\n家族没落。');
assert.equal(core.fmtTime(a.departAt), '2025-09-08 19:00'); // 时间先于事件同步
assert.equal(core.fmtTime(r.state.nextRefresh), '2025-09-08 18:42');
assert.equal(core.refreshText(r.state), '6天 23小时 42分 (2025-09-08 18:42)');

// 3. 刷新：不累积 + 到期自动返回
chat.push(ai('二十天后<sys_time>2025-09-21 10:00</sys_time>'));
r = core.computeState(chat, S);
assert.equal(r.state.charges, 1);
assert.equal(core.fmtTime(r.state.nextRefresh), '2025-09-22 18:42');
assert.equal(r.state.roster[0].status, '已返回');
assert.equal(core.remainingText(r.state.roster[0], r.state.now), '已返回原生世界（契约仍有效）');

// 4. swipe 回退：去掉最后一条 → 恢复原状
r = core.computeState(chat.slice(0, 3), S);
assert.equal(r.state.charges, 0);
assert.equal(r.state.roster[0].status, '停留中');

// 5. 更新：重新降临 + 延期 + 永居 + 解约
chat.push(ai('<gacha_update name="艾莉西亚">状态：停留中</gacha_update><sys_time>2025-09-21 11:00</sys_time>'));
r = core.computeState(chat, S);
assert.equal(r.state.roster[0].status, '停留中');
assert.equal(core.fmtTime(r.state.roster[0].departAt), '2025-09-28 11:00');
chat.push(ai('<gacha_update name="艾莉西亚">停留期限：延长3天</gacha_update>'));
r = core.computeState(chat, S);
assert.equal(core.fmtTime(r.state.roster[0].departAt), '2025-10-01 11:00');
chat.push(ai('<gacha_update name=“艾莉西亚”>停留期限：永居</gacha_update><sys_panel/>'));
r = core.computeState(chat, S);
assert.equal(core.remainingText(r.state.roster[0], r.state.now), '永久居留');
assert.equal(r.lastPanelIndex, chat.length - 1);
chat.push(ai('<gacha_release name="艾莉西亚"/>'));
r = core.computeState(chat, S);
assert.equal(r.state.roster.length, 0);

// 6. 缺字段 → 暂无记录；重复姓名不覆盖；无次数警告
const c2 = [
    ai('<sys_time>2025年9月1日 08:00</sys_time>'),
    ai('<gacha_contract>姓名：甲\n原生世界观：未知</gacha_contract>'),
    ai('<gacha_contract>姓名：乙</gacha_contract>'),
    ai('<gacha_contract>姓名：甲\n契约原因：新补充</gacha_contract>'),
];
r = core.computeState(c2, S);
assert.equal(r.state.roster.length, 2);
assert.equal(r.state.roster[0].background, '暂无记录');
assert.equal(r.state.roster[0].world, '未知');
assert.equal(r.state.roster[0].reason, '新补充');
assert.ok(r.warnings.some(w => w.includes('次数为0')));

// 7. 用户消息里的标签不被解析；隐藏标签
r = core.computeState([user('<gacha_contract>姓名：作弊</gacha_contract>')], S);
assert.equal(r.state.roster.length, 0);
assert.equal(core.stripTags('正文\n<sys_time>2025-09-01 18:42</sys_time>'), '正文');
assert.equal(core.stripTags('a<gacha_release name="x"/>b<sys_panel/>c'), 'abc');

console.log('全部测试通过');
console.log(core.buildStatePrompt(core.computeState(chat.slice(0, 3), S).state, S));

// 8. 回归：隐藏消息(is_system)仍解析；周期为0不死循环；跨越多个周期
r = core.computeState([{ mes: '<sys_time>2025-09-01 00:00</sys_time><gacha_contract>姓名：隐</gacha_contract>', is_user: false, is_system: true }], S);
assert.equal(r.state.roster.length, 1);
r = core.computeState([ai('<sys_time>2025-09-01 00:00</sys_time>'), ai('<sys_time>2025-09-30 00:00</sys_time>')], { ...S, cycleDays: 0, maxCharges: '' });
assert.equal(r.state.charges, 1);
r = core.computeState([ai('<sys_time>2025-09-01 00:00</sys_time><gacha_contract>姓名：A</gacha_contract>'), ai('<sys_time>2025-09-30 00:00</sys_time>')], S);
assert.equal(core.fmtTime(r.state.nextRefresh), '2025-10-06 00:00');
assert.equal(r.state.charges, 1);
r = core.computeState([ai('<sys_time>2025-09-01 00:00</sys_time>'), ai('<sys_time>9999-01-01 00:00</sys_time>')], S);
assert.ok(r.state.nextRefresh > r.state.now);
console.log('回归测试通过');
