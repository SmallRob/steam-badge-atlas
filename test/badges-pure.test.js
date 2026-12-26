/**
 * steam-badges-card-view — STM 借鉴增强的纯逻辑回归测试
 *
 * 关键纪律：直接从主脚本源码抽取 `==SBC-PURE-BEGIN== ... ==SBC-PURE-END==`
 * 区块求值，测的就是油猴脚本里真实运行的代码，杜绝「测试副本 vs 线上副本」分叉。
 * 运行：node --test test/badges-pure.test.js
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
    assert.ok(start >= 0, '主脚本缺少 ' + BEGIN + ' 标记');
    assert.ok(end > start, '主脚本缺少 ' + END + ' 标记或顺序错误');
    const code = src.slice(start + BEGIN.length, end);
    // 纯核心区块定义 var SBCPure = {...}; 末尾返回它
    const factory = new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;');
    const pure = factory();
    assert.ok(pure, '纯核心区块未定义 SBCPure');
    return pure;
}

const P = loadPure();

// ---------------------------------------------------------------------------
// 增强 1：库存解析 parseInventoryCards
// ---------------------------------------------------------------------------
test('parseInventoryCards: 空响应/失败响应返回空数组', () => {
    assert.deepEqual(P.parseInventoryCards(null), []);
    assert.deepEqual(P.parseInventoryCards({}), []);
    assert.deepEqual(P.parseInventoryCards({ success: 0 }), []);
});

test('parseInventoryCards: 只保留 Trading Card', () => {
    const inv = {
        success: 1,
        rgInventory: {
            '100': { id: '100', classid: 'c1', instanceid: 'i1', amount: '1' },
            '101': { id: '101', classid: 'c2', instanceid: 'i2', amount: '1' },
            '102': { id: '102', classid: 'c3', instanceid: 'i3', amount: '1' }
        },
        descriptions: [
            { classid: 'c1', instanceid: 'i1', type: 'Trading Card', market_hash_name: '730-A' },
            { classid: 'c2', instanceid: 'i2', type: 'Profile Background', market_hash_name: '730-BG' },
            { classid: 'c3', instanceid: 'i3', type: 'Trading Card', market_hash_name: '570-C' }
        ]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.map(c => c.key).sort(), ['570-C'.length ? 'c3_i3' : '', 'c1_i1'].sort());
});

test('parseInventoryCards: 同 classid 多条 asset 累加 count', () => {
    const inv = {
        success: 1,
        rgInventory: {
            '1': { id: '1', classid: 'c1', instanceid: 'i1', amount: '1' },
            '2': { id: '2', classid: 'c1', instanceid: 'i1', amount: '1' },
            '3': { id: '3', classid: 'c1', instanceid: 'i1', amount: '1' }
        },
        descriptions: [{ classid: 'c1', instanceid: 'i1', type: 'Trading Card', market_hash_name: 'c1name' }]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].count, 3);
    assert.equal(cards[0].assetids.length, 3);
});

test('parseInventoryCards: appid 三路解析（feeappid > 名称前缀 > appid 字段）', () => {
    const mk = (d) => P.parseInventoryCards({
        success: 1,
        rgInventory: { '1': { id: '1', classid: 'x', instanceid: 'y', amount: '1' } },
        descriptions: [Object.assign({ classid: 'x', instanceid: 'y', type: 'Trading Card' }, d)]
    })[0].appid;
    assert.equal(mk({ market_feeappid: '999', market_hash_name: '730-Name' }), '999');
    assert.equal(mk({ market_hash_name: '730-Name' }), '730');
    assert.equal(mk({ market_hash_name: 'Name no prefix', appid: '440' }), '440');
    assert.equal(mk({ market_hash_name: 'Name no prefix' }), '');
});

test('parseInventoryCards: foil 识别（名称 + tag）', () => {
    const mk = (d) => P.parseInventoryCards({
        success: 1,
        rgInventory: { '1': { id: '1', classid: 'x', instanceid: 'y', amount: '1' } },
        descriptions: [Object.assign({ classid: 'x', instanceid: 'y', type: 'Trading Card', market_hash_name: 'A' }, d)]
    })[0].foil;
    assert.equal(mk({ market_hash_name: 'Foil Trading Card' }), true);
    assert.equal(mk({ market_hash_name: '闪亮的卡牌' }), true);
    assert.equal(mk({ tags: [{ internal_name: 'cardborder_1' }] }), true);
    assert.equal(mk({ market_hash_name: 'Normal Card' }), false);
});

// ---------------------------------------------------------------------------
// v1.20.0 回归守卫：现代 Steam 库存格式（assets[] + descriptions[]）
//
// ★ Steam 社区库存接口的**现行线上格式**已经不是 rgInventory：
//   顶层 = assets[] + descriptions[]，description.type = "<游戏名> Trading Card"，
//   游戏 appid 落在 market_fee_app，闪卡靠 type 里的 "Foil" / cardborder_1 标签区分。
//   v1.20.0 之前只认 rgInventory + type === 'Trading Card'
//   → 真实浏览器里 parseInventoryCards 恒返回 []
//   → 交易浮窗永远「没有已持有的交易卡 / 可换出 0 种 / 可变现 $0.00」，
//     「找换卡 / 手动发起 / 对手池」三条链路同时失效。
//   下面的字段名与取值全部照 2026-11-19 实抓的线上响应（真实 assetid 已替换）。
// ---------------------------------------------------------------------------
const MODERN_DESC = (over) => Object.assign({
    appid: 753, classid: 'c1', instanceid: 'i1',
    name: 'Alyx Vance', type: 'Half-Life 2 Trading Card',
    market_name: 'Alyx Vance', market_hash_name: '220-Alyx Vance',
    market_fee_app: 220, tradable: 1, marketable: 1, commodity: 1,
    tags: [
        { category: 'droprate', internal_name: 'droprate_0', localized_tag_name: 'Common' },
        { category: 'Game', internal_name: 'app_220', localized_tag_name: 'Half-Life 2' },
        { category: 'cardborder', internal_name: 'cardborder_0', localized_tag_name: 'Normal' },
        { category: 'item_class', internal_name: 'item_class_2', localized_tag_name: 'Trading Card' }
    ]
}, over);
const MODERN_ASSET = (over) => Object.assign({
    appid: 753, contextid: '6', assetid: 'a1', classid: 'c1', instanceid: 'i1', amount: '1'
}, over);

test('v1.20.0 现代格式: assets+descriptions 必须能解析出卡牌（旧解析器恒返回 0 张）', () => {
    const inv = {
        success: 1,
        total_inventory_count: 2,
        more_items: false,
        assets: [MODERN_ASSET({ assetid: 'a1' }), MODERN_ASSET({ assetid: 'a2', classid: 'c2' })],
        descriptions: [
            MODERN_DESC({ classid: 'c1', instanceid: 'i1' }),
            MODERN_DESC({ classid: 'c2', instanceid: 'i1', name: 'G-Man', market_hash_name: '220-G-Man' })
        ]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 2, '现代格式必须解析出 2 张卡');
    assert.deepEqual(cards.map(c => c.key).sort(), ['c1_i1', 'c2_i1']);
});

test('v1.20.0 现代格式: 游戏 appid 取 market_fee_app（description.appid 恒为 753，不可用）', () => {
    const inv = {
        success: 1,
        assets: [MODERN_ASSET()],
        descriptions: [MODERN_DESC()]
    };
    const card = P.parseInventoryCards(inv)[0];
    assert.equal(card.appid, '220');
    assert.notEqual(card.appid, '753', '绝不能把社区库存自身的 appid 当成游戏 appid');
});

test('v1.20.0 现代格式: market_fee_app 缺失时用 Game 标签(app_NNN) 兜底', () => {
    const desc = MODERN_DESC({ market_fee_app: undefined });
    const card = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET()],
        descriptions: [desc]
    })[0];
    assert.equal(card.appid, '220');
});

test('v1.20.0 现代格式: Booster Pack / Profile Modifier 不是交易卡，必须排除', () => {
    const booster = MODERN_DESC({
        classid: 'b1', name: 'Team Fortress 2 Booster Pack',
        type: 'Booster Pack', market_hash_name: '440-Team Fortress 2 Booster Pack', market_fee_app: 440,
        tags: [
            { category: 'Game', internal_name: 'app_440', localized_tag_name: 'Team Fortress 2' },
            { category: 'item_class', internal_name: 'item_class_5', localized_tag_name: 'Booster Pack' }
        ]
    });
    const modifier = MODERN_DESC({
        classid: 'p1', name: 'Steam Deck Profile Modifier',
        type: 'Steam Deck Profile Modifier', market_hash_name: '1675200-Steam Deck Profile Modifier', market_fee_app: 1675200,
        tags: [
            { category: 'Game', internal_name: 'app_1675200', localized_tag_name: 'Steam Deck' },
            { category: 'item_class', internal_name: 'item_class_8', localized_tag_name: 'Profile Modifier' }
        ]
    });
    const cards = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET({ assetid: 'b1', classid: 'b1' }), MODERN_ASSET({ assetid: 'p1', classid: 'p1' })],
        descriptions: [booster, modifier]
    });
    assert.equal(cards.length, 0, 'Booster Pack 与 Profile Modifier 都不该被当成交易卡');
});

test('v1.20.0 现代格式: 闪卡识别（type 含 Foil / cardborder_1 标签）', () => {
    const foilDesc = MODERN_DESC({
        classid: 'f1', type: 'Dota 2 Foil Trading Card', name: 'Foil Card',
        market_hash_name: '570-Foil Card', market_fee_app: 570,
        tags: [
            { category: 'Game', internal_name: 'app_570', localized_tag_name: 'Dota 2' },
            { category: 'cardborder', internal_name: 'cardborder_1', localized_tag_name: 'Foil' },
            { category: 'item_class', internal_name: 'item_class_2', localized_tag_name: 'Trading Card' }
        ]
    });
    const cards = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET({ assetid: 'f1', classid: 'f1' })],
        descriptions: [foilDesc]
    });
    assert.equal(cards[0].foil, true);
    assert.equal(cards[0].type, 'foil', 'foil/normal 是配平分组维度，必须落到 type');
});

test('v1.20.0 现代格式: 同 classid 多条 asset 累加 count 与 assetids', () => {
    const inv = {
        success: 1,
        assets: [
            MODERN_ASSET({ assetid: 'a1' }),
            MODERN_ASSET({ assetid: 'a2' }),
            MODERN_ASSET({ assetid: 'a3' })
        ],
        descriptions: [MODERN_DESC()]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].count, 3);
    assert.deepEqual(cards[0].assetids, ['a1', 'a2', 'a3']);
});

test('v1.20.0 现代格式: 卡片名用干净的 name（不是带 appid 前缀的 market_hash_name）', () => {
    const card = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET()],
        descriptions: [MODERN_DESC()]
    })[0];
    assert.equal(card.name, 'Alyx Vance');
    assert.equal(card.hashName, '220-Alyx Vance');
});

test('v1.20.0 现代格式: 两种格式解析同一张卡必须得到同样的 key/appid/type（杜绝分叉实现）', () => {
    const legacy = P.parseInventoryCards({
        success: 1,
        rgInventory: { '1': { id: '1', classid: 'c1', instanceid: 'i1', amount: '1' } },
        descriptions: [{
            classid: 'c1', instanceid: 'i1', type: 'Trading Card',
            market_hash_name: '220-Alyx Vance', market_feeappid: '220'
        }]
    })[0];
    const modern = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET()],
        descriptions: [MODERN_DESC()]
    })[0];
    assert.equal(modern.key, legacy.key);
    assert.equal(modern.appid, legacy.appid);
    assert.equal(modern.type, legacy.type);
    assert.equal(modern.count, legacy.count);
});

test('v1.20.0 端到端: 现代格式库存 → 1:1 配平 → 报价链接不得含 undefined', () => {
    const mine = P.parseInventoryCards({
        success: 1,
        // c1 持有 2 张 = 富余（可给出）；c2 持有 1 张 = 不富余
        assets: [
            MODERN_ASSET({ assetid: '111', amount: '2' }),
            MODERN_ASSET({ assetid: '222', classid: 'c2', amount: '1' })
        ],
        descriptions: [
            MODERN_DESC({ classid: 'c1', instanceid: 'i1' }),
            MODERN_DESC({ classid: 'c2', instanceid: 'i1', name: 'G-Man', market_hash_name: '220-G-Man' })
        ]
    });
    const theirs = P.parseInventoryCards({
        success: 1,
        assets: [MODERN_ASSET({ assetid: '333', classid: 'c3', amount: '2' })],
        descriptions: [MODERN_DESC({ classid: 'c3', instanceid: 'i1', name: 'Barney', market_hash_name: '220-Barney' })]
    });
    const match = P.matchFriendCards(mine, theirs, { minSpare: 2 });
    assert.equal(match.canGive.length, 1);
    assert.equal(match.canGet.length, 1);
    const bal = P.balanceByType(match.canGive, match.canGet, 'AS_IS');
    const url = P.buildTradeOfferUrl('12345',
        bal.pairs.map(p => p.mine), bal.pairs.map(p => p.theirs));
    assert.ok(url.indexOf('undefined') < 0, '报价链接不得含 undefined，实际: ' + url);
    assert.match(url, /you%5B%5D=753\/6\/111/);
    assert.match(url, /them%5B%5D=753\/6\/333/);
});

// ---------------------------------------------------------------------------
// 增强 2：三态计算 computeBadgeTriState / computeMissingCards
// ---------------------------------------------------------------------------
test('computeCompleteSets: floor(持有/每套)，每套未知 → 0', () => {
    assert.equal(P.computeCompleteSets(10, 5), 2);
    assert.equal(P.computeCompleteSets(9, 5), 1);
    assert.equal(P.computeCompleteSets(5, 0), 0);
    assert.equal(P.computeCompleteSets(-1, 5), 0);
    assert.equal(P.computeCompleteSets(null, 5), 0);
});

test('computeBadgeTriState: 未满级套数够用 → available', () => {
    assert.deepEqual(P.computeBadgeTriState(2, 3, 5), { remain: 3, available: 3, surplus: 0 });
});

test('computeBadgeTriState: 套数超过剩余等级 → surplus 溢出', () => {
    assert.deepEqual(P.computeBadgeTriState(4, 3, 5), { remain: 1, available: 1, surplus: 2 });
    assert.deepEqual(P.computeBadgeTriState(5, 2, 5), { remain: 0, available: 0, surplus: 2 });
});

test('computeBadgeTriState: 满级且无套数 → 全 0', () => {
    assert.deepEqual(P.computeBadgeTriState(5, 0, 5), { remain: 0, available: 0, surplus: 0 });
    assert.deepEqual(P.computeBadgeTriState(0, 0, 5), { remain: 5, available: 0, surplus: 0 });
});

test('computeBadgeTriState: unknown/非法输入兜底为 0（unknown ≠ 0 纪律）', () => {
    assert.deepEqual(P.computeBadgeTriState(null, null, 5), { remain: 5, available: 0, surplus: 0 });
    assert.deepEqual(P.computeBadgeTriState(NaN, NaN, 5), { remain: 5, available: 0, surplus: 0 });
    assert.deepEqual(P.computeBadgeTriState(-1, -3, 5), { remain: 5, available: 0, surplus: 0 });
});

test('computeMissingCards: 缺卡数 = max(0, total - collected)', () => {
    assert.equal(P.computeMissingCards(5, 3), 2);
    assert.equal(P.computeMissingCards(5, 5), 0);
    assert.equal(P.computeMissingCards(5, 7), 0);
    assert.equal(P.computeMissingCards(-1, 3), 0);  // total 未知
    assert.equal(P.computeMissingCards(5, null), 5);
});

// ---------------------------------------------------------------------------
// 增强 3：好友换卡双向匹配 matchFriendCards
// ---------------------------------------------------------------------------
const card = (key, count) => ({ key, appid: key.slice(0, 3), name: 'N-' + key, count, foil: false });

test('matchFriendCards: 我的重复卡 + 对方没有 → 我可给出', () => {
    const r = P.matchFriendCards([card('A', 2)], [card('A', 0)], { minSpare: 2 });
    assert.equal(r.canGive.length, 1);
    assert.equal(r.canGive[0].key, 'A');
    assert.equal(r.canGet.length, 0);
});

test('matchFriendCards: 对方重复卡 + 我没有 → 我可获得', () => {
    const r = P.matchFriendCards([card('B', 0)], [card('B', 3)], { minSpare: 2 });
    assert.equal(r.canGet.length, 1);
    assert.equal(r.canGet[0].key, 'B');
    assert.equal(r.canGive.length, 0);
});

test('matchFriendCards: 双方都有 / 只有单张 → 不匹配（保守）', () => {
    const r = P.matchFriendCards([card('A', 1), card('C', 2)], [card('A', 2), card('C', 1)], { minSpare: 2 });
    assert.equal(r.canGive.length, 0);
    assert.equal(r.canGet.length, 0);
});

test('matchFriendCards: 双向互补都命中', () => {
    const r = P.matchFriendCards(
        [card('A', 3), card('B', 0)],
        [card('A', 0), card('B', 2)],
        { minSpare: 2 }
    );
    assert.deepEqual(r.canGive.map(c => c.key), ['A']);
    assert.deepEqual(r.canGet.map(c => c.key), ['B']);
    assert.equal(r.score, 2);
});

// ---------------------------------------------------------------------------
// 增强 5：appId 过滤 filterCardsByAppId
// ---------------------------------------------------------------------------
test('filterCardsByAppId: 空集合返回全部', () => {
    const cards = [card('730-a', 1), card('570-b', 1)];
    assert.equal(P.filterCardsByAppId(cards, []), cards);
    assert.equal(P.filterCardsByAppId(cards, null), cards);
});

test('filterCardsByAppId: 按 appid 集合过滤', () => {
    const cards = [
        { key: 'k1', appid: '730', count: 1 },
        { key: 'k2', appid: '570', count: 1 },
        { key: 'k3', appid: '730', count: 2 }
    ];
    const out = P.filterCardsByAppId(cards, ['730']);
    assert.equal(out.length, 2);
    assert.ok(out.every(c => c.appid === '730'));
});

test('parseAppIds: 解析逗号/空格/换行分隔的 appId', () => {
    assert.deepEqual(P.parseAppIds('730, 570\n440;10'), ['730', '570', '440', '10']);
    assert.deepEqual(P.parseAppIds('  730 ,, 570  '), ['730', '570']);
    assert.deepEqual(P.parseAppIds(''), []);
    assert.deepEqual(P.parseAppIds('abc,730,xyz'), ['730']);
});

// ---------------------------------------------------------------------------
// 增强 4：图表数据 computeBadgeStatusSummary
// ---------------------------------------------------------------------------
const game = (o) => Object.assign({
    appId: '1', gameName: 'G', status: 'progress', level: 0,
    maxCraftable: 0, surplusSets: 0, missingCards: 0, overallProgress: 0
}, o);

test('computeBadgeStatusSummary: 各状态计数', () => {
    const games = [
        game({ appId: '1', status: 'ready', maxCraftable: 2, level: 1 }),
        game({ appId: '2', status: 'ready', maxCraftable: 1, level: 0 }),
        game({ appId: '3', status: 'progress', missingCards: 2, level: 1 }),
        game({ appId: '4', status: 'progress', surplusSets: 1, level: 4 }),
        game({ appId: '5', status: 'locked' }),
        game({ appId: '6', status: 'maxed' })
    ];
    const s = P.computeBadgeStatusSummary(games);
    assert.equal(s.total, 6);
    assert.equal(s.craftable, 2);
    assert.equal(s.missing, 1);
    assert.equal(s.surplus, 1);
    assert.equal(s.locked, 1);
    assert.equal(s.maxed, 1);
});

test('computeBadgeStatusSummary: Top10 按 maxCraftable 降序，正数=a排b后', () => {
    const games = [
        game({ appId: 'low', status: 'ready', maxCraftable: 1 }),
        game({ appId: 'high', status: 'ready', maxCraftable: 5 }),
        game({ appId: 'mid', status: 'ready', maxCraftable: 3 })
    ];
    const s = P.computeBadgeStatusSummary(games);
    assert.deepEqual(s.top10.map(t => t.appId), ['high', 'mid', 'low']);
});

test('computeBadgeStatusSummary: Top10 上限 10', () => {
    const games = Array.from({ length: 15 }, (_, i) => game({ appId: String(i), status: 'ready', maxCraftable: i }));
    assert.equal(P.computeBadgeStatusSummary(games).top10.length, 10);
});

// ---------------------------------------------------------------------------
// 增强 4：SVG 环形图（移植 SGLVCharts.donutChart）
// ---------------------------------------------------------------------------
test('buildDonutSvg: 全 0 只画背景环，无扇段', () => {
    const svg = P.buildDonutSvg([{ value: 0, color: 'red', label: '溢出' }]);
    assert.match(svg, /<svg class="sbc-tri-donut"/);
    assert.equal((svg.match(/<circle /g) || []).length, 1); // 仅背景环
    assert.ok(svg.indexOf('<title>') < 0);
    assert.match(svg, /rgba\(255,255,255,0\.07\)/);
});

test('buildDonutSvg: 按比例分段，dasharray/dashoffset 累计 + tooltip', () => {
    const svg = P.buildDonutSvg([
        { value: 2, color: 'green', label: '可合成' },
        { value: 1, color: 'red', label: '溢出' },
        { value: 1, color: 'blue', label: '可补齐' }
    ], { size: 120, thickness: 18 });
    assert.equal((svg.match(/<circle /g) || []).length, 4); // 1 背景 + 3 扇段
    assert.match(svg, /stroke="green"/);
    assert.match(svg, /stroke="red"/);
    assert.match(svg, /stroke="blue"/);
    assert.match(svg, /stroke-dashoffset="0\.00"/);
    assert.match(svg, /<title>可合成 2<\/title>/);
    assert.match(svg, /<title>溢出 1<\/title>/);
    // viewBox 用 size，环半径 = size/2 - thickness/2 = 51，周长 ≈ 320.44；三段累计应回到周长
    assert.match(svg, /viewBox="0 0 120 120"/);
});

test('buildDonutSvg: 忽略 0 值段', () => {
    const svg = P.buildDonutSvg([
        { value: 1, color: 'green', label: '可合成' },
        { value: 0, color: 'red', label: '溢出' }
    ]);
    assert.equal((svg.match(/<circle /g) || []).length, 2); // 1 背景 + 1 扇段
    assert.ok(svg.indexOf('stroke="red"') < 0);
});

test('buildDonutSvg: 中心文字转义，防 label 注入', () => {
    const svg = P.buildDonutSvg([{ value: 1, color: 'green', label: '<b>x</b>' }],
        { centerText: '12<3', centerSub: '& 徽章' });
    assert.match(svg, /&lt;b&gt;x&lt;\/b&gt; 1/);           // tooltip 转义
    assert.match(svg, />12&lt;3<\/text>/);                   // 中心文字转义
    assert.match(svg, />&amp; 徽章<\/text>/);                // 副标题转义
    assert.ok(svg.indexOf('<b>') < 0);
});

test('buildDonutSvg: size/thickness 影响环几何', () => {
    const svg = P.buildDonutSvg([{ value: 1, color: 'green', label: 'A' }], { size: 100, thickness: 20 });
    assert.match(svg, /viewBox="0 0 100 100"/);
    assert.match(svg, /stroke-width="20"/);
    // r = 100/2 - 20/2 = 40，周长 = 2π·40 ≈ 251.33
    assert.match(svg, /stroke-dasharray="251\.33 0\.00"/);
});

// ---------------------------------------------------------------------------
// 增强 6：握手 caps
// ---------------------------------------------------------------------------
test('buildHandshakeCaps: 包含全部能力标签', () => {
    const caps = P.buildHandshakeCaps();
    ['inventory', 'badges', 'market', 'friends', 'ai', 'trade'].forEach(c => {
        assert.ok(caps.split(',').includes(c), 'caps 缺少 ' + c);
    });
});

// ---------------------------------------------------------------------------
// 增强 7：1:1 配平 balanceByType + 交易链接
// ---------------------------------------------------------------------------
const a = (key, type) => ({ key, type, assetid: 'asset-' + key });

test('balanceByType: 按 type 取 min 配平', () => {
    const mine = [a('m1', 'X'), a('m2', 'X'), a('m3', 'Y')];
    const theirs = [a('t1', 'X'), a('t2', 'Y'), a('t3', 'Y')];
    const r = P.balanceByType(mine, theirs, 'AS_IS');
    assert.equal(r.pairs.length, 2);  // X:1 对, Y:1 对
    assert.equal(r.mineLeft.length, 1);
    assert.equal(r.theirLeft.length, 1);
    assert.ok(r.pairs.every(p => p.mine.type === p.theirs.type));
});

test('balanceByType: SORT 按数字 classid 降序（确定性，贴合 STM ORDER=SORT）', () => {
    const mine = [a('100', 'X'), a('999', 'X'), a('500', 'X')];
    const theirs = [a('200', 'X'), a('888', 'X'), a('400', 'X')];
    const r = P.balanceByType(mine, theirs, 'SORT');
    assert.deepEqual(r.pairs.map(p => p.mine.key), ['999', '500', '100']);
    assert.deepEqual(r.pairs.map(p => p.theirs.key), ['888', '400', '200']);
});

test('balanceByType: AS_IS 保持原序', () => {
    const mine = [a('m1', 'X'), a('m2', 'X')];
    const theirs = [a('t1', 'X'), a('t2', 'X')];
    assert.deepEqual(P.balanceByType(mine, theirs, 'AS_IS').pairs.map(p => p.mine.key), ['m1', 'm2']);
});

test('balanceByType: RANDOM 注入 rng 可确定性 + 不改变配对数', () => {
    const mine = [a('m1', 'X'), a('m2', 'X'), a('m3', 'X')];
    const theirs = [a('t1', 'X'), a('t2', 'X'), a('t3', 'X')];
    const r0 = P.balanceByType(mine, theirs, 'RANDOM', () => 0);
    const r1 = P.balanceByType(mine, theirs, 'RANDOM', () => 0.999);
    assert.equal(r0.pairs.length, 3);
    assert.equal(r1.pairs.length, 3);
    assert.deepEqual(r0.pairs.map(p => p.mine.key), r1.pairs.map(p => p.mine.key));
});

test('balanceByType: 单侧为空 → 无配对', () => {
    assert.equal(P.balanceByType([], [a('t', 'X')], 'AS_IS').pairs.length, 0);
    assert.equal(P.balanceByType([a('m', 'X')], [], 'AS_IS').pairs.length, 0);
});

test('steamId64ToAccountId: steamID64 → accountid', () => {
    // 76561197960265728 是 steamID64 的 accountid 起点
    assert.equal(P.steamId64ToAccountId('76561198142011559'), String(76561198142011559 - 76561197960265728));
    assert.equal(P.steamId64ToAccountId('76561197960265728'), '0');
    assert.equal(P.steamId64ToAccountId('bad'), '');
    assert.equal(P.steamId64ToAccountId('123'), '');
});

test('buildTradeOfferUrl: 拼接 you/them 资产，不自动提交', () => {
    const url = P.buildTradeOfferUrl('76561198142011559', [a('m1', 'X'), a('m2', 'X')], [a('t1', 'X')]);
    assert.ok(url.indexOf('partner=76561198142011559') >= 0);
    assert.equal((url.match(/you%5B%5D=/g) || []).length, 2);
    assert.equal((url.match(/them%5B%5D=/g) || []).length, 1);
    assert.ok(url.indexOf('753/6/') >= 0);
    assert.ok(url.indexOf('/send') < 0, '不得包含自动提交路径');
});

// ---------------------------------------------------------------------------
// 回归守卫：真实库存结构端到端（防「测试造的字段」与「线上真实字段」分叉）
// ---------------------------------------------------------------------------
const realInv = (assets, descs) => ({ success: 1, rgInventory: assets, descriptions: descs });
const R = (id, classid, instanceid, amount) => ({ id, classid, instanceid, amount });
const D = (classid, instanceid, name, foilTag) => {
    const d = { classid, instanceid, type: 'Trading Card', market_hash_name: name };
    if (foilTag) d.tags = [{ internal_name: 'cardborder_1' }];
    return d;
};

test('端到端: 真实库存结构生成的交易链接不得含 undefined（assetid 字段名守卫）', () => {
    const mine = P.parseInventoryCards(realInv(
        { '111': R('111', 'ca', 'ia', '2'), '222': R('222', 'cb', 'ib', '1') },
        [D('ca', 'ia', '730-CardA'), D('cb', 'ib', '730-CardB')]
    ));
    const theirs = P.parseInventoryCards(realInv(
        { '333': R('333', 'cc', 'ic', '2') },
        [D('cc', 'ic', '730-CardC')]
    ));
    const match = P.matchFriendCards(mine, theirs, { minSpare: 2 });
    assert.equal(match.canGive.length, 1);   // 我多余的 A
    assert.equal(match.canGet.length, 1);    // 我缺的 C
    const bal = P.balanceByType(match.canGive, match.canGet, 'AS_IS');
    assert.equal(bal.pairs.length, 1);
    const url = P.buildTradeOfferUrl('12345',
        bal.pairs.map(p => p.mine), bal.pairs.map(p => p.theirs));
    assert.ok(url.indexOf('undefined') < 0, '真实库存生成的链接不得含 undefined，实际: ' + url);
    assert.match(url, /you%5B%5D=753\/6\/111/, '应使用我方真实 assetid 111');
    assert.match(url, /them%5B%5D=753\/6\/333/, '应使用对方真实 assetid 333');
});

test('pickAssetId: 兼容 assetid 单数与 assetids 数组，无效返回空', () => {
    assert.equal(P.pickAssetId({ assetid: '555' }), '555');
    assert.equal(P.pickAssetId({ assetids: ['777', '888'] }), '777');
    assert.equal(P.pickAssetId({ assetid: '1', assetids: ['2'] }), '1');  // 单数优先
    assert.equal(P.pickAssetId({ assetids: [] }), '');
    assert.equal(P.pickAssetId({}), '');
    assert.equal(P.pickAssetId(null), '');
});

test('buildTradeOfferUrl: 跳过无 assetid 的资产，绝不生成 undefined', () => {
    const url = P.buildTradeOfferUrl('123', [{ assetids: ['111'] }, { name: 'no-id' }], [{}]);
    assert.match(url, /you%5B%5D=753\/6\/111/);
    assert.ok(url.indexOf('undefined') < 0);
    assert.equal((url.match(/you%5B%5D=/g) || []).length, 1);  // 无 id 的被跳过
    assert.equal((url.match(/them%5B%5D=/g) || []).length, 0); // 对方无 id 被跳过
});

test('parseInventoryCards: 产出 type 字段(foil/normal)供 balanceByType 按类型配平', () => {
    const cards = P.parseInventoryCards(realInv(
        { '1': R('1', 'x', 'y', '1'), '2': R('2', 'f', 'g', '1') },
        [D('x', 'y', '730-Normal'), D('f', 'g', '730-Special', true)]
    ));
    const normal = cards.find(c => c.classid === 'x');
    const foil = cards.find(c => c.classid === 'f');
    assert.equal(normal.type, 'normal');
    assert.equal(foil.type, 'foil');
});

test('balanceByType: 真实卡牌按 foil/normal 分组，普通卡不与闪卡配平', () => {
    const inv = realInv(
        { '1': R('1', 'n', 'i', '2'), '2': R('2', 'f', 'i', '2') },
        [D('n', 'i', '730-Normal'), D('f', 'i', '730-Foil', true)]
    );
    const cards = P.parseInventoryCards(inv);
    const normal = cards.find(c => c.type === 'normal');
    const foil = cards.find(c => c.type === 'foil');
    // 我方普通卡 + 对方闪卡 → 类型不同，不应配平
    const r = P.balanceByType([normal], [foil], 'AS_IS');
    assert.equal(r.pairs.length, 0);
    assert.equal(r.mineLeft.length, 1);
    assert.equal(r.theirLeft.length, 1);
});

// ---------------------------------------------------------------------------
// v1.17.2：生产链路回归（跨页合并 → 好友匹配 → 1:1 配平 → 报价链接）
//
// ★ 这组断言专门盯 v1.17.1 的阻断缺陷：
//   parseInventoryCards 产出了 type（foil/normal），但生产链路的跨页 merge 只挑了
//   7 个字段、漏掉 type → myInventory 里 type 全是 undefined →
//   balanceByType 按 c.type 分组时我方组键与对方组键不交集 → pairs 恒为 0 →
//   「1:1 选卡配平 → tradeoffer 链接」在真实浏览器 100% 失效。
//   v1.17.0 的用例只喂 parseInventoryCards 的**直出**结构，结构上抓不到这个 bug。
//   现在：合并抽成纯函数 mergeInventoryCards，生产与测试走同一条路径。
// ---------------------------------------------------------------------------
test('mergeInventoryCards: 合并后必须透传 type（foil/normal 分组维度）', () => {
    const cards = P.parseInventoryCards(realInv(
        { '1': R('1', 'n', 'i', '2'), '2': R('2', 'f', 'i', '1') },
        [D('n', 'i', '730-Normal'), D('f', 'i', '730-Foil', true)]
    ));
    const merged = P.mergeInventoryCards(cards);
    const normal = merged.find(c => c.classid === 'n');
    const foil = merged.find(c => c.classid === 'f');
    assert.equal(normal.type, 'normal');
    assert.equal(foil.type, 'foil');
});

test('mergeInventoryCards: 同 key 跨页累加 count 与 assetids', () => {
    const cards = P.parseInventoryCards(realInv(
        { '1': R('1', 'c', 'i', '1') },
        [D('c', 'i', '730-C')]
    ));
    const page1 = cards.map(c => Object.assign({}, c, { count: 1, assetids: ['1'] }));
    const page2 = cards.map(c => Object.assign({}, c, { count: 2, assetids: ['2', '3'] }));
    const merged = P.mergeInventoryCards(page1.concat(page2));
    assert.equal(merged.length, 1);
    assert.equal(merged[0].count, 3);
    assert.deepEqual(Array.from(merged[0].assetids), ['1', '2', '3']);
});

test('mergeInventoryCards: 空输入返回空数组', () => {
    assert.deepEqual(P.mergeInventoryCards(null), []);
    assert.deepEqual(P.mergeInventoryCards([]), []);
});

test('生产链路回归: 跨页合并 → 好友匹配 → 1:1 配平 → 报价链接必须能配出对', () => {
    // 我方：普通卡 2 张（可给）+ 闪卡 1 张；对方：普通卡 2 张（缺）+ 闪卡 2 张
    const mine = P.mergeInventoryCards(P.parseInventoryCards(realInv(
        { '111': R('111', 'ca', 'ia', '2'), '222': R('222', 'cb', 'ib', '1') },
        [D('ca', 'ia', '730-CardA'), D('cb', 'ib', '730-FoilB', true)]
    )));
    const theirs = P.parseInventoryCards(realInv(
        { '333': R('333', 'cc', 'ic', '2') },
        [D('cc', 'ic', '730-CardC')]
    ));

    const m = P.matchFriendCards(mine, theirs, { minSpare: 2 });
    assert.equal(m.canGive.length, 1, '我方应识别出可给出的普通卡');
    assert.equal(m.canGet.length, 1, '对方应识别出可获取的普通卡');

    const bal = P.balanceByType(m.canGive, m.canGet, 'AS_IS');
    assert.equal(bal.pairs.length, 1, '合并后的库存必须能配出至少 1 对（v1.17.1 恒为 0）');

    const url = P.buildTradeOfferUrl('181745824',
        bal.pairs.map(p => p.mine), bal.pairs.map(p => p.theirs));
    assert.ok(url.indexOf('tradeoffer/new/') > 0);
    assert.ok(url.indexOf('753/6/111') > 0, '应带上我方 assetid');
    assert.ok(url.indexOf('753/6/333') > 0, '应带上对方 assetid');
    assert.ok(url.indexOf('undefined') < 0);
});

test('生产链路回归: 闪卡与普通卡仍互不配平（合并后依然按 type 分组）', () => {
    const mine = P.mergeInventoryCards(P.parseInventoryCards(realInv(
        { '111': R('111', 'ca', 'ia', '2') },
        [D('ca', 'ia', '730-FoilA', true)]
    )));
    const theirs = P.parseInventoryCards(realInv(
        { '333': R('333', 'cc', 'ic', '2') },
        [D('cc', 'ic', '730-NormalC')]
    ));
    const m = P.matchFriendCards(mine, theirs, { minSpare: 2 });
    const bal = P.balanceByType(m.canGive, m.canGet, 'AS_IS');
    assert.equal(bal.pairs.length, 0, '闪卡不得与普通卡配平');
});

// ---------------------------------------------------------------------------
// v1.17.2：环形图互斥分区（同一游戏不得被重复计入）
// ---------------------------------------------------------------------------
test('computeBadgeStatusSummary: 分区互斥且总和等于总徽章数', () => {
    const games = [
        { appId: '1', gameName: 'A', status: 'ready', maxCraftable: 3, surplusSets: 2, missingCards: 0 },
        { appId: '2', gameName: 'B', status: 'ready', maxCraftable: 1, surplusSets: 0, missingCards: 0 },
        { appId: '3', gameName: 'C', status: 'locked', maxCraftable: 0, surplusSets: 1, missingCards: 4 },
        { appId: '4', gameName: 'D', status: 'locked', maxCraftable: 0, surplusSets: 0, missingCards: 2 },
        { appId: '5', gameName: 'E', status: 'maxed', maxCraftable: 0, surplusSets: 0, missingCards: 0 }
    ];
    const s = P.computeBadgeStatusSummary(games);
    const p = s.partition;
    const sum = p.craftable + p.surplus + p.missing + p.maxed + p.locked;
    assert.equal(sum, s.total, '分区之和必须等于总徽章数（不得重复计入）');
    assert.equal(p.craftable, 2);
    assert.equal(p.surplus, 1);
    assert.equal(p.missing, 1);
    assert.equal(p.maxed, 1);
    assert.equal(p.locked, 0);
    assert.equal(s.overlap, 1, '「可合成且溢出」的重叠数应被单独记下来');
});

test('computeBadgeStatusSummary: 原始计数保持（溢出/缺卡是正交维度）', () => {
    const games = [
        { appId: '1', gameName: 'A', status: 'ready', maxCraftable: 3, surplusSets: 2, missingCards: 0 },
        { appId: '2', gameName: 'B', status: 'locked', maxCraftable: 0, surplusSets: 1, missingCards: 4 }
    ];
    const s = P.computeBadgeStatusSummary(games);
    assert.equal(s.craftable, 1);
    assert.equal(s.surplus, 2);
    assert.equal(s.missing, 1);
});

// ---------------------------------------------------------------------------
// v1.17.2：好友库存三态判定（429 不得伪装成「库存私密」）
// ---------------------------------------------------------------------------
test('classifyFriendInventory: 429 → 限流（不是私密）', () => {
    const r = P.classifyFriendInventory(null, new Error('HTTP 429'));
    assert.equal(r.rateLimited, true);
    assert.equal(r.private, false, '限流绝不能标成私密（会得出「没有互补卡」的假结论）');
    assert.ok(r.error.indexOf('429') >= 0);
});

test('classifyFriendInventory: 其它网络错误 → 错误态（仍不是私密）', () => {
    const r = P.classifyFriendInventory(null, new Error('Network error'));
    assert.equal(r.rateLimited, false);
    assert.equal(r.private, false);
    assert.ok(r.error.length > 0);
});

test('classifyFriendInventory: success!==1 → 私密', () => {
    const r = P.classifyFriendInventory({ success: 0 }, null);
    assert.equal(r.private, true);
    assert.equal(r.rateLimited, false);
    assert.equal(r.error, '');
});

test('classifyFriendInventory: 正常响应 → 无错误', () => {
    const r = P.classifyFriendInventory({ success: 1 }, null);
    assert.equal(r.private, false);
    assert.equal(r.rateLimited, false);
    assert.equal(r.error, '');
});

// ---------------------------------------------------------------------------
// v1.17.2：库存缓存载荷（必须写过滤前的完整库存）
// ---------------------------------------------------------------------------
test('buildInventoryCachePayload: 写的是完整库存而不是过滤后的子集', () => {
    const full = [{ key: 'a', count: 2 }, { key: 'b', count: 1 }];
    const filtered = [{ key: 'a', count: 2 }];
    const payload = P.buildInventoryCachePayload(full, 12345);
    assert.equal(payload.cards.length, 2, '缓存必须包含全部卡种');
    assert.equal(payload.cards === filtered, false);
    assert.equal(payload.appIds, null);
    assert.equal(payload.fetchedAt, 12345);
});

test('buildInventoryCachePayload: 空库存也返回合法载荷', () => {
    const payload = P.buildInventoryCachePayload(null, 0);
    assert.deepEqual(payload.cards, []);
    assert.equal(payload.fetchedAt, 0);
});

// ---------------------------------------------------------------------------
// v1.17.2：执行层接线（生产代码必须真的调用上面这些纯函数）
// ⚠ 纯逻辑测试碰不到执行层 —— 没有这几条，「生产没用纯函数」照样全绿。
// ---------------------------------------------------------------------------
test('执行层接线: 跨页合并走 SBCPure.mergeInventoryCards', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    // ★ v1.21.0：合并/三态判定已下沉到共用扫描器 scanInventoryCards，
    //   断言跟着生产结构走 —— 但守护的意图不变。
    const scan = fnBody(code, 'scanInventoryCards');
    assert.match(scan, /SBCPure\.mergeInventoryCards\(allCards\)/,
        '生产代码必须调用纯函数合并（否则 merge 丢 type 的老 bug 会复活）');
    assert.match(scan, /SBCPure\.classifyFriendInventory/,
        '好友扫描必须走 classifyFriendInventory（否则 429 又会被伪装成私密）');
    assert.ok(code.indexOf('SBCPure.buildInventoryCachePayload(fullCards') >= 0,
        '缓存必须走 buildInventoryCachePayload（否则又会把过滤后的残缺库存写进缓存）');
});

// ---------------------------------------------------------------------------
// v1.21.0：好友 / 手动对手的库存扫描必须翻页
// ★ 这条守卫守的是一个真实缺陷：好友路径此前只拉第一页（count=2000），
//   社区物品超过 2000 件的好友其卡牌清单被静默截断 → 配平基于残缺库存
//   → 得出「对方没有这张卡」的假结论，且没有任何提示。
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 好友/手动对手库存必须翻页（不得只拉第一页）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const scanner = fnBody(code, 'scanInventoryCards');
    assert.match(scanner, /start_assetid/, '扫描器必须用游标翻页');
    assert.match(scanner, /more_items/, '扫描器必须按 more_items 判定还有没有下一页');
    assert.match(scanner, /last_assetid/, '扫描器必须按 last_assetid 推进游标');

    const friend = fnBody(code, 'fetchFriendTradeMatches');
    // ★ 断言必须是「真的 await 了扫描器」+「真的用了扫描结果」——
    //   只断言函数体里出现过 scanInventoryCards 这个词，会被
    //   `if (0) scanInventoryCards(...)` 这种死代码骗过（变异验证已实测过）。
    assert.match(friend, /await scanInventoryCards\(/, '好友扫描必须 await 共用翻页扫描器');
    assert.match(friend, /scan\.cards/, '必须使用扫描器返回的卡牌清单');
    assert.ok(!/inventory\/[^']*\/753\/6/.test(friend),
        '好友扫描不得自己拼单页 URL（只拉第一页 → 大库存好友的卡被静默截断）');

    const partner = fnBody(code, 'fetchPartnerTradeCards');
    assert.match(partner, /await scanInventoryCards\(/, '手动对手扫描必须 await 共用翻页扫描器');
    assert.match(partner, /scan\.cards/, '必须使用扫描器返回的卡牌清单');
    assert.ok(!/inventory\/[^']*\/753\/6/.test(partner),
        '手动对手扫描不得自己拼单页 URL');
});

// ---------------------------------------------------------------------------
// v1.21.0：报价页参考价请求节流
// ★ 真实缺陷：节流条件写成「距上次请求 < 60s **且** 已收到回包」，
//   而市场脚本不在场时回包永远不来 → 条件恒假 → 每 3 秒（面板轮询）重发一次。
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 报价页参考价请求必须按时间戳节流（不得每 3 秒重发）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const req = fnBody(code, 'requestTradeCardPrices');
    assert.match(req, /_tradePriceReqAt\s*<\s*60000/, '必须按时间戳节流');
    assert.ok(!/_tradePriceReqAt\s*<\s*60000\s*&&\s*_tradePagePrices/.test(req),
        '节流条件不得依赖「已收到回包」——市场脚本不在场时那永远为假 → 请求风暴');
});

// ---------------------------------------------------------------------------
// v1.21.0：库存缓存按账号分区
// ★ 真实缺陷：缓存键固定为 'sbc_my_inventory_v2'，载荷里没有 steamId
//   → 换登另一个 Steam 账号后，交易浮窗展示的是**上一个账号**的卡，
//     并据此配平报价 → 跨账号数据污染。
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 库存缓存按账号分区（换账号不得复用上个账号的库存）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const payload = fnBody(code, 'buildInventoryCachePayload');
    assert.match(payload, /steamId/, '缓存载荷必须带 steamId');
    const restore = fnBody(code, 'restoreInventoryFromCache');
    assert.match(restore, /cached\.steamId/, '恢复缓存时必须核对归属账号');
    assert.match(restore, /cachedSid !== curSid/, '账号不一致时必须拒绝复用缓存');
});

// ---------------------------------------------------------------------------
// v1.21.0：报价链接必须带 token
// ★ 真实缺陷：sbcParseTradeTarget 一直能解析出 token，但 buildTradeOfferUrl
//   从来不拼 → 链接永远是「好友限定」版本，陌生人（ASF bot）根本开不出报价页。
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 报价链接必须带 token（否则陌生人开不出报价页）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const build = fnBody(code, 'buildTradeOfferUrl');
    assert.match(build, /token=/, 'buildTradeOfferUrl 必须拼 token 参数');
    assert.match(build, /if \(token\)/, 'token 缺省时不得拼出空的 token=');
    // 解析出来的 token 必须真的被用上
    const manual = fnBody(code, 'startManualTradeWith');
    assert.match(manual, /token:\s*parsed\.token/, '手动发起必须把解析出的 token 传给配对对象');
    const bot = codeOf('steam-badges-card-view.user.js');
    assert.match(bot, /tradeToken:\s*String\(b\.TradeToken/, 'ASF bot 列表必须带上 TradeToken');
    const offer = fnBody(codeOf('steam-badges-card-view.user.js'), 'buildBalancedOffer');
    assert.match(offer, /match\.token/, '报价生成必须把 match.token 传给 URL');
});

// ---------------------------------------------------------------------------
// v1.21.0：报价页「按方案加卡」——只加物品，绝不自动发送（SSA）
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 报价页按方案加卡存在，且绝不自动发送（SSA）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.match(code, /function applyTradePlanInPage/, '缺少报价页加卡执行层');
    const apply = fnBody(code, 'applyTradePlanInPage');
    assert.match(apply, /MoveItemToTrade/, '必须走 Steam 原生加卡接口');
    assert.match(apply, /sbcResolveTradePlan/, '必须用纯函数解析方案 → element 列表');
    // ★ SSA 铁律：整个脚本都不得出现自动发送
    assert.ok(!/ToggleReady|ConfirmTradeOffer/.test(code),
        '违反 SSA：脚本不得出现 ToggleReady / ConfirmTradeOffer（绝不自动发送）');
    // 能力探测：拿不到接口必须降级提示，不能硬闯
    assert.match(apply, /MoveItemToTrade\s*!==\s*'function'/, '必须做能力探测（接口缺失时降级提示）');
    // 类型不对等必须中止
    assert.match(apply, /typeMismatch/, '类型对不上必须中止，不得硬加');
});

// ---------------------------------------------------------------------------
// v1.21.0：换卡建议必须走 hashName 匹配键空间
// ★ 真实缺陷：对方卡的 key 写的是 market_hash_name，却用 classid_instanceid
//   去匹配 → 两个键空间永不相交 → 建议恒为「任意配对」。
// ---------------------------------------------------------------------------
test('v1.21.0 接线: 报价页换卡建议必须按 market_hash_name 匹配', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const suggest = fnBody(code, 'renderTradeSwapSuggestions');
    assert.match(suggest, /matchBy:\s*'hashName'/, '换卡建议必须按 market_hash_name 匹配');
    assert.match(suggest, /hashName:/, '对方卡必须带 hashName 字段供匹配');
});

// ---------------------------------------------------------------------------
// v1.18.0：1:1 换卡配对 sbcMatchTradePairs
//
// ★ 核心价值：对方**只有 1 张**卡时也能配平（旧 matchFriendCards 要求双方 count>=2，直接换不成）
//   我给 A（我 count>=2 富余、对方缺 A）→ 我得 B（对方有 B、我缺 B）→ 双方数量净变化为 0
// ---------------------------------------------------------------------------
const CARD = (key, count, type, assetids) => ({
    key, classid: key.split('_')[0], instanceid: key.split('_')[1] || '0',
    appid: '730', name: '730-' + key, foil: type === 'foil', type: type || 'normal',
    count, assetids: assetids || []
});

test('sbcMatchTradePairs: 对方只有 1 张也能配平（旧算法做不到）', () => {
    const mine = [CARD('c1_i1', 2, 'normal', ['11', '12'])];      // 我有 2 张普通卡（富余 1）
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];           // 对方只有 1 张
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2 });
    assert.equal(r.pairs.length, 1, '对方 1 张也应能配成 1:1');
    assert.equal(r.pairs[0].type, 'normal');
});

test('sbcMatchTradePairs: 我送出的必须是富余（count=1 不送）', () => {
    const mine = [CARD('c1_i1', 1, 'normal', ['11'])];             // 只有 1 张，送出去就没了
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2 });
    assert.equal(r.pairs.length, 0, '自己唯一的卡不能送（会亏）');
});

test('sbcMatchTradePairs: 对方也有我送出的那张 → 不构成 1:1（对方不缺）', () => {
    const mine = [CARD('c1_i1', 2, 'normal', ['11', '12'])];
    const theirs = [CARD('c1_i1', 1, 'normal', ['22'])];           // 对方也有 c1
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2 });
    assert.equal(r.pairs.length, 0);
});

test('sbcMatchTradePairs: 闪卡与普通卡互不配平', () => {
    const mine = [CARD('c1_i1', 2, 'foil', ['11', '12'])];         // 我的是闪卡
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];           // 对方的是普通卡
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2 });
    assert.equal(r.pairs.length, 0, '闪卡不得与普通卡配平');
});

test('sbcMatchTradePairs: 配对落到具体 assetid（报价链接要能直接用）', () => {
    const mine = [CARD('c1_i1', 2, 'normal', ['11', '12'])];
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS' });
    assert.equal(r.pairs[0].mine.assetid, '11');
    assert.equal(r.pairs[0].theirs.assetid, '22');
});

test('sbcMatchTradePairs: SORT 取 assetid 降序首张（老的先送，与 STM 同口径）', () => {
    const mine = [CARD('c1_i1', 3, 'normal', ['11', '13', '12'])];
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'SORT' });
    assert.equal(r.pairs[0].mine.assetid, '13', '应选最大的 assetid');
});

test('sbcMatchTradePairs: RANDOM 可注入 rng（确定性可测）', () => {
    const mine = [CARD('c1_i1', 3, 'normal', ['11', '12', '13'])];
    const theirs = [CARD('c2_i2', 1, 'normal', ['22'])];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'RANDOM', rng: () => 0.99 });
    assert.equal(r.pairs.length, 1);
    assert.ok(['11', '12', '13'].indexOf(r.pairs[0].mine.assetid) >= 0);
});

test('sbcMatchTradePairs: 配平数量取双方较小值，多余的进 left', () => {
    const mine = [CARD('a_1', 3, 'normal', ['1']), CARD('b_1', 3, 'normal', ['2'])];
    const theirs = [CARD('c_1', 1, 'normal', ['3'])];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2 });
    assert.equal(r.pairs.length, 1);
    assert.equal(r.mineLeft.length, 1, '另一张富余卡应留在 mineLeft');
});

test('sbcMatchTradePairs: 空输入返回空结果', () => {
    const r = P.sbcMatchTradePairs(null, null, {});
    assert.equal(r.pairs.length, 0);
    assert.equal(r.canGive.length, 0);
    assert.equal(r.canGet.length, 0);
});

// ---------------------------------------------------------------------------
// v1.18.0：报价摘要 sbcSummarizeTradeOffer
// ---------------------------------------------------------------------------
test('sbcSummarizeTradeOffer: 交易卡按 appid=753 + contextid=6 判定', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: 'Trading Card' }],
        [{ appid: '753', contextid: '6', assetid: '2', type: 'Trading Card' },
         { appid: '730', contextid: '2', assetid: '3', type: 'Weapon' }]
    );
    assert.equal(s.cardCount.me, 1);
    assert.equal(s.cardCount.them, 1);
    assert.equal(s.them.others.length, 1, '非交易卡进 others');
    assert.equal(s.balanced, true);
});

test('sbcSummarizeTradeOffer: 数量不对等 → 明确指出', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: 'Trading Card' },
         { appid: '753', contextid: '6', assetid: '2', type: 'Trading Card' }],
        [{ appid: '753', contextid: '6', assetid: '3', type: 'Trading Card' }]
    );
    assert.equal(s.balanced, false);
    assert.ok(s.issues.join(' ').indexOf('数量不对等') >= 0);
});

test('sbcSummarizeTradeOffer: 闪卡数量不等 → 单独指出', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: 'Foil Trading Card' }],
        [{ appid: '753', contextid: '6', assetid: '2', type: 'Trading Card' }]
    );
    assert.equal(s.balanced, false);
    assert.ok(s.issues.join(' ').indexOf('闪卡不对等') >= 0);
});

test('sbcSummarizeTradeOffer: 类型未知 → 只提示，不误判（unknown ≠ 0）', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: '' }],
        [{ appid: '753', contextid: '6', assetid: '2', type: '' }]
    );
    assert.equal(s.balanced, true, '类型未知不得判成「不对等」');
    assert.equal(s.issues.length, 0);
    assert.ok(s.notes.join(' ').indexOf('类型未知') >= 0);
});

// ---------------------------------------------------------------------------
// v1.18.0：交易对手解析 sbcParseTradeTarget
// ---------------------------------------------------------------------------
test('sbcParseTradeTarget: 裸 steamID64', () => {
    const r = P.sbcParseTradeTarget('76561198000000000');
    assert.equal(r.steamId64, '76561198000000000');
    assert.equal(r.source, 'steamid64');
    assert.ok(r.accountId.length > 0);
});

test('sbcParseTradeTarget: 交易链接 → accountId + token', () => {
    const r = P.sbcParseTradeTarget('https://steamcommunity.com/tradeoffer/new/?partner=12345678&token=AbCdEf');
    assert.equal(r.accountId, '12345678');
    assert.equal(r.token, 'AbCdEf');
    assert.equal(r.source, 'trade-url');
    assert.equal(r.steamId64, String(12345678 + 76561197960265728));
});

test('sbcParseTradeTarget: 个人主页链接', () => {
    const r = P.sbcParseTradeTarget('https://steamcommunity.com/profiles/76561198000000000/badges');
    assert.equal(r.steamId64, '76561198000000000');
    assert.equal(r.source, 'profile-url');
});

test('sbcParseTradeTarget: 认不出来 → null（不猜）', () => {
    assert.equal(P.sbcParseTradeTarget('abc'), null);
    assert.equal(P.sbcParseTradeTarget(''), null);
    assert.equal(P.sbcParseTradeTarget(null), null);
    assert.equal(P.sbcParseTradeTarget('https://steamcommunity.com/id/vanity'), null, '自定义 URL 无法反解 steamID64');
});

// ---------------------------------------------------------------------------
// v1.18.0：托管期 sbcEscrowInfo
// ---------------------------------------------------------------------------
test('sbcEscrowInfo: 15 天托管如实标出', () => {
    const r = P.sbcEscrowInfo(15, 0);
    assert.equal(r.myDays, 15);
    assert.equal(r.theirDays, 0);
    assert.equal(r.hasHold, true);
    assert.ok(r.my.indexOf('15 天') >= 0);
    assert.ok(r.their.indexOf('无交易托管期') >= 0);
});

test('sbcEscrowInfo: 未知（undefined）→ null，不当成 0 天', () => {
    const r = P.sbcEscrowInfo(undefined, undefined);
    assert.equal(r.myDays, null);
    assert.equal(r.theirDays, null);
    assert.equal(r.my, '');
    assert.equal(r.hasHold, false);
});

// ---------------------------------------------------------------------------
// v1.18.0：执行层接线守卫（函数体切片 —— 注释骗不过）
// ---------------------------------------------------------------------------
function stripCodeComments(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}
function codeOf(file) {
    return stripCodeComments(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
}
/** 按大括号配对截取真实函数体 */
function fnBody(code, name) {
    const re = new RegExp('^([ \\t]*)(?:async[ \\t]+)?function[ \\t]+' + name + '[ \\t]*\\(', 'm');
    const m = re.exec(code);
    assert.ok(m, '主脚本缺少函数: ' + name);
    let i = code.indexOf('{', m.index);
    assert.ok(i > 0);
    let depth = 0;
    for (let j = i; j < code.length; j++) {
        const ch = code[j];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) return code.slice(m.index, j + 1); }
    }
    assert.fail('函数体括号未闭合: ' + name);
}

