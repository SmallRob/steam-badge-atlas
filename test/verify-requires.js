'use strict';
/**
 * verify-requires——外部依赖清零守卫 + 注入体拼装冒烟（v1.26.0 轻量版）
 *
 * 背景：线上报「userscript.html?name=…:518:5 Uncaught SyntaxError:
 *   Failed to execute 'appendChild' on 'Node': Unexpected token ';'」。
 * 这个报错不是页面运行时报的，而是 **Tampermonkey 把代码拼起来注入时编译失败**：
 * TM 的注入体 = 各 @require 响应体（按声明顺序）+ 主脚本，整个交给一个 <script> 标签。
 * 只要其中任何一个 @require 拿到的不是 JS（404 错误文本 / HTML 错误页 / 被截断），
 * 整份注入体就会在 appendChild 那一刻 SyntaxError，用户看到的就是「脚本完全不可用」。
 * 同类事故在 v1.25.2 / v1.25.3 复发两次（钉版 + SRI 都挡不住 TM 缓存坏响应）。
 *
 * v1.26.0 的根治方案：轻量版 **零外部依赖** —— 不 @require 任何代码、不 @resource
 * 任何资源，注入体永远只有主脚本自己。本守卫做两件事：
 *   1) 静态：头部不得出现任何 @require / @resource 元数据行（出现即红）
 *   2) 冒烟：按 TM 的拼装方式（此处 = 主脚本本身）整体 node --check，
 *      并打印「注入体行号 → 来源」对照表，线上报错给出 userscript.html:N 时可直接定位
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'steam-badges-card-view.user.js');
const src = fs.readFileSync(SCRIPT, 'utf8');

const requires = [];
const resources = [];
src.split('\n').forEach(line => {
    let m = line.match(/^\/\/\s*@require\s+(\S+)/);
    if (m) requires.push(m[1]);
    m = line.match(/^\/\/\s*@resource\s+(\S+)\s+(\S+)/);
    if (m) resources.push({ name: m[1], url: m[2] });
});

let failed = 0;
function fail(msg) { failed++; console.log('  FAIL  ' + msg); }
function pass(msg) { console.log('  PASS  ' + msg); }

// ---------- 1) 静态：外部依赖必须清零 ----------
console.log('— 轻量版外部依赖静态检查 —');
if (requires.length) {
    requires.forEach(url => fail('轻量版不得 @require 外部代码（注入体损坏面必须为 0）: ' + url));
} else {
    pass('@require 声明为 0（注入体不再拼入任何外部响应体）');
}
if (resources.length) {
    resources.forEach(r => fail('轻量版不得 @resource 预下载资源: ' + r.name + ' → ' + r.url));
} else {
    pass('@resource 声明为 0');
}

// ---------- 2) 复现 TM 注入体（轻量版 = 主脚本本身） ----------
console.log('\n— 注入体拼装（零依赖：注入体 = 主脚本）—');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-req-'));
function checkSyntax(label, code) {
    const f = path.join(tmp, label.replace(/[^\w.-]/g, '_') + '.js');
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status === 0) { pass('语法 OK: ' + label); return true; }
    const firstLine = String(r.stderr || '').split('\n').filter(Boolean).slice(0, 4).join(' | ');
    fail('语法错误: ' + label + ' → ' + firstLine);
    return false;
}

console.log('  注入体      1-…     ← 主脚本（线上 userscript.html:N 的行号 = 主脚本行号 N）');
console.log('  注入体共 ' + src.split('\n').length + ' 行 / ' + Buffer.byteLength(src) + ' B');
checkSyntax('injection-blob', src);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? '\n外部依赖检查失败（' + failed + ' 项）' : '\n外部依赖清零 + 注入体检查全部通过');
process.exit(failed ? 1 : 0);