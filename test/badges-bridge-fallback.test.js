/**
 * steam-badges-card-view — v1.22.0 油猴管理器(MV3)桥接断裂自救的行为回归
 *
 * 关键纪律：与 badges-pure.test.js 同源 —— **直接从主脚本抽取真实代码求值**，
 *   测的就是线上那份 gmFetchText / pageFetchText / gmFetchBlob，杜绝「测试副本 vs 线上副本」分叉。
 *   只查函数名的守卫会被「函数写了但没被调用」骗过，本文件全部断言真实效果。
 *
 * 覆盖的故障形态：
 *   ① GM_xmlhttpRequest 直接同步 throw（扩展上下文失效）
 *   ② GM 的回调和 timeout 都不触发（消息没送到后台 → 旧版 Promise 永不 settle = 「一直转圈」）
 *   ③ HTTP 429 / 5xx / 4xx（服务器侧失败，不该被当成桥接故障）
 *   ④ 跨源无 CORS 头（救不回来，必须如实失败而不是瞎降级）
 *
 * 运行：node --test test/badges-bridge-fallback.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const SRC = fs.readFileSync(SCRIPT, 'utf8');

const BEGIN = '// --- v1.22.0: 油猴管理器(MV3)桥接健康状态 ---';
const END = '    // --- concurrentPool:';

/** 抽取「桥接健康 + pageFetchText + gmFetchText/Json/Blob」整段真实源码 */
function sliceNetworkLayer() {
    const start = SRC.indexOf(BEGIN);
    const end = SRC.indexOf(END);
    assert.ok(start >= 0, '主脚本缺少 v1.22.0 桥接自救区块起始标记（被改名/删除 = 修复丢失）');
    assert.ok(end > start, '主脚本缺少桥接自救区块结束边界');
    return SRC.slice(start, end);
}

// ---- 纯判定逻辑同样从源码 SBC-PURE 区块取（与 badges-pure.test.js 一致） ----
function loadPure() {
    const s = SRC.indexOf('// ==SBC-PURE-BEGIN==');
    const e = SRC.indexOf('// ==SBC-PURE-END==');
    assert.ok(s >= 0 && e > s, '缺少 SBC-PURE 标记');
    const code = SRC.slice(s + '// ==SBC-PURE-BEGIN=='.length, e);
    return new Function(code + '\nreturn typeof SBCPure !== "undefined" ? SBCPure : null;')();
}
const P = loadPure();

/**
 * 用注入的桩把真实源码跑起来。
 * opts: { gmImpl, fetchImpl, origin, timeout, grace, cooldown, abortMs }
 */
function buildHarness(opts) {
    opts = opts || {};
    const code = sliceNetworkLayer();
    const calls = { gm: [], fetch: [], toast: [], dismissed: [], warn: [], log: [] };
    const CONFIG = {
        GM_FETCH_DEFAULT_TIMEOUT: opts.timeout || 20,
        GM_FETCH_DEFAULT_RETRIES: opts.retries != null ? opts.retries : 0,
        GM_FETCH_WATCHDOG_GRACE: opts.grace || 10,
        BRIDGE_DOWN_COOLDOWN: opts.cooldown || 60000,
        CONCURRENT_POOL_BACKOFF_1: 1,
        CONCURRENT_POOL_BACKOFF_2: 1,
    };
    const factory = new Function(
        'CONFIG', 'SBCPure', 'GM_xmlhttpRequest', 'fetch', 'unsafeWindow',
        'showToast', '_dismissToast', 'console',
        code + '\nreturn { gmFetchText: gmFetchText, gmFetchJson: gmFetchJson, gmFetchBlob: gmFetchBlob,'
        + ' pageFetchText: pageFetchText, state: _bridgeState, pageOrigin: _pageOrigin,'
        + ' gateCooldownUntil: SbcRateGate.cooldownUntil, gateNote429: SbcRateGate.note429,'
        + ' rateRetryAfterHeader: rateRetryAfterHeader };'
    );
    const consoleStub = {
        log: (m) => calls.log.push(String(m)),
        warn: (m) => calls.warn.push(String(m)),
        error: (m) => calls.warn.push(String(m)),
    };
    const api = factory(
        CONFIG, P,
        function GM_xmlhttpRequest(req) {
            calls.gm.push(req);
            if (opts.gmImpl) opts.gmImpl(req, calls.gm.length);
        },
        function fetch(url, init) {
            calls.fetch.push({ url: url, init: init });
            if (opts.fetchImpl) return opts.fetchImpl(url, init);
            return Promise.resolve({ status: 200, text: () => Promise.resolve('FROM_PAGE_FETCH') });
        },
        { fetch: undefined },
        function showToast(msg) { calls.toast.push(msg); return { __toast: true, msg: msg }; },
        function _dismissToast(t) { calls.dismissed.push(t); },
        consoleStub
    );
    return { api, calls, CONFIG };
}

/** _pageOrigin 走 globalThis.location（脚本内 location 是沙箱代理，不可信） */
function withOrigin(origin, fn) {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'location');
    if (origin === null) delete globalThis.location;
    else globalThis.location = { origin: origin, href: origin + '/' };
    return Promise.resolve().then(fn).finally(() => {
        if (had) Object.defineProperty(globalThis, 'location', had);
        else delete globalThis.location;
    });
}

