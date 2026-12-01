# 16 · M4 收尾（策略）：目标仓位再平衡 + 分批止盈

> 2026-12-01 落地，`npm test` 离线全套绿（十一支冒烟 + host-smoke 场景九）。
> 同属 M4 的前两篇：docs/14（触发层）、docs/15（宠物表演 + 止盈止损）。

## 一、补这两个策略的理由

M3 的五个预设策略（定投 / 动量 / 均值回归 / 梭哈 / 躺平）**全是买方策略**：
护栏（`intent.js`）和账本（`ledger.js`）从 M2 起就支持卖出，但没有任何策略会主动卖。
组合层面因此缺两件事：

| 缺的能力 | 症状 | 本轮的补法 |
|---|---|---|
| 仓位失衡 | 涨得好的那只越涨越重，风险全压在一只上 | `rebalance` 把每只拉回目标权重 |
| 只想落一部分袋 | 要么不卖、要么全清（`takeProfitPct` 是一次清仓） | `tiered` 每涨一档卸一层 |

分工一行没动：`strategies.js` 出 intent → `intent.js` 护栏 → `index.js` 记账（ADR-003）。

## 二、`rebalance`：目标仓位再平衡

```
目标 = nav × targetPositionPct%          （默认 15%）
死区 = 目标 × rebalanceBandPct / 100     （默认 3%，即 ±450 元/15 万净值）
持仓市值 > 目标 + 死区 → 卖出超出部分（按整手取整）
持仓市值 < 目标 - 死区 → 买入差额
```

四条实现约束，都是刻意的：

1. **卖单排在买单前面**。护栏按顺序扣现金，只有卖单先过一遍，回笼的钱才算得进本轮
   （见 §三）。`index.js` 的 `for (const intent of plan.intents)` 是顺序执行的，
   所以「先减超配、再补低配」在成交层面也真的按这个顺序发生。
2. **死区**（`rebalanceBandPct`）是为了省手续费。不设死区的话，每轮都会为了几十块钱来回倒，
   佣金 + 印花税 + 滑点会把再平衡的收益吃掉。
3. **只打理自选**：`tradable()` 只认「在自选里且有行情」的票。自选外又没行情的持仓不碰 ——
   不知道现价就不猜，和 `risk.js`「没行情就跳过」是同一个判断。
4. **一轮最多动 `maxOrdersPerRound` 只**（默认 5）。6 只自选全乱的情况下不会一口气甩 6 单。

边界：`nav <= 0`（还没估值）直接不动；一手都凑不齐的差额不下单（护栏会报 `too-small`，
面板上能看到是「一手多少股、约多少钱」）。

## 三、护栏唯一的改动：卖出回笼的钱算进本轮现金

**改之前**：`applyGuardrails()` 的 `cashLeft` 只从 `account.cash[base]` 起算，
卖单不增加它。于是再平衡的买单会被全部判 `insufficient-cash` —— 再平衡只能卖、不能买，
功能等于废掉一半。

**改之后**（`intent.js` 的 sell 分支）：

```js
if (price && price > 0) {
	const sellQty = intent.qty !== null ? intent.qty : Math.floor(intent.notional / price)
	if (sellQty > 0) cashLeft = round2(cashLeft + toBase(sellQty * price, ccy, base, fx) * SELL_PROCEEDS_HAIRCUT)
}
```

- `SELL_PROCEEDS_HAIRCUT = 0.995`：给佣金 / 印花税 / 滑点留余量。宁可买少一点，
  也不要让撮合层去拒单（拒单会写进 `decision.rejected`，用户看到的是一堆失败）。
- **顺序敏感是刻意的**：买单排在卖单前面时，买单按旧现金算（保守），不会透支。
  这条在 `test/intent-smoke.mjs` §12 里有正反两个用例钉住。
- 残留风险：卖出被撮合拒（如停牌）→ 后面的买单可能 `insufficient-cash` 被拒。
  这是**拒单**而不是错账：账本永远只记真实成交。

## 四、`tiered`：分批止盈

```
档位 k = floor(浮盈% / tierStepPct)       （默认每档 +10%）
已卸档数 n = 账本里「这只票 + take-profit-tier + sell」的成交条数
k > n → 卖出现在持仓的 tierSellPct%（默认 34%）
```

三处刻意的保守：

1. **一轮最多补一档**。跳空暴涨到 +50% 时，账面该到第 5 档、账本里 0 条 —— 这一轮也只卸第 1 档，
   逐档落袋才叫「分批」。下一轮再补第 2 档。
