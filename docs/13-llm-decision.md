# 13 · AI 决策方式（M3.5）：三档可选，**默认一档都不启用**

> 2026-12-01 落地并真机验证。M3 的预设策略（零 token）之上，加了三种「让模型说」的方式。
> 装完默认 `off`，由用户在 设置 → 模拟炒股 → AI 决策方式 里自己选 —— 没有任何一路会自动开始烧 token。

## 1. 四种方式

| id | 名字 | 怎么走 | 要填什么 | 花 token |
|---|---|---|---|---|
| `off` | 不启用（**默认**） | 只用预设策略（定投/动量/均值回归/梭哈/躺平） | — | 不花 |
| `session` | 复用会话模型 | DSH 的 `agentDefaultModel.currentSelection()` → `llm.stream()` | 不用填，跟着你当前会话的模型走 | 花 |
| `provider` | 选 DSH 模型分组 | `llm.listProviders()` / `listModels()` → `llm.stream()` | 选一个 provider + model | 花 |
| `custom` | 自定义接口 | 直接 `POST {baseURL}/chat/completions`（OpenAI 兼容） | baseURL / model / key | 花 |

`provider` 的列表**就是 DSH「设置 → 模型」里那几组**（本机实测：`deepseek-official` / `deepseek-account` /
`ff` / `workbuddy`），所以「自己加的自定义接口」也在这条路上 —— 用户在 DSH 里配过的，插件直接用，
不重复填一遍 key。

另有一个正交开关 **`llmAdvisory`（只让它说，不让它下单）**：模型只产出 comment / view，
订单仍由预设策略出。最便宜的试水方式，真机验收就是这么跑的。

## 2. 为什么不自己存 key（前两档）

`session` 与 `provider` 的请求走 **DSH 的 `llm` 服务**：provider 路由、凭据解析、重试策略、流式chunk
全由 DSH 负责，插件只提供 `{provider, model, messages, system}`。所以：

- 插件**不接触任何 API key**，`config.json` 里不会有它
- 换模型 = 改 DSH 设置，不用改插件
- 自定义 provider 的凭据由 DSH 的 `credentials` 服务管，插件看不到

只有 `custom` 模式才会碰 key，规则是：

1. **优先读环境变量** `DSP_LLM_KEY`（配置里 key 留空）
2. 配置里的 key 只是兜底，写进本机 `config.json`
3. **key 永不下发浏览器**：`GET /config`、`/snapshot` 一律把 `llmApiKey` 抹成空串，
   只回 `hasApiKey: true/false`（本机也不行 —— 页面 JS 能读到）
4. 面板上「留空 = 不改已存的 key」，避免保存一次就把 key 清掉

## 3. 契约

### config（新增字段，默认值）

```json
{
  "llmMode": "off",
  "llmProvider": "",
  "llmModel": "",
  "llmBaseUrl": "",
  "llmApiKey": "",
  "llmAdvisory": false,
  "llmTemperature": 0.4,
  "llmMaxTokens": 600,
  "dailyCallBudget": 20
}
```

`llmTemperature` 夹 0–2，`llmMaxTokens` 夹 100–4000，`dailyCallBudget` 夹 0–1000（0 = 不限）。

### `GET /dsh-stock-pet/llm`

```json
{ "ok": true, "mode": "off",
  "modes": [{ "id": "off", "label": "不启用", "describe": "…" }],
  "options": { "available": true, "providers": [{ "id": "workbuddy", "name": "WorkBuddy", "models": [{ "id": "cn:deepseek-v4.1-flash", "name": "…" }] }] },
  "session": { "provider": "workbuddy", "model": "cn:deepseek-v4.1-flash", "reasoningEffort": "max" },
  "provider": "", "model": "", "baseUrl": "", "hasApiKey": false, "apiKeyEnv": "DSP_LLM_KEY",
  "advisory": false, "temperature": 0.4, "maxTokens": 600,
  "usage": { "date": "2026-12-01", "calls": 0, "tokens": 0 }, "budget": 20 }
```

拉不到模型的 provider 会降级成 `models: []`（面板转成手填 model id），不让整页空掉。

### `POST /dsh-stock-pet/llm/test`

会真发一次最小请求（面板按钮写明「试一次（少量 token）」）。响应带 `ok / provider / model / text /
usage / ms / code / message / usageToday`，并**计一次用量**。

### `POST /dsh-stock-pet/decide`

请求可带 `mode` 临时覆盖配置（`{ "mode": "session" }`），响应多两个字段：

```json
{ "ok": true, "decision": { "source": "llm", "model": "workbuddy/cn:deepseek-v4.1-flash", "tokensUsed": 1496, "…": "…" },
  "llm": { "mode": "session", "calls": 1, "tokens": 1496, "provider": "workbuddy", "model": "cn:deepseek-v4.1-flash", "ms": 8200 },
  "usage": { "date": "…", "calls": 2, "tokens": 1262 } }
```

预算用完时**不调模型**直接回 `{ ok:false, code:"budget-exhausted", usage, budget }`。

