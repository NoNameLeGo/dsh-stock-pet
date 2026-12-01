# 01 · 实现方案（主文档）

## 0. 定位：纯娱乐插件，没有任何真实交易功能（压过后面所有章节）

> 这一节优先于一切功能诉求。任何时候冒出「要不要接个真实接口」的念头，都以此节为准直接否决。

**明确边界（下面每一条都是否决项）**

- **不接真实交易通道**：不连券商、交易所、交易网关、支付渠道；不申请任何交易类 API key；
  不引导用户开户、入金、转账
- **不存在「下单」这个动作**：buy / sell 只写入插件自己 `$DSH_HOME/dsh-stock-pet/` 下的 JSON 账本，
  永远不产生真实委托
- **不代管资产**：初始资金与出入金都是用户手填的虚拟数字；面板在出入金处必须写明
  「虚拟资金 · 不影响真实账户」
- **行情只用来让虚拟数字动起来**：不做荐股文案、不给买卖建议、不暗示能赚钱
- **免责声明**：面板 / ticker 条 / 宠物气泡默认带「模拟盘 · 不构成投资建议」，由设置项
  `showDisclaimer` 控制，**默认 true**（新用户一上手就看得见）；关掉只影响 UI
- **不可关的部分**：package.json description、README、docs 里的「纯娱乐 · 无真实交易」定位说明
  始终保留，不随设置项变化

真要做真实交易，那是另一个项目：本仓库不预留接口、不做兼容、不埋钩子。

## 1. 总体目标

一个 DSH 插件，三件事：

1. 侧栏常驻显示美股 / A股 / 港股自选股实时行情
2. 让 dsh-pet 的宠物（whale-girl）按策略或自然语言 AI 决策做模拟买卖
3. 实时结算并显示盈亏，开局设初始资金，之后可随时追加/减少

## 2. 为什么零侵入 dsh-pet

dsh-pet 已经把驱动口子开好了（详见 docs/03）：

| 能力 | 接口 |
|---|---|
| 让它说话 | POST /dsh-pet-7340/broadcast  {pet, text, image?, duration?, anim?, speak?} |
| 播指定动画 | POST /anim（白名单校验） |
| 位移 / 抛掷 | POST /position、/throw |
| 读运行态 | GET /state?since=&timeout= 长轮询 |
| 注册外部能力 | host 侧 ctx.provide("petApi7340", ...) 支持 balance/voice/speech/memory |

结论：**不改源码**。dsh-pet 从 0.4.9 升级不用跟着改。
代价：/dsh-pet-7340 路由串与 petApi7340 键名属于「偶然实现」而非稳定契约，因此必须
做**能力探测 + 降级**：探测不到就退化成面板内自绘一条鱼 + 纯文字气泡。
具体形态见 **ADR-009**：兜底只画在我们自己的右侧栏面板里（不抢 shell.overlay），形象先用 emoji 🐟，
M4 再换内联 SVG + CSS 动作；探测结果经 `/dsh-stock-pet/capabilities` 的 `renderMode` 下发。

## 3. 挂在 DSH 的哪儿

dsh-pet 用的是官方浮层槽 shell.overlay（lib/client.js:18611-18617），不占侧栏，所以侧栏可用：

| 位置 | 槽位 | 放什么 |
|---|---|---|
| 输入框上方整条 | conversation.input.dock（list / session） | 行情 ticker，每只轮播 3 秒（`shell.bottom` 是 single 且被 experimental-inspector 占着，见 docs/03 §a2） |
| 左侧栏图标列表 | sidebar.panellist（list） | 入口：鱼图标 + 今日盈亏%（M2 补） |
| 右侧栏常驻页 | sidebarRightTabs.register 建类型 + sidebar.right.pane.tab（keyed/session） | 详细面板（两步缺一不可） |
| 设置页 | settings.section + settings.plugins.tab | 配置表单 |

