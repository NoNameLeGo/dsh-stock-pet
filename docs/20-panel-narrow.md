# 20 · 右侧窄栏：顶端那块空白 + 行情行被切在右沿

> 2026-12-01。用户截图两条：①面板顶端有一大块空白，左边飘着一个空框（只有一个「›」）；
> ②行情行右侧被切掉（`+1.3`、`−2.50` 这种半截数字），底部还有横向滚动条。
> 这次把两个都按「根因」修掉，并留了一个能离线量尺寸/截图的工具 `scripts/panel-preview.mjs`。

## 一、修前长什么样（量化）

用预览工具在 216px（默认窄栏宽度）+ dpr 1.5 下复现：

```
[preview] 面板 216×765，起点 y=135，横向溢出 15px     ← 有横向滚动条
[preview] 表头 y=135 · 把手 y=98                     ← 把手浮在面板上方
[preview] 密度档位 null / narrow=true
```

- 面板起点 y=135：`标题栏 46 + 48（硬编码留白）+ 把手 37` —— 顶端那条**死白是全加出来的**
- 横向溢出 15px：`scrollWidth 230 / clientWidth 215`
- 面板跟用户截图里的位置、切字位置一致 → 复现成立

## 二、根因（两条，都是「按设计写的，但设计错了」）

### 1. 字号继承宿主，列宽写死

面板根上没有 `font-size`，`.dsp-price` / `.dsp-pct` / `.dsp-name` 也不设字号 ——
它们继承的是**宿主正文的 15–16px**。而 CSS 里 `.dsp-name` 定宽 84px、`.dsp-chg` 最小 52px：
216px 窄栏里「名称(84) + 价格(继承 15px 的字) + 涨跌幅(继承 15px 的字) + 涨跌额(52)」
必然超出 `216 − 24(padding) − 10(滚动条)`，flex 又不肯把单行文本压到 min-content 以下，
于是最后那一列被切在面板右沿 —— 用户看到的 `+1.3`、`−2.50`。

`data-narrow` 那套规则（<300px 时 `chg` 隐藏、名字 62px）确实生效了，但它只救了名字列，
没救字号 —— 数值列仍然按宿主的 15px 排版。

### 2. 把手是「流内按钮」，顶端留白是硬编码的

- `css.railHandle`（`position:fixed`）定义了但**没有任何地方用**，`.dsh-handle` 的 CSS 里也没有
  `position` —— 所以那个把手其实是普通流内 `<button>`，在列式 flex 里占掉 37–66px，
  把面板整体往下顶。
- `PANEL_TOP_PX = 48` 本意是躲开宿主的 最小化/最大化/关闭，但 `shell.overlay` 里
  `position:fixed` 的包含块是**浮层容器**（带 transform 的祖先），容器本身已经
  在标题栏下面了 —— 再留 48px 纯属重复，于是顶端就成了「48 + 把手」两段空白。
- 展开态还画那个把手，于是它孤零零挂在面板左上方，看起来就是个空框。

## 三、改法

| 位置 | 改动 |
|---|---|
| `.dsp-dock/.dsp-float` | 钉死 `font-size:12px/line-height:1.45`，并 `overflow-x:hidden` 兜底 |
| `.dsp-qrow` 系列 | 名字 `flex:1 1 auto;min-width:0`（省略号），价格/涨跌幅/涨跌额 `flex:0 0 auto`（**数字永远不截**）|
| 行情行 | 包一层 `.dsp-quotes`：行距 2px（外层 flex 的 8px 把六行撑得太散）|
| `data-size` 四档 | `xs<210 / sm<300 / md<360 / lg`，由 `usePanelSize` 实测宽度写上去，按档微调字号 |
| 账户四段 | 窄栏仍是两列（一列太占高度）；「盈亏」那格允许折行，别把 `−0.02%` 吃掉 |
| 出入金 | 改成 `grid: 1fr auto auto`：金额框吃剩余宽度，入金/出金并排一行 |
| 顶端留白 | 改成**实测**：`inset = max(6, 48 − 自己的 top)`，容器已经让开就只留 6px |
| 展开态把手 | 删掉；收起按钮搬进表头右侧（`.dsp-phead-btn`）|
| 收起态把手 | 真正 `position:fixed`（不吃流内空间），位置仍由 `railY` 决定 |
| 占位宽度 | 展开时只让出 `panelWidth`（原来多让 20px 给把手，现在把手在表头里）|

