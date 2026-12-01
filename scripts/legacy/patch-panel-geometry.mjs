#!/usr/bin/env node
/**
 * 修 panel 形态的两个几何问题：
 *   1. 面板从 y=0 开始，压住窗口右上角的 最小化/最大化/关闭 —— 改成从标题栏下面开始
 *   2. 收起按钮被窗口按钮挡住点不到 —— 挪进面板自己的标题行，和标题同一行
 */
import fs from "node:fs"

const FILE = "lib/client.js"
let source = fs.readFileSync(FILE, "utf8")
const before = source

function replaceOnce(label, from, to) {
	const at = source.indexOf(from)
	if (at < 0) throw new Error("找不到锚点：" + label)
	if (source.indexOf(from, at + 1) >= 0) throw new Error("锚点不唯一：" + label)
	source = source.slice(0, at) + to + source.slice(at + from.length)
	console.log("✓ " + label)
}

if (source.includes("PANEL_TOP_PX")) {
	console.log("· 已修过，跳过")
	process.exit(0)
}

replaceOnce(
	"常量：面板起点高度",
	`		/** 窄栏收起后只剩把手，主界面只让出这么宽。 */
		const RAIL_PX = 26`,
	`		/** 窄栏收起后只剩把手，主界面只让出这么宽。 */
		const RAIL_PX = 26
		/**
		 * 窄栏从窗口顶端往下这么多开始 —— 上面那条是宿主的标题栏（应用／编辑菜单 +
		 * 最小化/最大化/关闭），面板从 y=0 起会正好压住那三个按钮，收起按钮也会被挡着点不到。
		 */
		const PANEL_TOP_PX = 48`,
)

replaceOnce(
	"css 增加面板标题行",
	`			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },`,
	`			panelHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", padding: "8px 8px 4px 12px", borderBottom: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.2))", position: "sticky", top: "0", zIndex: 27, background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.96))" },
			panelCollapse: { width: "20px", height: "20px", padding: "0", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "transparent", color: "inherit", cursor: "pointer", lineHeight: "1", fontSize: "13px", flex: "0 0 auto" },
			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },`,
)

replaceOnce(
	"DockedPanel 让开标题栏 + 自带标题行",
	`			return h(
				"div",
				{ style: { ...css.sidePanel, top: "0", bottom: "0", width: width + "px", borderRadius: "0" } },
				h("button", { type: "button", style: css.sideCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
				h(StockPanel, {}),
			)`,
	`			return h(
				"div",
				{ style: { ...css.sidePanel, top: PANEL_TOP_PX + "px", bottom: "0", width: width + "px", borderRadius: "0", boxShadow: "none" } },
				h(
					"div",
					{ style: css.panelHead },
					h("span", { style: { ...css.title, fontSize: "12px" } }, "🐟 炒股"),
					h("button", { type: "button", style: css.panelCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
				),
				h(StockPanel, { hideHeader: true }),
			)`,
)

replaceOnce(
	"StockPanel 支持藏头",
	`		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区。 */
		function StockPanel() {`,
	`		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区（hideHeader 给窄栏自带标题行时用）。 */
		function StockPanel({ hideHeader } = {}) {`,
)

replaceOnce(
	"StockPanel 头部按参数隐藏",
	`				h("div", { style: css.spread }, h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })), h("span", { style: css.small }, "M1 行情")),`,
	`				hideHeader ? null : h("div", { style: css.spread }, h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })), h("span", { style: css.small }, "M1 行情")),`,
)

if (source === before) throw new Error("没有任何改动")
fs.writeFileSync(FILE, source)
console.log("已写入 " + FILE)
