/**
 * steam-badges-card-view — v1.27.0 行情数据源迁移 + 旧缓存迁移 + 行情源熔断 的回归测试
 *
 * 背景：Steam 社区市场 2026-11-24 全面改版，旧的 /market/search/render/ 整站 404。
 *   线上表现：每次打开徽章页发 300 个必败请求（150 款 × 普通/闪亮），既不进负缓存也不熔断；
 *   而 v1.26.0 的启动清理又先把旧 GM 行情删了 —— 用户手里唯一的价格数据就此丢失。
 *
 * 关键纪律：与 badges-pure.test.js / badges-bridge-fallback.test.js 同源 ——
 *   ① 行为测试：**直接从主脚本抽取真实函数**，在桩环境里真跑；
 *   ② 接线守卫：断言的是函数体切片与先后顺序，不是全文子串；
 *   ③ 每条守卫都配一个「变异样本」—— 把违规写法注入源码后，守卫必须变红。
 *      样本在源码里找不到时直接判失败（提示样本已漂移，必须同步更新，不许静默跳过）。
 *   ④ 扫描只用 shared/test/_strip-code.js（仓内唯一实现，不写第二份）：守卫看「结构视图」
 *      （去注释 + 抹掉字符串/正则内容，行号与原文对齐）；要真的可求值的切片用它定位行号后
 *      回原文按整行取。个别必须看字符串内容的断言看原文，并由变异样本保证它不空转。
 *
 * 运行：node --test test/badges-market-source.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripCode } = require('../shared/test/_strip-code.js');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const SRC = fs.readFileSync(SCRIPT, 'utf8');

// ---------------------------------------------------------------------------
// 工具：结构视图 / 函数切片
// ---------------------------------------------------------------------------
let _structSrc = null, _structOut = null;
/** 结构视图：去注释 + 抹掉字符串/正则字面量内容，只留代码骨架（换行位置与原文一致） */
function structureOf(src) {
    if (src !== _structSrc) {
        _structOut = stripCode(src, { keepRegex: false });
        _structSrc = src;
    }
    return _structOut;
}
const CODE = structureOf(SRC);

function countNewlines(src, upto) {
    let n = 0;
    for (let i = 0; i < upto && i < src.length; i++) if (src.charAt(i) === '\n') n++;
    return n;
}

/**
 * 在结构视图里按大括号配对找到锚点处函数的范围（字符下标基于结构视图）。
 * 锚点必须是所在行的第一个记号 —— 否则回原文按行取切片会多带代码。
 */
function fnRange(code, marker) {
    const i = code.indexOf(marker);
    assert.ok(i >= 0, '缺少锚点: ' + marker);
    assert.equal(code.slice(code.lastIndexOf('\n', i) + 1, i).trim(), '', '锚点不在行首（换一个从行首开始的锚点）: ' + marker);
    const open = code.indexOf('{', i);
    assert.ok(open > i, '锚点后找不到函数体起点: ' + marker);
    let depth = 0;
    for (let j = open; j < code.length; j++) {
        const c = code.charAt(j);
        if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth === 0) return { start: i, end: j + 1 };
        }
    }
    assert.fail('函数体大括号未闭合（锚点选错了？）: ' + marker);
}

/** 函数的结构视图文本（守卫用：只有代码骨架，注释与字符串内容都不在） */
function fnStruct(src, marker) {
    const code = structureOf(src);
    const r = fnRange(code, marker);
    return code.slice(r.start, r.end);
}

/**
 * 函数的**原文**切片（行为测试台用：必须真的可求值，所以带字符串与注释）。
 * 定位走结构视图（换行位置与原文一致），再回原文按**整行**取。
 */
function fnRaw(src, marker) {
    const code = structureOf(src);
    const r = fnRange(code, marker);
    const lines = src.split('\n');
    const from = countNewlines(code, r.start);
    const to = countNewlines(code, r.end - 1);
    return lines.slice(from, to + 1).join('\n');
}

/** 纯函数库：直接取主脚本的 SBC-PURE 区块 */
function loadPure() {
    const s = SRC.indexOf('// ==SBC-PURE-BEGIN==');
    const e = SRC.indexOf('// ==SBC-PURE-END==');
    assert.ok(s >= 0 && e > s, '缺少 SBC-PURE 标记');
    const code = SRC.slice(s + '// ==SBC-PURE-BEGIN=='.length, e);
    return new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;')();
}
const P = loadPure();

// ---------------------------------------------------------------------------
// 行为测试台：真跑 buildMarketApiUrl / _searchGameCardsRaw / _fetchCardGroup / _normalizeCard
// ---------------------------------------------------------------------------
function httpError(status) {
    const e = new Error('HTTP ' + status);
    e.status = status;
    return e;
}

/**
 * opts: { respond: Array<string|Error>  逐次响应（字符串 = 响应体，Error = 抛出）,
 *         pageSize, maxResults }
 */