test('接线: @match 覆盖交易报价页', () => {
    // 注意：@match 是**行注释**，必须读原始源码（剥注释会把它一起剥掉）
    const raw = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
    assert.ok(raw.indexOf('// @match        https://steamcommunity.com/tradeoffer/*') >= 0,
        '报价页增强必须有 @match，否则根本不会注入');
});

test('接线: init() 走报价页独立分支（且会恢复库存缓存）', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'init');
    assert.match(body, /tradeoffer/, 'init 必须按路径分流到报价页');
    assert.match(body, /test\(location\.pathname\)/, '必须按 location.pathname 分流');
    assert.match(body, /restoreInventoryFromCache/, '报价页要先恢复库存缓存（跨页面加载内存态已失）');
    assert.match(body, /initTradePageEnhancer/);
});

test('接线: 报价状态读取有降级（读不到就如实说明，不假装成功）', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'readTradeOfferState');
    assert.match(body, /g_rgCurrentTradeStatus/, '必须读 Steam 的报价状态对象');
    assert.match(body, /catch/, '必须有 try/catch 兜底');
    assert.match(body, /out\.reason\s*=/, '读不到必须给出原因（展示给用户）');
});

test('接线: SSA —— 报价页模块绝不自动发送/添加物品', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'initTradePageEnhancer');
    const read = fnBody(code, 'readTradeOfferState');
    const render = fnBody(code, 'renderTradePagePanel');
    [body, read, render].forEach(function (b, i) {
        assert.ok(!/ToggleReady|ConfirmTradeOffer|MoveItemToTrade|tradeoffer\/new\/send/.test(b),
            'SSA：报价页模块不得出现自动发送/自动加物品调用（第 ' + i + ' 段）');
    });
});

