/**
 * steam-badges-card-view — 钱味双页签（「卡牌回本」/ 闲置卖卡）
 *
 * v1.31.0 口径修正：
 *   - Steam 合成普通套产出的是「1 随机表情 + 1 随机背景」，不是 1 张闪卡；
 *   - 卡牌逐张成交、逐张计税（CNY 每笔最低 7 分，低于门槛不可成交）。
 *
 * 纪律：纯逻辑直接从主脚本 ==SBC-PURE-BEGIN==...==SBC-PURE-END== 区块求值，
 * 测的就是油猴脚本里真实运行的代码；接线用静态切片断言。
 * 运行：node --test test/money-tabs.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const BEGIN = '// ==SBC-PURE-BEGIN==';
const END = '// ==SBC-PURE-END==';

function loadPure() {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const start = src.indexOf(BEGIN);
    const end = src.indexOf(END);
    assert.ok(start >= 0 && end > start, '主脚本缺少 SBC-PURE 标记');
    const code = src.slice(start + BEGIN.length, end);
    const factory = new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;');
    const pure = factory();
    assert.ok(pure, '纯核心区块未定义 SBCPure');
    return pure;
}

const P = loadPure();
const SRC = fs.readFileSync(SCRIPT, 'utf8');

/** 税后精确桩：Steam 通用口径 卖出到手 = 毛额 / 1.15（5% Steam + 10% 发行商），取整分 */
function netCalc(gross) { return Math.floor(gross / 1.15); }

// ---------------------------------------------------------------------------
// sbcRecoveryRows：卡牌回本（v1.31.0 修正合成产出模型）
// ---------------------------------------------------------------------------
test('sbcRecoveryRows: 合成产出按「1 表情 + 1 背景」期望计，不再按闪卡', () => {
    const rows = [{ appId: '220', count: 10, gap: 0 }];
    const priceByApp = {
        '220': { regularAvgNoMaxPrice: 10, foilAvgNoMaxPrice: 50 }
    };
    const cardCounts = { '220': 5 };
    const craftRewardsByApp = { '220': { emoteGross: 50, bgGross: 100 } };
    const out = P.sbcRecoveryRows(rows, priceByApp, cardCounts, netCalc, { craftRewardsByApp });
    assert.equal(out.length, 1);
    const r = out[0];
    assert.equal(r.crafts, 2, '10 张 / 每套 5 张 = 可合 2 套');
    assert.equal(r.cardNet, Math.floor(10 / 1.15), '单张卡逐张计税后的到手');
    assert.equal(r.setSellNet, Math.floor(10 / 1.15) * 5, '卖整套 = 单张净到手 × 每套张数');
    assert.equal(r.emoteNet, Math.floor(50 / 1.15), '表情均价税后');
    assert.equal(r.bgNet, Math.floor(100 / 1.15), '背景均价税后');
    assert.equal(r.craftRewardNet, r.emoteNet + r.bgNet, '合成期望 = 表情 + 背景');
    assert.equal(r.rewardKnown, true);
    assert.equal(r.perCraftDelta, r.craftRewardNet - r.setSellNet, '差值 = 合成期望 − 卖整套税后');
    assert.equal(r.bestNet, Math.max(r.craftRewardNet, r.setSellNet) * 2, 'bestNet = 每套较优出口 × 套数');
    assert.equal(r.foilNet, undefined, '旧闪卡口径字段已移除');
});

test('sbcRecoveryRows: 合成奖励更值钱 → 合卡更赚；不值钱 → 建议直接卖', () => {
    const mk = (emoteGross, bgGross) => P.sbcRecoveryRows(
        [{ appId: '1', count: 6, gap: 0 }],
        { '1': { regularAvgNoMaxPrice: 10 } },
        { '1': 6 }, netCalc,
        { craftRewardsByApp: { '1': { emoteGross, bgGross } } })[0];
    assert.ok(mk(100, 100).perCraftDelta > 0, '表情+背景 200 > 卖整套 60 → 合卡更赚');
    assert.ok(mk(20, 20).perCraftDelta < 0, '表情+背景 40 < 卖整套 60 → 卖卡更赚');
});

test('sbcRecoveryRows: 缺表情/背景均价 → 不编造合成收益（rewardKnown=false）', () => {
    const out = P.sbcRecoveryRows(
        [{ appId: '1', count: 10, gap: 0 }],
        { '1': { regularAvgNoMaxPrice: 10 } },
        { '1': 5 }, netCalc, {})[0];
    assert.equal(out.rewardKnown, false);
    assert.equal(out.craftRewardNet, 0);
    assert.equal(out.perCraftDelta, 0);
    assert.equal(out.bestNet, out.setSellNet * 2, '只按直接卖卡估算');
});