const SAME_ORIGIN = 'https://steamcommunity.com';
const MARKET_URL = SAME_ORIGIN + '/market/search/render/?appid=753&norender=1';
const CROSS_URL = 'https://www.steamcardexchange.net/api/request.php?GetInventory';

// ---------------------------------------------------------------------------
// ① 上下文失效：GM 同步 throw
// ---------------------------------------------------------------------------
test('桥接断（GM 同步 throw）：同源请求改用页面 fetch 并成功交付文本', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: () => { throw new Error('Extension context invalidated.'); } });
    assert.equal(h.api.pageOrigin(), SAME_ORIGIN, '_pageOrigin 必须能从 globalThis.location 取到 origin');
    return h.api.gmFetchText(MARKET_URL).then(function (text) {
        assert.equal(text, 'FROM_PAGE_FETCH', '降级必须真的把页面响应文本交付出去');
        assert.equal(h.calls.gm.length, 1);
        assert.equal(h.calls.fetch.length, 1);
        assert.equal(h.calls.fetch[0].url, MARKET_URL);
        assert.ok(h.api.state.downAt > 0, '必须把桥接标记为不可用');
        assert.equal(h.calls.toast.length, 1, '必须给出可见提示，不能静默');
    });
}));

// ---------------------------------------------------------------------------
// ② 桥接断时 GM 的 timeout 也不会触发 → 本地看门狗是唯一的救命的
// ---------------------------------------------------------------------------
test('桥接断（GM 无任何回调）：本地看门狗按时失败并降级，绝不永久挂起', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ timeout: 20, grace: 10, gmImpl: function () { /* 石沉大海：既不 onload 也不 onerror 也不 ontimeout */ } });
    const deadline = new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('FAIL: 看门狗缺失 → Promise 永不 settle（正是线上“一直转圈”的根因）')); }, 2000);
    });
    return Promise.race([h.api.gmFetchText(MARKET_URL), deadline]).then(function (text) {
        assert.equal(text, 'FROM_PAGE_FETCH');
        assert.equal(h.calls.fetch.length, 1, '看门狗触发后必须降级到页面 fetch');
        assert.ok(h.api.state.downAt > 0);
    });
}));

test('桥接断（GM 无任何回调）+ 跨源：看门狗仍要按时失败，且不得瞎降级', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ timeout: 20, grace: 10, gmImpl: function () { } });
    const deadline = new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('FAIL: 跨源请求被永久挂起')); }, 2000);
    });
    return Promise.race([h.api.gmFetchText(CROSS_URL).then(function () { return 'RESOLVED'; }, function (e) { return e; }), deadline])
        .then(function (res) {
            assert.ok(res instanceof Error, '跨源无 CORS 备选，必须如实 reject');
            assert.equal(res.bridge, true, '管理器侧失败必须打 err.bridge，供负缓存区分');
            assert.equal(h.calls.fetch.length, 0, '跨源请求不得走页面 fetch（必被 CORS 拦截）');
        });
}));

// ---------------------------------------------------------------------------
// ③ 服务器侧失败 ≠ 桥接故障
// ---------------------------------------------------------------------------
test('HTTP 404：不降级、不重试、不打桥接标记（该进负缓存）', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 404, responseText: '' }); } });
    return h.api.gmFetchText(MARKET_URL).then(function () { throw new Error('FAIL: 404 不该 resolve'); }, function (e) {
        assert.equal(e.message, 'HTTP 404');
        assert.equal(e.bridge, undefined, '服务器侧失败不能算桥接故障，否则整批游戏被锁 30 分钟');
        assert.equal(P.sbcShouldNegCacheError(e), true, '404 应当进负缓存');
        // v1.27.0：错误对象必须带状态码 —— 行情源熔断靠它区分「接口没了」与「这游戏没卡」
        assert.equal(e.status, 404, 'HTTP 错误对象必须带 status（行情源熔断的判定依据）');
        assert.equal(P.sbcIsMarketSourceFailure(e), true, '接口整站 404 = 行情源故障，应计入熔断');
        assert.equal(h.calls.gm.length, 1);
        assert.equal(h.calls.fetch.length, 0, '4xx 改源重试没有意义');
        assert.equal(h.api.state.downAt, 0, '不得误判桥接不可用');
    });
}));

