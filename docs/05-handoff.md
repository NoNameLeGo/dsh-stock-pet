# 05 · 接手须知（给新会话看的第一份）

> 如果你是在 <workspace>\dsh-stock-pet 下新开的会话，先读这一页，再读 docs/01。

## 一分钟现状

- 项目：DSH 娱乐向插件。侧栏三市场（美股/A股/港股）实时行情 + 让 dsh-pet 的宠物（petId: whale-girl，口头叫「大肥鱼」）
  按预设策略或自然语言 AI 决策做**模拟买卖**，实时结算盈亏。
- 阶段：**M1 行情已落地**（2026-11-28）。标的归一化 / 东财主源 + 腾讯新浪兜底 / 降级链 / 交易时段 /
  配置落盘 / 6 条 host 路由 / 底部 ticker + 右侧栏行情面板 + 设置卡片 / 4 个测试脚本，全部就绪。
  真机三源各 20 只标的全部命中（记录见 docs/06）。
- 仍未落地：**撮合 / 账本 / 盈亏 / 出入金（M2）**、AI 决策（M3）、宠物表演联动（M4）、回测（M5）。
- ⚠️ 定位：**纯娱乐插件，没有任何真实交易功能**（docs/01 §0、ADR-008）。不接券商 / 支付，
  不发起真实委托，买卖只是虚拟账本里的数字；UI 常驻「模拟盘 · 不构成投资建议」。
- 插件**已装进 desktop profile**（2026-11-29，`link:` 依赖 + junction，见 docs/07）；
  宿主半侧在真机上全绿，浏览器半侧待重启复验（见「未决项」第 2 条）。

## 下一步具体做什么（M2 撮合 + 账本）

1. `lib/matching.js`：纯函数 `(order, quote, portfolio, rules) -> { filled | rejected, reason, fee }`。
   三市场规则表按 docs/01 §8（T+1 / 100 股一手 / 涨跌停 / 佣金 / 印花税 / 滑点 / 停牌）。
   **拒单是正经结果**，不是异常：要能返回原因并触发宠物「被拒」表演。
2. `lib/portfolio.js` + `lib/ledger.js`：多币种现金、持仓成本、已实现/未实现盈亏、NAV；
   每笔 Trade / CashFlow 带 `prevHash`，支持重放（回测与实盘共用同一账本格式）。
3. `lib/store.js`：`$DSH_HOME/dsh-stock-pet/state.json` 原子写（照 `lib/config.js` 的临时文件 + fsync + rename 抄）。
4. 出入金 `CashFlow` + 收益率要剔除出入金（TWR 或 modified Dietz）——
   **这是 docs/01 §7 明写「最容易做错的一处」**，先写测试再写实现。
5. 路由扩 `/order` `/history` `/cash` `/reset`；面板密度 B（持仓明细 + 成交流水）；
   设置页加撮合档位（simple/semi/real）与本金。
6. 侧栏图标入口 `sidebar.panellist`（M1 欠的第 4 处入口）：契约本机取证不到，M2 补时先探测再降级。

## 必须先读的三份

| 文件 | 为什么 |
|---|---|
| docs/01-implementation-plan.md | 主方案：架构、模块、撮合规则、AI 层、里程碑 |
| docs/03-dsh-pet-contracts.md | dsh-pet 能调什么、DSH 槽位/服务名、**带文件行号**；避免重复调研 |
| docs/04-decisions.md | 12 条 ADR，尤其 ADR-001（不改 dsh-pet）、ADR-003（LLM 只出 intent）、ADR-008（零真实交易） |
| docs/06-m1-market-data.md | M1 落地记录：数据契约、真机实测、ADR-010~012、已知限制 |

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
- [ ] 侧栏图标入口（sidebar.panellist）契约待取证，M2 补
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