function buildHarness(opts) {
    opts = opts || {};
    const calls = { request: [] };
    const queue = (opts.respond || []).slice();
    const CONFIG = {
        MARKET_SEARCH_PAGE_SIZE: opts.pageSize || 100,
        MARKET_SEARCH_MAX_RESULTS: opts.maxResults || 300,
        MARKET_CACHE_VERSION: 3
    };
    const memo = Object.create(null);
    const fmRequest = async function (url) {
        calls.request.push(url);
        if (!queue.length) throw new Error('测试桩：没有更多响应了（多发了一次请求？）');
        const r = queue.shift();
        if (r instanceof Error) throw r;
        return r;
    };
    const code = [
        "var MARKET_LISTING_PAGE = 'https://steamcommunity.com/market/listings/753/';",
        fnRaw(SRC, 'function _nextMarketStart('),
        fnRaw(SRC, 'function buildMarketApiUrl('),
        fnRaw(SRC, 'async function _searchGameCardsRaw('),
        fnRaw(SRC, 'async function _fetchCardGroup('),
        fnRaw(SRC, 'function _currentCurrencyCode('),
        fnRaw(SRC, 'function _currentFeeProfile('),
        fnRaw(SRC, 'function _normalizeCard(')
    ].join('\n');
    const factory = new Function('CONFIG', 'SBCPure', 'fmRequest', '_marketSearchMemo',
        'detectCurrencyFromPriceText', '_calculateSellerReceives', '_readPublisherFeeFromItem',
        'MARKET_SEARCH_API', 'delay',
        code + '\nreturn { buildMarketApiUrl, _searchGameCardsRaw, _fetchCardGroup, _normalizeCard };');
    const api = factory(
        CONFIG, P, fmRequest, memo,
        function () {},
        function (cents) { return cents > 0 ? Math.floor(cents / 1.15) : null; },
        function () { return 0.10; },
        'https://steamcommunity.com/market/actions',
        opts.delay || function () { return Promise.resolve(); }
    );
    return { api, calls, memo, CONFIG };
}

/** 新接口 results[] 的一项 */
function mkItem(appId, name, foil, price, listings) {
    const hash = appId + '-' + name + (foil ? ' (Foil)' : '');
    return {
        strHash: hash,
        cSellOrders: listings,
        cBuyOrders: foil ? 3 : 0,
        unSteamFee: 100,
        unPublisherFee: 100,
        eCurrency: 24,
        strMinSellSubtotal: price,
        asset_description: {
            appid: 753, classid: 'c' + appId + name + (foil ? 'f' : 'n'), icon_url: 'img_' + name, tags: [],
            name: name + (foil ? ' (闪亮)' : ''), market_name: name,
            market_hash_name: hash, type: 'Some Game ' + (foil ? '闪亮 ' : '') + '集换式卡牌',
            owner_actions: []
        },
        app: { appid: 753, strName: 'Steam' }
    };
}
/** 新接口一页响应体 */
function mkPage(items, total, start) {
    return JSON.stringify({
        data: { start: start || 0, total_count: total == null ? items.length : total, grouping: 1, facets: [], results: items }
    });
}
function qpOf(url) {
    return JSON.parse(decodeURIComponent(url.split('qp=')[1]));
}

// ---------------------------------------------------------------------------
// ① 请求形状（新接口对请求体严格校验：多一个未知字段都会 500）
// ---------------------------------------------------------------------------
test('请求形状: qp 只含已知字段，筛选用改版后的标签命名', () => {
    const h = buildHarness({});
    const url = h.api.buildMarketApiUrl('570', 30, 100);
    assert.ok(url.startsWith('https://steamcommunity.com/market/actions?q=Search&qp='), url);
    const qp = qpOf(url);
    assert.deepEqual(qp, [{
        appid: 753,
        filters: { item_class: ['item_class_2'], Game: ['app_570'] },
        start: 30,
        count: 100
    }]);
    // 逐键钉死：多出的字段会被服务端 500（实测 {sort:"price",dir:"asc"} 即 500）
    assert.deepEqual(Object.keys(qp[0]).sort(), ['appid', 'count', 'filters', 'start']);
    assert.deepEqual(Object.keys(qp[0].filters).sort(), ['Game', 'item_class']);
});

// ---------------------------------------------------------------------------
// ② 一款游戏只发 1 个请求，两组共用，按 (Foil) 分组
// ---------------------------------------------------------------------------
test('一款游戏只发 1 个请求：普通 / 闪亮两组共用同一次搜索，结果按 hash 的 (Foil) 分组', async () => {
    const items = [
        mkItem('288160', 'Chapter 1', false, '₹8.00', 776),
        mkItem('288160', 'Chapter 2', false, '₹7.00', 600),
        mkItem('288160', 'Chapter 1', true, '₹14.00', 22),
        mkItem('288160', 'Chapter 2', true, '₹13.00', 9)
    ];
    const h = buildHarness({ respond: [mkPage(items)] });

    const normal = await h.api._fetchCardGroup('288160', false);
    const foil = await h.api._fetchCardGroup('288160', true);

    assert.equal(h.calls.request.length, 1, '两组必须共用一次请求（旧实现是 2 次）');
    assert.equal(normal.length, 2);
    assert.equal(foil.length, 2);
    assert.deepEqual(normal.map(c => c.hashName), ['288160-Chapter 1', '288160-Chapter 2']);
    assert.deepEqual(foil.map(c => c.hashName), ['288160-Chapter 1 (Foil)', '288160-Chapter 2 (Foil)']);
    assert.ok(normal.every(c => c.foil === false) && foil.every(c => c.foil === true), 'foil 以 hash 判定，而不是请求参数');
});