// v1.25.0 契约变更：429 一律**不重试、不降级**，只记冷却 + 如实抛 rateLimited。
//   旧契约（本用例原样）是「按 1s/2s 退避再打两次，耗尽后同源降级到页面 fetch」——
//   实测这条路在 Steam 上是纯亏：限流窗口以分钟计，两跳必然再次 429，
//   而且同源页面 fetch 打的是同一个被限流的账号，降级只是换了个通道继续撞。
//   所以本用例改成断言新契约 —— 把它当回归钉子，防止有人把「重试 + 降级」加回来。
test('HTTP 429：不重试、不降级，抛 rateLimited 并记进限流闸门', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ retries: 2, gmImpl: function (req, n) {
        if (n > 1) throw new Error('429 不该重试第二次');
        req.onload({ status: 429, responseText: '', responseHeaders: 'Retry-After: 45' });
    } });
    assert.equal(h.api.gateCooldownUntil(), 0, '测试开始前闸门应当是开的');
    return h.api.gmFetchText(MARKET_URL).then(function () {
        throw new Error('429 必须失败，不许成功');
    }, function (e) {
        assert.equal(h.calls.gm.length, 1, '429 只许打一次（不许 1s/2s 退避重试）');
        assert.equal(h.calls.fetch.length, 0, '429 不许降级到页面 fetch（同一个账号照样被限流）');
        assert.equal(e.rateLimited, true, '必须打上 rateLimited 标记');
        assert.equal(e.status, 429);
        assert.equal(e.retryAfterMs, 45000, 'Retry-After: 45 应解析成 45s');
        // 闸门存的是绝对时间戳（epoch ms）→ 用「距现在多久」来断言
        var remain = h.api.gateCooldownUntil() - Date.now();
        assert.ok(Math.abs(remain - 45000) <= 5000,
            '冷却必须写进共享闸门（三条链路共用），实际剩余 ' + remain + 'ms');
        assert.equal(P.sbcShouldNegCacheError(e), false, '429 不许进 30 分钟负缓存（否则半小时都显示「—」）');
        assert.equal(e.bridge, undefined, '429 是服务器侧失败，不能当成桥接故障');
    });
}));

// v1.25.0：闸门里有冷却时「等还是失败」的分界线 —— 冷却太长就不许干等，直接带 rateLimited 失败，
//   避免一次点击被 120s 冷却卡死（同时绝不放行、不重试）。
test('限流闸门：剩余冷却超过 RATE_GATE_MAX_WAIT 时立刻失败（不许干等两分钟）', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 200, responseText: 'FROM_GM' }); } });
    h.api.gateNote429(60000);                     // 模拟刚撞了一次 429，还有 60s 冷却
    const t0 = Date.now();
    return h.api.gmFetchText(MARKET_URL).then(function () {
        throw new Error('冷却期内不该放行');
    }, function (e) {
        assert.equal(h.calls.gm.length, 0, '冷却超上限时根本不该发请求');
        assert.equal(h.calls.fetch.length, 0, '也不许降级去撞同一个账号');
        assert.equal(e.rateLimited, true);
        assert.equal(e.status, 429);
        assert.ok(Date.now() - t0 < 5000, '必须立刻失败，不许等冷却结束');
    });
}));

test('限流闸门：剩余冷却很短时先排队等，冷却结束后照常发出', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 200, responseText: 'FROM_GM' }); } });
    h.api.gateNote429(120);                       // 120ms 冷却
    return h.api.gmFetchText(MARKET_URL).then(function (text) {
        assert.equal(text, 'FROM_GM');
        assert.equal(h.calls.gm.length, 1, '冷却结束后应正常发出一次');
    });
}));

test('onerror（消息已到后台、站点侧网络失败）：不算桥接故障，该进负缓存', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ retries: 0, gmImpl: function (req) { req.onerror({}); } });
    return h.api.gmFetchText(CROSS_URL).then(function () { throw new Error('FAIL'); }, function (e) {
        assert.equal(e.message, '网络请求失败');
        assert.equal(e.bridge, undefined);
        assert.equal(P.sbcShouldNegCacheError(e), true);
        assert.equal(h.api.state.downAt, 0, 'onerror 不能把桥接判死');
    });
}));

test('ontimeout（超时由管理器实现）：判为桥接故障', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ retries: 0, gmImpl: function (req) { req.ontimeout({}); } });
    return h.api.gmFetchText(CROSS_URL).then(function () { throw new Error('FAIL'); }, function (e) {
        assert.equal(e.bridge, true);
        assert.equal(P.sbcShouldNegCacheError(e), false, '管理器侧失败不该进 30 分钟负缓存');
        assert.ok(h.api.state.downAt > 0);
    });
}));

// ---------------------------------------------------------------------------
// ④ 冷却期：判死之后不再撞死桥，过后自动给 GM 一次机会
// ---------------------------------------------------------------------------
test('桥接已判死且在冷却期内：同源请求跳过 GM 直连页面', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 200, responseText: 'FROM_GM' }); } });
    h.api.state.downAt = Date.now();           // 模拟刚判死
    return h.api.gmFetchText(MARKET_URL).then(function (text) {
        assert.equal(text, 'FROM_PAGE_FETCH');
        assert.equal(h.calls.gm.length, 0, '冷却期内不得再让每个 appId 白等一轮看门狗');
    });
}));

test('冷却期已过：同源请求重新尝试 GM（不做永久禁用，否则跨源功能永不恢复）', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ cooldown: 60000, gmImpl: function (req) { req.onload({ status: 200, responseText: 'FROM_GM' }); } });
    h.api.state.downAt = Date.now() - 61000;
    return h.api.gmFetchText(MARKET_URL).then(function (text) {
        assert.equal(text, 'FROM_GM');
        assert.equal(h.calls.gm.length, 1);
        assert.equal(h.calls.fetch.length, 0);
        assert.equal(h.api.state.downAt, 0, 'GM 成功回包必须清掉判死状态');
    });
}));

