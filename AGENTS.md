# AGENTS.md — dsh-stock-pet

## 这是什么

DSH 娱乐向插件：侧栏三市场实时行情 + 让 dsh-pet 的宠物做模拟炒股并实时结算盈亏。
当前处于 **M0–M5 全部落地**（M5 = 回测快进 + 净值曲线 + K 线缩略图，docs/18）：M1 行情（docs/06）+ M2 撮合/哈希账本/盈亏/出入金（docs/09/10）
+ M3 预设策略与护栏（docs/12）+ M3.5 四种 AI 决策方式（**默认 off、前三档不存 key**，docs/13）
+ M4 前半截触发层（手动/定时/开收盘/波动，docs/14）之外，M4 后半截让大肥鱼**真的说话**：
成交就点一个庆祝动画并说出台词（pet id 与动画名都从 dsh-pet 自己的配置里探测），
并加了**止盈止损**（风控先于策略与模型，账本记 take-profit / stop-loss）；
宠物右键菜单也挂了「看看炒股 / 让它决策」两项，详见 docs/15。
M4 收尾（策略）再补两个**卖出型**预设策略：目标仓位再平衡（`rebalance`）与分批止盈（`tiered`），
护栏同时记「同一轮卖出回笼的现金」，再平衡才做得到「先减超配、再补低配」，详见 docs/16。
再补一项：宠物右键菜单第三项「说一句就下单」—— 说一句人话就让模型翻译成委托
（AI 没开就**明确回绝**且一分账不动，空话等于让它自己决定），面板决策卡里有输入框，
详见 docs/17。M5 再补「快进」：把历史日线喂给**同一个撮合器**，产出净值曲线 + 六个指标，
面板密度 C/D/E 分别给净值折线 / K 线缩略图 / 回测卡；回测**零 token、不写盘、跑完自检哈希链**，详见 docs/18。
M5 收尾再把 AI 入口收口（默认仍是 **off、零 key、零 token**）、回测留档落 state.json（v1→v2）、
多币种口径做成开关、面板密度补到 A–E，详见 docs/19。

> ⚠️ **纯娱乐插件，没有任何真实交易功能**：不接券商 / 交易所 / 支付渠道，不能下真实委托，
> 不碰真实资金。所有买卖与盈亏只是插件内 JSON 账本里的虚拟数字。
> 这是产品定位而非可裁剪功能项（docs/01 §0、docs/04 ADR-008）。

新会话或接手者：**先读 docs/05-handoff.md**（一分钟现状 + 下一步具体步骤 + 未决项 + 禁忌），
再读 docs/01-implementation-plan.md（主方案）与 docs/06-m1-market-data.md（M1 落地记录 / 数据契约）。

## 仓库结构说明

### 嵌套 Git 仓库结构

    <工作区>\                       <- 父目录 Git 仓库（个人工作区，本地无 remote）
    ├── .gitignore                   <- 已忽略所有子项目和工具链配置
    ├── dsh-stock-pet\              <- 本项目，独立 Git 仓库
    │   └── .git
    └── ...（其他子项目）

关键约束：

1. 父目录是个人 AI Agent 工作区根目录，**不应推送到任何 remote**
2. 本项目是独立仓库，remote 待定（尚未配置 origin）
3. 子项目目录在父仓库中被 .gitignore 忽略，**父仓库 git status 应保持干净**：本项目不得往父仓
   新增任何改动，新文件一律落在本仓库目录内。父仓当前残留的历史未清理项（与本项目无关）由用户
   自行处理，**不得擅自清理或提交**。
4. 不要尝试在父目录执行 git push，它没有 remote
5. **Git 提交由本会话自行判断时机**（觉得该交就交，无需逐次请示）；`push` / 对外发布仍需用户授权
   （本仓库暂无 remote）

## 开发环境（本机实测）

