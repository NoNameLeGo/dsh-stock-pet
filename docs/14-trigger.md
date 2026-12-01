# 14 · 触发层（M4 前半截）：什么时候自己跑一轮

> 2026-12-01 落地并真机验证。M3/M3.5 解决「跑一轮怎么决策」，这篇解决「**谁来决定该跑了**」。
> 四档触发 + 两条硬线（休市不跑、1 分钟去重）+ 一条底线（**定时绝不偷偷烧 token**）。

## 1. 四档（config.decisionTrigger）

| id | 名字 | 何时跑 | 备注 |
|---|---|---|---|
| `manual`（默认） | 手动 | 只有你点「让它动一手 / 想一轮」 | 调度器的每一拍都只回「等你自己点」 |
| `interval` | 定时 | 距上次自动跑 ≥ `decisionIntervalMin`（默认 30 分钟） | 只在有市场开市时 |
| `session-open-close` | 开收盘 | 某市场 `open` 标志翻转的那一刻 | **边沿**触发：同一状态不会反复跑 |
| `volatility` | 波动 | 自选里任一只 \|涨跌\| ≥ `volatilityThresholdPct`（默认 5%） | 自带 10 分钟冷却 |

`TRIGGERS` 表在 `lib/trigger.js`，config 的枚举直接吃它的 id，面板下拉也读同一份。

## 2. 两条硬线（写死在纯函数里，不靠调用方记得）

1. **三市场全休市就不跑** —— 夜里每 30 秒算一遍没有意义，也省得空转。
   `manual` 不受影响（人点了就是人点了）。
2. **两次自动触发至少隔 1 分钟**（`MIN_GAP_MS`）—— 配置写错（比如 interval=1 且阈值 0.5%）
   也不会把自己刷爆。

波动触发另有 `VOLATILITY_COOLDOWN_MS = 10 分钟`：大波动通常持续好几拍，不该每拍都跑一轮。

## 3. 底线：定时绝不偷偷烧 token

「不自动烧 token」是 AGENTS.md 的硬约束。落地成两道闸：

- 默认 `decisionTrigger: "manual"` —— 装完根本不会自己跑
- 就算改成定时/波动，只要没勾 **`autoLlmAck`**，调度器只跑**预设策略**（零 token），
  面板上会明写「自动触发还没授权调模型 —— 定时/波动只会跑预设策略」

勾了 `autoLlmAck` 之后仍然受 `dailyCallBudget`（默认 20 次/天）约束，超了直接拒、不调模型。
三道闸互相独立：关着触发什么都不跑；开着触发但没授权只跑规则；授权了还有每日额度。

## 4. 怎么跑起来的

`apply()` 里建一个 `createTriggerRuntime`，每 30 秒醒一次：

```
tick() → getContext()（配置 + markets + 自选行情，走降级链缓存）
       → planTick()（纯函数，返回 fire/reason/openState）
       → fire 时调 onFire()：挑决策方式（见 §3）→ runDecision({ source }) → 写 decisions
```

- 定时器用 **`ctx.get("timer").interval`**（cordis timer 插件），挂在 `ctx.effect` 上，
  插件卸载 / 热重载时一起收掉
- 不用裸 `setInterval`：**测试环境会留一个 30 秒定时器把进程吊住**。
  `start()` 默认只认 `ctx.get("timer")`，要全局兜底必须显式传 `allowGlobal`
- `getContext()` 里行情走 `chain.getQuotes(..., ttl)`：开市 3–5 秒 / 休市 60 秒一换，
  这一拍多半是从缓存白拿，不额外打源

> 踩过的坑：一开始写的是 `ctx.interval(...)`，宿主直接拒激活 ——
> `cannot get property "timer" without inject`。cordis 里**属性访问**要声明 `inject: ["timer"]`，
> 而 `ctx.get("timer")` 是「可选服务」的合规拿法。为了不给插件加硬依赖（没装 timer 就整个不激活），
> 走的是 `ctx.get`。

## 5. 契约

### Decision.source（语义定死）

