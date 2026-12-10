# AGENTS.md — dsh-stock-pet

> 这份文件同时面向**人**和**AI 接手者**：写清项目定位、不可违反的约束、目录分工与当前进度。
> 新接手请**先读 [docs/05-handoff.md](docs/05-handoff.md)**（一分钟现状 + 下一步 + 未决项），
> 再看 [docs/01-implementation-plan.md](docs/01-implementation-plan.md)（主方案）。

## 这是什么

DSH（DeepSeekRuntime）娱乐向插件：侧栏三市场（美股 / A股 / 港股）实时行情 +
让 dsh-pet 的宠物做模拟炒股并实时结算盈亏。当前状态 **M0–M6.5 全部落地，0.1.0 可发布**。

- M1 行情（docs/06）：标的归一化 + 东财主 / 腾讯备 / 新浪三 + 降级链 + 三市场时段 + 五种落点
- M2 撮合与账本（docs/09、docs/10）：三档 × 三市场撮合 / 带 prevHash 的哈希账本 / 盈亏 / 出入金
- M3 决策（docs/12）：intent 契约 + 8 条确定性护栏 + 7 个零 token 预设策略
- M3.5 AI 决策（docs/13）：四种方式，**默认 off、前三档不存 key**
- M4 触发与表演（docs/14、docs/15、docs/16、docs/17）：触发层 / 止盈止损 / 宠物说台词点动画 /
  右键菜单三项 / 再平衡与分批止盈 / 「说一句就下单」
- M5 回测（docs/18、docs/19）：历史日线喂**同一个撮合器** → 净值曲线 + 六个指标；零 token、不写盘
- M6 / M6.5（docs/21、docs/22）：热门榜（成交额榜）+ 标的搜索 + 「说一句查行情」

> ⚠️ **纯娱乐插件，没有任何真实交易功能**：不接券商 / 交易所 / 支付渠道，不能下真实委托，
> 不碰真实资金。所有买卖与盈亏只是插件内 JSON 账本里的虚拟数字。
> 这是产品定位而非可裁剪功能项（docs/01 §0、docs/04 ADR-008）。

## 硬约束（违反就白干）

1. **行情必须在 host 侧抓**。东财 / 腾讯 / 新浪都不返回 Access-Control-Allow-Origin，
   webview 里直接 fetch 必被浏览器拦。
2. **不改 dsh-pet 源码**。只通过它已暴露的 HTTP 路由 / petApi7340 驱动，并做能力探测 + 降级。
3. **LLM 只产出 intent JSON**，撮合、费用、记账全是确定性代码。
4. **任何路径不写死**，一律走 `$DSH_HOME` 语义（代码里只有 `lib/paths.js` 拼路径）。
5. **纯娱乐、零真实交易**（ADR-008）：不接券商 / 交易所 / 支付渠道，不存交易账号密码或
   交易类 key，不发起真实委托，不代管真实资金。UI 默认常驻「模拟盘 · 不构成投资建议」
   （设置项 `showDisclaimer` 可关，默认 true），包 description 与文档侧定位说明不可删。
   任何「顺手挂个真实接口」的提议一律驳回。
6. 网络失败只降级、不抛异常，绝不因为行情挂了拖垮会话。
7. **运行边界**：出网只打三家行情源 + 用户自选的 LLM provider；不加 npm 依赖、不写用户其他目录、
   不自动烧 token（细则见下节）。
8. **HTTP 路由必须有来源闸门**（docs/23）：`/dsh-stock-pet/*` 里全是读写接口。
   注册时显式写 `auth: "required"`（DSH 0.2.3+ 由宿主准入执行），handler 最前面再过
   `lib/guard.js` 的 Host / Origin / Sec-Fetch-Site 栅栏 —— 0.2.2 及更早的宿主没有任何路由准入，
   闸门是唯一一层。改路由时不许把这道闸门绕开。