test('接线: 手动发起入口齐全（菜单命令 + 好友榜按钮 + 输入弹窗）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf("GM_registerMenuCommand('手动发起换卡报价") >= 0, '缺少菜单命令');
    assert.ok(code.indexOf('id="sbc-flb-manual"') >= 0, '好友榜缺少「手动发起」按钮');
    assert.ok(code.indexOf('function openManualTradeDialog') >= 0, '缺少输入弹窗');
    assert.ok(code.indexOf('sbcParseTradeTarget') >= 0, '必须走纯函数解析交易对手');
});

test('接线: 手动发起不依赖好友列表与 API Key', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'startManualTradeWith');
    assert.match(body, /sbcParseTradeTarget/);
    assert.match(body, /fetchPartnerTradeCards/);
    assert.ok(!/getStoredApiKey|GetFriendList/.test(body), '手动发起不应依赖 API Key / 好友列表');
});

test('接线: 对方库存读取走三态判定（429 不伪装成私密）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    // ★ v1.21.0：三态判定下沉到共用扫描器，断言跟着生产结构走
    const partner = fnBody(code, 'fetchPartnerTradeCards');
    assert.match(partner, /scanInventoryCards/, '必须走共用扫描器（三态判定在其中）');
    assert.match(partner, /\.private\b|private:/, '私密态仍要如实返回');
    assert.match(partner, /rateLimited/, '必须区分「限流」与「私密」');
    const scanner = fnBody(code, 'scanInventoryCards');
    assert.match(scanner, /classifyFriendInventory/, '扫描器必须做三态判定');
    assert.match(scanner, /rateLimited/, '429 不得伪装成私密');
});