## 4. 架构

    ┌───────────────── host（Node 主进程）─────────────────┐
    │  FeedChain（东财→腾讯→新浪→last-good）               │
    │        ↓                                            │
    │  Scheduler（按时段调频：盘中 3-5s / 休市 60s）        │
    │        ↓                                            │
    │  MatchingEngine（确定性） ← DecisionEngine（策略/LLM）│
    │        ↓                       ↑                    │
    │  Ledger（prevHash 链） → Portfolio → NavPoint        │
    │        ↓                                            │
    │  PetBridge → dsh-pet /broadcast /anim                │
    └───────────────────┬─────────────────────────────────┘
                        │ webServer: /dsh-stock-pet/*
    ┌───────────────────▼─────────────────────────────────┐
    │  client：侧栏面板 + ticker 条 + 设置页                │
    └─────────────────────────────────────────────────────┘

**关键约束**：行情必须在 host 侧抓 —— 三个免费源都不返回 CORS 头，webview 直连必被拦。

## 5. Host 模块

| 模块 | 职责 | 关键点 |
|---|---|---|
| symbol.ts | ID 归一化 | 内部只用 us:NVDA / sh:600519 / sz:000001 / hk:00700 |
| feeds/* | 三个 provider 同接口 | quote(ids) / dailyBars(id,from,to)；**每市场独立 parser** |
| feed-chain.ts | 降级链 | 失败自动降级；UI 标注「数据陈旧 HH:mm」；永不空白 |
| scheduler.ts | 定时 | 用 ctx.interval（setInterval 已弃用）；指数退避；休市不请求 |
| matching.ts | 撮合 | 纯函数 (order, quote, portfolio, rules) -> {filled|rejected, reason} |
| ledger.ts | 账本 | 每笔带 prevHash，支持重放；回测与实盘共用 |
| portfolio.ts | 账户 | 多币种现金、持仓、成本、已实现/未实现盈亏、NAV |
| decision/* | 决策 | builtin 预设策略 + llm 自然语言，输出同一份 intent |
| model.ts | 模型解析 | 插件配置 或 agentDefaultModel.currentSelection() |
| pet-bridge.ts | 宠物 | 能力探测 + say/anim/clear + 降级 |
| routes.ts | HTTP | /snapshot /watch /decide /history /reset /config /cash |
| store.ts | 持久化 | $DSH_HOME/dsh-stock-pet/state.json，原子写（临时文件+fsync+rename） |

资源一律入 ctx.effect(() => disposer, label)，插件卸载不留僵尸定时器。

## 6. 数据模型

    type SymId = "us:XXX" | "sh:XXXXXX" | "sz:XXXXXX" | "hk:XXXXX"
    type Ccy = "CNY" | "USD" | "HKD"

    Holding  { symbol, qty, avgCost, lockedQty(A股T+1), openedAt }
    Account  { base: Ccy, cash: Record<Ccy, number>, realized: Record<Ccy, number>,
               holdings: Record<SymId, Holding>, startedAt }
    Trade    { id, ts, symbol, side, qty, price, fee, slipped, mode:"live"|"replay",
               strategyId, reason, prevHash, hash }
    NavPoint { ts, nav, cash, marketValue }
    CashFlow { id, ts, type:"deposit"|"withdraw", ccy, amount, fxRate, note, prevHash, hash }
    Decision { id, ts, source:"manual"|"schedule"|"threshold", model,
               orders:Intent[], accepted:OrderResult[], comment, tokensUsed? }

## 7. 资金与出入金（重要）

首版就支持随时加减资金。三条硬规则：

1. **出入金记 CashFlow 进账本**，不算交易盈亏
2. **收益率必须剔除出入金影响**：累计盈亏 = NAV - 累计净入金；收益率用时间加权（TWR）或 modified Dietz。
   否则一追加资金，面板就显示「暴涨」，这是最容易做错的一处。
3. 面板显示四段：本金 / 追加净额 / 现值 / 盈亏(金额+%)

默认初始资金：**人民币 200,000**（对齐同花顺模拟盘默认 20 万，理由见 docs/04 ADR-005）。设置里可改。

## 8. 撮合规则表

| 规则 | 美股 | A股 | 港股 |
|---|---|---|---|
| 回转 | T+0 | **T+1** | T+0 |
| 最小单位 | 1 股 / 可碎股 | **100 股一手** | 每手不同（映射表） |
| 涨跌停 | 忽略 | ±10% / ST ±5% / 创业板科创 ±20% | 无 |
| 佣金 | 0.005/股（模拟） | 万 2.5，最低 5 元 | 0.03%，最低 3 HKD |
| 税费 | SEC 费（忽略） | 卖出印花税 0.05% + 过户费 | 印花税 0.1% + 交易征费 |
| 滑点 | 0.05% | 0.05% | 0.05% |
| 停牌 | — | 拒单 | 拒单 |

三档开关：
- simple：只看钱够不够，全额成交
- semi（默认）：+ 佣金 + 滑点 + 整股校验
- real：+ T+1 + 涨跌停 + 手数 + 停牌

**拒单是一条正经结果**，不是异常；拒单后要触发宠物「被拒」表演。

## 9. AI 决策层

LLM 只产出 intent，撮合记账一行都不碰。

输入：自选股快照（含今涨跌 / 近 5 日）+ 持仓 + 现金 + 历史成交摘要 + 策略描述
输出（严格 JSON，schema 校验）：

    {
      "comment": "给主人的一句话，8-20 字，带情绪",
      "view": "一句话市场看法",
      "orders": [
        { "symbol": "us:NVDA", "side": "buy", "notional": 5000, "type": "market", "reason": "..." }
      ]
    }

确定性护栏（不经模型）：
- 每轮最多 5 单（可配）
- 单只最大仓位 30%（可配）
- 现金不足 -> 裁剪或拒
- 标的不在自选 -> 忽略
- 默认禁止卖空 / 融资
- JSON 解析失败 -> 重试 1 次 -> 仍失败跳过本轮并记日志

预设策略（零 token）：定投 / 动量 / 均值回归 / 梭哈 / 躺平。
预设策略与 LLM 输出同一 intent 结构，撮合账本 UI 全部复用。

模型解析顺序：
1. 插件设置里选的 provider/model —— **从 DSH 已配置的 provider 列表里选**，不另存 key，走 DSH 的 credentials / llm service
2. 优先推荐免费 provider（本机 ~/.dsh 下有 our-free-model）
3. 可选「复用当前会话模型」-> agentDefaultModel.currentSelection()
4. 切会话模型时**强制弹一次确认**（token 消耗 / 可能计费），写 acknowledged 标志
5. 每日调用上限（默认 20 次）兜底；回测模式必须单独限总调用数

## 10. 大肥鱼表演：事件 -> 动作表

不要写 if 盈利 then 开心 的心情机。

| 事件 | 气泡文本 | 动画 |
|---|---|---|
| 成交 | 我把 NVDA 卖了 3 股，赚了 $42 😎 | happy |
| 拒单 | 涨停了…买不进，气死 | sad / angry |
| 亏损扩大 | 又绿了，我给主人丢人了 | cry |
| 净值新高 | 新高！主人要不要奖励我 | celebrate |
| AI 思考中 | 让我看看盘… | thinking |
| 休市 | 睡着了，收盘了 | sleep |

进阶（可选）：往 petApi7340 注册 voice provider，让宠物日常碎嘴变成股市吐槽；
注册 balance provider 可把「股票总资产」塞进它现有余额显示位。

动画名必须在白名单内（lib/index.js:6114），需做映射表 + 启动探测，未知名降级默认动画。

### 10.1 兜底渲染（没有 dsh-pet 时，ADR-009）

上面那张表是**唯一的事件输入**，喂给两个渲染后端：

| 后端 | 触发条件 | 表现 |
|---|---|---|
| `pet` | `/capabilities` 返回 `renderMode: "pet"` | 走 dsh-pet 的 /broadcast + /anim，在它的浮层上表演，我们一处都不画 |
| `inline` | `renderMode: "inline"` | 在我们自己的右侧栏面板里画 🐟 + 一句气泡（M0 用 emoji，M4 换内联 SVG + CSS 动作） |

- 气泡文案与情绪映射是纯函数（`pickBubble(event)` / `pickMood(event)`），两个后端共用；
  未知事件一律退回 `idle`，永不 undefined。
- 探测失败 ≠ 报错：拿不到 `capabilities` 时按 `inline` 处理，最多是「宠物没表演」，不能是白屏。

## 11. UI 与配置项

面板密度五档（默认 A）：
- A 行情条 + 总资产/总盈亏
- B + 持仓明细 + 成交流水
- C + 净值曲线
- D + 每只 K 线缩略图（SVG sparkline，不引图表库）
- E + 决策理由气泡

配置项全表：

    watchlist: [{ symbol, alias }]
    hotFallback: [us:NVDA, us:TSLA, us:AAPL, sh:600519, hk:00700]
    market: { us: true, cn: true, hk: true }
    initialCash: 200000
    baseCurrency: CNY
    currencyMode: single | per-market | notional | usd
    fillMode: simple | semi | real
    fees: { commissionPct, minCommission, stampTax, slippagePct }
    decisionTrigger: manual | session-open-close | interval | volatility
    decisionIntervalMin: 30
    volatilityThresholdPct: 5
    maxOrdersPerRound: 5
    maxPositionPct: 30
    allowShort: false
    modelSource: plugin | session
    provider / model / reasoningEffort
    dailyCallBudget: 20
    panelDetail: A | B | C | D | E
    petEnabled: true
    petVoice: false
    colorScheme: cn | us
    pollIntervalSec: 5
    showDisclaimer: true   # UI 免责声明显隐，默认开；关掉不影响包/文档里的定位说明
    petFallback: auto      # auto = 探测不到 dsh-pet 才自绘兜底；off = 永不兜底（ADR-009）

**免责声明边界**：UI 那句「模拟盘 · 不构成投资建议」由 `showDisclaimer` 控制（默认 true，用户可关）；
包 description / README / 文档里的「纯娱乐 · 无真实交易功能」定位**不提供开关**（§0）。

## 12. 风险

1. 免费接口非官方、无 SLA —— 降级链 + last-good + 明示陈旧
2. token 成本 —— 默认手动、每日上限、切会话模型确认、回测限次
3. 合规 —— **纯娱乐、零真实交易**（§0 / ADR-008）：不接券商与支付、不发起真实委托；
   常驻「模拟盘 · 不构成投资建议」，声明无关闭开关
4. 拖垮会话 —— 网络全在 host，超时 3s，失败只降级
5. dsh-pet 偶然契约 —— 探测 + 降级
6. 本机存在两个 home 目录痕迹（%USERPROFILE%\.dsh 与 <workspace>\.dsh）—— 一律走 $DSH_HOME

## 13. 里程碑

| 阶段 | 内容 | 判据 |
|---|---|---|
| M0 | 插件骨架：manifest + host service + settings.section + 面板空壳 | 装进 profile 看见入口与设置 |
| M1 | 行情：东财 feed + ticker 条 + 自选股四入口 | 三市场 20 只，断网不空白 |
| M2 | 撮合 + 账本 + 盈亏 + 出入金（纯手动，无 AI） | 能买卖算钱，账本可重放 |
| M3 | AI 决策：预设策略 + 自然语言 + 模型配置 + token 提示 | 点一下鱼自己下单给理由 |
| M3.5 | LLM 自然语言那一半（要 provider + 每日上限 + 切模型确认） | 模型吐 intent JSON 也能下单 |
| M4 | 大肥鱼联动：bridge + 气泡 + 动画 | 成交/拒单/新高表演对得上 |
| M5 ✅ | 回测快进 + 净值曲线 + K 线缩略图（docs/18） | 同一撮合器喂历史日线；不偷看未来、跑完哈希链绿 |
