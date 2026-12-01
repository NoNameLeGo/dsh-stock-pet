# 12 · M3 决策（预设策略）契约与落地

> 2026-12-01 落地。范围：**零 token 的预设策略决策**——intent schema、确定性护栏、
> 五个预设策略、`/decide` 路由、面板上常驻的决策卡。
> LLM 自然语言决策**不在本次范围**（要配 provider、要烧 token，等确认，见 §6）。

## 0. 定位（不可裁剪）

决策层产出的每一个 intent 最终都只会落到 `$DSH_HOME/dsh-stock-pet/state.json` 的虚拟账本里
（ADR-008）。不接券商 / 交易所 / 支付，不发起真实委托，不碰真实资金。这条同样约束以后接 LLM 的那一版。

## 1. 三层分工（LLM 只换最上面一层）

| 层 | 文件 | 职责 | 能不能碰账本 |
|---|---|---|---|
| 想买什么 | `lib/strategies.js` | 五个预设策略，产出 intent（以后 LLM 也走这里） | ✗ |
| 能不能买 | `lib/intent.js` | schema 收口 + 确定性护栏（纯数学） | ✗ |
| 编排 | `lib/decision.js` | 策略 → 护栏 → 一份可执行的计划 | ✗ |
| 执行 | `lib/index.js` 的 `executeOrder()` | 撮合 → 哈希账本 → 换汇 → 净值点 | ✓ 唯一 |

这就是 ADR-003 的落地形状：**不管 intent 是人点的、策略算的、还是模型说的，撮合与记账只有一份代码**。
`/order`（手动）和 `/decide`（策略）共用 `executeOrder()`，所以 M3 的成交天然带哈希链、净值点、T+1、费用。

## 2. intent 契约

```ts
type Intent = {
  symbol: string          // 规范 id：us:NVDA / sh:600519 / sz:000001 / hk:00700
  side: "buy" | "sell"
  qty?: number            // 股数（优先）
  notional?: number       // 或金额（按标的币种，撮合层再对齐整手）
  type?: "market" | "limit"   // 默认 market
  limitPrice?: number     // type=limit 必填
  reason?: string         // ≤ 120 字，进账本 Trade.reason
  strategyId?: string
}
```

归一化在 `normalizeIntent()`：

- 代码用 `normalizeSymbol()`（补零、转大写、吃 `600519.SH` / `NVDA` 这类写法）
- `qty` 与 `notional` 至少给一个正数；两个都给只看 `qty`（与撮合契约一致），`notional` 清空
- `type=limit` 必须带正数 `limitPrice`
- 形状不对 → `{ok:false, code:"bad-intent"}`，进 `dropped`，**不抛异常**

## 3. 确定性护栏（`applyGuardrails`）

顺序即优先级（与撮合「先怪委托、再怪市场、最后怪账户」同构）：

1. **形状**：见 §2
2. **自选**：不在 `config.watchlist` 里 → `not-watched`
3. **卖空**：`side=sell` 没持仓 → `short-not-allowed`；给了超量 qty → 裁到持仓
4. **去重**：同 `side+symbol` 只留第一条 → `duplicate`
5. **单轮条数**：超过 `config.maxOrdersPerRound`（默认 5）→ `too-many-orders`
6. **单只仓位**：`现有持仓市值 + 这单 ≤ maxPositionPct% × NAV`（默认 30%）→ 超了按比例裁剪，
   裁到 0 手 → `position-cap`
7. **现金**：按顺序扣减可用现金（本位币），不够就调小；调小到 `MIN_NOTIONAL_BASE`（200）以下 → `insufficient-cash`
8. **整手预检**：`floor(金额/价) < 一手股数` → `too-small`，`detail` 里写清「一手 100 股，约 147036 CNY」

> 仓位与现金是**顺序**算的：一条被裁剪后剩下的额度要算进下一条，否则 5 条各买 30% 会一起过闸
> （每条单独看都合规），最后靠撮合拒单兜底，用户看到的是一堆 `insufficient-cash`。

