// v1.23.1 回归（v1.26.0 轻量版改写）：中文 / 英文 / 拼音首字母三路搜索命中。
// 原实现靠 @resource 共享中文名索引给 SCE 整库的英文名补中文别名；
// 轻量版移除了整库与 @resource —— 搜索索引只来自当前徽章页，而 Steam 社区页
// 按用户语言渲染游戏名（中文用户看到的本来就是中文名），中文命中不再需要外部索引。
// 本回归守住：① 外部索引确实清零 ② searchName/getName/子串降级接线还在
//            ③ 宿主提供拼音库时三路命中 ④ 无拼音库时中文子串仍命中。
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'steam-badges-card-view.user.js');
const src = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');

let passed = 0, failed = 0;
function ok(cond, name) {
    if (cond) { passed++; console.log('  PASS ' + name); }
    else { failed++; console.log('  FAIL ' + name); }
}

console.log('\n[1] 接线断言（轻量版：外部中文索引清零，搜索接线保留）');
{
    const m = /^\/\/ @version\s+(\d+)\.(\d+)\.(\d+)/m.exec(src);
    const atLeast1231 = m && (Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3])) >= 12301;
    ok(!!atLeast1231, '版本号 ≥ 1.23.1（当前 ' + (m ? m[1] + '.' + m[2] + '.' + m[3] : '未知') + '）');
    ok(!/^\/\/\s*@resource\s+nameCnIndex/m.test(src), '共享中文索引 @resource 已随轻量版移除');
    ok(src.indexOf('GM_getResourceText') < 0, '不再读取 @resource 文本（GM_getResourceText 清零）');
    ok(src.indexOf('getName: function(item) { return item.searchName || item.name; }') >= 0,
        '拼音库按 searchName 匹配');
    ok(src.indexOf("var nameLower = (index[i].searchName || index[i].name || '').toLowerCase();") >= 0,
        '降级子串匹配同样支持中文别名');
    ok(src.indexOf("index[k].searchName = (zh && zh !== index[k].name) ? (index[k].name + ' ' + zh) : index[k].name;") >= 0,
        '索引构建时统一注入 searchName');
    ok(/_getNameCn:\s*function\s*\(\)\s*\{\s*return\s*'';\s*\}/.test(src),
        '_getNameCn 是安全空实现（不读资源、不抛异常）');
}

console.log('\n[2] 轻量索引：无外部别名时 searchName 回退页面名');
{
    // 抽出 searchName 注入循环，用空别名驱动（与线上 _getNameCn 恒 '' 等价）
    const start = src.indexOf('            for (var k = 0; k < index.length; k++) {');
    const end = src.indexOf('            // 按名称排序');
    ok(start > 0 && end > start, '找到 searchName 注入循环');
    const loop = src.slice(start, end);
    // 循环内部自带 var zh = ...，注入参数不能同名（否则 var zh = zh 自引用）
    const run = new Function('index', 'zhAlias', loop.replace('this._getNameCn(index[k].appId)', 'zhAlias'));
    const index = [{ appId: '3937550', name: '人中之龙8 无限财富' }];
    run(index, '');
    ok(index[0].searchName === '人中之龙8 无限财富', '无别名时 searchName = 页面名（中文页直接可搜）');
    const index2 = [{ appId: '10', name: 'Counter-Strike' }];
    run(index2, '反恐精英');
    ok(index2[0].searchName === 'Counter-Strike 反恐精英', '有别名时并入 searchName（宿主增强路径不回归）');
}

console.log('\n[3] 宿主拼音库：三路命中（中文 / 英文 / 拼音首字母）');
{
    const pySrc = fs.readFileSync(path.join(__dirname, '..', 'shared', 'test', '_pinyin_lib.js'), 'utf8').replace(/\r\n/g, '\n');
    global.window = global;
    delete global.SGLVPinyin;
    eval(pySrc);
    const lib = global.SGLVPinyin;
    // 轻量版索引只来自徽章页：中文用户的页面名本身就是中文
    const index = [
        { appId: '3937550', name: '人中之龙8 无限财富', searchName: '人中之龙8 无限财富' },
        { appId: '10', name: 'Counter-Strike', searchName: 'Counter-Strike' },
    ];
    const getName = item => item.searchName || item.name;
    ok(lib.searchByPinyin('人中之龙', index, { getName })[0].appId === '3937550', '中文 query 命中（页面名即中文）');
    ok(lib.searchByPinyin('Counter', index, { getName })[0].appId === '10', '英文 query 仍能命中');
    ok(lib.searchByPinyin('rzzl', index, { getName })[0].appId === '3937550', '拼音首字母 query 命中');

    // 无拼音库时的降级子串路径（轻量版默认形态）
    const q = '人中之龙';
    const hit = index.filter(it => it.searchName.toLowerCase().indexOf(q.toLowerCase()) >= 0);
    ok(hit.length === 1 && hit[0].appId === '3937550', '降级子串匹配无需外部索引即可命中中文');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);