test('sbcRecoveryRows: 缺卡口径 —— 补缺成本按毛额，回本按合成期望净额', () => {
    const out = P.sbcRecoveryRows(
        [{ appId: '730', count: 2, gap: 3 }],
        { '730': { regularAvgNoMaxPrice: 10 } },
        { '730': 5 }, netCalc,
        { craftRewardsByApp: { '730': { emoteGross: 200, bgGross: 100 } } })[0];
    assert.equal(out.crafts, 0, '2 张不够一套');
    assert.equal(out.gapCost, Math.ceil(10 * 3), '缺 3 张 ≈ 30（均价估算）');
    assert.equal(out.craftRewardNet, Math.floor(200 / 1.15) + Math.floor(100 / 1.15));
    assert.equal(out.gapRecovery, out.craftRewardNet - out.gapCost, '补缺回本 = 合成期望净额 − 补齐成本');
    assert.ok(out.gapRecovery > 0, '合成期望 259 > 补缺 30 → 补缺合成值得');
});

test('sbcRecoveryRows: 无行情价时不给出虚假收益（没数据就是 0）', () => {
    const out = P.sbcRecoveryRows([{ appId: '1', count: 5, gap: 0 }], {}, { '1': 5 }, netCalc)[0];
    assert.equal(out.setSellNet, 0);
    assert.equal(out.craftRewardNet, 0);
    assert.equal(out.bestNet, 0);
});

test('sbcRecoveryRows: 逐张计税 + CNY 最低门槛（低于 21 分不可成交）', () => {
    const profile = P.sbcFeeProfile('CNY');
    const payout = (buyer) => P.sbcPayoutFromBuyer(buyer, 0.10, profile) || 0;
    // 单张 10 分 < 21 分 → 不可成交，卖整套 0；单张 30 分 → 到手 16 分
    const low = P.sbcRecoveryRows(
        [{ appId: '1', count: 5, gap: 0 }],
        { '1': { regularAvgNoMaxPrice: 10 } }, { '1': 5 }, payout)[0];
    assert.equal(low.cardNet, 0, '单张低于 CNY 21 分门槛 → 0');
    assert.equal(low.setSellNet, 0);
    const ok = P.sbcRecoveryRows(
        [{ appId: '1', count: 5, gap: 0 }],
        { '1': { regularAvgNoMaxPrice: 30 } }, { '1': 5 }, payout)[0];
    assert.equal(ok.cardNet, 16, '30 分买方价 → 卖家到手 16 分');
    assert.equal(ok.setSellNet, 16 * 5, '逐张到手 × 5 张');
});

// ---------------------------------------------------------------------------
// sbcSellRows：闲置卖卡
// ---------------------------------------------------------------------------
test('sbcSellRows: 普通卡每款保 1 张，多余可卖；闪卡全可卖；逐张计税', () => {
    const cards = [
        { key: 'k1', appid: '220', name: 'A', hashName: '220-A', type: 'normal', count: 3, tradableCount: 3 },
        { key: 'k2', appid: '220', name: 'B', hashName: '220-B', type: 'normal', count: 1, tradableCount: 1 },
        { key: 'k3', appid: '220', name: 'A Foil', hashName: '220-A Foil', type: 'foil', count: 2, tradableCount: 2 },
        { key: 'k4', appid: '220', name: 'Locked', hashName: '220-L', type: 'normal', count: 2, tradableCount: 0 }
    ];
    const priceByApp = { '220': { regularAvgNoMaxPrice: 10, foilAvgNoMaxPrice: 40 } };
    const out = P.sbcSellRows(cards, { '220': 5 }, priceByApp, netCalc);
    const byKey = {};
    out.forEach(r => { byKey[r.key] = r; });
    assert.equal(byKey.k1.sellable, 2, '3 张保 1 卖 2');
    assert.ok(!byKey.k2, '只有 1 张 → 不算闲置');
    assert.equal(byKey.k3.sellable, 2, '闪卡全可卖');
    assert.ok(!byKey.k4, '全在交易锁 → 不可卖');
    assert.equal(byKey.k1.cardNet, Math.floor(10 / 1.15));
    assert.equal(byKey.k1.net, Math.floor(10 / 1.15) * 2, '逐张计税后 × 可卖张数');
    assert.equal(byKey.k3.net, Math.floor(40 / 1.15) * 2);
});

test('sbcSellRows: 无行情价 → 行可保留（sellable>0, net=0），不虚报', () => {
    const out = P.sbcSellRows(
        [{ key: 'k1', appid: '99', name: 'X', hashName: 'X', type: 'normal', count: 4, tradableCount: 4 }],
        {}, {}, netCalc);
    assert.equal(out.length, 1);
    assert.equal(out[0].sellable, 3);
    assert.equal(out[0].net, 0);
});