拒收码（面板与测试都认码，`DROP_CODES`）：

| 码 | 人话 |
|---|---|
| `bad-intent` | 意图不完整：缺代码 / 方向 / 数量或金额 |
| `not-watched` | 不在自选里，跳过 |
| `short-not-allowed` | 没有这么多持仓，也不许卖空 |
| `duplicate` | 同一只票重复下单，只留第一条 |
| `too-many-orders` | 单轮委托数超过上限，后面的丢掉 |
| `position-cap` | 单只仓位到顶，这单买不进 |
| `insufficient-cash` | 现金不够，这单调小或跳过 |
| `too-small` | 金额太小，连一手都凑不齐 |

## 4. 五个预设策略（零 token）

金额口径：策略里说的「15% 现金」「每只 5000 元」都是**本位币**，出口前按 `fx` 折成标的币种。

| id | 名称 | 规则 | 台词风格 |
|---|---|---|---|
| `dca` | 定投 | 只补**没有持仓**的自选，每只买 `config.dcaNotional`（默认 5000） | 「又攒一点，慢慢铺底仓」 |
| `momentum` | 动量 | 当日涨幅 > 0 的前两只，每只 15% 现金 | 「势头不错，跟一档！」 |
| `reversion` | 均值回归 | 当日跌 ≤ -2% 的前两只（跌最狠的在前），每只 15% 现金 | 「跌这么狠，捡一点试试」 |
| `allin` | 梭哈 | 涨幅第一那只，压全部现金（由 30% 仓位上限剪） | 「看好这只，押上！」 |
| `idle` | 躺平 | 不产生委托，按平均涨跌幅说一句 | 「不折腾，躺着最舒服」 |

- 认不出的 id / 缺行情 / 没钱 → 一律安静降级（id 回落 `idle`，不凭空下单）
- 策略台词**不报数字**（「都铺上」这种会被护栏打脸：一手买不起的会被 `too-small` 丢掉）

## 5. 路由契约

### `GET /dsh-stock-pet/decide`

```json
{ "ok": true, "strategy": "dca", "strategies": [{ "id": "dca", "label": "定投", "describe": "…" }],
  "last": { "id": "dec-…", "ts": 1796101200000, "strategyId": "dca", "comment": "…", "accepted": [], "rejected": [], "dropped": [] },
  "recent": [], "tokensUsed": 0, "disclaimer": "纯娱乐模拟盘 · 无真实交易功能" }
```

### `POST /dsh-stock-pet/decide`

请求：`{ "strategy"?: "dca"|"momentum"|"reversion"|"allin"|"idle", "dryRun"?: boolean }`
（`strategy` 缺省用 `config.strategy`）

响应：`{ ok, decision: Decision, account, persisted, disclaimer }`

`dryRun: true` 只算不买（面板与测试都用它看「它会买什么」）。

### Decision 记录（写进 `state.decisions`，环形保留最近 20 条）

```json
{ "id": "dec-mx48a8br-8sl1", "ts": 1796101200000, "source": "manual", "strategyId": "dca",
  "strategyLabel": "定投", "model": "builtin", "tokensUsed": 0,
  "comment": "又攒一点，慢慢铺底仓", "view": "自选平均 0.03%，横着走",
  "intents": [{ "symbol": "us:AAPL", "side": "buy", "qty": null, "notional": 694.44 }],
  "accepted": [{ "symbol": "us:AAPL", "side": "buy", "qty": 1, "price": 354.177, "currency": "USD" }],
  "rejected": [{ "symbol": "sh:600519", "code": "too-small", "message": "…" }],
  "dropped":  [{ "symbol": "sh:600519", "code": "too-small", "message": "…（一手 100 股，约 147036 CNY）" }] }
```

`/snapshot` 顺带下发 `decision`（最近一条）与 `strategies`，面板一屏够用，不多打请求。

## 6. 没做的（下一步）