test('接线: 报价弹窗优先用新配平算法（有 theirCards 时）', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'buildBalancedOffer');
    assert.match(body, /sbcMatchTradePairs/, '必须优先用新算法（对方 1 张也能配平）');
    assert.match(body, /balanceByType/, '旧缓存路径回退');
});

test('接线: 好友榜「可换」列对所有好友可点（不再只对扫描到的人）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const at = code.indexOf("data-trade-sid=\"' + escapeHtml(r.steamId)");
    assert.ok(at > 0, '未找到好友行的 data-trade-sid 输出');
    const before = code.slice(Math.max(0, at - 400), at);
    assert.ok(before.indexOf("tradeBySid[r.steamId] ? ' data-trade-sid") < 0,
        'data-trade-sid 必须无条件输出（条件包裹会让没匹配的好友点不动）');
});

test('接线: 报价页向市场脚本请求参考价（事件总线），且无应答时保持「—」', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'requestTradeCardPrices');
    assert.match(body, /sme:request-card-price/, '必须用事件总线请求参考价');
    const panel = fnBody(code, 'renderTradeCardLines');
    assert.match(panel, /sbc-trade-price--none/, '无价格时显示「—」，不得显示 0');
});

// ---------------------------------------------------------------------------
// v1.18.0：对手池（ASF 公开 bot）—— 纯逻辑 + 接线守卫
//
// ★ 必须照抄的坑：ASF 返回的 JSON 里 SteamID 是**不带引号的 17 位数字**，
//   直接 JSON.parse 会丢精度 → 必须先正则补引号。
// ---------------------------------------------------------------------------
test('sbcParseAsfBotList: SteamID 无引号的大整数不能丢精度', () => {
    const raw = '{"Success":true,"Result":[{"SteamID":76561198000000001,"TotalItemsCount":30,"MatchEverything":1}]}';
    const r = P.sbcParseAsfBotList(raw);
    assert.equal(r.ok, true);
    assert.equal(r.bots.length, 1);
    assert.equal(r.bots[0].steamId, '76561198000000001', 'SteamID 必须精确到原值（不能被 float 截断）');
    assert.equal(typeof r.bots[0].steamId, 'string');
});

test('sbcParseAsfBotList: 已带引号的 SteamID 也能解析', () => {
    const raw = '{"Success":true,"Result":[{"SteamID":"76561198000000002","TotalItemsCount":5}]}';
    const r = P.sbcParseAsfBotList(raw);
    assert.equal(r.ok, true);
    assert.equal(r.bots[0].steamId, '76561198000000002');
});

test('sbcParseAsfBotList: 后端未成功 → 明确报错，不返回空列表冒充成功', () => {
    const r = P.sbcParseAsfBotList('{"Success":false,"Message":"backend down"}');
    assert.equal(r.ok, false);
    assert.equal(r.bots.length, 0);
    assert.ok(r.message.length > 0);
});

test('sbcParseAsfBotList: 非法 JSON / 空响应 → 报错不崩', () => {
    assert.equal(P.sbcParseAsfBotList('{oops').ok, false);
    assert.equal(P.sbcParseAsfBotList('').ok, false);
    assert.equal(P.sbcParseAsfBotList(null).ok, false);
});

test('sbcParseAsfBotList: SteamID 不是 17 位数字 → 跳过（不猜）', () => {
    const raw = '{"Success":true,"Result":[{"SteamID":123},{"SteamID":"76561198000000003"}]}';
    const r = P.sbcParseAsfBotList(raw);
    assert.equal(r.bots.length, 1);
    assert.equal(r.bots[0].steamId, '76561198000000003');
});

test('sbcSelectBotCandidates: 限量是硬闸门 + 排序（MatchEverything 优先）', () => {
    const bots = [
        { steamId: '76561198000000001', matchEverything: 0, totalItems: 100 },
        { steamId: '76561198000000002', matchEverything: 1, totalItems: 3 },
        { steamId: '76561198000000003', matchEverything: 0, totalItems: 50 }
    ];
    const picked = P.sbcSelectBotCandidates(bots, { max: 2 });
    assert.equal(picked.length, 2, '必须限量');
    assert.equal(picked[0].steamId, '76561198000000002', 'MatchEverything 优先');
});

test('sbcSelectBotCandidates: max 非法时回落到默认 50', () => {
    const bots = [];
    for (let i = 0; i < 60; i++) bots.push({ steamId: '7656119800000' + String(1000 + i), matchEverything: 0, totalItems: i });
    assert.equal(P.sbcSelectBotCandidates(bots, { max: 0 }).length, 50);
    assert.equal(P.sbcSelectBotCandidates(bots, {}).length, 50);
});

test('sbcComputeCardGaps: 算出我还缺多少张（只算普通卡）', () => {
    const mine = [CARD('a_1', 2, 'normal', ['1'])];            // 我有 2 张
    const counts = { '730': 5, '570': 3 };
    const gaps = P.sbcComputeCardGaps(mine, counts);
    assert.equal(gaps['730'], 3, '730 缺 5-2=3');
    assert.equal(gaps['570'], 3);
    const full = P.sbcComputeCardGaps([CARD('a_1', 9, 'normal', ['1'])], { '730': 5 });
    assert.equal(full['730'], undefined, '够用就不算缺口');
});

test('sbcComputeCardGaps: 闪卡不计入普通卡缺口', () => {
    const gaps = P.sbcComputeCardGaps([CARD('a_1', 9, 'foil', ['1'])], { '730': 5 });
    assert.equal(gaps['730'], 5, '闪卡不能当普通卡算');
});

// ---------------------------------------------------------------------------
// 对手池接线守卫
// ---------------------------------------------------------------------------
test('接线: 对手池默认关闭（CONFIG.BOT_POOL_ENABLED = false）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.match(code, /BOT_POOL_ENABLED:\s*false/, '对手池必须默认关闭');
    assert.match(code, /BOT_POOL_MAX_BOTS:\s*\d+/, '必须有单次扫描上限');
});

test('接线: bot 列表端点与 @connect 到位', () => {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
    assert.ok(raw.indexOf('// @connect      asf.justarchi.net') >= 0, '缺 @connect asf.justarchi.net');
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'fetchAsfBotList');
    assert.match(body, /asf\.justarchi\.net\/Api\/Listing\/Bots/, '端点写错');
});

test('接线: 扫描 bot 走限流间隔 + 429 退避 + 可中止', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'scanBotInventory');
    assert.match(body, /botPoolState\.abort/, '必须可中止');
    assert.match(body, /INV_429_RETRY/, '必须有 429 重试');
    assert.match(body, /INV_429_BACKOFF/, '必须有 429 退避');
    assert.match(body, /BOT_POOL_GAP/, 'bot 之间必须有间隔');
    assert.match(body, /INV_SCAN_MAX_PAGES/, '必须有分页上限');
});

test('接线: 扫描编排有硬性限量 + 单个失败不中断', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'runBotPoolScan');
    assert.match(body, /sbcSelectBotCandidates\(/, '必须走限量挑选');
    assert.match(body, /BOT_POOL_MAX_BOTS/);
    assert.match(body, /catch \(e\) \{ continue; \}/, '单个 bot 失败不得中断整轮');
    assert.match(body, /sbcMatchTradePairs/, '必须用 1:1 配平算法');
});

test('接线: 对手池 UI 必须显著提示临时封禁风险', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'openBotPoolPanel');
    assert.match(body, /临时封禁/, '必须提示可能被 Steam 临时封禁');
    assert.match(body, /不会自动发送/, '必须声明只生成链接不发送');
});

test('接线: 对手池绝不自动发送（SSA）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    ['runBotPoolScan', 'scanBotInventory', 'fetchAsfBotList', 'openBotPoolPanel'].forEach(function (fn) {
        const body = fnBody(code, fn);
        assert.ok(!/ToggleReady|ConfirmTradeOffer|tradeoffer\/new\/send/.test(body), fn + ' 不得自动发送');
    });
});

// ---------------------------------------------------------------------------
// v1.18.1：价格口径统一（阶段 0）
//
// ★ 核心：netIncome 的单价必须是「忽略最高价均价」avgNoMaxPrice，
//   不是算术均价 avgPrice —— 挂卡时卖掉的是**便宜的那一半**（最贵那张自己留着）。
//   此前用 avgPrice → 税后收入被高估。
// ---------------------------------------------------------------------------
const CARD_PRICE = (sellPrice) => ({ sellPrice: sellPrice, hashName: 'h' + sellPrice, foil: false });

test('sbcMarketSummary: 全套总卡价 = 有报价卡牌的最低卖价之和', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200), CARD_PRICE(300)] });
    assert.equal(s.totalCost, 600);
    assert.equal(s.cardCount, 3);
    assert.equal(s.pricedCount, 3);
});

test('sbcMarketSummary: 无报价的卡不计入价格，但仍计卡种数', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(0), CARD_PRICE(null)] });
    assert.equal(s.cardCount, 3, '卡种数是全部卡');
    assert.equal(s.pricedCount, 1, '有报价的只有 1 种');
    assert.equal(s.totalCost, 100);
});

test('sbcMarketSummary: 全套均价 = 算术平均', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200), CARD_PRICE(300)] });
    assert.equal(s.avgPrice, 200);
});

test('sbcMarketSummary: 中位数（偶数取两中位均值）', () => {
    assert.equal(P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200), CARD_PRICE(300)] }).medianPrice, 200);
    assert.equal(P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200)] }).medianPrice, 150);
});

test('sbcMarketSummary: 可卖单价 = 忽略最高价后的均价', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200), CARD_PRICE(300)] });
    assert.equal(s.avgNoMaxPrice, 150, '去掉 300 后 (100+200)/2 = 150');
});

test('sbcMarketSummary: 税前收入 = 可卖单价 × 卖出张数（不是算术均价！）', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100), CARD_PRICE(200), CARD_PRICE(300)] });
    assert.equal(s.dropCount, 2, '卖出张数 = 卡种数向上取半');
    assert.equal(s.grossIncome, 300, '150 × 2 = 300；用 avgPrice(200) 会算成 400 → 高估');
    assert.notEqual(s.grossIncome, s.avgPrice * s.dropCount, '不得用算术均价 × 张数');
});