test('归一化: 价格由本地化文本解析成分值，待售数 / 求购数 / 图标 / 名称都接上', async () => {
    const h = buildHarness({ respond: [mkPage([
        mkItem('288160', 'Chapter 1', false, '₹8.00', 776),
        mkItem('288160', 'Chapter 1', true, '₹183,369.00', 5)
    ])] });
    const [n] = await h.api._fetchCardGroup('288160', false);
    assert.equal(n.sellPrice, 800);
    assert.equal(n.sellPriceText, '₹8.00');
    assert.equal(n.listings, 776);
    assert.equal(n.buyOrderCount, 0);
    assert.equal(n.name, 'Chapter 1');
    assert.equal(n.iconUrl, 'https://community.fastly.steamstatic.com/economy/image/img_Chapter 1/256fx256f');
    assert.equal(n.marketUrl, 'https://steamcommunity.com/market/listings/753/288160-Chapter%201');
    assert.equal(n.netPrice, 695);          // 800 / 1.15（测试桩的手续费口径）
    assert.equal(n.publisherFeePercent, 0.10);

    const [f] = await h.api._fetchCardGroup('288160', true);
    assert.equal(f.sellPrice, 18336900, '千分位写法必须解析对');
    assert.equal(f.listings, 5);
    assert.equal(f.buyOrderCount, 3, '新接口自带求购单数量');
    assert.equal(f.name, 'Chapter 1', '闪卡沿用同名普通卡的名字（本地化后缀不进界面）');
});

test('闪卡名配对: 普通卡名找不到时才回退正则剥后缀', async () => {
    const h = buildHarness({ respond: [mkPage([mkItem('10', 'Card', true, '₹2.00', 1)])] });
    const [f] = await h.api._fetchCardGroup('10', true);
    assert.equal(f.name, 'Card', 'mkItem 的闪卡名带「(闪亮)」→ 正则剥掉');
});

test('老游戏命名（TF2 / Dota 2，实机踩坑）: 闪卡后缀是 (Foil Trading Card)，必须分到闪卡组并与普通卡配对', async () => {
    const tf2 = (name, foil, price) => ({
        strHash: '440-' + name + (foil ? ' (Foil Trading Card)' : ' (Trading Card)'),
        cSellOrders: foil ? 9 : 6645, cBuyOrders: 0, unSteamFee: 100, unPublisherFee: 100, eCurrency: 24,
        strMinSellSubtotal: price,
        asset_description: {
            appid: 753, classid: 'c' + name + (foil ? 'f' : 'n'), icon_url: 'img_' + name, tags: [],
            name: name + (foil ? ' (闪亮 集换式卡牌)' : ' (集换式卡牌)'),
            market_hash_name: '440-' + name + (foil ? ' (Foil Trading Card)' : ' (Trading Card)'),
            type: 'Team Fortress 2 ' + (foil ? '闪亮 ' : '') + '集换式卡牌'
        },
        app: { appid: 753, strName: 'Steam' }
    });
    const h = buildHarness({ respond: [mkPage([tf2('SPY', false, '₹4.00'), tf2('SPY', true, '₹92.00')])] });
    const normal = await h.api._fetchCardGroup('440', false);
    const foil = await h.api._fetchCardGroup('440', true);
    assert.deepEqual(normal.map(c => c.hashName), ['440-SPY (Trading Card)'], '普通卡不得被误判成闪卡');
    assert.deepEqual(foil.map(c => c.hashName), ['440-SPY (Foil Trading Card)'], '闪卡不得漏到普通卡组');
    assert.equal(foil[0].name, normal[0].name, '闪卡沿用普通卡名');
    assert.equal(normal[0].name, 'SPY');
    assert.equal(foil[0].sellPrice, 9200);
    assert.equal(foil[0].listings, 9);
});

// ---------------------------------------------------------------------------
// ③ 分页
// ---------------------------------------------------------------------------
test('分页: 按实际返回条数推进 start，取全为止', async () => {
    const p1 = Array.from({ length: 100 }, (_, i) => mkItem('999', 'N' + i, false, '₹1.00', 1));
    const p2 = Array.from({ length: 50 }, (_, i) => mkItem('999', 'M' + i, false, '₹2.00', 1));
    const h = buildHarness({ respond: [mkPage(p1, 150, 0), mkPage(p2, 150, 100)] });
    const cards = await h.api._fetchCardGroup('999', false);
    assert.equal(cards.length, 150);
    assert.equal(h.calls.request.length, 2);
    assert.equal(qpOf(h.calls.request[0])[0].start, 0);
    assert.equal(qpOf(h.calls.request[1])[0].start, 100, '第二页必须从第一页的实际条数处接着取');
});

test('分页: 本地硬上限 MARKET_SEARCH_MAX_RESULTS 生效（防接口异常返回整站结果）', async () => {
    const p1 = Array.from({ length: 100 }, (_, i) => mkItem('998', 'N' + i, false, '₹1.00', 1));
    const p2 = Array.from({ length: 100 }, (_, i) => mkItem('998', 'M' + i, false, '₹2.00', 1));
    const h = buildHarness({ respond: [mkPage(p1, 100000, 0), mkPage(p2, 100000, 100)], maxResults: 150 });
    const cards = await h.api._fetchCardGroup('998', false);
    assert.equal(cards.length, 150, '硬上限必须精确截断（不能因为按整页取就多出一整页）');
    assert.equal(h.calls.request.length, 2, '到上限就停，不能把 18 万条全站结果翻完');
});

test('共享结果生命周期: 清掉记忆化条目后，下一次搜索必须重新发请求', async () => {
    const h = buildHarness({ respond: [mkPage([mkItem('730', 'SWAT', false, '₹5.00', 1)]), mkPage([mkItem('730', 'IDF', false, '₹4.00', 1)])] });
    await h.api._fetchCardGroup('730', false);
    assert.ok(h.memo['730'], '取数期间记忆化条目存在');
    await h.api._fetchCardGroup('730', true);
    assert.equal(h.calls.request.length, 1, '记忆化生效：同一轮两组共用');
    // fetchCardsForApp 的 finally 做的就是这一步（接线由下方守卫 fetchCardsForApp-memo-clear 钉住）
    delete h.memo['730'];
    const again = await h.api._fetchCardGroup('730', false);
    assert.equal(h.calls.request.length, 2, '新一轮必须重新请求，绝不跨轮复用旧行情');
    assert.deepEqual(again.map(c => c.hashName), ['730-IDF']);
});

