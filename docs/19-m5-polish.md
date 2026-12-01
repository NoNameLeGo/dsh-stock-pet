# 19 · M5 收尾：AI 入口收口 + 回测留档 + 多币种口径

> 2026-12-01。「AI 默认没接」这件事已经是对的，但**入口和提示还有三处对不上**；
> 顺手把回测结果落了盘、把多币种口径做成能点的开关、把面板密度选择器补到 A–E。

## 一、AI 到底接没接：默认没有

本机真实配置（`$DSH_HOME/dsh-stock-pet/config.json`，2026-12-01 读的）：

```
llmMode: "off" | llmApiKey: 无 | llmProvider: 空 | llmModel: 空 | dailyCallBudget: 20
```

判定口径（三条同时成立才算「接了 AI」）：

1. `llmMode !== "off"` —— 默认 `off`，等价于「只用预设策略，零 token」
2. 有可用凭据 —— `session` / `provider` 两档**不存 key**（走 DSH 自己的 llm 服务）；
   只有 `custom` 才用 `llmApiKey` 或环境变量 `DSP_LLM_KEY`
3. 真的调用 —— 只有当你在面板点「让它想一轮 / 试一次」，或开了自动触发并勾了 `autoLlmAck` 才会出网

装完什么都不动 = 零网络、零 token。这一条从 M3.5 起没变过。

## 二、AI 的入口盘点（这次逐条看过）

| 入口 | 位置 | 状态 |
|---|---|---|
| 决策方式四选一 | 设置 → 模拟炒股 → 决策 → AI 决策方式 | 有：`off / session / provider / custom`，每档带一句人话说明 |
| 复用会话模型 | 同上，选 `session` | 有：只读显示当前 DSH 模型，不存 key |
| 选 DSH 模型分组 | 同上，选 `provider` | 有：provider 下拉 + model 下拉（目录来自 DSH 的 provider 服务） |
| 自定义接口 | 同上，选 `custom` | 有：baseURL / model / key（password 框）+ 环境变量提示 |
| 只让它说 | 同上 | 有：`llmAdvisory`，订单仍来自预设策略 |
| 每日上限 + 今日用量 | 同上 | 有：`dailyCallBudget` + 「今日 N 次 / M tokens」 |
| 试一次 | 同上 | 有：`POST /llm/test` 真发一条最小请求，回 model / tokens / ms |
| 面板里开 AI | 右侧面板决策卡 | **这次补的**：以前只有从宠物右键菜单点进来才出现按钮 |
| 说一句就下单 | 宠物右键菜单第三项 | 有：AI 没开就明确回绝且不动账本（docs/17） |
| 定时/波动自动决策 | 设置 → 决策 → 自动触发授权 | 有：`autoLlmAck` 默认关，没勾就只跑预设策略 |
| key 安全 | `GET /llm`、快照 | 有：只回 `hasApiKey` 布尔，key 永不下发浏览器 |

### 补的三处

1. **面板常驻入口**：决策卡底部原来只有一行灰字「想让它自己拿主意？设置 → …」。
   现在多一颗 **「开 AI」** 按钮（切到 `session`：跟随当前会话模型、不另存 key），
   不点菜单也能开。AI 开着时这一行不出现。
2. **选完就说缺什么**：以前选了 `provider` 却没选 model，只有第一次真调用才 401/404。
   现在设置卡直接写「还差：provider / 模型」或「还差：baseURL / 模型 / key（或环境变量 DSP_LLM_KEY）」。
3. **模型参数**：`llmTemperature`（0–2，默认 0.4）与 `llmMaxTokens`（100–4000，默认 600）补了输入框 ——
   配置与 `GET /llm` 早就有了，只是设置卡没给入口。温度用 `Number.isFinite` 兜底，
   别把用户填的 `0` 当空值顶回 0.4。

## 三、回测留档（state.json v1 → v2）

M5 刚落地时回测结果只活在宿主内存里，重启就没了 —— 那就没法回答「同一策略隔周再跑一次，是运气还是策略」。

**v2 只加不改**：`state.backtests` 数组，环形上限 12 条，每条存摘要与指标（**不存曲线**）：

```
{ at, strategyId, strategyLabel, days, base, initialCash, startDate, endDate,
  trades, chainOk, metrics: { finalNav, totalReturnPct, maxDrawdownPct, sharpe,
                              winRatePct, benchmarkReturnPct, excessPct } }
```

- v1 老文件照常读：`sanitizeState` 里补一个空数组就是迁移，不需要额外分支（已实测：v1 文件读进来 `version 2 / backtests [] / 现金一分不少`，并留一条版本警告）
- `POST /backtest` 成功后 `appendBacktest()` + `books.commit()` 落盘；`GET /backtest` 多回一个 `history`
- 面板回测卡底部显示「留档 N 次 · 最近三条（策略 天数 收益）」，跑完自动刷新
- 为什么不存曲线：一条 60 点的曲线序列化下来比整条摘要大两个数量级，而曲线重跑就有（日线还有 10 分钟缓存）

## 四、多币种口径做成开关

`currencyMode` 的配置项 M2 就在，但设置卡里一直没有入口 —— 用户只能手改 config.json。
这次补了「多币种口径」单选：**单池（自动换汇）** / **各市场分开（不换汇）**，各带一句人话解释。

同时把枚举从 `["single","per-market","notional","usd"]` 收窄成前两个：
后两个是早期占位，**没有任何 code path 读它们**，留在枚举里只会造成「填了 usd 却按 single 跑」。

## 五、面板密度选择器补到 A–E

设置里的密度单选一直只列 A/B/C —— M5 新做的 D（K 线）与 E（回测）在配置里合法、在界面上选不到。
现在五项齐全：`A 行情+总资产 / B +持仓流水下单 / C +净值曲线 / D +60 日 K 线 / E +回测快进`。

## 六、测试

| 位置 | 新增断言 |
|---|---|
| `test/host-smoke.mjs` | 跑一次回测 → `history` 一条；再跑一次 → 两条且顺序是 `["idle","dca"]`；条目的 `chainOk`/`metrics.benchmarkReturnPct` 齐全；**磁盘上 `state.json` 的 `version===2` 且 `backtests.length===2`** |
| 迁移 | 手写 v1 文件 → `openStore()` → 版本升 2、`backtests []`、现金与账本不变、留一条版本警告 |
| `node test/client-smoke.mjs` | 组件仍能渲染、纯函数断言不受影响 |

离线 13 段全绿（`npm test`）。

## 七、已知限制 / 下一步

- 留档**不带曲线**，所以面板只能做「数字对比」，画不了「两次回测叠在一起」。真要叠图得让留档存点，或者点开时重跑。
- 留档是**同一次策略参数**的快照；改了 `dcaNotional` 之类的配置再跑，留档里看不出来当时用的什么参数（要补得给 entry 加 `configDigest`）。
- AI 侧还差：**切到 session/provider 时的「将消耗 token」确认弹窗**（docs/13 的未决项，现在是「默认关 + 每日上限」等效兜底）。
- 侧栏图标入口 `sidebar.panellist` 仍未取证：本机 DSH 安装态是 `app.asar` 归档，`ops_glob`/`grep` 进不去，得等有源码 checkout 或宿主文档。