test('sbcMarketSummary: 单价一张时（无可卖单价）收入为 0，不是负数', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100)] });
    assert.equal(s.avgNoMaxPrice, 100);
    assert.equal(s.dropCount, 1);
    assert.equal(s.grossIncome, 100);
});

test('sbcMarketSummary: 无价格时全部为 0，且不产生 NaN', () => {
    const s = P.sbcMarketSummary({ cards: [] });
    assert.equal(s.totalCost, 0);
    assert.equal(s.avgPrice, 0);
    assert.equal(s.medianPrice, 0);
    assert.equal(s.avgNoMaxPrice, 0);
    assert.equal(s.dropCount, 0);
    assert.equal(s.grossIncome, 0);
    const e = P.sbcMarketSummary(null);
    assert.equal(e.totalCost, 0);
    assert.equal(e.grossIncome, 0);
});

test('sbcMarketSummary: 每个指标都带口径说明', () => {
    const s = P.sbcMarketSummary({ cards: [CARD_PRICE(100)] });
    ['totalCost', 'avgPrice', 'medianPrice', 'avgNoMaxPrice', 'grossIncome'].forEach(function (k) {
        assert.equal(typeof s.basis[k], 'string', k + ' 缺口径说明');
        assert.ok(s.basis[k].length > 4, k + ' 口径说明过短');
    });
});

test('sbcMedian / sbcAvgNoMax: 边界不崩', () => {
    assert.equal(P.sbcMedian([]), 0);
    assert.equal(P.sbcMedian([7]), 7);
    assert.equal(P.sbcAvgNoMax([]), 0);
    assert.equal(P.sbcAvgNoMax([7]), 7);
});

// ---------------------------------------------------------------------------
// 接线守卫：口径唯一 + 展示文案带口径
// ---------------------------------------------------------------------------
test('接线: 价格派生只有一处（生产代码走 sbcMarketSummary）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    // 生产端必须调用统一派生（fetchCardsForApp 是市场价格的唯一生产点）
    const producer = fnBody(code, 'fetchCardsForApp');
    assert.match(producer, /SBCPure\.sbcMarketSummary\(/, '生产端必须用统一派生纯函数');
    // ★ 必须**直接取** summary.grossIncome —— 不许生产端自己再乘一次
    //   （只断言「用了 sbcMarketSummary」不够：把 grossIncome 换成 avgPrice*dropCount 照样绿）
    assert.match(producer, /var grossIncome = summary\.grossIncome;/,
        '收入必须直接取统一派生的 grossIncome');
    assert.ok(!/avgPrice\s*\*\s*(summary\.)?dropCount/.test(producer),
        '生产端不得用算术均价 × 张数算收入（会高估）');
    assert.ok(!/avgPrice\s*\*\s*(summary\.)?dropCount/.test(code),
        '全脚本不得出现「算术均价 × 张数」的旧写法');
});

test('接线: 卡片角标与浮窗都标注了口径', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    // ★ 用函数体切片断言，避开纯函数 basis 里的同名字符串（全文匹配会被骗过）
    const badge = fnBody(code, '_updateCardPriceBadge');
    assert.match(badge, /全套总卡价/, '卡片角标 tooltip 缺口径');
    assert.match(badge, /卖一半税后到手/, '卡片角标 tooltip 缺税后口径');
    const info = fnBody(code, 'buildDetailInfoItems');
    assert.match(info, /全套均价/, '浮窗缺全套均价口径');
    assert.match(info, /卖一半税后到手/, '浮窗缺税后口径');
    // 分析面板两个 tab 的表头（粒度必须区分：全套 vs 单卡）
    assert.ok(code.indexOf('全套均价</th>') >= 0, '分析面板「市场价格」表头缺口径');
    assert.ok(code.indexOf('单卡出售价') >= 0, '分析面板「卡牌行情」表头未标注单卡粒度');
});

test('接线: 价值角标声明不是价格（★分 ≠ 金额）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.match(code, /价值评分.*不是价格/, '价值角标必须声明与价格无关');
});

// ---------------------------------------------------------------------------
// v1.19.0：阶段 1 · 分类视图入口合并（渐进式：只合并入口，不砍功能）
// ---------------------------------------------------------------------------
const VIEW_IDS = ['sbc-mode-grid', 'sbc-mode-unified', 'sbc-mode-grouped', 'sbc-mode-activity'];

test('接线: 4 个轻量视图按钮收进折叠菜单', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf("'<details class=\"sbc-view-menu\"") >= 0, '缺视图折叠菜单');
    assert.ok(code.indexOf("'<div class=\"sbc-view-menu-panel\">'") >= 0, '缺视图菜单面板');
    const panelAt = code.indexOf('sbc-view-menu-panel');
    VIEW_IDS.forEach(function (id) {
        assert.ok(code.indexOf('id="' + id + '"') >= 0, '视图按钮被误删: ' + id);
        assert.ok(code.indexOf('id="' + id + '"') > panelAt, id + ' 必须位于折叠菜单面板内（不应平铺在工具栏上）');
    });
});

test('接线: 4 个轻量视图都有显示名（菜单标题要回显当前视图）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf('function currentViewLabel()') >= 0);
    assert.ok(code.indexOf('function updateViewSummary()') >= 0);
    ['grid', 'unified', 'grouped', 'activity'].forEach(function (m) {
        assert.match(code, new RegExp('\\b' + m + '\\s*:'), '缺少视图标签: ' + m);
    });
});

test('接线: 筛选下拉按类型/状态分组，且选项一个没少', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf('<optgroup label="类型">') >= 0, '筛选缺「类型」分组');
    assert.ok(code.indexOf('<optgroup label="状态">') >= 0, '筛选缺「状态」分组');
    ['all', 'activity', 'game', 'foil', 'in_progress', 'completed', 'craftable',
     'has_drops', 'locked', 'valuable'].forEach(function (v) {
        assert.ok(code.indexOf('value="' + v + '"') >= 0, '筛选选项丢失: ' + v);
    });
    // v1.26.0：owned/unowned 只服务于依赖 SCE 整库的 alldb 视图，随轻量版一并移除。
    // 只查主筛选下拉（挂卡榜的 scope 下拉另有 value="owned"，不属于这里）。
    const selStart = code.indexOf('id="sbc-filter-select"');
    assert.ok(selStart > 0, '缺少主筛选下拉');
    const selEnd = code.indexOf('</select>', selStart);
    const filterSel = code.slice(selStart, selEnd);
    ['owned', 'unowned'].forEach(function (v) {
        assert.ok(filterSel.indexOf('value="' + v + '"') < 0, '轻量版不应再有整库筛选选项: ' + v);
    });
});

// ---------------------------------------------------------------------------
// v1.20.0：交易摘要 sbcTradeSummary（交易浮窗的 KPI）
// ---------------------------------------------------------------------------
const TC = (appid, count, type) => ({ key: appid + '_k', classid: 'c', instanceid: 'i', appid: appid, name: '730-X', foil: type === 'foil', type: type || 'normal', count: count, assetids: [] });

test('sbcTradeSummary: 富余张数 = 持有数 − 凑一套所需张数', () => {
    const s = P.sbcTradeSummary(
        [TC('730', 7)],                                  // 730 每套 5 张 → 富余 2
        [{ appId: '730', total: 5, collected: 5, isLocked: false }],
        { '730': 5 }, {}
    );
    assert.equal(s.rows.length, 1);
    assert.equal(s.rows[0].surplus, 2);
    assert.equal(s.surplusApps, 1);
    assert.equal(s.surplusCards, 2);
});

test('sbcTradeSummary: 可变现 = 可卖单价 × 富余张数（毛额）', () => {
    const s = P.sbcTradeSummary(
        [TC('730', 7)],
        [],
        { '730': 5 },
        { '730': { avgNoMaxPrice: 30 } }                   // 30 分/张
    );
    assert.equal(s.rows[0].unit, 30);
    assert.equal(s.rows[0].sellable, 60);                  // 30 × 2
    assert.equal(s.grossSellable, 60);
});

test('sbcTradeSummary: 缺口张数 = Σ(total − collected)，不含未解锁', () => {
    const s = P.sbcTradeSummary(
        [],
        [
            { appId: '730', total: 5, collected: 2, isLocked: false },   // 缺 3
            { appId: '570', total: 4, collected: 1, isLocked: false },   // 缺 3
            { appId: '440', total: 9, collected: 0, isLocked: true }     // 未解锁 → 不计
        ],
        {}, {}
    );
    assert.equal(s.gapCards, 6);
    assert.equal(s.gapByApp['730'], 3);
    assert.equal(s.gapByApp['440'], undefined, '未解锁徽章不计入缺口');
});

test('sbcTradeSummary: 能补齐 = 缺口 ≤ 该游戏富余张数', () => {
    const s = P.sbcTradeSummary(
        [TC('730', 9), TC('570', 2)],                      // 730 富余 4 / 570 富余 0（每套 2）
        [
            { appId: '730', total: 5, collected: 2, isLocked: false },   // 缺 3 ≤ 4 → 能补齐
            { appId: '570', total: 4, collected: 1, isLocked: false }    // 缺 3 > 0 → 不能
        ],
        { '730': 5, '570': 2 }, {}
    );
    assert.equal(s.fillableBadges, 1);
});

test('sbcTradeSummary: 闪卡不计入普通卡富余', () => {
    const s = P.sbcTradeSummary([TC('730', 9, 'foil')], [], { '730': 5 }, {});
    assert.equal(s.rows[0].surplus, 0, '闪卡不算普通卡富余');
    assert.equal(s.surplusApps, 0);
});

test('sbcTradeSummary: 空输入不产生 NaN（unknown ≠ 0）', () => {
    const s = P.sbcTradeSummary(null, null, null, null);
    assert.equal(s.surplusApps, 0);
    assert.equal(s.surplusCards, 0);
    assert.equal(s.grossSellable, 0);
    assert.equal(s.gapCards, 0);
    assert.equal(s.fillableBadges, 0);
    assert.equal(s.rows.length, 0);
});

test('sbcTradeSummary: 没有每套张数时按「至少留 1 张」保守计算', () => {
    const s = P.sbcTradeSummary([TC('730', 3)], [], {}, {});
    assert.equal(s.rows[0].surplus, 2, '无 perCraft 时只留 1 张');
});

// ---------------------------------------------------------------------------
// v1.20.0：阶段 2/3 接线守卫
// ---------------------------------------------------------------------------
test('接线: 卡牌交易浮窗存在（独立 overlay，4 个页签）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf('sbc-trade-overlay') >= 0, '缺交易浮窗');
    assert.ok(code.indexOf('function openTradePanel(') >= 0);
    assert.ok(code.indexOf('function renderTradePanel(') >= 0);
    ['cards', 'match', 'bots', 'quotes'].forEach(function (t) {
        assert.ok(code.indexOf("id: '" + t + "'") >= 0, '缺页签: ' + t);
    });
});

test('接线: 首页有两个交易入口（KPI 行 + 工具栏）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf('id="sbc-stats-trade"') >= 0, 'KPI 行缺交易入口');
    assert.ok(code.indexOf('id="sbc-trade-open"') >= 0, '工具栏缺交易入口');
});

test('接线: 交易浮窗绝不自动发送（SSA）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    ['openTradePanel', 'renderTradePanel', 'renderTradeCardsTab', 'renderTradeMatchTab',
     'renderTradeBotsTab', 'renderTradeQuotesTab', 'bindTradePanelEvents'].forEach(function (fn) {
        const body = fnBody(code, fn);
        assert.ok(!/ToggleReady|ConfirmTradeOffer|tradeoffer\/new\/send/.test(body), fn + ' 不得自动发送');
    });
});

test('接线: 未扫描库存时显示提示而不是 0', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'renderTradeCardsTab');
    // v1.20.0：空态分三档 —— 未扫描 / 扫描了但一张卡都没有 / 有卡但认不出所属游戏
    assert.match(body, /var scanned = !!myInventory/, '必须区分「未扫描库存」与「扫描了但没有富余」');
    assert.match(body, /else if \(!cardCount\)/, '必须单独处理「扫描了但库存为空」');
    assert.match(body, /尚未扫描我的卡牌库存/);
    assert.match(body, /库存扫描完成，但一张交易卡都没有/);
    assert.match(body, /appid 解析失败/, '有卡但认不出游戏时必须说清原因，不能只显示「没有已持有的交易卡」');
});

test('接线: 阶段 3 · 交易角标可点 → 打开交易浮窗并定位', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const card = fnBody(code, 'createCard');
    assert.match(card, /sbc-card-tri-badge--clickable/, '交易角标必须可点');
    assert.match(card, /data-trade-app=/, '角标必须带 appId');
    assert.match(card, /openTradePanel\(badge\.appId\)/, '点击必须带 appId 定位');
});

test('接线: 阶段 3 · 详情浮窗有交易动作条（百科信息保留）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(code.indexOf('id="sbc-detail-trade-open"') >= 0, '详情浮窗缺「找换卡」');
    assert.ok(code.indexOf('id="sbc-detail-trade-manual"') >= 0, '详情浮窗缺「手动发起」');
    // 百科信息块必须还在 —— 用**函数体切片**断言（全文匹配会被函数定义骗过）
    const detail = fnBody(code, 'showCardDetail');
    assert.match(detail, /buildDetailInfoItems\(/, '详情浮窗的百科信息块被删了');
    assert.match(detail, /sbc-detail-info-grid/, '详情浮窗的百科信息网格被删了');
});

test('接线: 报价记录只存本地（不外发）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const save = fnBody(code, 'saveTradeQuote');
    // v1.29.0: GM 写入统一走 sbcGmSet 闸门（单键 256KB 上限），直调 GM_setValue 被守卫13禁掉
    assert.match(save, /sbcGmSet\(/, '报价记录必须走本地存储（sbcGmSet 闸门）');
    assert.ok(!/fetch\(|GM_xmlhttpRequest|XMLHttpRequest/.test(save), '报价记录不得外发');
});

// ---------------------------------------------------------------------------
// v1.19.1：入口位置 + 默认页签与失败回落
// ---------------------------------------------------------------------------
test('接线: 工具栏里「卡牌交易」排在「分析」之前', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const tradeAt = code.indexOf('id="sbc-trade-open"');
    const analysisAt = code.indexOf('id="sbc-analysis-btn"');
    assert.ok(tradeAt > 0 && analysisAt > 0, '两个按钮都要在');
    assert.ok(tradeAt < analysisAt, '卡牌交易按钮必须排在分析按钮之前');
});

// ---------------------------------------------------------------------------
// v1.26.0：轻量版移除依赖 SCE 整库的「全部卡牌游戏」入口（原 v1.20.0 布局守卫随之反转）
// ---------------------------------------------------------------------------
test('v1.26.0 接线: 「全部卡牌游戏」入口已整体移除，视图折叠菜单与加载价格仍在', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'createToolbar');
    assert.ok(body.indexOf('sbc-view-menu-panel') > 0, '视图折叠菜单结构要还在');
    assert.ok(body.indexOf('id="sbc-toolbar-fetch-prices"') > 0, '加载价格按钮要还在');
    assert.ok(body.indexOf('sbc-mode-alldb') < 0, '轻量版工具栏不得再有全部游戏按钮');
    assert.ok(code.indexOf('renderAllGamesView') < 0, '整库视图渲染函数必须已移除');
    assert.ok(code.indexOf('getAllCardGames') < 0, '整库列表函数必须已移除');
    assert.ok(code.indexOf('getUnownedCardGames') < 0, '未拥有差集函数必须已移除');
});

test('v1.26.0 接线: 快捷键只剩 1-4，SCE 整库请求与缓存键不再被使用', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.ok(!/'5':\s*'sbc-mode-alldb'/.test(code), '快捷键 5 必须随整库视图移除');
    assert.match(code, /'4': 'sbc-mode-activity'/, '快捷键 4 仍指向活动视图');
    assert.ok(code.indexOf('GetInventory') < 0, '不得再请求 SCE GetInventory 整库');
    assert.ok(code.indexOf('CARD_DB_API') < 0, '整库 API 配置必须已移除');
    // 旧 GM 缓存键只允许出现在「识别/清理遗留大键」的上下文里
    const keyUses = code.match(/CARD_DB_CACHE_KEY/g) || [];
    assert.ok(keyUses.length > 0, '保留旧键名供启动清理');
    assert.ok(/sbcIsLegacyFatGmKey[\s\S]{0,400}CARD_DB_CACHE_KEY/.test(code),
        '旧整库键必须被遗留大键识别函数覆盖');
});

// ---------------------------------------------------------------------------
// v1.20.0：概览统计紧凑化（覆盖率条 + 三态分布横排图例）
// ---------------------------------------------------------------------------
test('v1.26.0 接线: 覆盖率段随 SCE 整库移除，概览其余统计段仍在', () => {
    const body = fnBody(codeOf('steam-badges-card-view.user.js'), 'renderOverview');
    // 覆盖率 = 已拥有 / SCE 全库 —— 轻量版没有全库，这段必须整体消失
    assert.ok(body.indexOf('sbc-cov-bar') < 0, '覆盖率进度条必须随整库移除');
    assert.ok(body.indexOf('sbc-cov-legend') < 0, '覆盖率数字行必须随整库移除');
    assert.ok(body.indexOf('卡牌游戏覆盖率') < 0, '覆盖率标题必须随整库移除');
    assert.ok(body.indexOf('SteamCardExchange 数据库') < 0, '不得再引用整库数据源');
    // 其余概览段一项不能少
    ['等级分布', '经验值分布', '市场估值'].forEach(function (k) {
        assert.ok(body.indexOf(k) >= 0, '概览统计段丢失: ' + k);
    });
    assert.match(body, /renderTriStateSection\(\)/, '三态分布段仍要接线');
});