// ---------------------------------------------------------------------------
// ④ 失败语义：任何一页失败都上报，不返回空清单（否则会被当成「这游戏没卡」）
// ---------------------------------------------------------------------------
test('HTTP 404: 抛错并带状态码 —— 既进负缓存，也算行情源故障（不再 break 返回空数组）', async () => {
    const h = buildHarness({ respond: [httpError(404)] });
    await assert.rejects(h.api._fetchCardGroup('440', false), function (e) {
        assert.equal(e.status, 404, '状态码必须保留，上层据此熔断');
        assert.match(e.message, /HTTP 404/);
        assert.equal(P.sbcIsMarketSourceFailure(e), true, '接口整站 404 = 行情源故障');
        assert.equal(P.sbcShouldNegCacheError(e), true, '同时该进 30 分钟负缓存');
        return true;
    });
    assert.equal(h.calls.request.length, 1);
});

test('HTTP 429: 原样上抛（rateLimited），不算行情源故障、不进负缓存', async () => {
    const rl = new Error('HTTP 429（限流，冷却 30s）');
    rl.rateLimited = true;
    rl.status = 429;
    const h = buildHarness({ respond: [rl] });
    await assert.rejects(h.api._fetchCardGroup('440', false), function (e) {
        assert.equal(e, rl, '429 必须原样上抛（rateLimited / retryAfterMs 标记都在）');
        assert.equal(P.sbcIsMarketSourceFailure(e), false);
        assert.equal(P.sbcShouldNegCacheError(e), false);
        return true;
    });
});

test('响应结构异常（返回了 HTML 错误页）: err.source = true', async () => {
    const h = buildHarness({ respond: ['<!DOCTYPE html><html><head><title>Error</title></head></html>'] });
    await assert.rejects(h.api._fetchCardGroup('440', false), function (e) {
        assert.equal(e.source, true, '响应结构变了是行情源级故障，不是「这游戏没卡」');
        assert.equal(P.sbcIsMarketSourceFailure(e), true);
        assert.equal(e.status, undefined, '没有 HTTP 状态码就别编一个');
        return true;
    });
});

test('HTTP 200 但 success:false: 当限流上抛（不算源故障、不进负缓存）', async () => {
    const h = buildHarness({ respond: ['{"success":false}'] });
    await assert.rejects(h.api._fetchCardGroup('440', false), function (e) {
        assert.equal(e.rateLimited, true);
        assert.equal(P.sbcIsMarketSourceFailure(e), false);
        assert.equal(P.sbcShouldNegCacheError(e), false);
        return true;
    });
});

// v1.27.0 实机踩坑：新市场接口在突发时会返回 {"data":null}（同一 appId 隔几秒再查就正常）
test('瞬时降级 {"data":null}: 短退避重试后可恢复，不多发负缓存、不触发行情源熔断', async () => {
    const items = [mkItem('288160', 'Chapter 1', false, '₹8.00', 776)];
    const h = buildHarness({ respond: ['{"data":null}', '{"data":null}', mkPage(items)] });
    const cards = await h.api._fetchCardGroup('288160', false);
    assert.equal(cards.length, 1);
    assert.equal(h.calls.request.length, 3, '两次瞬时降级 + 一次成功');
});

test('瞬时降级重试 2 次仍失败: 标成可重试（不进负缓存、不计入源熔断）', async () => {
    const h = buildHarness({ respond: ['{"data":null}', '{"data":null}', '{"data":null}'] });
    await assert.rejects(h.api._fetchCardGroup('440', false), function (e) {
        assert.match(e.message, /瞬时降级/);
        assert.equal(e.rateLimited, true, '可重试错误：不进 30 分钟负缓存');
        assert.equal(P.sbcShouldNegCacheError(e), false);
        assert.equal(P.sbcIsMarketSourceFailure(e), false, '瞬时降级不是「接口下线」，不能触发熔断');
        return true;
    });
    assert.equal(h.calls.request.length, 3);
});

test('多页中途失败: 不返回残缺清单（整款游戏按失败处理）', async () => {
    const p1 = Array.from({ length: 100 }, (_, i) => mkItem('997', 'N' + i, false, '₹1.00', 1));
    const h = buildHarness({ respond: [mkPage(p1, 150, 0), httpError(500)] });
    await assert.rejects(h.api._fetchCardGroup('997', false), /HTTP 500/);
});

test('没有卡牌的游戏: 两组都返回空数组，不抛错', async () => {
    const h = buildHarness({ respond: ['{"data":{"start":0,"total_count":0,"grouping":1,"facets":[],"results":[]}}'] });
    assert.deepEqual(await h.api._fetchCardGroup('240', false), []);
    assert.deepEqual(await h.api._fetchCardGroup('240', true), []);
});

