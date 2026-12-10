# 05 · 接手须知（给新会话看的第一份）

> 如果你是在本仓库目录下新开的会话，先读这一页，再读 docs/01。

## 一分钟现状

- 项目：DSH 娱乐向插件。侧栏三市场（美股/A股/港股）实时行情 + 让 dsh-pet 的宠物（petId: whale-girl，口头叫「大肥鱼」）
  按预设策略或自然语言 AI 决策做**模拟买卖**，实时结算盈亏。
- 阶段：**M3 + M3.5 决策已落地并真机验收**（2026-12-01）。
  M1：标的归一化 + 东财主 / 腾讯备 / 新浪三 + 降级链 + 交易时段 + 5 种行情条形态（docs/06、docs/08）。
  M2：`matching` / `ledger` / `portfolio` / `store` / `fx` + 6 条路由 + 面板密度 B（docs/09/10）。
  M3：`intent`（8 条护栏）/ `strategies`（定投·动量·均值回归·梭哈·躺平）/ `decision` +
  `GET/POST /decide` + 面板上常驻的决策卡（docs/12）。
  M3.5：四种 AI 决策方式（**默认 off**）：复用会话模型 / 选 DSH 模型分组（就是「设置 → 模型」那几组）/
  自定义接口（OpenAI 兼容）+ `llmAdvisory`「只让它说」+ 每日上限 + `GET /llm`、`POST /llm/test`（docs/13）。
  M4 前半截：触发层（手动 / 定时 / 开收盘 / 波动；休市不跑、1 分钟去重、`autoLlmAck` 防偷跑 token）（docs/14）。
  M4 后半截：宠物表演联动（真机让大肥鱼说出决策台词 + 点「点击回应-开心跃动」）+ 止盈止损（docs/15）。
  M4 收尾（策略）：两个**卖出型**策略 —— 目标仓位再平衡（`rebalance`）/ 分批止盈（`tiered`）；
  护栏把本轮卖出回笼的现金算进可用现金（再平衡才能先减超配、再补低配）（docs/16）。
  M4 收尾（自然语言）：右键菜单第三项「说一句就下单」—— 一句人话就被翻译成委托；AI 没开就
  **明确回绝**且一分账不动，空话等于让它自己决定（docs/17）。
  宠物右键菜单也接上了（「看看炒股 / 让它决策」，owner=dsh-stock-pet）；
  宠物每 5 分钟播一次账户概览（petSummarySec=300，面板/设置可改）。
  离线十一段全绿、真机 `test/live-m2.mjs` 30 项全绿。
- **M5 回测已落地**（docs/18）：同一撮合器喂东财 push2his 历史日线 → 净值曲线 + 六个指标；
  面板密度 C/D 终于有内容（净值折线 / 60 日 K 线缩略图），密度 E 多一块「回测快进」卡。
  回测**不调模型（零 token）、不写盘、不动真实账本**，跑完自检哈希链。
  离线十三段全绿（新增 kline / backtest 两段），真机 `test/live-m5.mjs` 17 项全绿。
- **M5 收尾（docs/19）**：AI 入口收口（面板常驻「开 AI」按钮、选完就说还缺什么、温度/最大 tokens 可调；
  **默认仍是 off，零 key 零 token**）、回测留档落 `state.json`（v1→v2 只加字段）、
  多币种口径做成开关（枚举收窄成 single / per-market）、面板密度选择器补到 A–E。
- **右侧窄栏返工（docs/20）**：用户截图里的两处 —— 顶端一大块空白 + 一个空框（把手没 `position:fixed`、
  被当成流内按钮把面板顶下去，外加硬编码的 48px 留白叠了一层）、行情行右侧被切半截字
  （面板根没钉字号 → 价格/涨跌幅继承宿主 15px，配上定宽列就溢出）。现在字号钉死、行内「名字伸缩 + 数字不缩」、
  顶端留白实测、收起按钮搬进表头；216/260/320 三档横向溢出都是 0。
  顺带留了离线量尺寸工具 `node scripts/panel-preview.mjs --width 216`（真 CSS + 真组件 + 真快照，截图 + 溢出清单）。
- **「说一句」能查行情（docs/22）**：对着面板输入框说「查一下 Anthropic 最近的行情」，
  它不再回「不在自选里，无法下单」—— 先做确定性分流：**查行情**走
  `自选内命中 → 东财 suggest 搜名字 → 拉一次真行情`（**零 token、不动账本**），
  结果带价格/涨跌幅和一键「＋加入自选」；**下单**那条路原样不变（AI 关着仍然明确回绝）。
  顺带把输入框从「只在 AI 开着时出现」放开成**一直都在**（查行情不需要模型）。