test('v1.20.0 接线: 三态分布环形图缩小、图例横向铺满（右侧不再留大片空白）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'renderTriStateSection');
    assert.match(body, /size: 92/, '环形图必须缩小（120 → 92）');
    assert.match(body, /sbc-tri-inv-hint/, '库存新鲜度提示要独立成可截断的单行');
    const css = /\.sbc-tri-legend \{[^}]*\}/.exec(code);
    assert.ok(css && /flex-wrap:\s*wrap/.test(css[0]),
        '图例必须横向换行排布，不能再是竖排一列（右侧留白）');
});

test('v1.20.0 接线: 库存扫描链路必须对「解析出 0 张卡」报错（不静默上报假零值）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const scan = fnBody(code, 'fetchMyCardInventory');
    assert.match(scan, /rawAssetCount/, '必须统计接口实际返回的资产数');
    assert.match(scan, /未识别出交易卡/, '资产非零但解析为 0 时必须报错');
    // ★ 断言的是**真实生效的条件**，不是字符串存在 ——
    //   否则把条件改成 `if (false && ...)` 这种死代码，守卫照样绿（变异验证会当场拆穿）
    // ★ v1.21.0：统计已下沉到共用扫描器，报错条件随之改为扫描结果字段
    assert.match(scan, /if \(!scan\.cards\.length && scan\.rawAssetCount > 0\)/,
        '空解析的报错条件必须真的生效（不能是 short-circuit 掉的死代码）');
    const restore = fnBody(code, 'restoreInventoryFromCache');
    assert.match(restore, /cached\.cards\.length/,
        '空缓存不得当成「已扫描」（否则交易浮窗显示 0 种 / $0.00 的假零值）');
    assert.ok(!/myInventory = SBCPure\.filterCardsByAppId\(myInventory/.test(scan),
        '白名单扫描不得改写全局 myInventory（否则其余游戏凭空消失）');
});

test('v1.24.1 接线: 找换卡一键跑通 库存 → 好友榜 → 撮合，不再靠跳页签兜底', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    assert.match(code, /var tradeState = \{ tab: 'match'/, '默认页签必须是 match（找换卡）');

    const failed = fnBody(code, 'tradeMatchLoadFailed');
    assert.match(failed, /!myInventory/, '没扫描库存 = 加载失败');
    assert.match(failed, /friendTradeState\.error/, '匹配出错 = 加载失败');

    const open = fnBody(code, 'openTradePanel');
    assert.match(open, /tradeState\.tab = tradeMatchLoadFailed\(\) \? 'cards' : 'match';/,
        '打开时必须按「加载失败」回落，而不是固定页签');

    // ★ v1.24.1：好友榜只能从分析中心抓，交易页点「找换卡」会撞「请先获取好友徽章榜」的断头路。
    //   现在按钮必须走 runTradeMatchFlow，由它自己串起三步，不再用 toast/跳页签打发用户。
    const flow = fnBody(code, 'runTradeMatchFlow');
    assert.match(flow, /fetchMyCardInventory\(/, '第一步必须自动扫我的库存');
    assert.match(flow, /fetchFriendsLeaderboard\(/, '第二步必须自动拉好友徽章排行');
    assert.match(flow, /fetchFriendTradeMatches\(/, '第三步必须撮合');

    const bind = fnBody(code, 'bindTradePanelEvents');
    assert.match(bind, /runTradeMatchFlow\(true\)/, '「找换卡」按钮必须触发一键流程');
    assert.ok(!/tradeState\.tab = 'cards'/.test(bind),
        '不得再在匹配失败时把用户甩回「我的卡牌」页签（错误要在当前页就地展示）');
});

test('v1.24.2 接线: 找换卡好友列表分页，越界夹紧且翻页回顶', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const state = code.match(/var tradeState = \{[\s\S]{0,200}?\};/);
    assert.ok(state && /matchPageSize:\s*20/.test(state[0]), '每页 20 位必须落在 tradeState 里');

    const flip = fnBody(code, 'flipMatchPage');
    assert.match(flip, /Math\.ceil\(total \/ pageSize\)/, '页数必须按「总数 / 每页」计算');
    assert.match(flip, /if \(page > pageCount - 1\) page = pageCount - 1;/, '翻页必须夹紧上界，不能翻到空页');
    assert.match(flip, /scrollTop = 0/, '翻页后必须回到列表顶部（否则停在半截看不见表头）');

    const render = fnBody(code, 'renderTradeMatchTab');
    assert.match(render, /matches\.slice\(pageStart, pageStart \+ pageSize\)/, '列表必须按页切片，不能整表铺开');
    assert.match(render, /id="sbc-trade-mp-prev"/, '缺少上一页按钮');
    assert.match(render, /id="sbc-trade-mp-next"/, '缺少下一页按钮');

    const bind = fnBody(code, 'bindTradePanelEvents');
    assert.match(bind, /#sbc-trade-mp-next/, '分页按钮必须绑定事件（否则只是装饰）');
});

// ===========================================================================
// v1.21.0：交易主线打通 + 口径统一
//
// ★ 本节针对的都是**已确证的真实缺陷**，每条都对应一次线上会误导用户的现象：
//   1. 报价页「换卡建议」键空间不交集 → 建议恒为任意配对
//   2. 「可变现」用普通+闪卡混合均价 × 普通卡富余张数 → 系统性高估
//   3. foil 判定三处口径不一致 → 闪卡与普通卡混配平
//   4. 报价链接丢 token → 陌生人（ASF bot）开不出报价页
//   5. 逐件可交易性缺失 → 会选中交易冷却中的卡，报价必然失败
// ===========================================================================

// ---------------------------------------------------------------------------
// 统一 foil 判定 sbcCardFoilType
// ---------------------------------------------------------------------------
test('sbcCardFoilType: 归一化 type 直接采信（parseInventoryCards 的输出）', () => {
    assert.equal(P.sbcCardFoilType({ type: 'foil' }), 'foil');
    assert.equal(P.sbcCardFoilType({ type: 'normal' }), 'normal');
});

test('sbcCardFoilType: cardborder_1 标签 → 闪卡（Steam 权威标签）', () => {
    assert.equal(P.sbcCardFoilType({ type: 'Alyx Vance Trading Card', tags: [{ internal_name: 'cardborder_1' }] }), 'foil');
    assert.equal(P.sbcCardFoilType({ type: 'Alyx Vance Trading Card', tags: [{ internal_name: 'cardborder_0' }] }), 'normal');
});

test('sbcCardFoilType: market_hash_name 里的 (Foil) → 闪卡', () => {
    assert.equal(P.sbcCardFoilType({ type: 'Alyx Vance Trading Card', market_hash_name: 'Alyx Vance Trading Card (Foil)' }), 'foil');
    assert.equal(P.sbcCardFoilType({ type: 'Alyx Vance Trading Card', market_hash_name: 'Alyx Vance Trading Card' }), 'normal');
});

test('sbcCardFoilType: type 文本含 Foil → 闪卡（报价页真实形态）', () => {
    assert.equal(P.sbcCardFoilType({ type: 'Foil Trading Card' }), 'foil');
    assert.equal(P.sbcCardFoilType({ type: 'Trading Card' }), 'normal');
});

test('sbcCardFoilType: 什么都没有 → unknown（不知道就不知道，绝不当普通卡）', () => {
    assert.equal(P.sbcCardFoilType(null), 'unknown');
    assert.equal(P.sbcCardFoilType({}), 'unknown');
    assert.equal(P.sbcCardFoilType({ type: '' }), 'unknown');
});

// ---------------------------------------------------------------------------
// 缺陷 3：报价页 1:1 校验必须按 market_hash_name 认闪卡
// （此前只看 item.type → 报价页的 type 是「<游戏名> Trading Card」→ 闪卡被当普通卡）
// ---------------------------------------------------------------------------
test('sbcSummarizeTradeOffer: 闪卡按 market_hash_name 认定，不被当普通卡', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: 'Alyx Vance Trading Card', market_hash_name: 'Alyx Vance Trading Card (Foil)' }],
        [{ appid: '753', contextid: '6', assetid: '2', type: 'Alyx Vance Trading Card', market_hash_name: 'Alyx Vance Trading Card' }]
    );
    assert.equal(s.balanced, false, '闪卡换普通卡不是合法 1:1');
    assert.ok(s.issues.join(' ').indexOf('闪卡不对等') >= 0, '必须单独指出闪卡不对等');
    assert.equal(s.meTypes.foil, 1);
    assert.equal(s.themTypes.foil, 0);
});

test('sbcSummarizeTradeOffer: cardborder_1 标签也能认出闪卡', () => {
    const s = P.sbcSummarizeTradeOffer(
        [{ appid: '753', contextid: '6', assetid: '1', type: 'Trading Card', tags: [{ internal_name: 'cardborder_1' }] }],
        [{ appid: '753', contextid: '6', assetid: '2', type: 'Trading Card', tags: [{ internal_name: 'cardborder_0' }] }]
    );
    assert.equal(s.meTypes.foil, 1);
    assert.equal(s.themTypes.foil, 0);
});

// ---------------------------------------------------------------------------
// 缺陷 1：匹配键空间可切换（报价页必须按 market_hash_name 匹配）
// ---------------------------------------------------------------------------
// 我的库存形态（parseInventoryCards 输出）：key = classid_instanceid
const MY_CARD = (key, hashName, count, type) => ({
    key: key, classid: String(key).split('_')[0], instanceid: String(key).split('_')[1], appid: '730',
    name: hashName, hashName: hashName, foil: type === 'foil', type: type || 'normal',
    count: count, assetids: ['a1', 'a2'], assetidsTradable: ['a1', 'a2']
});
// 报价页形态：key/hashName = market_hash_name
const THEIR_CARD = (hashName, assetid, type) => ({
    key: hashName, hashName: hashName, classid: '', instanceid: '', appid: '753',
    name: hashName, foil: type === 'foil', type: type || 'normal',
    count: 1, assetids: [assetid]
});

test('sbcMatchTradePairs: matchBy=hashName 时按 market_hash_name 匹配', () => {
    const mine = [MY_CARD('c1_i1', 'Alyx Vance', 3, 'normal')];
    const theirs = [THEIR_CARD('Gordon Freeman', 't1', 'normal')];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS', matchBy: 'hashName' });
    assert.equal(r.pairs.length, 1, '我多余的 Alyx Vance ↔ 对方有的 Gordon Freeman 应成 1 对');
    assert.equal(r.pairs[0].mine.hashName, 'Alyx Vance');
    assert.equal(r.pairs[0].theirs.hashName, 'Gordon Freeman');
});

test('sbcMatchTradePairs: 默认 key 模式会把「我已有的卡」误判为可换（原缺陷症状）', () => {
    // 我的库存 key 是 classid_instanceid；报价页对方的 key 是 market_hash_name
    // → 两套键空间永不相交 → 互补性检查全部失效
    const mine = [MY_CARD('c1_i1', 'Alyx Vance', 3, 'normal'), MY_CARD('c2_i1', 'Gordon Freeman', 1, 'normal')];
    const theirs = [THEIR_CARD('Gordon Freeman', 't1', 'normal')];
    const byKey = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS' });
    assert.equal(byKey.canGet.length, 1,
        '默认 key 模式下，Gordon Freeman 我明明有 1 张，却仍被当成「我缺」——这就是原缺陷');
});

test('sbcMatchTradePairs: hashName 模式排除「我已有的卡」', () => {
    const mine = [MY_CARD('c1_i1', 'Alyx Vance', 3, 'normal'), MY_CARD('c2_i1', 'Gordon Freeman', 1, 'normal')];
    const theirs = [THEIR_CARD('Gordon Freeman', 't1', 'normal')];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS', matchBy: 'hashName' });
    assert.equal(r.canGet.length, 0, '我已有的卡不得被当成「我缺」');
    assert.equal(r.pairs.length, 0);
});

test('sbcMatchTradePairs: 对方也有的卡不得出现在建议里（原缺陷的核心症状）', () => {
    // 我有 3 张 Alyx Vance（富余 2 张），对方报价里也有 Alyx Vance → 不能拿它当「我缺」
    const mine = [MY_CARD('c1_i1', 'Alyx Vance', 3, 'normal')];
    const theirs = [THEIR_CARD('Alyx Vance', 't1', 'normal')];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS', matchBy: 'hashName' });
    assert.equal(r.pairs.length, 0, '对方也有的卡不得被推荐为「我缺这张」');
    assert.equal(r.canGet.length, 0, 'canGet 必须排除对方也有的卡');
});

test('sbcMatchTradePairs: hashName 模式下「我缺」判定仍成立（对方 1 张也能换）', () => {
    const mine = [MY_CARD('c1_i1', 'Alyx Vance', 2, 'normal')];
    const theirs = [THEIR_CARD('Gordon Freeman', 't1', 'normal')];
    const r = P.sbcMatchTradePairs(mine, theirs, { minSpare: 2, order: 'AS_IS', matchBy: 'hashName' });
    assert.equal(r.pairs.length, 1, '对方只有 1 张也应能配平（1:1 换卡语义）');
});

// ---------------------------------------------------------------------------
// 缺陷 2：「可变现」必须用普通卡单价（此前用普通+闪卡混合均价）
// ---------------------------------------------------------------------------
test('sbcTradeSummary: 可变现单价优先用普通卡口径（regularAvgNoMaxPrice）', () => {
    const s = P.sbcTradeSummary(
        [{ key: 'k', classid: 'c', instanceid: 'i', appid: '730', name: 'X', foil: false, type: 'normal', count: 5, assetids: [] }],
        [],
        { '730': 3 },
        { '730': { avgNoMaxPrice: 100, regularAvgNoMaxPrice: 20, foilAvgNoMaxPrice: 900 } }
    );
    assert.equal(s.rows[0].surplus, 2, '持有 5 张、每套 3 张 → 富余 2 张');
    assert.equal(s.rows[0].unit, 20, '单价必须取普通卡口径，不能取混合均价 100');
    assert.equal(s.grossSellable, 40, '可变现 = 2 张 × 20');
});

test('sbcTradeSummary: 没有普通卡单价时回退到混合均价（别把数据整丢）', () => {
    const s = P.sbcTradeSummary(
        [{ key: 'k', classid: 'c', instanceid: 'i', appid: '730', name: 'X', foil: false, type: 'normal', count: 5, assetids: [] }],
        [], { '730': 3 },
        { '730': { avgNoMaxPrice: 100 } }
    );
    assert.equal(s.rows[0].unit, 100, '缺普通卡口径时回退到混合均价');
});

// ---------------------------------------------------------------------------
// 缺陷：闪卡缺口与普通卡富余是两种卡池，不能混算
// ---------------------------------------------------------------------------
test('sbcTradeSummary: 缺口按卡池分开（闪卡缺口不与普通卡富余比较）', () => {
    const badges = [
        { appId: '730', total: 3, collected: 1, isFoil: false, isLocked: false },   // 普通缺 2
        { appId: '730', total: 3, collected: 0, isFoil: true, isLocked: false }      // 闪卡缺 3
    ];
    const mine = [{ key: 'k', classid: 'c', instanceid: 'i', appid: '730', name: 'X', foil: false, type: 'normal', count: 4, assetids: [] }];
    const s = P.sbcTradeSummary(mine, badges, { '730': 3 }, { '730': { regularAvgNoMaxPrice: 10 } });
    assert.equal(s.gapCards, 2, '普通缺口 2 张');
    assert.equal(s.foilGapCards, 3, '闪卡缺口 3 张（独立卡池）');
    assert.equal(s.rows[0].gap, 2, '行级缺口只取普通卡池');
    assert.equal(s.fillableBadges, 0, '普通富余 1 张 < 普通缺口 2 张 → 补不齐（不能拿闪卡缺口来凑）');
});

test('sbcTradeSummary: 口径说明里必须写明卡池归属', () => {
    const s = P.sbcTradeSummary([], [], {}, {});
    assert.match(s.basis.grossSellable, /普通卡/);
    assert.match(s.basis.gapCards, /普通/);
    assert.ok(s.basis.foilGapCards, '闪卡缺口必须单列口径说明');
});

// ---------------------------------------------------------------------------
// 缺陷 4：报价链接必须带 token
// ---------------------------------------------------------------------------
test('buildTradeOfferUrl: 带 token 时拼进 URL', () => {
    const url = P.buildTradeOfferUrl('12345', [{ assetid: '900' }], [{ assetid: '901' }], 'AbCdEf');
    assert.ok(url.indexOf('partner=12345') >= 0);
    assert.ok(url.indexOf('token=AbCdEf') >= 0, 'token 必须出现在 URL 里');
    assert.ok(url.indexOf('you%5B%5D=753/6/900') >= 0);
    assert.ok(url.indexOf('them%5B%5D=753/6/901') >= 0);
});

test('buildTradeOfferUrl: 无 token 时不拼空参数', () => {
    const url = P.buildTradeOfferUrl('12345', [{ assetid: '900' }], [{ assetid: '901' }]);
    assert.ok(url.indexOf('token=') < 0, '不得拼出空的 token=');
});

test('buildTradeOfferUrl: 对方 token 也要透传（ASF bot 的 TradeToken）', () => {
    const url = P.buildTradeOfferUrl('12345', [], [], 'BOTTOKEN');
    assert.ok(url.indexOf('token=BOTTOKEN') >= 0);
});

// ---------------------------------------------------------------------------
// 加卡方案 sbcBuildTradePlan / sbcResolveTradePlan
// ---------------------------------------------------------------------------
test('sbcBuildTradePlan: 由配对生成双方 assetid 列表', () => {
    const plan = P.sbcBuildTradePlan([
        { mine: { assetids: ['m1', 'm2'] }, theirs: { assetids: ['t1'] }, type: 'normal' },
        { mine: { assetids: ['m3'] }, theirs: { assetids: ['t2'] }, type: 'foil' }
    ]);
    assert.equal(plan.count, 2);
    assert.deepEqual(plan.you, ['m1', 'm3']);
    assert.deepEqual(plan.them, ['t1', 't2']);
    assert.deepEqual(plan.types, ['normal', 'foil']);
});