// ---------------------------------------------------------------------------
// ⑤ 接线守卫（函数体切片 / 先后顺序），每条都带变异样本自检
//    check(src) 收到**原文**（正常或变异后的）：骨架类断言看 structureOf(src)，
//    字符串内容类断言看 fnRaw(src, …)。
// ---------------------------------------------------------------------------
function need(hay, needle, what) {
    return hay.indexOf(needle) >= 0 ? null : what + '（缺少: ' + needle + '）';
}
function needBefore(hay, a, b, what) {
    const ia = hay.indexOf(a), ib = hay.indexOf(b);
    if (ia < 0) return what + '（缺少: ' + a + '）';
    if (ib < 0) return what + '（缺少: ' + b + '）';
    return ia < ib ? null : what + '（顺序错了: ' + a + ' 必须在 ' + b + ' 之前）';
}
/** needle 必须出现在 anchor（第一次出现处）**之后** —— 同一函数里可能有多处同名语句（如两条熔断都会置中止标志） */
function needAfter(hay, anchor, needle, what) {
    const ia = hay.indexOf(anchor);
    if (ia < 0) return what + '（缺少锚点: ' + anchor + '）';
    return hay.indexOf(needle, ia + anchor.length) >= 0
        ? null : what + '（' + needle + ' 必须出现在 ' + anchor + ' 之后）';
}
function needAbsent(hay, needle, what) {
    return hay.indexOf(needle) < 0 ? null : what + '（不该出现: ' + needle + '）';
}

