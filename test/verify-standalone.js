'use strict';
/**
 * 独立开源仓库元数据守卫（test/verify-standalone.js）
 * 确保主脚本从独立仓库 Steam Badge Atlas 自更新、自包含运行，且许可证为 MITNC-1.0。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPO_URL = 'https://github.com/SmallRob/steam-badge-atlas';
const RAW_URL = 'https://raw.githubusercontent.com/SmallRob/steam-badge-atlas/main/steam-badges-card-view.user.js';

function validate(mainSrc, opts) {
    const o = opts || {};
    const headerMatch = mainSrc.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
    if (!headerMatch) throw new Error('缺少 UserScript 头部');
    const header = headerMatch[1];
    const values = (key) => {
        const re = new RegExp('^//\\s+@' + key + '\\s+(.+)$', 'gm');
        const out = [];
        let m;
        while ((m = re.exec(header))) out.push(m[1].trim());
        return out;
    };
    if (values('require').length || values('resource').length) {
        throw new Error('独立版不得声明 @require / @resource');
    }
    if (JSON.stringify(values('namespace')) !== JSON.stringify([REPO_URL])) {
        throw new Error('@namespace 未指向本仓库');
    }
    if (JSON.stringify(values('homepageURL')) !== JSON.stringify([REPO_URL])) {
        throw new Error('@homepageURL 未指向本仓库');
    }
    if (JSON.stringify(values('updateURL')) !== JSON.stringify([RAW_URL])
        || JSON.stringify(values('downloadURL')) !== JSON.stringify([RAW_URL])) {
        throw new Error('@updateURL / @downloadURL 未指向本仓库 raw 主脚本');
    }
    if (JSON.stringify(values('license')) !== JSON.stringify(['LicenseRef-MITNC-1.0'])) {
        throw new Error('@license 必须为 LicenseRef-MITNC-1.0');
    }
    for (const bad of ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'steam-namespace', 'github.com/SmallRob/steam-userscripts']) {
        if (mainSrc.includes(bad)) throw new Error('正文残留旧托管引用: ' + bad);
    }
    if (!o.skipFs) {
        const lic = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
        if (!lic.includes('MIT + NO CLAUDE License (MITNC-1.0)')
            || !lic.includes('Copyright (c) 2026 SmallRob')
            || !lic.includes('NO CLAUDE EXCLUSION')) {
            throw new Error('LICENSE 内容不符合 MITNC-1.0 约定');
        }
        for (const rel of ['icon.svg', 'ai-badge-insight-template.json', 'shared/test/_strip-code.js', 'shared/test/_implicit-globals.js', 'shared/test/_pinyin_lib.js']) {
            if (!fs.existsSync(path.join(ROOT, rel))) throw new Error('缺少随仓文件: ' + rel);
        }
        JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-badge-insight-template.json'), 'utf8'));
    }
    return true;
}

if (require.main === module) {
    const src = fs.readFileSync(path.join(ROOT, 'steam-badges-card-view.user.js'), 'utf8');
    validate(src);
    let n = 1;
    console.log('  PASS 主脚本元数据、零外部代码依赖与随仓文件校验通过');

    const mutations = [
        ['注入 @require 外部代码', (s) => s.replace('// ==/UserScript==', '// @require https://cdn.jsdelivr.net/gh/x/y.js\n// ==/UserScript==')],
        ['@license 改回纯 MIT', (s) => s.replace('// @license      LicenseRef-MITNC-1.0', '// @license      MIT')],
        ['@updateURL 改回第三方仓库', (s) => s.replace(RAW_URL, 'https://raw.githubusercontent.com/SmallRob/steam-userscripts/main/steam-badges-card-view.user.js')],
    ];
    for (const [name, fn] of mutations) {
        const mutated = fn(src);
        if (mutated === src) { console.error('  FAIL 变异未生效: ' + name); process.exit(1); }
        let caught = false;
        try { validate(mutated, { skipFs: true }); } catch (_) { caught = true; }
        if (!caught) { console.error('  FAIL 守卫漏检变异: ' + name); process.exit(1); }
        console.log('  PASS 变异自检「' + name + '」被拦下');
        n++;
    }
    console.log('独立仓库守卫全部通过（含 ' + (n - 1) + ' 项变异自检）');
}
