# 09 · M2 设计与契约（撮合 + 账本 + 盈亏 + 出入金）

> 本文是 M2 的**唯一契约来源**。matching / ledger / portfolio / store / 路由 / 面板各自只需读本文
> 对应小节，不必互相读代码。改契约先改这里。
>
> 定位照旧：**纯娱乐模拟盘，无任何真实交易功能**（docs/01 §0、ADR-008）。下面的「成交」「佣金」
> 「印花税」全是本地 JSON 里的虚拟数字，不接券商、不发起任何真实委托。

## 0. 本期范围

做：撮合（三档）、账本（哈希链）、组合与盈亏（多币种）、出入金、NAV 历史、四段收益显示、
路由、面板密度 B、设置项补 fillMode / initialCash。

不做（后续里程碑）：AI 决策与预设策略（M3）、宠物表演（M4）、净值曲线与 K 线（M5）、
真实汇率源、融资融券、卖空（`allowShort` 仅留字段）。

## 1. 模块与文件所有权

| 模块 | 职责 | 纯函数? |
|---|---|---|
| `lib/fx.js` | 币种换算：静态汇率表 + 用户覆盖 | 是 |
| `lib/matching.js` | 单笔意图 → 成交 or 拒单（含费用与滑点） | 是 |
| `lib/ledger.js` | 追加记录 + 哈希链 + 重放校验 | 是（返回新对象，不改入参） |
| `lib/portfolio.js` | 账户状态演进、持仓、市值、NAV、盈亏、收益率 | 是 |
| `lib/store.js` | `state.json` 原子读写 + 状态迁移 + 内存缓存 | 否（碰 IO） |
| `lib/index.js` | 路由层：校验 → 撮合 → 记账 → 落盘 | 否 |

铁律：**matching / ledger / portfolio 三个模块不许 import node:fs**。落盘只在 store.js 与 index.js。

## 2. state.json 结构（`$DSH_HOME/dsh-stock-pet/state.json`，version 1）

```js
{
  version: 1,
  createdAt: 1764000000000,
  updatedAt: 1764000000000,
  account: {
    base: "CNY",                       // 记账本位币，来自 config.baseCurrency
    startedAt: 1764000000000,
    initialCash: { CNY: 200000, USD: 0, HKD: 0 },   // 用户开户本金（重置时写一次，之后不改）
    cash:        { CNY: 200000, USD: 0, HKD: 0 },   // 当前可用现金（含出入金）
    realized:    { CNY: 0, USD: 0, HKD: 0 },        // 已实现盈亏（按币种累计）
    netDeposit:  { CNY: 200000, USD: 0, HKD: 0 },   // 累计净入金（本金 + 入金 - 出金）
    holdings: {                                      // 只存非零持仓
      "us:NVDA": { symbol, qty: 10, avgCost: 150.5, lockedQty: 0, lockedOn: "2026-11-30",
                   openedAt: 1764, lastTradeAt: 1764 },
    },
  },
  ledger: { seq: 0, lastHash: "", trades: [], cashflows: [] },
  navHistory: [ { ts, nav, cash, marketValue, base } ],   // 环形，最多 2000 点
  // v1 之后追加的字段（都是「只加不改」，老文件照常读）：
  decisions: [ ... ],                                    // M3：最近 20 轮决策（不进哈希）
  llmUsage: { date, calls, tokens },                     // M3.5：AI 每日用量（按本地日期归零）
  backtests: [ { at, strategyId, days, startDate, endDate, trades, chainOk, metrics } ],  // M5：环形 12 条
}
```

> 版本史：`v1`（M2 建账）→ `v2`（M5 收尾加 `backtests`）。加字段不算破坏性变更，
> `sanitizeState` 的默认值就是迁移；破坏性变更才需要写迁移分支。

约束：