### Decision 记录

`source` 从 `"preset" | "llm"`；`model` 是 `provider/model` 或 `builtin`；`tokensUsed` 累计本轮 token。
账本里 `Trade.strategyId` 分别是 `llm` / `llm-advisory` / 预设策略 id —— 事后能分清「这单是谁下的」。

### `state.llmUsage`

`{ "date": "YYYY-MM-DD", "calls": n, "tokens": m }`，跨天自动归零（按本机日期）。

## 4. 一轮模型决策怎么走

1. 抓自选行情 + 算账户视图（**同一次请求**，护栏要 NAV）
2. `buildPrompt()`：账户四段 / 持仓 / 自选行情（名称·价格·涨跌）/ 最近 5 笔成交 /
   「最多 N 单、单只 ≤ M%」/ 只能买自选 / 只许买不许卖空
3. `llm.complete()` → 纯文本
4. `parseDecision()`：剥 ```json 围栏 → 抠第一个完整 JSON 对象（字符串里的括号不算）→ 归一 orders
5. **解析失败重试 1 次**（附一句「上次不是 JSON」）；再失败 → 记用量、跳过本轮，不瞎下单
6. 订单进 M3 的同一套护栏（`planFromIntents`）→ `executeOrder()` 逐单撮合记账
7. 写 `state.decisions` + 记用量

`llmAdvisory` 打开时第 6 步的订单换成预设策略产出的，模型的文字仍然照用（`strategyId: "llm-advisory"`）。

## 5. 省钱与安全

| 闸 | 行为 |
|---|---|
| 默认关 | `llmMode: "off"`，装完不会自己花一分钱 |
| 每日上限 | `dailyCallBudget`（默认 20 次/天，0=不限）；用完直接拒，不调模型 |
| 解析失败重试 | 只重试 1 次，两次都计用量（钱已经花了） |
| 只让它说 | `llmAdvisory`：模型出观点，下单仍由确定性策略做 |
| key 不外泄 | `/config`、`/snapshot` 抹掉 `llmApiKey`；只回 `hasApiKey` |
| key 优先级 | 环境变量 `DSP_LLM_KEY` > 配置里的值 |
| 出网 | 只有 `custom` 模式会直连用户填的地址；前两档走 DSH 自己的通道 |

## 6. 真机验收（2026-12-01，desktop profile）

| 项 | 结果 |
|---|---|
| `GET /llm` | `options.available: true`，读到 4 组：`deepseek-official` / `deepseek-account` / `ff` / `workbuddy` |
| 会话模型 | `workbuddy / cn:deepseek-v4.1-flash / reasoningEffort=max` |
| `POST /llm/test {mode:"session"}` | ✔ `连通正常` · 47 tokens · 1264 ms |
| 只让它说一轮 | `comment「账户还在盈亏线附近，小仓试水别心急！」` · `view「科技股情绪回暖，腾讯跌3%或可逢低小试」` · 1215 tokens · 0 委托 |
| 真跑一轮 | `comment「腾讯跳水，我趁机捡点便宜货！」` · `intents: us:NVDA 1200 USD` · 成交 NVDA×7@152.63 · 1496 tokens |
| 护栏接管 | 模型自己提的 `hk:00700` / `sh:600519` 被 `too-small` 丢掉（一手买不起）—— 模型说错话不会变成脏单 |
| 用量 | `usage { calls: 2, tokens: 1262 }` 落盘，面板显示「今日 2/20」 |

验收完把 `llmMode` 改回 `off`（默认那档），避免后台自己花钱。

## 7. 还能加的模式（先不做，列出来备选）

1. **本地模型 / Ollama**：`custom` 填 `http://127.0.0.1:11434/v1` 即可，不需要新代码。
2. **只读评论员**：已做成 `llmAdvisory` 开关，不需要新模式。
3. **定时 / 阈值触发**：`config.decisionTrigger` 字段在，但没做调度器 —— 它会放大 token 消耗，
   要跟「每日上限 + 明确告知」一起做，属 M4。
4. **让子 agent 决策**（`subagents` 服务）：太重，且和「一轮几百 token 的小决策」不匹配。
5. **多模型投票 / 自省**：好玩但成本翻几倍，等 M5 回测能算清性价比再说。
6. **会话里代它下单**：用户在聊天里说「买点英伟达」，由 agent 调 `/order`。这条路现在就能走
   （已有 `/order` 路由），不用新模式。

## 8. 已知限制

1. **custom 模式只实现 OpenAI 兼容的非流式 `chat/completions`**；Anthropic 原生协议没接（用中转即可）。
2. **`provider` 模式下模型列表可能为空**（有的 provider 不实现 `listModels`），面板会让你手填 model id。
3. **一轮最多 20 条 intent**（解析上限），护栏再按 `maxOrdersPerRound` 砍。
4. **不做多轮对话**：每次决策都是独立的一次请求，不带历史（省 token，也避免越聊越贵）。
5. **模型的"理由"只能进 `Trade.reason`（≤60 字）**，长论证会截断。
