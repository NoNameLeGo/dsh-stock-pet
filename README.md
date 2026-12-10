# dsh-stock-pet

<p align="center">
  <img src="https://raw.githubusercontent.com/NoNameLeGo/dsh-stock-pet/main/assets/previews/meme-closeup.png" width="760" alt="大肥鱼：老实写代码，很枯燥吧？"/>
</p>

<p align="center">
  <b>侧栏三市场实时行情 · 让 dsh-pet 的大肥鱼模拟炒股</b><br/>
  <sub>DSH（DeepSeekRuntime）娱乐向插件 · 零依赖 · 零构建 · 纯模拟盘</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-stock-pet"><img src="https://img.shields.io/npm/v/dsh-stock-pet?colorA=363a4f&colorB=a6da95&style=for-the-badge" alt="npm"/></a>
  <a href="https://www.npmjs.com/package/dsh-stock-pet"><img src="https://img.shields.io/npm/dm/dsh-stock-pet?colorA=363a4f&colorB=f5a97f&style=for-the-badge" alt="downloads"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-4c6ef5?colorA=363a4f&style=for-the-badge" alt="license"/></a>
  <a href="#-纯娱乐零真实交易"><img src="https://img.shields.io/badge/%E6%A8%A1%E6%8B%9F%E7%9B%98-%E9%9B%B6%E7%9C%9F%E5%AE%9E%E4%BA%A4%E6%98%93-e03131?colorA=363a4f&style=for-the-badge" alt="模拟盘"/></a>
</p>

> ## ⚠️ 纯娱乐插件 —— 没有任何真实交易功能
>
> - 不连接券商 / 交易所 / 支付渠道，不申请任何交易类 API key，**不能下真实委托**
> - 不接入、也不代管任何真实资金与资产；本金与出入金都是你自己填的虚拟数字
> - 这里的「买入 / 卖出 / 盈亏」只写进插件自己 `$DSH_HOME/dsh-stock-pet/` 下的 JSON 账本，
>   改这些数字**不会牵动你一分钱**
> - 面板、行情条、宠物气泡默认常驻「模拟盘 · 不构成投资建议」（设置里可关）
> - 行情只用来让虚拟数字动起来，**不构成任何投资建议**
>
> 这条是产品定位而不是可裁剪的功能项：「顺手接个真实接口」在本项目一律否决。

## 目录

<p align="center">
  <a href="#简介">简介</a> ·
  <a href="#特性">特性</a> ·
  <a href="#预览">预览</a> ·
  <a href="#安装">安装</a> ·
  <a href="#使用">使用</a> ·
  <a href="#兼容性与失败边界">兼容性</a> ·
  <a href="#开发">开发</a> ·
  <a href="#-常见问题">🙋 常见问题</a> ·
  <a href="#-致谢">💝 致谢</a>
</p>

## 简介