## 四、修后（同一把尺子量）

```
[preview] 面板 216×844，起点 y=56，横向溢出 0px      ← 顶端死白没了、没有横向滚动条
[preview] 表头 y=56 · 把手 无（展开态没有浮动把手）
[preview] 密度档位 sm / narrow=true
```

三档都验过：`216 → sm / 0px`、`260 → sm / 0px`、`320 → md / 0px`。

## 五、工具：`scripts/panel-preview.mjs`

面板的问题以前只能靠「改完截图问用户」，因为 DSH 的 web 页面要登录 token、
而插件面板又藏在 `shell.overlay` 里。这个工具把 `lib/client.js` 的浏览器半侧
**原样**装进一个假宿主页面（假标题栏 + 假浮层容器 + 迷你 React + fetch 打桩），
用真 CSS、真快照数据渲染，然后：

```bash
node scripts/panel-preview.mjs --width 216                  # 截图 + 量尺寸，写到 scratch/
node scripts/panel-preview.mjs --width 320 --detail E        # 指定密度档
node scripts/panel-preview.mjs --width 216 --collapsed       # 收起态（看把手）
node scripts/panel-preview.mjs --width 216 --json            # 结构化指标，便于做断言
```

它会打印：面板尺寸/起点/横向溢出、表头与把手位置、`data-size` 档位，
以及**所有超出面板右沿的元素清单**（这次就是靠它定位到「切在右沿」的）。

数据来源：先读 `scratch/snapshot.json`（5 分钟内有效），否则打 `/dsh-stock-pet/snapshot`
（插件路由不需要登录 token），都拿不到就用内置样本 → 完全离线也能跑。

`scratch/` 是 gitignore 的临时目录；`--collapsed` 之外的默认参数每次都重写 `lib/client.js` 的副本，
所以预览永远跟仓库同源。

## 五点五、三个落点的体检（2026-12-01 补）

`panel` 是主用形态（已经验过 216/260/320），另外两条一直只有「应该没问题」。这次用
`panel-preview` 的 `--placement` 把它们都量了一遍：

| 落点 | 宽度 | 结果 |
|---|---|---|
| `panel`（自己挤出来的窄栏） | 216 / 260 / 320 | 横向溢出 0（`sm` / `sm` / `md`） |
| `side`（右侧浮层，180–460） | 180 / 200 / 216 / 280 / 460 | **180 时溢出 68px** → 修好后全 0（`xs`×2 / `sm` / `sm` / `lg`） |
| 宿主自己的 `sidebar.right.pane.tab` | 220 / 260 / 300 / 340 / 380 / 440 | 全 0（`sm` / `sm` / `md` / `md` / `lg` / `lg`） |

**180px 那个溢出是真空子**：浮层用的面板表头（`🐟 大肥鱼炒股` + 免责药丸 + `M5 模拟盘`）
在 180px 里排不下，最后那截直接顶出面板右沿。修法：表头允许折行（`.dsp-panelhead`）、
药丸可省略、`xs` 档把 `M5 模拟盘` 小标签藏掉。

跑法：

    node scripts/panel-preview.mjs --placement side --width 180
    node scripts/panel-preview.mjs --placement tab  --width 340   # 宿主宽度由它自己定，这里只是模拟

> `tab` 模式会走 `sidebarRightTabs` 服务（boot 里打了个最小的桩），
> 没有那个桩 `registerSideTab` 会直接降级返回，`pane.tab` 永远测不到 —— 这一点也记一笔。

## 六、已知限制 / 下一步

- 预览用的是迷你 React（只支持 `useState/useEffect/useRef`），交互（点按钮、拖动把手）
  不会真的跑；要看交互还是得刷新页面。
- `railY` 仍是「视口百分比」而不是像素，换分辨率后把手位置会跟着动 —— 没改，属于 M1.5 的既有设计。
- 面板高度在 5 秒轮询下会随决策卡文案长短轻微跳动（老问题，与本次无关）。