test('GM 恢复成功回包 → 撤销常驻提示横幅', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 200, responseText: 'ok' }); } });
    h.api.state.downAt = Date.now() - 61000;
    h.api.state.toastEl = { __toast: true };    // 上一轮留下的横幅
    return h.api.gmFetchText(MARKET_URL).then(function () {
        assert.equal(h.calls.dismissed.length, 1, '恢复后必须收起横幅');
        assert.equal(h.api.state.toastEl, null);
    });
}));

// ---------------------------------------------------------------------------
// ⑤ 降级路径本身的边界：fetch 缺失 / GET 不带 body / Cookie 语义
// ---------------------------------------------------------------------------
test('页面 fetch 不可用：按原语义 reject，不抛未捕获异常', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function () { throw new Error('context invalidated'); } });
    // 重新求值一份没有 fetch 的实现
    const code = sliceNetworkLayer();
    const api = new Function('CONFIG', 'SBCPure', 'GM_xmlhttpRequest', 'fetch', 'unsafeWindow', 'showToast', '_dismissToast', 'console',
        code + '\nreturn { gmFetchText: gmFetchText, state: _bridgeState };')(
        { GM_FETCH_DEFAULT_TIMEOUT: 20, GM_FETCH_DEFAULT_RETRIES: 0, GM_FETCH_WATCHDOG_GRACE: 10, BRIDGE_DOWN_COOLDOWN: 60000, CONCURRENT_POOL_BACKOFF_1: 1, CONCURRENT_POOL_BACKOFF_2: 1 },
        P, function () { throw new Error('context invalidated'); }, undefined, {}, function () { return {}; }, function () { },
        { log() { }, warn() { }, error() { } });
    return api.gmFetchText(MARKET_URL).then(function () { throw new Error('FAIL: 应 reject'); }, function (e) {
        assert.ok(e instanceof Error);
        assert.match(e.message, /页面 fetch 不可用|管理器/);
    });
}));

test('降级请求保持同源 Cookie 语义，且 GET 不带 body', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function () { throw new Error('context invalidated'); } });
    return h.api.gmFetchText(MARKET_URL, { data: 'should-be-ignored-on-GET' }).then(function () {
        const init = h.calls.fetch[0].init;
        assert.equal(init.credentials, 'same-origin', '必须带同源 Cookie，否则市场价会当成未登录返回空');
        assert.equal(init.method, 'GET');
        assert.equal(init.body, undefined, 'fetch 规定 GET/HEAD 带 body 会直接抛错');
    });
}));

test('POST 降级保留 body 与 method', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function () { throw new Error('context invalidated'); } });
    return h.api.gmFetchText(SAME_ORIGIN + '/market/ajax/xxx', { method: 'POST', data: 'a=1' }).then(function () {
        assert.equal(h.calls.fetch[0].init.method, 'POST');
        assert.equal(h.calls.fetch[0].init.body, 'a=1');
    });
}));

test('origin 取不到时一律不降级（宁可不降级，也不能降到别处）', () => withOrigin(null, () => {
    const h = buildHarness({ gmImpl: function () { throw new Error('context invalidated'); } });
    assert.equal(h.api.pageOrigin(), '');
    return h.api.gmFetchText(MARKET_URL).then(function () { throw new Error('FAIL'); }, function (e) {
        assert.equal(h.calls.fetch.length, 0, '拿不到页面 origin 时必须拒绝降级');
        assert.equal(e.bridge, true);
    });
}));

// ---------------------------------------------------------------------------
// ⑥ 图片/blob 同样不能被死桥永久挂起
// ---------------------------------------------------------------------------
test('gmFetchBlob：GM 无回调时看门狗按时失败，避免 in-flight 集合永久泄漏', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ timeout: 20, grace: 10, gmImpl: function () { } });
    const deadline = new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('FAIL: blob 请求被永久挂起 → 该图片本会话再也不尝试缓存')); }, 2000);
    });
    return Promise.race([h.api.gmFetchBlob('https://cdn.cloudflare.steamstatic.com/x.jpg', 20).then(function () { return 'RESOLVED'; }, function (e) { return e; }), deadline])
        .then(function (res) {
            assert.ok(res instanceof Error, 'blob 必须按时失败');
            assert.equal(res.bridge, true);
        });
}));

// ---------------------------------------------------------------------------
// ⑦ 纯判定函数（同源识别的安全边界）
// ---------------------------------------------------------------------------
test('sbcIsSameOriginUrl：尾斜杠前缀比较挡住 steamcommunity.com.evil.com', () => {
    assert.equal(P.sbcIsSameOriginUrl(MARKET_URL, SAME_ORIGIN), true);
    assert.equal(P.sbcIsSameOriginUrl(SAME_ORIGIN, SAME_ORIGIN), true, '裸 origin 也算同源');
    assert.equal(P.sbcIsSameOriginUrl('/inventory/76561198012345678/753/6', SAME_ORIGIN), true, '相对路径同源');
    assert.equal(P.sbcIsSameOriginUrl('https://steamcommunity.com.evil.com/x', SAME_ORIGIN), false, '★ 前缀冒充必须判假');
    assert.equal(P.sbcIsSameOriginUrl('https://steamcommunity.como/x', SAME_ORIGIN), false);
    assert.equal(P.sbcIsSameOriginUrl('//steamcommunity.com/x', SAME_ORIGIN), false, '协议相对地址不冒险');
    assert.equal(P.sbcIsSameOriginUrl('data:image/png;base64,AA', SAME_ORIGIN), false);
    assert.equal(P.sbcIsSameOriginUrl('https://api.steampowered.com/x', SAME_ORIGIN), false);
    assert.equal(P.sbcIsSameOriginUrl(MARKET_URL, ''), false, 'origin 缺失 → 不降级');
    assert.equal(P.sbcIsSameOriginUrl('', SAME_ORIGIN), false);
    assert.equal(P.sbcIsSameOriginUrl(null, SAME_ORIGIN), false);
});

