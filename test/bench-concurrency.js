'use strict';
/**
 * 并发实测台（v1.25.0）
 *
 * 为什么要有它：本机连不上 steamcommunity（TCP reset），没法在真实 Steam 上量吞吐。
 * 那就把这台机器能确定的那一半量清楚 —— **并发到底影响多少**。
 * 用的是主脚本里那份真实的 concurrentPool（按标记切片求值，不是副本），
 * 只把「网络往返」换成可控的桩，于是同一份调度逻辑可以跑任意场景。
 *
 * 输出三列：
 *   墙钟耗时 —— 用户真正感知的「慢」
 *   峰值/秒  —— 任意 1s 窗口内最多发出几个请求，这决定会不会撞限流
 *   t18(s)   —— 累计第 18 个请求在第几秒发出，对照仓内实测天花板（见文末）
 *
 * 运行：node test/bench-concurrency.js
 */

const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'steam-badges-card-view.user.js'), 'utf8');
const BEGIN = '// --- concurrentPool: 智能并发池（滑动窗口 + 429 降并发 + 指数退避） ---';
const END = '    // ==SBC-PURE-BEGIN==';

function makePool() {
    const s = SRC.indexOf(BEGIN), e = SRC.indexOf(END);
    if (s < 0 || e < s) throw new Error('主脚本里找不到 concurrentPool 区块标记（被改名/挪走 = 实测台失效）');
    const CONFIG = {
        CONCURRENT_POOL_MAX_RETRY: 2,
        CONCURRENT_POOL_MIN_CONCURRENCY: 1,
        CONCURRENT_POOL_DECREASE_RATIO: 0.7,
        CONCURRENT_POOL_BACKOFF_1: 1000,
        CONCURRENT_POOL_BACKOFF_2: 2000,
    };
    const factory = new Function('CONFIG', 'delay', 'console',
        SRC.slice(s, e) + '\nreturn concurrentPool;');
    return factory(CONFIG, ms => new Promise(r => setTimeout(r, ms)), { log() {}, warn() {}, error() {} });
}

function makeTask(rtt, jitter) {
    return function () {
        const ms = rtt + (Math.random() * 2 - 1) * jitter;
        return new Promise(resolve => setTimeout(() => resolve('ok'), Math.max(1, ms)));
    };
}

async function run(pool, n, concurrency, rtt, jitter) {
    const launches = [];
    const tasks = [];
    for (let i = 0; i < n; i++) {
        tasks.push(function () { launches.push(Date.now()); return makeTask(rtt, jitter)(); });
    }
    const t0 = Date.now();
    await pool(tasks, concurrency);
    const wall = Date.now() - t0;

    const sorted = launches.slice().sort((a, b) => a - b);
    let peak = 0;
    for (let i = 0; i < sorted.length; i++) {
        let j = i;
        while (j < sorted.length && sorted[j] - sorted[i] <= 1000) j++;
        peak = Math.max(peak, j - i);
    }
    const t18 = sorted.length >= 18 ? (sorted[17] - t0) / 1000 : NaN;
    return { wall, peak, t18 };
}

function loadPure() {
    const s = SRC.indexOf('// ==SBC-PURE-BEGIN=='), e = SRC.indexOf('// ==SBC-PURE-END==');
    if (s < 0 || e < s) throw new Error('主脚本缺少 SBC-PURE 标记');
    return new Function(SRC.slice(s + '// ==SBC-PURE-BEGIN=='.length, e) + '\nreturn SBCPure;')();
}

/** 只跑池子（不带取号），用于对比裸并发 */
async function runPoolOnly(n, concurrency, launches) {
    const pool = makePool();
    const tasks = [];
    for (let i = 0; i < n; i++) {
        tasks.push(function () { launches.push(Date.now()); return makeTask(300, 100)(); });
    }
    await pool(tasks, concurrency);
}

(async () => {
    const rows = [
        ['单款游戏 ~11 请求', 11],
        ['全量扫描 20 款 ~220 请求', 220],
    ];
    const conc = [6, 12, 20, 40];

    for (const [label, n] of rows) {
        for (const [rttLabel, rtt, jitter] of [['RTT 150ms（好线路）', 150, 50], ['RTT 300ms（常见）', 300, 100]]) {
            console.log('\n■ ' + label + ' · ' + rttLabel);
            console.log('  并发   墙钟耗时     峰值/秒   t18(s)');
            for (const c of conc) {
                const pool = makePool();
                const r = await run(pool, n, c, rtt, jitter);
                console.log('  ' + String(c).padStart(4)
                    + '   ' + ((r.wall / 1000).toFixed(2) + 's').padStart(9)
                    + '   ' + String(r.peak).padStart(6)
                    + '   ' + (isNaN(r.t18) ? '-' : r.t18.toFixed(2)).padStart(6));
            }
        }
    }

    // ③ v1.25.1 的重页面取号限速：求购价抓的物品挂单页 HTML
    console.log('\n■ 求购价（重页面 HTML）：同一款游戏 ~9 张卡 · RTT 300ms');
    console.log('  方式                 墙钟耗时     峰值/秒');
    for (const [label, paced] of [['裸并发 3（旧）', false], ['取号限速（新）', true], ['裸并发 20（想都别想）', false]]) {
        const c = label.indexOf('20') >= 0 ? 20 : 3;
        const launches = [];
        const t0 = Date.now();
        if (!paced) {
            await runPoolOnly(9, c, launches);
        } else {
            const { sbcHeavyPageWaitMs } = loadPure();
            let lastAt = 0;
            const times = [];
            for (let i = 0; i < 9; i++) {
                // 串行取号（真实实现也是串行的）
                while (true) {
                    const now = Date.now();
                    const wait = sbcHeavyPageWaitMs(now, lastAt, times, 1100, 62000, 18);
                    if (wait <= 0) { lastAt = now; times.push(now); break; }
                    await new Promise(r => setTimeout(r, wait));
                }
                launches.push(Date.now());
                await new Promise(r => setTimeout(r, 300));
            }
        }
        const wall = Date.now() - t0;
        let peak = 0;
        const sorted = launches.slice().sort((a, b) => a - b);
        for (let i = 0; i < sorted.length; i++) {
            let j = i;
            while (j < sorted.length && sorted[j] - sorted[i] <= 1000) j++;
            peak = Math.max(peak, j - i);
        }
        console.log('  ' + label.padEnd(20) + ' ' + ((wall / 1000).toFixed(2) + 's').padStart(9)
            + '   ' + String(peak).padStart(6));
    }

    console.log('\n■ 对照：仓内实测天花板（steam-market-enhancer v1.4.8 的真实 429 事故复盘）');
    console.log('  62s 窗口内 ≤18 个请求、相邻 ≥1100ms → 约 0.29 请求/秒。');
    console.log('  上面每一档的「峰值/秒」都远超它 —— 差别只在于超 10 倍还是超 60 倍。');
})();