## 运行边界（出网 / 依赖 / 磁盘 / 花钱）

1. **出网白名单**：运行时只允许打——东财 push2 / push2his、腾讯 qt.gtimg.cn、新浪 hq.sinajs.cn，
   以及**用户在设置里自己选的 LLM provider**。不上报、不埋点、不做更新检查；新增任何外联目标先问。
2. **依赖**：零构建优先，当前 `dependencies` 为空。要加任何 npm 依赖先讨论，
   并说明为什么现有 API（含 DSH 自带包）做不到。
3. **磁盘写域**：只写 `$DSH_HOME/dsh-stock-pet/`（`state.json` / `config.json`）。
   不碰用户其他插件目录、不改 DSH 自身配置、不往家目录散落文件。
4. **花钱**：会自动消耗 token 的行为（定时 LLM 决策）默认关闭；开启前告知预计消耗并获同意。
   每日上限（`dailyCallBudget`）只是兜底，不是第一道闸。

## 目录规划

    lib/index.js       宿主半侧入口（cordis 插件：name / inject / apply；零构建，直接是产物）
    lib/client.js      浏览器半侧（window.__ModuleLoader__.load 包一层）
    lib/guard.js       请求闸门：Host / Origin / Sec-Fetch-Site（纯函数，docs/23）
    lib/capabilities.js 宠物通道探测（ADR-009 兜底开关）
    lib/symbols.js     标的 ID 归一化 + 三源代码/交易所映射
    lib/session.js     三市场交易时段（Intl 现算，不引 tz 库）
    lib/config.js      配置默认值 + 校验 + 原子落盘
    lib/paths.js       $DSH_HOME 语义（只此一处拼路径）
    lib/feeds/         行情源：common.js / quote.js / eastmoney.js / tencent.js / sina.js / chain.js
    lib/feeds/kline.js 历史日线（东财 push2his；前复权日线 + 10 分钟缓存 + 失败补抓一次）
    lib/feeds/hot.js   热门榜（东财 clist 成交额榜；三市场 + 45 秒缓存 + 只做「发现候选」，docs/21）
    lib/feeds/search.js 标的搜索（东财 suggest；名字/代码 → symbol，30 秒缓存，docs/22）
    lib/lookup.js      「说一句」的意图分流（查行情 / 下单，纯函数，docs/22）
    lib/fx.js          静态汇率表 + 覆盖（ADR-013）
    lib/matching.js    撮合：三档 × 三市场 + 拒单码（纯函数）
    lib/ledger.js      哈希账本：canonicalJson / append / verifyChain（纯函数）
    lib/portfolio.js   账户演进 / 持仓 / NAV / 四段收益 / TWR / replay（纯函数）
    lib/store.js       state.json 原子读写 + 容错归一 + 损坏隔离（唯一碰盘的账本代码）
    lib/intent.js      下单意图归一 + 8 条确定性护栏（纯函数；LLM 与预设策略共用）
    lib/strategies.js  7 个零 token 预设策略（定投/动量/均值回归/梭哈/躺平 + 再平衡/分批止盈）
    lib/decision.js    策略 → 护栏 → 一份可执行计划（仍不下单）
    lib/llm.js         三条调用路径（会话模型 / DSH provider / 自定义接口）+ 目录读取
    lib/llm-decision.js 提示词拼装 + 模型输出抠 JSON + 委托归一
    lib/trigger.js     触发层：manual/定时/开收盘/波动 + 30 秒薄运行时（休市不跑、去重、防偷跑 token）
    lib/risk.js        止盈止损（纯函数；风控先于策略与模型）
    lib/backtest.js    回测快进（逐日：风控→策略→护栏→matchOrder→账本；独立账户、不写盘、自检链）
    lib/pet.js         宠物表演通道（只走 dsh-pet 的 HTTP 路由；pet id 与动画名都靠探测/读配置）
    docs/              设计文档与里程碑记录（先读 05-handoff.md）
    test/              离线冒烟（不需要 DSH）+ 真机脚本（test/live-*.mjs）
    scripts/           开发工具：install-profile.mjs（装进 profile）、panel-preview.mjs（面板预览/量尺寸）