test('sbcIsSameOriginUrl：大小写与端口不被混淆', () => {
    assert.equal(P.sbcIsSameOriginUrl('HTTPS://SteamCommunity.COM/market/', SAME_ORIGIN), true);
    assert.equal(P.sbcIsSameOriginUrl('https://steamcommunity.com:8443/market/', SAME_ORIGIN), false, '带端口是另一个 origin');
});

test('sbcShouldUsePageFallback：冷却期内为真，过后为假', () => {
    const now = 1000000;
    assert.equal(P.sbcShouldUsePageFallback(SAME_ORIGIN, now - 1000, now, 60000), true);
    assert.equal(P.sbcShouldUsePageFallback(SAME_ORIGIN, now - 60001, now, 60000), false);
    assert.equal(P.sbcShouldUsePageFallback(SAME_ORIGIN, 0, now, 60000), false, '从未判死');
    assert.equal(P.sbcShouldUsePageFallback('', now - 1000, now, 60000), false);
    assert.equal(P.sbcShouldUsePageFallback(SAME_ORIGIN, now - 1000, now, 0), false, '冷却配置缺失不放行');
});

test('sbcShouldNegCacheError：桥接侧失败不进负缓存，服务器侧失败照进', () => {
    const bridgeErr = new Error('管理器无响应'); bridgeErr.bridge = true;
    assert.equal(P.sbcShouldNegCacheError(bridgeErr), false);
    assert.equal(P.sbcShouldNegCacheError(new Error('HTTP 429')), true);
    assert.equal(P.sbcShouldNegCacheError(new Error('网络请求失败')), true);
    assert.equal(P.sbcShouldNegCacheError(null), true, '拿不到错误时保持旧行为，别把缓存判空');
});

// ---------------------------------------------------------------------------
// ⑧ 接线守卫：熔断/负缓存/断点/大 payload 四处改动是否**真的生效**
//    （教训来自 v1.21.1：只查函数名的守卫会被「写了但没调用 / 没 await」骗过，故这里断言条件本身）
// ---------------------------------------------------------------------------
// 去注释（让「把接线写进注释」骗不过守卫），但避开本仓两个真实陷阱：
//   ① 源码里 Accept 头的值以「星号+斜杠」收尾，它不是块注释起点；旧写法会从那里一路吞到
//      下一个块注释结束符（实测吞掉 10KB，把 gmFetchText 整个吞没）⇒ 只认行首缩进后的块注释起点。
//   ② 正则字面量里的「反斜杠+斜杠」对不是行注释起点 ⇒ 排除前面是冒号或反斜杠的斜杠对。
// （本说明刻意用行注释：块注释里没法安全写出上述两个字符序列。）
function stripComments(src) {
    return src
        .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, ' ')
        .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}
const CODE = stripComments(SRC);

/** 取 fromIdx 之后、长度 limit 的源码片段，便于断言「先后顺序」与「同一体内」 */
function region(afterMarker, len) {
    const i = CODE.indexOf(afterMarker);
    assert.ok(i >= 0, '缺少锚点: ' + afterMarker);
    return CODE.slice(i, i + (len || 4000));
}

/**
 * 取锚点处函数的**完整函数体**（大括号配对，跳过单引号串）。
 * 用固定长度窗口会把函数尾部截掉 —— 实测 4000 字符正好切在 gmFetchText
 * 最后一个 stopWatchdog() 之前，「每条路径都撤销看门狗」于是假红。
 */
function fnBody(afterMarker) {
    const start = CODE.indexOf(afterMarker);
    assert.ok(start >= 0, '缺少锚点: ' + afterMarker);
    const open = CODE.indexOf('{', start);
    assert.ok(open > start, '锚点后找不到函数体起点: ' + afterMarker);
    let depth = 0;
    for (let i = open; i < CODE.length; i++) {
        const c = CODE.charAt(i);
        if (c === "'") { i = skipString(CODE, i); continue; }
        if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth === 0) return CODE.slice(start, i + 1);
        }
    }
    assert.fail('函数体大括号未闭合（锚点选错了？）: ' + afterMarker);
}

/** 从单引号起点跳到闭合引号之后 */
function skipString(src, i) {
    for (let j = i + 1; j < src.length; j++) {
        const c = src.charAt(j);
        if (c === '\\') { j++; continue; }
        if (c === "'") return j;
    }
    return src.length;
}

