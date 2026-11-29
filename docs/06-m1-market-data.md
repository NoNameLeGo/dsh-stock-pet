# 06 · M1 行情落地记录

> 状态：**M1 已落地**（2026-11-28）。三条源真机各跑 20 只标的、三市场全部命中；
> 离线 parser 测试与降级链测试全部通过。M2（撮合 + 账本）尚未开始。

## 一、这一版做了什么

| 能力 | 落地形态 |
|---|---|
| 标的 ID 归一化 | `lib/symbols.js`：`600519` / `NVDA.US` / `hk:700` 等十几种写法收口成 `sh:600519` / `us:NVDA` / `hk:00700` |
| 三家行情源 | `lib/feeds/{eastmoney,tencent,sina}.js`：每家一个纯 `parse*` 函数 + 一个 `fetchQuotes` |
| 降级链 | `lib/feeds/chain.js`：东财 → 腾讯 → 新浪 → last-good 缓存 → 占位，永不空白 |
| 交易时段 | `lib/session.js`：用 `Intl` 现算三市场开闭市（含午休），决定轮询频率 |
| 配置 | `lib/config.js` + `$DSH_HOME/dsh-stock-pet/config.json`，原子写 |
| host 路由 | `lib/index.js`：`/ping` `/capabilities` `/config`(GET+POST) `/quotes` `/session` `/snapshot` |
| client 半 | `lib/client.js`：底部 ticker（3 秒轮一只）+ 右侧栏行情面板 + 设置卡片 |
| 测试 | `test/feed-smoke.mjs`（离线 parser/降级链）、`test/host-smoke.mjs`（路由）、`test/client-smoke.mjs`（槽位/纯函数）、`test/live-quotes.mjs`（真机，可选） |

## 二、数据契约

### 单条行情（三源统一，UI 只认这个形状）

    {
      symbol: "us:NVDA", market: "us", code: "NVDA", name: "英伟达",
      price: 150.49, prevClose: 149.3, open: 151.895, high: 151.98, low: 145.39,
      change: 1.19, changePct: 0.8, volume: 185759641, turnover: 27653075712,
      currency: "USD", digits: 3, source: "eastmoney",
      sourceTime: null, asOf: 1795859808964,
      stale?: true, staleReason?: "last-good" | "no-data" | "error"
    }

约定：

- **缺失值一律 null，绝不用 0 顶替** —— 0 会被 UI 当成真实的零价
- `change` / `changePct` 缺了就由 `price` 与 `prevClose` 现算（东财有时不给 f4）
- `digits` 是显示小数位：东财带 f1（真实小数位），腾讯/新浪不带，回落市场默认（A 股 2 / 美股 2 / 港股 3）
- `stale` 只在「这次没抓到、用的是旧缓存」或「压根没数据」时出现

### 一次取数的信封

    { ok, ts, ttlMs, delayMs, stale, quotes: [...], sources: [{id,label,ok,ms,count,error?}], missing: [...] }

- `quotes` 长度等于请求的标的数，**一个都不会少**
- `sources` 是降级链的流水账，UI 里那行「东财 ✓ 147ms/20 · 腾讯 ○ …」就是它
- `delayMs` = 最新一条陈旧数据的年龄，用来标「数据陈旧 3min」

### 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | /dsh-stock-pet/ping | 探活 + 降级链自检（缓存条数、发现的交易所） |
| GET | /dsh-stock-pet/capabilities | 宠物通道探测（ADR-009） |
| GET | /dsh-stock-pet/config | 配置 + warnings + 文件路径 + 是否已存在 |
| POST | /dsh-stock-pet/config | 补丁式改配置（只传改动的字段），归一化后落盘 |
| GET | /dsh-stock-pet/quotes?symbols=…&fresh=1 | 行情；`fresh=1` 绕过缓存 |
| GET | /dsh-stock-pet/session | 三市场开闭市状态 |
| GET | /dsh-stock-pet/snapshot | 配置 + 时段 + 行情，前端只轮询这一个 |

## 三、真机实测（2026-11-28，周六，行情为 11-27 收盘价）

| 源 | 20 只标的 | 耗时 | 备注 |
|---|---|---|---|
| 东财 | 20/20 | 147ms | 一次请求三市场全命中，含 ETF |
| 腾讯（单独跑） | 20/20 | 335ms | 中文名正常，量额按设计留空 |
| 新浪（单独跑） | 20/20 | 144ms | 必须带 Referer；美股用 `gb_` 前缀 |

复跑方式：

    node test/live-quotes.mjs                                   # 完整降级链
    DSP_ONLY_SOURCE=tencent node test/live-quotes.mjs           # 只验腾讯
    DSP_ONLY_SOURCE=sina node test/live-quotes.mjs              # 只验新浪

## 四、M1 期间新增的决策

