# 05 · 接手须知（给新会话看的第一份）

> 如果你是在 <workspace>\dsh-stock-pet 下新开的会话，先读这一页，再读 docs/01。

## 一分钟现状

- 项目：DSH 娱乐向插件。侧栏三市场（美股/A股/港股）实时行情 + 让 dsh-pet 的宠物（petId: whale-girl，口头叫「大肥鱼」）
  按预设策略或自然语言 AI 决策做**模拟买卖**，实时结算盈亏。
- 阶段：**M0 骨架已落地**（manifest + patch + host ping 路由 + client 空壳 + 两条冒烟测试），
  但**还没装进任何 profile**，M1 起的行情/撮合/账本/AI 仍为零行。
- ⚠️ 定位：**纯娱乐插件，没有任何真实交易功能**（docs/01 §0、ADR-008）。不接券商 / 支付，
  不发起真实委托，买卖只是虚拟账本里的数字；UI 常驻「模拟盘 · 不构成投资建议」。
- 已完成：需求拷问（3 轮）-> 同类方案与行情 API 调研 -> dsh-pet 接口与 DSH 插件契约取证 -> 方案与 9 条 ADR -> 落盘。
- 下一步：M0 插件骨架。

## 下一步具体做什么（M0）

1. 零构建脚手架：package.json（dsh 三件套，**description 必须写明「纯娱乐模拟盘 · 无真实交易功能」**）
   + cordis.patch.yml（insert id/name）
   + lib/index.js（导出 {name, apply}）+ lib/client.js（window.__ModuleLoader__.load 包装）
2. host 半：注册 /dsh-stock-pet/ping 路由，返回 JSON（用来证明 host 半活着）
3. client 半：侧栏/浮层一个极简入口，证明 client 半活着
4. 验证：**先建 scratch profile 装一遍**（不要直接动 desktop profile），
   确认 host route 可访问、client roster 出现、--dump-config 里有插件行
5. 通过后主动提议，把「装进 desktop / 只留 scratch 先玩 / 再等等」三个选项连影响一起给出，由用户点选

## 必须先读的三份

| 文件 | 为什么 |
|---|---|
| docs/01-implementation-plan.md | 主方案：架构、模块、撮合规则、AI 层、里程碑 |
| docs/03-dsh-pet-contracts.md | dsh-pet 能调什么、DSH 槽位/服务名、**带文件行号**；避免重复调研 |
| docs/04-decisions.md | 9 条 ADR，尤其 ADR-001（不改 dsh-pet）、ADR-003（LLM 只出 intent）、ADR-008（零真实交易） |

## 未决项

- [ ] 仓库 remote 未配置（等 GitHub 地址）
- [ ] M0 收尾：装进 profile 验收（`curl /dsh-stock-pet/ping` + 看见侧栏 tab 与设置卡片）。
      本机 `dsh` CLI 不在 PATH；且**往 `~/.dsh/profiles/` 写文件会被卡住**（试过 60s 无响应），
      所以 scratch profile 自动装法暂不可行，需要用户点选装法（装 desktop / 手动指导 / 再等等）
- [ ] 20 万本金 + 单只仓位 30% 的交互：A 股高价股（茅台一手 ≈15 万）会被拒单。
      可选调整：本金加到 100 万 / 把 maxPositionPct 调到 80% / 接受拒单
- [x] ~~没有 dsh-pet 时宠物怎么办~~ → 定案 **ADR-009**：兜底只画在我们自己的右侧栏面板，
      形象先 emoji 🐟（M4 换内联 SVG）；探测走 `petApi7340` 服务 + `/dsh-pet-7340/state` 兜底，
      结果经 `/dsh-stock-pet/capabilities` 下发 `renderMode: pet|inline`；**不抢 shell.overlay**
- [ ] 是否让宠物真的发声（petVoice，默认 false，走 dsh-pet 的 edge-tts）

## 禁忌（违反就白干）

1. **纯娱乐、零真实交易**（docs/01 §0、ADR-008）：不接券商 / 交易所 / 支付渠道，不发起真实委托，
   不代管真实资金。免责声明默认开、设置里可关（`showDisclaimer`），但包与文档侧说明不可删。
   有人说「接个真实接口吧」= 直接驳回。
2. 不改 dsh-pet 源码（ADR-001）。只走它已暴露的 HTTP 路由 / petApi7340。
3. 行情必须在 host 侧抓（ADR-002）。三个免费源都不返回 CORS 头。
4. LLM 只产出 intent JSON（ADR-003）。撮合、费用、记账全是确定性代码。
5. 路径不写死，一律 $DSH_HOME 语义。
6. 装 desktop profile 不擅自来：**自己判断时机、主动把选项摆出来**（装 / 只留 scratch 先玩 / 暂不装，
   各附影响与回滚方式），用户点选后才动手。
7. Git 提交由模型自行判断时机 —— **觉得该交就交，不必逐次请示**；
   `push` / 对外发布仍需用户授权（本仓库暂无 remote）。

## 运行边界（出网 / 依赖 / 磁盘 / 花钱 / 提交）

1. **出网白名单**：运行时只允许打——东财 push2 / push2his、腾讯 qt.gtimg.cn、新浪 hq.sinajs.cn，
   以及**用户在设置里自己选的 LLM provider**。不上报、不埋点、不做更新检查；新增任何外联目标先问。
2. **依赖**：零构建优先。要加任何 npm 依赖先问，并说明为什么现有 API（含 DSH 自带包）做不到。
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
