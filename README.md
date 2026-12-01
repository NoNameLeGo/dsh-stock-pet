# dsh-stock-pet

DSH（DeepSeekRuntime）娱乐向插件，两个功能叠在一起：

1. **侧栏实时行情** —— 自选股（美股 / A股 / 港股聚合，上限 40 只）常驻右侧窄栏；
   另有**热门榜**（三市场成交额榜）和**搜索框**，看到想看的点「＋」就进自选
2. **宠物炒股** —— 让 dsh-pet 里的宠物（petId 自动探测，本项目口头叫「大肥鱼」）按预设策略或
   自然语言 AI 决策做**模拟买卖**，实时显示赚了多少亏了多少；在面板里说「查一下 Anthropic 的行情」
   也能查（走确定性分流，**零 token、不动账本**）

> 状态：**M0–M6.5 已落地**，一分钟现状见 [docs/05-handoff.md](docs/05-handoff.md)。
> 行情（东财主 / 腾讯备 / 新浪三 + 降级链 + 三市场时段）、行情条五种落点、
> 撮合（三档 × 三市场）/ 带 prevHash 的哈希账本 / 多币种盈亏 / 出入金 / 时间加权收益、
> 7 个零 token 预设策略 + 8 条确定性护栏、四种 AI 决策方式（**默认不启用**）、
> 触发层（定时 / 开收盘 / 波动）、宠物表演与止盈止损、回测快进 + 净值曲线 + K 线、
> 热门榜与标的搜索、「说一句查行情」。
> 离线 **15 段**冒烟测试 + 4 个真机脚本（`test/live-*.mjs`），均可重复跑。

> ## ⚠️ 纯娱乐插件 —— 没有任何真实交易功能
>
> - 不连接券商 / 交易所 / 支付渠道，不申请任何交易类 API key，**不能下真实委托**
> - 不接入、也不代管任何真实资金与资产；初始资金和出入金都是你自己填的虚拟数字
> - 这里的「买入 / 卖出 / 盈亏」只写进插件自己 `$DSH_HOME/dsh-stock-pet/` 下的 JSON 账本，
>   改这些数字**不会牵动你一分钱**
> - 面板、ticker 条、宠物气泡默认常驻「模拟盘 · 不构成投资建议」（设置里可关，默认开）；
>   但**包描述、README、文档里的这条定位说明不可删**
> - 行情只用来让虚拟数字动起来，不构成任何投资建议
>
> 这条是产品定位而不是可裁剪的功能：「顺手接个真实接口」在本项目一律否决。
> 细节见 [docs/01 §0](docs/01-implementation-plan.md) 与 [docs/04 ADR-008](docs/04-decisions.md)。

## 一句话架构

    host 抓行情（东财主 / 腾讯备 / 新浪三）
      -> 撮合引擎（确定性代码，LLM 不碰）
      -> 账本（带 prevHash，可重放）
      -> 侧栏面板 + 大肥鱼表演（零侵入调用 dsh-pet 的 /broadcast、/anim）

## 文档索引

