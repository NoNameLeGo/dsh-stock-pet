# 15 · M4 后半截：宠物表演联动 + 止盈止损

> 2026-12-01 落地并真机验证。前半截（触发层）在 docs/14；这篇是「真的让大肥鱼说话」和
> 「该卖的时候自己卖」。

## 一、宠物表演（lib/pet.js）

### 1. 只走 dsh-pet 已暴露的 HTTP 路由（ADR-001）

真机取证后确认的调用形状（**和 docs/03 的旧记录有两处出入，以这篇为准**）：

    POST /dsh-pet-7340/broadcast?pet=<id>&surface=any
         body: { text, duration, anim: boolean, speak: boolean }

    POST /dsh-pet-7340/anim?pet=<id>&surface=any
         body: { name }

三处坑，都是真机撞出来的：

| 坑 | 现象 | 正解 |
|---|---|---|
| `pet` 放错位置 | 回 `pet-required：pet 必填` | `pet` 是 **query 参数**，不是 body 字段 |
| 少了 `surface` | 回 `bad-request：surface 必填` | 必带 `surface=any`（不挑 web / desktop） |
| 桌宠是「隐藏」状态 | 回 `pet-not-displayed` | 这是 dsh-pet 的正确行为：**退避 5 分钟**再试，不刷屏 |

### 2. pet id 不能写死

本机 `$DSH_HOME/dsh-pet/main-config.jsonc` 里的 id 是 **`main`**（名字「蓝毛小女仆」），
docs/03 早期记录的 `whale-girl` 早就不存在了。所以解析顺序是：

1. `config.petId`（面板可填，默认空 = 自动）
2. 读 dsh-pet 的 `main-config.jsonc` 拿 `pets[0].id`（只读，JSONC 去掉注释后解析）
3. 兜底 `main`

> JSONC 去注释必须按状态机扫，不能用正则 —— `"http://x//y"` 这种字符串里的 `//` 会被正则剪断
> （第一版就是这么把 URL 剪掉的，测试里留了这条用例）。

### 3. 动画名也要「读，不要猜」

dsh-pet 的动画白名单来自**它自己的素材配置**（`dsh-pet/assets/config.jsonc` 的 `animations`），
本机是中文名：`点击回应-开心跃动`、`点击回应-元气挥手`、`待机呼吸休闲`…

`discoverAnimNames()` 的查找顺序：

1. `<本包>/../dsh-pet/assets/config.jsonc`（正常装进 profile 时的兄弟包路径）
2. `$DSH_HOME/profiles/*/node_modules/dsh-pet/assets/config.jsonc`（开发态本包是 junction 到仓库时用）

挑候选的顺序：`clicks`（点击回应）里带「开心 / 笑 / 跃 / 元气 / 兴奋」的排最前 → 其余 clicks →
`idle` → `turn` → `moves.actions`。找到就**试第一个**，成功就记住，下次直接用；全失败就只说话
（`learnedAnim = null`，不再每轮打一串 404）。

### 4. 什么时候表演

`announce(decision)`：**有成交 → 点一个庆祝动画 + 说台词；没成交 → 只说台词；什么都没发生 → 闭嘴**。
台词就是这一轮的 `decision.comment`（策略 / 模型 / 风控各说各的）。
`config.petEnabled = false` 直接关掉；`config.petVoice` 决定要不要念出来（默认不念）。

任何一步失败只降级（返回 `ok:false`），绝不影响账本；最近一次结果放在 `GET /decide` 的 `pet` 字段里，
面板/排查都能看出「为什么宠物没说话」（`pet-not-displayed` / `network` / `http-404` 一目了然）。

### 5. 右键菜单入口（2026-12-01 补）

宠物的右键菜单是**第三方可注册**的：dsh-pet 提供了三个端点（真机取证，`src/host/menu.ts`）：

    POST   /dsh-pet-7340/menu/item     body { owner, labels: string[], target?: "web"|"desktop"|"both" }
    GET    /dsh-pet-7340/menu/events?owner=<owner>&wait=<ms≤10000>   → { events: { label: petId|null } }
    DELETE /dsh-pet-7340/menu/item?owner=<owner>

语义要点：**owner 级整体覆盖**（每次给完整列表，不留僵尸项）、**查询即清空**（一个 owner 只能有一个消费者）、
点击是闩锁不是队列（连点两次只看到一次）、owner 最多 32 个、每 owner 最多 20 项、label ≤ 32 字。

> 2026-12-01 追加第三项 **「说一句就下单」**（自然语言下单）。菜单只回 label、拿不到文字，
> 所以它只负责「叫一声」，真正的输入框在右侧面板的决策卡里，详见 **docs/17**。

所以本插件注册了两项（`owner = "dsh-stock-pet"`）：

| 菜单项 | 点它发生什么 |
|---|---|
| 看看炒股 | 宠物报一句账户概览：「现值 20.0 万，+0.00%，持仓 0 只」 |
| 让它决策 | 立刻跑一轮决策（等于面板上那个按钮），成交后照常表演 |

实现细节：

- 每 5 秒 `GET /menu/events` 一次（`wait=0` 短轮询，不挂长连接）；注册放在同一拍里做，
  失败了下一拍重试 —— dsh-pet 可能比我们晚加载
- 拿到点击后按 label 分流；异常只记 warn，绝不把轮询带崩
- 插件卸载 / 热重载时 `clearMenu()` 把自己的菜单项注销（菜单是内存态，不清会留僵尸项）