- **热门榜（docs/21）**：面板里多一段「热门榜」—— 三市场 tab（A股/港股/美股）+ 每行「＋」，
  点「＋」把标的写进自选（= 宠物策略考虑的范围），已在自选的显示 ✓、自选满了显示「满」。
  榜单口径是**成交额**而不是涨幅（涨幅榜全是涨停小票 / 仙股 / 美股权证，实测见 docs/21 §一）；
  宿主侧 `GET /hot` 自带 45 秒缓存、失败只降级。自选上限同时 20 → 40。
- ⚠️ 定位：**纯娱乐插件，没有任何真实交易功能**（docs/01 §0、ADR-008）。不接券商 / 支付，
  不发起真实委托，买卖只是虚拟账本里的数字；UI 常驻「模拟盘 · 不构成投资建议」。
- 插件**已装进 desktop profile**（junction 同源，`--apply`；docs/07）。
- **改代码不用重启 DSH**：改完关→开一次插件开关就换上新代码，刷新页面看客户端半侧，
  完整回路与证据链见 **docs/11-dev-loop.md**（这篇是新会话最该先看的操作手册）。

## 发布（0.1.0）

插件按 npm 包发布，包名 **`dsh-stock-pet`**（非 scoped —— 与 `cordis.patch.yml` 的 insert id 必须一致，别改成 scoped）。
版本号 `0.1.0`：**功能完整可用**，但未经大规模用户验证，先不打 1.0.0。

已就位：

- `package.json`：去掉 `private`、加 `repository` / `homepage` / `bugs` / `author` / `publishConfig.access` /
  `engines.dsh` / `dsh.compatibility`（实测 0.2.2-rc.5）；`files` 收成 lib + patch + README + CHANGELOG + LICENSE
- `README.md` 按 dsh-catppuccin 的结构重写（定位说明置顶 / 特性 / 预览图 / 三种安装 / 测试矩阵 / 已知限制 / FAQ）；
  预览图在 `assets/previews/`
- `CHANGELOG.md`（Keep a Changelog 中文）、`CONTRIBUTING.md`（含维护者发布步骤）
- `STAGE` 常量改成跟版本走：`M5-polish` → `0.1.0`（`test/live-m2.mjs` 的 `KNOWN_STAGES` 同步）
- 公开范围：`docs/00b-conversation-log.md`（用户逐字对话原文）**已从工作区与全部历史提交中删除**
  （手工重写历史：65 个提交逐个重建 tree，剔除该路径后重挂父链，reflog 过期 + `gc --prune=now`；
  `git grep` 全历史无残留、本地副本与备份包也一并删了）。以后别再往仓库里放逐字对话原文

**已发布（2026-12-04）**：

- 仓库：https://github.com/NoNameLeGo/dsh-stock-pet（public；`main`；tag `v0.1.0`）
- npm：**`dsh-stock-pet@0.1.0`** 已上架，dist-tag `latest`，public access（37 文件 / 362 kB）
  - 发布要过 2FA：`npm publish` 会打印一条 `https://www.npmjs.com/auth/cli/...` 链接，浏览器授权后自动继续；
    包随后进入「处理中」，几十秒到几分钟才在 registry 真正可见
  - 早期占位版 `0.0.0-stage` 已下架（2026-12-09 复核：`npm view dsh-stock-pet versions` 只剩 `0.1.0`）
  - 下载量（2026-12-09 查 npm downloads API）：上线 4 天共 339 次 —— 发布当天 291，之后 21 / 7 / 16 / 4；
    首日尖峰像 registry 与镜像抓取，暂无真实用户增长信号
- 插件图标：`assets/icon.png`（384×384、浅色圆角底、178 KB）
- 许可证：**GPL-3.0-or-later**（ADR-015）
- README 头图：`assets/previews/meme-closeup.png`（透明底 1280×720）

后续发版清单：

1. 三处版本号同步：`package.json` `version`、`lib/index.js` 的 `STAGE`、`test/live-m2.mjs` 的 `KNOWN_STAGES`
2. `npm test` → `npm version patch|minor` → `npm publish` → `git push --follow-tags`
3. 预发布走 `npm publish --tag beta`；CHANGELOG 把变更写进新版本段

验证命令：`npm test`（15 段离线）→ `npm pack --dry-run`（看清单）→ `npm view dsh-stock-pet version`（看线上）。

## 安全收口（0.1.1，2026-12-10）

起因：**awesome-dsh-plugin#22049 合入后**，列表维护者在 `7b44b90bd9` 给条目补了一句告示 ——
「其 HTTP 路由未做 DSH 权限校验，浏览器中打开的任意网页都可能直接调用」。

