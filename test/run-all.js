'use strict';
/**
 * steam-badges-card-view — 统一验证入口（v1.25.0）
 *
 * 一条命令跑完「改完代码到底还行不行」的全部检查，避免散落的 test-*.js 变成
 * 「写在文档里、其实没人跑」的防护（AGENTS.md 明确要求：不进入统一入口的测试等于没有防护）。
 *
 *   1) 语法：node --check（严格模式下非法语法会在这里当场炸，不用等线上）
 *   2) 行为：node --test test/*.test.js（纯函数层 / DOM 冒烟 / 桥接自救 / 好友库存）
 *   3) 静态守卫：test/verify-guards.js（含 9 项变异自检）
 *
 * 运行：node test/run-all.js
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'steam-badges-card-view.user.js');

const steps = [];
function run(name, cmd, args) {
    process.stdout.write('\n▶ ' + name + '\n');
    const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
    const ok = r.status === 0;
    steps.push({ name, ok });
    return ok;
}

if (!fs.existsSync(SCRIPT)) {
    console.error('找不到主脚本：' + SCRIPT);
    process.exit(1);
}

run('语法检查（node --check）', process.execPath, ['--check', SCRIPT]);
// 加载期冒烟：node --check 只证明「能解析」，证明不了「主体真能跑起来」。
// 线上「控制台报错不可用」先在这里分流：解析失败 / 加载期抛异常 / 只是某个交互路径炸。
run('加载期冒烟（load-smoke）', process.execPath, [path.join('test', 'load-smoke.js')]);
run('行为测试（node --test）', process.execPath, ['--test', ...fs.readdirSync(path.join(ROOT, 'test'))
    .filter(f => /\.test\.js$/.test(f))
    .map(f => path.join('test', f))]);

// 历史回归脚本（`test-*.js` 老命名，自带 pass/fail 与退出码）。
// ★ 必须收进这里：散落在目录里、没人跑的历史回归等于没有回归 ——
//   v1.25.0 审核时发现 test-cn-search-v1231.js 里写死了 `@version 1.23.1`，
//   从 v1.24.0 起就一直是红的，但没人知道。
fs.readdirSync(path.join(ROOT, 'test'))
    .filter(f => /^test-[^.]*\.js$/.test(f))
    .forEach(f => run('历史回归：' + f, process.execPath, [path.join('test', f)]));
run('静态守卫 + 变异自检', process.execPath, [path.join('test', 'verify-guards.js')]);
// 外部依赖清零守卫 + 注入体拼装冒烟（v1.26.0 轻量版）：
// TM 注入体 = 各 @require 响应体 + 主脚本；历史上任何一个 @require 拿到坏响应，
// 整份注入体在 appendChild 时 SyntaxError —— 线上「userscript.html:N 报错不可用」就是这个形态。
// 轻量版把外部依赖面降为 0：这里断言头部无任何 @require/@resource，并复现拼装做整体语法冒烟。
run('外部依赖 + 注入体（verify-requires）', process.execPath, [path.join('test', 'verify-requires.js')]);
run('独立仓库元数据守卫（verify-standalone）', process.execPath, [path.join('test', 'verify-standalone.js')]);

const bad = steps.filter(s => !s.ok);
console.log('\n' + '='.repeat(52));
steps.forEach(s => console.log((s.ok ? 'PASS  ' : 'FAIL  ') + s.name));
console.log('='.repeat(52));
if (bad.length) {
    console.error(bad.length + ' 项验证失败：' + bad.map(s => s.name).join(' / '));
    process.exit(1);
}
console.log('全部通过（' + steps.length + '/' + steps.length + '）');