### ADR-010 配置自管，不依赖 schemastery

- 背景：docs/01 §二 原计划「host 导出 schemastery Config，设置页自动出表单」。
  但 schemastery 是宿主侧包，插件装进 profile 后不一定解析得到；本插件坚持零构建零依赖。
- 决策：配置存 `$DSH_HOME/dsh-stock-pet/config.json`，由 `lib/config.js` 自己读写 + 校验，
  设置页 UI 在 `lib/client.js` 里自己画，走 `GET/POST /dsh-stock-pet/config`。
- 后果：好处是不依赖宿主包版本、也不受 settings.section 表单能力限制；
  代价是要自己维护表单与校验。校验原则是「能不废就不废」：认不出的值回落默认值 + warning，
  绝不因为一个手滑字段让插件起不来。

### ADR-011 惰性 TTL 轮询，不建后台定时器

- 背景：docs/01 §5 写的是「Scheduler 用 ctx.interval 按时段调频」。
- 决策：M1 改成**按缓存 TTL 惰性刷新** —— 有人来要行情且缓存过期了才去抓；
  TTL 由「请求里是否有开市市场」决定：开市 3s，全休市 60s。
- 后果：没人看面板就完全不出网，插件卸载也不会有僵尸定时器；
  「休市不请求」自然成立（休市 TTL 60s，且价格本来就不动）。
  代价：首个请求会等一次网络（约 150ms），可接受。
  M2 若需要「无人值守自动决策」，再单独引入定时器并挂 `ctx.effect`。

### ADR-012 美股交易所靠「一次带三个候选」探测

- 背景：东财 secid 需要交易所号（105 NASDAQ / 106 NYSE / 107 AMEX），
  但自选股里只有 `NVDA` 这样的代码，不带交易所信息。
- 实测（2026-11-27）：`106.AAPL` 返回 `data:null`，`105.AAPL` 正常 —— 错的市场号只给空，不会给别人的数据。
- 决策：未知交易所的美股代码一次带 105/106/107 三个候选，命中后把市场号记进内存缓存，
  后续只带一个。真机 20 只里 7 只美股的首请求即全部命中。
- 后果：省掉一次额外的「代码 → 交易所」查询接口；代价是首请求 secid 变多（仍在单次 80 只上限内）。

## 五、已知限制 / 刻意不做

| 项 | 现状 | 说明 |
|---|---|---|
| 节假日 | 不知道 | 只判周末与时段。节假日会被当成开市，表现为多打几次请求拿到同样价格，无害 |
| 侧栏图标入口（sidebar.panellist） | 未做 | 该槽位的注册契约本机无法取证（docs/03 §三），且入口要显示「今日盈亏%」得等 M2 账本；M2 再补 |
| 腾讯 / 新浪的量与额 | 腾讯留空 | A 股是「手」、美股是「股」，单位不统一；宁可 null 也不给错一个量级。东财带全量额 |
| 缓存持久化 | 不做 | last-good 只在内存，重启 DSH 后冷启动。行情是秒级数据，落盘没意义 |
| 历史日线 / K 线 | 未做 | 属 M5（回测快进）。东财 push2his 已验证可用（docs/02） |
| 多市场币种换算 | 未做 | M1 只标币种，不做汇率折算；净值口径属 M2 |
| 单次标的数 | 上限 20 | 配置里 MAX_WATCHLIST = 20（M1 判据就是「三市场 20 只」），防止把免费接口当全市场扫描用 |

## 六、验收判据（docs/01 §13 M1）对照

- [x] 东财 feed 落地（含腾讯 / 新浪兜底）
- [x] ticker 条（`conversation.input.dock`，3 秒轮一只；`shell.bottom` 是 single 且被 inspector 占着，见 docs/03 §a2）
- [x] 自选股入口 3 处（底部 ticker / 右侧栏面板 / 设置卡片）；第 4 处 panellist 见上表，M2 补
- [x] 三市场 20 只真机命中
- [x] 断网不空白（全部源挂掉时返回占位行情，HTTP 仍 200，UI 显示「—」）

## 七、下一步（M2 撮合 + 账本）

1. `lib/matching.js`：纯函数 `(order, quote, portfolio, rules) -> {filled|rejected, reason}`，
   三市场规则表按 docs/01 §8；**拒单是正经结果**，要能触发宠物表演
2. `lib/ledger.js` + `lib/portfolio.js`：带 prevHash 的账本、多币种现金、成本、已实现/未实现盈亏
3. `lib/store.js`：`$DSH_HOME/dsh-stock-pet/state.json` 原子写（复用 config.js 的写法）
4. 出入金 CashFlow + TWR/modified Dietz 收益率（docs/01 §7，最容易做错的一处）
5. 面板 B 密度：持仓明细 + 成交流水；设置页加撮合档位与本金
