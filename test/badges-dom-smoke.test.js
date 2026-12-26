/**
 * steam-badges-card-view — DOM 冒烟测试（手写最小 DOM，零外部依赖）
 *
 * 目的：验证新增的握手/事件总线/UI 函数在真实脚本上下文中不会抛异常，
 *       且 dataset 握手正确写入、菜单命令正确注册。
 * 不做完整徽章页渲染（那需要真实 Steam DOM），只验证接线不崩。
 * 运行：node --test test/badges-dom-smoke.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const PAGE_ORIGIN = 'https://steamcommunity.com';

/**
 * 去掉注释（避免「把接线写进注释」骗过源码断言）。
 * 两个本仓真实陷阱，写坏了会静默失真：
 *   ① Accept 头的值以「星号+斜杠」收尾，它不是块注释起点；旧写法从那里一路吞掉约 10KB 真代码
 *      ⇒ 只认行首缩进后的块注释起点。
 *   ② 正则字面量/URL 里的「反斜杠+斜杠」对、以及 http:// 的斜杠对，不是行注释起点
 *      ⇒ 排除前面是冒号或反斜杠的斜杠对。
 */
function stripComments(src) {
    return src
        .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, ' ')
        .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

/** 从脚本头部读 @version（不写死，避免版本号与断言分叉） */
function readVersion() {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const m = /^\/\/\s*@version\s+(\S+)/m.exec(src);
    assert.ok(m, '脚本头部缺少 @version');
    return m[1];
}

// ---- 最小 DOM 桩 ----
function makeEl(tag) {
    return {
        tagName: (tag || 'DIV').toUpperCase(),
        _children: [], _listeners: {}, dataset: {}, style: {}, attributes: {},
        className: '', id: '', innerHTML: '', textContent: '',
        classList: {
            _set: new Set(),
            add() { for (const a of arguments) this._set.add(a); },
            remove() { for (const a of arguments) this._set.delete(a); },
            contains(c) { return this._set.has(c); },
            toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
        },
        appendChild(c) { this._children.push(c); return c; },
        removeChild(c) { const i = this._children.indexOf(c); if (i >= 0) this._children.splice(i, 1); },
        remove() {},
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return this.attributes[k]; },
        addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
        dispatchEvent(e) { (this._listeners[e.type] || []).forEach(fn => fn(e)); return true; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        insertAdjacentHTML() {},
        getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 100, bottom: 100, right: 100 }; }
    };
}