1. **LLM 自然语言决策**：要选 provider、设每日调用上限、切会话模型时弹 token 确认（docs/01 §9）。
   接的时候只换 `strategies.js` 那一环，护栏与账本一行不动。
2. **定时 / 阈值触发**：`config.decisionTrigger`（manual / session-open-close / interval / volatility）
   字段已在配置里，但 M3 只做手动。定时器属 M4 的表演节奏一起做，避免半成品后台任务。
3. **卖出策略**：护栏支持 `side=sell`（超量裁到持仓、不许卖空），但五个预设策略都是买入型；
   止盈 / 止损 / 再平衡属 M4。
4. **侧栏图标入口**（`sidebar.panellist`）：契约仍未取证。

## 7. 落地记录

| 文件 | 内容 |
|---|---|
| `lib/intent.js` | intent 归一 + 8 条护栏（纯函数） |
| `lib/strategies.js` | 五个预设策略 + `STRATEGIES` 表（config 的 ENUM 直接吃它） |
| `lib/decision.js` | 策略 → 护栏 → 计划（仍不下单） |
| `lib/index.js` | 抽出 `executeOrder()`；新增 `GET/POST /decide`；`/snapshot` 带 `decision` + `strategies`；`STAGE = "M3-decide"` |
| `lib/config.js` | 新增 `strategy`（枚举）/ `dcaNotional`（100–1e7） |
| `lib/store.js` | `state.decisions`（环形 20 条）+ `appendDecision()` + 容错归一 |
| `lib/matching.js` | 导出 `lotSizeOf()`（护栏与撮合共用同一份手数口径） |
| `lib/client.js` | 面板常驻的决策卡（策略名 + 一句话 + 成交/被拒/跳过 + 一键下单），不像持仓/下单那样藏在密度后面；设置卡片加策略与定投金额 |
| `test/intent-smoke.mjs` | 11 组护栏断言（含码表封闭） |
| `test/strategies-smoke.mjs` | 五个策略 + 降级 + 同构 |
| `test/host-smoke.mjs` | 场景六：dryRun 不动账本 / 真跑进账本 / 链自校验 / GET 读回 / 快照带决策 |
| `test/live-m2.mjs` | 新增 4 项 M3 真机检查（策略表、dryRun、躺平、决策后链完整） |

`npm test` 七段全绿；真机 `node test/live-m2.mjs` **21 项全绿**。

### 真机一轮（2026-12-01 13:20，desktop profile）

先重置回 20 万本金，再 `POST /decide {strategy:"dca"}`：

    comment: 又攒一点，慢慢铺底仓      view: 自选平均 0.03%，横着走
    accepted: us:NVDA ×4 · us:AAPL ×1 · us:TSLA ×1 · sz:000001 ×400
    dropped : sh:600519 too-small（一手 100 股，约 147036 CNY）
              hk:00700  too-small（一手 100 股，约 34660 HKD）
    nav 199965.95 · cash 185168.85 · 持仓 4 只 · 哈希链 5 条自校验通过

`/history` 里四条成交的 `strategyId` 都是 `dca` —— 账本记得是谁下的单。

## 8. 已知限制

1. **茅台这类高价股永远买不动**：20 万本金 + 单只 30% 上限（6 万）+ 一手 14.7 万。护栏会明确
   报 `too-small`（一手多少股、约多少钱），不会静默跳过；要不要放宽上限见 docs/05 未决项。
2. **定投每轮都买**：没有「周/月」节拍，靠用户点。节拍器要等触发层（§6.2）。
3. **不做卖出**：持仓只会越堆越多，止盈止损属 M4。
4. **现金口径只认本位币**：`currencyMode=per-market` 时其它币种的钱不计入预算，可能少买
   （撮合层仍会按真实可用现金判，不会超支）。
5. **一轮多单会追加多个净值点**：每笔成交都走 `executeOrder()`（每笔一个 nav point），所以一轮
   3 笔成交就有 3 个点、时间戳很接近。M5 画曲线时要按分钟聚合，否则曲线在决策那一瞬间会抖一下。
