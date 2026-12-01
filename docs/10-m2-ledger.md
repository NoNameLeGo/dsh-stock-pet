# 10 · M2 落地记录（撮合 + 账本 + 盈亏 + 出入金）

> 契约在 [docs/09](09-m2-design.md)，本文只记**实测结果、踩到的坑、故意不做的**。
> 定位照旧：纯娱乐模拟盘，无任何真实交易功能（docs/01 §0、ADR-008）。

## 一、这期交付了什么

| 模块 | 行数 | 职责 |
|---|---|---|
| `lib/fx.js` | 72 | 静态汇率表 + 用户覆盖（ADR-013） |
| `lib/matching.js` | 444 | 三档 × 三市场的撮合与费用，14 个拒单码 |
| `lib/ledger.js` | 300+ | 全局单链哈希账本、canonicalJson、verifyChain |
| `lib/portfolio.js` | 400+ | 账户演进、持仓、市值、NAV、四段收益、TWR、replay |
| `lib/store.js` | 320 | `state.json` 原子读写 + 容错归一 + 损坏隔离 |
| `lib/index.js` | +330 | 6 条新路由（order/portfolio/history/cash/reset/verify）、自动换汇 |
| `lib/client.js` | +400 | 账户四段、持仓、下单、成交流水、档位/密度/本金/汇率设置 |
| `test/matching-smoke.mjs` | 521 | 13 段断言，含 14 个拒单码全覆盖 |
| `test/ledger-smoke.mjs` | 400+ | 9 段 29 项，含 TWR 两组判据 |

`npm test` 现在串五段：feed / matching / ledger / host / client，**全绿**。

## 二、state.json 真实形状

```json
{
  "version": 1, "createdAt": 1796019000000, "updatedAt": 1796019180000,
  "account": {
    "base": "CNY", "startedAt": 1796019000000,
    "initialCash": { "CNY": 200000, "USD": 0, "HKD": 0 },
    "cash":        { "CNY": 189128.4, "USD": 0, "HKD": 0 },
    "realized":    { "CNY": 0, "USD": 0, "HKD": 0 },
    "netDeposit":  { "CNY": 250000, "USD": 0, "HKD": 0 },
    "holdings": { "us:NVDA": { "symbol": "us:NVDA", "qty": 10, "avgCost": 150.5652,
      "lockedQty": 0, "lockedOn": "", "openedAt": 1796019100000, "lastTradeAt": 0 } }
  },
  "ledger": { "seq": 2, "lastHash": "…64hex…", "trades": [ … ], "cashflows": [ … ] },
  "navHistory": [ { "ts": 1796019100000, "nav": 199993.2, "cash": 189128.4,
                    "marketValue": 10864.8, "base": "CNY" } ]
}
```

只写 `$DSH_HOME/dsh-stock-pet/state.json` 一个文件；首次运行**不建文件**，等第一次成交或入金才落盘。
写盘走「临时文件 + fsync + rename」；解析失败就把坏文件改名成 `state.json.corrupt-<ts>` 再重建，绝不因为账本坏了拖垮会话。

## 三、撮合成交的硬数字（半真实档，测试里直接断言）

| 场景 | 成交价 | 成交额 | 佣金 | 印花税 | 过户费 | 现金影响 |
|---|---|---|---|---|---|---|
| A 股 600519 买 100 股 @10 | 10.005 | 1000.5 | 5.00（最低 5 元生效） | 0 | 0.01 | -1005.51 |
| A 股 600519 卖 100 股 @10 | 9.995 | 999.5 | 5.00 | 0.4998 | 0.01 | +993.99 |
| 美股 NVDA 买 10 股 @150.49 | 150.5652 | 1505.652 | 1.00（美股 $0.005/股，最低 1） | — | — | -1506.65 USD |
| 港股 00700 买 100 股 @352 | 352.176 | 35217.6 | 10.5653（0.03%，最低 3） | 35.2176（双边 0.1%） | — | -35263.38 HKD |

滑点 0.05%：买入价高于盘口、卖出价低于盘口，方向有断言。`notional` 路径先按最坏成交价估算再对齐整手。

## 四、ADR-013 静态汇率 / ADR-014 自动换汇

- **ADR-013**：M2 不接汇率源。静态表 `fx: { USD: 7.2, HKD: 0.92 }`（1 单位外币 = 多少人民币），设置里可改。理由：出网白名单只有三家行情源，为汇率另开口子 + 另做降级链不值当。
- **ADR-014**：默认 `currencyMode = "single"` 时下单**自动换汇**。不做的话，20 万人民币账户连一股美股都买不了 —— 而默认自选三只都是美股，第一次用就是满屏拒单，这体验没法交。
  实现：撮合前把「本位币能换到多少」临时挂到目标币种让它判现金；成交后按实际成交金额精确换汇。换汇不记 CashFlow、不进 realized（不是出入金，也不是盈亏）。

## 五、已知限制（故意不做的）

