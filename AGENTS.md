# AGENTS.md — dsh-stock-pet

## 这是什么

DSH 娱乐向插件：侧栏三市场实时行情 + 让 dsh-pet 的宠物做模拟炒股并实时结算盈亏。
当前处于**设计阶段**，只有文档，没有代码。

> ⚠️ **纯娱乐插件，没有任何真实交易功能**：不接券商 / 交易所 / 支付渠道，不能下真实委托，
> 不碰真实资金。所有买卖与盈亏只是插件内 JSON 账本里的虚拟数字。
> 这是产品定位而非可裁剪功能项（docs/01 §0、docs/04 ADR-008）。

新会话或接手者：**先读 docs/05-handoff.md**（一分钟现状 + M0 具体步骤 + 未决项 + 禁忌），再读 docs/01-implementation-plan.md。

## 仓库结构说明

### 嵌套 Git 仓库结构

    <workspace>\                 <- 父目录 Git 仓库（本地，无 remote，纯容器）
    ├── .gitignore                   <- 已忽略所有子项目和工具链配置
    ├── dsh-stock-pet\              <- 本项目，独立 Git 仓库
    │   └── .git
    └── ...（其他子项目）

关键约束：

1. 父目录 <workspace> 是个人 AI Agent 工作区根目录，**不应推送到任何 remote**
2. 本项目是独立仓库，remote 待定（尚未配置 origin）
3. 子项目目录在父仓库中被 .gitignore 忽略，**父仓库 git status 应保持干净**：本项目不得往父仓
   新增任何改动，新文件一律落在本仓库目录内。父仓当前残留的历史未清理项（与本项目无关）由用户
   自行处理，**不得擅自清理或提交**。
4. 不要尝试在父目录执行 git push，它没有 remote
5. **Git 提交由本会话自行判断时机**（觉得该交就交，无需逐次请示）；`push` / 对外发布仍需用户授权
   （本仓库暂无 remote）

## 开发环境（本机实测）

- Node v24.12.0 / pnpm 10.33.3（pnpm 由 DSH 自带）
- DSH_HOME = %USERPROFILE%\.dsh，profile = desktop
- dsh-pet@0.4.9 已装：%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-pet
- DSH 安装态在 <dsh-install>\resources\app.asar\dsh\
  - 注意：那里**没有 AGENTS.md 也没有 packages/**（不是源码 checkout），
    每个 @deepseek-ai 包随附 src/*.ts + README，取证要从 asar 内按包读

## 硬约束（违反就白干）

1. **行情必须在 host 侧抓**。东财/腾讯/新浪都不返回 Access-Control-Allow-Origin，
   webview 里直接 fetch 必被浏览器拦。
2. **不改 dsh-pet 源码**。只通过它已暴露的 HTTP 路由 / petApi7340 驱动，并做能力探测 + 降级。
3. **LLM 只产出 intent JSON**，撮合、记账、费用计算全是确定性代码。
4. **任何路径不写死**，一律走 DSH_HOME 语义。
5. **纯娱乐、零真实交易**（ADR-008）：不接券商 / 交易所 / 支付渠道，不存交易账号密码或
   交易类 key，不发起真实委托，不代管真实资金。UI 默认常驻「模拟盘 · 不构成投资建议」
   （设置项 `showDisclaimer` 可关，默认 true），包 description 与文档侧定位说明不可删。
   任何「顺手挂个真实接口」的提议一律驳回。
6. 网络失败只降级、不抛异常，绝不因为行情挂了拖垮会话。
7. **运行边界**：出网只打三家行情源 + 用户自选的 LLM provider；不加 npm 依赖、不写用户其他目录、
   不自动烧 token（细则见 docs/05「运行边界」）。

## 目录规划（M0 起）

    src/host/      feed / matching / ledger / portfolio / decision / pet-bridge / routes / store
    src/client/    侧栏面板、ticker 条、设置页
    src/shared/    symbol 归一化、类型、费用模型
    docs/          设计文档（现状）
    test/

## 当前进度

- [x] 需求拷问（三轮，见 docs/00-discovery.md）
- [x] 同类方案 + 行情 API 调研（docs/02）
- [x] dsh-pet 与 DSH 插件契约取证（docs/03）
- [x] 实现方案与决策记录（docs/01 / docs/04）
- [ ] M0 插件骨架
- [ ] M1 行情
- [ ] M2 撮合 + 账本 + 盈亏
- [ ] M3 AI 决策
- [ ] M4 大肥鱼联动
- [ ] M5 回测快进（后置）