- 币种键固定为 `CNY / USD / HKD` 三档，缺省补 0（**不许出现 undefined 参与算术**）。
- 钱的字段一律保留 **4 位小数**（`round4`），显示层再格式化；不要存浮点尾巴。
- `initialCash` 只有首次建账和 `/reset` 时写；出入金只动 `cash` 与 `netDeposit`。
- 文件损坏 / 版本不符 → store 回落成 `createAccount()` 并把原文件改名 `state.json.corrupt-<ts>`，
  **不抛异常**（硬约束 6）。

## 3. 账本记录与哈希链

### 3.1 Trade

```js
{
  kind: "trade",
  id: "T-000007",            // 由 seq 生成，稳定可读
  seq: 7,
  ts: 1764000000000,
  mode: "live",              // "live" | "replay"
  symbol: "us:NVDA",
  market: "us",
  side: "buy",               // "buy" | "sell"
  qty: 10,
  refPrice: 150.49,          // 成交前的参考价（行情原价）
  price: 150.57,             // 实际成交价（已含滑点）
  currency: "USD",
  gross: 1505.7,             // qty * price
  slipPct: 0.05,             // 本次滑点百分比（卖出为负向）
  fee: { commission: 5, stampTax: 0, transfer: 0, total: 5 },
  cashDelta: -1510.7,        // 对 cash[currency] 的影响（买负卖正）
  realized: null,            // 卖出时该笔已实现盈亏（含费用）；买入为 null
  strategyId: "manual",      // M3 用，现在固定 manual
  reason: "",                // 用户/模型给的备注
  prevHash: "…64hex…",
  hash: "…64hex…",
}
```

### 3.2 CashFlow

```js
{
  kind: "cashflow",
  id: "C-000003",
  seq: 3,
  ts: 1764000000000,
  type: "deposit",           // "deposit" | "withdraw"
  ccy: "CNY",
  amount: 50000,             // 恒为正数，方向由 type 决定
  fxRate: 1,                 // 记账当时该币种对 base 的汇率（供 TWR 与显示复用）
  note: "追加本金",
  prevHash: "…",
  hash: "…",
}
```

### 3.3 哈希规则

`hash = sha256hex(prevHash + "|" + canonicalJson(record 去掉 hash 字段))`

- `canonicalJson`：对象键**递归字典序**、无空格、数字用 `JSON.stringify` 默认表示。
- 全局单链：trades 与 cashflows 共用一个 `seq` 与 `prevHash` 链（按 seq 排序即时间线）。
- `verifyChain(ledger)` 从 seq=1 逐条重算，返回 `{ ok, checked, brokenAt? }`；不抛。

### 3.4 重放

`replay(ledger, { base, initialCash })` 从空账户按 seq 顺序喂 `applyTrade` / `applyCashFlow`，
产出与 `state.account` 应完全一致（M2 的验收判据之一，测试里对比 deepEqual）。

## 4. 撮合契约 `lib/matching.js`

### 4.1 签名

```js
matchOrder({ order, quote, account, config, now = Date.now() })
```

- `order`: `{ symbol, side, qty?, notional?, type?: "market" | "limit", limitPrice?, reason? }`
  `qty` 与 `notional` 二选一（都有时以 `qty` 为准）。
- `quote`: M1 的规范行情对象（lib/feeds/quote.js `makeQuote`），至少要有 `price`。
- `account`: `state.account`（只需要 `cash` / `holdings`）。
- `config`: 插件配置（只用 `fillMode` / `fees` / `allowShort`）。
- 返回值二选一，**拒单不是异常**：

```js
{ ok: true,  fill: { symbol, market, side, qty, refPrice, price, gross, currency,
                     slipPct, fee: { commission, stampTax, transfer, total },
                     cashDelta, notional, extras: {} } }
{ ok: false, reject: { code, message, detail? } }
```

- `message` 是给用户/宠物看的一句中文（≤ 30 字），`code` 是稳定机器码。
- 纯函数：不许改 `account` / `quote` / `config`，不许读时间以外的外部状态。

### 4.2 拒单码表