test('熔断生效点1：中止标志检查必须在真正发请求之前（否则每个 appId 照样撞桥）', () => {
    const body = region('var tasks = needFetch.map(function(appId)');
    const atAbort = body.indexOf('if (marketAbortRequested) return null;');
    const atFetch = body.indexOf('await fetchCardsForApp(appId)');
    assert.ok(atAbort >= 0, '任务入口没有中止检查');
    assert.ok(atFetch >= 0, '找不到实际请求点');
    assert.ok(atAbort < atFetch, '中止检查必须在 fetchCardsForApp 之前才拦得住');
});

test('熔断生效点2：negCache 写入必须包在桥接判定分支内，且判定取自纯函数', () => {
    const body = region('isBridgeErr = !SBCPure.sbcShouldNegCacheError(e)');
    assert.ok(CODE.indexOf('isBridgeErr = !SBCPure.sbcShouldNegCacheError(e);') >= 0,
        '桥接/服务器侧分类必须走 SBCPure.sbcShouldNegCacheError');
    assert.ok(body.indexOf('if (!isBridgeErr) {') >= 0, 'negCache 写入外层没有 if (!isBridgeErr) 守卫');
    assert.ok(body.indexOf("negCache.set('market_'") > body.indexOf('if (!isBridgeErr) {'),
        'negCache.set 必须位于守卫之内（写在外面等于没修）');
});

test('熔断生效点3：触发条件同时要求阈值与桥接判死，成功时清零计数', () => {
    const cond = region('if (!marketAbortRequested');
    assert.ok(cond.indexOf('marketBridgeFails >= CONFIG.MARKET_BRIDGE_ABORT_THRESHOLD') >= 0,
        '熔断未使用可配置阈值（硬编码会让 CONFIG 项形同虚设）');
    assert.ok(cond.indexOf('_bridgeSuspectedDown()') >= 0,
        '熔断必须同时确认桥接不可用，否则“该游戏真没卡在售”也会误停整轮');
    // v1.25.0：marketConsecutiveFails 已删除（只写不读的死变量），只保留桥接侧计数
    assert.ok(/if \(succeeded\) \{\s*marketBridgeFails = 0;\s*\}/.test(CODE),
        '成功必须清零桥接侧失败计数（且不得再引用已删除的 marketConsecutiveFails）');
    assert.ok(CODE.indexOf('marketConsecutiveFails') < 0,
        'marketConsecutiveFails 是只写不读的死变量，v1.25.0 已删除，不得回写');
});

test('熔断生效点4：本轮开始必须复位中止标志（否则第二轮全部空转）', () => {
    const body = region('async function _fetchMarketPricesImpl(appIds)', 1200);
    assert.ok(body.indexOf('marketAbortRequested = false;') >= 0, '_fetchMarketPricesImpl 开头未复位 marketAbortRequested');
    assert.ok(body.indexOf('marketBridgeFails = 0;') >= 0, '_fetchMarketPricesImpl 开头未复位 marketBridgeFails');
});

test('熔断生效点5：中止时保留断点且必须 await（不 await 会在页面卸载时被丢弃）', () => {
    const body = region('if (marketAbortRequested) await writeMarketResume();', 600);
    assert.ok(CODE.indexOf('if (marketAbortRequested) await writeMarketResume();') >= 0,
        '熔断分支必须 await writeMarketResume() 保留进度');
    assert.ok(body.indexOf('else await clearMarketResume();') >= 0,
        '正常完成才清理断点；缺 else 会把每轮断点都抹掉');
});

test('v1.26.0：业务缓存不写 GM，IDB 不可用时只保留本会话内存', () => {
    const get = fnBody('async function cacheGet(');
    const set = fnBody('async function cacheSet(');
    assert.ok(get.indexOf('volatileBusinessCache') >= 0, 'cacheGet 缺少内存降级');
    assert.ok(set.indexOf('volatileBusinessCache') >= 0, 'cacheSet 缺少内存降级');
    assert.ok(!/GM_getValue|GM_setValue/.test(get + set), '统一缓存层不得读写 GM');

    const wm = region('async function writeMarketCache(appId, data)', 1100);
    assert.ok(wm.indexOf("await cacheSet('marketPrices'") >= 0, '市场缓存未走统一缓存层');
    assert.ok(!/GM_getValue|GM_setValue/.test(wm), '市场缓存不得镜像到 GM');
    assert.equal(CODE.indexOf('CONFIG.GM_MIRROR_MAX_CHARS'), -1, '旧 GM 镜像体积上限必须已移除');
    assert.equal(CODE.indexOf('data.length < 5000000'), -1, '旧版 5MB GM 镜像上限必须已移除');

    ['readMarketResume', 'writeMarketResume', 'readAiInsightCache'].forEach(function (name) {
        const body = fnBody('async function ' + name + '(');
        assert.ok(/cacheGet|cacheSet/.test(body), name + ' 未走统一缓存层');
        assert.ok(!/GM_getValue|GM_setValue/.test(body), name + ' 不得读写 GM 业务缓存');
    });

    const db = region('function fetchCardDatabase()', 800);
    assert.ok(db.indexOf('allBadges.forEach') >= 0, '轻量索引必须来自当前徽章页');
    assert.ok(!/GetInventory|IDB\.|GM_setValue|GM_getValue/.test(db), '轻量索引不得加载或写入整库');
    assert.ok(CODE.indexOf('function sbcIsLegacyFatGmKey(key)') >= 0, '缺少遗留大键识别函数');
    assert.ok(CODE.indexOf('function purgeLegacyGmCaches()') >= 0, '缺少启动时 GM 大缓存清理');
    const initHead = region('function init()', 1800);
    assert.ok(initHead.indexOf('purgeLegacyGmCaches()') >= 0, 'init 开头必须调用 purgeLegacyGmCaches');
});