| 值 | 谁触发的 |
|---|---|
| `manual` | 人点的（`POST /decide`） |
| `schedule` | 定时 / 开收盘 |
| `threshold` | 波动 |

「这一轮是不是模型决策」看 `model` 与 `tokensUsed`，不看 `source`。

### `GET /dsh-stock-pet/decide` 新增 `trigger` 段

```json
{ "trigger": {
    "id": "interval",
    "list": [{ "id": "manual", "label": "手动", "describe": "…" }],
    "intervalMin": 30, "thresholdPct": 5, "autoLlmAck": false,
    "last": { "at": 1796104166937, "firedAt": 1796104137119, "source": "", "reason": "离上一次不到 1 分钟", "armed": false } } }
```

`/snapshot` 里也带同一份（少一个 `list` 以外的字段），面板直接显示「触发：定时 · 上次 13:48 · 离上一次不到 1 分钟」。

### config 新增

| 字段 | 默认 | 说明 |
|---|---|---|
| `autoLlmAck` | `false` | 自动触发时允许调模型。不勾就只跑预设策略 |
| `decisionIntervalMin` | `30` | 定时间隔 / 波动冷却的参考值（1–1440） |
| `volatilityThresholdPct` | `5` | 波动阈值（0.5–50） |

### 设置里的位置

「设置 → 模拟炒股」这张卡片现在分成三块（小标题 + 分隔线）：

    行情      自选股 / 市场开关 / 行情条落点 / 面板宽度
    模拟盘    撮合档位 / 面板密度 / 本金 / 汇率 / 重置 / 轮询 / 免责声明
    决策      预设策略 / 定投金额 / 触发方式（四行开关组）/ 自动调模型授权 / AI 决策方式

**四档触发都在「决策」这块里，一行一档**：单选 + 说明 + 该档自己的参数（定时→分钟、波动→±%），
没选中的那几行参数置灰但仍然可见（不藏），底下一行是「自动触发时允许调模型」的授权勾选。

## 6. 真机验收（2026-12-01 14:03，desktop profile）

| 项 | 结果 |
|---|---|
| 30 秒心跳 | `/decide.trigger.last` 的 `at` 每 30 秒刷新一次 |
| manual | `reason: "手动：等你自己点"`、`armed: false` |
| 切成 `interval` + 1 分钟 | 下一拍真的跑了：`source: "schedule"`、`strategyId: "dca"`、成交 3 笔 |
| 紧接着的一拍 | `reason: "离上一次不到 1 分钟"` —— 去重生效 |
| 切回 `manual` | 立刻停手，账本不再变 |
| 离线 | `node test/trigger-smoke.mjs` 8 组断言全绿（含假定时器、异常不崩、没 timer 时安静降级） |
| 真机总检 | `node test/live-m2.mjs` **30 项全绿** |

## 7. 已知限制

1. **采样精度 30 秒**：`session-open-close` 依赖每一拍对比 `open` 标志，理论上会在开盘后 0–30 秒内触发
   （够用；真要精确到秒得订阅交易所事件，免费源没有）。
2. **波动用缓存行情**：开市 3–5 秒 TTL，所以触发最多晚 5 秒；休市根本不判。
3. **不会自动停止**：定时开着就一直跑（只在开市）。想停就切回 manual —— 面板设置里一键。
4. **一秒内多市场同时开盘只跑一轮**（`session-open-close` 会把翻转的市场合起来说一次）。
5. **没做止盈止损**：那是策略层（预设策略目前都是买入型），属 M4 后半截。

## 8. 下一步

1. **止盈止损 / 目标仓位再平衡**：加进 `strategies.js`，产出 `side: "sell"` 的 intent
   （护栏已经支持卖：不许卖空、超量裁到持仓）。
2. **宠物表演**：`decision.accepted.length` / `rejected[].code` 已经足够驱动 say / anim。
3. **每轮预算**：现在只有每日次数上限；如果以后要按 token 计费，`state.llmUsage.tokens` 已经按天在记。