function loadScript(opts) {
    const o = opts || {};
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const documentEl = makeEl('html');
    const body = makeEl('body');
    const head = makeEl('head');
    const docListeners = {};
    const fetchCalls = [];
    const document = {
        readyState: 'complete',
        documentElement: documentEl,
        body, head,
        createElement: makeEl,
        createTextNode: (t) => ({ textContent: t }),
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        // v1.17.2：记录监听器 —— 此前是空实现，事件总线注册完全没被验证过
        addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
        removeEventListener(ev, fn) {
            const arr = docListeners[ev] || [];
            const i = arr.indexOf(fn);
            if (i >= 0) arr.splice(i, 1);
        },
        // 能触发监听器才能驱动 sbc:request-* 事件总线（此前只有 addEventListener，桩是单向的）
        dispatchEvent(e) {
            (docListeners[e.type] || []).slice().forEach(fn => fn(e));
            return true;
        },
        hidden: false
    };
    const menuCommands = [];
    // v1.22.0：origin 必须像真页面，否则同源判定恒为 false，降级路径在沙箱里等于零覆盖
    const pageLoc = {
        pathname: '/profiles/76561198142011559/badges',
        href: '',
        origin: PAGE_ORIGIN,
        protocol: 'https:',
        hostname: 'steamcommunity.com'
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        document,
        window: { prompt: () => null, location: pageLoc, addEventListener() {}, open() {} },
        location: pageLoc,
        navigator: { userAgent: 'node' },
        setTimeout, clearTimeout, setInterval, clearInterval,
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: clearTimeout,
        GM_addStyle() {},
        GM_getValue(k, d) { return d; },
        GM_setValue() {},
        GM_xmlhttpRequest(o) { if (o && o.onerror) o.onerror({}); },
        // v1.17.2：版本号取自脚本头部（原先写死 '1.17.1'，bump 版本时断言不会变红 = 同义反复）
        GM_info: { script: { version: readVersion() } },
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } },
        Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
        Intl, Date, Math, JSON, Promise, Set, Map, Object, Array, String, Number, RegExp, Error, isFinite, parseInt, parseFloat, encodeURIComponent, decodeURIComponent,
        alert() {}
    };
    // fetch 桩：默认 500（降级应「如实失败」而不是挂起）；omitFetch 用于验证无 fetch 环境不崩
    if (!o.omitFetch) {
        sandbox.fetch = function (url) {
            fetchCalls.push(String(url));
            return Promise.resolve({
                status: o.fetchStatus || 500,
                ok: (o.fetchStatus || 500) < 400,
                text: () => Promise.resolve(o.fetchBody || ''),
                json: () => Promise.reject(new Error('non-json'))
            });
        };
    }
    sandbox.window.document = document;
    // 没有可探测的 SteamID 时，库存流程在联网前就返回了 → 降级路径压根走不到
    if (o.withSteamId) sandbox.window.g_steamID = '76561198142011559';
    sandbox.globalThis = sandbox;
    // GM_registerMenuCommand 需挂到 sandbox（脚本直接调用）
    sandbox.GM_registerMenuCommand = (name) => menuCommands.push(name);
    vm.createContext(sandbox);
    let threw = null;
    try { vm.runInContext(src, sandbox, { timeout: 10000 }); }
    catch (e) { threw = e; }
    return { sandbox, document, documentEl, menuCommands, docListeners, fetchCalls, threw };
}

test('脚本加载不抛异常（最小 DOM + GM mock）', () => {
    const r = loadScript();
    assert.equal(r.threw, null, r.threw && r.threw.stack);
});

test('增强6: dataset 握手写入 sbc / sbcVersion / sbcCaps', () => {
    const r = loadScript();
    assert.equal(r.documentEl.dataset.sbc, '1');
    assert.equal(r.documentEl.dataset.sbcVersion, readVersion(),
        '握手版本必须等于脚本头部 @version');
    assert.ok(String(r.documentEl.dataset.sbcCaps).split(',').includes('inventory'));
    assert.ok(String(r.documentEl.dataset.sbcCaps).split(',').includes('trade'));
});

test('增强6: 事件总线真的注册了 sbc:request-* 监听器', () => {
    const r = loadScript();
    assert.ok(r.docListeners['sbc:request-inventory'],
        '未注册 sbc:request-inventory 监听器（此前桩是空实现，零覆盖）');
    assert.ok(r.docListeners['sbc:request-badges'],
        '未注册 sbc:request-badges 监听器');
});

test('增强1/3/7: 菜单命令接线存在（去注释后匹配，注释骗不过）', () => {
    // 最小 DOM 无徽章数据时 init 在 extractBadgesFromDOM 后提前 return，菜单注册在更后面；
    // 故接线用「去注释后的源码」验证（注释里写字符串骗不过），并断言已注册项合法。
    const code = stripComments(fs.readFileSync(SCRIPT, 'utf8'));
    ['扫描我的卡牌库存', '中止库存扫描', '好友换卡匹配'].forEach(name => {
        assert.ok(code.indexOf("GM_registerMenuCommand('" + name) >= 0, '缺少菜单命令接线: ' + name);
    });
    const r = loadScript();
    assert.ok(Array.isArray(r.menuCommands), 'menuCommands 应为数组');
    r.menuCommands.forEach(name => {
        assert.equal(typeof name, 'string');
        assert.ok(name.length > 0, '菜单命令名不得为空');
    });
});

