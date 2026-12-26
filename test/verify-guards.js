'use strict';
/**
 * steam-badges-card-view — 静态守卫（v1.25.0）
 *
 * 纪律（来自 steam-market-enhancer 的审核教训，见 AGENTS.md「通用纪律」）：
 *   ① 每条守卫都必须做**变异验证**：故意注入一处违规，守卫必须变红。
 *      本文件把这件事做成了结构：每个守卫都是 `(source) => problems[]` 的纯函数，
 *      `run()` 既喂真源码（期望 0 问题），也喂一段**注入违规的副本**（期望 >0 问题）。
 *      守卫写错成「永远报 0」的假探测器时，`run()` 当场变红 —— 不需要人肉再验一遍。
 *   ② 断言用**函数体切片**，不用全文子串：全文 matched 会被「挪进注释」「函数写了但没接到调用点」骗过。
 *   ③ 剥注释/字符串统一用 shared/test/_strip-code.js（仓内唯一扫描实现），不写第二份。
 *
 * 运行：node test/verify-guards.js      （或 test/run-all.js 一次跑全）
 */

const fs = require('node:fs');
const path = require('node:path');
const { stripCode } = require('../shared/test/_strip-code.js');
const { findImplicitGlobals } = require('../shared/test/_implicit-globals.js');

const SCRIPT = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const SRC = fs.readFileSync(SCRIPT, 'utf8');

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
function headerOf(src) {
    const end = src.indexOf('==/UserScript==');
    return end > 0 ? src.slice(0, end + 16) : '';
}

/** 取函数体（按大括号配对，在**剥掉注释与字符串**的副本上配对，位置与原文对齐） */
function functionBody(src, name) {
    const code = stripCode(src);
    const re = new RegExp('function\\s+' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(');
    const m = re.exec(code);
    if (!m) return null;
    const braceStart = code.indexOf('{', m.index);
    if (braceStart < 0) return null;
    let depth = 0;
    for (let i = braceStart; i < code.length; i++) {
        const c = code[i];
        if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth === 0) return code.slice(braceStart, i + 1);
        }
    }
    return null;
}

/**
 * 同 functionBody，但返回**原文**（保留字符串常量）—— 断言字符串字面量时用。
 *
 * 为什么不用切片位置：stripCode 把字符串/注释抹成空格后**长度会变**（不是等长替换），
 * 直接按字符偏移 slice 会错位。但**行数不变**（守卫 10 已断言），所以先用剥码副本做
 * 大括号配对求出起止行，再按行从原文取内容 —— 行内偏移不用管，函数边界按行对齐。
 */
function functionBodyRaw(src, name) {
    const code = stripCode(src);
    const re = new RegExp('function\\s+' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(');
    const m = re.exec(code);
    if (!m) return null;
    const braceStart = code.indexOf('{', m.index);
    if (braceStart < 0) return null;
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < code.length; i++) {
        const c = code[i];
        if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth === 0) { end = i; break; }
        }
    }
    if (end < 0) return null;
    const lineOf = (pos) => {
        let n = 1;
        for (let i = 0; i < pos; i++) if (code[i] === '\n') n++;
        return n;
    };
    const startLine = lineOf(braceStart);
    const endLine = lineOf(end);
    return src.split('\n').slice(startLine - 1, endLine).join('\n');
}

// ---------------------------------------------------------------------------
// 守卫定义（纯函数：src → 问题数组；空数组 = 通过）
// ---------------------------------------------------------------------------

/**
 * 守卫 1：'use strict' 必须是主 IIFE 的第一条语句（指令序言）。
 *
 * ⚠️ 两个已经踩过的坑（别退回旧写法）：
 *   ① 用 `head.indexOf("'use strict'")` + 剥注释：注释里只要提到一句「原先排在 'use strict' 之前」，
 *     indexOf 先命中注释，剥完注释 prefix 变空 → 守卫恒绿（假探测器）。
 *   ② 用扫描器定位再回原文取切片：stripCode 抹码时**不保证等长**（字符串内容换成等长空格后
 *     引号等字符也会变化），偏移对不齐，取出来的切片是错的。
 *   所以这里直接在原文上做「跳过空白与注释」，只回答一个问题：第一条非注释语句是什么。
 *   这不是第二份扫描器，它不处理字符串/正则 —— 而指令序言恰好只能出现在注释之后。
 */
