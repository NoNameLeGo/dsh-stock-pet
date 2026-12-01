# 18 · M5 回测快进：净值曲线 + K 线缩略图

> 2026-12-01 落地。一句话：**回测不是另写一套交易逻辑，而是把历史日线喂给同一个撮合器**。
> 面板上多了一块「回测快进」：选策略 + 天数 → 曲线 + 六个指标。
> 同时把从 M2 起一直占位的面板密度 C/D 补上了（净值曲线 / K 线缩略图）。

## 一、为什么「快进」只能是同一套代码

回测最容易骗人的地方是**第二份实现**：为了跑得快，另写一套简化的撮合，
于是回测里没有滑点、没有整手、没有 T+1、没有拒单，出来的曲线跟实盘毫无关系。

所以 M5 的第一条设计决定是：`lib/backtest.js` **只做时间推进**，交易动作一律走已有的三件套：

```
matchOrder()（lib/matching.js）→ appendTrade()（lib/ledger.js）→ applyTrade()（lib/portfolio.js）
```

和 `/order`（手动）、`/decide`（策略 / 模型）**一模一样的调用顺序**。
回测跑完还要 `verifyChain()` 自检一遍哈希链 —— 链绿是「这段曲线出自同一本账」的唯一证据，
也是回测能当回归测试用的原因（同输入必得同输出，见 §七 第 4 段）。

三条边界，故意画死：

| 边界 | 做法 | 为什么 |
|---|---|---|
| 不调模型 | 回测只跑预设策略（零 token） | 「不自动烧 token」（docs/05 运行边界 4）。60 天 × 每天一次模型调用是另一个功能 |
| 不写盘 | 独立账户 + 独立账本，跑完就扔 | 回测绝不能污染真实模拟盘；`GET /portfolio` 前后必须一分不差（host-smoke 有断言） |
| 不偷看未来 | 第 t 天只看第 t 天及以前的 bar，昨收取 t-1 根 | 否则整条曲线都是假的（见 §三） |

## 二、数据：东财 push2his 日线

新增 `lib/feeds/kline.js`。**只用东财**，不做跨源降级 —— 原因是运行边界：

- 白名单里的主机是 `push2.eastmoney.com` / `push2his.eastmoney.com` / `qt.gtimg.cn` / `hq.sinajs.cn`
- 腾讯的历史日线在 **`web.ifzq.gtimg.cn`**（另一台主机），不在白名单里
- 加外联目标要先问用户，所以这一版宁可「东财挂了就不画曲线」，也不偷偷扩白名单

接口（2026-12-01 本机实测三市场全通，各 300+ 根）：

```
GET https://push2his.eastmoney.com/api/qt/stock/kline/get
    ?secid=1.600519&fields1=f1,f2,f3,f4,f5,f6
    &fields2=f51,f52,f53,f54,f55,f56,f57,f58&klt=101&fqt=1&beg=20250101&end=20500101
```

字段（**顺序是坑**）：

| 字段 | 含义 |
|---|---|
| f51 | 日期 |
| f52 | 开 |
| **f53** | **收** |
| f54 | 高 |
| f55 | 低 |
| f56 / f57 / f58 | 成交量 / 成交额 / 振幅% |

⚠️ 顺序是「开、**收**、高、低」，不是常见的 OHLC。按 OHLC 解会让每根 K 线都反着画
（收盘价被当成最高价），而且**不报错** —— 只是曲线看着怪。`test/kline-smoke.mjs` 第 1 段专门钉这个。

其它决定：

- `fqt=1`（前复权）**必须**：不复权会在除权日凭空跳空，回测收益直接失真
- `klt=101` 日线
- 美股 secid 没有交易所号时按 105 → 106 → 107 依次试（与行情源同一套候选逻辑，错的市场号只回 `data:null`）
- 缓存 10 分钟（`DEFAULT_TTL_MS`），一只票抓一次就够；取新失败时**退回旧数据**（`stale:true`），不把曲线清空
- 并发抓多只时个别票会回「空 data」：`getMany` 对失败的**顺序补抓一次**（250ms 间隔、最多一轮）。这条是实测踩出来的，见 §八 第 2 条

## 三、回测循环：不偷看未来的三条保证

```
for (const date of window) {
  quotes = 当天收盘价（prevClose = 上一根 bar 的收盘价）
  risk   = planRiskExits(...)            // 风控先于策略
  plan   = planDecision({ risk + strategy })
  plan.intents.forEach(i => matchOrder → appendTrade → applyTrade)
  curve.push({ date, nav: 收盘后净值 })
}
```

三条保证：

1. **昨收只取窗口前一根**（窗口第一天也有涨跌幅），绝不从未来取
2. **当天没 bar 的标的不许交易**：别的市场在过节时，用最近收盘价估值（免得净值跳水），
   但可交易集合（传给策略的 `watchlist`）里没有它 —— 没有当天价格却成交，等于凭空造一个成交价
3. **同一天只有一次决策**：按日推进，天然不会有「盘中看到收盘价」的未来函数

