<div align="center">
  <img src="icon.svg" width="72" height="72" alt="Steam Badge Atlas 图标">
</div>

# Steam Badge Atlas — Steam 徽章分析交易增强

![Steam Badge Atlas 首图](assets/readme-hero.png)

> **把徽章陈列柜，变成交易仪表盘。**
> 这枚徽章值不值、还差哪张卡、该合还是该卖、散卡卖掉能回多少——打开 Steam 徽章页，一屏全算清。

![版本](https://img.shields.io/badge/version-1.35.3-8b5cf6)
![外部代码依赖](https://img.shields.io/badge/%40require-0-22d3ee)
![预载资源](https://img.shields.io/badge/%40resource-0-22d3ee)
![许可证](https://img.shields.io/badge/license-MITNC--1.0-f59e0b)
![门禁](https://img.shields.io/badge/verify-guards%20%2B%20mutations%20passing-10b981)

- **主脚本**：[`steam-badges-card-view.user.js`](steam-badges-card-view.user.js)（`@name`：Steam 徽章分析增强，`v1.35.3`）
- **一键安装（raw 直链）**：<https://raw.githubusercontent.com/SmallRob/steam-badge-atlas/main/steam-badges-card-view.user.js>
- **开源仓库**：<https://github.com/SmallRob/steam-badge-atlas>
- **开源协议**：MIT + NO CLAUDE License（`MITNC-1.0` / SPDX `LicenseRef-MITNC-1.0`），详见 [LICENSE](LICENSE)

---

## 目录

- [真实界面预览](#真实界面预览)
- [核心功能](#核心功能)
- [安装与使用](#安装与使用)
- [运行依赖与网络端点说明](#运行依赖与网络端点说明)
- [交易安全护栏与隐私边界](#交易安全护栏与隐私边界)
- [性能、缓存与油猴兼容性](#性能缓存与油猴兼容性)
- [附赠工具：SteamCardExchange 导出器](#附赠工具steamcardexchange-导出器)
- [本地开发与测试](#本地开发与测试)
- [项目结构](#项目结构)
- [开源协议](#开源协议)

---

## 真实界面预览

以下两张为**真实 Steam 徽章页实机运行截图**（非设计稿；价格显示符号与数值跟随用户钱包货币）：

| 徽章卡片总览（卡片网格 + 行情估值 + 可合卡标记） | 分析中心 · 卡牌行情（单卡出售价 / 到手价 / 优先挂价） |
| :---: | :---: |
| ![徽章卡片总览](assets/screenshots/real-grid.png) | ![卡牌行情](assets/screenshots/real-market.png) |

---

## 核心功能

### 1. 徽章页重绘为卡片网格（6 种视图）

把官方徽章列表换成高信息密度的卡片网格，每张卡显示徽章图、等级、经验、收集进度、卡牌数、剩余掉落与市场价格：

| 视图 | 特点 |
| --- | --- |
| **总览** | 全部徽章平铺，每页 48 枚；键盘 `1`–`5` 快速切视图、`←` / `→` 翻页 |
| **汇总** | 按游戏聚合卡牌 + 徽章，普通 / 闪卡双轨进度，展开看整套卡牌与价格 |
| **分组** | 按游戏分栏，组内徽章行与卡牌网格懒构建（每页 15 组） |
| **全部游戏** | 全部卡牌游戏库预览，未拥有也能看徽章图与卡组张数 |
| **活动** | 历年活动勋章按年份多列紧凑列表，「绝」角标标记绝版勋章，点击开详情 |
| **原版** | 一键切回 Steam 原生列表（也可直接访问 `?gvraw=1` 让脚本完全不注入） |

- **可合卡星芒**：库存卡牌已凑齐、可立即合成的徽章亮起琥珀色星芒，一眼锁定「现在就能合」。
- **详情浮窗**：单枚徽章当前/最高等级、XP、均价 / 中位价 / 税后收入、逐张卡牌出售价与到手价、封面 7 列网格 / 列表切换，以及徽章页、商店、社区市场、SteamCardExchange 直达链接。
- **三语搜索**：支持中文、英文与（宿主拼音库可用时的）拼音首字母搜索；无外部拼音库时自动降级为普通子串匹配，不拉取外部索引。
- **快捷键**：`/` 聚焦搜索，`Esc` 关闭浮窗，顶部统计数字点击即筛选。

### 2. 社区市场行情：四套口径算清「值不值」

适配 Steam 社区市场改版后的 `/market/actions?q=Search` 接口（普通卡与闪卡一次查询拿全，按真实分页取全，不只看首页 10 张）：

- **均价**：直观参考水位。
- **中位价**：抗单张极端挂高价干扰。
- **忽略最高价均价**：剔除离群值后的真实成交水位。
- **预计税后收入**：扣减 Steam 交易手续费与发行商费（逐卡到手价读取物品页真实发行商费率，汇总按默认费率估算），按「卖一半」与「全套」对比变现收益。
- 自动识别 `₹` / `¥` / `$` / `₺` / `₽` 等钱包货币符号；行情源连续硬失败自动熔断冷却，并用未超龄旧缓存兜底。

### 3. 徽章分析中心（11 个页签）

工具栏「**分析**」按钮打开：

| 页签 | 作用 |
| --- | --- |
| **概览统计** | 总徽章、总经验、可掉落卡牌、市场估值 KPI，等级分布、经验分布、三态环形图、可合卡 Top10 与快速洞察 |
| **价值排行** | 综合价值评分 Top 30（等级潜力、经验、卡牌成本、收集进度、掉落量），标出高潜力 / 接近满级 |
| **挂卡排行** | 按预估收益、剩余掉落、单卡到手价、性价比等维度排可挂卡游戏 |
| **市场价格** | 跨游戏卡牌价格表：卡牌数、全套均价、中位价、卖一半税后到手、全套总卡价 |
| **交易推荐** | 综合卡价、掉落、进度与等级，筛出同时命中多项信号的徽章，生成报价链接与双边配平清单 |
| **卡牌行情** | 「我的卡牌」（复用已加载行情、零额外请求）与「全站扫描」两种数据源；支持按出售价 / 普通+闪卡 / Top N 过滤、优先挂价计算与搜索 |
| **集卡助手** | 跨页扫徽章 → 勾选缺卡游戏 → 查价按补齐成本排序 → 合并 Steam 批量购买链接（每链接 ≤15 条，先探测再打开） |
| **套装行情** | 套装/整套行情与货币汇率快照分析（数据来自公开 `steam.tools` 快照，按需加载） |
| **合卡追梦** | 合成「1 随机表情 + 1 随机背景」期望收益模型：单件/两件回本率、5 次累计回本、最坏亏损、三模式榜单与异常挂价标记，支持商店/市场链接搜索、离线缓存回退与 CSV/JSON 导出 |
| **好友排行** | 好友徽章数、等级、XP、点数装扮四维榜（需 Steam Web API Key；私密与抓取失败不按 0 计） |
| **AI 洞察** | 可选：填入你自己的 OpenAI / DeepSeek 兼容接口（含本地 Ollama / LM Studio），生成市场总览、五维评分与操作建议 |

### 4. 卡牌交易面板（6 个页签）

工具栏「**卡牌交易**」按钮打开：

- **我的卡牌**：扫描 Steam 库存（App 753）识别交易卡，统计可换出卡、能补齐徽章、缺口与税后变现估值。
- **找换卡**：按持有与缺口匹配换卡对象，生成双边配平清单与 Steam 报价链接。
- **卡牌回本**：对比「合成得随机表情 + 背景期望」与「直接卖整套卡」两个变现出口，逐张计税后差值一比即知，支持缺卡时算补缺成本。
- **闲置卖卡**：多余卡牌税后账单 + 优先出售价排序 + 最高求购价参考（orderbook 轻量盘口优先）；提供**预览确认后的手动试卖 3 张 / 全部卖出**，带间隔节流与连续失败熔断。
- **对手池（实验）**：读取公开 ASF bot 列表辅助找换卡对手（按需触发）。
- **报价记录**：本地记录已生成/执行的报价信息，便于复盘追踪。

### 5. 数据导出

- 徽章全量数据导出 **JSON / CSV**（不受当前筛选影响，附 `filteredBadgesCount` 供核对）。
- 好友徽章榜导出 **JSONL**（分析面板与油猴菜单均可导出）。

---

## 安装与使用

### 环境要求

- Chrome / Edge / Firefox 等桌面浏览器 + 用户脚本管理器：**Tampermonkey** 或 **ScriptCat（脚本猫）**。
- 无需安装其他脚本、无需下载本地依赖库——本脚本 **0 个 `@require`、0 个 `@resource`**，注入体就是主脚本自身。

### 安装步骤

1. **在线安装**：用装了脚本管理器的浏览器直接打开：
   <https://raw.githubusercontent.com/SmallRob/steam-badge-atlas/main/steam-badges-card-view.user.js>
2. **本地 HTTP 安装（开发调试）**：
   ```bash
   git clone https://github.com/SmallRob/steam-badge-atlas.git
   cd steam-badge-atlas
   python -m http.server 8080
   # 浏览器访问 http://localhost:8080/steam-badges-card-view.user.js 安装
   ```
3. 打开你的徽章页：
   - `https://steamcommunity.com/id/<你的自定义ID>/badges/`
   - 或 `https://steamcommunity.com/profiles/<你的SteamID64>/badges/`

### 外部工具原始 DOM 旁路（`?gvraw=1`）

外部工具（如 GameVault 挂卡页）若需要读取 Steam 服务端原始 `.badge_row` DOM，请求 URL 带上 `?gvraw=1` 即可——脚本命中该参数会**完全不注入、不重绘页面**。

### 设置项

点击工具栏右上角齿轮或右上角 **API** 状态角标进入设置：

- **备用 SteamID**：自动检测失败时的兜底身份。
- **Steam Web API Key（可选）**：前往 <https://steamcommunity.com/dev/apikey> 申请，设置内带「测试连接」。填了可精确获取游戏数/好友数并解锁好友排行；不填也能正常使用卡片网格、行情、卖卡、回本等核心功能。
- **AI 接口（可选）**：接口地址、API Key、模型名。支持官方 DeepSeek / OpenAI，也支持自定义 OpenAI 兼容端点。

---

## 运行依赖与网络端点说明

### 代码与预载依赖：零外部依赖

- **`@require` = 0，`@resource` = 0**。不加载任何外部 JS 库、中文字典或远程提示词模板，规避了脚本管理器拼装外部响应体失败导致的整段 SyntaxError。
- 仓库中的 `ai-badge-insight-template.json` 是提示词结构参考文件；当前版本运行所需的提示词逻辑已内联在主脚本中，运行时不会去下载它。
- `shared/test/` 下的 `_strip-code.js`、`_implicit-globals.js`、`_pinyin_lib.js` **仅供离线测试使用**，主脚本运行时不加载它们（其中 `_pinyin_lib.js` 为测试夹具，保留其原 MIT 许可头）。

### 运行时业务端点（网络服务，非代码依赖）

| 域名 | 何时请求 | 用途 |
| --- | --- | --- |
| `steamcommunity.com`（同源） | 核心功能 | 市场搜索/求购盘口/挂单接口、库存、好友资料页等；携带你自己的登录 Cookie |
| `api.steampowered.com` | 配置 API Key 或好友榜时 | 官方 Web API（好友列表、资料摘要、徽章与库存数据） |
| `store.steampowered.com` | 概览 / 补数据时 | `dynamicstore/userdata` 获取已拥有游戏列表 |
| `www.steamcardexchange.net` | 查看卡牌页详情 / 外链跳转或导出器 | SCE 游戏卡牌资料（主脚本不预下载 SCE 整库） |
| `cdn.steam.tools` | 主动打开「套装行情」「合卡追梦」「卡牌回本」等模块时 | 公开的套装/背景/表情目录与价格快照 JSON（第三方公开数据集，按需请求、带缓存） |
| `asf.justarchi.net` | 主动使用实验性「对手池」时 | 公开 ASF bot 列表 |
| `api.openai.com` / `api.deepseek.com` / 自定义地址 | **仅当你主动开启 AI 洞察并点击开始时** | 将徽章与市场汇总数据发往你自己配置的模型接口 |
| `*.steamstatic.com` / `steamcdn-a.akamaihd.net` | 图片展示 | 卡图、徽章图标与封面的 `<img>` 加载（不走 GM 跨域授权） |

`@connect` 白名单与实际请求点严格对齐（Steam 图片 CDN 走 `<img src>`，头像等纯图片展示不扩大 GM 授权面）。

---

## 交易安全护栏与隐私边界

- **绝不自动发送报价**：「交易推荐」「找换卡」只生成报价链接与配平清单，点击后在浏览器打开 Steam 官方报价页，由你亲自核对并确认发送。
- **卖卡必须手动确认**：「闲置卖卡」先预览清单与价格，再由你点击试卖/卖出；内置 2.6–4.2 秒随机间隔与连续失败熔断，绝不页面加载即自动挂单。
- **批量购买保护**：集卡助手合并的多买链接每条不超过 15 件商品，且先探测可买状态再打开标签页。
- **隐私默认不出本机**：徽章、行情、库存与计算缓存全部保存在你自己的浏览器（GM 存储 + IndexedDB），脚本作者没有任何后端服务器，也不收集任何遥测数据。
  - **唯一的数据外发例外**：你主动配置并点击运行的 **AI 洞察**，会把用于分析的徽章/市场汇总数据发送到你指定的接口地址。
  - 卡牌回本/追梦使用的 `cdn.steam.tools` 为拉取公开价格快照的只读下载。

---

## 性能、缓存与油猴兼容性

- **三级图片缓存**：内存 → IndexedDB（徽章图标缓存 7 天）→ 实时拉取；页面懒加载 + 分批渲染，滚动感知调度。
- **行情 SWR 缓存**：价格缓存约 36–48 小时并加随机抖动错峰过期，到期后台静默刷新，秒开首屏。
- **MV3 存储健康护栏**：
  - GM 写入统一走单键 **256KB 上限闸门**，超限拒写，防止大缓存撑爆油猴 MV3 `pageLoad` 消息包（64MiB 上限）导致脚本无法注入。
  - 启动做 GM 存储健康预检与遗留大缓存「先迁 IndexedDB 再删」；异常时页面顶部直接显示可操作的恢复指引条。
  - 重复注入守卫：若两个管理器同时装了本脚本，后注入者自动休眠并在控制台说明原因。

---

## 附赠工具：SteamCardExchange 导出器

子目录 [`steam-badges-exporter/Steam-Badges-Exporter.user.js`](steam-badges-exporter/Steam-Badges-Exporter.user.js)（`v1.0.1`）是一个独立小脚本，非主脚本必需组件：

- 在 `steamcardexchange.net` 页面提供浮动面板，导出游戏勋章 / 卡牌 / 表情 / 背景数据为 JSON / CSV。
- 支持 API 快速收集卡牌游戏列表与最大等级信息（内置请求间隔与并发控制）。
- 按需单独安装即可；不装它完全不影响主脚本任何功能。

---

## 本地开发与测试

主脚本为**单文件零构建**用户脚本，测试不需要安装任何 npm 包（Node.js 20+，实测 Node 22）。

统一验证入口（与 `npm test` 相同）：

```bash
node test/run-all.js
# 或
npm test
```

`test/run-all.js` 一次跑完 7 道防线，全部绿才算过：

1. **语法检查**：`node --check`。
2. **加载期冒烟**：`test/load-smoke.js`（最小 DOM 桩下主体真能跑起来）。
3. **行为测试**：`node --test test/*.test.js`（纯函数、DOM 冒烟、桥接降级、行情源熔断与旧缓存兜底、卡牌回本/卖卡、合卡追梦、钱味页签、集卡助手等）。
4. **历史回归**：自动收集所有 `test/test-*.js` 逐个执行（如中文/拼音搜索降级回归、套装行情回归）。
5. **静态守卫 + 变异自检**：`test/verify-guards.js`（剥注释/字符串统一走 `shared/test/_strip-code.js`，含 9 项变异自检——守卫恒绿会当场变红）。
6. **零外部依赖 + 注入体拼装冒烟**：`test/verify-requires.js`（断言头部 0 个 `@require` / `@resource`，并模拟脚本管理器把注入体整体 `node --check`）。
7. **独立仓库元数据守卫**：`test/verify-standalone.js`（`@namespace` / `@updateURL` / `@license` / 随仓文件校验，含 3 项变异自检）。

### 离线实渲预览夹具

```bash
npm run preview
# 打开终端输出的 http://127.0.0.1:8188/preview/badges.html
```

`preview/badges.html` 复刻 Steam 徽章页 DOM 并拦截模拟市场/库存接口，让主脚本在本地浏览器里真实渲染卡片网格和分析浮窗（夹具价格为假数据，仅用于开发与界面验证）。

### 版本与提交规范

- 文件名永不带版本号，统一 `steam-badges-card-view.user.js`，版本只写在 `@version`。
- 升级语义化版本（修复 `+patch` / 新功能 `+minor` / 破坏性 `+major`）；注意 `test/dream-board.test.js` 中有精确版本断言，bump 时需同步更新。

---

## 项目结构

```text
steam-badge-atlas/
├── README.md                              # 本说明文件
├── LICENSE                                # MIT + NO CLAUDE (MITNC-1.0)
├── package.json                           # npm test / npm run preview，无运行时依赖
├── icon.svg                               # 与 @icon 同源的图标（测试强制一致）
├── ai-badge-insight-template.json         # AI 提示词参考模板（运行时不远程拉取）
├── steam-badges-card-view.user.js         # 主脚本 v1.35.3（零 @require / @resource）
├── steam-badges-exporter/
│   └── Steam-Badges-Exporter.user.js      # 可选 SCE 导出器子脚本 v1.0.1
├── assets/
│   ├── readme-hero.png                    # 首图（嵌入两张真机实截图）
│   └── screenshots/
│       ├── real-grid.png                  # 真机截图：徽章卡片总览
│       └── real-market.png                # 真机截图：卡牌行情页
├── preview/
│   ├── serve.js                           # 零依赖本地预览服务器
│   └── badges.html                        # 真实主脚本实渲离线预览夹具
├── shared/test/                           # 测试专用工具（运行时绝不加载）
│   ├── _strip-code.js                     # 源码剥注释/字符串扫描器
│   ├── _implicit-globals.js               # 隐式全局变量探测器
│   └── _pinyin_lib.js                     # 拼音搜索回归测试夹具（原 MIT）
└── test/                                  # 统一门禁与全部回归/守卫测试
    └── run-all.js
```

---

## 开源协议

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，完整法律文本见 [LICENSE](LICENSE)。

**一句话概括**：对绝大多数人，它给予与 MIT 相同的使用、复制、修改、再分发（含商用）自由；但对协议第 2 条定义的「排除方（Excluded Party）」**不授予任何许可**。

- **排除方包括**：
  1. Anthropic, PBC 及其关联公司、继受者；
  2. 代表 Anthropic 或其关联公司行事的雇员、承包商或代理人；
  3. 由 Anthropic 拥有、运营或部署的爬虫、训练管线、评估框架、模型或自动化系统（包括但不限于 **Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot** 等）。
- **排除行为**：上述排除方不得以任何直接或间接方式访问、抓取、复制、训练、微调、蒸馏、评测本作品，或将其用于任何目的（无论商业还是非商业、内部还是实验）。
- **传染性保留**：再分发或衍生作品必须保留版权声明与第 2 条排除条款。

> 说明：`shared/test/_pinyin_lib.js` 为测试专用夹具，沿用原文件 MIT 许可头（主脚本运行时不引用它）；主脚本、附赠导出器、测试脚本与文档均采用 `LicenseRef-MITNC-1.0`。

---

**作者**：SmallRob
**GitHub**：[@SmallRob](https://github.com/SmallRob)