- **核实**（真机 + 上游源码）：宿主 0.2.2-rc.5 的 `packages/host/webserver` 里根本没有 `auth` 概念，
  第三方插件注册的路由裸奔 —— 实测 `GET /dsh-stock-pet/ping` 200、伪造 `Host: evil.example` 也 200，
  而宿主自己的 `/` 与 `/api/` 是 401。`dsh-v0.2.3-alpha` 起路由类型才有 `auth?: WebAuthenticationRule`
  （默认 `required`，拒绝回 401/403/503，放行才把 Peer 传给 handler）。
- **修法**（docs/23）：注册时显式 `auth: "required"`（0.2.3+ 由宿主执行）+ 新增 `lib/guard.js`
  （Host 白名单挡 rebinding / Origin 必须等于 Host 挡跨源写请求 / `Sec-Fetch-Site: cross-site` 挡无 Origin 的 GET），
  handler 最前面过闸门，闸门自己抛异常按**拒绝**处理。
- **不抬 `engines.dsh`**：闸门让老宿主也安全；抬到 `>=0.2.3` 会让 0.2.2 稳定版用户装不上（维护者给的是「或」）。
- **验证**：离线第 15 段 `test/guard-smoke.mjs`（12 组）+ `test/host-smoke.mjs` 三方向路由级用例；
  真机 curl 三条命令写在 docs/23 §三。
- **待办**：① 重载插件后跑真机 curl（插件开关关→开，客户端刷新页面）；
  ② `npm publish` 0.1.1（要维护者授权）；③ 给 awesome-dsh-plugin 提 PR 删掉条目里那两句告示。

## 下一步具体做什么（M5 之后，按性价比排）

> 分层已经完整：**规则**（`strategies.js`）/ **模型**（`llm-decision.js`）→ **护栏**（`intent.js`）
> → **撮合记账**（`executeOrder()`，唯一碰账本的地方）→ **时间推进**（`backtest.js`）。
> 加策略只动最上面一环，护栏 / 撮合 / 账本 / 回测一行都不用改。

1. **回测结果留档**：现在只活在宿主内存里（重启即清）。要落 `state.json` 得开一段 schema 迁移，
   顺便能把「同一策略隔一周再跑一次」做对比。
2. **侧栏图标入口** `sidebar.panellist`：契约本机取证不到，做时先探测再降级。
3. **`currencyMode: per-market` 的设置下拉**：配置项在，设置卡还没做（默认 single 够用）。
4. **分钟线回测**（可选，东财有 klt=1/5/15）：能把「盘中止损比收盘止损更差」体现出来，
   代价是请求量与耗时都翻几倍 —— 先问用户要不要。
5. ~~热门榜的「搜索」~~ → **2026-12-01 做完**：面板热门榜上面多了搜索框，走 `GET /lookup`
   （东财 suggest），结果行带「＋加入自选」；同时 `GET /lookup?q=` 单开了路由（docs/22）。
6. ~~用 `panel-preview` 把三种落点都过一遍~~ → **2026-12-01 量完**：`panel` 216/260/320、
   `side` 180–460、宿主 `sidebar.right.pane.tab` 220–440，横向溢出全是 0；
   期间发现并修掉一个真 bug（浮层 180px 时表头溢出 68px，docs/20 §五点五）。
7. **真机脚本补上 M6**：`test/live-m6.mjs`（22 项，只读）覆盖热门榜三市场/缓存/坏市场、
   搜索三条、以及「说一句查行情」（校验 `tokens: 0` 且 `/history` 总数不变）。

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
| docs/12-m3-decision.md | **M3 契约与落地**：intent schema、8 条护栏与拒收码、5 个预设策略、`/decide` 契约、已知限制 |
| docs/16-m4-rebalance.md | **M4 收尾（策略）**：再平衡 / 分批止盈两个卖出型策略、卖出回笼现金、配置与测试 |
| docs/17-menu-command.md | **自然语言下单**：右键菜单「说一句就下单」怎么落地、AI 没开时怎么回绝 |
| docs/18-m5-backtest.md | **M5 回测**：日线契约（字段顺序坑）、不偷看未来的三条保证、指标口径、路由与密度 C/D/E |
| docs/19-m5-polish.md | **M5 收尾**：AI 接没接怎么判定、入口盘点表、回测留档（state v2）、多币种口径与密度 A–E |

## 未决项

- [x] ~~仓库 remote 未配置（等 GitHub 地址）~~ → 2026-12-04 已配 `origin`
      （github.com/NoNameLeGo/dsh-stock-pet，public），首推即干净、无历史残留