`test/backtest-smoke.mjs` 第 4 段是这条的判据：喂 120 根 vs 喂 80 根（同一窗口起点），
前 80 天的净值必须**逐点相同**。

## 四、指标口径

| 指标 | 公式 | 备注 |
|---|---|---|
| 总收益 | (末净值 - 首净值) / 首净值 | 首净值是**第一个交易日收盘后**的净值（当天成交过就含手续费与滑点） |
| 最大回撤 | max((峰值 - 净值) / 峰值) | 正数百分比；曲线逐点扫一遍 |
| 夏普 | mean(日收益) / std(日收益) × √252 | rf = 0，样本 < 2 或 std = 0 时给 `null`（不硬编 0） |
| 年化波动 | std(日收益) × √252 | 同上 |
| 胜率 | 赚钱的卖出笔数 / 总卖出笔数 | 「这笔卖出相对均价赚没赚」，用 `realized` 的 base 增量判 |
| 躺平基准 | 各标的同一窗口「首收盘 → 末收盘」涨幅的等权平均 | 「什么都不做」的对照 |
| 超额 | 总收益 − 躺平基准 | 跑不赢它说明策略在瞎忙 |

日收益不剔除节假日（按「有 bar 的相邻两天」算），年化用 252 个交易日 —— 够用，不做学术级处理。

## 五、路由契约

### POST /dsh-stock-pet/backtest

请求体（全部可选）：

```
{ "strategyId": "momentum", "days": 60, "initialCash": 200000, "symbols": ["us:NVDA"], "fresh": true }
```

- `days` 默认 `config.backtestDays`（默认 60），夹在 2–250
- `strategyId` 缺省用 `config.strategy`；认不出的 id 由 `pickStrategy` 回落 `idle`
- `symbols` 缺省用配置里的自选（按市场开关过滤），上限 20 只
- `fresh: true` 绕过日线缓存

响应：

```
{
  ok: true, ts, elapsedMs, days, strategyId, requested: [...], missing: [{symbol, error}],
  result: {
    strategyId, strategyLabel, view, comments: [{date, comment}],
    base, initialCash, days, startDate, endDate,
    symbols: [{ symbol, bars, returnPct, kline: [{date,open,high,low,close}] }],
    curve: [{ date, ts, nav, cash, marketValue }],          // 最多 260 点
    metrics: { finalNav, totalReturnPct, maxDrawdownPct, sharpe, volatilityPct,
               winRatePct, trades, wins, losses, rejected,
               benchmarkReturnPct, excessPct },
    rejects: { total, byCode, sample },                     // 走到撮合但被拒
    drops:   { total, byCode },                             // 被护栏砍掉（买不起整手之类）
    fills:   [{ date, symbol, side, qty, price, currency, fee, reason }],  // 最近 30 笔
    ledger:  { trades, seq, chainOk }
  },
  note, disclaimer
}
```

失败时不回 500，而是 `{ ok:false, code }`：`no-bars`（东财没数据）/ `too-short`（凑不出两个交易日）/
`no-symbols`（自选为空）。

`rejects` 与 `drops` **分开数**：前者是撮合拒单（no-quote / insufficient-cash / lot-size…），
后者是护栏在撮合之前就砍了（too-small / not-watched / duplicate…）。
面板上「为什么它今天没动」九成是后者 —— 混在一起会让人以为撮合有问题。

### GET /dsh-stock-pet/backtest

回上一次的结果（内存里，重启即清）+ 日线缓存自检 `kline: { source, ttlMs, cached, symbols }`。
刷新页面不必重跑（60 天 × 6 只要抓一回日线）。

### GET /dsh-stock-pet/kline

`?symbols=us:NVDA,hk:00700&days=60`。回**紧凑**字段（`date/open/high/low/close`），
给缩略图用；缺数据的标的进 `errors`，不影响其它只。

### 快照多了一个字段

`GET /snapshot` 增加 `curve: [{ts, nav}]`（最近 120 个点）—— 面板画实时净值曲线用。
这些点是账本里真实发生的（只在成交 / 出入金时追加，docs/10 已知限制 6），
所以是台阶状曲线，不是连续行情线。为了让「一屏看到曲线」不必多打一个请求，直接塞进快照。

## 六、客户端

零图表库：`sparkPoints()`（折线）与 `klineGeometry()`（蜡烛图）两个纯函数算出 viewBox 坐标，
渲染层只画 `polyline / line / rect` 三种 SVG 元素。两个函数都导出给 `test/client-smoke.mjs` 断言。

面板密度（`panelDetail`）终于有内容了：

| 密度 | 多出来的东西 |
|---|---|
| A / B | 和以前一样（决策卡 / 账户 / 持仓 / 下单 / 流水） |
| **C** | **净值曲线**（折线 + 首尾涨跌） |
| **D** | **C + 60 日 K 线缩略图**（每只自选一根迷你蜡烛，带「刷新」） |
| **E** | **D + 回测卡**（选策略 / 天数 → 曲线 + 八格指标） |

