# 08 · 行情条显示形态（M1.5）

> 目标：行情条不再只有「输入框上方」一种落点。用户在
> **设置 → 模拟炒股 → 行情条放哪儿** 里选，保存后立刻生效（无需重启）。

## 五种形态

| id | 名字 | 落点 | 说明 |
|---|---|---|---|
| `bottom` | 界面最底端 | `shell.overlay` + fixed | **默认**。排在 DSH 自带状态栏（轮次 · tok/s · 缓存命中）**下面**，占窗口最底那 24px |
| `top` | 界面最顶端 | `shell.overlay` + fixed | 贴窗口顶边，标题栏整体下移 24px |
| `panel` | 右侧窄栏（挤压主界面） | `shell.overlay` + fixed + **缩根容器宽度** | 真·参与布局的一列：主界面变窄让出 `panelWidth`（160–320，默认 **216**），窄栏占右侧那一条。收起/展开用右侧**同一个把手**：轻点切换、按住可上下拖动并记住位置（`railY`，5–95%） |
| `side` | 右侧浮层（盖在界面上） | `shell.overlay` + fixed | 浮在界面之上、不挤压布局，宽 180–460（默认 280），可收起成 🐟 把手 |
| `off` | 不显示 | — | 彻底关掉 |

> 早期还有一档 `dock`（输入框上方、走 `conversation.input.dock`）。2026-11-29 按用户要求**移除**：
> 那条会占掉聊天区高度，而用户要的是「状态栏下面」。旧配置里写着 `dock` 的，读盘时按非法枚举
> 自动回落到 `bottom`，不会让插件起不来。

`side` 额外两个配置：`sidePanelWidth`（180–460px，默认 280）、
`sidePanelPinned`（默认 true = 常驻展开；false = 默认收起成把手）。
面板上的「›」按钮随时收起，收起后的 🐟 把手随时展开——这是界面态，不改配置。

`panel` 的收起/展开在 2026-12-01 改过一次（docs/20 §三）：

- **展开态**：收起按钮在面板表头右侧（`.dsp-phead-btn`），面板顶端留白按实测算
  （`max(6, 48 − 自己的 top)`）—— 不再有一条硬编码的 48px 死白，也没有浮在面板外面的空框。
  展开时主界面只让出 `panelWidth` 这一条。
- **收起态**：窗口右沿一个 🐟 把手，`position:fixed`（不吃流内空间），
  垂直位置由 `railY`（5–95%，默认 50）决定；**轻点 = 展开**，**按住上下拖 = 改位置**（松手写盘记住），
  位移超过 3px 判定为拖动。收起时主界面让出 20px 给把手。

> 老版本的把手在展开态也画，而且**没有 `position:fixed`** —— 它是个流内按钮，会把面板往下顶
> 66px 并露出一块空白（用户 2026-12-01 截图里的「顶端那块」）。

## 视觉：玻璃材质（参照 dsh-catppuccin）

样式从内联 style 迁到注入的 class（内联写不了 hover / focus / 滚动条），
材质配方参照本机 `dsh-catppuccin` 的 glass 层（思路照抄、代码不抄）：

- **填充** `color-mix(in srgb, var(--dsw-alias-bg-layer-1) 58%, transparent)`
- **描边** `color-mix(in srgb, var(--dsw-alias-label-primary) 15%, transparent)`
- **顶边高光** `inset 0 1px 0 rgba(255,255,255,.22)`（玻璃边缘那道光）
- **投影** `0 10px 30px color-mix(in srgb, var(--dsw-alias-bg-mask-2) 34%, transparent)`
- **毛玻璃** `backdrop-filter: blur(14px) saturate(140%)`

全部由 `--dsw-alias-*` 推导，所以**跟随当前主题**（Catppuccin 四套配色、明暗两套都自动适配）。
配方变量挂在 `body` 上，后代都能继承；`prefers-reduced-motion` 下动画与过渡关闭。

组件侧：行情行有 hover 高亮、新鲜度用颜色点（live 绿 / stale 黄）、
价格与涨跌幅统一等宽 + tabular-nums（跳数字不抖）、
按钮 hover 抬 1px、输入框聚焦有 3px 主题色光环、面板滚动条收细。

## 为什么这么实现

1. **只挂 `shell.overlay` 一处，组件自门控。** `shell.overlay` 是 root 级浮层
   （不占布局、跨会话常驻），底/顶/右侧三种形态都由它按 `config.tickerPlacement` 选，
   设置里切换**立刻生效**、不用重挂槽位、不用重启。
   （`shell.bottom` 是 single 槽且被 experimental-inspector 占着，不能用，见 docs/03 §a2。）
2. **底/顶/窄栏都要让位，不能硬盖。** 状态栏和主界面都是宿主自己的，盖住就等于把它挡了。
   CSS `padding` 对定高根容器无效，所以改成运行时把窗口根容器缩一条
   （`#root` → body 第一个元素 → body 依次尝试，写死像素尺寸 + 监听 `resize` 重算）：
   - 底/顶形态缩**高度**（24px），状态栏/标题栏让位；
   - `panel` 形态缩**宽度**（`panelWidth`），主界面整体变窄，右侧那一条归窄栏；
     收起时只缩 26px（一条把手），主界面立刻变宽。
   切走形态时清空内联样式（不污染宿主布局），取到的根容器经 `/__boot` 打点（`strip.layout` / `panel.layout`）。
3. **一条共享轮询喂所有入口。** 行情条 + 右侧面板 + 设置卡片可能同时存在，
   各自拉就是 5 倍请求。改成 `snapshotStore`（一个循环 + 多订阅者），
   周期仍由 `pollIntervalSec` 决定。
4. **浮层配色一律吃宿主主题变量**（`--dsw-alias-bg-layer-1` / `--dsw-alias-border`），
   深色浅色主题都不用单独适配。

## 配置默认值（lib/config.js）

    tickerPlacement: "dock"     // dock | top | bottom | side | off
    sidePanelWidth:  280         // clamp 到 180–460
    sidePanelPinned: true

非法值不废配置：枚举认不出就沿用上一个值，宽度越界就夹紧（`sanitizeConfig`）。

## 顺手记一笔：右侧栏 tab 其实挂上了（2026-12-01 更正）

M1 时记过「`sidebar.right.pane.tab` 里始终没有我们的 key」——**那个结论现在是错的**。
2026-12-01 用 live Slots Inspector（`root: "sidebar.right.pane.tab"`）复核，occupants 里有：

    { "registrant": "dsh-stock-pet", "key": "dsh-stock-pet", "order": 120, "active": true }

也就是说 `sidebarRightTabs.register(...)` + `slots.inject("sidebar.right.pane.tab", …)`
这套写法是有效的（当年大概率是被客户端 bundle 的二次求值问题挡住，见 docs/11 §五）。

**仍然没验的**：这个 tab 在界面上实际长什么样、宿主给多宽、`data-size` 四档在那种宽度下排版对不对
（`scripts/panel-preview.mjs` 能离线量，但没人拿宿主真实宽度跑一遍）。
`panel` / `side` 两种形态仍是主用形态，不依赖这个 tab。