// ---------------------------------------------------------------------------
// v1.22.0：桥接断裂自救（整脚本上下文，不是切片）
//   GM 桩恒 onerror = 管理器侧不可用的最坏形态；origin 桩为真实页面域。
// ---------------------------------------------------------------------------
async function drain(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return true;
        await new Promise(res => setTimeout(res, 25));
    }
    return predicate();
}

test('v1.22.0: 管理器恒失败时，库存请求降级到页面直连且只打到本页 origin', async () => {
    const r = loadScript({ withSteamId: true });
    assert.equal(r.threw, null, r.threw && r.threw.stack);
    let reply = null;
    r.document.addEventListener('sbc:inventory-ready', function (e) { reply = e.detail; });
    r.document.dispatchEvent({ type: 'sbc:request-inventory' });
    const degraded = await drain(() => r.fetchCalls.length > 0, 9000);
    assert.ok(degraded, 'GM 恒失败 + 同源接口却没有触发页面直连（降级没接进真实调用链）');
    r.fetchCalls.forEach(u => {
        assert.ok(u === PAGE_ORIGIN || u.indexOf(PAGE_ORIGIN + '/') === 0,
            '降级请求跑到了别的域（会带错 Cookie，且必被 CORS 拦）: ' + u);
    });
    assert.ok(await drain(() => reply !== null, 9000), '降级后请求没有回话：仍会「转圈加载不出」');
    assert.equal(JSON.parse(reply).ok, false, '直连返回 500 却上报 ok:true');
});

test('v1.22.0: 环境没有 fetch 时降级路径不得崩，必须如实回话而不是静默挂起', async () => {
    const r = loadScript({ omitFetch: true, withSteamId: true });
    assert.equal(r.threw, null, r.threw && r.threw.stack);
    let reply = null;
    r.document.addEventListener('sbc:inventory-ready', function (e) { reply = e.detail; });
    r.document.dispatchEvent({ type: 'sbc:request-inventory' });
    const answered = await drain(() => reply !== null, 9000);
    assert.ok(answered, '无 fetch 环境下请求石沉大海（正是「转圈加载不出」的形态）：必须失败回话');
    assert.equal(JSON.parse(reply).ok, false, '拿不到数据却上报 ok:true');
});

// ---------------------------------------------------------------------------
// v1.27.1：内联事件属性退场（data-* + 捕获阶段委托）
//
// 背景：控制台出现过 `Uncaught SyntaxError: ... Unexpected token`，排查一圈发现
//   生成 HTML 里的 onerror/onclick 是「字符串拼 JS」——历史上一张占位图的单引号就炸过。
//   现在行为集中在 installGlobalDelegates，本组用例直接驱动委托，不靠源码子串猜测。
// ---------------------------------------------------------------------------

/** 从源码里抠出独立函数（只用于无外部依赖的小工具，例如 _jsCtxUrl） */
function extractFn(name) {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const head = 'function ' + name + '(url) {';
    const start = src.indexOf(head);
    assert.ok(start >= 0, '找不到函数 ' + name + '（签名变了？同步更新测试）');
    // 函数体内所有右括号都是 8 空格缩进，4 空格缩进的收尾括号只可能是函数本身
    const end = src.indexOf('\n    }', start);
    assert.ok(end > start, '找不到函数 ' + name + ' 的结尾');
    return new Function('return ' + src.slice(start, end + 6))();
}

test('v1.27.1: _jsCtxUrl 用百分号编码保留 URL 语义（带空格物品名不再 404）', () => {
    const f = extractFn('_jsCtxUrl');
    assert.equal(
        f('https://steamcommunity.com/market/listings/753/Sack of Gems'),
        'https://steamcommunity.com/market/listings/753/Sack%20of%20Gems',
        '旧实现是「删掉空格」，会把 Sack of Gems 拼成 SackofGems → 点进去 404'
    );
    assert.equal(f("https://x.example/a'b<c>"), 'https://x.example/a%27b%3Cc%3E',
        '引号/尖括号必须百分号编码（HTML 属性值里会破坏结构）');
    assert.equal(f('javascript:alert(1)'), '#', '非 http(s) 一律空链');
    assert.equal(f(''), '#');
    assert.equal(f(null), '#');
});