回测卡进面板会先 `GET /backtest` 把上次结果取回来（不重跑），跑完显示
「总收益 / 最大回撤 / 躺平基准 / 超额 / 夏普 / 胜率 / 成交 / 交易日」八格，
底下一行小字标明「同一撮合器 + 同一本哈希账本（链绿）· 零 token · 不碰真实模拟盘」。

## 七、测试

| 文件 | 段落 | 覆盖 |
|---|---|---|
| `test/kline-smoke.mjs` | 8 段 | 字段顺序 / 残缺行与停牌 / 乱序排序 / URL 参数 / 缓存与 TTL / 网络挂了不抛 / 批量部分覆盖 / 常量 |
| `test/backtest-smoke.mjs` | 11 段 | 无数据 / 太短 / 跑通且链绿 / 不偷看未来 / 确定性 / 定投台词 / drops 与 rejects 分开 / 风控先于策略 / 费用与滑点 / 基准与超额 / 天数夹取 |
| `test/host-smoke.mjs` | 新增 1 段 5 条 | `/kline` 紧凑字段与天数裁剪、`/backtest` 跑通、**回测不碰真实账本**、`GET /backtest` 取回上次、自选为空回 `no-symbols` |
| `test/client-smoke.mjs` | 新增 1 段 | `sparkPoints` 坐标范围 / 极值上下位置 / 空与等值序列 / 坏值过滤；`klineGeometry` 涨跌标记 / 影线包住实体 / 停牌 bar 丢弃 |
| `test/live-m5.mjs` | 真机 | 真抓 6 只日线 + 7 个策略各跑一遍 + 打实例路由 |

真机数字（2026-12-01，默认 6 只自选、60 个交易日、20 万本金、semi 档费用）：

| 策略 | 收益 | 最大回撤 | 夏普 | 胜率 | 成交 |
|---|---|---|---|---|---|
| 定投 dca | -0.18% | -1.15% | -0.35 | — | 4 |
| 动量 momentum | -2.57% | -12.08% | -0.35 | — | 25 |
| 均值回归 reversion | -4.77% | -19.23% | -0.38 | — | 19 |
| 梭哈 allin | +4.20% | -7.96% | 0.87 | — | 4 |
| 再平衡 rebalance | -0.47% | -9.20% | -0.01 | 86% | 25 |
| 分批止盈 tiered | 0.00% | 0.00% | — | — | 0 |
| 躺平 idle | 0.00% | 0.00% | — | — | 0 |

同期等权躺平基准 -0.88%。**没有哪个策略稳赢**，这本来就是娱乐插件的正确结论；
但这张表是**真的能复现**的（同一天同一份日线，重跑结果一致）。

## 八、踩到的坑

1. **定投的台词判错了变量**（`lib/strategies.js`）：原写法是
   `if (!intents.length) return { comment: picked.length ? "手里都有了" : "自选都是空的？先加两只" }` ——
   `picked` 是「有行情但没持仓」的票，两种情况下都是 0，于是「手里都有了」永远显示成
   「自选都是空的？先加两只」。回测的台词采样抓到它，顺手改成判 `rows.length`（有行情的票数）。
2. **并发抓日线，个别票回空 data**：6 只同时请求，`us:AAPL` 那次回 `rc:100 + data:null`，
   其它 5 只都正常，单独重跑又好了 —— 分不清限流还是「没有这只」。
   于是 `getMany` 加了「失败项顺序补一次」。回测少一只票等于少一半信息，值得多一轮请求。
3. **`Number(null) === 0`**：`sparkPoints` 最初直接 `Number(value)`，于是 `null` 净值被画成 0 ——
   曲线底部凭空多一个尖。改成先剔 `null / undefined / 空串` 再转数（client-smoke 新增段钉住）。
4. **`query` 不在 handler 作用域**：拿到路由骨架就写 `query.get(...)`，跑起来才发现每个路由自己
   `const query = parseQuery(req)`。host-smoke 立刻 500 —— 属于「先写测试」的收益。

## 九、已知限制 / 下一步

- **日线收盘价成交**：回测不模拟盘中路径（没有分钟线），所以止盈止损只可能在收盘价触发一次。
  「盘中止损比收盘止损更差」这件事，这里体现不出来。
- **T+1 只在 `fillMode=real` 生效**（撮合层的老口径），默认 `semi` 档没有 T+1。
- **不模拟停牌 / 涨跌停排队**：`real` 档的涨跌停检查在回测里照样跑，但没有「挂单排队」的概念。
- **货币池是单池**（`currencyMode=single`）：卖出美股的钱留在 USD 池，买 A 股再按汇率折。
  跟实盘 `/order` 完全一致（口径没有分叉），但也不是真实券商的多币种账户。
- **回测不进快照**：结果是 `POST` 出来的，面板自己存；刷新页面靠 `GET /backtest`，宿主重启就没了。
  想留档的话下一步可以落 `state.json`（要开一段 schema 迁移，暂时不做）。
- **没做「AI 决策回测」**：能算性价比（夏普 vs token 成本），但那是另一个功能，先不烧钱。