- [x] ~~`docs/00b-conversation-log.md` 会不会被公开~~ → 2026-12-02 已从**工作区 + 全部历史提交**中清除
      （含本地副本与旧历史备份包），首推即干净；后续新文件别再放对话原文
- [x] ~~npm 发布凭据：本机未 `npm login`~~ → 2026-12-04 走 `npm publish` 打印的 2FA 链接授权，
      发布成功；线上只挂 `0.1.0`，早期占位版 `0.0.0-stage` 已下架（`npm view` 回 404）
- [x] ~~装进 profile 验收~~ 2026-11-29 装进 desktop 完成（scripts/install-profile.mjs --apply）。
      宿主侧 6 条路由已在真实实例上验过（见 docs/07 §三「已实测」）：`/ping` `stage=M1-market`、
      `/snapshot` 6 只全有价、`/session` 三市场 weekend、`/capabilities` pet 在线，config.json 已落盘
- [x] ~~客户端半侧待重启复验~~ 2026-11-29 已解决并上线：真因是**模块导出形状不全**
      （只导出 `apply + name`，缺 `isPlugin` / `inject`，加载器当普通库丢掉了）。
      补 `exports.isPlugin = true` + `exports.inject = ["slots"]` 后 apply 正常执行、ticker 出现。
      取证过程与排障口子（`/__boot`、`/__client`）记在 docs/03 §a3
- [x] ~~行情条只有一种落点~~ → M1.5 做了 5 种形态（输入框上方 / 界面最顶端 / 界面最底端 /
      右侧可收起小面板 / 不显示），设置里切换、立即生效，见 docs/08
- [ ] 20 万本金 + 单只仓位 30% 的交互：A 股高价股（茅台一手 ≈14.7 万）永远买不动。
      M3 起护栏会明确报 `too-small`（一手多少股、约多少钱），不再静默跳过；
      可选调整：本金加到 100 万 / 把 maxPositionPct 调到 80% / 接受拒单（ADR-005 倾向「接受拒单」）
- [x] ~~宿主半侧 M2 代码需重启 DSH 才生效~~ 2026-12-01 解决：**不用重启**，插件开关关→开就换上新代码
      （docs/11）。真机 `/ping` 已回 `stage=M2-ledger`，`node test/live-m2.mjs` 16 项全绿（docs/10 §八）。
      顺带把挂载形态从「实体副本」换回 junction（`--sync` 不必再跑），并纠正了 docs/07 的旧误判
- [x] ~~LLM 决策没接~~ → M3.5 做完（docs/13）：四种方式、默认 off、每日上限、key 不下发浏览器。
      唯一没做的是「切会话模型时弹 token 确认」—— 现在改成整体默认关 + 每日上限，效果等价
- [x] ~~定时 / 阈值触发没做~~ → M4 前半截做完（docs/14）：manual / 定时 / 开收盘 / 波动四档，
      休市不跑、1 分钟去重、`autoLlmAck` 防偷跑 token
- [x] ~~回测 / 净值曲线 / K 线~~ → M5 做完（docs/18）：`lib/backtest.js` + `lib/feeds/kline.js` +
      `POST /backtest` / `GET /kline` + 面板密度 C/D/E。回测零 token、不写盘、跑完自检哈希链
- [x] ~~回测结果不进 `state.json`~~ → M5 收尾做完（docs/19）：v2 加 `backtests` 环形 12 条，
      只存摘要与指标（不存曲线），v1 老文件照常读。剩下「留档看不出当时的策略参数」记在 docs/19 §七
- [x] ~~`currencyMode: per-market` 只有配置项~~ → 设置卡补了「多币种口径」单选，
      枚举同时收窄成 single / per-market（notional / usd 没有任何 code path，M5 收尾删掉）
- [ ] 侧栏图标入口（sidebar.panellist）契约待取证（M4 没做成，顺延到 M5 之后）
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
   `push` / 对外发布仍需用户授权（remote 已配：github.com/NoNameLeGo/dsh-stock-pet）。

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
- DSH_HOME = %USERPROFILE%\.dsh（Windows 家目录下），profile = desktop
- dsh-pet@0.4.9 在 profiles/desktop/node_modules/dsh-pet
- DSH 安装态（不是源码 checkout，无 AGENTS.md 无 packages/）：
  <DSH 安装目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\<pkg>
- 参考一个零构建插件的产物形状：profiles/desktop/node_modules/dsh-effort-slider
- 测试：`npm test`（离线三段）/ `npm run test:live`（真机出网，会打三家行情源）