test('sbcBuildTradePlan: 无 assetid 的资产被跳过（绝不拼 undefined）', () => {
    const plan = P.sbcBuildTradePlan([
        { mine: { assetids: [] }, theirs: { assetids: ['t1'] }, type: 'normal' },
        { mine: { assetids: ['m1'] }, theirs: { assetids: ['t2'] }, type: 'normal' }
    ]);
    assert.equal(plan.count, 1, '缺 id 的配对应整体跳过');
    assert.deepEqual(plan.you, ['m1']);
    assert.deepEqual(plan.them, ['t2']);
});

test('sbcResolveTradePlan: 按 assetid 解析出双方 element，并报告缺失', () => {
    const plan = { you: ['m1', 'mX'], them: ['t1', 'tX'], types: ['normal', 'normal'], count: 2 };
    const youInv = { m1: { id: 'm1', element: { el: 1 }, market_hash_name: 'A' } };
    const themInv = { t1: { id: 't1', element: { el: 2 }, market_hash_name: 'B' } };
    const r = P.sbcResolveTradePlan(plan, youInv, themInv);
    assert.equal(r.you.length, 1);
    assert.equal(r.them.length, 1);
    assert.deepEqual(r.missingYou, ['mX']);
    assert.deepEqual(r.missingThem, ['tX']);
});

test('sbcResolveTradePlan: 类型对不上必须记 typeMismatch（闪卡不得与普通卡混加）', () => {
    const plan = { you: ['m1'], them: ['t1'], types: ['normal'], count: 1 };
    const youInv = { m1: { id: 'm1', element: {}, market_hash_name: 'A' } };
    const themInv = { t1: { id: 't1', element: {}, market_hash_name: 'B (Foil)' } };
    const r = P.sbcResolveTradePlan(plan, youInv, themInv);
    assert.equal(r.typeMismatch.length, 1, '闪卡 vs 普通卡必须报类型不符');
    assert.equal(r.them.length, 0, '类型不符的不得加入');
});

test('sbcResolveTradePlan: 空方案不得抛异常', () => {
    assert.deepEqual(P.sbcResolveTradePlan(null, {}, {}).you, []);
    assert.deepEqual(P.sbcResolveTradePlan({ you: [], them: [] }, null, null).them, []);
});

// ---------------------------------------------------------------------------
// 缺陷 5：逐件可交易性
// ---------------------------------------------------------------------------
test('sbcCardTradableState: tradable=false → 不可交易', () => {
    const s = P.sbcCardTradableState({ tradable: false });
    assert.equal(s.tradable, false);
});

test('sbcCardTradableState: market_tradable_restriction 是冷却天数，不是不可交易标志', () => {
    // ★ 这是最容易踩的坑：可交易物品身上也会带 market_tradable_restriction
    const s = P.sbcCardTradableState({ market_tradable_restriction: 7 });
    assert.equal(s.tradable, null, '不得因为有冷却天数就判成不可交易');
    assert.equal(s.restrictionDays, 7, '冷却天数要单独记下来');
});

test('sbcCardTradableState: tradable=true → 可交易', () => {
    assert.equal(P.sbcCardTradableState({ tradable: true }).tradable, true);
});

test('sbcParseTradableAfter: 解析「Tradable After <日期>」文本行', () => {
    const t = P.sbcParseTradableAfter({ description: 'Tradable After 25 November, 2099' });
    assert.ok(t > 0, '必须能解析出时间戳');
    assert.equal(P.sbcParseTradableAfter({}), null);
    assert.equal(P.sbcParseTradableAfter(null), null);
});

test('sbcCardTradableState: 未来时间锁 → 不可交易；已过期 → 可交易', () => {
    const future = P.sbcCardTradableState({ description: 'Tradable After 25 November, 2099' });
    assert.equal(future.tradable, false);
    assert.ok(future.holdUntil > 0, '必须记下解锁时间');
    const past = P.sbcCardTradableState({ description: 'Tradable After 25 November, 2000' });
    assert.equal(past.tradable, true);
});

test('sbcCardTradableState: 时间锁解析不出 → fail open（当可交易，别误伤）', () => {
    const s = P.sbcCardTradableState({ description: 'Tradable After 某个看不懂的日期' });
    assert.equal(s.tradable, null, '解析不出应判未知，不是不可交易');
});

test('parseInventoryCards: 逐件统计可交易副本（被锁的卡不计入可交易集）', () => {
    // Steam 的 descriptions 按 classid_instanceid 唯一 → 同一款卡的多个副本共用同一份描述，
    // 因此可交易性以「描述」为粒度；不同款卡之间则必须分开统计。
    const inv = {
        success: 1,
        assets: [
            { assetid: '1', classid: 'c1', instanceid: 'i1', amount: '1' },
            { assetid: '2', classid: 'c2', instanceid: 'i1', amount: '1' }
        ],
        descriptions: [
            { classid: 'c1', instanceid: 'i1', type: 'Trading Card', market_hash_name: '730-A', tradable: false },
            { classid: 'c2', instanceid: 'i1', type: 'Trading Card', market_hash_name: '730-B', tradable: true }
        ]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 2);
    const locked = cards.find(c => c.classid === 'c1');
    const free = cards.find(c => c.classid === 'c2');
    assert.equal(locked.tradableCount, 0, '被锁的卡可交易数必须是 0');
    assert.deepEqual(locked.assetidsTradable, []);
    assert.equal(free.tradableCount, 1);
    assert.deepEqual(free.assetidsTradable, ['2']);
});

test('parseInventoryCards: 同款卡的多个副本按同一描述判定（持有数与可交易数分开记）', () => {
    const inv = {
        success: 1,
        assets: [
            { assetid: '1', classid: 'c1', instanceid: 'i1', amount: '1' },
            { assetid: '2', classid: 'c1', instanceid: 'i1', amount: '1' }
        ],
        descriptions: [
            { classid: 'c1', instanceid: 'i1', type: 'Trading Card', market_hash_name: '730-A', tradable: true }
        ]
    };
    const cards = P.parseInventoryCards(inv);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].count, 2);
    assert.equal(cards[0].tradableCount, 2);
    assert.deepEqual(cards[0].assetidsTradable, ['1', '2']);
});

test('pickAssetId: 优先取可交易的副本（别挑中交易锁里的卡）', () => {
    assert.equal(P.pickAssetId({ assetids: ['locked1', 'free1'], assetidsTradable: ['free1'] }), 'free1');
    // 全部被锁时仍要给出一个 id（宁可让报价页去发现不可用，也不要丢方案）
    assert.equal(P.pickAssetId({ assetids: ['locked1'], assetidsTradable: [] }), 'locked1');
    assert.equal(P.pickAssetId({ assetids: [], assetidsTradable: [] }), '');
});

// ---------------------------------------------------------------------------
// 缓存按账号分区
// ---------------------------------------------------------------------------
test('buildInventoryCachePayload: 载荷带 steamId（缓存按账号分区）', () => {
    const p = P.buildInventoryCachePayload([{ key: 'k' }], 12345, '76561198000000000');
    assert.equal(p.steamId, '76561198000000000');
    assert.equal(p.fetchedAt, 12345);
});

// ---------------------------------------------------------------------------
// v1.21.2 回归修复守卫（v1.21.1 引入的报价页/AI 回归）
// 背景：v1.21.1 把报价页分支前移并 return → 报价页不再注入徽章页全量 CSS；
//   同时「按方案加卡」新增 fail-closed，只认 3 个页面内部全局量 → 取不到即整链中止。
//   两者叠加 = 「按方案加卡」在报价页既没样式又点不动，表现为功能完全不可用。
// ---------------------------------------------------------------------------
test('回归修复: 报价页 CSS 自带按钮样式（不再依赖徽章页全量 CSS）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const m = /var TRADE_PAGE_CSS = \[([\s\S]*?)\]\.join\(''\);/.exec(code);
    assert.ok(m, '缺少 TRADE_PAGE_CSS');
    const css = m[1];
    assert.match(css, /\.sbc-btn\{/, 'TRADE_PAGE_CSS 必须自带 .sbc-btn（报价页不注入主 CSS）');
    assert.match(css, /\.sbc-btn--purple\{/, 'TRADE_PAGE_CSS 必须自带 .sbc-btn--purple');
});

test('回归修复: 加卡对象识别优先用报价 URL 的 partner 参数', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'readTradePartnerAccountId');
    assert.match(body, /partner=\(\\d\+\)/, '必须解析 URL 的 ?partner=<accountid>');
    const urlIdx = body.indexOf('partner=');
    const globalIdx = body.indexOf('g_rgCurrentTradeStatus');
    assert.ok(urlIdx >= 0 && globalIdx >= 0, 'URL 来源与页面全局来源都必须存在');
    assert.ok(urlIdx < globalIdx,
        'URL 来源必须排在页面内部全局量之前（全局量会被 Steam 改版打掉，取不到就整链中止）');
});

test('回归修复: AI 接口只对本机/局域网放行 http（本地大模型不再被判死）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    const body = fnBody(code, 'callAiApi');
    assert.match(body, /isPrivateHost/, '必须区分本机/局域网地址');
    assert.match(body, /localhost/, '必须识别 localhost');
    assert.match(body, /127\\./, '必须识别回环地址');
    assert.match(body, /192\\.168\\./, '必须识别私有网段');
    assert.match(body,
        /parsedUrl\.protocol !== 'https:' && !\(parsedUrl\.protocol === 'http:' && isPrivateHost\)/,
        'http 只能在私有网段放行，公网 http 仍必须拒绝（API Key 不得明文出网）');
});

// ---------------------------------------------------------------------------
// v1.26.0 依赖守卫（反转 v1.22.0）：轻量版不加载任何外部代码/资源。
// 背景：@require 注入体一旦损坏（TM 缓存坏响应），主脚本一行不执行、控制台零输出，
//   同类事故已复发两次（v1.25.2 / v1.25.3）。轻量版把外部依赖面降为 0：
//   封面/拼音/中文索引全部走页面内降级，宿主能力存在就用、不存在就降级。
// ---------------------------------------------------------------------------
function rawHeader() {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
    const end = raw.indexOf('// ==/UserScript==');
    return end > 0 ? raw.slice(0, end) : raw;
}

test('依赖: 轻量版头部不得声明任何 @require / @resource', () => {
    const h = rawHeader();
    // 只认元数据行（注释里提到 @require 字样不算声明）
    assert.ok(!/^\s*\/\/\s*@require\s+\S+/m.test(h), '轻量版不得 @require 外部代码（注入体损坏面必须为 0）');
    assert.ok(!/^\s*\/\/\s*@resource\s+\S+/m.test(h), '轻量版不得 @resource 预下载资源');
});