- Node v24.12.0 / pnpm 10.33.3（pnpm 由 DSH 自带）
- DSH_HOME = %USERPROFILE%\.dsh（Windows 家目录下），profile = desktop
- dsh-pet@0.4.9 已装：`<DSH_HOME>\profiles\desktop\node_modules\dsh-pet`
- DSH 安装态在 <DSH 安装目录>\resources\app.asar\dsh\
  - 注意：那里**没有 AGENTS.md 也没有 packages/**（不是源码 checkout），
    每个 @deepseek-ai 包随附 src/*.ts + README，取证要从 asar 内按包读

## 硬约束（违反就白干）

1. **行情必须在 host 侧抓**。东财/腾讯/新浪都不返回 Access-Control-Allow-Origin，
   webview 里直接 fetch 必被浏览器拦。
2. **不改 dsh-pet 源码**。只通过它已暴露的 HTTP 路由 / petApi7340 驱动，并做能力探测 + 降级。
3. **LLM 只产出 intent JSON**，撮合、记账、费用计算全是确定性代码。
4. **任何路径不写死**，一律走 DSH_HOME 语义。
5. **纯娱乐、零真实交易**（ADR-008）：不接券商 / 交易所 / 支付渠道，不存交易账号密码或
   交易类 key，不发起真实委托，不代管真实资金。UI 默认常驻「模拟盘 · 不构成投资建议」
   （设置项 `showDisclaimer` 可关，默认 true），包 description 与文档侧定位说明不可删。
   任何「顺手挂个真实接口」的提议一律驳回。
6. 网络失败只降级、不抛异常，绝不因为行情挂了拖垮会话。
7. **运行边界**：出网只打三家行情源 + 用户自选的 LLM provider；不加 npm 依赖、不写用户其他目录、
   不自动烧 token（细则见 docs/05「运行边界」）。

## 目录规划（M0 起）

    lib/index.js       宿主半侧入口（cordis 插件：name / inject / apply；零构建，直接是产物）
    lib/client.js      浏览器半侧（window.__ModuleLoader__.load 包一层）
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
    lib/matching.js    撮合：三档 × 三市场 + 14 个拒单码（纯函数）
    lib/ledger.js      哈希账本：canonicalJson / append / verifyChain（纯函数）
    lib/portfolio.js   账户演进 / 持仓 / NAV / 四段收益 / TWR / replay（纯函数）
    lib/store.js       state.json 原子读写 + 容错归一 + 损坏隔离（唯一碰盘的账本代码）
    lib/intent.js      下单意图归一 + 8 条确定性护栏（纯函数；LLM 与预设策略共用）+ 卖出回笼现金计入本轮
    lib/strategies.js  7 个零 token 预设策略（定投/动量/均值回归/梭哈/躺平 + 卖出型的再平衡/分批止盈）
    lib/decision.js    策略 → 护栏 → 一份可执行计划（仍不下单）
    lib/llm.js         三条调用路径（会话模型 / DSH provider / 自定义接口）+ 目录读取
    lib/llm-decision.js 提示词拼装 + 模型输出抠 JSON + 委托归一
    lib/trigger.js     触发层：manual/定时/开收盘/波动 + 30 秒薄运行时（休市不跑、去重、防偷跑 token）
    lib/risk.js        止盈止损（纯函数；风控先于策略与模型）
    lib/backtest.js    回测快进（逐日：风控→策略→护栏→matchOrder→账本；独立账户、不写盘、自检链）
    lib/pet.js         宠物表演通道（只走 dsh-pet 的 HTTP 路由；pet id 与动画名都靠探测/读配置）
    docs/              设计文档与里程碑记录
    test/              仓库内冒烟测试（不需要 DSH 就能跑；test:live 才出网）
    scripts/           开发工具：install-profile.mjs（装进 profile）、
                       panel-preview.mjs（面板预览/量尺寸，见 docs/20）；
                       legacy/ 是历史一次性改写脚本（别跑，里面的 README 有说明）

零构建：不另设 src/ 目录；后续的 matching / ledger / portfolio 等模块按 ESM 直接放进 lib/，
由 lib/index.js 汇总。

## 当前进度

- [x] 需求拷问（三轮，见 docs/00-discovery.md）
- [x] 同类方案 + 行情 API 调研（docs/02）
- [x] dsh-pet 与 DSH 插件契约取证（docs/03）
- [x] 实现方案与决策记录（docs/01 / docs/04）
- [x] M0 插件骨架（manifest + patch + host ping 路由 + client 空壳，仓库内冒烟测试通过；
      装进 profile 的验收待用户点选，见 docs/05「未决项」）
- [x] M0 收尾：ADR-009 宠物兜底（能力探测 + 面板内自绘）
- [x] M1 行情（归一化 + 东财/腾讯/新浪 + 降级链 + 时段 + 配置 + ticker + 面板 + 离线测试；
      真机三源各 20 只全命中，见 docs/06）
- [x] M2 撮合 + 账本 + 盈亏 + 出入金（离线全绿；2026-12-01 真机 16 项全绿，`test/live-m2.mjs`，见 docs/10 §八）
- [x] 开发回路打通（改代码 → 插件开关热重载 → 刷新页面，不用重启 DSH；见 docs/11）
- [x] M3 决策（预设策略那一半）：intent 契约 + 8 条确定性护栏 + 5 个零 token 策略 +
      `GET/POST /decide` + 面板密度 E 决策卡；离线七段全绿、真机 21 项全绿（docs/12）
- [x] M3.5 AI 决策方式：off / 复用会话模型 / 选 DSH 模型分组 / 自定义接口（默认 off；
      每日上限 + 「只让它说」开关；离线八段全绿、真机 27 项全绿，见 docs/13）
- [x] M4 前半截：触发层（manual / 定时 / 开收盘 / 波动 + 休市不跑 / 1 分钟去重 /
      autoLlmAck 防偷跑 token；离线九段全绿、真机 30 项全绿，见 docs/14）
- [x] M4 后半截：宠物表演联动（说台词 + 点庆祝动画，pet id 与动画名自动发现）+ 止盈止损
      （风控先于策略、账本记 take-profit / stop-loss；离线十一段全绿、真机 30 项全绿，见 docs/15）
- [x] M4 收尾（菜单 + 播报）：右键菜单「看看炒股 / 让它决策」；面板点 🐟 显示账户概览；
      宠物定时播报（petSummarySec，**默认 300 秒**，按秒节流）。桌面宠物「被点击」宿主收不到，
      所以只能靠这三条等效入口（docs/15 §一.6 有实测证据）
- [x] M4 收尾（策略）：目标仓位再平衡（`rebalance`）+ 分批止盈（`tiered`）两个卖出型策略；
      护栏把本轮卖出回笼的现金计入可用现金；设置卡补 4 个输入；离线全绿（docs/16）
- [x] M4 收尾（自然语言）：右键菜单「说一句就下单」+ `POST /decide { text }` 自然语言那一档
      （`strategyId=llm-command`、`Decision.command` 存原话，AI 没开回 `ai-off` 且不动账本）；
      面板自动展开 + 输入框聚焦；离线全绿（docs/17）
- [x] M5 收尾（docs/19）：AI 入口收口（面板常驻「开 AI」按钮、缺项提示、温度/最大 tokens）、
      回测留档落 state.json（v1→v2 只加字段）、多币种口径开关、面板密度 A–E
- [x] 面板**搜索框** + 三个落点体检 + 真机脚本（2026-12-01）：热门榜上面加一条搜索框
      （`GET /lookup`，420ms 防抖，结果带「＋加入自选」）；`panel-preview` 加 `--placement side|tab`，
      把 `side` 180–460、宿主 `pane.tab` 220–440 全部量过（修掉浮层 180px 时表头溢出 68px 的真 bug）；
      `test/live-m6.mjs` 22 项只读真机检查（热门榜/搜索/查行情零 token）
- [x] 说一句也能**查行情**（docs/22）：`lib/lookup.js` 先把「查一下 XXX」和「买一手 XXX」分开，
      查行情走 `answerQuoteQuery`（自选内命中 → 东财 suggest 搜名字 → 拉一次真行情），
      **零 token、不动账本**；面板输入框 AI 关着也有，结果那一行带「＋」可一键加自选；
      新增 `GET /lookup?q=`；离线 lookup 冒烟 5 段 + host 场景十二 + client 断言，全绿
- [x] 热门榜（docs/21）：`lib/feeds/hot.js` + `GET /hot` + 面板「热门榜」段（三市场 tab / 「＋」加入自选 /
      折叠），自选上限 20 → 40（榜单加了却加不进自选就是死路），设置页多一张「热门榜」卡；
      离线 hot 冒烟 7 段 + host 场景十一 + client 结构断言，全绿
- [x] 右侧窄栏返工（docs/20）：面板根钉字号、行内「名字伸缩 + 数字不缩」、`data-size` 四档、
      顶端留白改成实测、收起按钮搬进表头（老把手没有 `position:fixed`，会把面板顶下去）；
      `scripts/panel-preview.mjs` 离线量尺寸/截图，216/260/320 三档横向溢出 0
- [x] M5 回测快进：`lib/backtest.js`（同一撮合器喂历史日线）+ `lib/feeds/kline.js`（东财 push2his）
      + `POST /backtest` / `GET /backtest` / `GET /kline` + 快照带 `curve`；
      面板密度 C/D/E = 净值折线 / 60 日 K 线缩略图 / 回测卡。零 token、不写盘、跑完自检哈希链；
      离线十三段全绿、真机 `test/live-m5.mjs` 17 项全绿（docs/18）
