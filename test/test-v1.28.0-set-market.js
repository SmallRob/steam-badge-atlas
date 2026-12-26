'use strict';
/**
 * v1.28.0 全库套装行情守卫 —— 纯函数 + 静态接线 + 变异自检
 *
 * 口径：
 *   · set_data_v2 紧凑行的字段位置（normalSide/foilSide = [count, price, avg, std, quantity]）；
 *   · 升级成本按 ceil(level/10) 个徽章贪心买最便宜套装，已满级普通徽章排除；
 *   · 参考价只做「实时行情缺失」的兜底，不能替代实时价。
 *
 * 零外部依赖，直接 `node test/test-v1.28.0-set-market.js`。
 */

const fs = require('fs');
const path = require('path');

const SCRIPT_PATH = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const SRC = fs.readFileSync(SCRIPT_PATH, 'utf8');

let failures = 0;
function check(name, fn) {
    try {
        fn();
        console.log('PASS  ' + name);
    } catch (e) {
        failures++;
        console.log('FAIL  ' + name + ' —— ' + e.message);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}
function extractFn(src, name) {
    const i = src.indexOf('function ' + name + '(');
    assert(i !== -1, name + ' 定义缺失');
    const start = src.indexOf('{', i);
    let depth = 0;
    for (let j = start; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') {
            depth--;
            if (depth === 0) return src.slice(i, j + 1);
        }
    }
    throw new Error(name + ' 大括号未闭合');
}
function stripComments(code) {
    return code
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

// ------------------------------------------------------------
// 1) 纯函数：set_data_v2 紧凑行解析
// ------------------------------------------------------------
function buildParser() {
    return new Function(extractFn(SRC, 'sbcSetMarketParseV2') + '\nreturn sbcSetMarketParseV2;')();
}

check('纯函数：set_data_v2 紧凑行按真实字段位置解析', () => {
    const parse = buildParser();
    // 取自真实数据（Crown Trick）：6 张卡，普通 [5, $0.48, $0.08, $0.01, 423]
    const doc = {
        rows: [[1000010, 'Crown Trick', 6, 1601423758, 0, 21, 7, 31, 5, 4, 5,
            [5, 48, 8, 1, 423], [5, 421, 70, 61, 49]]]
    };
    const rows = parse(doc);
    assert(rows.length === 1, '行数不对');
    const r = rows[0];
    assert(r.appid === '1000010', 'appid 不对');
    assert(r.cards === 6 && r.discount === 21 && r.bprice === 7, '基础字段不对');
    assert(r.normal.price === 48 && r.normal.avg === 8 && r.normal.quantity === 423, '普通套字段不对');
    assert(r.foil.price === 421 && r.foil.avg === 70, '闪卡套字段不对');
    assert(r.qtyAvg === 71, 'qtyAvg 应为 ceil(423/6)=71，实际=' + r.qtyAvg);
    assert(Math.abs(r.boosterEff - (8 - 7) / 8) < 1e-9, '补充包折扣公式不对');
});

// ------------------------------------------------------------
// 2) 纯函数：升级成本贪心（排除已满级、不把半级算进去）
// ------------------------------------------------------------
function buildLevelPlan() {
    const rows = [];
    for (let i = 1; i <= 12; i++) rows.push({ appid: String(i), normal: { price: i * 100 } });
    const prelude = `
        var CONFIG = { GAME_BADGE_MAX_LEVEL: 5 };
        var allBadges = [{ appId: '1', level: 5, isFoil: false }];
        var setMarketState = { rows: ${JSON.stringify(rows)} };
    `;
    const src = prelude + '\n' + extractFn(SRC, 'sbcSetMarketMaxedAppids') + '\n' +
        extractFn(SRC, 'sbcSetMarketLevelPlan') + '\nreturn sbcSetMarketLevelPlan;';
    return new Function(src)();
}

check('纯函数：升级成本排除已满级徽章，且按 ceil(level/10) 计数', () => {
    const plan = buildLevelPlan()(0, 10);
    // 已满级 appid=1（$1）被排除；Lv1~10 各需 1 个徽章，取 $2..$11
    assert(plan.lastLevel === 10, 'lastLevel 实际=' + plan.lastLevel);
    assert(plan.badges === 10, 'badges 实际=' + plan.badges);
    assert(plan.totalCost === 6500, 'totalCost 实际=' + plan.totalCost + '（期望 6500）');
});

check('纯函数：套装不足时停在上一级，不把半级成本算进总额', () => {
    const plan = buildLevelPlan()(0, 11);
    // 非满级套装只有 11 个（appid 2..12），Lv1..10 用掉 10 个；Lv11 需要 2 个但只剩 1 个
    assert(plan.lastLevel === 10, 'lastLevel 实际=' + plan.lastLevel);
    assert(plan.badges === 10, 'badges 实际=' + plan.badges);
    assert(plan.totalCost === 6500, 'totalCost 实际=' + plan.totalCost);
});

// ------------------------------------------------------------
// 3) 静态接线
// ------------------------------------------------------------
function problems(src) {
    const out = [];
    if (!src.includes('@connect      cdn.steam.tools')) out.push('缺少 @connect cdn.steam.tools');
    if (!/case\s+'sets':\s*renderSetMarket\(content\)/.test(src)) out.push('分析中心未接「套装行情」Tab');
    const render = extractFn(src, 'renderSetMarket');
    if (!render.includes('sbcSetMarketRows')) out.push('套装表未走筛选/排序');
    if (!render.includes('sbcSetMarketLevelPlan')) out.push('缺少升级成本估算');
    const load = extractFn(src, 'loadSetMarket');
    if (!load.includes("IDB.get('setMarket'")) out.push('套装数据未读 IndexedDB 缓存');
    if (!load.includes("IDB.set('setMarket'")) out.push('套装数据未写 IndexedDB 缓存');
    if (!load.includes('SET_MARKET_TTL')) out.push('套装缓存未设 TTL');
    const badge = extractFn(src, '_updateCardPriceBadge');
    if (!badge.includes('setMarketState.byAppid')) out.push('实时行情缺失时未用套装快照兜底');
    if (!badge.includes('sbc-card-market-badge--ref')) out.push('参考价角标未加区分类');
    const stale = extractFn(src, 'notifyStaleFallback');
    if (!stale.includes('loadSetMarket(false)')) out.push('行情源熔断时未触发套装快照');
    if (!/DB_VERSION\s*=\s*2/.test(src)) out.push('IDB 版本未升到 2（新增 setMarket store）');
    if (!/STORES\s*=\s*\[[^\]]*'setMarket'/.test(src)) out.push('STORES 缺少 setMarket');
    const fetchJson = extractFn(src, 'sbcSetMarketFetchJson');
    if (!fetchJson.includes('gmFetchText(')) out.push('套装请求未走统一出口 gmFetchText');
    return out;
}

check('接线：套装行情、缓存、参考价兜底完整', () => {
    const p = problems(SRC);
    assert(p.length === 0, p.join('；'));
});

// ------------------------------------------------------------
// 4) 变异自检
// ------------------------------------------------------------
check('变异自检：去掉「套装行情」Tab 分发 → 守卫变红', () => {
    const mutated = SRC.replace("case 'sets': renderSetMarket(content); break;", "case 'sets': break;");
    assert(mutated !== SRC, '变异未生效');
    assert(problems(mutated).length > 0, '变异后守卫仍全绿');
});

check('变异自检：去掉参考价兜底 → 守卫变红', () => {
    const mutated = SRC.replace('var ref = setMarketState.byAppid[String(appId)];', 'var ref = null;');
    assert(mutated !== SRC, '变异未生效');
    assert(problems(mutated).length > 0, '变异后守卫仍全绿');
});

console.log('\n' + (failures ? ('FAILED ' + failures) : 'ALL PASS'));
process.exit(failures ? 1 : 0);