/** 每项: id / check(src) → null(通过) 或 违规说明 / mut: [原文, 变异后] */
const GUARDS = [
    {
        id: 'endpoint',
        mut: ["var MARKET_SEARCH_API = 'https://steamcommunity.com/market/actions';",
              "var MARKET_SEARCH_API = 'https://steamcommunity.com/market/search/render/';"],
        check: src => {
            // 字符串内容类断言：看原文
            if (src.indexOf("var MARKET_SEARCH_API = 'https://steamcommunity.com/market/actions';") < 0) {
                return '行情请求必须打到改版后的 /market/actions（旧 /market/search/render/ 已整站 404）';
            }
            return needAbsent(structureOf(src), 'market/search/render/', '代码里不得再出现旧接口路径');
        }
    },
    {
        id: 'request-shape-wiring',
        mut: ["            filters: { item_class: ['item_class_2'], Game: ['app_' + appId] },",
              "            filters: { item_class: ['item_class_2'], Game: ['tag_app_' + appId] },"],
        check: src => {
            const b = fnStruct(src, 'function buildMarketApiUrl(');
            return need(fnRaw(src, 'function buildMarketApiUrl('), "Game: ['app_' + appId]",
                '筛选必须用改版后的标签命名（旧的 tag_app_ 写法会被当成搜索词，0 结果）')
                || need(b, 'encodeURIComponent(JSON.stringify(qp))', '请求体必须是 URL 编码的 JSON 数组');
        }
    },
    {
        id: 'raw-search-uses-new-shape',
        mut: ["                srcErr.source = true;\n                throw srcErr;",
              "                return [];"],
        check: src => {
            const b = fnStruct(src, 'async function _searchGameCardsRaw(');
            return need(b, 'Array.isArray(data.data.results)', '必须按新接口的 data.results 取结果容器')
                || need(b, 'CONFIG.MARKET_SEARCH_PAGE_SIZE', '页大小必须走配置')
                || need(b, 'fmRequest(buildMarketApiUrl(appId, start, pageSize))', '必须经统一请求层发新接口')
                || need(b, 'srcErr.source = true;', '响应结构异常必须标成行情源级故障')
                || needBefore(b, 'srcErr.source = true;', 'throw srcErr;', '行情源级故障必须抛出')
                || need(b, 'rlErr.rateLimited = true;', 'success:false 必须按限流上报');
        }
    },
    {
        id: 'data-null-retry',
        mut: ["if (data && data.data === null) {", "if (false) {"],
        check: src => {
            const b = fnStruct(src, 'async function _searchGameCardsRaw(');
            return need(b, 'data.data === null', '{"data":null} 是瞬时降级，不能当响应结构异常')
                || need(b, 'attempt < 3', '必须最多重试 2 次')
                || need(b, 'await delay(', '重试必须短退避')
                || need(b, 'softErr.rateLimited = true;', '重试耗尽必须标成可重试（不进负缓存、不计入源熔断）');
        }
    },
    {
        id: 'card-group-no-swallow',
        mut: ["            throw wrapped;\n        }", "            return [];\n        }"],
        check: src => {
            const b = fnStruct(src, 'async function _fetchCardGroup(');
            return need(b, 'if (e && e.rateLimited) throw e;', '429 必须原样上报')
                || need(b, 'if (e && e.source) throw e;', '行情源级故障必须原样上报')
                || need(b, 'wrapped.status = e && e.status;', '其余失败必须保留 HTTP 状态码（熔断与负缓存都靠它）')
                || need(b, 'throw wrapped;', '其余失败必须抛出，不得返回空清单（会被当成「没有卡」）')
                || needAbsent(b, 'console.warn(', '失败不许在这里只打个日志就算完')
                || need(b, 'SBCPure.sbcNormalizeMarketSearchItem(raw[i])', '归一化必须走纯函数');
        }
    },
    {
        id: 'fetchCardsForApp-memo-clear',
        mut: ["            delete _marketSearchMemo[String(appId)];\n        }", "        }"],
        check: src => need(fnStruct(src, 'async function fetchCardsForApp('), 'delete _marketSearchMemo[String(appId)];',
            '共享的搜索结果必须用完即清（否则 stale 刷新永远拿到旧行情）')
    },
    {
        id: 'breaker-wiring',
        mut: ["isSourceErr = SBCPure.sbcIsMarketSourceFailure(e);", "isSourceErr = false;"],
        check: src => {
            const b = fnStruct(src, 'async function _fetchMarketPricesImpl(');
            return need(b, 'isSourceErr = SBCPure.sbcIsMarketSourceFailure(e);', '行情源故障分类必须走纯函数')
                || need(b, 'marketSourceFails >= CONFIG.MARKET_SOURCE_ABORT_THRESHOLD', '源熔断必须用可配置阈值')
                // 两条熔断（桥接 / 行情源）都会置中止标志 → 必须判「阈值之后」出现，不能只看全文先后
                || needAfter(b, 'marketSourceFails >= CONFIG.MARKET_SOURCE_ABORT_THRESHOLD', 'await markMarketSourceDown(marketSourceFailStatus);',
                    '源熔断必须写冷却标记')
                || needAfter(b, 'marketSourceFails >= CONFIG.MARKET_SOURCE_ABORT_THRESHOLD', 'marketAbortRequested = true;',
                    '源熔断必须中止本轮（否则剩下的游戏逐个再撞一遍）');
        }
    },
    {
        id: 'cooldown-gate',
        mut: ["var sourceCooldownMs = (needFetch.length > 0) ? await marketSourceCooldownRemain() : 0;", "var sourceCooldownMs = 0;"],
        check: src => {
            const b = fnStruct(src, 'async function _fetchMarketPricesImpl(');
            return needBefore(b, 'await marketSourceCooldownRemain()', 'var tasks = needFetch.map(function(appId)',
                '冷却检查必须发生在发请求之前')
                || needBefore(b, 'await applyMarketStaleFallback(needFetch);', 'return marketPrices;',
                    '冷却期内必须用旧缓存兜底再返回');
        }
    },
    {
        id: 'waits-for-legacy-purge',
        mut: ["if (_legacyPurgePromise) { try { await _legacyPurgePromise; } catch (e) { /* 清理失败不挡抓取 */ } }", ""],
        check: src => need(fnStruct(src, 'async function _fetchMarketPricesImpl('), 'await _legacyPurgePromise;',
            '行情抓取必须等启动时的「旧缓存迁移」落定（否则迁移的旧数据会盖住刚抓回的新数据）')
    },
    {
        id: 'stale-fallback-on-failure',
        mut: ["var old = await readMarketCacheFallback(appId);", "var old = null;"],
        check: src => {
            const b = fnStruct(src, 'async function _fetchMarketPricesImpl(');
            return need(b, 'var old = await readMarketCacheFallback(appId);', '抓取失败时必须尝试用未超龄的旧缓存兜底')
                || need(b, 'if (succeeded || usedFallback) scheduleIncrementalRender(appId);', '兜底成功也要把价格画出来');
        }
    },
    {
        id: 'purge-order',
        mut: ["var mig = await migrateLegacyMarketCache(keys);", "var mig = { migrated: 0, failed: 0 };"],
        check: src => {
            const b = fnStruct(src, 'async function purgeLegacyGmCaches(');
            return needBefore(b, 'await migrateLegacyMarketCache(keys);', 'gmSafeDelete(keys[i]);',
                '必须先把旧 GM 行情迁进 IndexedDB，再删（先删后迁 = 数据白丢）')
                || need(b, 'Promise.race([IDB.init()', '迁移要有地方落：清理前必须等 IndexedDB 就绪（带上限）');
        }
    },
    {
        id: 'purge-keeps-unmigrated',
        mut: ["&& !migrated) continue;", "&& false) continue;"],
        check: src => need(fnStruct(src, 'async function purgeLegacyGmCaches('), 'keys[i].indexOf(SBC_LEGACY_MARKET_PREFIX) === 0 && !migrated) continue;',
            '行情键没迁成（IndexedDB 不可用）必须留着不删，下次启动再迁')
    },
    {
        id: 'migrate-no-overwrite-newer',
        mut: [">= Number(legacy.updatedAt || 0)) continue;", "> Infinity) continue;"],
        check: src => {
            const marker = 'async function migrateLegacyMarketCache(';
            const b = fnStruct(src, marker);
            if (!/IDB\.getAny\(\s*,\s*idbKey\)/.test(b)) return '迁移前必须查 IndexedDB 里已有的同键数据';
            if (!/IDB\.set\(\s*,\s*idbKey,\s*legacy,\s*/.test(b)) return '迁移必须写回同一条缓存键';
            return need(b, '>= Number(legacy.updatedAt || 0)) continue;', 'IndexedDB 已有更新的同键数据时以它为准（迁移只补缺）')
                || need(fnRaw(src, marker), "IDB.set('marketPrices', idbKey, legacy,", '迁移目标必须是 marketPrices 仓');
        }
    },
    {
        id: 'no-gm-delete-on-read',
        mut: ["        var key = getCacheKey(appId);\n        var data = await cacheGet('marketPrices', key);",
              "        var key = getCacheKey(appId);\n        gmSafeDelete(key);\n        var data = await cacheGet('marketPrices', key);"],
        check: src => needAbsent(fnStruct(src, 'async function readMarketCache(') + fnStruct(src, 'async function writeMarketCache('), 'gmSafeDelete(',
            '读写行情缓存时不得顺手删 GM 键（会在迁移之前把数据销毁）')
    },
    {
        id: 'http-error-status',
        mut: ["// 4xx 等确定性错误：改源重试没有意义，直接如实失败\n                        fail(httpError(r.status));",
              "// 4xx 等确定性错误：改源重试没有意义，直接如实失败\n                        fail(new Error('HTTP ' + r.status));"],
        check: src => {
            const gm = fnStruct(src, 'function gmFetchText(url, options)');
            const page = fnStruct(src, 'function pageFetchText(url, opts)');
            const he = fnStruct(src, 'function httpError(status)');
            // 两处都必须带状态码：4xx 确定性失败，以及页面通道下 5xx 重试耗尽（同文件里有两处同名语句，逐处数）
            const withStatus = (gm.match(/fail\(httpError\(r\.status\)\);/g) || []).length;
            return (withStatus >= 2 ? null : 'GM 通道的 4xx / 页面通道的 5xx 耗尽，两处错误对象都必须带状态码（实际 ' + withStatus + ' 处）')
                || need(gm, 'fallbackOrFail(httpError(r.status));', '5xx 重试耗尽后的错误对象也必须带状态码')
                || need(page, 'throw httpError(', '同源页面 fetch 兜底的错误对象同样要带状态码')
                || need(he, 'e.status = status;', 'httpError 必须把状态码挂到错误对象上');
        }
    },
    {
        id: 'market-via-page',
        mut: ["            headers: { 'Accept': 'application/json' },\n            viaPage: true\n        });\n    }",
              "            headers: { 'Accept': 'application/json' },\n            viaPage: false\n        });\n    }"],
        check: src => {
            // Steam 新市场接口校验 Origin：扩展身份（GM_xmlhttpRequest）发起的请求一律 401（实测）
            const fm = fnRaw(src, 'function fmRequest(url)');
            const gm = fnStruct(src, 'function gmFetchText(url, options)');
            const glob = fnRaw(src, 'async function fetchGlobalCardMarket(sortKey, dir, pages)');
            return need(fm, 'viaPage: true', '行情请求必须由页面自身的 fetch 发出（扩展身份会被新接口 401）')
                || need(glob, 'viaPage: true', '全站扫描同样必须走页面通道')
                || need(gm, 'if (viaPage) {', 'gmFetchText 必须有页面通道分支')
                || need(gm, 'sendViaPage(pageFn, stopWatchdog);', '页面通道必须真的发请求')
                || need(fnRaw(src, 'function gmFetchText(url, options)'), "credentials: 'same-origin'", '页面通道必须带登录态')
                || need(gm, 'handleResponse(', '页面通道的响应必须复用同一套处理（429 闸门 / 重试 / 状态码）');
        }
    },
    {
        id: 'stale-refresh-respects-abort',
        mut: ["if (staleAppIds.length > 0 && !marketAbortRequested) {", "if (staleAppIds.length > 0) {"],
        check: src => {
            const b = fnStruct(src, 'async function _fetchMarketPricesImpl(');
            const r = fnStruct(src, 'function refreshStaleMarketPrices(staleAppIds)');
            return need(b, 'if (staleAppIds.length > 0 && !marketAbortRequested) {', '本轮已熔断时不得再追发 stale 刷新')
                || need(r, 'if (marketAbortRequested) return;', '后台刷新任务必须尊重中止标志');
        }
    },
    {
        id: 'slim-trade-cache',
        mut: ["{ matches: SBCPure.sbcSlimTradeMatches(matches), fetchedAt", "{ matches: matches, fetchedAt"],
        check: src => need(fnStruct(src, 'async function fetchFriendTradeMatches(force)'),
            'CONFIG.FRIEND_TRADE_CACHE_KEY, { matches: SBCPure.sbcSlimTradeMatches(matches), fetchedAt',
            '好友换卡持久化缓存必须是精简版（不带各好友完整卡清单）')
    },
    {
        id: 'friend-click-hydrates',
        mut: ["if (m) { openTradeOfferFor(m); return; }", "if (m) { showTradeOfferDialog(m); return; }"],
        check: src => {
            const b = fnStruct(src, 'async function openTradeOfferFor(match)');
            const calls = structureOf(src).split('openTradeOfferFor(').length - 1;
            return need(b, 'await scanInventoryCards(sid, {});', '缓存恢复的 match 缺卡清单时必须按需重拉')
                || needBefore(b, 'await scanInventoryCards(sid, {});', 'var offer = buildBalancedOffer(match);', '先重拉，再配平')
                || need(b, 'if (!match.theirCards || !match.theirCards.length) {', '已有完整卡清单时不许重复请求')
                || (calls >= 3 ? null : '好友点击入口必须走 openTradeOfferFor（定义 1 处 + 好友榜 / 交易浮窗 2 处），实际出现 ' + calls + ' 次');
        }
    },
    {
        id: 'bot-cache-prune',
        mut: ["pruneBotInventoryCache(candidateIds).then(", "Promise.resolve(0).then("],
        check: src => {
            const b = fnStruct(src, 'async function runBotPoolScan(opts)');
            return needBefore(b, 'finally {', 'pruneBotInventoryCache(candidateIds)', '对手池扫描结束（finally）必须清理不再候选的库存缓存')
                || need(fnStruct(src, 'async function fetchAsfBotList(force)'),
                    'SBCPure.sbcSelectBotCandidates(parsed.bots, { max: CONFIG.BOT_POOL_MAX_BOTS * 3 })',
                    'bot 列表缓存只留候选池，不落整份列表');
        }
    },
    {
        id: 'no-key-boundary',
        mut: ["if (!apiKey || !myId) {\n            friendsLbState.error = 'NEED_KEY';\n            return;\n        }",
              "if (false) {\n            friendsLbState.error = 'NEED_KEY';\n            return;\n        }"],
        check: src => {
            const flStruct = fnStruct(src, 'async function fetchFriendsLeaderboard(force)');
            const fl = fnRaw(src, 'async function fetchFriendsLeaderboard(force)');
            const render = fnRaw(src, 'function renderFriendsLeaderboard(content)');
            const stats = fnRaw(src, 'function loadUserStatsWithApi(steamId)');
            const getKey = fnRaw(src, 'function getStoredApiKey()');
            return need(getKey, 'catch (e)', 'GM_getValue 抛错时要回落到空 Key，不能让初始化中断')
                || needBefore(flStruct, 'if (!apiKey || !myId) {', 'gmFetchJson(', '无 Key 必须在发任何 API 请求之前返回')
                || need(fl, "friendsLbState.error = 'NEED_KEY';", '无 Key 必须标记 NEED_KEY')
                || need(render, '好友徽章排行榜需要 Steam Web API Key', '好友榜无 Key 时必须显示引导，而不是空白或抛错')
                || need(stats, 'Promise.resolve(null)', '无 Key 时用户统计必须返回 null 供调用方走 XML/页面兜底');
        }
    },
    {
        id: 'sheet-anchor-fallback',
        mut: ["        } else {\n            // v1.27.2: Steam 把 .badges_sheet 改名/改结构时",
              "        } else if (false) {\n            // v1.27.2: Steam 把 .badges_sheet 改名/改结构时"],
        check: src => {
            const b = fnRaw(src, 'function init()');
            // .badges_sheet 是字符串字面量（结构视图里被抹掉），只能在原文里找锚点与紧随的 else
            return need(b, "document.querySelector('.badges_sheet')", '卡片视图需要原生徽章表作为锚点')
                || (/\.badges_sheet[\s\S]{0,300}\} else \{/.test(b) ? null : '.badges_sheet 缺失时必须有可执行的 else 兜底（否则界面建好了却不插进 DOM）')
                || need(b, 'fallbackAnchor', '兜底锚点必须存在')
                || need(b, "document.querySelector('.profile_badges_header')", '优先插到徽章标题之后')
                || need(b, 'document.body.appendChild(container)', '最后兜底必须把界面节点插进 DOM');
        }
    },
    {
        id: 'tm-metadata-clean',
        mut: ["// @grant        unsafeWindow\n", "// @grant        unsafeWindow // bad\n"],
        check: src => {
            // 油猴严格解析元数据：行尾注释会被当成 @grant/@connect 值的一部分（脚本猫宽松，看不出问题）
            const head = src.slice(0, src.indexOf('==/UserScript=='));
            const meta = head.split('\n').filter(l => /^\/\/\s*@(grant|connect)\b/.test(l));
            if (!meta.length) return '元数据里没有任何 @grant/@connect（解析起点不见了）';
            const dirty = meta.filter(l => l.slice(2).indexOf('//') >= 0);
            if (dirty.length) return '@grant/@connect 行尾不能带注释，油猴会把注释当值：' + dirty[0].trim();
            return /^\/\/\s*@grant\s+unsafeWindow\s*$/m.test(head)
                ? null : 'unsafeWindow 必须单独占一行 @grant（油猴严格模式下拿不到页面全局）';
        }
    },
    {
        id: 'badge-dom-wait',
        mut: ["mo.observe(document.documentElement || document.body, { childList: true, subtree: true });", "/* observer not installed */;"],
        check: src => {
            const b = fnRaw(src, 'function sbcBootstrap()');
            const init = fnStruct(src, 'function init()');
            return need(b, 'MutationObserver', '徽章 DOM 晚到时必须靠 MutationObserver 补跑 init（轮询依赖初始 DOM 形状，空 DOM 时会失效）')
                || need(b, "document.querySelector('.badge_row')", '补跑的触发条件必须是真正的徽章行出现')
                || need(b, 'mo.observe(', '观察器必须真的挂到 DOM 上')
                || need(b, "document.getElementById('sbc-root')", '已经挂载过就不要重复初始化')
                || need(init, '_sbcEarlySetupDone', '补跑 init 时早段（样式/事件总线/菜单）不能重复做');
        }
    },
    {
        id: 'global-scan-endpoint',
        mut: ["var data = await gmFetchJson(buildGlobalMarketApiUrl(sortKey, dir, start, count), {",
              "var data = await gmFetchJson(MARKET_SEARCH_API + '?query=&start=' + start, {"],
        check: src => {
            const b = fnStruct(src, 'async function fetchGlobalCardMarket(sortKey, dir, pages)');
            return need(b, 'buildGlobalMarketApiUrl(sortKey, dir, start, count)', '全站扫描也必须走新接口')
                || need(b, 'SBCPure.sbcNormalizeMarketSearchItem(it)', '全站扫描的条目必须走同一套归一化')
                || needAbsent(b, '.sell_listings', '旧接口字段不得残留');
        }
    }
];

test('v1.27.0 接线守卫：主脚本当前写法全部通过', () => {
    const bad = GUARDS.map(g => g.check(SRC)).filter(Boolean);
    assert.deepEqual(bad, [], '接线守卫未通过：\n  ' + bad.join('\n  '));
});

// 每条守卫一个变异样本：注入违规后，**对应的**守卫必须变红
for (const g of GUARDS) {
    test('变异自检 [' + g.id + ']：注入违规后守卫必须变红', () => {
        assert.ok(g.mut && g.mut.length === 2, '守卫 ' + g.id + ' 缺变异样本（守卫必须带自检）');
        const at = SRC.indexOf(g.mut[0]);
        assert.ok(at >= 0, '守卫 [' + g.id + '] 的变异样本在源码里找不到 —— 源码已漂移，请同步更新样本，不许跳过');
        const mutatedSrc = SRC.slice(0, at) + g.mut[1] + SRC.slice(at + g.mut[0].length);
        assert.notEqual(mutatedSrc, SRC, '变异没有改变代码（样本与原文相同？）');
        assert.ok(g.check(mutatedSrc), '守卫 [' + g.id + '] 对注入的违规**没有变红** —— 这条守卫是假的，必须修');
        // 反向：未变异的源码必须仍然通过（否则这条守卫本身写错了）
        assert.equal(g.check(SRC), null, '守卫 [' + g.id + '] 对正常源码报错 —— 守卫写错了');
    });
}