| 文件 | 内容 |
|---|---|
| **docs/05-handoff.md** | **接手须知：新会话先读这一页**（现状 / 下一步 / 未决项 / 禁忌） |
| docs/00-discovery.md | 需求拷问全过程（三轮问答 + 逐条结论） |
| docs/00b-conversation-log.md | 原始对话逐字记录（用户发言原文） |
| docs/01-implementation-plan.md | **主方案**：架构、模块、数据模型、撮合规则、AI 层、UI、里程碑 |
| docs/02-market-data-research.md | 同类方案调研 + 三市场免费行情 API 实测对比 |
| docs/03-dsh-pet-contracts.md | dsh-pet 对外接口与 DSH 插件契约（带文件行号证据） |
| docs/04-decisions.md | 关键决策记录（ADR）与理由 |
| docs/06-m1-market-data.md | M1 行情：数据契约、真机实测、ADR-010~012、已知限制 |
| docs/07-install-desktop.md | 装进 desktop profile 的步骤与验收信号 |
| docs/08-display-modes.md | 行情条五种落点、玻璃材质、让位逻辑 |
| docs/09-m2-design.md | **M2 契约**：账本形状、撮合规则与拒单码、组合/收益 API、路由 |
| docs/10-m2-ledger.md | M2 落地：硬数字、ADR-013/014、已知限制 |
| docs/11-dev-loop.md | **开发回路**：改代码 → 插件开关热重载 → 刷新页面，不用重启 DSH |
| docs/12-m3-decision.md | **M3 决策**：intent 契约、8 条护栏与拒收码、预设策略、`/decide` 路由 |
| docs/13-llm-decision.md | **M3.5 AI 决策方式**：四种方式、key 怎么管、额度与「只让它说」 |
| docs/14-trigger.md | **M4 触发层**：手动 / 定时 / 开收盘 / 波动，休市不跑与防偷跑 token |
| docs/15-m4-perform.md | **M4 表演与风控**：让大肥鱼说台词 + 点动画、止盈止损 |
| docs/16-m4-rebalance.md | **M4 收尾（策略）**：目标仓位再平衡 / 分批止盈、卖出回笼现金 |
| docs/17-menu-command.md | **自然语言下单**：右键菜单「说一句就下单」、AI 没开怎么回绝 |
| docs/18-m5-backtest.md | **M5 回测**：历史日线喂同一撮合器、净值曲线、K 线缩略图 |
| docs/19-m5-polish.md | M5 收尾：AI 入口收口、回测留档（state v1→v2）、多币种口径、密度 A–E |
| docs/20-panel-narrow.md | **面板窄栏返工**：字号钉死、行内流式布局、顶端留白实测、`panel-preview` 工具 |
| docs/21-hot-board.md | **热门榜**：成交额榜口径、三市场、`GET /hot`、面板「＋加入自选」 |
| docs/22-nl-lookup.md | **「说一句」分流**：查行情 / 下单、东财 suggest、`GET /lookup` |

## 仓库位置

- GitHub：**待建**（远端还没配；发布前请先过一遍仓库里的定位说明与 `docs/05-handoff.md` 的运行边界）
- 装进 DSH：`node scripts/install-profile.mjs --apply`（建 junction，与仓库实时同源）

> 说明：本仓库只包含插件源码与文档。**不包含任何账号数据**（模拟盘账本在
> `$DSH_HOME/dsh-stock-pet/state.json`，本就落在仓库外），也不包含任何 API key。

## Quick start

零构建：`lib/` 即产物，没有 `pnpm install` / `pnpm build` 步骤。

### 本地自测（不需要 DSH）

    npm test                        # 15 段离线测试，全不出网
    npm run test:feed               # 三家 parser × 三市场 + ID 归一化 + 时段 + 降级链不空白
    npm run test:host               # 假 ctx 跑 apply：20 条路由 / 配置归一化 / 账本 / 决策 / 回测
    npm run test:client             # 假 window.__ModuleLoader__ 截获 bundle：槽位注册 + 面板渲染结构
    npm run test:live               # 可选：真机打三家行情源（会出网）
    npm run test:live:m2            # 可选：真机 M2 链路（会改账本；加 --clean 复位）
    npm run test:live:m5            # 可选：真机 M5（历史日线 + 回测，只读）
    npm run test:live:m6            # 可选：真机 M6/M6.5（热门榜 + 搜索 + 查行情，只读）

### 装进 DSH（profile）

    node scripts/install-profile.mjs            # 只打印计划，不动任何文件
    node scripts/install-profile.mjs --apply    # 建 junction 装进 profile（与仓库实时同源）

装完**不用重启 DSH**：插件开关关→开就换上新代码；客户端改动再刷新页面（详见 docs/11）。

验收信号：

1. `curl http://127.0.0.1:<端口>/dsh-stock-pet/ping` 返回 `{"ok":true,"stage":"M5-polish",...}`
2. 右侧窄栏出现「🐟 炒股」：时段 + 决策卡 + 账户 + 自选行情 + 搜索 + 热门榜 + 持仓/流水
3. 设置 → 模拟炒股：九张分组卡（自选 / 面板 / 账户 / 风控 / 决策 / 触发 / AI / 宠物回测 / 重置）
4. 行情条落点可在设置里切（顶端 / 底端 / 右侧窄栏 / 右侧浮层 / 不显示）
