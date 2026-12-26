/**
 * steam-badges-card-view — v1.34.0 闲置卖卡「按最高求购价卖卡」
 *
 * 参考 steam-card-seller v12（orderbook 轻量盘口 + 预览 → 试卖 3 张 → 全部卖出 + 节流/熔断）。
 * 纪律：
 *   - 纯函数直接从主脚本 ==SBC-PURE-BEGIN==...==SBC-PURE-END== 求值（测的就是线上真实代码）；
 *   - 接线守卫用函数体切片断言 + 变异自检（故意注入违规必须翻红）。
 *
 * 运行：node --test test/card-sell.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripCode } = require('../shared/test/_strip-code.js');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const SRC = fs.readFileSync(SCRIPT, 'utf8');
const BEGIN = '// ==SBC-PURE-BEGIN==';
const END = '// ==SBC-PURE-END==';

function loadPure(src) {
    const start = src.indexOf(BEGIN);
    const end = src.indexOf(END);
    assert.ok(start >= 0 && end > start, '主脚本缺少 SBC-PURE 标记');
    const code = src.slice(start + BEGIN.length, end);
    const factory = new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;');
    const pure = factory();
    assert.ok(pure, '纯核心区块未定义 SBCPure');
    return pure;
}

const P = loadPure(SRC);

/** 取函数体（剥码后按大括号配对，原文切片保留字符串） */
function fnBody(src, name) {
    const code = stripCode(src);
    const re = new RegExp('function\\s+' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(');
    const m = re.exec(code);
    if (!m) return '';
    const braceStart = code.indexOf('{', m.index);
    if (braceStart < 0) return '';
    let depth = 0, end = -1;
    for (let i = braceStart; i < code.length; i++) {
        if (code[i] === '{') depth++;
        else if (code[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return '';
    const lineOf = (pos) => { let n = 1; for (let i = 0; i < pos; i++) if (code[i] === '\n') n++; return n; };
    const startLine = lineOf(braceStart), endLine = lineOf(end);
    return src.split('\n').slice(startLine - 1, endLine).join('\n');
}

// ---------------------------------------------------------------------------
// 纯函数：orderbook 轻量盘口解析
// ---------------------------------------------------------------------------
test('sbcParseOrderBookLite: 取 amtMaxBuyOrder（分）+ rgCompactBuyOrders 数量', () => {
    const r = P.sbcParseOrderBookLite({
        success: true,
        data: { success: true, data: { amtMaxBuyOrder: '123', rgCompactBuyOrders: [['123', '2'], ['120', '3']], amtMinSellOrder: '150' } }
    });
    assert.deepEqual(r, { buyCents: 123, buyOrderCount: 5, noMarket: false });
});

test('sbcParseOrderBookLite: 兼容顶层 data 与数字型最高买单；无买单 → noMarket', () => {
    const r1 = P.sbcParseOrderBookLite({ success: true, data: { amtMaxBuyOrder: 77 } });
    assert.equal(r1.buyCents, 77);
    assert.equal(r1.buyOrderCount, 0);
    assert.equal(r1.noMarket, false);
    const r2 = P.sbcParseOrderBookLite({ success: true, data: { amtMaxBuyOrder: '0' } });
    assert.equal(r2.buyCents, 0);
    assert.equal(r2.noMarket, true);
});

test('sbcParseOrderBookLite: 软失败/内层失败/畸形一律 null（交回重页面链路）', () => {
    assert.equal(P.sbcParseOrderBookLite(null), null);
    assert.equal(P.sbcParseOrderBookLite({ success: false }), null);
    assert.equal(P.sbcParseOrderBookLite({ success: true, data: { success: false } }), null);
    assert.equal(P.sbcParseOrderBookLite({ success: true, data: { success: true, data: { success: false } } }), null);
    assert.equal(P.sbcParseOrderBookLite({}), null);
});

// ---------------------------------------------------------------------------
// 纯函数：卖卡队列规划
// ---------------------------------------------------------------------------
const CNY = P.sbcFeeProfile('CNY');

test('sbcSellQueue: 按最高求购价逐张排队（appid 753 / contextid 6 / 到手税后）', () => {
    const rows = [{
        key: 'k1', appId: '220', name: 'Card A', hashName: '220-Card A', foil: false,
        sellable: 2, tradableAssetIds: ['111', '222', '333']
    }];
    // CNY 买方价 100 分 → 卖家到手 85 分（85 + 7 + 8 = 100）
    const plan = P.sbcSellQueue(rows, { '220-Card A': { buyCents: 100, buyOrderCount: 4 } }, {
        publisherFeePercent: 0.10, profile: CNY
    });
    assert.equal(plan.items.length, 2, '只排 sellable 张（不多卖）');
    assert.equal(plan.items[0].assetid, '111');
    assert.equal(plan.items[1].assetid, '222');
    assert.equal(plan.items[0].appid, '753');
    assert.equal(plan.items[0].contextid, '6');
    assert.equal(plan.items[0].buyCents, 100);
    assert.equal(plan.items[0].netCents, 85);
    assert.equal(plan.totals.count, 2);
    assert.equal(plan.totals.grossCents, 200);
    assert.equal(plan.totals.netCents, 170);
    assert.equal(plan.skipped.length, 0);
});

test('sbcSellQueue: 无求购 / 低于门槛 / 低于最低到手 / 缺副本 → 分因跳过，绝不编造', () => {
    const rows = [
        { key: 'a', name: 'NoBuy', hashName: 'h-a', sellable: 1, tradableAssetIds: ['1'] },
        { key: 'b', name: 'LowBuy', hashName: 'h-b', sellable: 1, tradableAssetIds: ['2'] },
        { key: 'c', name: 'LowNet', hashName: 'h-c', sellable: 1, tradableAssetIds: ['3'] },
        { key: 'd', name: 'NoId', hashName: 'h-d', sellable: 1, tradableAssetIds: [] },
        { key: 'e', name: 'NumericMap', hashName: 'h-e', sellable: 1, tradableAssetIds: ['5'] }
    ];
    const plan = P.sbcSellQueue(rows, {
        'h-b': 10,                 // CNY 最低买方价 21 分 → 不可成交
        'h-c': { buyCents: 100 },  // 到手 85 < 最低到手 90
        'h-d': 120,
        'h-e': 120
    }, { publisherFeePercent: 0.10, profile: CNY, minNetCents: 90 });
    assert.equal(plan.items.length, 1);
    assert.equal(plan.items[0].assetid, '5', 'buyByHash 支持直接传分值');
    assert.equal(plan.items[0].netCents, 103, '120 分买方价 → 到手 103 分');
    const reasons = {};
    plan.skipped.forEach(s => { reasons[s.key] = s.reason; });
    assert.equal(reasons.a, 'no_buy');
    assert.equal(reasons.b, 'below_min_buyer');
    assert.equal(reasons.c, 'below_min_net');
    assert.equal(reasons.d, 'no_assetid');
});

test('sbcSellQueue: 空输入安全', () => {
    const plan = P.sbcSellQueue(null, null, null);
    assert.deepEqual(plan.items, []);
    assert.deepEqual(plan.skipped, []);
    assert.equal(plan.totals.count, 0);
});

// ---------------------------------------------------------------------------
// 纯函数：sellitem 应答 / 错误分类 / 延迟 / 熔断
// ---------------------------------------------------------------------------
test('sbcParseSellItemResponse: 成功 / 待确认 / 失败 / 无法解析', () => {
    assert.deepEqual(P.sbcParseSellItemResponse('{"success":true}'), { ok: true, pending: false, unparsed: false, message: '' });
    const p = P.sbcParseSellItemResponse('{"success":1,"needs_mobile_confirmation":true}');
    assert.equal(p.ok, true);
    assert.equal(p.pending, true);
    const f = P.sbcParseSellItemResponse('{"success":false,"message":"There was a problem listing your item"}');
    assert.equal(f.ok, false);
    assert.equal(f.unparsed, false);
    assert.equal(f.message, 'There was a problem listing your item');
    assert.equal(P.sbcParseSellItemResponse('<html>').unparsed, true);
    assert.equal(P.sbcParseSellItemResponse('').unparsed, true);
});

test('sbcSellErrorKind: 会话失效=fatal / 网络超时=unknown / 429=rate / 其余=fail', () => {
    assert.equal(P.sbcSellErrorKind(new Error('The session mismatch error occurred')), 'fatal');
    assert.equal(P.sbcSellErrorKind('Invalid session'), 'fatal');
    assert.equal(P.sbcSellErrorKind(new Error('请先登录后再操作')), 'fatal');
    assert.equal(P.sbcSellErrorKind({ rateLimited: true }), 'rate');
    assert.equal(P.sbcSellErrorKind({ status: 429 }), 'rate');
    assert.equal(P.sbcSellErrorKind('HTTP 429（限流，冷却 30s）'), 'rate');
    assert.equal(P.sbcSellErrorKind(new Error('网络请求失败')), 'unknown');
    assert.equal(P.sbcSellErrorKind(new Error('请求超时')), 'unknown');
    assert.equal(P.sbcSellErrorKind({ code: 'Timeout' }), 'unknown');
    assert.equal(P.sbcSellErrorKind(new Error('There was a problem listing your item')), 'fail');
    assert.equal(P.sbcSellErrorKind(null), 'fail');
});

test('sbcSellDelayMs: 默认 2600ms + 0–1600ms 抖动（上限 4200）', () => {
    assert.equal(P.sbcSellDelayMs(0), 2600);
    assert.equal(P.sbcSellDelayMs(0.999999), 4200);
    assert.equal(P.sbcSellDelayMs(0.5), 2600 + Math.floor(0.5 * 1601));
    assert.equal(P.sbcSellDelayMs(-1), 2600, '负随机数按 0 处理');
    assert.equal(P.sbcSellDelayMs(NaN), 2600);
    assert.equal(P.sbcSellDelayMs(2), 4200, '越界随机数夹到上限');
    assert.equal(P.sbcSellDelayMs(0.5, 1000, 200), 1000 + Math.floor(0.5 * 201));
});

test('sbcSellShouldAbort: 连续失败达上限（默认 3）才停', () => {
    assert.equal(P.sbcSellShouldAbort(0), false);
    assert.equal(P.sbcSellShouldAbort(2), false);
    assert.equal(P.sbcSellShouldAbort(3), true);
    assert.equal(P.sbcSellShouldAbort(4), true);
    assert.equal(P.sbcSellShouldAbort(2, 2), true);
    assert.equal(P.sbcSellShouldAbort(1, 2), false);
});

test('sbcSellRows: 输出带可交易副本 assetid（且不与入参共享数组）', () => {
    const cards = [{
        key: 'k', appid: '220', name: 'Card A', hashName: '220-Card A', type: 'normal',
        count: 3, tradableCount: 3, assetidsTradable: ['9', '8', '7']
    }];
    const rows = P.sbcSellRows(cards, { '220': 5 }, { '220': { regularAvgNoMaxPrice: 10 } }, g => g);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].tradableAssetIds, ['9', '8', '7']);
    rows[0].tradableAssetIds.push('x');
    assert.deepEqual(cards[0].assetidsTradable, ['9', '8', '7'], '不能把内部数组直接暴露给调用方');
});

// ---------------------------------------------------------------------------
// 接线守卫（函数体切片）
// ---------------------------------------------------------------------------
const guards = {
    'lite 端点：扁平 qp=[753,hash] + 纯函数解析': src => {
        const b = fnBody(src, '_fetchBuyOrderLite');
        return b.includes('/market/orderbook/?q=Load&qp=') && b.includes('JSON.stringify([753, String(hashName)])')
            && b.includes('SBCPure.sbcParseOrderBookLite(data)');
    },
    '求购价：lite 优先、重页面回退保留': src => {
        const b = fnBody(src, '_enrichBuyOrder');
        const lite = b.indexOf('_fetchBuyOrderLite(card.hashName)');
        const heavy = b.indexOf('acquireHeavyPageSlot()');
        return lite >= 0 && heavy > lite && b.includes('buyViable');
    },
    '卖卡 UI：预览 / 试卖 3 张 / 全部卖出 / 停止 四个入口': src => {
        const b = fnBody(src, '_renderCardSellSection');
        const tab = fnBody(src, 'renderTradeSellTab');
        return b.includes('sbc-sell-preview') && b.includes('sbc-sell-trial')
            && b.includes('sbc-sell-all') && b.includes('sbc-sell-stop')
            && b.includes('sbc-sell-minnet') && tab.includes('_renderCardSellSection(rows)')
            && tab.includes('sbcPreferredSellPrice');
    },
    '预览只查价：不发 sellitem、不调用执行函数': src => {
        const b = fnBody(src, 'runCardSellPreview');
        return b.includes('_fetchBuyOrderLite') && b.includes('SBCPure.sbcSellQueue')
            && !/_sellMarketItem|sellitem|GM_xmlhttpRequest|\bfetch\(/.test(b);
    },
    '执行护栏：确认 + 间隔 + 连续失败熔断 + 停止 + 会话 ID': src => {
        const b = fnBody(src, 'runCardSellExecution');
        return b.includes("window.confirm('确认按最高求购价卖出全部") && b.includes('SBCPure.sbcSellDelayMs')
            && b.includes('SBCPure.sbcSellShouldAbort(failStreak, CONFIG.SELL_MAX_FAIL_STREAK)') && b.includes('_getSessionId()')
            && b.includes('SBCPure.sbcParseSellItemResponse') && b.includes('SBCPure.sbcSellErrorKind')
            && b.includes('cardSellState.abort = true') && b.includes('_cardSellSleep');
    },
    '写请求：同源 pageFetchText、不重试、参数完整': src => {
        const b = fnBody(src, '_sellMarketItem');
        return b.includes("pageFetchText('https://steamcommunity.com/market/sellitem/'")
            && !/gmFetchText|retries|GM_xmlhttpRequest/.test(b)
            && b.includes("'sessionid='") && b.includes("'&appid='")
            && b.includes("'&contextid='") && b.includes("'&assetid='")
            && b.includes("'&amount=1'") && b.includes("'&price='");
    },
    '事件绑定：预览 / 试卖 / 全部 / 停止 接到处理函数': src => {
        const b = fnBody(src, 'bindTradePanelEvents');
        return b.includes('#sbc-sell-preview') && b.includes('runCardSellPreview()')
            && b.includes('#sbc-sell-trial') && b.includes('runCardSellExecution(CONFIG.SELL_TRIAL_COUNT)')
            && b.includes('#sbc-sell-all') && b.includes('runCardSellExecution(0)')
            && b.includes('#sbc-sell-stop') && b.includes('cardSellState.abort = true');
    },
    'SSA：没有自动确认/自动发送交易 API': src => {
        const code = stripCode(src);
        return !/ConfirmTradeOffer|ToggleReady|MakeTradeOffer|ConfirmSellItem/.test(code);
    }
};

for (const [name, fn] of Object.entries(guards)) {
    test('接线：' + name, () => {
        assert.equal(fn(SRC), true, name + ' 守卫未通过');
    });
}

// ---------------------------------------------------------------------------
// 变异自检：故意注入违规，守卫必须翻红
// ---------------------------------------------------------------------------
function mustFlip(name, mutate, guardKey) {
    test('变异：' + name, () => {
        const mutated = mutate(SRC);
        assert.notEqual(mutated, SRC, '变异锚点未命中');
        assert.equal(guards[guardKey](SRC), true, '原样本守卫本应通过');
        assert.equal(guards[guardKey](mutated), false, '注入违规后守卫仍绿（恒绿守卫）');
    });
}

mustFlip('qp 套成二维数组（参考脚本点名的 400 坑）',
    s => s.replace('JSON.stringify([753, String(hashName)])', 'JSON.stringify([[753, String(hashName)]])'),
    'lite 端点：扁平 qp=[753,hash] + 纯函数解析');
mustFlip('求购价不走 lite（只剩重页面）',
    s => s.replace('_fetchBuyOrderLite(card.hashName)', 'null'),
    '求购价：lite 优先、重页面回退保留');
mustFlip('预览偷偷调用卖卡写接口',
    s => s.replace("cardSellState.plan = SBCPure.sbcSellQueue(rows, buyByHash, {", "await _sellMarketItem({ assetid: '1' }, 'x');\n        cardSellState.plan = SBCPure.sbcSellQueue(rows, buyByHash, {"),
    '预览只查价：不发 sellitem、不调用执行函数');
mustFlip('执行流程去掉连续失败熔断',
    s => s.replace(/SBCPure\.sbcSellShouldAbort\(failStreak, CONFIG\.SELL_MAX_FAIL_STREAK\)/g, 'false'),
    '执行护栏：确认 + 间隔 + 连续失败熔断 + 停止 + 会话 ID');
mustFlip('写请求改成 gmFetchText（会重试/重复上架）',
    s => s.replace("return pageFetchText('https://steamcommunity.com/market/sellitem/', {", "return gmFetchText('https://steamcommunity.com/market/sellitem/', {"),
    '写请求：同源 pageFetchText、不重试、参数完整');
mustFlip('试卖按钮接错成全部卖出',
    s => s.replace('runCardSellExecution(CONFIG.SELL_TRIAL_COUNT)', 'runCardSellExecution(0)'),
    '事件绑定：预览 / 试卖 / 全部 / 停止 接到处理函数');
mustFlip('卖掉全部不再二次确认',
    s => s.replace("window.confirm('确认按最高求购价卖出全部", "window.alert('确认按最高求购价卖出全部"),
    '执行护栏：确认 + 间隔 + 连续失败熔断 + 停止 + 会话 ID');