test('v1.25.3：遗留大键识别覆盖卡牌库 / 行情 / 库存 / bot 库存，且放过 Key', () => {
    const body = fnBody('function sbcIsLegacyFatGmKey(key)');
    const isFat = new Function('CONFIG', body + '\nreturn sbcIsLegacyFatGmKey;')({
        CARD_DB_CACHE_KEY: 'sbc_card_db_cache',
        INV_CACHE_KEY: 'sbc_my_inventory_v2',
        FRIEND_TRADE_CACHE_KEY: 'sbc_friend_trade_v1',
        FRIEND_LB_CACHE_KEY: 'sbc_friends_leaderboard_v1',
        MARKET_RESUME_KEY: 'sbc_market_resume_v1',
        AI_INSIGHT_CACHE_KEY: 'sbc_ai_insight_cache',
        GM_FAT_KEY_PREFIXES: ['sbc-market-', 'sbc_bot_inv_', 'sbc_my_inventory', 'sceBadgeIcons_'],
    });
    assert.equal(isFat('sbc_card_db_cache'), true);
    assert.equal(isFat('sbc-market-440'), true);
    assert.equal(isFat('sbc_bot_inv_7656119'), true);
    assert.equal(isFat('sbc_my_inventory_v2'), true);
    assert.equal(isFat('sbc_steam_api_key'), false);
    assert.equal(isFat('sbc_ai_api_key'), false);
    assert.equal(isFat('sbc_trade_quotes'), false);
    const header = SRC.slice(0, SRC.indexOf('==/UserScript=='));
    assert.match(header, /@grant\s+GM_deleteValue/, '清缓存需要 GM_deleteValue');
    assert.match(header, /@grant\s+GM_listValues/, '枚举遗留键需要 GM_listValues');
});

test('v1.26.0：缓存体积实时报告接线（启动报 + 写入防抖续报 + 菜单 + 64MiB 预警）', () => {
    // IDB 逐仓统计必须实现并暴露
    assert.ok(CODE.indexOf('async function stats()') >= 0, '缺少 IDB.stats 实现');
    const idbRet = region('bulkMergeSet: bulkMergeSet,', 200);
    assert.ok(idbRet.indexOf('stats: stats') >= 0, 'IDB 未暴露 stats');
    // 报告必须覆盖三层缓存 + 预警线
    const report = fnBody('async function sbcReportCacheSizes(reason)');
    assert.ok(report.indexOf('sbcCollectGmStorageStats') >= 0, '报告缺 GM 存储统计');
    assert.ok(report.indexOf('IDB.stats()') >= 0, '报告缺 IDB 统计');
    assert.ok(report.indexOf('volatileBusinessCache') >= 0, '报告缺本会话内存统计');
    assert.ok(report.indexOf('SBC_GM_WARN_BYTES') >= 0, '缺 64MiB 半程预警（32MiB）');
    assert.ok(CODE.indexOf('64 * 1024 * 1024') >= 0, '64MiB 上限常量必须在');
    // 两条写入路径（IDB / 内存）都要触发续报
    const set = fnBody('async function cacheSet(');
    assert.ok((set.match(/scheduleCacheStatReport\(/g) || []).length >= 2,
        'cacheSet 的 IDB/内存两条路径都必须触发体积续报');
    // 防抖：抓取风暴每轮几百次写入，不能每次都报
    const sched = fnBody('function scheduleCacheStatReport(reason)');
    assert.ok(sched.indexOf('30000') >= 0, '续报缺 30s 最小间隔（会刷屏）');
    assert.ok(sched.indexOf('if (_cacheStatTimer) return;') >= 0, '续报缺防抖合并');
    // 启动报一次 + 手动菜单 + 清理菜单
    const initHead = region('function init()', 2600);
    assert.ok(initHead.indexOf("sbcReportCacheSizes('启动')") >= 0, 'init 必须在 IDB 就绪后报一次体积');
    assert.ok(CODE.indexOf("GM_registerMenuCommand('查看缓存体积 (v1.26.0)'") >= 0, '缺手动查看菜单');
    assert.ok(CODE.indexOf("GM_registerMenuCommand('清理油猴遗留大缓存 (v1.26.0)'") >= 0, '缺清理菜单');
});

test('看门狗与降级已接进咽喉点：gmFetchText 内确有本地看门狗与 pageFetchText 兜底', () => {
    const body = fnBody('function gmFetchText(url, options)');
    assert.ok(body.indexOf('CONFIG.GM_FETCH_WATCHDOG_GRACE') >= 0, 'gmFetchText 未挂本地看门狗');
    assert.ok(body.indexOf('pageFetchText(url, reqOpts)') >= 0, 'gmFetchText 未接同源降级');
    assert.ok(body.indexOf('e.bridge = true;') >= 0, '桥接类失败未打 err.bridge 标记');
    assert.ok((body.match(/stopWatchdog\(\);/g) || []).length >= 4,
        '回调未在每条路径撤销看门狗（会误判后续请求为超时）');
    const blob = fnBody('function gmFetchBlob(url, timeoutMs)');
    assert.ok(blob.indexOf('GM_FETCH_WATCHDOG_GRACE') >= 0, 'gmFetchBlob 未挂看门狗（图片缓存会永久挂起）');
});

// ---------------------------------------------------------------------------
// v1.27.0：viaPage —— Steam 新市场接口校验 Origin，扩展身份（GM_xmlhttpRequest）发起的请求
//   一律 401（实机 curl 复现），所以行情请求必须由页面自身的 fetch 发出。
//   这组用例钉住：页面通道真的发请求、带登录态、且与 GM 通道共用同一套响应处理。
// ---------------------------------------------------------------------------
const MARKET_ACTIONS_URL = SAME_ORIGIN + '/market/actions?q=Search&qp=' + encodeURIComponent(JSON.stringify([{ appid: 753 }]));

test('viaPage：同源请求改由页面 fetch 发出，不走 GM，带登录态，且不改写桥接健康状态', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 401, responseText: '' }); } });
    return h.api.gmFetchText(MARKET_ACTIONS_URL, { viaPage: true }).then(function (text) {
        assert.equal(text, 'FROM_PAGE_FETCH', '页面通道必须把响应文本交付出去');
        assert.equal(h.calls.gm.length, 0, '不该再走 GM 通道（扩展身份会被 401）');
        assert.equal(h.calls.fetch.length, 1);
        assert.equal(h.calls.fetch[0].url, MARKET_ACTIONS_URL);
        assert.equal(h.calls.fetch[0].init.credentials, 'same-origin', '必须带登录态');
        assert.equal(h.api.state.downAt, 0, '页面通道成功/失败都不得改写桥接健康状态');
    });
}));

