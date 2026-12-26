'use strict';
/**
 * load-smoke——加载期冒烟（v1.25.2）
 *
 * 目的：`node --check` 只证明语法能解析，证明不了「脚本主体真的能跑起来」。
 * 线上出现「控制台报错不可用」时，第一步要区分的恰恰是：
 *   ① 加载期就抛（初始化顺序 / TDZ / 解构 / 取不到的 GM API）
 *   ② 解析期就失败（文件被截断、被注入器拼坏）
 *   ③ 加载成功、只是某个交互路径炸
 * 本用例用最小桩环境（window/document/GM_*）把整份脚本跑一遍，
 * 只要抛异常就 FAIL，并打印异常与栈的前几帧（能直接定位行号）。
 *
 * 注意：桩环境只覆盖「加载期」用到的 API；DOM 行为由 *.test.js 里的冒烟用例覆盖。
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');

function makeEl() {
    return {
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
        appendChild() {}, removeChild() {}, setAttribute() {}, getAttribute() { return null; },
        querySelector() { return null; }, querySelectorAll() { return []; },
        addEventListener() {}, insertAdjacentElement() {}, insertAdjacentHTML() {},
        remove() {}, closest() { return null; },
        parentNode: null, firstElementChild: null, children: [],
        innerHTML: '', textContent: '', isConnected: false,
    };
}

function buildSandbox() {
    const doc = {
        documentElement: makeEl(),
        head: makeEl(),
        body: makeEl(),
        createElement() { return makeEl(); },
        createDocumentFragment() { return makeEl(); },
        createTextNode() { return {}; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getElementById() { return null; },
        addEventListener() {},
        readyState: 'complete',
        implementation: { createHTMLDocument() { return doc; } },
    };
    const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {}, trace() {} };
    const g = {
        document: doc,
        navigator: { userAgent: 'load-smoke' },
        location: { href: 'https://steamcommunity.com/id/smoke/badges/', origin: 'https://steamcommunity.com' },
        console: quiet,
        setTimeout, clearTimeout, setInterval, clearInterval,
        Promise, Date, Math, JSON, Object, Array, String, Number, Boolean,
        RegExp, Error, TypeError, Map, Set, WeakMap, WeakSet, Symbol, Proxy, Reflect,
        GM_addStyle() {}, GM_getValue() {}, GM_setValue() {}, GM_deleteValue() {},
        GM_listValues() { return []; }, GM_xmlhttpRequest() {}, GM_getResourceText() { return ''; },
        GM_info: { script: { version: 'load-smoke', name: 'load-smoke' } },
        unsafeWindow: {},
        fetch() { return Promise.resolve({ status: 200, ok: true, text: async () => '' }); },
        DOMParser: class { parseFromString() { return { querySelector() { return null; } }; } },
        MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
        matchMedia() { return { matches: false, addListener() {}, addEventListener() {} }; },
        requestAnimationFrame() { return 1; },
        getComputedStyle() { return {}; },
        localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
        structuredClone: (x) => x,
        __PLUGIN_HOST__: undefined,
        indexedDB: undefined,
        addEventListener() {},
        removeEventListener() {},
        postMessage() {},
    };
    g.window = g;
    g.self = g;
    g.globalThis = g;
    return g;
}

let ok = true;
function check(name, fn) {
    try {
        fn();
        console.log('  PASS  ' + name);
    } catch (e) {
        ok = false;
        console.log('  FAIL  ' + name);
        console.log('        ' + (e && e.name) + ': ' + (e && e.message));
        const frames = String((e && e.stack) || '').split('\n').slice(0, 5).join('\n        ');
        if (frames) console.log('        ' + frames);
    }
}

console.log('load-smoke: 整份脚本在最小桩环境下执行一遍');

const src = fs.readFileSync(SCRIPT, 'utf8');

check('主体无加载期异常', () => {
    const g = buildSandbox();
    vm.createContext(g);
    vm.runInContext(src, g, { filename: 'steam-badges-card-view.user.js', timeout: 30000 });
});

// 注入器（客户端 / 自定义 env）在 SPA 跳转、重载、面板重开时可能把同一份脚本
// 再次灌进同一个 realm。此时顶层 const/let/class 重复声明会在「编译期」直接
// SyntaxError，注入器往往把它报成 appendChild 失败——线上「报错不可用」的高发形态。
check('同一 realm 重复注入不抛（抗重复注入）', () => {
    const g = buildSandbox();
    vm.createContext(g);
    vm.runInContext(src, g, { filename: 'steam-badges-card-view.user.js', timeout: 30000 });
    vm.runInContext(src, g, { filename: 'steam-badges-card-view.user.js', timeout: 30000 });
});

console.log(ok ? '\nload-smoke: 全部通过' : '\nload-smoke: 失败');
process.exit(ok ? 0 : 1);
