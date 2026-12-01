# 05 · 接手须知（给新会话看的第一份）

> 如果你是在 <workspace>\dsh-stock-pet 下新开的会话，先读这一页，再读 docs/01。

## 一分钟现状

- 项目：DSH 娱乐向插件。侧栏三市场（美股/A股/港股）实时行情 + 让 dsh-pet 的宠物（petId: whale-girl，口头叫「大肥鱼」）
  按预设策略或自然语言 AI 决策做**模拟买卖**，实时结算盈亏。
- 阶段：**M2 撮合 + 账本已落地并真机验收**（2026-11-30 编码，2026-12-01 真机 16 项全绿）。
  M1：标的归一化 + 东财主 / 腾讯备 / 新浪三 + 降级链 + 交易时段 + 5 种行情条形态（docs/06、docs/08）。
  M2：`matching` / `ledger` / `portfolio` / `store` / `fx` 五个模块 + 6 条新路由
  （order / portfolio / history / cash / reset / verify）+ 面板密度 B（账户四段 / 持仓 / 下单 / 流水）
  + 设置里的撮合档位、本金、汇率。`npm test` 五段全绿；真机 `node test/live-m2.mjs` 16 项全绿。
- 仍未落地：AI 决策（M3）、宠物表演联动（M4）、净值曲线 / K 线 / 回测（M5）。
- ⚠️ 定位：**纯娱乐插件，没有任何真实交易功能**（docs/01 §0、ADR-008）。不接券商 / 支付，
  不发起真实委托，买卖只是虚拟账本里的数字；UI 常驻「模拟盘 · 不构成投资建议」。
- 插件**已装进 desktop profile**（junction 同源，`--apply`；docs/07）。
- **改代码不用重启 DSH**：改完关→开一次插件开关就换上新代码，刷新页面看客户端半侧，
  完整回路与证据链见 **docs/11-dev-loop.md**（这篇是新会话最该先看的操作手册）。

## 下一步具体做什么（M3 AI 决策）

> 先读 [docs/09](09-m2-design.md)（M2 契约）与 [docs/10](10-m2-ledger.md)（M2 落地记录）。
> M3 的产物**必须复用 M2 的撮合与账本**，不许另开一套记账。

1. `lib/intent.js`：intent JSON 的 schema 校验 + 确定性护栏（每轮最多 5 单、单只最大仓位 30%、
   现金不足裁剪、标的不在自选则忽略、默认禁卖空）。**LLM 只出 intent，撮合记账一行都不碰**（ADR-003）。
2. `lib/strategies.js`：预设策略（定投 / 动量 / 均值回归 / 梭哈 / 躺平）产出与 LLM **同构**的 intent，零 token。
3. `lib/decision.js`：模型解析顺序（插件设置 → 免费 provider → 复用会话模型）、每日调用上限、
   JSON 解析失败重试 1 次后跳过本轮。切会话模型必须弹一次 token 消耗确认。
4. 路由 `POST /decide`（返回 Decision：comment + view + orders + accepted 结果）；面板密度 E 显示理由气泡。
5. 面板加「决策」区块（密度 E）：一条一句话看法 + 本轮被采纳/被拒的订单列表。
6. 侧栏图标入口 `sidebar.panellist`（M1 欠的第 4 处入口）：契约本机取证不到，做时先探测再降级。

## 必须先读的三份

| 文件 | 为什么 |
|---|---|
| docs/11-dev-loop.md | **开发回路**：改代码 → 插件开关热重载 → 刷新页面；证据、排查顺序、别指望什么 |
| docs/01-implementation-plan.md | 主方案：架构、模块、撮合规则、AI 层、里程碑 |
| docs/03-dsh-pet-contracts.md | dsh-pet 能调什么、DSH 槽位/服务名、**带文件行号**；避免重复调研 |
| docs/04-decisions.md | 12 条 ADR，尤其 ADR-001（不改 dsh-pet）、ADR-003（LLM 只出 intent）、ADR-008（零真实交易） |
| docs/06-m1-market-data.md | M1 落地记录：数据契约、真机实测、ADR-010~012、已知限制 |
| docs/09-m2-design.md | **M2 契约**：账本形状、撮合规则与拒单码、组合/收益 API、路由契约 |
| docs/10-m2-ledger.md | M2 落地记录：硬数字、ADR-013/014、已知限制、验收清单 |

## 未决项

- [ ] 仓库 remote 未配置（等 GitHub 地址）
- [x] ~~装进 profile 验收~~ 2026-11-29 装进 desktop 完成（scripts/install-profile.mjs --apply）。
      宿主侧 6 条路由已在真实实例上验过（见 docs/07 §三「已实测」）：`/ping` `stage=M1-market`、
      `/snapshot` 6 只全有价、`/session` 三市场 weekend、`/capabilities` pet 在线，config.json 已落盘
