/**
 * steam-badges-card-view — v1.30.0 集卡助手（批量补卡链接）
 *
 * 纪律：纯逻辑直接从主脚本 ==SBC-PURE-BEGIN==...==SBC-PURE-END== 区块求值，
 * 测的就是油猴脚本里真实运行的代码；接线用静态切片断言。
 * 运行：node --test test/collect-assistant.test.js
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

// ---------------------------------------------------------------------------
// sbcParseMultibuyItems：缺卡清单取自卡牌页官方「购买剩余卡牌」链接
// ---------------------------------------------------------------------------
test('sbcParseMultibuyItems: 解析 items[]/qty[] 并解码名称', () => {
    const href = 'https://steamcommunity.com/market/multibuy?appid=753'
        + '&items[]=730-Alyx%20Vance&qty[]=1'
        + '&items[]=730-Breen%20%28Trading%20Card%29&qty[]=2';
    const items = P.sbcParseMultibuyItems(href);
    assert.equal(items.length, 2);
    assert.deepEqual(items[0], { name: '730-Alyx Vance', qty: 1 });
    assert.deepEqual(items[1], { name: '730-Breen (Trading Card)', qty: 2 });
});

test('sbcParseMultibuyItems: 兼容 &amp; 与 + 号空格；丢弃 qty<=0 / 非数字', () => {
    const href = '/market/multibuy?appid=753&amp;items[]=440+Refined&amp;qty[]=1&amp;items[]=440-Bad&amp;qty[]=0&amp;items[]=440-NaN&amp;qty[]=x';
    const items = P.sbcParseMultibuyItems(href);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0], { name: '440 Refined', qty: 1 });
});

test('sbcParseMultibuyItems: 非 multibuy 链接 / 空值一律空数组', () => {
    assert.deepEqual(P.sbcParseMultibuyItems(''), []);
    assert.deepEqual(P.sbcParseMultibuyItems(null), []);
    assert.deepEqual(P.sbcParseMultibuyItems('/market/listings/753/730-A'), []);
    assert.deepEqual(P.sbcParseMultibuyItems('/market/multibuy'), []);
});

// ---------------------------------------------------------------------------
// sbcBuildMultibuyLinks：合并多游戏缺卡 + 每链接 ≤15 条
// ---------------------------------------------------------------------------
test('sbcBuildMultibuyLinks: 每 15 个条目拆一个链接，qty 原样带上', () => {
    const items = [];
    for (let i = 0; i < 16; i++) items.push({ name: '730-Card ' + i, qty: i === 0 ? 2 : 1 });
    const links = P.sbcBuildMultibuyLinks(items, 15);
    assert.equal(links.length, 2, '16 条应拆成 2 个链接');
    assert.ok(links[0].startsWith('https://steamcommunity.com/market/multibuy?appid=753'));
    assert.equal((links[0].match(/items\[\]=/g) || []).length, 15, '第一条 15 条');
    assert.equal((links[1].match(/items\[\]=/g) || []).length, 1, '第二条 1 条');
    assert.ok(links[0].includes('items[]=730-Card%200&qty[]=2'), '名称编码正确、qty 保留');
    assert.ok(!links[0].includes(' ') && !links[0].includes('+'), '链接内不应出现未编码空格/加号');
});

test('sbcBuildMultibuyLinks: 空清单 / 非法条目返回空数组；默认上限 15', () => {
    assert.deepEqual(P.sbcBuildMultibuyLinks([], 15), []);
    assert.deepEqual(P.sbcBuildMultibuyLinks(null), []);
    assert.deepEqual(P.sbcBuildMultibuyLinks([{ name: '', qty: 1 }, { name: 'x', qty: 0 }, { name: 'y', qty: 'NaN' }]), []);
    const items = [];
    for (let i = 0; i < 30; i++) items.push({ name: 'c' + i, qty: 1 });
    const links = P.sbcBuildMultibuyLinks(items);
    assert.equal(links.length, 2, '30 条按默认每链接 15 条拆 2 个');
});

// ---------------------------------------------------------------------------
// sbcCollectCost：缺货不算 0 元
// ---------------------------------------------------------------------------
test('sbcCollectCost: 最低在售价 × 张数求和，缺价计入 noStock', () => {
    const items = [
        { name: '730-A', qty: 1 },
        { name: '730-B', qty: 2 },
        { name: '730-C', qty: 1 }
    ];
    const res = P.sbcCollectCost(items, { '730-A': 150, '730-B': 200, '730-C': 0 });
    assert.equal(res.cost, 150 + 400, 'A 150 + B 200×2 = 550 分');
    assert.equal(res.pricedItems, 2);
    assert.equal(res.pricedQty, 3);
    assert.equal(res.noStock, 1, 'C 无价计入缺货');
});

test('sbcCollectCost: 全部没有在售 → cost=null（不是 0 元）', () => {
    const res = P.sbcCollectCost([{ name: '730-X', qty: 2 }], {});
    assert.equal(res.cost, null);
    assert.equal(res.noStock, 2);
    assert.equal(res.pricedItems, 0);
});

test('sbcCollectCost: 空清单 / 空价格表不抛异常', () => {
    assert.deepEqual(P.sbcCollectCost([], {}), { cost: null, pricedItems: 0, pricedQty: 0, noStock: 0 });
    assert.equal(P.sbcCollectCost(null, null).cost, null);
});

test('sbcMultibuyPreflightOk: 只认批量购买表标记', () => {
    assert.equal(P.sbcMultibuyPreflightOk('<table class="market_multi_table">'), true);
    assert.equal(P.sbcMultibuyPreflightOk('<div>error</div>'), false);
    assert.equal(P.sbcMultibuyPreflightOk(null), false);
});

// ---------------------------------------------------------------------------
// sbcCollectClassifyBadge：分类（started / up / zero / ready）
// ---------------------------------------------------------------------------
test('sbcCollectClassifyBadge: 进行中 / 已有徽章可升级 / 一张都没有', () => {
    const started = P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 2, collected: 3, total: 5 });
    assert.equal(started.ready, false);
    assert.equal(started.row.group, 'started');
    assert.equal(started.row.missing, 2);
    assert.equal(started.row.level, 2);

    const up = P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 3, collected: 0, total: 0 });
    assert.equal(up.row.group, 'up');
    assert.equal(up.row.missing, null);
    assert.equal(up.row.total, null);

    const zero = P.sbcCollectClassifyBadge({ appId: '440', gameName: 'TF2', level: 0, collected: 0, total: 0 });
    assert.equal(zero.row.group, 'zero');
});

test('sbcCollectClassifyBadge: 卡已集齐 → ready；满级 / 闪卡 / 无 appId 跳过', () => {
    const ready = P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 1, collected: 5, total: 5 });
    assert.equal(ready.ready, true);
    assert.equal(ready.title, 'CS');

    const craft = P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 0, collected: 0, total: 0, hasCraftButton: true });
    assert.equal(craft.ready, true, '有 Steam 原生合卡按钮也算 ready');

    assert.equal(P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 5, collected: 5, total: 5 }), null, '满级跳过');
    assert.equal(P.sbcCollectClassifyBadge({ appId: '730', gameName: 'CS', level: 1, collected: 1, total: 5, isFoil: true }), null, '闪卡跳过');
    assert.equal(P.sbcCollectClassifyBadge({ appId: '', gameName: 'X' }), null, '无 appId 跳过');
});

// ---------------------------------------------------------------------------
// 接线：页签 / 菜单 / 数据来源 / 安全边界
// ---------------------------------------------------------------------------
test('接线: 分析中心注册「集卡助手」页签 + 菜单入口', () => {
    assert.ok(SRC.indexOf('data-tab="collect">集卡助手</button>') >= 0, '缺集卡助手页签按钮');
    assert.ok(SRC.indexOf("case 'collect': renderCollectAssistant(content); break;") >= 0, '页签未接入分发');
    assert.ok(SRC.indexOf("GM_registerMenuCommand('打开集卡助手 (Pro)', openCollectAssistant);") >= 0, '缺油猴菜单入口');
});

test('数据源: 跨页读 /my/badges/、卡牌页取 /market/multibuy 链接、批量链接上限 15', () => {
    assert.ok(SRC.indexOf("/my/badges/?p=' + p") >= 0, '缺徽章页分页地址');
    assert.ok(SRC.indexOf('/market/multibuy') >= 0, '缺官方购买链接解析');
    assert.ok(SRC.indexOf('COLLECT_MULTIBUY_PER_LINK = 15') >= 0, '每链接上限必须是 15');
    assert.ok(SRC.indexOf('sbcBuildMultibuyLinks(items, COLLECT_MULTIBUY_PER_LINK)') >= 0, '生成链接未走纯函数');
    assert.ok(SRC.indexOf('sbcMultibuyPreflightOk(html)') >= 0, '链接打开前缺可达性检查');
    assert.ok(SRC.indexOf('market_multi_table') >= 0, '缺预检标记');
});

test('安全: 集卡助手只生成链接，不自动下单 / 不绕过网络出口', () => {
    const start = SRC.indexOf("GM_registerMenuCommand('打开集卡助手 (Pro)'");
    const at = SRC.indexOf('function collectSleep(');
    const end = SRC.indexOf('function toggleAnalysisPanel()', at);
    assert.ok(start >= 0 || at > 0, '找不到集卡助手代码块');
    const block = SRC.slice(at, end);
    for (const banned of ['ConfirmSellItem', 'SellItemDialog', 'GM_xmlhttpRequest', 'market/buyorder', 'buyorder/create']) {
        assert.equal(block.indexOf(banned), -1, '集卡助手不得出现：' + banned);
    }
    assert.ok(block.indexOf('window.open') >= 0, '应在新标签页打开（不自动提交）');
    assert.ok(block.indexOf('ev.preventDefault()') >= 0, '链接点击应走自检流程而非直接放行');
});

test('抽取器: extractBadgesFromDOM 支持传入解析后的文档（跨页复用）', () => {
    assert.ok(SRC.indexOf('function extractBadgesFromDOM(root)') >= 0, '缺少 root 参数');
    const at = SRC.indexOf('function extractBadgesFromDOM(root)');
    const body = SRC.slice(at, at + 800);
    assert.ok(body.indexOf("querySelectorAll('.badge_row')") >= 0, '应按 root 取 .badge_row');
    assert.ok(body.indexOf('var isLiveDoc') >= 0, '应对非当前页跳过图片缓存写入');
});