2. **不足一手就卖一手**。A 股 100 股一手，200 股 × 34% = 68 股，向下取整成 0 股会被撮合以
   `lot-size` 拒掉。所以「算出来不足一手」时卖一手（港股同理按 `lotSizeOf`）。
3. **已卸几档从账本数，不另存状态**。账本是 append-only 的真相源（docs/09 §3），
   重算永远比同步两份状态可靠：少一个要归一的字段、少一处漏写、少一次 schema 迁移。
   代价只是每轮扫一遍 `trades`（几十条）。

和 `risk.js` 的止盈是两码事，别混：

| | `takeProfitPct`（风控） | `tiered`（策略） |
|---|---|---|
| 归属 | `risk.js`，**每轮都跑**，不管这轮用哪个策略 | `strategies.js`，只在选中它时跑 |
| 动作 | **一次清仓** | 按档位分批卖，每档一个比例 |
| 账本 strategyId | `take-profit` | `take-profit-tier` |
| 意图 | 挂了就走，不看策略在想什么 | 涨到档位才动 |

> 两个同时配也安全：`riskIntents` 排在策略意图前面，同一只票的第二次卖出会被护栏的
> `duplicate`（键是 `side:symbol`）挡掉 —— 全清优先，分批让位。

## 五、配置与面板

新增 4 个字段（`lib/config.js`，都有 `clampNumber` 夹取，认不出的值回落默认）：

| 字段 | 默认 | 范围 | 只影响 |
|---|---|---|---|
| `targetPositionPct` | 15 | 1–100 | `rebalance`：每只的目标权重（nav 的百分比） |
| `rebalanceBandPct` | 3 | 0–50 | `rebalance`：死区，偏离百分比的容忍带 |
| `tierStepPct` | 10 | 0–1000（0 = 关） | `tiered`：每涨这么多卸一档 |
| `tierSellPct` | 34 | 1–100 | `tiered`：每档卖当前持仓的百分比 |

面板侧**零改动**就多了两个策略选项：`GET /snapshot` 与 `GET /decide` 下发的
`strategies` 表直接来自 `lib/strategies.js` 的 `STRATEGIES`（唯一事实源），
单选组是遍历它渲染的。设置卡「决策」组补了两行输入（目标仓位 + 死区、每档 +% + 每档卖 %）。

## 六、测试

| 文件 | 新增内容 |
|---|---|
| `test/strategies-smoke.mjs` | §6 再平衡（43200 → 26 股这笔账手算钉死、死区不动手、`maxOrders` 截断、没 nav 不动）、§7 分批止盈（第 1/2 档、档位追上就不卖、A 股不足一手卖一手、档位 0 = 关） |
| `test/intent-smoke.mjs` | §12 卖出回笼：先卖后买两条都过闸；反证把买单放前面 → 同一个买意被打到 138.89 USD（顺序敏感钉死） |
| `test/host-smoke.mjs` | 场景九端到端：定投铺底 → 目标压到 1% → 卖单排 `intents[0]` → 真的成交 → `/history` 记 `strategyId=rebalance` → `/verify` 哈希链自校验；策略表 7 项 |

跑法：`npm test`（离线，全套绿）。

## 七、踩到的坑

1. **`planDecision` 忘了把 `nav` 传给 `runStrategy`**。现象很迷惑：`strategies.js` 直接调
   有 5 条 intent，走 `planDecision` 却 `generated: 0`、`dropped: []`（空得毫无线索）。
   定位靠 `plan.comment` —— 台词是「账户还没估值，先别乱动」，一看就知道是 nav 没进去。
   教训：**策略的 comment 不只是给宠物念的，也是最好用的诊断口**。
2. **一手整手**：34% 折算成 68 股 → 撮合 `lot-size` 拒单。改成「不足一手就卖一手」，
   并在 `strategies-smoke` 里钉住 200 → 100。
3. **档位记忆**：第一版想在 `state` 里加 `tiers` 字段，被 store 的归一化成本劝退 ——
   改为从账本数条数，纯函数、无迁移。

## 八、已知限制 / 下一步

- 再平衡的买卖都按**本位币折算**（`currencyMode=single`），实际成交价有换汇与滑点偏差；
  死区能吃掉一部分，但别把 `targetPositionPct` 设得太细碎。
- `tiered` 的每档比例是「当前持仓」的百分比：多次加仓后每档的绝对卖出量会变大。
  想要「按初始建仓量分批」得再引一份建仓基线，本轮不做。
- 目标仓位 15% × 6 只 = 90%，剩下 10% 是安全垫 —— **不强制满仓**是刻意的（留现金给风控与机会）。
- 下一步：M5 回测快进（同一撮合器喂历史 bar + 净值曲线 / K 线缩略图）。