test('依赖: 外部库缺席时封面/拼音必须走页面内降级（不得裸调用）', () => {
    const code = codeOf('steam-badges-card-view.user.js');
    // 封面：每个属性访问行，本行或上一行必须有存在性判定（跨行 if 块也算）
    const lines = code.split('\n');
    const guardRe = /if\s*\(\s*window\.SGLVCoverFallback|window\.SGLVCoverFallback\s*&&/;
    let coverUses = 0;
    lines.forEach(function (line, i) {
        if (!/SGLVCoverFallback\./.test(line)) return;
        coverUses++;
        const prev = i > 0 ? lines[i - 1] : '';
        assert.ok(guardRe.test(line) || guardRe.test(prev),
            'SGLVCoverFallback 调用点缺少存在性判定: L' + (i + 1) + ' ' + line.trim());
    });
    assert.ok(coverUses > 0, '封面降级接线应还在（宿主提供时用宿主）');
    // 拼音：_hasPinyin 判定 + 降级日志
    assert.match(code, /_hasPinyin:\s*function/, '拼音可用性判定函数要在');
    assert.match(code, /轻量模式：拼音搜索使用普通子串匹配/, '拼音缺席要有降级日志');
    // 中文索引：不再读 GM_getResourceText
    assert.ok(code.indexOf('GM_getResourceText') < 0, '轻量版不得读取 @resource 文本');
});

test('依赖: 脚本猫 lib 的 @require 一律钉具体版本（禁止 @main/@latest）', () => {
    const reqs = rawHeader().match(/@require\s+\S+/g) || [];
    reqs.forEach(r => {
        if (!/scriptcat\.org\/lib\//.test(r)) return;
        assert.match(r, /\/lib\/\d+\/\d+\.\d+\.\d+\//, '脚本猫 lib 必须钉版本: ' + r);
        assert.ok(!/@main|@latest/.test(r), '禁止 @main/@latest: ' + r);
    });
});

test('依赖: 不得引入已知 404 的 jsDelivr 封面/拼音路径（会让整个脚本加载失败）', () => {
    const h = rawHeader();
    assert.ok(!/steam-namespace[^/\s]*\/libs\/sglv-cover-fallback\.lib\.js/.test(h),
        'steam-namespace 仓没有 cover-fallback，jsDelivr 上是 404');
    assert.ok(!/steam-namespace[^/\s]*\/libs\/sglv-pinyin\.lib\.js/.test(h),
        'steam-namespace 仓没有 pinyin，jsDelivr 上是 404');
});

test('依赖: 清理与请求所需的 GM 能力与域名已在头部声明', () => {
    const h = rawHeader();
    // GM_deleteValue / GM_listValues 是启动清理遗留大缓存（防 64MiB）的必需能力
    ['GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues'].forEach(g => {
        assert.match(h, new RegExp('@grant\\s+' + g + '\\b'), '缺少 @grant ' + g);
    });
    ['store.steampowered.com', 'cdn.cloudflare.steamstatic.com',
        'cdn.akamai.steamstatic.com', 'shared.fastly.steamstatic.com'].forEach(d => {
        assert.match(h, new RegExp('@connect\\s+' + d.replace(/\./g, '\\.') + '\\b'), '缺少 @connect ' + d);
    });
    // v1.26.0：shared.akamai 只被外部封面降级库使用，轻量版不再声明
    assert.ok(!/@connect\s+shared\.akamai\.steamstatic\.com/.test(h),
        '轻量版不得保留仅供外部库使用的 @connect');
});

test('版本: @version / init 日志 / 导出兜底 三处一致', () => {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
    const v = /@version\s+(\d+\.\d+\.\d+)/.exec(raw);
    assert.ok(v, '缺少 @version');
    assert.ok(raw.indexOf('Pro v' + v[1]) > 0, 'init 日志版本与 @version 不一致');
    assert.ok(raw.indexOf("|| '" + v[1] + "'") > 0, '导出 scriptVersion 兜底与 @version 不一致');
});

// ---------------------------------------------------------------------------
// v1.23.0 图标守卫：@icon 的 data URI 必须与仓库里的 icon.svg 同源
// 背景：v1.23.0 重画了图标并落了一份 icon.svg 进仓库，@icon 是它的 data URI 编码。
//   两处手改就会漂移（README 显示的是一个样、脚本管理器显示的是另一个样）。
// ---------------------------------------------------------------------------
test('图标: @icon data URI 解码后与 icon.svg 完全一致', () => {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
    const m = /@icon\s+(data:image\/svg\+xml,[^\r\n]+)/.exec(raw);
    assert.ok(m, '缺少 @icon');
    const uri = m[1].trim();
    assert.equal((uri.match(/data:image\/svg\+xml,/g) || []).length, 1,
        'data URI 前缀不得重复（拼接过两遍会让图标整个失效）');
    let decoded;
    try {
        decoded = decodeURIComponent(uri.split(',').slice(1).join(','));
    } catch (e) {
        assert.fail('@icon 不是合法的百分号编码: ' + e.message);
    }
    const svg = fs.readFileSync(path.join(__dirname, '..', 'icon.svg'), 'utf8');
    assert.equal(decoded, svg, '@icon 与 icon.svg 内容不一致（改了图标必须两边同步）');
});

test('图标: README 引用了 icon.svg（介绍文件与脚本用同一枚图标）', () => {
    const md = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    assert.match(md, /icon\.svg/, 'README 应引用 icon.svg');
});

// ---------------------------------------------------------------------------
// v1.25.0：429 冷却时长解析（Retry-After → ms）
// 背景：旧实现 429 后按 1s/2s 硬重试，在分钟级限流窗口里必然再次 429，
//   还会把 'HTTP 429' 写进 30 分钟负缓存（用户半小时都看到「—」）。
// ---------------------------------------------------------------------------
test('sbcParseRetryAfterMs: 秒数写法（"45" → 45s）', () => {
    assert.equal(P.sbcParseRetryAfterMs('45', Date.now(), 30000, 120000), 45000);
    assert.equal(P.sbcParseRetryAfterMs(' 45 ', Date.now(), 30000, 120000), 45000);
    assert.equal(P.sbcParseRetryAfterMs('0.5', Date.now(), 30000, 120000), 500);
});

test('sbcParseRetryAfterMs: HTTP-date 写法按差值算', () => {
    const now = Date.UTC(2026, 10, 22, 12, 0, 0);
    const future = new Date(now + 20000).toUTCString();
    assert.equal(P.sbcParseRetryAfterMs(future, now, 30000, 120000), 20000);
    // 过去的日期（时钟漂移）→ 夹到缺省，不能给出负冷却
    const past = new Date(now - 60000).toUTCString();
    assert.equal(P.sbcParseRetryAfterMs(past, now, 30000, 120000), 30000);
});

test('sbcParseRetryAfterMs: 缺省与脏值一律退回缺省值', () => {
    assert.equal(P.sbcParseRetryAfterMs(null, Date.now(), 30000, 120000), 30000);
    assert.equal(P.sbcParseRetryAfterMs(undefined, Date.now(), 30000, 120000), 30000);
    assert.equal(P.sbcParseRetryAfterMs('', Date.now(), 30000, 120000), 30000);
    assert.equal(P.sbcParseRetryAfterMs('soon', Date.now(), 30000, 120000), 30000);
    assert.equal(P.sbcParseRetryAfterMs('-5', Date.now(), 30000, 120000), 30000);
    assert.equal(P.sbcParseRetryAfterMs('0', Date.now(), 30000, 120000), 30000);
});

test('sbcParseRetryAfterMs: 上限封顶（Retry-After 再大也不超过 cap）', () => {
    assert.equal(P.sbcParseRetryAfterMs('3600', Date.now(), 30000, 120000), 120000);
    assert.equal(P.sbcParseRetryAfterMs('3600', Date.now(), 30000, undefined), 120000, '缺 cap 时用内置 120s');
    assert.equal(P.sbcParseRetryAfterMs('x', Date.now(), undefined, undefined), 30000, '缺 default 时用内置 30s');
});

test('sbcShouldNegCacheError: 桥接故障与 429 都不许进负缓存', () => {
    const bridge = new Error('管理器无响应'); bridge.bridge = true;
    const limited = new Error('HTTP 429'); limited.rateLimited = true;
    const server = new Error('HTTP 500');
    assert.equal(P.sbcShouldNegCacheError(bridge), false);
    assert.equal(P.sbcShouldNegCacheError(limited), false, '429 锁 30 分钟会让用户以为「没卡在售」');
    assert.equal(P.sbcShouldNegCacheError(server), true);
    assert.equal(P.sbcShouldNegCacheError(null), true);
});

// ---------------------------------------------------------------------------
// v1.25.1：重页面（物品挂单页）取号限速
// 依据仓内实测：相邻 ≥1100ms + 62s 窗口 ≤18 个请求（steam-market-enhancer v1.4.8 事故复盘）
// ---------------------------------------------------------------------------
test('sbcHeavyPageWaitMs: 第一次请求立刻放行', () => {
    assert.equal(P.sbcHeavyPageWaitMs(Date.now(), 0, [], 1100, 62000, 18), 0);
    assert.equal(P.sbcHeavyPageWaitMs(Date.now(), 0, undefined, 1100, 62000, 18), 0);
});

test('sbcHeavyPageWaitMs: 相邻最小间隔不足时补差', () => {
    const now = 1000000;
    assert.equal(P.sbcHeavyPageWaitMs(now, now - 300, [], 1100, 62000, 18), 800);
    assert.equal(P.sbcHeavyPageWaitMs(now, now - 1100, [], 1100, 62000, 18), 0, '刚好够间隔就放行');
});

test('sbcHeavyPageWaitMs: 窗口塞满后等最老的滑出', () => {
    const now = 1000000;
    const times = Array.from({ length: 18 }, (_, i) => now - 61000 + i * 1000);  // 18 个都还在窗口内
    const oldest = times[0];
    // 传入 lastAt = 最近一次放行（间隔约束已满足），只考察窗口约束
    assert.equal(
        P.sbcHeavyPageWaitMs(now, times[times.length - 1], times, 1100, 62000, 18),
        62000 - (now - oldest) + 50,
        '窗口满 18 个时必须等到最老的那个滑出窗口'
    );
});

test('sbcHeavyPageWaitMs: 窗口外的旧记录不算数', () => {
    const now = 1000000;
    const times = [now - 70000, now - 69000, now - 65000];   // 全在 62s 窗口外
    assert.equal(P.sbcHeavyPageWaitMs(now, 0, times, 0, 62000, 18), 0);
});

test('sbcHeavyPageWaitMs: 间隔与窗口两条约束取更严格的那个', () => {
    const now = 1000000;
    const times = Array.from({ length: 18 }, (_, i) => now - 60000 + i * 1000);
    const gapWait = 1000;                                     // 刚发过，还差 1000ms 满足间隔
    const winWait = 62000 - (now - times[0]) + 50;            // 更久
    assert.equal(P.sbcHeavyPageWaitMs(now, now - 100, times, 1100, 62000, 18), Math.max(gapWait, winWait));
});

// ---------------------------------------------------------------------------
// v1.27.0：Steam 市场改版（2026-11-24）后的新接口适配
//   新接口 /market/actions?q=Search 的价格是本地化字符串、tags 恒为空，
//   下面这组用例逐条钉住「价格怎么解析 / 闪卡怎么判 / 结果怎么归一化」。
// ---------------------------------------------------------------------------

// 一条来自线上响应的真实结构（The Room，app 288160）：普通卡
function mkSearchItem(o) {
    o = o || {};
    return Object.assign({
        strHash: '288160-Chapter 1',
        cSellOrders: 776,
        cBuyOrders: 0,
        unSteamFee: 100,
        unPublisherFee: 100,
        eCurrency: 24,
        strMinSellSubtotal: '₹8.00',
        asset_description: {
            appid: 753, classid: '543195085', icon_url: 'IzMF03bk', commodity: true, tags: [],
            name: 'Chapter 1', market_name: 'Chapter 1', market_hash_name: '288160-Chapter 1',
            type: 'The Room 集换式卡牌', owner_actions: []
        },
        app: { appid: 753, strName: 'Steam' }
    }, o);
}

test('sbcParseLocalizedPriceText: 各钱包货币 / 各地区分隔符写法', () => {
    const f = P.sbcParseLocalizedPriceText;
    assert.equal(f('₹8.00'), 8);
    assert.equal(f('₹ 12.80'), 12.8);
    assert.equal(f('¥0.57'), 0.57);
    assert.equal(f('¥ 8'), 8);
    assert.equal(f('$1,234.56'), 1234.56);
    assert.equal(f('₹183,369.00'), 183369);          // 线上实测：高价闪卡的千分位写法
    assert.equal(f('1.234,56 €'), 1234.56);          // 德语：点千分位、逗号小数点
    assert.equal(f('1 234,56 ₽'), 1234.56);          // 俄语：空格千分位、符号后置
    assert.equal(f('₩8000'), 8000);                 // 无小数货币
    assert.equal(f('S$1,234.56'), 1234.56);
});

test('sbcParseLocalizedPriceText: 只有一种分隔符 —— 其后 1~2 位才是小数点', () => {
    const f = P.sbcParseLocalizedPriceText;
    assert.equal(f('8.00'), 8);
    assert.equal(f('0.57'), 0.57);
    assert.equal(f('12.5'), 12.5);
    assert.equal(f('1,234'), 1234);                  // 英式千分位（后面 3 位 → 不是小数点）
    assert.equal(f('1.234'), 1234);                  // 德式千分位
    assert.equal(f('1,23'), 1.23);                   // 法式小数（后面 2 位 → 小数点）
    assert.equal(f('1,234,567'), 1234567);           // 出现多次 → 全是千分位
});

test('sbcParseLocalizedPriceText: 脏值一律 null（未知 ≠ 0）', () => {
    const f = P.sbcParseLocalizedPriceText;
    assert.equal(f(''), null);
    assert.equal(f(null), null);
    assert.equal(f(undefined), null);
    assert.equal(f('—'), null);
    assert.equal(f('N/A'), null);
    assert.equal(f('₹'), null);
    // v1.14.7 的老坑：货币符号后面夹零宽字符
    assert.equal(f('₹\u200b57.50'), 57.5);
});

test('sbcIsFoilMarketHash: 认两种闪卡后缀（新游戏 (Foil) / 老游戏 (Foil Trading Card)），只看末尾括号', () => {
    const f = P.sbcIsFoilMarketHash;
    assert.equal(f('288160-Chapter 1 (Foil)'), true);              // 新游戏
    assert.equal(f('440-SPY (Foil Trading Card)'), true);          // 老游戏（TF2 / Dota 2，实机确认）
    assert.equal(f('288160-Chapter 1 (Foil)  '), true);
    assert.equal(f('288160-Chapter 1'), false);
    assert.equal(f('440-SPY (Trading Card)'), false, '老游戏的普通卡带 (Trading Card)，不是闪卡');
    assert.equal(f('440-Foiled Again'), false);                   // 名字里带 Foil 不算（只在末尾括号里才认）
    assert.equal(f(''), false);
    assert.equal(f(null), false);
});

test('sbcMarketHashBase: 普通卡与闪卡剥掉各自后缀后得到同一个基名（配对的前提）', () => {
    const f = P.sbcMarketHashBase;
    assert.equal(f('440-SPY (Foil Trading Card)'), '440-SPY');
    assert.equal(f('440-SPY (Trading Card)'), '440-SPY');
    assert.equal(f('288160-Chapter 1 (Foil)'), '288160-Chapter 1');
    assert.equal(f('288160-Chapter 1'), '288160-Chapter 1');
    assert.equal(f('730-SWAT (Foil)'), f('730-SWAT'));
    assert.equal(f(''), '');
});

test('sbcNormalizeMarketSearchItem: 老游戏（TF2 式命名）—— 闪卡靠 (Foil Trading Card) 判定，基名与普通卡一致', () => {
    const normal = P.sbcNormalizeMarketSearchItem(mkSearchItem({
        strMinSellSubtotal: '₹4.00',
        asset_description: {
            market_hash_name: '440-SPY (Trading Card)', name: '间谍 (集换式卡牌)', tags: [],
            type: 'Team Fortress 2 集换式卡牌'
        }
    }));
    const foil = P.sbcNormalizeMarketSearchItem(mkSearchItem({
        strMinSellSubtotal: '₹92.00',
        asset_description: {
            market_hash_name: '440-SPY (Foil Trading Card)', name: '间谍 (闪亮 集换式卡牌)', tags: [],
            type: 'Team Fortress 2 闪亮 集换式卡牌'
        }
    }));
    assert.equal(normal.foil, false);
    assert.equal(normal.name, '间谍');
    assert.equal(foil.foil, true, '实机踩坑：只认 (Foil) 会把 TF2 / Dota 2 的闪卡全判成普通卡');
    assert.equal(foil.name, '间谍', '老游戏的「(闪亮 集换式卡牌)」后缀也要剥掉');
    assert.equal(foil.hashName, '440-SPY (Foil Trading Card)', '真实 hash 原样保留（市场链接要用）');
    assert.equal(foil.baseHash, normal.baseHash, '两者基名必须相同，闪卡才能沿用普通卡名');
    assert.equal(foil.sellPrice, 9200);
});

test('sbcNormalizeMarketSearchItem: 普通卡 —— 字段映射 + 价格解析 + 名称清理', () => {
    const n = P.sbcNormalizeMarketSearchItem(mkSearchItem());
    assert.ok(n, '有 hashName 就必须归一化成功');
    assert.equal(n.foil, false);
    assert.equal(n.hashName, '288160-Chapter 1');
    assert.equal(n.baseHash, '288160-Chapter 1');
    assert.equal(n.name, 'Chapter 1');
    assert.equal(n.classId, '543195085');
    assert.equal(n.iconPath, 'IzMF03bk');
    assert.equal(n.priceText, '₹8.00');
    assert.equal(n.sellPrice, 800, '单位金额 → 钱包货币分值（下游全部按分计算）');
    assert.equal(n.listings, 776);
    assert.equal(n.buyOrders, 0);
    assert.equal(n.type, 'The Room 集换式卡牌');
});

test('sbcNormalizeMarketSearchItem: 闪卡 —— 靠 hash 判定，去掉本地化后缀，baseHash 指向普通卡', () => {
    const n = P.sbcNormalizeMarketSearchItem(mkSearchItem({
        strHash: '288160-Chapter 1 (Foil)',
        cSellOrders: 22,
        strMinSellSubtotal: '₹14.00',
        asset_description: {
            appid: 753, classid: '543209642', icon_url: 'IzMF03bk2', tags: [],
            name: 'Chapter 1 (闪亮)', market_name: 'Chapter 1 (闪亮)',
            market_hash_name: '288160-Chapter 1 (Foil)', type: 'The Room 闪亮 集换式卡牌'
        }
    }));
    assert.equal(n.foil, true);
    assert.equal(n.hashName, '288160-Chapter 1 (Foil)');
    assert.equal(n.baseHash, '288160-Chapter 1');
    assert.equal(n.name, 'Chapter 1', '中文后缀「(闪亮)」必须剥掉');
    assert.equal(n.sellPrice, 1400);
    assert.equal(n.listings, 22);
});

test('sbcNormalizeMarketSearchItem: 其它语言的闪卡后缀剥不掉时保留原名（由配对环节沿用普通卡名）', () => {
    const n = P.sbcNormalizeMarketSearchItem(mkSearchItem({
        asset_description: {
            market_hash_name: '10-Card (Foil)', name: 'Card (Glänzend)', tags: []
        }
    }));
    assert.equal(n.foil, true);
    assert.equal(n.name, 'Card (Glänzend)', '不认识的后缀不乱剥');
});

test('sbcNormalizeMarketSearchItem: 没有 hash / 价格缺失 → 如实返回', () => {
    assert.equal(P.sbcNormalizeMarketSearchItem(null), null);
    assert.equal(P.sbcNormalizeMarketSearchItem({}), null);
    assert.equal(P.sbcNormalizeMarketSearchItem({ asset_description: {} }), null);
    const noPrice = P.sbcNormalizeMarketSearchItem(mkSearchItem({ strMinSellSubtotal: '' }));
    assert.equal(noPrice.sellPrice, null, '没价格就是 null，不是 0');
    const hashOnly = P.sbcNormalizeMarketSearchItem({ strHash: '10-Only' });
    assert.equal(hashOnly.hashName, '10-Only');
    assert.equal(hashOnly.name, 'Only', '没有 name 时回退 hash_name 并去掉 appid 前缀');
});

test('sbcIsMarketSourceFailure: 4xx（非 429）与响应结构异常算行情源故障；桥接 / 限流 / 5xx 不算', () => {
    const f = P.sbcIsMarketSourceFailure;
    assert.equal(f({ status: 404 }), true);
    assert.equal(f({ status: 403 }), true);
    assert.equal(f({ status: 400 }), true);
    assert.equal(f({ source: true }), true);
    assert.equal(f({ status: 429, rateLimited: true }), false, '限流由共享闸门负责，不是源挂了');
    assert.equal(f({ bridge: true, status: 404 }), false, '桥接故障对所有 appId 同时成立，归桥接熔断');
    assert.equal(f({ status: 500 }), false, '5xx 是瞬时故障');
    assert.equal(f({ status: 0 }), false);
    assert.equal(f(new Error('网络请求失败')), false);
    assert.equal(f(null), false);
    // 与负缓存分类器的配合：404 两条都认（既进负缓存，又计入源熔断）
    assert.equal(P.sbcShouldNegCacheError({ status: 404 }), true);
});

test('sbcIsStaleFallbackUsable: 结构完整且未超过最大年龄的旧缓存才能兜底', () => {
    const now = 1000000000;
    const day = 86400000;
    const ok = { updatedAt: now - 9 * day, cards: [{ hashName: '1-A' }] };
    assert.equal(P.sbcIsStaleFallbackUsable(ok, now, 30 * day), true);
    assert.equal(P.sbcIsStaleFallbackUsable(ok, now, 9 * day), true, '边界：恰好等于最大年龄仍可用');
    assert.equal(P.sbcIsStaleFallbackUsable(ok, now, 8 * day), false, '太老的不用');
    assert.equal(P.sbcIsStaleFallbackUsable({ updatedAt: now, cards: [] }, now, 30 * day), false, '没有卡牌数据的不算');
    assert.equal(P.sbcIsStaleFallbackUsable({ cards: [{ hashName: '1-A' }] }, now, 30 * day), false, '没有时间戳的不算');
    assert.equal(P.sbcIsStaleFallbackUsable(null, now, 30 * day), false);
});

test('sbcSlimTradeMatches: 去掉 theirCards，其余字段原样，且不改入参', () => {
    const m = { steamId: '76561198000000001', name: 'A', score: 3, canGive: ['x'], canGet: ['y'],
        theirCards: [{ hashName: '1-A' }, { hashName: '1-B' }], truncated: false };
    const out = P.sbcSlimTradeMatches([m, { steamId: '76561198000000002', score: 1 }]);
    assert.equal(out.length, 2);
    assert.equal('theirCards' in out[0], false, '完整卡清单不得进持久化缓存');
    assert.equal(out[0].steamId, m.steamId);
    assert.equal(out[0].name, 'A');
    assert.equal(out[0].score, 3);
    assert.deepEqual(out[0].canGive, ['x']);
    assert.equal(out[0].truncated, false);
    assert.equal(m.theirCards.length, 2, '不得就地删掉内存里的 theirCards（本会话还要用）');
    assert.deepEqual(P.sbcSlimTradeMatches(null), []);
    assert.deepEqual(P.sbcSlimTradeMatches('x'), []);
});

test('sbcSelectBotCandidates: 「先取前 3N 再取前 N」与「直接取前 N」一致（bot 列表缓存只留候选池的前提）', () => {
    // 确定性伪随机：构造 400 个 bot，matchEverything / totalItems / steamId 各不相同
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const bots = Array.from({ length: 400 }, (_, i) => ({
        steamId: String(76561190000000000 + i),
        matchEverything: rnd() < 0.3 ? 1 : 0,
        totalItems: Math.floor(rnd() * 50000),
        tradeToken: 'tok' + i
    }));
    for (const n of [1, 7, 50, 120]) {
        const direct = P.sbcSelectBotCandidates(bots, { max: n });
        const viaPrefix = P.sbcSelectBotCandidates(P.sbcSelectBotCandidates(bots, { max: n * 3 }), { max: n });
        assert.deepEqual(viaPrefix.map(b => b.steamId), direct.map(b => b.steamId), 'max=' + n);
        assert.equal(direct.length, n);
    }
});