1. **卖出外股后现金留在该币种**，不自动换回本位币，也没有手动换汇入口 —— 可以继续买该市场标的。
2. **停牌**：三家免费源没有停牌字段，只能靠 `price === null` 兜；真停牌时会落成 `no-quote` 而不是 `suspended`。
3. **涨跌停**按 `prevClose` 现算，创业板 ST 这类叠加情形按代码前缀（±20%）优先，与交易所细则可能有出入。
4. **节假日不判**（承 docs/06 §五）：节假日被当成开市，表现是多打几次请求、拿到同样的价。
5. **买入费用进现金不进 realized**：`avgCost` 不含费用，卖出时的 `realized` 只扣卖出费用。想算「含双边费用的真实到手」需要再加字段，M3 做绩效报告时再说。
6. **TWR 在无成交日不会自动取点**：只在成交 / 出入金时追加净值点。M5 净值曲线要按日补点。
7. 面板密度 C/D/E 仍是占位（等 M5 的曲线与 K 线）。

## 六、验收（离线可复现）

```bash
npm test        # feed / matching / ledger / host / client 五段
npm run test:feed     # 行情解析与降级链
npm run test:matching # 三档×三市场 + 14 拒单码
npm run test:ledger   # 哈希链 / 重放 / 均价 / TWR
```

`test/host-smoke.mjs` 的场景六完整跑了一遍手动链路（全部离线，行情用假源）：

1. 读配置不写账本 → 2. 买 10 股 NVDA 自动换汇成交并落盘 → 3. 组合里持仓/现金/NAV 对得上 →
4. 入金 5 万后现值 25 万、收益率不跳 → 5. 流水两条 + 哈希链自校验 → 6. A 股 1 股被拒（lot-size）→
7. 出金超额被拒（insufficient-cash）→ 8. 重置需 confirm → 9. 快照带账本摘要。

## 七、下一步（M3 AI 决策）

1. `lib/intent.js`：intent JSON 的 schema 校验 + 确定性护栏（每轮最多 5 单、单只最大仓位 30%、
   现金不足裁剪、标的不在自选则忽略、默认禁卖空）。**LLM 只出 intent，撮合记账一行都不碰**（ADR-003）。
2. `lib/strategies.js`：预设策略（定投 / 动量 / 均值回归 / 梭哈 / 躺平）产出与 LLM **同构**的 intent，零 token。
3. `lib/decision.js`：模型解析顺序（插件设置 → 免费 provider → 复用会话模型）、每日调用上限、失败重试 1 次。
   **token 消耗相关默认关**，开启前告知并获同意（docs/05 运行边界 4）。
4. 路由 `POST /decide`；面板密度 E 显示决策理由气泡。
5. M3 的产物必须复用 M2 的撮合与账本，不另开一套记账。

## 八、真机验收（2026-12-01 12:45，desktop profile / pid 11276）

装机形态改成 junction 后热重载（docs/11），`/ping` 的 `stage` 从 `M1-market` 变 **`M2-ledger`**，
再跑 `node test/live-m2.mjs` 打真实进程的 HTTP 路由，**16 项全绿**：

    ✓ ping 通               pid=11276 node=v24.21.0 stage=M2-ledger
    ✓ stage 是 M2           实际 M2-ledger
    ✓ /session             us=已收盘 · cn=午间休市 · hk=午间休市
    ✓ /portfolio 可读        nav=200000.00 cash=200000.00 持仓 0 只
    ✓ 买入成交                 us:NVDA 10 @ 152.63 USD 费用 1.00 滑点 0.05%
    ✓ 持仓混进组合               qty=10 均价=152.63 市值(本位)=10983.60
    ✓ 现金减少                 200000.00 → 189003.71
    ✓ 净值仍对得上               cash+市值=199987.31 nav=199987.31
    ✓ 入金 5 万               record=2 现值=249987.31
    ✓ 入金不吃收益率              -0.01% → -0.01%
    ✓ 净值涨了入金那么多            200000.00 + 50000 ≈ 249987.31
    ✓ 流水有成交                trades=1 cashflows=1 total=2
    ✓ 哈希链自校验               checked=2
    ✓ A 股 1 股被拒            lot-size
    ✓ 超额出金被拒             insufficient-cash
    ✓ 重置要 confirm          status=400 error=need-confirm

几个值得记下的数：

- **换汇链路真机跑通**（ADR-014）：10 股 NVDA × 152.63 USD = 1526.30 USD，本位扣 10996.29 CNY
  （含 1.00 USD 费用与 0.05% 滑点），市值按 7.1963 折回 10983.60 CNY —— 净值只差费用的口径对得上
- **入金不吃收益率**：`pnlPct` 从 -0.01% 到 -0.01%，`netDeposit` 从 20 万变 25 万，TWR 口径没被稀释
- **哈希链**：2 条记录（1 成交 + 1 出入金）自校验 `checked=2 / ok=true`
- **重载不丢账本**：再热重载一次后 `/portfolio` 仍回 `nav=249987.31`、`us:NVDA×10`，
  `state.json`（2325 字节）由 `lib/store.js` 读写