给 DSH 装一块**常驻右侧窄栏的三市场行情牌**，再让 [dsh-pet](https://www.npmjs.com/package/dsh-pet)
里的宠物（默认自动探测 petId，本项目口头叫「大肥鱼」）按**预设策略**或**自然语言 AI 决策**做模拟买卖，
实时显示「如果让大肥鱼炒股，现在赚了多少亏了多少」。

- **行情**：美股 / A股 / 港股三市场聚合，自选上限 40 只；东财主源 → 腾讯备 → 新浪第三档 → 上次成功值兜底，
  任一源挂了只降级、不抛异常
- **炒股**：撮合、费用、滑点、记账全是确定性代码；**LLM 只允许产出 intent JSON**，碰不到钱
- **两种时间轴**：实时纸面实盘 + 把历史日线喂给**同一个撮合器**的快进回测（零 token）

## 特性

### 行情

- 🌏 **三市场聚合**：美股（`us:`）/ A股（`sh:` `sz:`）/ 港股（`hk:`），一套标的 ID 归一化
- 🔁 **四级降级链**：东财 push2 → 腾讯 → 新浪 → 上次成功值；交易时段自动切 TTL（盘中 3s / 休市 60s）
- 🕐 **三市场时段现算**（`Intl`，不引时区库）
- 🧭 **五种落点**：输入框上方 / 界面最顶端 / 最底端 / 右侧可收起小面板 / 不显示，设置里即时切换
- 🔍 **标的搜索**：名字或代码 → 标的 → 一键「＋加入自选」（东财 suggest，30 秒缓存）
- 🔥 **热门榜**：三市场**成交额榜**（不是涨幅榜），发现候选直接加自选，45 秒缓存

### 模拟盘

- 💰 **三档撮合 × 三市场**：简单 / 半真实 / 真实感，各自的佣金、滑点、整股规则
- 🧾 **哈希账本**：每条流水带 `prevHash` 链式校验，`GET /verify` 可自检；`state.json` 原子写 + 损坏隔离
- 📊 **账户演进**：持仓 / 现金 / 净值 / 四段收益 / 时间加权收益（TWR）/ 可重放
- 💵 **出入金**：随时追加或减少本金，入金不吃收益率
- 🌐 **多币种口径**：单账户折人民币（默认）或按市场各自计价；静态汇率表可覆盖

### 决策

- 🎯 **7 个零 token 预设策略**：定投 / 动量 / 均值回归 / 梭哈 / 躺平 + 卖出型的**再平衡** / **分批止盈**
- 🛡️ **8 条确定性护栏**：仓位上限、整手、现金、涨跌停、自选范围、重复单等，**先于任何模型**执行
- 🤖 **四种 AI 决策方式**（**默认 off，零 key 零 token**）：复用会话模型 / 选 DSH 模型分组 /
  自定义 OpenAI 兼容接口 / 只在面板里说一句
- ⏱️ **触发层**：手动 / 定时 / 开收盘 / 波动；休市不跑、1 分钟去重、`autoLlmAck` 防偷跑 token
- 🛑 **止盈止损**：风控先于策略与模型，成交写进账本（`take-profit` / `stop-loss`）
- 💬 **说一句就能下单，也能查行情**：「查一下英伟达的行情」走确定性分流，**零 token、不动账本**；
  「买一手茅台」才进下单链路，AI 没开就明确回绝且一分账不动

### 宠物与回测

- 🐟 **大肥鱼真的会说话**：成交就点一个庆祝动画并说台词（petId 与动画名都从 dsh-pet 自己配置里探测）
- 🖱️ **右键菜单三项**：看看炒股 / 让它决策 / 说一句就下单
- 📣 **定时播报**：每 5 分钟报一次账户概览（`petSummarySec`，可改可关）
- ⏩ **回测快进**：历史日线喂同一个撮合器 → 净值曲线 + 六个指标；**零 token、不写盘**、跑完自检哈希链
- 📈 **面板密度 A–E**：最轻的一行行情 → 决策卡 → 净值折线 → K 线缩略图 → 回测卡，自己挑

## 预览

右侧窄栏面板（决策卡 → 模拟盘账户 → 三市场自选行情）与热门榜：

<p align="center">
  <img src="https://raw.githubusercontent.com/NoNameLeGo/dsh-stock-pet/main/assets/previews/panel.png" width="300" alt="右侧窄栏面板"/>
  &nbsp;&nbsp;
  <img src="https://raw.githubusercontent.com/NoNameLeGo/dsh-stock-pet/main/assets/previews/hot-board.png" width="300" alt="热门榜"/>
</p>

## 安装

要求：DSH **0.2.x**（本机实测 `0.2.2-rc.5`，见下方「兼容性与失败边界」），Node ≥ 22.12。

### 方式一：从 npm 安装（推荐）

```sh
# Web profile
dsh plugin --profile web add dsh-stock-pet

# 其他 profile 换成对应名字
dsh plugin --profile <profile> add dsh-stock-pet
```

**桌面版**：`dsh plugin` CLI 管不了 `desktop` profile（上游把 desktop 保留给 Electron 应用），
要在应用内的**插件界面 → 添加插件 → 填包名** `dsh-stock-pet`；升级时先删掉，再重装一次同名插件。

### 方式二：从仓库安装（源码分发）

```sh
git clone https://github.com/NoNameLeGo/dsh-stock-pet
dsh plugin --profile web add /path/to/dsh-stock-pet
```

### 方式三：开发态（junction 同源，改代码立刻生效）

```sh
node scripts/install-profile.mjs            # 只打印计划，不动任何文件
node scripts/install-profile.mjs --apply    # 建 junction 装进 profile
node scripts/install-profile.mjs --rollback # 撤回
```

装完**不用重启 DSH**：在插件列表里关一次再开一次就换上新代码；改了客户端半侧再刷新页面
（完整回路见 [docs/11-dev-loop.md](docs/11-dev-loop.md)）。

### 装完验收

1. `curl http://127.0.0.1:<端口>/dsh-stock-pet/ping` 返回 `{"ok":true,"stage":"0.1.0",...}`
2. 右侧窄栏出现「🐟 炒股」：行情 / 决策卡 / 账户 / 自选 / 搜索 / 热门榜 / 持仓 / 流水
3. 设置 → 模拟炒股：九张分组卡（自选 / 面板 / 账户 / 风控 / 决策 / 触发 / AI / 宠物回测 / 重置）

## 使用

### 面板

右侧「🐟 炒股」从上到下：三市场状态 → 决策卡（选策略 / 让它想一轮 / 说一句话）→
模拟盘账户（本金 / 现值 / 盈亏 / 出入金）→ 三市场自选行情 → 搜索框 → 热门榜 → 持仓 → 手动下单 → 流水。
密度在设置里从 A（只留一行行情）调到 E（多加回测卡）。

### 设置

设置 → **模拟炒股** 一张页里九组：自选股、面板形态与密度、账户与本金、风控（止盈止损 / 单只上限）、
决策策略与护栏、触发方式、AI 接法、宠物与回测、重置账本。

### 说一句话

面板或宠物右键菜单里的输入框，两种说法：

| 你说 | 走哪条路 | 花钱吗 |
|---|---|---|
| 「查一下 Anthropic 的行情」 | 确定性分流 → 自选命中 / 东财搜索 / 拉一次真行情 | 零 token，不动账本 |
| 「买一手茅台」「把 NVDA 减一半」 | 模型翻译成 intent → 护栏 → 撮合 | 只有这条会烧 token，且必须 AI 已开启 |

AI 没开时下单那条会**明确回绝**（回 `ai-off`），一分账不动 —— 空话不该等于「让它自己决定」。

## 兼容性与失败边界

### 测试矩阵

| 环境 | 状态 |
|---|---|
| DSH 桌面版 `0.2.2-rc.5` + `desktop` profile（官方 Electron 壳） | ✅ 真机验收（行情 / 撮合账本 / 决策 / 触发 / 宠物 / 回测 / 热门榜 / 查行情） |
| dsh-pet `0.4.9` | ✅ 动画与广播实测通过 |
| `web` / `headless` profile | ⚠️ 未实测（代码不依赖桌面特性，但没跑过真机） |
| 没装 dsh-pet | ✅ 自动降级：面板内自绘 🐟，不报错 |
| 行情源全挂 / 无网 / 非交易时段 | ✅ 只降级不抛异常，回上次成功值或空态 |

### 运行边界

- **出网白名单**：东财 push2 / push2his、腾讯 `qt.gtimg.cn`、新浪 `hq.sinajs.cn`，
  以及**你自己在设置里填的** LLM provider。不上报、不埋点、不做更新检查。
- **写盘域**：只写 `$DSH_HOME/dsh-stock-pet/`（`state.json` + `config.json`）。
- **零依赖**：`dependencies` 为空，没有 `pnpm install` 或构建步骤，`lib/` 即产物。
- **花钱**：会自动消耗 token 的行为（定时 LLM 决策）**默认关闭**；每日上限只是兜底。
- **路由只认同源**：`/dsh-stock-pet/*` 全部要求同源请求 —— 注册时声明宿主准入 `auth: "required"`
  （DSH 0.2.3+ 由宿主执行，更早的宿主没有这道检查），handler 最前面再走一道 Host / Origin 栅栏
  （`lib/guard.js`），挡住 DNS rebinding 与任意网页的跨源调用。反向代理 / hosts 别名场景用
  `DSH_STOCK_PET_TRUSTED_HOSTS=dsh.internal:11951` 放行。详见 [docs/23](docs/23-security-request-guard.md)

### 已知限制

- 20 万本金 + 单只仓位上限 30% ⇒ 单只最多 6 万，**A 股高价股一手买不动**（茅台一手约 15 万）。
  护栏会明确回 `too-small`（告诉你要多少钱），不静默跳过；想玩就调高本金或上限
- 只做**日线**回测，没有分钟线（请求量与耗时都翻几倍，暂不做）
- 节假日日历不做：只判周末与交易时段，遇节假日会显示「开市但没有价」
- 侧栏图标入口（`sidebar.panellist`）契约未取证，暂不做

## 开发

零构建，`lib/` 就是源码：宿主半侧 `lib/index.js`、浏览器半侧 `lib/client.js`，其余是纯函数模块。

```sh
npm test                    # 15 段离线冒烟，全不出网
npm run test:host           # 假 ctx 跑 apply：路由 / 配置归一化 / 账本 / 决策 / 回测
npm run test:client         # 假 window.__ModuleLoader__ 截获 bundle：槽位注册 + 面板结构
npm run test:live           # 可选：真机打三家行情源（会出网）
npm run test:live:m2        # 可选：真机撮合账本链路（会改账本；--clean 复位）
npm run test:live:m5        # 可选：真机历史日线 + 回测（只读）
npm run test:live:m6        # 可选：真机热门榜 / 搜索 / 查行情（只读）
npm run preview -- --width 216   # 离线渲染面板：截图 + 量横向溢出（不需要 DSH）
```

目录：

```
lib/index.js      宿主半侧（cordis 插件：路由 / 触发 / 宠物通道）
lib/client.js     浏览器半侧（面板 / 行情条 / 设置页）
lib/feeds/        行情源（东财 / 腾讯 / 新浪 / 降级链 / 日线 / 热门榜 / 搜索）
lib/matching.js   撮合（纯函数，确定性，LLM 碰不到）
lib/ledger.js     哈希账本；lib/portfolio.js 账户演进 / 净值 / TWR
lib/intent.js     intent 归一 + 8 条护栏；lib/strategies.js 7 个预设策略
lib/llm*.js       三条模型调用路径 + 提示词 + 输出解析（只出 intent）
lib/trigger.js    触发层；lib/risk.js 止盈止损；lib/backtest.js 回测
lib/pet.js        宠物表演通道（只走 dsh-pet 已暴露的 HTTP 路由）
docs/             设计文档与里程碑记录（先读 docs/05-handoff.md）
test/             离线冒烟 + 真机脚本
```

改代码的完整回路（不用重启 DSH）、契约取证、每个里程碑的硬数字都在 `docs/` 里；
贡献指南见 [CONTRIBUTING.md](CONTRIBUTING.md)，接手须知见 [docs/05-handoff.md](docs/05-handoff.md)。

## 🙋 常见问题

**一直提示「金额太小 / 连一手都凑不齐」？**
默认本金 20 万、单只仓位上限 30%，单只最多 6 万；A 股一手 100 股，高价股一手就超了。
设置 → 模拟炒股 → 账户 / 风控 里把本金或单只上限调大即可。

**行情不刷新？**
休市时 TTL 是 60 秒（盘中 3 秒）；行情源全挂时显示上次成功值并标记「有点旧」，不会报错弹窗。

**大肥鱼不说话 / 不点动画？**
先确认 dsh-pet 装好且宠物在线（`GET /dsh-stock-pet/capabilities` 里 `renderMode` 为 `pet`）；
没装也行，插件会在自己面板里画一条 🐟 顶上。

**会不会偷偷花我的 token？**
不会。AI 默认 off；不开 AI 时所有决策走零 token 的预设策略，查行情和回测也都是零 token。

**账本在哪？怎么清空？**
`$DSH_HOME/dsh-stock-pet/state.json`；设置页最后一组「重置账本」，或
`POST /dsh-stock-pet/reset` 带 `{"confirm":true}`。

**能不能接真实券商 / 交易所？**
不能，也不会做 —— 见文首那条定位说明（ADR-008）。

## 💝 致谢

- 行情来自东方财富 / 腾讯 / 新浪的**公开免费接口**，仅供个人娱乐学习；
- 宠物表演依赖 [dsh-pet](https://www.npmjs.com/package/dsh-pet) 暴露的 HTTP 路由，**不改它一行源码**；
- 同类产品调研参考了 leek-fund、ai-hedge-fund 等开源项目（详见 `docs/02-market-data-research.md`）。

## License

[GPL-3.0-or-later](LICENSE) © 2026 The dsh-stock-pet Authors

本项目以 **GNU 通用公共许可证第 3 版（或更新版本）** 发布。简单说：

- **自己用 / 改着玩**：没有任何义务，改完不用给谁看
- **分发**（发 npm 包、放 GitHub、塞进别的发行版）：必须继续开源，附上 LICENSE 并保留版权声明
- **商业使用**：允许；但基于本项目的衍生作品不能转成闭源
- 免责：软件按「现状」提供，不附带任何担保 —— 何况它本来就是个模拟盘

完整条款以 [LICENSE](LICENSE) 全文为准。