test('viaPage：页面通道 4xx → 带状态码失败，不二次降级、不算桥接故障', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ fetchImpl: () => Promise.resolve({ status: 404, text: () => Promise.resolve('') }) });
    return h.api.gmFetchText(MARKET_ACTIONS_URL, { viaPage: true }).then(function () { throw new Error('FAIL: 404 不该 resolve'); }, function (e) {
        assert.equal(e.status, 404);
        assert.equal(e.message, 'HTTP 404');
        assert.equal(e.bridge, undefined, '页面通道根本没走桥，不能算桥接故障');
        assert.equal(h.calls.fetch.length, 1, '页面通道失败后不许再「同源降级」把同一个请求发第二遍');
        assert.equal(h.calls.gm.length, 0);
        assert.equal(P.sbcIsMarketSourceFailure(e), true);
    });
}));

test('viaPage：页面通道 429 同样记进共享闸门并原样失败（rateLimited）', () => withOrigin(SAME_ORIGIN, () => {
    const headers = { forEach: function (cb) { cb('45', 'retry-after'); } };
    const h = buildHarness({ fetchImpl: () => Promise.resolve({ status: 429, headers: headers, text: () => Promise.resolve('') }) });
    return h.api.gmFetchText(MARKET_ACTIONS_URL, { viaPage: true, retries: 2 }).then(function () {
        throw new Error('FAIL: 429 不该 resolve');
    }, function (e) {
        assert.equal(e.rateLimited, true);
        assert.equal(e.status, 429);
        assert.equal(e.retryAfterMs, 45000, '页面通道也要读 Retry-After');
        assert.equal(h.calls.fetch.length, 1, '429 不重试');
        const remain = h.api.gateCooldownUntil() - Date.now();
        assert.ok(Math.abs(remain - 45000) <= 5000, '冷却必须写进共享闸门，实际剩余 ' + remain + 'ms');
    });
}));

test('viaPage：页面通道 5xx 重试耗尽后带状态码失败（不降级二次发请求）', () => withOrigin(SAME_ORIGIN, () => {
    const h = buildHarness({ retries: 1, fetchImpl: () => Promise.resolve({ status: 503, text: () => Promise.resolve('') }) });
    return h.api.gmFetchText(MARKET_ACTIONS_URL, { viaPage: true, retries: 1 }).then(function () {
        throw new Error('FAIL: 503 不该 resolve');
    }, function (e) {
        assert.equal(e.status, 503);
        assert.equal(h.calls.fetch.length, 2, '重试 1 次 = 共 2 个请求，且都走页面通道');
        assert.equal(h.calls.gm.length, 0);
    });
}));

test('viaPage：跨源时选项无效，照旧走 GM', () => withOrigin(null, () => {
    const h = buildHarness({ gmImpl: function (req) { req.onload({ status: 200, responseText: 'FROM_GM' }); } });
    return h.api.gmFetchText(CROSS_URL, { viaPage: true }).then(function (text) {
        assert.equal(text, 'FROM_GM');
        assert.equal(h.calls.gm.length, 1);
        assert.equal(h.calls.fetch.length, 0);
    });
}));
