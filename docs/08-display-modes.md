# 08 · 行情条显示形态（M1.5）

> 目标：行情条不再只有「输入框上方」一种落点。用户在
> **设置 → 模拟炒股 → 行情条放哪儿** 里选，保存后立刻生效（无需重启）。

## 五种形态

| id | 名字 | 落点 | 说明 |
|---|---|---|---|
| `dock` | 输入框上方 | `conversation.input.dock` | 默认。**占布局**（composer 上方整条），不遮任何内容 |
| `top` | 界面最顶端 | `shell.overlay` + fixed | 贴窗口顶边，压在标题栏下沿之上 |
| `bottom` | 界面最底端 | `shell.overlay` + fixed | 贴窗口底边（状态栏那一带） |
| `side` | 右侧小面板 | `shell.overlay` + fixed | 右侧一整块行情面板，**可收起成一条竖把手**（🐟），点把手展开 |
| `off` | 不显示 | — | 彻底关掉，桌面只留右侧栏（M2 起还有持仓页） |

`side` 额外两个配置：`sidePanelWidth`（180–460px，默认 280）、
`sidePanelPinned`（默认 true = 常驻展开；false = 默认收起成把手）。
面板上的「›」按钮随时收起，收起后的 🐟 把手随时展开——这是界面态，不改配置。

## 为什么这么实现

1. **两个槽位都注册，组件自门控。** `conversation.input.dock` 与 `shell.overlay` 各挂一个入口，
   组件读 `config.tickerPlacement` 决定自己画不画。好处：设置里换形态**立刻生效**，
   不用重挂槽位、不用重启。
2. **`shell.overlay` 是 root 级浮层**，不占布局、跨会话常驻，所以 top/bottom/side 的位置
   全靠自己 `position: fixed`；`shell.bottom` 是 single 槽且被 experimental-inspector 占着，
   不能用（docs/03 §a2）。
3. **一条共享轮询喂所有入口。** 之前 `useSnapshot()` 一挂载就自己拉一次 `/snapshot`；
   现在行情条 + 右侧面板 + 设置卡片可能同时存在，各自拉就是 5 倍请求。
   改成 `snapshotStore`（一个循环 + 多订阅者），周期仍由 `pollIntervalSec` 决定。
4. **浮层配色一律吃宿主主题变量**（`--dsw-alias-bg-layer-1` / `--dsw-alias-border`），
   深色浅色主题都不用单独适配。

## 配置默认值（lib/config.js）

    tickerPlacement: "dock"     // dock | top | bottom | side | off
    sidePanelWidth:  280         // clamp 到 180–460
    sidePanelPinned: true

非法值不废配置：枚举认不出就沿用上一个值，宽度越界就夹紧（`sanitizeConfig`）。

## 顺手记一笔：右侧栏 tab 仍没挂上

`sidebarRightTabs.register(...) + sidebar.right.pane.tab` 这套（dsh-pet 用的）我们试了，
但 live Inspector 里 `pane.tab` 始终没有我们的 key，而 dsh-pet 的 `dsh-pet-chat` 在。
说明这套 API 的形状跟我们的写法还有差异（或该服务在本版行为不同）。代码里保留 best-effort
注册 + 降级，M2 需要「右侧栏常驻页」时再攻。**当前 `side` 形态走浮层，不依赖它。**
