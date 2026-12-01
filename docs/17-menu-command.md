# 17 · 右键菜单「说一句就下单」：自然语言决策

> 2026-12-01 落地，离线全套绿（host-smoke 场景十 + llm-smoke §3b）。
> 承接 docs/15（宠物右键菜单、宠物表演）与 docs/13（AI 决策方式）。

## 一、需求与落点

用户要的是：**宠物右键菜单里加一项「立马决策」**，默认走自然语言（让 AI 认操作），
不输入也能让它自己决策一次。

一个绕不过去的限制：**dsh-pet 的菜单只回 label，拿不到文字**（docs/15 §一.5 的 `/menu/events` 契约，
点击是闩锁）。所以菜单只能当「叫一声」的按钮，真正说话的地方得是我们自己的输入面 ——
右侧面板决策卡里那行输入框。三个环节串起来：

| 环节 | 谁负责 | 具体做什么 |
|---|---|---|
| 叫一声 | 宿主 `handleMenuClick` | 记 `pendingPromptAt`（120 秒过期）+ 让它开口要话 |
| 把面板叫出来 | 客户端 `OverlayHost` → `DockedPanel`/`SideDock` | 收起的面板自动展开，输入框自动聚焦 |
| 说话 | 客户端 `DecisionCard` → `POST /decide { text }` | 空着不写 = 直接让它决定那一轮（等价原来的「让它想一轮」） |

## 二、接口契约

**没有新增路由**，就复用 `/decide`：

    POST /dsh-stock-pet/decide
      body: { text?: string, strategy?: string, mode?: string, dryRun?: boolean }
      text 非空  → 自然语言那一档：strategyId = "llm-command"，Decision.command 存原话
      text 空/缺 → 和以前完全一样（预设策略 or 普通模型决策）

    GET /dsh-stock-pet/decide   → 多两个字段：
        pendingPrompt: { at, ttlMs } | null     菜单刚被点过就非空
        menuLabels: string[]                    菜单全集，面板不必写死

    GET /dsh-stock-pet/snapshot → 多一个 pendingPrompt（面板靠它展开）

**菜单**：`MENU_LABELS = ["看看炒股", "让它决策", "说一句就下单"]`（dsh-pet 限制：每 owner ≤ 20 项、label ≤ 32 字）。

**决策记录**：`Decision.command`（≤ 200 字）。面板上显示成「你说：…」——
事后翻决策记录，才知道它当时把你的话听成什么了。

## 三、提示词：为什么单开一套 `COMMAND_SYSTEM_PROMPT`

原来的 `SYSTEM_PROMPT` 写的是「只能买、不许卖」，那是**策略型决策**的口径（模型自己拿主意）。
玩家说「把 NVDA 卖了」时，这套规则直接把话堵死。新的一套只改四点：

1. **允许卖**，上限是持仓数量（卖空仍然禁止）；
2. **先复述再执行**：comment 里先说「我怎么理解你的话」，再说要做什么；
3. **玩家没提到的票不许动**；
4. **看不懂 / 做不到 → orders 留空 + 反问一句**，不许猜着下单。

正文（`buildPrompt`）多一段【玩家刚才说】+ 一句「听不清就把 orders 留空，在 comment 里反问」。
没开口的那一档完全不受影响（有测试钉住：没开口时提示词里不许出现这一段）。

## 四、AI 没开怎么办（这条最要紧）

默认 `llmMode = "off"`，这时候听不了人话。策略是**明确回绝**：

    { ok: false, code: "ai-off",
      message: "听不懂人话：AI 决策还没开（设置 → 模拟炒股 → AI 决策方式，现在是「不启用」）。这句话没有下单。" }

而且**账本一分不动**（测试里有 NAV 不变的断言）。
为什么不偷偷退回预设策略：他说「把茅台卖了」，我们却按定投买一圈 —— 这比不干活糟糕得多。
ADR-003 说的是「模型只出 intent」，但 intent 的**来源**必须和用户的意思一致。

空话（`"   "`）不算「听不懂」—— 那是「你自己决定吧」，照常走普通那一轮。

## 五、面板

- 决策卡多一行输入框：有字 → 按钮「发」；没字 → 按钮「直接决定」
- AI 没开时不渲染输入框，改成一句提示 + 指向设置（点菜单会听到「我听不懂人话呀…」）
- 有 `pendingPrompt` 时：占位文字变成「它在等你说话：买什么 / 卖什么？」，面板自动展开并聚焦
- 结果卡多一行「你说：…」

## 六、测试

| 文件 | 新增内容 |
|---|---|
| `test/llm-smoke.mjs` | §3b：原话原样进提示词、约束写明「卖出不得超过持仓数量」、新系统提示允许卖且要求反问、**没开口时不许出现这一段** |
| `test/host-smoke.mjs` | 场景十：AI 关时说话 → `ai-off` 且 NAV 不变；开了 AI → 一句话买进 AAPL、`strategyId=llm-command`、`command` 存原话、账本记 `llm-command`；空话退回 `llm`；`pendingPrompt` / `menuLabels` 字段下发 |

跑法：`npm test`（离线，全套绿）。

## 七、已知限制

- **点击是闩锁不是队列**：连点两次只算一次（dsh-pet 语义），`pendingPrompt` 也是覆盖式。
- **面板得能显示**：`tickerPlacement=off` 且侧栏 tab 没打开时，点菜单只会让它说一句话，
  输入框要用户自己开侧栏（docs/15 §一.6 已经证明「桌宠被点击」宿主收不到，这里同一类限制）。
- **一句话只跑一轮**：不做多轮对话（每句话都是独立的一轮），也不做「先卖后买分两步」。
- 花的 token 走同一个 `dailyCallBudget`；额度用完会回 `budget-exhausted`。
- `petVoice` 不念原话，只念它回的 comment。