| code | 触发 | 适用档位 |
|---|---|---|
| `bad-order` | 缺 symbol / side / qty 与 notional 都没给 / qty 非正 | 全部 |
| `unknown-symbol` | symbol 不像 M1 规范 id | 全部 |
| `no-quote` | `quote.price` 为 null（源全挂 / 停牌） | 全部 |
| `suspended` | `quote.suspended === true` | real |
| `insufficient-cash` | 现金 < gross + fee | 全部 |
| `insufficient-qty` | 卖出数量 > 可卖数量 | 全部 |
| `short-not-allowed` | 卖出超过持仓且 `allowShort` 为 false | 全部 |
| `t1-locked` | 当日买入份额未满 T+1（A 股） | real |
| `lot-size` | 数量不是整手（A 股 100 股 / 港股按表） | semi、real |
| `qty-not-integer` | 数量带小数 | semi、real |
| `limit-up` | 买入价已触及涨停 | real |
| `limit-down` | 卖出价已触及跌停 | real |
| `too-small` | notional 换算后不足一手 / 不足 1 股 | semi、real |
| `limit-price-miss` | 限价单价格对不上当前盘口（买价 < 卖一，卖价 > 买一） | 全部 |

### 4.3 三档开关

- `simple`：只看钱够不够 / 份额够不够，**全额成交、零费用、零滑点**；允许小数股。
- `semi`（默认）：+ 佣金、印花税、过户费、滑点、整手/整数校验、`too-small`。
- `real`：+ T+1 锁定、涨跌停、停牌、限价单校验。（停牌缓存字段目前没有源给，靠 `price===null` 兜）。

### 4.4 市场规则表（`MARKET_RULES`，模块内常量，可被 config.fees 覆盖佣金率）

| 项 | 美股 us | A 股 sh/sz | 港股 hk |
|---|---|---|---|
| 最小单位 | 1 股 | 100 股 | 见 `HK_LOT_SIZE`，缺省 100（腾讯 00700 为 100） |
| T+1 锁定 | 否 | **是** | 否 |
| 涨跌停 | 无 | ±10%；ST ±5%；创业板 300/科创板 688 ±20% | 无 |
| 佣金 | 0.005 USD/股，最低 1 | config.fees.commissionPct（百分数，默认 0.025 = 万 2.5），最低 config.fees.minCommission（5） | 0.03%，最低 3 HKD |
| 印花税 | 无 | 卖出 `fees.stampTax`（百分数 0.05） | 双边 0.1% |
| 过户费 | 无 | 成交额 0.001%（双边） | 无 |
| 滑点 | config.fees.slippagePct（百分数 0.05） | 同左 | 同左 |

费用公式（`semi`/`real`）：

```
slip  = fees.slippagePct / 100
price = side === "buy" ? refPrice * (1 + slip) : refPrice * (1 - slip)
gross = qty * price
commission = market === "us" ? max(1, qty * 0.005)
           : max(minCommission, gross * commissionPct / 100)
stampTax   = 卖出时：A 股 gross * stampTax/100 ；港股双边 gross * 0.1/100
transfer   = A 股 gross * 0.00001（0.001%）双边
total = commission + stampTax + transfer
```

所有金额 `round4`。买入 `cashDelta = -(gross + total)`，卖出 `cashDelta = gross - total`。

### 4.5 数量换算（`notional` 路径）

```
qty = floor(notional / (refPrice * (1 + slip)))          // 先按最坏成交价估
qty = floor(qty / lotSize) * lotSize                     // 对齐整手（simple 档为 1）
若 qty <= 0 → reject { code: "too-small" }
```

## 5. 账本 / 组合 API

### `lib/ledger.js`

```js
createLedger()                                   // { seq: 0, lastHash: "", trades: [], cashflows: [] }
canonicalJson(value)                             // 稳定序列化（导出，测试要直接用）
hashRecord(recordWithoutHash, prevHash)          // 64 hex
appendTrade(ledger, draft)                       // -> { ledger: 新账本, record: 完整记录 }
appendCashFlow(ledger, draft)                    // -> { ledger, record }
allRecords(ledger)                               // 按 seq 升序合并 trades + cashflows
verifyChain(ledger)                              // -> { ok, checked, brokenAt? }
```