- [x] ~~客户端半侧待重启复验~~ 2026-11-29 已解决并上线：真因是**模块导出形状不全**
      （只导出 `apply + name`，缺 `isPlugin` / `inject`，加载器当普通库丢掉了）。
      补 `exports.isPlugin = true` + `exports.inject = ["slots"]` 后 apply 正常执行、ticker 出现。
      取证过程与排障口子（`/__boot`、`/__client`）记在 docs/03 §a3
- [x] ~~行情条只有一种落点~~ → M1.5 做了 5 种形态（输入框上方 / 界面最顶端 / 界面最底端 /
      右侧可收起小面板 / 不显示），设置里切换、立即生效，见 docs/08
- [ ] 20 万本金 + 单只仓位 30% 的交互：A 股高价股（茅台一手 ≈15 万）会被拒单。
      可选调整：本金加到 100 万 / 把 maxPositionPct 调到 80% / 接受拒单（ADR-005 倾向「接受拒单」）
- [x] ~~宿主半侧 M2 代码需重启 DSH 才生效~~ 2026-12-01 解决：**不用重启**，插件开关关→开就换上新代码
      （docs/11）。真机 `/ping` 已回 `stage=M2-ledger`，`node test/live-m2.mjs` 16 项全绿（docs/10 §八）。
      顺带把挂载形态从「实体副本」换回 junction（`--sync` 不必再跑），并纠正了 docs/07 的旧误判
- [ ] `currencyMode: per-market` 只有配置项，设置卡片还没做下拉（默认 single 够用）
- [ ] 侧栏图标入口（sidebar.panellist）契约待取证，M3 补
- [ ] 节假日日历不做（ADR 说明见 docs/06 §五）：只判周末与时段
- [ ] 是否让宠物真的发声（petVoice，默认 false，走 dsh-pet 的 edge-tts）
- [x] ~~没有 dsh-pet 时宠物怎么办~~ → 定案 **ADR-009**：兜底只画在我们自己的右侧栏面板，
      形象先 emoji 🐟（M4 换内联 SVG）；探测走 `petApi7340` 服务 + `/dsh-pet-7340/state` 兜底，
      结果经 `/dsh-stock-pet/capabilities` 下发 `renderMode: pet|inline`；**不抢 shell.overlay**

## 禁忌（违反就白干）

1. **纯娱乐、零真实交易**（docs/01 §0、ADR-008）：不接券商 / 交易所 / 支付渠道，不发起真实委托，
   不代管真实资金。免责声明默认开、设置里可关（`showDisclaimer`），但包与文档侧说明不可删。
   有人说「接个真实接口吧」= 直接驳回。
2. 不改 dsh-pet 源码（ADR-001）。只走它已暴露的 HTTP 路由 / petApi7340。
3. 行情必须在 host 侧抓（ADR-002）。三个免费源都不返回 CORS 头。
4. LLM 只产出 intent JSON（ADR-003）。撮合、费用、记账全是确定性代码。
5. 路径不写死，一律 `$DSH_HOME` 语义（代码里是 `lib/paths.js`，别处不许自己拼）。
6. 装 desktop profile 不擅自来：**自己判断时机、主动把选项摆出来**（装 / 只留 scratch 先玩 / 暂不装，
   各附影响与回滚方式），用户点选后才动手。
7. Git 提交由模型自行判断时机 —— **觉得该交就交，不必逐次请示**；
   `push` / 对外发布仍需用户授权（本仓库暂无 remote）。

## 运行边界（出网 / 依赖 / 磁盘 / 花钱 / 提交）

1. **出网白名单**：运行时只允许打——东财 push2 / push2his、腾讯 qt.gtimg.cn、新浪 hq.sinajs.cn，
   以及**用户在设置里自己选的 LLM provider**。不上报、不埋点、不做更新检查；新增任何外联目标先问。
2. **依赖**：零构建优先。要加任何 npm 依赖先问，并说明为什么现有 API（含 DSH 自带包）做不到。
   M1 起连 schemastery 也没用（ADR-010：配置自管）。
3. **磁盘写域**：只写 `$DSH_HOME/dsh-stock-pet/`。不碰用户其他插件目录、不改 DSH 自身配置、
   不往家目录散落文件。
4. **花钱**：会自动消耗 token 的行为（定时 LLM 决策、批量回测）默认关闭；开启前告知预计消耗并获同意。
   每日上限（dailyCallBudget）只是兜底，不是第一道闸。
5. **提交粒度**：一类改动一个提交，中文 message 说清「改了什么 / 为什么」；不把几个里程碑混成一坨。

## 本机环境速查

- Node v24.12.0 / pnpm 10.33.3
- DSH_HOME = %USERPROFILE%\.dsh，profile = desktop
- dsh-pet@0.4.9 在 profiles/desktop/node_modules/dsh-pet
- DSH 安装态（不是源码 checkout，无 AGENTS.md 无 packages/）：
  <dsh-install>\resources\app.asar\dsh\node_modules\@deepseek-ai\<pkg>
- 参考一个零构建插件的产物形状：profiles/desktop/node_modules/dsh-effort-slider
- 测试：`npm test`（离线三段）/ `npm run test:live`（真机出网，会打三家行情源）
