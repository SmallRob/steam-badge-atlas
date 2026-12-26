/**
 * steam-badges-card-view — v1.31.0 合卡追梦（期望/概率模型）+ CNY 手续费模型
 *
 * 纯逻辑直接从主脚本 ==SBC-PURE-BEGIN==...==SBC-PURE-END== 区块求值；
 * 接线用静态切片断言（不联网、不跑浏览器）。
 * 运行：node --test test/dream-board.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const BEGIN = '// ==SBC-PURE-BEGIN==';
const END = '// ==SBC-PURE-END==';
const SRC = fs.readFileSync(SCRIPT, 'utf8');

function loadPure() {
    const start = SRC.indexOf(BEGIN);
    const end = SRC.indexOf(END);
    assert.ok(start >= 0 && end > start, '主脚本缺少 SBC-PURE 标记');
    const code = SRC.slice(start + BEGIN.length, end);
    const factory = new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;');
    const pure = factory();
    assert.ok(pure, '纯核心区块未定义 SBCPure');
    return pure;
}

const P = loadPure();

function topLevelFnBody(name) {
    const at = SRC.indexOf('function ' + name);
    assert.ok(at >= 0, '找不到 ' + name);
    const next = SRC.indexOf('\n    function ', at + name.length);
    return SRC.slice(at, next > 0 ? next : undefined);
}

// ---------------------------------------------------------------------------
// ① 手续费模型（CNY 每项最低 7 分 / 二分反推到手 / efficient / 门槛）
// ---------------------------------------------------------------------------
test('手续费档案: CNY 每项最低 7 分、最低买方价 21 分；其他货币 1 分 / 3 分', () => {
    const cn = P.sbcFeeProfile('CNY');
    assert.equal(cn.cn, true);
    assert.equal(cn.minFee, 7);
    assert.equal(cn.minBuyer, 21);
    const usd = P.sbcFeeProfile('USD');
    assert.equal(usd.cn, false);
    assert.equal(usd.minFee, 1);
    assert.equal(usd.minBuyer, 3);
});

test('sbcMarketFees / gross: CNY 两项各按最低 7 分起收', () => {
    const cn = P.sbcFeeProfile('CNY');
    const f = P.sbcMarketFees(7, 0.10, cn);
    assert.deepEqual(f, { steamFee: 7, publisherFee: 7, total: 14 });
    assert.equal(P.sbcGrossFromSeller(7, 0.10, cn), 21);
    assert.equal(P.sbcMarketFees(6, 0.10, cn), null, '低于最低到手 7 分不可成交');
    // 发行商费率 0 → 只收 Steam 费（仍按最低 7 分）
    assert.deepEqual(P.sbcMarketFees(7, 0, cn), { steamFee: 7, publisherFee: 0, total: 7 });
});

test('sbcPayoutFromBuyer: 二分反推 + 低于门槛返回 null', () => {
    const cn = P.sbcFeeProfile('CNY');
    assert.equal(P.sbcPayoutFromBuyer(20, 0.10, cn), null, '< 21 分不可成交');
    assert.equal(P.sbcPayoutFromBuyer(21, 0.10, cn), 7);
    assert.equal(P.sbcPayoutFromBuyer(22, 0.10, cn), 8);
    assert.equal(P.sbcPayoutFromBuyer(23, 0.10, cn), 9);
    // 手续费跳档：买方 94 分时卖家最多到手 79（gross(79)=93，gross(80)=95）
    assert.equal(P.sbcPayoutFromBuyer(94, 0.10, cn), 79);
    assert.equal(P.sbcGrossFromSeller(79, 0.10, cn), 93);
    assert.equal(P.sbcGrossFromSeller(80, 0.10, cn), 95);
    // 通用货币：3 分门槛
    const usd = P.sbcFeeProfile('USD');
    assert.equal(P.sbcPayoutFromBuyer(2, 0.10, usd), null);
    assert.equal(P.sbcPayoutFromBuyer(3, 0.10, usd), 1);
});

test('sbcEfficientBuyerPrice / sbcPreferredSellPrice: 少付无效手续费 + 优先低 1 分', () => {
    const cn = P.sbcFeeProfile('CNY');
    assert.equal(P.sbcEfficientBuyerPrice(94, 0.10, cn), 93, '94 分与 93 分到手相同 → 取 93');
    assert.equal(P.sbcEfficientBuyerPrice(20, 0.10, cn), null, '门槛以下无 efficient');
    assert.equal(P.sbcPreferredSellPrice(100, 0.10, cn), 99);
    assert.equal(P.sbcPreferredSellPrice(21, 0.10, cn), 21, '不低过最低买方价');
    assert.equal(P.sbcPreferredSellPrice(0, 0.10, cn), null);
});

// ---------------------------------------------------------------------------
// ② 目录解析与品质概率
// ---------------------------------------------------------------------------
test('sbcDreamParseCatalog: 品质后缀 + 真实游戏名保护 + 报价逐位对齐 + 缺价记 null', () => {
    const doc = {
        games: [[100, 'Alpha'], [100, 'Alpha Uncommon'], [200, 'Beta Rare']],
        items: [
            ['Bg A', 0, '100-Bg%20A'],
            ['Bg B', 1, 0],
            ['Bg C', 2, '200-Bg%20C'],
            ['Bg C', 2, '200-Bg%20C']
        ]
    };
    const titles = { '100': 'Alpha', '200': 'Beta' };
    // 与 items 同序的 bg_prices_v3.p（USD 分；null = 缺价）
    const out = P.sbcDreamParseCatalog(doc, 'background', titles, [120, null, 999, 0]);
    assert.equal(out['100'].items.length, 2);
    assert.equal(out['100'].counts.common, 1);
    assert.equal(out['100'].counts.uncommon, 1);
    assert.equal(out['100'].items[0].key, '100-Bg A');
    assert.equal(out['100'].items[0].priceUsd, 120);
    assert.equal(out['100'].items[1].key, '100-Bg B');
    assert.equal(out['100'].items[1].priceUsd, null, '缺价记 null，不写 0 元');
    assert.equal(out['200'].items[0].tier, 'rare');
    assert.equal(out['200'].items[0].priceUsd, 999);
    assert.equal(out['200'].items[1].key, '200-Bg C#3', '同游戏重名 key 追加 #序号 防覆盖');
    assert.equal(out['200'].items[1].priceUsd, null, '非正报价按缺价处理');
});

test('sbcDreamProbabilities: 按实际存在品质归一化再除以该品质件数', () => {
    const bgPool = {
        items: [{ key: 'b1', tier: 'common' }, { key: 'b2', tier: 'common' }, { key: 'b3', tier: 'uncommon' }],
        counts: { common: 2, uncommon: 1, rare: 0 }
    };
    const emPool = {
        items: [{ key: 'e1', tier: 'common' }, { key: 'e2', tier: 'uncommon' }, { key: 'e3', tier: 'rare' }],
        counts: { common: 1, uncommon: 1, rare: 1 }
    };
    const odds = P.sbcDreamProbabilities(bgPool, emPool);
    const bgTotal = 6609 + 2264;
    assert.ok(Math.abs(odds.b1 - 6609 / bgTotal / 2) < 1e-12);
    assert.ok(Math.abs(odds.b2 - 6609 / bgTotal / 2) < 1e-12);
    assert.ok(Math.abs(odds.b3 - 2264 / bgTotal) < 1e-12);
    const emTotal = 7299 + 1865 + 855;
    assert.ok(Math.abs(odds.e1 - 7299 / emTotal) < 1e-12);
    assert.ok(Math.abs(odds.e3 - 855 / emTotal) < 1e-12);
    const sumBg = odds.b1 + odds.b2 + odds.b3;
    const sumEm = odds.e1 + odds.e2 + odds.e3;
    assert.ok(Math.abs(sumBg - 1) < 1e-12, '背景槽概率和 = 1');
    assert.ok(Math.abs(sumEm - 1) < 1e-12, '表情槽概率和 = 1');
    // 缺少品质允许（只在实际存在品质间归一化）
    const onlyCommon = P.sbcDreamProbabilities(
        { items: [{ key: 'x', tier: 'common' }, { key: 'y', tier: 'common' }], counts: { common: 2 } },
        { items: [{ key: 'z', tier: 'common' }], counts: { common: 1 } });
    assert.ok(Math.abs(onlyCommon.x - 0.5) < 1e-12);
    assert.ok(Math.abs(onlyCommon.z - 1) < 1e-12);
});

test('sbcDreamProbabilities: 未知品质 / 空池 / 声明件数不一致 → 返回空（目录不全）', () => {
    const okBg = { items: [{ key: 'b', tier: 'common' }], counts: { common: 1 } };
    const okEm = { items: [{ key: 'e', tier: 'common' }], counts: { common: 1 } };
    assert.deepEqual(P.sbcDreamProbabilities(null, okEm), {});
    assert.deepEqual(P.sbcDreamProbabilities({ items: [], counts: {} }, okEm), {});
    assert.deepEqual(P.sbcDreamProbabilities({ items: [{ key: 'b', tier: 'mythic' }], counts: {} }, okEm), {});
    assert.deepEqual(P.sbcDreamProbabilities(okBg, okEm, { background: 2, emoticon: 1 }), {},
        '声明 2 件但目录 1 件 → 不硬算');
    assert.ok(Object.keys(P.sbcDreamProbabilities(okBg, okEm, { background: 1, emoticon: 1 })).length === 2);
});

test('sbcDreamWeights: 权重与 UI 文案同源', () => {
    assert.deepEqual(P.sbcDreamWeights('background'), [6609, 2264, 1146]);
    assert.deepEqual(P.sbcDreamWeights('emoticon'), [7299, 1865, 855]);
});

test('sbcDreamKeyword: 商店/市场链接与 steam:// 协议解析，普通关键词原样返回', () => {
    assert.equal(P.sbcDreamKeyword('https://store.steampowered.com/app/730/Counter-Strike_2/'), '730');
    assert.equal(P.sbcDreamKeyword('store.steampowered.com/app/440?l=schinese'), '440');
    assert.equal(P.sbcDreamKeyword('steam://openurl/https://store.steampowered.com/app/570/'), '570');
    assert.equal(P.sbcDreamKeyword('https://steamcommunity.com/market/listings/753/730-Operation%20Broken%20Fang'), '730-Operation Broken Fang');
    assert.equal(P.sbcDreamKeyword('steam://openurl/https://steamcommunity.com/market/listings/753/730-Case/?l=schinese'), '730-Case');
    assert.equal(P.sbcDreamKeyword('  Crown Trick  '), 'Crown Trick');
    assert.equal(P.sbcDreamKeyword(null), '');
});

test('sbcDreamCacheUnwrap: 兼容旧版纯字符串与新版 {text, fetchedAt} 包装', () => {
    const long = 'x'.repeat(120);
    assert.deepEqual(P.sbcDreamCacheUnwrap(long), { text: long, at: 0 });
    assert.deepEqual(P.sbcDreamCacheUnwrap({ text: long, fetchedAt: 123 }), { text: long, at: 123 });
    assert.equal(P.sbcDreamCacheUnwrap('short'), null);
    assert.equal(P.sbcDreamCacheUnwrap(null), null);
    assert.equal(P.sbcDreamCacheUnwrap({ text: 'short' }), null);
});

// ---------------------------------------------------------------------------
// ③ 三口径 receipts / 回本指标 / 精确枚举 / 5 次回本
// ---------------------------------------------------------------------------
test('sbcDreamReceipts: guarded=min(ask,中位) 仅当 volume>0；缺价返回 null', () => {
    const id = (x) => x;
    assert.deepEqual(P.sbcDreamReceipts({ ask: 100, median: 90, volume: 5, bid: 80 }, id), [90, 100, 80]);
    assert.deepEqual(P.sbcDreamReceipts({ ask: 100, median: 90, volume: 0, bid: 80 }, id), [null, 100, 80]);
    assert.deepEqual(P.sbcDreamReceipts({ ask: 100, median: 0, volume: 5, bid: 80 }, id), [null, 100, 80]);
    assert.deepEqual(P.sbcDreamReceipts({ ask: 0, median: 90, volume: 5, bid: 80 }, id), [null, null, 80]);
    assert.deepEqual(P.sbcDreamReceipts({}, id), [null, null, null]);
    // 真实 CNY 到手：guarded 25 → 11，ask 30 → 16，bid 20 → null（不可成交）
    const cn = P.sbcFeeProfile('CNY');
    const pay = (x) => P.sbcPayoutFromBuyer(x, 0.10, cn);
    assert.deepEqual(P.sbcDreamReceipts({ ask: 30, median: 25, volume: 3, bid: 20 }, pay), [11, 16, null]);
});

test('sbcDreamMetrics: 单件回本率 / 两件合计回本 / 期望 / 缺价按 0 计不重分配', () => {
    const records = [
        { slot: 0, prob: 0.5, volume: 1, values: [0, 100, 0] },
        { slot: 0, prob: 0.5, volume: 0, values: [0, 0, 0] },
        { slot: 1, prob: 0.4, volume: 1, values: [0, 100, 0] },
        { slot: 1, prob: 0.6, volume: 1, values: [0, 60, 0] }
    ];
    const m = P.sbcDreamMetrics(records, 150, 1, 0, true);
    assert.equal(m.targets, 0, '150 套价下没有单件 ≥ 套价');
    assert.equal(m.hit, 0);
    assert.ok(Math.abs(m.recover - 0.5) < 1e-12, '100+100 与 100+60 合计 ≥150 → 0.2+0.3');
    assert.ok(Math.abs(m.mean - 126) < 1e-12, '0.5×100 + 0.4×100 + 0.6×60');
    assert.equal(m.priced, 3, '缺价件不进 priced，但概率仍在池中');
    const m2 = P.sbcDreamMetrics(records, 100, 1, 0, true);
    assert.equal(m2.targets, 2);
    assert.ok(Math.abs(m2.hit - 0.7) < 1e-12, '1 - (1-0.5)(1-0.4)');
    assert.ok(Math.abs(m2.recover - 0.7) < 1e-12);
    const unknown = P.sbcDreamMetrics(records, 100, 1, 0, false);
    assert.equal(unknown.hit, null);
    assert.equal(unknown.mean, null);
    assert.equal(unknown.recover, null);
});

test('sbcDreamSummarize: 两独立槽位精确枚举（命中/期望/最坏/没命中均值/回本）', () => {
    const kindByKey = { A: 'background', B: 'background', C: 'emoticon', D: 'emoticon' };
    const odds = { A: 0.5, B: 0.5, C: 0.5, D: 0.5 };
    const net = { A: 100, B: 0, C: 100, D: 0 };
    const s = P.sbcDreamSummarize(kindByKey, ['A', 'C'], odds, net, 100);
    assert.ok(Math.abs(s.hit - 0.75) < 1e-12, '至少一件命中 0.75');
    assert.ok(Math.abs(s.mean - 100) < 1e-12);
    assert.equal(s.low, 0);
    assert.ok(Math.abs(s.miss - 0) < 1e-12, '未命中分支只剩 0 到手');
    assert.ok(Math.abs(s.recover - 0.75) < 1e-12);
    assert.equal(s.profit, 0);
    assert.equal(s.roi, 0);
    assert.deepEqual(s.dist, [[0, 0.25], [100, 0.5], [200, 0.25]]);
    // 套价 150、无目标：两件都 <150，但合计 200 可回本
    const s2 = P.sbcDreamSummarize(kindByKey, [], odds, net, 150);
    assert.equal(s2.hit, 0);
    assert.ok(Math.abs(s2.mean - 100) < 1e-12);
    assert.ok(Math.abs(s2.miss - 100) < 1e-12);
    assert.ok(Math.abs(s2.recover - 0.25) < 1e-12);
    assert.ok(Math.abs(s2.roi - (100 / 150 - 1)) < 1e-12);
    // 必中目标 → miss 为 null
    const s3 = P.sbcDreamSummarize(kindByKey, ['A', 'B', 'C', 'D'], odds, net, 100);
    assert.equal(s3.hit, 1);
    assert.equal(s3.miss, null);
});

test('sbcDreamFive: 5 次累计回本精确卷积 + 防御上限', () => {
    assert.equal(P.sbcDreamFive([[100, 1]], 100), 1, '每次必回本 → 5 次必回本');
    assert.equal(P.sbcDreamFive([[0, 1]], 100), 0);
    const five = P.sbcDreamFive([[0, 0.5], [100, 0.5]], 100);
    assert.ok(Math.abs(five - Math.pow(0.5, 5)) < 1e-12, '必须 5 次全中 100 才累计 ≥500');
    assert.equal(P.sbcDreamFive([[0, 1]], 0), null);
    assert.equal(P.sbcDreamFive(Array.from({ length: 151 }, (_, i) => [i, 0.001]), 100), null, 'dist >150 不硬算');
    assert.equal(P.sbcDreamFive([[0, 1]], 10001), null, 'cost >10000 分不硬算');
});

// ---------------------------------------------------------------------------
// ④ 单游戏评估 / 三模式排序筛选 / 详情
// ---------------------------------------------------------------------------
function mkPools() {
    return {
        bgPool: {
            items: [{ key: 'B1', tier: 'common', priceUsd: 100 }, { key: 'B2', tier: 'uncommon', priceUsd: null }],
            counts: { common: 1, uncommon: 1, rare: 0 }
        },
        emPool: {
            items: [{ key: 'E1', tier: 'common', priceUsd: 100 }],
            counts: { common: 1, uncommon: 0, rare: 0 }
        }
    };
}

test('sbcDreamEvaluate: 最高单件 / 回本概率 / 期望 / 最坏亏损 / 缺价标记', () => {
    const pools = mkPools();
    const pB1 = 6609 / (6609 + 2264);
    const pB2 = 2264 / (6609 + 2264);
    const row = P.sbcDreamEvaluate({
        appid: '100', title: 'Alpha', cost: 100, cards: 5,
        bgPool: pools.bgPool, emPool: pools.emPool,
        net: { B1: 80, B2: 0, E1: 80 },
        declaredCounts: { background: 2, emoticon: 1 }
    });
    assert.equal(row.oddsOk, true);
    assert.equal(row.bestNet, 80);
    assert.equal(row.bestKind, 'emoticon', '同净到手取概率更高的一件');
    assert.ok(Math.abs(row.bestProb - 1) < 1e-12);
    assert.equal(row.ratio, 0.8);
    assert.equal(row.hit, 0, '没有单件 ≥100');
    assert.ok(Math.abs(row.recover - pB1) < 1e-12, '80+80=160 ≥100 → P(B1)');
    assert.ok(Math.abs(row.mean - 80 * (pB1 + 1)) < 1e-12);
    assert.ok(Math.abs(row.bgEv - 80 * pB1) < 1e-12, '背景槽 EV = Σ 概率 × 到手（缺价 B2 计 0）');
    assert.ok(Math.abs(row.emEv - 80) < 1e-12, '表情槽 EV = 80');
    assert.ok(Math.abs(row.roi - (row.mean / 100 - 1)) < 1e-12);
    assert.equal(row.low, 80, '最坏 = 背景最低 0 + 表情最低 80');
    assert.equal(row.worstLoss, 20, '最坏亏 100-80');
    assert.equal(row.missing, 1, 'B2 缺价');
    assert.equal(row.priced, 2);
    assert.equal(row.tierComplete, false, '缺 rare 档');
    assert.ok(row.flags.indexOf('缺价计零') >= 0);
    assert.equal(row.flags.indexOf('目录未核对'), -1);
    // 声明件数不一致 → 标记但不硬拒（概率仍按目录估算）
    const row2 = P.sbcDreamEvaluate({
        appid: '100', title: 'Alpha', cost: 100,
        bgPool: pools.bgPool, emPool: pools.emPool,
        net: { B1: 80, E1: 80 },
        declaredCounts: { background: 3, emoticon: 1 }
    });
    assert.equal(row2.declaredOk, false);
    assert.ok(row2.flags.indexOf('目录未核对') >= 0);
    // 目录不全 → 不给出虚假概率
    const row3 = P.sbcDreamEvaluate({ appid: '100', title: 'Alpha', cost: 100, bgPool: pools.bgPool, emPool: null, net: {} });
    assert.equal(row3.oddsOk, false);
    assert.equal(row3.hit, null);
    assert.equal(row3.mean, null);
    assert.equal(row3.ratio, null);
    assert.ok(row3.flags.indexOf('目录不全') >= 0);
});

test('sbcDreamEvaluate: P1 异常标记 —— 单件偏离均价 / 套价偏高（1.8× 阈值）', () => {
    const pools = mkPools();
    const base = {
        appid: '100', title: 'Alpha', cost: 100,
        bgPool: pools.bgPool, emPool: pools.emPool,
        net: { B1: 80, B2: 0, E1: 80 }
    };
    // bestNet 80；均价 40 → 80 > 72 触发单件偏离；套价 100 > 1.8×50=90 触发套价偏高
    const bad = P.sbcDreamEvaluate(Object.assign({}, base, {
        avgNetPrices: { background: 40, emoticon: 40 }, setAvgCost: 50
    }));
    assert.ok(bad.flags.indexOf('单件偏离均价') >= 0);
    assert.ok(bad.flags.indexOf('套价偏高') >= 0);
    assert.equal(bad.outlier, true);
    // 均价 50 / 推算套价 60 → 均未过阈值
    const ok = P.sbcDreamEvaluate(Object.assign({}, base, {
        avgNetPrices: { background: 50, emoticon: 50 }, setAvgCost: 60
    }));
    assert.equal(ok.flags.indexOf('单件偏离均价'), -1);
    assert.equal(ok.flags.indexOf('套价偏高'), -1);
    assert.equal(ok.outlier, false);
    // 无均价数据不误报
    assert.equal(P.sbcDreamEvaluate(base).outlier, false);
});

test('sbcDreamSelect: 三模式排序 + 搜索 / 套价 / 单件回本率 / 期望不亏 / 三档齐全', () => {
    const rows = [
        { appid: '1', title: 'Alpha', cost: 100, ratio: 3, hit: 0.2, roi: 0.5, oddsOk: true, tierComplete: true },
        { appid: '2', title: 'Beta', cost: 200, ratio: 1, hit: 0.8, roi: -0.1, oddsOk: true, tierComplete: false },
        { appid: '3', title: 'Gamma', cost: 50, ratio: 2, hit: 0.5, roi: 1.2, oddsOk: true, tierComplete: true },
        { appid: '4', title: 'Broken', cost: 10, ratio: 9, hit: 0.9, roi: 9, oddsOk: false, tierComplete: true }
    ];
    const ids = (list) => list.map(r => r.appid).join(',');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0 })), '1,3,2', '一发入魂按 ratio');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 1 })), '2,3,1', '容易出货按 hit');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 2 })), '3,1,2', '少亏一点按 roi');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'bet' })), '2');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: '3' })), '3', 'AppID 可搜');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, cap: 100 })), '1,3');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, minHit: 50 })), '3,2');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, onlyProfit: true })), '1,3');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, onlyComplete: true })), '1,3');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'nope' })), '');
});

test('sbcDreamSelect: P1 搜索增强（商店链接 / 物品名 / 隐藏异常标记）', () => {
    const rows = [
        { appid: '730', title: 'Counter-Strike 2', cost: 100, ratio: 3, hit: 0.5, roi: 1, oddsOk: true, tierComplete: true, searchText: '730-operation broken fang case', outlier: false },
        { appid: '440', title: 'Team Fortress 2', cost: 100, ratio: 2, hit: 0.4, roi: 0.5, oddsOk: true, tierComplete: true, searchText: '440-mann co. supply crate', outlier: true }
    ];
    const ids = (list) => list.map(r => r.appid).join(',');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'https://store.steampowered.com/app/730/' })), '730');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'https://steamcommunity.com/market/listings/753/730-Operation%20Broken%20Fang' })), '730');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'broken fang' })), '730', '物品名可命中游戏');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, query: 'crate' })), '440');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0, hideOutliers: true })), '730');
    assert.equal(ids(P.sbcDreamSelect(rows, { mode: 0 })), '730,440');
});

test('sbcDreamCsv / sbcDreamJsonRows: 金额格式 + RFC 4180 转义 + 只导出可复核字段', () => {
    const rows = [{
        appid: '1', title: 'A, "B"\nC', cost: 1234, cards: 5,
        bestNet: 2500, ratio: 2.5, bestKind: 'emoticon',
        hit: 0.25, recover: 0.5, mean: 1000, profit: -234, roi: -0.1,
        low: 0, worstLoss: 1234, outlier: true, flags: ['缺价计零', '单件偏离均价'],
        searchText: 'should not export'
    }];
    const csv = P.sbcDreamCsv(rows);
    const lines = csv.split('\r\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith('AppID,游戏,套价(主货币单位)'));
    assert.equal(lines[1],
        '1,"A, ""B""\nC",12.34,5,25.00,2.500,表情,25.00%,50.00%,10.00,-2.34,-10.00%,0.00,12.34,缺价计零|单件偏离均价');
    const json = P.sbcDreamJsonRows(rows);
    assert.equal(json.length, 1);
    assert.equal(json[0].appid, '1');
    assert.equal(json[0].cost, 1234);
    assert.equal(json[0].outlier, true);
    assert.deepEqual(json[0].flags, ['缺价计零', '单件偏离均价']);
    assert.equal(json[0].searchText, undefined, '检索文本不进导出');
});

test('sbcDreamDetail: 返回精确分布与 5 次累计回本', () => {
    const pools = mkPools();
    const pB1 = 6609 / (6609 + 2264);
    const d = P.sbcDreamDetail({
        bgPool: pools.bgPool, emPool: pools.emPool,
        net: { B1: 80, B2: 0, E1: 80 }, cost: 100
    });
    assert.ok(d);
    assert.deepEqual(d.dist, [[80, 1 - pB1], [160, pB1]]);
    assert.ok(Math.abs(d.recover - pB1) < 1e-12);
    // 5 次累计 ≥500：单次只有 80/160，5 次总和 = 400 + 80k，需 k≥2 次拿到 160
    const expect = 1 - Math.pow(1 - pB1, 5) - 5 * pB1 * Math.pow(1 - pB1, 4);
    assert.ok(Math.abs(d.five - expect) < 1e-10);
    assert.equal(d.distSize, 2);
    assert.ok(Math.abs(d.bgEv - 80 * pB1) < 1e-12, '详情同样给出背景槽 EV');
    assert.ok(Math.abs(d.emEv - 80) < 1e-12, '详情同样给出表情槽 EV');
    assert.equal(P.sbcDreamDetail({ bgPool: pools.bgPool, emPool: null, net: {}, cost: 100 }), null);
});

// ---------------------------------------------------------------------------
// ⑤ 接线与安全守卫（静态切片）
// ---------------------------------------------------------------------------
test('接线: 分析中心注册「合卡追梦」页签并分发到 renderDreamBoard', () => {
    assert.ok(SRC.indexOf('data-tab="dream">合卡追梦</button>') >= 0, '缺合卡追梦页签');
    assert.ok(SRC.indexOf("case 'dream': renderDreamBoard(content); break;") >= 0, '缺页签分发');
    assert.ok(SRC.indexOf("GM_registerMenuCommand('打开合卡追梦 (Pro)', openDreamBoard)") >= 0, '缺油猴菜单入口');
});

test('接线: 卡牌行情表接入优先挂价列', () => {
    const body = topLevelFnBody('renderCardMarket');
    assert.ok(body.indexOf('sbcPreferredSellPrice') >= 0, '卡牌行情表未计算优先出售价');
    assert.ok(body.indexOf('<th>优先挂价</th>') >= 0, '卡牌行情表缺优先挂价列');
});

test('接线: 合卡追梦按需加载 + IDB 24h 缓存 + gmFetchText，不直接发请求', () => {
    const fetchBody = topLevelFnBody('sbcDreamFetchRaw');
    assert.ok(fetchBody.indexOf('IDB.get(\'setMarket\'') >= 0, '缺 IDB 读缓存');
    assert.ok(fetchBody.indexOf('IDB.set(\'setMarket\'') >= 0, '缺 IDB 写缓存');
    assert.ok(fetchBody.indexOf('DREAM_CACHE_TTL') >= 0, '缺 24h TTL');
    assert.ok(fetchBody.indexOf('gmFetchText') >= 0, '必须走统一 gmFetchText 通道');
    const loadBody = topLevelFnBody('loadDreamCatalog');
    for (const u of ['DREAM_BG_URL', 'DREAM_EM_URL', 'DREAM_BG_PRICES_URL', 'DREAM_EM_PRICES_URL', 'sbcDreamParseCatalog']) {
        assert.ok(loadBody.indexOf(u) >= 0, '目录加载缺接线：' + u);
    }
    const renderBody = topLevelFnBody('renderDreamBoard');
    for (const u of ['sbcDreamSelect', 'sbcDreamDetailFor', 'sbcDreamBuildRows', 'loadDreamCatalog', 'sbcDreamWeights']) {
        assert.ok(renderBody.indexOf(u) >= 0, '页签缺接线：' + u);
    }
    assert.ok(!/GM_xmlhttpRequest|fetch\(/.test(renderBody), '页签渲染不应直接发请求');
    // 只读榜单：不得出现自动交易/挂单动作
    for (const fn of ['renderDreamBoard', 'sbcDreamBuildRows', 'sbcDreamDetailFor', 'loadDreamCatalog']) {
        const body = topLevelFnBody(fn);
        assert.ok(!/SellItemDialog|ConfirmSellItem|Market_LoadItemSpread|AddItemToTradeOffer|javascript:/i.test(body),
            fn + ' 出现自动挂单/交易痕迹');
    }
});

test('接线: 手续费模型统一走纯函数（CNY 最低 7 分 / 二分反推 / 求购门槛）', () => {
    const fn = topLevelFnBody('_calculateSellerReceives');
    assert.ok(fn.indexOf('SBCPure.sbcPayoutFromBuyer') >= 0, '必须走纯函数二分反推');
    assert.equal(SRC.indexOf('function _calcFees'), -1, '旧迭代费用函数已移除');
    const enrich = topLevelFnBody('_enrichBuyOrder');
    assert.ok(enrich.indexOf('SBCPure.sbcPayoutFromBuyer') >= 0, '求购到手必须走同一模型');
    assert.ok(enrich.indexOf('buyViable') >= 0, '求购低于门槛必须判不可成交');
    const norm = topLevelFnBody('_normalizeCard');
    assert.ok(norm.indexOf('sbcPreferredSellPrice') >= 0, '卡牌归一化需给出优先出售价');
    assert.ok(topLevelFnBody('buildCardPriceBlock').indexOf('优先 ') >= 0, '卡牌价格块需展示优先出售价');
});

test('接线: P1/P2 —— 异常标记接线 + 物品名搜索 + 离线缓存回退 + 榜单导出', () => {
    const buildBody = topLevelFnBody('sbcDreamBuildRows');
    for (const need of ['searchText', 'avgNetPrices', 'setAvgCost']) {
        assert.ok(buildBody.indexOf(need) >= 0, 'buildRows 缺 P1 接线：' + need);
    }
    const fetchBody = topLevelFnBody('sbcDreamFetchRaw');
    assert.ok(fetchBody.indexOf('IDB.getAny') >= 0, '网络失败必须回退过期缓存');
    assert.ok(fetchBody.indexOf('stale: true') >= 0, '回退缓存必须标记 stale');
    const loadBody = topLevelFnBody('loadDreamCatalog');
    assert.ok(loadBody.indexOf('stale') >= 0 && loadBody.indexOf('cacheAt') >= 0, '加载需记录缓存回退时间');
    const renderBody = topLevelFnBody('renderDreamBoard');
    for (const need of ['hideOutliers', 'sbcDreamCsv', 'sbcDreamJsonRows', '导出 CSV', '导出 JSON', '隐藏异常标记', 'sbcDreamDownloadFile']) {
        assert.ok(renderBody.indexOf(need) >= 0, '页签缺 P1/P2 接线：' + need);
    }
    const dlBody = topLevelFnBody('sbcDreamDownloadFile');
    assert.ok(dlBody.indexOf('Blob') >= 0 && dlBody.indexOf('createObjectURL') >= 0, '导出必须本地生成文件');
    assert.ok(!/GM_xmlhttpRequest|fetch\(/.test(dlBody), '导出不应发网络请求');
});

test('UI 质感: 分段模式 / 回本进度条 / 吸顶表头 / 分布条 / 键盘展开 / 空态重置', () => {
    const body = topLevelFnBody('renderDreamBoard');
    for (const need of [
        'sbc-dream-hero', 'sbc-dream-kpi', 'sbc-dream-seg-btn', 'data-sbc-dream-mode',
        'sbc-dream-meter', 'sbc-dream-table-wrap', 'sbc-dream-details', 'sbc-dream-empty',
        'sbc-dream-reset', 'sbc-dream-dist-fill', 'sbc-dream-chevron', 'aria-expanded', 'keydown'
    ]) {
        assert.ok(body.indexOf(need) >= 0, '页签缺 UI 质感接线：' + need);
    }
    for (const css of [
        '.sbc-dream-kpi {', '.sbc-dream-seg-btn {', '.sbc-dream-table thead th {',
        '.sbc-dream-meter-fill {', '.sbc-dream-dist-fill {', '.sbc-dream-empty {'
    ]) {
        assert.ok(SRC.indexOf(css) >= 0, '缺 CSS 定义：' + css);
    }
    assert.ok(/\.sbc-dream-table thead th \{[^}]*position:\s*sticky/.test(SRC), '表头需吸顶');
});

test('版本: 头部 @version 为 1.35.3', () => {
    assert.ok(/^\/\/ @version\s+1\.35\.3$/m.test(SRC), '@version 未升级到 1.35.3');
});