`appendX` 规则：不改入参（浅拷贝数组 + 新记录），自动补 `seq` / `id` / `prevHash` / `hash` / `kind` / `ts`（`draft.ts` 给了就用给的）。

### `lib/portfolio.js`

```js
createAccount({ base = "CNY", initialCash = 200000, now = Date.now() })
applyTrade(account, record)          // -> 新 account（含 realized 累计、holdings 均价更新、lockedQty）
applyCashFlow(account, record)       // -> 新 account（cash ± amount，netDeposit 同步）
sellableQty(account, symbol, now)    // A 股 T+1 后返回可用数量（lockedOn 过期即解锁）
positions(account, quotes, fx, base) // -> [{ symbol, qty, avgCost, price, cost, marketValue,
                                     //       unrealized, unrealizedPct, currency, marketValueBase, stale }]
nav(account, quotes, fx, base)       // -> { nav, cashBase, marketValueBase, byCurrency }
pnlSummary({ account, navInfo, fx, base, history, flows })
                                     // -> { initialCapital, netDeposit, currentValue, pnl, pnlPct,
                                     //      twr, mwr? }（M2 只出 initialCapital / netDeposit /
                                     //      currentValue / pnl / pnlPct / twr 六个数）
```

均价规则：买入 `avgCost = (avgCost*qty + gross)/(qty + 买入 qty)`（**不含费用**，费用另外计入 realized，
口径写进 docs/10）；卖出不动 `avgCost`，`realized += gross - avgCost*qty - fee.total`；清仓删除持仓。

## 6. 收益率（最容易做错的一处，docs/01 §7）

两条都算，面板给 `pnlPct`，M5 净值曲线用 `twr`：

1. 简单口径：`pnl = nav - netDepositBase`，`pnlPct = pnl / netDepositBase`。
2. **TWR**（时间加权，剔除出入金）：

```
以「每笔记录 + 每个估值点」为区间端点，升序走：
r_i = (V_i - V_{i-1} - CF_i) / (V_{i-1} + CF_i)      // CF_i 为该区间内的净入金（base 计）
TWR = Π(1 + r_i) - 1
```

判据（测试必须覆盖）：初始 10 万 → 入金 10 万 → 净值 20 万，`pnlPct` 可以是 0%，
但 `twr` 也必须是 **0%**，不许出现「暴涨 100%」。反过来 10 万涨到 15 万再入金 15 万：现值 30 万、净入金 25 万，
`twr` 应为 50%（剔除入金后的真实涨幅），`pnlPct` 是 20%（简单口径被入金摊薄）。
两个口径本来就会分叉，面板同时显示，别指望它们相等。

## 7. 汇率（ADR-013：M2 不接汇率源）

```js
DEFAULT_FX = { CNY: 1, USD: 7.2, HKD: 0.92 }         // 1 单位外币 = X CNY
// config.fx = { USD: 7.2, HKD: 0.92 } 允许用户覆盖
toBase(amount, ccy, base, fx)
convert(amount, from, to, fx)
```

理由：出网白名单只有三家行情源，加汇率源要另开口子且要另外做降级；M2 先用静态表 + 设置里可改，
精度够「模拟盘」用。汇率变化对历史记录的影响不回溯（Trade 里存当时的 `currency`，
`nav` 用当前 `fx` 现算），这一点写进 docs/10 已知限制。

## 8. HTTP 路由（前缀 `/dsh-stock-pet`）

| 方法 | 路径 | 入参 | 出参要点 |
|---|---|---|---|
| POST | `/order` | `{ symbol, side, qty?, notional?, type?, limitPrice?, reason? }` | `{ ok, fill?/reject?, account, event }`；成交则 `event = "filled"`，拒单 `event = "rejected"` |
| GET | `/portfolio` | `?fresh=1` | `{ ok, account(摘要), positions[], nav, pnl, quotes }` |
| GET | `/history` | `?limit=50&offset=0` | `{ ok, total, trades[], cashflows[] }`（新→旧） |
| POST | `/cash` | `{ type, ccy?, amount, note? }` | `{ ok, record?, reject?, account }`；出金超过现金 → `{ ok:false, reject:{code:"insufficient-cash"} }` |
| POST | `/reset` | `{ confirm: true, initialCash?, base? }` | `{ ok, account }`；`confirm` 不为 true 一律 400 |
| POST | `/verify` | — | `{ ok, chain:{ ok, checked, brokenAt } }`（诊断哈希链） |