零构建：不设 src/ 目录，`lib/` 即产物，由 `lib/index.js` 汇总。

## 开发环境

- Node ≥ 22.12（本机实测 v24.x），DSH 0.2.x（实测 `0.2.2-rc.5`）
- `DSH_HOME` 默认 `%USERPROFILE%/.dsh`（Windows）/ `~/.dsh`，profile 常用 `desktop`
- dsh-pet 实测 0.4.9：`<DSH_HOME>/profiles/desktop/node_modules/dsh-pet`
- 装进 profile：`node scripts/install-profile.mjs --apply`（建 junction，与仓库同源）
- **改代码不用重启 DSH**：插件开关关→开就换上新代码，客户端半侧再刷新页面（docs/11）
- 离线自测：`npm test`（15 段，全不出网）；真机：`npm run test:live:m2|m5|m6`

## 当前进度

- [x] 需求拷问（docs/00-discovery.md）、同类方案与行情 API 调研（docs/02）
- [x] dsh-pet 与 DSH 插件契约取证（docs/03）、实现方案与 ADR（docs/01 / docs/04）
- [x] M0 插件骨架 + ADR-009 宠物兜底（能力探测 + 面板内自绘）
- [x] M1 行情（docs/06）、开发回路打通（docs/11）、五落点与密度（docs/08 / docs/20）
- [x] M2 撮合 + 账本 + 盈亏 + 出入金（docs/09、docs/10）
- [x] M3 决策与护栏（docs/12）、M3.5 四种 AI 方式（docs/13）
- [x] M4 触发层 / 宠物表演 / 止盈止损 / 再平衡 / 分批止盈 / 说一句就下单（docs/14–17）
- [x] M5 回测 + 净值曲线 + K 线；M5 收尾（state v2、密度 A–E、AI 入口收口）（docs/18、docs/19）
- [x] M6 热门榜（docs/21）、M6.5 标的搜索与「说一句查行情」（docs/22）
- [x] 发布准备 0.1.0：npm 元数据 / CHANGELOG / README / 公开范围清理（见下节）
- [x] 安全收口 0.1.1：路由准入声明 + 请求闸门（docs/23；awesome-dsh-plugin#22049 审查意见）

## 发布与版本

- **版本**：`0.1.0` 起步（功能完整可用，但未经大规模验证，先不打 1.0.0）。预发布走 `npm publish --tag beta`
- **npm 包名**：`dsh-stock-pet`（非 scoped，与 `cordis.patch.yml` 的 insert id 一致，别改）
- **发布流程**：`npm test` 全绿 → `npm pack --dry-run` 确认只含 lib / patch / README / CHANGELOG / LICENSE →
  `npm publish` → 在 `CHANGELOG.md` 落版本号 → `package.json` 同步版本与 `dsh.compatibility`
- **`lib/index.js` 的 `STAGE` 常量**：随发布版本走（现行 `0.1.1`），`/ping` 会回给前端；
  改版本时一起改，`test/live-m2.mjs` 的 `KNOWN_STAGES` 也要跟着加
- **变更记录**：Keep a Changelog 中文格式，一类改动一条；破坏性变更必须写明

## 提交与协作

1. 一类改动一个提交，中文 message 说清「改了什么 / 为什么」；不把几个里程碑混成一坨。
2. 对外发布（`npm publish` / 推 GitHub）需要维护者明确授权。
3. 装进用户 profile 前先给选项（装 / 先本地玩 / 暂不装，各附影响与回滚方式），用户点选后再动手。
4. 不接受的功能请求：真实交易接口、账号密钥托管、把行情抓取放 webview。