function guardStrictPrologue(src) {
    const m = /\(function\s*\(\s*\)\s*\{/.exec(src);
    if (!m) return ['找不到主 IIFE 开头 (function () {'];
    let i = m.index + m[0].length;
    while (i < src.length) {
        const c = src[i];
        if (/\s/.test(c)) { i++; continue; }
        if (c === '/' && src[i + 1] === '/') {
            const nl = src.indexOf('\n', i);
            if (nl < 0) return ['IIFE 里只有注释'];
            i = nl + 1;
            continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            const close = src.indexOf('*/', i + 2);
            if (close < 0) return ['未闭合的块注释'];
            i = close + 2;
            continue;
        }
        break;
    }
    const firstStatement = src.slice(i, i + 40);
    if (!/^'use strict'\s*;/.test(firstStatement)) {
        return ["IIFE 的第一条语句不是 'use strict'，而是 " + JSON.stringify(firstStatement.slice(0, 60))
            + ' —— 指令序言必须是函数体第一条语句，否则整个主体跑在非严格模式'];
    }
    return [];
}

/** 守卫 2：不得有隐式全局赋值 */
function guardImplicitGlobals(src) {
    const hits = findImplicitGlobals(stripCode(src, { keepRegex: false }));
    return hits.slice(0, 10).map(h => 'L' + h.line + ' ' + h.name + ' | ' + h.text.slice(0, 100));
}

/** 守卫 3：不得给只读全局赋值 */
function guardReadonlyAssign(src) {
    const out = [];
    stripCode(src).split('\n').forEach((ln, i) => {
        const re = /(?:^|[;{}()\[\],?:!+\-*/%&|^])\s*(undefined|NaN|Infinity|eval|arguments)\s*=(?!=)/g;
        let m;
        while ((m = re.exec(ln)) !== null) {
            const before = ln.slice(0, m.index + m[0].indexOf(m[1]));
            if (/\.\s*$/.test(before)) continue;    // obj.undefined 是属性赋值，合法
            out.push('L' + (i + 1) + ' ' + m[1]);
        }
    });
    return out;
}

/**
 * 守卫 4（v1.26.0 反转）：轻量版不得声明任何 @require / @resource。
 * 背景：TM 注入体 = 各 @require 响应体 + 主脚本，任何一个依赖拿到坏响应
 *   （404 文本 / 截断 / 被中间层改写），整份注入体 appendChild 时 SyntaxError，
 *   主脚本一行不执行 —— 同类事故已复发两次（v1.25.2 / v1.25.3）。
 *   钉版 + SRI 只能降低概率，轻量版直接把外部依赖面降为 0。
 */
function guardNoExternalDeps(src) {
    const h = headerOf(src);
    const out = [];
    (h.match(/^\/\/\s*@require\s+\S+/gm) || []).forEach(r => {
        out.push('轻量版不得 @require 外部代码（注入体损坏面必须为 0）: ' + r.trim());
    });
    (h.match(/^\/\/\s*@resource\s+\S+/gm) || []).forEach(r => {
        out.push('轻量版不得 @resource 预下载资源: ' + r.trim());
    });
    return out;
}

/**
 * 守卫 5：每个 @connect 都要有真实用途（正文里能找到请求点）。
 * v1.26.0：外部库清零后不再有「借给 @require 库用」的白名单域名 ——
 *   原 shared.akamai 只被封面降级库使用，已随轻量版移除。
 */
function guardConnectsUsed(src) {
    const h = headerOf(src);
    const out = [];
    const hosts = (h.match(/^\/\/\s*@connect\s+(\S+)/gm) || []).map(l => l.trim().split(/\s+/).pop());
    if (!hosts.length) return ['头部没有 @connect（请求域名声明被删光了？）'];
    hosts.forEach(host => {
        const bare = host.replace(/^www\./, '');
        const re = new RegExp(bare.replace(/\./g, '\\.'), 'g');
        const count = (src.match(re) || []).length - 1;   // 减掉头部那一处
        if (count <= 0) out.push('@connect ' + host + ' 在正文里出现 0 次 —— 只是扩大授权面');
    });
    return out;
}

/**
 * 守卫 6：直调 GM_xmlhttpRequest 只允许白名单 3 处。
 *   gmFetchText（统一请求层本体）、gmFetchBlob（图片二进制）、callAiApi（需要读 status 与错误体）。
 * 其它任何地方直调 = 绕过了看门狗 / 桥接健康 / 限流闸门。
 */
function guardSingleNetworkExit(src) {
    const code = stripCode(src);
    const allowed = ['gmFetchText', 'gmFetchBlob', 'callAiApi'];
    const bodies = [];
    allowed.forEach(n => {
        const b = functionBody(src, n);
        if (!b) { bodies.push('守卫 6 找不到白名单函数 ' + n + '（改名了？同步更新白名单）'); return; }
        if (b.indexOf('GM_xmlhttpRequest') >= 0) bodies.push(null);   // 占位：该函数里确实有直调
    });
    if (bodies.some(x => typeof x === 'string')) return bodies.filter(x => typeof x === 'string');

    const total = (code.match(/GM_xmlhttpRequest\s*\(/g) || []).length;
    if (total > allowed.length) {
        return ['直调 GM_xmlhttpRequest 出现 ' + total + ' 次，白名单只有 ' + allowed.length
            + ' 处（gmFetchText / gmFetchBlob / callAiApi）—— 新增的直调会绕过看门狗与限流闸门'];
    }
    if (total < allowed.length) {
        return ['直调只剩 ' + total + ' 次（白名单期望 ' + allowed.length + '）—— 有链路被悄悄改了，确认后同步白名单'];
    }
    return [];
}

/** 守卫 7：SSA —— 源码里不得出现自动确认/发送交易报价的 API */
function guardNoAutoTrade(src) {
    const code = stripCode(src);
    const banned = ['ConfirmTradeOffer', 'ToggleReady', 'MakeTradeOffer', 'ConfirmSellItem'];
    return banned.filter(k => code.indexOf(k) >= 0)
        .map(k => '出现 ' + k + ' —— 本脚本铁律是「只加物品、只生成链接，绝不自动确认/发送」');
}

/** 守卫 8：版本号三处一致（@version / init 日志 / scriptVersion 兜底 / dataset 兜底） */
function guardVersionSync(src) {
    const out = [];
    const v = /^\/\/\s*@version\s+(\d+\.\d+\.\d+)/m.exec(headerOf(src));
    if (!v) return ['头部缺少 @version'];
    const ver = v[1];
    if (src.indexOf('Pro v' + ver) < 0) out.push('init 日志版本与 @version 不一致（期望 Pro v' + ver + '）');
    if (src.indexOf("GM_info.script.version) || '" + ver + "'") < 0) {
        out.push('scriptVersion 兜底值不是 @version（期望 || \'' + ver + '\'）');
    }
    if (src.indexOf("GM_info.script.version) || '" + ver + "'") < 0
        && src.indexOf("GM_info.script && GM_info.script.version) || '" + ver + "'") < 0) {
        out.push('dataset sbcVersion 兜底值不是 @version（期望 || \'' + ver + '\'）');
    }
    // 任何写死的旧版号都会在升级后卡住（历史变更注释里的 vX.Y.Z 不算）
    return out;
}

/**
 * 守卫 11：?gvraw=1 免注入开关（外部工具读原始徽章页的契约）。
 * 必须在主 IIFE 内、'use strict' 之后、init 之前 early return；
 * 否则 GameVault 等调用方拿到的会是被卡片视图改写后的 DOM。
 */
function guardGvRawSkip(src) {
    const out = [];
    const marker = "if (/[?&]gvraw=1(?:&|$)/.test(String(location.search || ''))) return;";
    const at = src.indexOf(marker);
    if (at < 0) return ['缺少 ?gvraw=1 early return'];
    const iife = src.indexOf('(function () {');
    const init = src.indexOf('function init() {');
    if (iife < 0) out.push('找不到主 IIFE');
    else if (at < iife) out.push('gvraw 守卫不在主 IIFE 内');
    if (init > 0 && at > init) out.push('gvraw 守卫必须在 init 之前');
    return out;
}

/**
 * 守卫 9：429 治理的接线完整性（函数体切片断言）。
 * 形态：429 → 读 Retry-After → 记共享闸门 → fail（不重试、不降级）；
 *       负缓存分类器认 rateLimited；买盘重试与卡牌分页遇 rateLimited 立即退出。
 */
function guard429Wiring(src) {
    const out = [];
    const gmFetch = functionBody(src, 'gmFetchText');
    if (!gmFetch) return ['守卫 9 找不到 gmFetchText'];
    if (gmFetch.indexOf('rateRetryAfterHeader(') < 0) out.push('gmFetchText 429 分支没读 Retry-After');
    if (gmFetch.indexOf('SbcRateGate.note429(') < 0) out.push('gmFetchText 429 分支没记进共享闸门 SbcRateGate');
    if (!/fail\(rlErr\)/.test(gmFetch)) out.push('gmFetchText 429 分支必须 fail(rlErr)（不许重试/降级）');
    if (gmFetch.indexOf('rlErr.rateLimited = true') < 0) out.push('429 错误没有 rateLimited 标记');

    const neg = functionBody(src, 'sbcShouldNegCacheError');
    if (!neg) out.push('找不到 sbcShouldNegCacheError');
    else if (neg.indexOf('rateLimited') < 0) out.push('负缓存分类器没排除 rateLimited（429 会被锁 30 分钟）');

    const buy = functionBody(src, '_requestTextWithRetry');
    if (!buy) out.push('找不到 _requestTextWithRetry');
    else if (buy.indexOf('e.rateLimited') < 0) out.push('买盘重试循环遇 429 没立即退出（还在按 retryDelay 硬撞）');

    const cardGroup = functionBody(src, '_fetchCardGroup');
    if (!cardGroup) out.push('找不到 _fetchCardGroup');
    else if (cardGroup.indexOf('e.rateLimited') < 0) out.push('卡牌分页遇 429 没上报（会拿残缺卡牌清单当成功）');

    // v1.25.1：重页面（求购价抓物品挂单页）必须真的取号，不能只加个没接线的辅助函数
    const buyOrder = functionBody(src, '_enrichBuyOrder');
    if (!buyOrder) out.push('找不到 _enrichBuyOrder');
    else if (buyOrder.indexOf('acquireHeavyPageSlot(') < 0) {
        out.push('求购价抓重页面没有取号（并发上限挡不住限流：并发 3 + 300ms RTT 已超实测天花板 34 倍）');
    }
    const slotFn = functionBody(src, 'acquireHeavyPageSlot');
    if (slotFn) {
        if (slotFn.indexOf('sbcHeavyPageWaitMs(') < 0) out.push('acquireHeavyPageSlot 没走纯函数算等待（规则没法单测）');
        if (slotFn.indexOf('marketAbortRequested') < 0) out.push('取号不看中止标志（面板关掉后还会继续排几十分钟的队）');
    }
    return out;
}

/**
 * 守卫 12：生成的 HTML 里不得出现内联事件属性（v1.27.1）。
 *
 * 为什么：内联属性本质是「字符串拼 JS」——
 *   ① 拼错一个引号就是 `Uncaught SyntaxError: Unexpected token`，报错位置指向拼装处，
 *      历史上 SBC_COVER_PLACEHOLDER 的单引号就这么炸过；
 *   ② 页面 CSP 收紧后内联属性被静默拦掉（点了没反应 / 破图不降级）；
 *   ③ 第三方扩展 hook appendChild/innerHTML 时最容易被打断的就是它。
 * 现在统一走 data-* 标记 + installGlobalDelegates 的捕获阶段委托。
 * 注释里提到 onerror= 不算违规（先切掉行内 // 之后的部分再匹配 → 只会漏报，不会误报）。
 */
function guardNoInlineHandlers(src) {
    const out = [];
    const EVENT_ATTR = /\bon(?:click|dblclick|error|load|change|input|submit|focus|blur|mouseover|mouseenter|mouseleave|keydown|keyup)\s*=\s*(?:\\?["'])/g;
    src.split('\n').forEach((line, i) => {
        const at = line.indexOf('//');
        const code = at >= 0 ? line.slice(0, at) : line;
        EVENT_ATTR.lastIndex = 0;
        const m = EVENT_ATTR.exec(code);
        if (m) out.push('L' + (i + 1) + ' 生成 HTML 里仍有内联事件属性 ' + m[0].trim() + '（改用 data-* + installGlobalDelegates）');
    });

    const fn = functionBodyRaw(src, 'installGlobalDelegates');
    if (!fn) {
        out.push('找不到 installGlobalDelegates（内联属性退场后没有替代实现）');
    } else {
        if (fn.indexOf("'click'") < 0) out.push('委托没挂 click（data-sbc-href 点了没反应）');
        if (fn.indexOf("'error'") < 0) out.push('委托没挂 error（图片降级全失效）');
        if (!/,\s*true\s*\)/.test(fn)) out.push('委托必须用捕获阶段 —— img 的 error 事件不冒泡');
        if (fn.indexOf('data-sbc-imgfail') < 0) out.push('委托没处理 data-sbc-imgfail');
        if (fn.indexOf('data-sbc-href') < 0) out.push('委托没处理 data-sbc-href');
    }

    const init = functionBody(src, 'init');
    if (init && init.indexOf('installGlobalDelegates()') < 0) {
        out.push('init 没调用 installGlobalDelegates —— 委托不装，所有 data-sbc-href 都是死链');
    }

    // 老的 handleImageError 捕获必须让位给降级委托，否则两者同时处理同一个 img：
    //   老的先 removeAttribute('src') + 打 CSS 占位底色，委托再把 src 设回来 → 「糊了一层」
    if (src.indexOf("if (t.getAttribute && t.getAttribute('data-sbc-imgfail')) return;") < 0) {
        out.push('handleImageError 的捕获没有跳过 data-sbc-imgfail（会与降级链重复处理同一张图）');
    }
    return out;
}

/**
 * 守卫 13：GM 写入统一闸门 + 存储健康预检（v1.29.0）。
 *
 * 背景：油猴 MV3 把全部 GM 值在 pageLoad 打成一条 sendMessage，超 64MiB 后
 *   轻则 GM 读写整层报废、重则注入即失败（用户视角 = 「升级后没有效果」）。
 *   v1.18~1.25 的大缓存镜像就是中毒源头，现行写入点虽是有界小值，
 *   但没有守卫挡不住未来某次「顺手把大对象塞 GM」的回归。
 * 断言：
 *   ① 裸调 GM_setValue( 只允许两处白名单（sbcGmSet 体内 / gmSafeDelete 删除语义兜底）；
 *   ② sbcGmSet 必须有单键体积上限并超限拒写；
 *   ③ sbcGmHealthProbe 预检失败必须触发页面可见恢复指引（不只 console）。
 */
function guardGmWriteGate(src) {
    const out = [];
    const code = stripCode(src);
    code.split('\n').forEach((line, i) => {
        if (line.indexOf('GM_setValue(') < 0) return;
        if (/GM_setValue\(key,\s*(value|null)\)/.test(line)) return;   // sbcGmSet 体内 / gmSafeDelete 兜底
        out.push('L' + (i + 1) + ' 裸调 GM_setValue —— 必须走 sbcGmSet（GM 只放小值，大缓存走 IDB）');
    });

    const gate = functionBodyRaw(src, 'sbcGmSet');
    if (!gate) out.push('找不到 sbcGmSet 统一写入闸门');
    else {
        // 断言比较表达式本身（不是标识符）：warn 文案里也引用 SBC_GM_SET_LIMIT_BYTES，
        // 只查标识符会把「上限判定被改成恒假」的变异漏过去
        if (gate.indexOf('bytes > SBC_GM_SET_LIMIT_BYTES') < 0) out.push('sbcGmSet 没有单键体积上限判定（防 64MiB 中毒回归）');
        if (gate.indexOf('return false') < 0) out.push('sbcGmSet 超限必须拒写（return false）');
        if (gate.indexOf('sbcGmValueBytes') < 0) out.push('sbcGmSet 没有用统一体积估算（sbcGmValueBytes）');
    }

    const probe = functionBody(src, 'sbcGmHealthProbe');
    if (!probe) out.push('找不到 sbcGmHealthProbe（油猴存储中毒的可见自救入口）');
    else if (probe.indexOf('sbcShowRecoveryBanner') < 0) out.push('GM 试探失败必须触发页面可见恢复指引 sbcShowRecoveryBanner');

    const banner = functionBodyRaw(src, 'sbcShowRecoveryBanner');
    if (!banner) out.push('找不到 sbcShowRecoveryBanner（恢复指引必须页面可见）');
    else if (banner.indexOf('sessionStorage') < 0) out.push('恢复指引必须可关闭且用 sessionStorage 记忆（GM 可能已损坏，不可依赖 GM 存储）');

    if (code.indexOf('sbcGmHealthProbe();') < 0) out.push('顶部没有调用 sbcGmHealthProbe() 预检');
    return out;
}

/**
 * 守卫 10：扫描器自检 —— 剥码后行数不变、活代码与正则仍在
 */
function guardScannerSelfCheck(src) {
    const out = [];
    const code = stripCode(src);
    if (code.split('\n').length !== src.split('\n').length) out.push('剥码后行数变了，行号对不上');
    if (code.indexOf('function gmFetchText(') < 0) out.push('剥码把活代码抹掉了');
    if (code.indexOf('Market_LoadOrderSpread') >= 0 && stripCode(src, { keepRegex: false }).indexOf('Market_LoadOrderSpread') >= 0) {
        out.push('keepRegex:false 时正则字面量没被抹掉');
    }
    const stripped = stripCode("var a = 1; var b = 'x/y'; // 注释", { keepRegex: false });
    if (stripped.indexOf('x/y') >= 0) out.push("字符串里的 'x/y' 没被抹掉");
    if (stripped.indexOf('注释') >= 0) out.push('注释没被抹掉');
    return out;
}

/**
 * 守卫 14（v1.31.0）：合卡追梦期望模型 + 卡牌回本修正 + CNY 手续费模型
 *   - 分析中心「合卡追梦」页签必须接线，目录按需加载走 gmFetchText + IDB 24h 缓存；
 *   - 卡牌回本必须按「1 随机表情 + 1 随机背景」期望计，不得残留「合成得闪卡」旧假设；
 *   - 手续费统一走纯函数（CNY 每项最低 7 分 / 二分反推 / 求购门槛 / 优先出售价）。
 */
function guardDreamAndFeeModel(src) {
    const out = [];
    if (src.indexOf('data-tab="dream">合卡追梦</button>') < 0) out.push('分析中心缺「合卡追梦」页签');
    if (src.indexOf("case 'dream': renderDreamBoard(content); break;") < 0) out.push('合卡追梦页签未接入分发');
    if (src.indexOf("GM_registerMenuCommand('打开合卡追梦 (Pro)', openDreamBoard)") < 0) out.push('缺油猴菜单「打开合卡追梦」入口');

    const fetchBody = functionBodyRaw(src, 'sbcDreamFetchRaw');
    if (!fetchBody) out.push('找不到 sbcDreamFetchRaw（目录按需加载入口）');
    else {
        for (const need of ["IDB.get('setMarket'", "IDB.set('setMarket'", 'DREAM_CACHE_TTL', 'gmFetchText']) {
            if (fetchBody.indexOf(need) < 0) out.push('合卡追梦目录加载缺：' + need);
        }
        if (/GM_xmlhttpRequest|fetch\(/.test(fetchBody)) out.push('目录加载绕过统一 gmFetchText 通道');
    }

    const loadBody = functionBodyRaw(src, 'loadDreamCatalog');
    if (!loadBody) out.push('找不到 loadDreamCatalog');
    else {
        for (const need of ['DREAM_BG_URL', 'DREAM_EM_URL', 'DREAM_BG_PRICES_URL', 'DREAM_EM_PRICES_URL', 'sbcDreamParseCatalog']) {
            if (loadBody.indexOf(need) < 0) out.push('loadDreamCatalog 缺接线：' + need);
        }
    }

    const renderBody = functionBodyRaw(src, 'renderDreamBoard');
    if (!renderBody) out.push('找不到 renderDreamBoard');
    else {
        for (const need of ['sbcDreamSelect', 'sbcDreamDetailFor', 'sbcDreamBuildRows', 'sbcDreamWeights']) {
            if (renderBody.indexOf(need) < 0) out.push('renderDreamBoard 缺接线：' + need);
        }
        if (/GM_xmlhttpRequest|fetch\(/.test(renderBody)) out.push('renderDreamBoard 不应直接发请求');
        if (/SellItemDialog|ConfirmSellItem|Market_LoadItemSpread|AddItemToTradeOffer/.test(renderBody)) {
            out.push('合卡追梦出现自动交易/挂单痕迹');
        }
    }

    const rec = functionBodyRaw(src, 'sbcRecoveryRows');
    if (!rec) out.push('找不到 sbcRecoveryRows');
    else {
        if (rec.indexOf('craftRewardsByApp') < 0) out.push('sbcRecoveryRows 缺合成奖励输入');
        if (rec.indexOf('calc(emoteGross)') < 0 || rec.indexOf('calc(bgGross)') < 0) {
            out.push('sbcRecoveryRows 未按表情+背景逐件计税');
        }
        if (rec.indexOf('foilUnit') >= 0 || rec.indexOf('foilNet') >= 0) {
            out.push('sbcRecoveryRows 仍残留「合成得闪卡」旧假设');
        }
    }

    const recTab = functionBodyRaw(src, 'renderTradeRecoverTab');
    if (!recTab) out.push('找不到 renderTradeRecoverTab');
    else {
        if (recTab.indexOf('getCraftRewardsByApp') < 0) out.push('卡牌回本页签未接合成奖励数据');
        for (const bad of ['合成卖闪卡', 'foilNet', '得 1 张闪卡']) {
            if (recTab.indexOf(bad) >= 0) out.push('卡牌回本仍出现旧模型文案：' + bad);
        }
    }

    const calc = functionBodyRaw(src, '_calculateSellerReceives');
    if (!calc) out.push('找不到 _calculateSellerReceives');
    else if (calc.indexOf('SBCPure.sbcPayoutFromBuyer') < 0) out.push('_calculateSellerReceives 未走二分反推纯函数');
    if (functionBody(src, '_calcFees')) out.push('旧迭代费用函数 _calcFees 仍存在（费用模型必须单源）');

    const enrich = functionBodyRaw(src, '_enrichBuyOrder');
    if (!enrich) out.push('找不到 _enrichBuyOrder');
    else if (enrich.indexOf('sbcPayoutFromBuyer') < 0 || enrich.indexOf('buyViable') < 0 || enrich.indexOf('buyNet != null') < 0) {
        out.push('求购未接入门槛判定（低于门槛不可成交）');
    }

    const norm = functionBodyRaw(src, '_normalizeCard');
    if (!norm || norm.indexOf('sbcPreferredSellPrice') < 0) out.push('卡牌归一化未接入优先出售价');
    const priceBlock = functionBodyRaw(src, 'buildCardPriceBlock');
    if (!priceBlock || priceBlock.indexOf('优先 ') < 0) out.push('卡牌价格块未展示优先出售价');
    const sellTab = functionBodyRaw(src, 'renderTradeSellTab');
    if (!sellTab || sellTab.indexOf('sbcPreferredSellPrice') < 0) out.push('闲置卖卡未接入优先出售价');
    const cmTab = functionBodyRaw(src, 'renderCardMarket');
    if (!cmTab || cmTab.indexOf('sbcPreferredSellPrice') < 0 || cmTab.indexOf('优先挂价') < 0) {
        out.push('卡牌行情表未接入优先挂价列');
    }
    return out;
}

/**
 * 守卫 15（v1.32.0）：合卡追梦 P1/P2 —— 异常标记 / 搜索增强 / 离线缓存回退 / 榜单导出
 */
function guardDreamP1P2(src) {
    const out = [];
    const fetchBody = functionBodyRaw(src, 'sbcDreamFetchRaw');
    if (!fetchBody || fetchBody.indexOf('IDB.getAny') < 0 || fetchBody.indexOf('stale: true') < 0) {
        out.push('合卡追梦离线缓存回退缺失（IDB.getAny + stale 标记）');
    }
    const loadBody = functionBodyRaw(src, 'loadDreamCatalog');
    if (!loadBody || loadBody.indexOf('stale') < 0 || loadBody.indexOf('cacheAt') < 0) {
        out.push('加载流程未记录缓存回退状态');
    }
    const buildBody = functionBodyRaw(src, 'sbcDreamBuildRows');
    for (const need of ['searchText', 'avgNetPrices', 'setAvgCost']) {
        if (!buildBody || buildBody.indexOf(need) < 0) out.push('合卡追梦构建缺 P1 接线：' + need);
    }
    const sel = functionBodyRaw(src, 'sbcDreamSelect');
    if (!sel || sel.indexOf('sbcDreamKeyword') < 0 || sel.indexOf('searchText') < 0) {
        out.push('合卡追梦筛选缺搜索增强（sbcDreamKeyword / searchText）');
    }
    if (!sel || sel.indexOf('hideOutliers && r.outlier') < 0) out.push('合卡追梦筛选缺隐藏异常标记');
    const renderBody = functionBodyRaw(src, 'renderDreamBoard');
    for (const need of ['hideOutliers', 'sbcDreamCsv', 'sbcDreamJsonRows', '导出 CSV', '导出 JSON', '隐藏异常标记']) {
        if (!renderBody || renderBody.indexOf(need) < 0) out.push('合卡追梦页签缺 P1/P2 接线：' + need);
    }
    const dl = functionBodyRaw(src, 'sbcDreamDownloadFile');
    if (!dl || dl.indexOf('createObjectURL') < 0) out.push('榜单导出未本地生成文件');
    else if (/GM_xmlhttpRequest|fetch\(/.test(dl)) out.push('榜单导出不应发网络请求');
    return out;
}


/**
 * 守卫 16（v1.35.0）：界面质感升级的「玻璃但性能有节制」守卫。
 *
 * 1) 磨砂令牌必须有近实色回退 + @supports backdrop-filter 才放半透明（否则亮背景糊字）。
 * 2) toolbar / 浮窗面板可以磨砂；卡片网格（可能上百张）严禁逐卡 backdrop-filter，
 *    且 content-visibility:auto 与无 blur 入场不能被后续样式改掉（防止 UI 升级拖慢滚动）。
 * 3) 操作按钮统一内高光 + 悬停抬升 + focus-visible；分析中心页签激活为胶囊；
 *    位移型动效在 prefers-reduced-motion 下必须退化。
 */
function guardUiGlassPerf(src) {
    const out = [];
    const start = src.indexOf('const CSS = `');
    const end = start >= 0 ? src.indexOf('\n    `;', start) : -1;
    if (start < 0 || end < 0) return ['找不到主 CSS 块'];
    const css = src.slice(start, end);
    if (css.indexOf('v1.35.0 — 界面质感升级') < 0) out.push('缺少 v1.35.0 质感升级样式段');
    if (!/--sbc-glass:\s*rgba\(16,\s*23,\s*35,\s*0\.94\)/.test(css)) out.push('缺少磨砂回退令牌 --sbc-glass（默认近实色）');
    if (!/@supports\s*\(\(backdrop-filter:\s*blur\(1px\)\)/.test(css)) out.push('缺少 backdrop-filter @supports 渐进增强');
    if (!/--sbc-blur:\s*blur\(18px\)\s*saturate\(1\.32\)/.test(css)) out.push('缺少磨砂强度令牌 --sbc-blur');
    if (!/\.sbc-toolbar\s*\{[^}]*backdrop-filter:\s*var\(--sbc-blur\)/.test(css)) out.push('工具栏未接入磨砂');
    if (!/\.sbc-analysis-panel,\s*\.sbc-detail-panel,\s*\.sbc-actset-panel,\s*\.sbc-modal\s*\{[^}]*backdrop-filter:\s*var\(--sbc-blur\)/.test(css)) out.push('浮窗面板未接入磨砂');
    const cardRules = css.match(/\.sbc-card(?:\s*\{[^}]*\})/g) || [];
    if (!cardRules.length) out.push('找不到 .sbc-card 基础规则');
    if (cardRules.some(r => /backdrop-filter/.test(r))) out.push('卡片网格出现逐卡 backdrop-filter（性能回退）');
    if (!/\.sbc-card\s*\{[^}]*content-visibility:\s*auto/.test(css)) out.push('卡片丢失 content-visibility:auto');
    if (/\.sbc-card-enter\s*\{[^}]*filter:\s*blur/.test(css)) out.push('卡片入场重新引入 filter:blur');
    if (!/\.sbc-btn\s*\{[^}]*box-shadow:\s*inset 0 1px 0/.test(css)) out.push('.sbc-btn 缺少内高光');
    if (!/\.sbc-btn:hover\s*\{[^}]*transform:\s*translateY\(-1px\)/.test(css)) out.push('.sbc-btn:hover 缺少抬升');
    if (!/\.sbc-btn:focus-visible\s*\{/.test(css)) out.push('.sbc-btn 缺少 focus-visible');
    if (!/\.sbc-page-btn\.active\s*\{[^}]*rgba\(102,\s*192,\s*244,\s*0\.32\)/.test(css)) out.push('分页激活态未统一');
    if (!/\.sbc-ap-tab\.active\s*\{[^}]*rgba\(218,\s*165,\s*32,\s*0\.24\)/.test(css)) out.push('分析中心页签胶囊激活态缺失');
    if (!/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]{0,900}?\.sbc-btn:hover/.test(css)) out.push('缺少 reduce-motion 退化');
    return out;
}

/**
 * 守卫 17（v1.35.1）：KPI 卡片收尾修复。
 *
 * 1) 顶部 4 张 KPI 卡的 ::before 游离细线必须保持隐藏（display:none / content:none）；
 *    只允许通过背景渐变 + 边框光晕 + 图标内高光体现层次。
 * 2) 活动视图 5 张汇总卡必须走同一套质感：主题色变量 --sbc-kpi-accent +
 *    径向氛围渐变 + 悬停抬升 + reduce-motion 退化；markup 不得退回裸 border-color 内联。
 */
function guardKpiCardFinish(src) {
    const out = [];
    const bt = String.fromCharCode(96);
    const start = src.indexOf('const CSS = ');
    const end = start >= 0 ? src.indexOf('\n    ' + bt + ';', start) : -1;
    if (start < 0 || end < 0) return ['找不到主 CSS 块'];
    const css = src.slice(start, end);
    if (css.indexOf('v1.35.1 — KPI 卡片收尾') < 0) out.push('缺少 v1.35.1 KPI 卡片收尾样式段');
    if (!/\.sbc-hero-metrics \.sbc-metric::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/.test(css)) {
        out.push('顶部 KPI 卡的 ::before 细线未被隐藏');
    }
    if (!/\.sbc-activity-summary-item\s*\{[^}]*--sbc-kpi-accent[^}]*radial-gradient\(120% 130% at 0% 0%/.test(css)) {
        out.push('活动视图 KPI 卡片缺少主题色径向氛围');
    }
    if (!/\.sbc-activity-summary-item:hover\s*\{[^}]*transform:\s*translateY\(-2px\)/.test(css)) {
        out.push('活动视图 KPI 卡片缺少悬停抬升');
    }
    if (!/\.sbc-activity-summary-item::before\s*\{[^}]*border-radius:\s*50%/.test(css)) {
        out.push('活动视图 KPI 卡片缺少角部光晕');
    }
    if (!/\.sbc-activity-summary-item:hover\s*\{\s*transform:\s*none\s*!important/.test(css)) {
        out.push('活动视图 KPI 卡片缺少 reduce-motion 退化');
    }
    const need = [
        'style="--sbc-kpi-accent:var(--sbc-kpi-blue)"',
        'style="--sbc-kpi-accent:var(--sbc-kpi-green)"',
        'style="--sbc-kpi-accent:var(--sbc-kpi-red)"',
        'style="--sbc-kpi-accent:var(--sbc-kpi-amber)"',
        'style="--sbc-kpi-accent:var(--sbc-kpi-purple)"',
    ];
    need.forEach((n) => { if (src.indexOf(n) < 0) out.push('活动视图 KPI 卡片缺少主题色变量接线：' + n); });
    if (src.indexOf('<div class="sbc-activity-summary-item" style="border-color:') >= 0) {
        out.push('活动视图 KPI 卡片仍在用裸 border-color 内联（会盖掉主题色描边质感）');
    }
    return out;
}

/**
 * 守卫 18（v1.35.2）：分析中心宽表横向滚动可见性修复。
 *
 * 1) 原生横向滚动条必须恢复高对比度（scrollbar-width/color 回 auto，webkit 10px + 蓝色滑块），
 *    否则 Chromium 会忽略 ::-webkit-scrollbar 并把滚动条画成几乎不可见的细条。
 * 2) 面板底部必须常驻横向滚动 Dock（左右按钮 + 可拖 track + 百分比读数），
 *    由 setupAnalysisHScroll 自动绑定当前溢出的 .sbc-ap-table-wrap / .sbc-dream-table-wrap。
 * 3) createAnalysisPanel 必须调用 setupAnalysisHScroll，renderAnalysisContent 必须刷新 Dock。
 */
function guardAnalysisHScroll(src) {
    const out = [];
    const bt = String.fromCharCode(96);
    const start = src.indexOf('const CSS = ');
    const end = start >= 0 ? src.indexOf('\n    ' + bt + ';', start) : -1;
    if (start < 0 || end < 0) return ['找不到主 CSS 块'];
    const css = src.slice(start, end);
    if (css.indexOf('v1.35.2 — 横向滚动条可见性修复') < 0) out.push('缺少 v1.35.2 横向滚动样式段');
    if (!/\.sbc-ap-table-wrap, \.sbc-dream-table-wrap\s*\{[^}]*scrollbar-width:\s*auto;[^}]*scrollbar-color:\s*auto;/.test(css)) {
        out.push('表格横向滚动条未恢复原生/webkit 样式（仍被 thin/半透明标准属性压制）');
    }
    if (!/\.sbc-ap-table-wrap::-webkit-scrollbar,\s*\.sbc-dream-table-wrap::-webkit-scrollbar\s*\{[^}]*height:\s*10px/.test(css)) {
        out.push('宽表横向滚动条缺少高对比度 webkit 样式');
    }
    if (!/\.sbc-ap-hscroll\s*\{[^}]*display:\s*flex/.test(css)) out.push('缺少常驻横向滚动 Dock 样式');
    if (!/\.sbc-ap-hscroll\[hidden\]\s*\{\s*display:\s*none/.test(css)) out.push('横向滚动 Dock 缺少 hidden 隐藏规则');
    if (!/\.sbc-ap-hscroll-track::-webkit-scrollbar-thumb\s*\{[^}]*rgba\(102, 192, 244/.test(css)) {
        out.push('横向滚动 Dock 滑块未使用主题色高亮');
    }
    ['sbc-ap-hscroll"', 'sbc-ap-hscroll-track"', 'sbc-ap-hscroll-left"', 'sbc-ap-hscroll-right"', 'sbc-ap-hscroll-spacer"'].forEach(function (id) {
        if (src.indexOf('id="' + id) < 0) out.push('分析面板缺少横向滚动 Dock 节点：' + id);
    });
    if (!/setupAnalysisHScroll\(\);\s*\n\s*renderAnalysisContent\(\);/.test(src)) {
        out.push('createAnalysisPanel 未初始化横向滚动 Dock');
    }
    if (!/if \(typeof refreshAnalysisHScroll === 'function'\) refreshAnalysisHScroll\(\);/.test(src)) {
        out.push('renderAnalysisContent 未刷新横向滚动 Dock');
    }
    const setupAt = src.indexOf('function setupAnalysisHScroll()');
    if (setupAt < 0) {
        out.push('缺少 setupAnalysisHScroll');
    } else {
        const sliceEnd = src.indexOf('function createAnalysisPanel()', setupAt);
        const body = src.slice(setupAt, sliceEnd > setupAt ? sliceEnd : setupAt + 8000);
        if (body.indexOf("querySelectorAll('.sbc-ap-table-wrap, .sbc-dream-table-wrap')") < 0) {
            out.push('Dock 未绑定分析中心宽表容器');
        }
        if (body.indexOf('list[i].scrollWidth > list[i].clientWidth') < 0) out.push('Dock 未检测横向溢出');
        if (body.indexOf("track.addEventListener('scroll', onTrackScroll") < 0) out.push('Dock 拖动未双向同步宽表');
        if (body.indexOf('if (spacer) spacer.style.width') < 0) out.push('Dock 未按表格宽度撑开滚动轨道');
        if (body.indexOf('new MutationObserver(schedule)') < 0) out.push('Dock 未监听内容变化（异步渲染/筛选后不会刷新）');
        if (body.indexOf('new ResizeObserver(schedule)') < 0) out.push('Dock 未监听尺寸变化');
    }
    return out;
}

/**
 * 守卫 19（v1.35.3）：圆角回调到贴近原版 Steam 容器的小圆角体系。
 *
 * 原版徽章页容器圆角约 3-4px；v1.35 把令牌放大到 8/12/14px 后与 Steam 原生卡片不协调。
 * 现统一收为 4 / 6 / 8px：按钮类 4px、卡片/条 6px、大面板/工具栏 8px；
 * 顶部 KPI、活动 KPI、分析页签与横向滚动 Dock 的显式圆角必须同步收敛。
 */
function guardRadiusScale(src) {
    const out = [];
    const bt = String.fromCharCode(96);
    const start = src.indexOf('const CSS = ');
    const end = start >= 0 ? src.indexOf('\n    ' + bt + ';', start) : -1;
    if (start < 0 || end < 0) return ['找不到主 CSS 块'];
    const css = src.slice(start, end);
    if (!/--sbc-radius:\s*4px;\s*\n\s*--sbc-radius-lg:\s*6px;\s*\n\s*--sbc-radius-xl:\s*8px;/.test(css)) {
        out.push('圆角令牌未收敛为 4/6/8px（仍偏离原版容器比例）');
    }
    if (/\.sbc-hero-metrics \.sbc-metric\s*\{[^}]*border-radius:\s*(?:10|12|14)px/.test(css)) out.push('顶部 KPI 仍是大圆角');
    if (/\.sbc-activity-summary-item\s*\{[^}]*border-radius:\s*(?:10|12|14)px/.test(css)) out.push('活动 KPI 仍是大圆角');
    if (/\.sbc-ap-tab\s*\{[^}]*border-radius:\s*(?:8|10|12)px/.test(css)) out.push('分析页签仍是大圆角');
    if (/\.sbc-ap-hscroll-btn\s*\{[^}]*border-radius:\s*(?:7|8|9|10)px/.test(css)) out.push('横向滚动按钮仍是大圆角');
    if (/\.sbc-ap-hscroll-track\s*\{[^}]*border-radius:\s*(?:7|8|9|10)px/.test(css)) out.push('横向滚动轨道仍是大圆角');
    if (!/\.sbc-hero-metrics \.sbc-metric\s*\{[^}]*border-radius:\s*6px;/.test(css)) out.push('顶部 KPI 未收敛到 6px 圆角');
    if (!/\.sbc-activity-summary-item\s*\{[^}]*border-radius:\s*6px;/.test(css)) out.push('活动 KPI 未收敛到 6px 圆角');
    return out;
}

// ---------------------------------------------------------------------------
// 变异样本：每一条都必须让对应守卫变红（否则守卫是假的）
// ---------------------------------------------------------------------------
const MUTATIONS = [
    ['守卫1 严格模式归位', guardStrictPrologue, src => src.replace(
        '    \'use strict\';\n',
        ''
    ).replace('    } catch (e) { /* ignore */ }\n', '    } catch (e) { /* ignore */ }\n\n    \'use strict\';\n')],

    ['守卫2 隐式全局', guardImplicitGlobals, src => src.replace(
        '    function init() {',
        '    function init() {\n        __sbc_probe_implicit_global__ = 42;'
    )],

    ['守卫3 只读属性赋值', guardReadonlyAssign, src => src.replace(
        '    function init() {',
        '    function init() {\n        undefined = 1;'
    )],

    ['守卫4 外部依赖清零', guardNoExternalDeps, src => src.replace(
        '// @grant        GM_addStyle',
        '// @require      https://scriptcat.org/lib/8510/0.3.0/probe-host.js\n// @grant        GM_addStyle'
    )],

    ['守卫5 @connect 用途', guardConnectsUsed, src => src.replace(
        '// @connect      api.deepseek.com',
        '// @connect      api.deepseek.com\n// @connect      evil-probe.example.com'
    )],

    ['守卫6 请求出口唯一', guardSingleNetworkExit, src => src.replace(
        '    function init() {',
        '    function init() {\n        GM_xmlhttpRequest({ url: "https://probe.example.com" });'
    )],

    ['守卫7 不自动发报价', guardNoAutoTrade, src => src.replace(
        '    function init() {',
        '    function init() {\n        ConfirmTradeOffer(1);'
    )],

    ['守卫8 版本一致', guardVersionSync, src => src.replace(/@version\s+\d+\.\d+\.\d+/, '@version 0.0.1')],

    ['守卫9 429 接线', guard429Wiring, src => src.replace('SbcRateGate.note429(coolMs);', '')],

    ['守卫9 重页面取号', guard429Wiring, src => src.replace('var slot = await acquireHeavyPageSlot();', '')],

    ['守卫11 gvraw 免注入', guardGvRawSkip, src => src.replace(
        "    if (/[?&]gvraw=1(?:&|$)/.test(String(location.search || ''))) return;\n",
        ''
    )],

    ['守卫12 内联事件属性', guardNoInlineHandlers, src => src.replace(
        '    function init() {',
        '    function init() {\n        var probe = \'<img onerror="x">\';'
    )],

    ['守卫12 委托接线', guardNoInlineHandlers, src => src.replace(
        '        installGlobalDelegates();\n',
        ''
    )],

    ['守卫12 图片降级让位', guardNoInlineHandlers, src => src.replace(
        "if (t.getAttribute && t.getAttribute('data-sbc-imgfail')) return;",
        ''
    )],

    ['守卫13 裸写 GM 逃逸', guardGmWriteGate, src => src.replace(
        '        try { sbcGmSet(BOT_POOL_MANUAL_KEY, JSON.stringify((list || []).slice(0, 50))); } catch (e) {}',
        '        try { GM_setValue(BOT_POOL_MANUAL_KEY, JSON.stringify(list || [])); } catch (e) {}'
    )],

    ['守卫13 闸门上限消失', guardGmWriteGate, src => src.replace(
        '        if (bytes > SBC_GM_SET_LIMIT_BYTES) {',
        '        if (false) {'
    )],

    ['守卫13 预检接线断开', guardGmWriteGate, src => src.replace(
        '    sbcGmHealthProbe();\n',
        ''
    )],

    ['守卫14 合卡追梦分发断开', guardDreamAndFeeModel, src => src.replace(
        "            case 'dream': renderDreamBoard(content); break;\n",
        ''
    )],

    ['守卫14 目录加载绕过统一通道', guardDreamAndFeeModel, src => src.replace(
        'var text = await gmFetchText(url, {',
        'var text = await fetch(url, {'
    )],

    ['守卫14 卡牌回本退回闪卡假设', guardDreamAndFeeModel, src => src.replace(
        'var emoteNet = emoteGross > 0 ? (calc(emoteGross) || 0) : 0;',
        'var emoteNet = 0;'
    )],

    ['守卫14 费用模型退回旧口径', guardDreamAndFeeModel, src => src.replace(
        'return SBCPure.sbcPayoutFromBuyer(amount, pub, _currentFeeProfile());',
        'return amount - 1;'
    )],

    ['守卫14 求购门槛失效', guardDreamAndFeeModel, src => src.replace(
        'var buyViable = buyPrice > 0 && buyNet != null;',
        'var buyViable = buyPrice > 0;'
    )],

    ['守卫14 优先出售价断开', guardDreamAndFeeModel, src => src.replace(
        'SBCPure.sbcPreferredSellPrice(sellPrice, publisherFeePercent, _currentFeeProfile())',
        'null'
    )],

    ['守卫14 合卡追梦菜单入口断开', guardDreamAndFeeModel, src => src.replace(
        "        GM_registerMenuCommand('打开合卡追梦 (Pro)', openDreamBoard);\n",
        ''
    )],

    ['守卫15 离线缓存回退失效', guardDreamP1P2, src => src.replace(
        'if (old) return { text: old.text, stale: true, at: old.at || 0 };',
        'if (old) return { text: old.text, stale: false, at: old.at || 0 };'
    )],

    ['守卫15 物品名检索断开', guardDreamP1P2, src => src.replace(
        "row.searchText = searchParts.join(' ').toLowerCase();",
        "row.searchIndex = searchParts.join(' ').toLowerCase();"
    )],

    ['守卫15 隐藏异常标记失效', guardDreamP1P2, src => src.replace(
        'if (hideOutliers && r.outlier) continue;',
        'if (r.outlier) continue;'
    )],

    ['守卫15 榜单导出按钮断开', guardDreamP1P2, src => src.replace(
        '<button class="sbc-btn" id="sbc-dream-export-csv" title="导出当前筛选与排序的全部结果">导出 CSV</button>',
        ''
    )],
    ['守卫16 磨砂增强令牌丢失', guardUiGlassPerf, src => src.replace('                --sbc-blur: blur(18px) saturate(1.32);\n', '')],
    ['守卫16 卡片逐卡模糊', guardUiGlassPerf, src => src.replace('        .sbc-card {\n            background: linear-gradient(180deg, rgba(30, 44, 64, 0.95)', '        .sbc-card {\n            backdrop-filter: blur(8px);\n            background: linear-gradient(180deg, rgba(30, 44, 64, 0.95)')],
    ['守卫16 reduce-motion 缺失', guardUiGlassPerf, src => src.replace('@media (prefers-reduced-motion: reduce) {\n            .sbc-btn,', '@media (min-width: 1px) {\n            .sbc-btn,')],
    ['守卫17 KPI 细线回流', guardKpiCardFinish, src => src.replace('        .sbc-hero-metrics .sbc-metric::before {\n            display: none !important;\n            content: none !important;\n        }', '')],
    ['守卫17 KPI 主题色接线断开', guardKpiCardFinish, src => src.split('style="--sbc-kpi-accent:var(--sbc-kpi-blue)"').join('style="border-color:var(--sbc-kpi-border-blue)"')],
    ['守卫17 活动KPI 氛围缺失', guardKpiCardFinish, src => src.replace('radial-gradient(120% 130% at 0% 0%, color-mix(in srgb, var(--sbc-kpi-accent, var(--sbc-kpi-blue)) 18%, transparent), transparent 62%)', 'none')],
    ['守卫18 Dock 未初始化', guardAnalysisHScroll, src => src.replace('        setupAnalysisHScroll();\n        renderAnalysisContent();', '        renderAnalysisContent();')],
    ['守卫18 原生滚动条退回细透明', guardAnalysisHScroll, src => src.replace('            scrollbar-width: auto;\n            scrollbar-color: auto;\n        }\n        .sbc-ap-table-wrap::-webkit-scrollbar', '            scrollbar-width: thin;\n            scrollbar-color: rgba(255, 255, 255, 0.15) transparent;\n        }\n        .sbc-ap-table-wrap::-webkit-scrollbar')],
    ['守卫18 Dock 节点丢失', guardAnalysisHScroll, src => src.replace('id="sbc-ap-hscroll-track"', 'id="sbc-ap-hscroll-track-x"')],
    ['守卫19 圆角令牌退回大圆角', guardRadiusScale, src => src.replace('            --sbc-radius: 4px;\n            --sbc-radius-lg: 6px;\n            --sbc-radius-xl: 8px;', '            --sbc-radius: 8px;\n            --sbc-radius-lg: 12px;\n            --sbc-radius-xl: 14px;')],
    ['守卫19 顶部KPI圆角回弹', guardRadiusScale, src => src.replace('            border: 1px solid color-mix(in srgb, var(--sbc-metric-accent, var(--sbc-accent)) 38%, transparent);\n            border-radius: 6px;', '            border: 1px solid color-mix(in srgb, var(--sbc-metric-accent, var(--sbc-accent)) 38%, transparent);\n            border-radius: 10px;')],
    ['守卫19 活动KPI圆角回弹', guardRadiusScale, src => src.replace('            border: 1px solid color-mix(in srgb, var(--sbc-kpi-accent, var(--sbc-kpi-blue)) 54%, transparent);\n            border-radius: 6px;', '            border: 1px solid color-mix(in srgb, var(--sbc-kpi-accent, var(--sbc-kpi-blue)) 54%, transparent);\n            border-radius: 12px;')],
];

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------
let failed = 0;
function report(name, problems) {
    if (!problems.length) { console.log('PASS  ' + name); return; }
    failed++;
    console.log('FAIL  ' + name);
    problems.forEach(p => console.log('        - ' + p));
}

console.log('— 真源码（期望全部通过）—');
[
    ['守卫1：\'use strict\' 是主 IIFE 第一条语句', guardStrictPrologue],
    ['守卫2：没有隐式全局赋值', guardImplicitGlobals],
    ['守卫3：没有给只读全局赋值', guardReadonlyAssign],
    ['守卫4：轻量版外部依赖清零（无 @require/@resource）', guardNoExternalDeps],
    ['守卫5：每个 @connect 都有实际用途', guardConnectsUsed],
    ['守卫6：直调 GM_xmlhttpRequest 只有 3 个白名单出口', guardSingleNetworkExit],
    ['守卫7：SSA —— 绝不自动确认/发送交易', guardNoAutoTrade],
    ['守卫8：版本号三处一致', guardVersionSync],
    ['守卫9：429 治理 + 重页面取号接线完整', guard429Wiring],
    ['守卫10：扫描器自检', guardScannerSelfCheck],
    ['守卫11：?gvraw=1 免注入（early return，init 之前）', guardGvRawSkip],
    ['守卫12：无内联事件属性 + 委托已接线（v1.27.1）', guardNoInlineHandlers],
    ['守卫13：GM 写入闸门 + 存储健康预检（v1.29.0）', guardGmWriteGate],
    ['守卫14：合卡追梦模型 + 卡牌回本修正 + CNY 手续费（v1.31.0）', guardDreamAndFeeModel],
    ['守卫15：合卡追梦 P1/P2（异常标记/搜索/离线回退/导出）', guardDreamP1P2],
    ['守卫16：界面玻璃质感与性能节制（v1.35.0）', guardUiGlassPerf],
    ['守卫17：KPI 卡片收尾（去细线 + 活动视图质感）（v1.35.1）', guardKpiCardFinish],
    ['守卫18：分析中心宽表横向滚动可见性（v1.35.2）', guardAnalysisHScroll],
    ['守卫19：圆角回调贴近 Steam 原生比例（v1.35.3）', guardRadiusScale],
].forEach(([name, fn]) => report(name, fn(SRC)));

console.log('');
console.log('— 变异验证（每条注入违规后必须变红）—');
MUTATIONS.forEach(([name, fn, mutate]) => {
    const mutated = mutate(SRC);
    if (mutated === SRC) {
        failed++;
        console.log('FAIL  ' + name + ' —— 注入点没找到（源码结构变了？同步更新变异样本）');
        return;
    }
    const problems = fn(mutated);
    if (!problems.length) {
        failed++;
        console.log('FAIL  ' + name + ' —— 注入违规后守卫仍然全绿，它是假探测器');
        return;
    }
    console.log('PASS  ' + name + ' 变红（' + problems[0].slice(0, 90) + '）');
});

console.log('');
if (failed) {
    console.error('静态守卫失败 ' + failed + ' 项');
    process.exit(1);
}
console.log('静态守卫全部通过（含 ' + MUTATIONS.length + ' 项变异验证）');