test('v1.27.1: click / error 委托都已注册（且 init 会装）', () => {
    const r = loadScript();
    assert.equal(r.threw, null, r.threw && r.threw.stack);
    assert.ok(r.docListeners['click'], '没有 click 委托 → data-sbc-href 全是死链');
    assert.ok(r.docListeners['error'], '没有 error 委托 → 图片失败不再降级（error 不冒泡，只能捕获阶段收）');
    assert.equal(r.documentEl.dataset.sbcDelegates, '1', '委托标志没写入（重复注入会重复挂监听）');
});

test('v1.27.1: 点击带 data-sbc-href 的元素由委托打开链接（不再有内联 onclick）', () => {
    const r = loadScript();
    let opened = null;
    r.sandbox.window.open = (u) => { opened = u; };
    let prevented = false;
    const el = {
        nodeType: 1, parentNode: null,
        getAttribute: (k) => (k === 'data-sbc-href' ? 'https://steamcommunity.com/id/x/badges/1' : null)
    };
    r.document.dispatchEvent({ type: 'click', target: el, preventDefault() { prevented = true; } });
    assert.equal(opened, 'https://steamcommunity.com/id/x/badges/1', '委托没打开链接');
    assert.equal(prevented, true, '带外链的点击应 preventDefault');
});

test('v1.27.1: 图片加载失败的三种降级都由 error 委托完成', () => {
    const r = loadScript();

    const mkImg = (mode, extra) => {
        const attrs = Object.assign({ 'data-sbc-imgfail': mode }, extra || {});
        return {
            tagName: 'IMG', style: {}, src: 'https://x/broken.jpg',
            classList: { _s: new Set(), add(c) { this._s.add(c); }, contains(c) { return this._s.has(c); } },
            getAttribute(k) { return k in attrs ? attrs[k] : null; },
            setAttribute(k, v) { attrs[k] = String(v); },
            removeAttribute(k) { delete attrs[k]; },
            _attrs: attrs
        };
    };

    // placeholder：坏图换成占位图
    const ph = mkImg('placeholder');
    r.document.dispatchEvent({ type: 'error', target: ph });
    assert.ok(String(ph.src).indexOf('data:image/svg+xml') === 0, 'placeholder 模式没换占位图');

    // hide：直接隐藏
    const hide = mkImg('hide');
    r.document.dispatchEvent({ type: 'error', target: hide });
    assert.equal(hide.style.display, 'none', 'hide 模式没隐藏破图');

    // cdn：沿 data-cdn-urls 前进一个
    const cdn = mkImg('cdn', {
        'data-cdn-idx': '0',
        'data-cdn-urls': JSON.stringify(['https://cdn1/a.jpg', 'https://cdn2/a.jpg'])
    });
    r.document.dispatchEvent({ type: 'error', target: cdn });
    assert.equal(cdn.src, 'https://cdn2/a.jpg', 'cdn 模式没切到下一个源');
    assert.equal(cdn.getAttribute('data-cdn-idx'), '1', 'cdn 下标没推进（会永远卡在第二个源）');

    // cdn 链走完：换占位图并摘掉失败标记（避免死循环重试）
    r.document.dispatchEvent({ type: 'error', target: cdn });
    assert.ok(String(cdn.src).indexOf('data:image/svg+xml') === 0, 'cdn 链走完没回退占位图');
    assert.equal(cdn.getAttribute('data-sbc-imgfail'), null, '回退占位后仍挂着失败标记 → 会反复触发');
});