真机验收：

    state.sections.menu.items = [
      { owner: "dsh-pet-baifan",  label: "吃白饭",   target: "web"  },
      { owner: "dsh-stock-pet",   label: "看看炒股", target: "both" },
      { owner: "dsh-stock-pet",   label: "让它决策", target: "both" } ]

点「看看炒股」→ 5 秒内宠物说「现值 20.0 万，+0.00%，持仓 0 只」；
点「让它决策」→ 跑一轮定投（成交 4 笔）+ 宠物说台词 + 点「点击回应-开心跃动」。

### 6. 「点一下鱼看账户」——能做到什么，做不到什么

用户要的是「点击宠物 → 第一句话报账户」。**做不到**，原因写清楚（实测）：

- dsh-pet 的点击回应完全在**渲染端本地**完成：播 `animations.clicks` 里的动画、不写宿主状态、
  不发任何请求（它的客户端整个 bundle 只用了 `/pic/<file>` 与 `/lock/release` 两个端点）
- 实测：空闲 12 秒里 `pets.<id>.anim` 叶子**纹丝不动**（那次的值还是我们自己调 `/anim` 写的），
  说明渲染端的动画不进宿主状态 —— 没有可侦听的「被点击」信号
- 改它源码加钩子 = 违反 ADR-001（不改 dsh-pet），不做

能做的三件等效的事（都做了）：

| 入口 | 行为 | 开关 |
|---|---|---|
| **面板里点 🐟** | 气泡显示「现值 20.0 万 · +0.00% · 持仓 0 只」，8 秒后回到默认文案 | 常开 |
| **右键菜单「看看炒股」** | 桌面宠物直接说出同一句话 | 常开 |
| **宠物播报账户（秒）** | 每 N 秒把同一句话挂到桌面宠物气泡上（刚决策过避让 20 秒） | `petSummarySec`，**默认 300 = 每 5 分钟一次**，0 = 关 |

三处用的是**同一句**（`portfolioLine()`），口径不分叉。真机验过：
`petSummarySec = 300` 时重载后第一拍就播一次（`duration` 封顶 15 秒），
之后 14 秒内 `say.counter` 一动不动 —— 按秒节流生效，不会 5 秒刷一次。

## 二、止盈止损（lib/risk.js）

**风控先于策略与模型**：不管这一轮是谁在拿主意，先看有没有该止盈止损的。

| 配置 | 默认 | 口径 |
|---|---|---|
| `takeProfitPct` | 0（关） | 相对**持仓均价**的浮盈百分比，达到就**清仓** |
| `stopLossPct` | 0（关） | 相对持仓均价的浮亏百分比（存正数，10 = -10%），达到就清仓 |

- 没有行情（`price` 为 null）→ 跳过：不知道现价就没法判盈亏，宁可不动
- 零仓位 / 均价为 0 → 跳过
- 顺序稳定：先止盈后止损，同类按 symbol
- 产出的就是普通 intent，走 M3 那套护栏（不许卖空、超量裁到持仓）与同一条记账路径
- **账本 `strategyId` 记 `take-profit` / `stop-loss`**（不是 plan 的策略 id）—— 事后翻账本知道每笔是谁下的
- 风控真的成交时，台词会改成「止盈止损动了 N 笔，先落袋」，不然宠物会一边清仓一边念「躺着最舒服」

```
runDecision:  planRiskExits() ─┐
                               ├─→ applyGuardrails() ─→ executeOrder() ×N ─→ 账本 + 宠物
              strategies/LLM ──┘
```

## 三、真机验收（2026-12-01 14:35，desktop profile）

| 项 | 结果 |
|---|---|
| 定投一轮（成交 4 笔） | 宠物状态 `pets.main.say = { text: "又攒一点，慢慢铺底仓", duration: 6000, anim: true }` |
| 动画 | `pets.main.anim = { name: "点击回应-开心跃动", playbackId: "pb-…" }` —— 从素材配置里读出来的真名 |
| 止损一轮（`stopLossPct: 0.01`） | 4 只持仓全清：`sz:000001 / us:AAPL / us:NVDA / us:TSLA` 全部 `sell`，持仓归 0 |
| 风控台词 | 那一轮 `comment` 变成「止盈止损动了 4 笔，先落袋」 |
| 账本归属 | `/history` 里这些单 `strategyId = stop-loss` |
| 宠物失败降级 | 无 origin / 网络炸 / 404 都返回 `ok:false`，决策照常落账 |
| 离线 | `pet-smoke` 7 组 + `risk-smoke` 6 组，全绿；`npm test` 十一段全绿 |
| 真机总检 | `node test/live-m2.mjs` **30 项全绿** |

## 四、已知限制

1. **桌宠必须处于显示状态**才会表演；隐藏时 dsh-pet 回 `pet-not-displayed`，我们退避 5 分钟（不是 bug）。
2. 动画名依赖 dsh-pet 的素材配置；换了宠物包 / 改了动画名，第一次会重新试一遍（最多 8 个候选）。
3. `broadcast` 的 `anim` 是布尔开关（联动 dsh-pet 自己的动画），**不是动画名**；具体动画走 `/anim`。
4. 止盈止损是**清仓**，不做分批减仓（M5 回测里再谈比例）。
5. 卖出的钱留在原币种（承 docs/10 已知限制 1）。
6. 定时触发 + 止盈止损同时开时，一轮可能既卖又买（风控先卖，策略再买）—— 这是有意的。

## 五、下一步

1. **M5 回测**：同一撮合器喂历史 bar，净值曲线 + K 线缩略图。
2. **分批止盈**（卖一半 / 阶梯）与「目标仓位再平衡」策略。
3. 面板把 `GET /decide` 的 `pet` 状态显示出来（现在只在接口里有）。