// ---------------------------------------------------------------------------
// 接线：页签 + SSA 铁律
// ---------------------------------------------------------------------------
test('接线: 交易浮窗注册「卡牌回本 / 闲置卖卡」页签并有分发', () => {
    assert.ok(SRC.indexOf("{ id: 'recover', label: '卡牌回本' }") >= 0, '缺卡牌回本页签');
    assert.ok(SRC.indexOf("{ id: 'sell', label: '闲置卖卡' }") >= 0, '缺闲置卖卡页签');
    assert.ok(SRC.indexOf("renderTradeRecoverTab(summary)") >= 0, '卡牌回本没接进分发');
    assert.ok(SRC.indexOf("renderTradeSellTab(summary)") >= 0, '闲置卖卡没接进分发');
});

/** 顶层函数体切片：从「行首 4 空格 + function」定位下一个顶层函数，避开匿名函数截断 */
function topLevelFnBody(name) {
    const at = SRC.indexOf('function ' + name);
    assert.ok(at >= 0, '找不到 ' + name);
    const next = SRC.indexOf('\n    function ', at + name.length);
    return SRC.slice(at, next > 0 ? next : undefined);
}

test('SSA: 两个新页签只生成市场链接，绝不自动挂单', () => {
    for (const fn of ['renderTradeRecoverTab', 'renderTradeSellTab']) {
        const body = topLevelFnBody(fn);
        assert.ok(!/ConfirmSellItem|SellItemDialog|Market_LoadItemSpread|javascript:/i.test(body),
            fn + ' 出现自动挂单/执行痕迹');
        assert.ok(!/GM_xmlhttpRequest|fetch\(/.test(body), fn + ' 不应直接发请求（数据全部来自已加载的行情与库存）');
    }
    const sellBody = topLevelFnBody('renderTradeSellTab');
    assert.ok(sellBody.indexOf('/market/listings/753/') >= 0, '闲置卖卡必须给市场挂单页链接（用户手动操作）');
});

test('接线: 新页签空态引导扫描（复用 sbc-trade-scan 按钮已有绑定）', () => {
    for (const fn of ['renderTradeRecoverTab', 'renderTradeSellTab']) {
        const body = topLevelFnBody(fn);
        assert.ok(body.indexOf('sbc-trade-scan') >= 0, fn + ' 空态缺扫描入口');
    }
});

// v1.31.0: 口径修正后的文案与接线守卫（改回旧闪卡模型 / 拆掉接线都要当场变红）
test('文案: 卡牌回本页签不再出现旧称与闪卡模型，口径对齐「表情+背景」', () => {
    const body = topLevelFnBody('renderTradeRecoverTab');
    for (const old of ['合卡回血', '可回血', '补缺合成回血', '按机会价值排序', '最优变现合计', '可行动的游戏', '合成卖闪卡', 'foilNet', '得 1 张闪卡']) {
        assert.equal(body.indexOf(old), -1, '用户可见文案仍含旧词/旧模型：' + old);
    }
    assert.ok(body.indexOf('按可回本金额排序') >= 0, '标题应写明排序依据');
    assert.ok(body.indexOf('b.bestNet - a.bestNet') >= 0, '实际排序必须按 bestNet');
    assert.ok(body.indexOf('1 随机表情 + 1 随机背景') >= 0, '口径说明需写清合成产出');
    assert.ok(body.indexOf('逐张计税') >= 0, '口径说明需写清逐张计税');
    assert.ok(body.indexOf('getCraftRewardsByApp') >= 0, '合成期望必须接 steam.tools 表情/背景均价');
    const pureRecovery = SRC.slice(SRC.indexOf('function sbcRecoveryRows'), SRC.indexOf('function sbcSellRows'));
    assert.ok(pureRecovery.indexOf('craftRewardsByApp') >= 0, '纯函数缺合成奖励输入');
    assert.equal(pureRecovery.indexOf('foilUnit'), -1, '纯函数仍残留闪卡假设');
});

test('UI: 卡牌回本行有图标 + 金额 + 独立说明行，双 KPI 铺满；闲置卖卡有优先挂价', () => {
    const body = topLevelFnBody('renderTradeRecoverTab');
    for (const cls of ['sbc-trade-row-icon', 'sbc-money-row', 'sbc-money-value', 'sbc-money-desc', 'sbc-trade-kpi-grid--2']) {
        assert.ok(new RegExp('(?:^|[^\\w-])' + cls + '(?![\\w-])').test(body), '页签缺 UI 接线：' + cls);
        assert.ok(SRC.indexOf('.' + cls + ' {') >= 0, 'CSS 缺定义：' + cls);
    }
    assert.ok(body.indexOf('<span class="sbc-trade-row-tags">') < 0, '长结论不应再塞进 flex-shrink:0 的 tags 列');
    const sellBody = topLevelFnBody('renderTradeSellTab');
    assert.ok(sellBody.indexOf('sbc-trade-kpi-grid--2') >= 0, '闲置卖卡也应用双列 KPI');
    assert.ok(sellBody.indexOf('sbcPreferredSellPrice') >= 0, '闲置卖卡需接入优先出售价（efficient）');
    assert.ok(sellBody.indexOf('优先 ') >= 0, '闲置卖卡行需展示优先挂价');
});
