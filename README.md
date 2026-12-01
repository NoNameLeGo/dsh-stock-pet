# dsh-stock-pet

DSH（DeepSeekRuntime）娱乐向插件，两个功能叠在一起：

1. **侧栏实时行情** —— 自选股（美股 / A股 / 港股聚合）常驻侧栏，无关注时兜底显示热门股
2. **宠物炒股** —— 让 dsh-pet 里的宠物（当前 petId: whale-girl，中文名「蓝毛小女仆」，本项目口头叫「大肥鱼」）按预设策略或自然语言 AI 决策做**模拟买卖**，实时显示赚了多少亏了多少

> 状态：**M4 收尾已落地**。M1 三市场行情（东财主 / 腾讯备 / 新浪三）、降级链、交易时段、
> 行情条五种落点；M2 撮合（三档 × 三市场）、带 prevHash 的哈希账本、多币种持仓与盈亏、出入金与
> 时间加权收益、面板密度 B；M3 intent 契约 + 8 条确定性护栏 + 5 个**零 token** 预设策略
> （定投 / 动量 / 均值回归 / 梭哈 / 躺平）+ `/decide` 路由 + 面板常驻决策卡；
> M3.5 四种 AI 决策方式（**默认不启用**）：复用会话模型 / 选 DSH 模型分组 / 自定义接口，
> 外加「只让它说，不让它下单」和最省事的每日额度；M4 前半截补上触发层（定时 / 开收盘 / 波动，
> 休市不跑、默认不自动调模型）；M4 后半截让大肥鱼真的说话（说出台词 + 点庆祝动画，id 与动画名都自动发现）
> 并支持止盈止损（风控先于策略，账本记 take-profit / stop-loss）；
> M4 收尾补上两个**卖出型**预设策略：目标仓位再平衡（卖超配、补低配）与分批止盈
> （浮盈每涨一档卸一层，已卸档位从账本数），见 [docs/16](docs/16-m4-rebalance.md)；
> 宠物右键菜单再加一项「说一句就下单」：说人话就让模型把它翻译成委托（AI 没开就明确回绝、
> 一分账不动），见 [docs/17](docs/17-menu-command.md)。
> 契约见 [docs/12](docs/12-m3-decision.md) 与 [docs/13](docs/13-llm-decision.md)，
> M2 见 [docs/09](docs/09-m2-design.md)、[docs/10](docs/10-m2-ledger.md)。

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
| **docs/05-handoff.md** | **接手须知：新会话先读这一页** |
| docs/00-discovery.md | 需求拷问全过程（三轮问答 + 逐条结论） |
| docs/00b-conversation-log.md | **原始对话逐字记录**（用户发言原文） |
| docs/01-implementation-plan.md | **主方案**：架构、模块、数据模型、撮合规则、AI 层、UI、里程碑 |
| docs/02-market-data-research.md | 同类方案调研 + 三市场免费行情 API 实测对比 |
| docs/03-dsh-pet-contracts.md | dsh-pet 对外接口与 DSH 插件契约（带文件行号证据） |
| docs/04-decisions.md | 关键决策记录（ADR）与理由 |
| docs/06-m1-market-data.md | M1 行情落地记录：数据契约、真机实测、ADR-010~012、已知限制 |
| docs/09-m2-design.md | **M2 契约**：账本形状、撮合规则与拒单码、组合/收益 API、路由 |
| docs/10-m2-ledger.md | M2 落地记录：硬数字、ADR-013/014、已知限制 |
| docs/11-dev-loop.md | **开发回路**：改代码 → 插件开关热重载 → 刷新页面，不用重启 DSH |
| docs/12-m3-decision.md | **M3 决策**：intent 契约、8 条护栏与拒收码、5 个预设策略、`/decide` 路由 |
| docs/13-llm-decision.md | **M3.5 AI 决策方式**：四种方式、key 怎么管、额度与「只让它说」、真机数字 |
| docs/14-trigger.md | **M4 触发层**：手动 / 定时 / 开收盘 / 波动，休市不跑与防偷跑 token |
| docs/15-m4-perform.md | **M4 表演与风控**：让大肥鱼说出台词 + 点动画、止盈止损 |
| docs/16-m4-rebalance.md | **M4 收尾（策略）**：目标仓位再平衡 / 分批止盈、卖出回笼现金、配置与测试 |
| docs/17-menu-command.md | **自然语言下单**：右键菜单「说一句就下单」、`/decide { text }`、AI 没开怎么回绝 |

## 仓库位置

- GitHub：**待建**（远端还没配；发布前请先过一遍仓库里的定位说明与 `docs/05-handoff.md` 的运行边界）
- 装进 DSH：`node scripts/install-profile.mjs --apply`（建 junction，与仓库实时同源）

> 说明：本仓库只包含插件源码与文档。**不包含任何账号数据**（模拟盘账本在
> `$DSH_HOME/dsh-stock-pet/state.json`，本就落在仓库外），也不包含任何 API key。

## Quick start

零构建：`lib/` 即产物，没有 `pnpm install` / `pnpm build` 步骤。

### 本地自测（不需要 DSH）

    npm test                      # 三段离线测试，全不出网
    node test/feed-smoke.mjs      # 三家 parser × 三市场 + ID 归一化 + 时段 + 降级链不空白
    node test/host-smoke.mjs      # 假 ctx 跑 apply，断言 6 条路由 / 配置读写归一化 / 源挂不空白
    node test/client-smoke.mjs    # 假 window.__ModuleLoader__ 截获 bundle，断言槽位注册与纯函数
    npm run test:live             # 可选：真机打三家行情源（会出网），20 只标的对照表

### 装进 profile（M0 验证，待确认）

装法是「profile 的 package.json 加 link 依赖 + dsh.profile.bundles 加包名，再 pnpm install，
重启 DSH」。具体命令等确认装哪个 profile 后再补，回滚 = 删掉那两行 + 重新 pnpm install。

验收信号（M1）：

1. `curl http://127.0.0.1:<端口>/dsh-stock-pet/ping` 返回 `{"ok":true,"stage":"M1-market",...}`
2. 底部出现 ticker 条（每 3 秒轮一只自选股，带「模拟盘 · 不构成投资建议」）
3. 右侧栏出现「大肥鱼炒股」页：三市场时段 + 自选股价格 / 涨跌幅 + 降级链状态一行
4. 设置 → 插件 → 「模拟炒股」：改自选股 / 市场开关 / 轮询间隔，保存后落到
   `$DSH_HOME/dsh-stock-pet/config.json`