`/snapshot` 追加 `account` 字段（面板 A/B 一次拿全，避免多一次轮询）：

```js
account: { base, cash, cashBase, marketValueBase, nav, pnl, pnlPct, twr,
           netDepositBase, initialCapitalBase, positions: [...] /* 只在 panelDetail 为 B 及以上时给全量 */ }
```

统一口径：任何写接口先 `sanitize` 入参 → 撮合 → 记账 → `store.save()` → 回响应；
**写盘失败不抛**，回 `{ ok: false, reject: { code: "persist-failed" } }` 但内存态已改（记 warning）。

## 9. 测试要求（仓库内离线，不装 DSH）

- `test/matching-smoke.mjs`：三档 × 三市场矩阵；14 个拒单码每个至少打一发；
  费用算式用固定数字断言（A 股 10 元买 100 股 → 佣金 5 元、印花税 0、现金 -1005）；
  滑点方向正确；`notional` → `qty` 对齐整手；纯函数性（入参 deepEqual 不变）。
- `test/ledger-smoke.mjs`：追加 → 哈希链校验 → 篡改一条 → `verifyChain` 报 brokenAt；
  重放 `replay` 与逐条 apply 结果 deepEqual；TWR 两组样例（第 6 节）+ 均价/已实现盈亏；
  出入金不进 realized。
- 两个脚本都 `node` 直跑、零依赖、不 import DSH、不出网；`npm test` 串进去。

## 10. M2 验收判据

1. `npm test` 全绿（feed / host / client / matching / ledger 五段）。
2. 手动链路：`/order` 买 10 股 NVDA → `/portfolio` 现金减少、持仓出现、NAV 近似不变（少了佣金）；
   `/cash` 入金 5 万 → `pnlPct` 不跳变；`/reset` 归零。
3. `/verify` 在正常账本上 `ok: true`。
4. 面板密度 B 能看到持仓明细 + 成交流水。
5. 账本可重放：`replay(state.ledger)` 与 `state.account` deepEqual。
## 11. 落地后回写的两条约定

### 11.1 收益率单位：出口统一成百分数

`lib/portfolio.js` 内部用**比例**（`0.05` = 5%）便于相乘；`accountView`（lib/index.js）在出口统一乘 100。
所以 **HTTP 响应里的 `pnlPct` / `twr` 是百分数**，与行情 `changePct`、前端 `formatPct` 同口径。改任一处都要两边一起改。

### 11.2 自动换汇（ADR-014）

问题：默认账户 20 万人民币，默认自选三只都是美股 —— 不换汇的话第一次用就是满屏拒单。

定案：

1. `currencyMode = "single"`（默认）：下单时按 `config.fx` 自动换汇。撮合前把「本位币能换到多少」临时挂到目标币种上让它判现金；成交后按**实际成交金额（含费用）**精确换汇，不留零头。
2. `currencyMode = "per-market"`：不换汇，各市场各用各的钱，钱不够照常拒单。
3. 换汇不记 CashFlow、不进 realized —— 它不是出入金、也不是盈亏，只是币种之间搬运。
   副作用：卖出外股后现金留在该币种，可继续买该市场标的；不做「自动换回本位币」。
4. `initialCash` 只写本位币；要给某市场单独备钱就切 `per-market` 再用 `/cash` 入金。

### 11.3 A 股 T+1 的日期键用 UTC 日

`lockedOn` 存 UTC 日（`yyyy-mm-dd`）。A 股 09:30–15:00 北京 = 01:30–07:00 UTC 同一天，与本地日结论一致，且不随机器时区漂移、重放可复现。改时区判定时别顺手改这里。

