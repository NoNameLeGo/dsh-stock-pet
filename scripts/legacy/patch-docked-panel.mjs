#!/usr/bin/env node
/**
 * 第五种形态 panel：真正挤压主界面的右侧窄栏（不是浮层）。
 *
 * 做法：把窗口根容器的宽度缩掉 panelWidth（默认 216px），窄栏自己 fixed 在右侧那一条；
 * 收起时只缩 RAIL_PX（一条竖把手），主界面随手展开/收起变化。
 */
import fs from "node:fs"

function patch(file, pairs) {
	let source = fs.readFileSync(file, "utf8")
	const before = source
	for (const [label, from, to] of pairs) {
		const at = source.indexOf(from)
		if (at < 0) throw new Error(file + " 找不到锚点：" + label)
		if (source.indexOf(from, at + 1) >= 0) throw new Error(file + " 锚点不唯一：" + label)
		source = source.slice(0, at) + to + source.slice(at + from.length)
		console.log("✓ " + file + " · " + label)
	}
	if (source !== before) fs.writeFileSync(file, source)
}

// ---------------------------------------------------------------- config.js
patch("lib/config.js", [
	["枚举加 panel", `	tickerPlacement: ["top", "bottom", "side", "off"],`, `	tickerPlacement: ["top", "bottom", "side", "panel", "off"],`],
	[
		"新增 panelWidth 默认值",
		`	// side 模式的面板宽度与默认展开状态（「常驻」= true）
	sidePanelWidth: 280,
	sidePanelPinned: true,`,
		`	// 面板宽度与默认展开状态（「常驻」= true）
	//   side  = 浮层面板，宽 180–460（默认 280）
	//   panel = 挤压主界面的右侧窄栏，宽 160–320（默认 216，窄一点才好常驻）
	sidePanelWidth: 280,
	panelWidth: 216,
	sidePanelPinned: true,`,
	],
	[
		"sanitize panelWidth",
		`	config.sidePanelPinned = toBool(source.sidePanelPinned, base.sidePanelPinned)`,
		`	config.sidePanelPinned = toBool(source.sidePanelPinned, base.sidePanelPinned)
	config.panelWidth = clampNumber(source.panelWidth ?? base.panelWidth, 160, 320, base.panelWidth)`,
	],
])

// ---------------------------------------------------------------- client.js
patch("lib/client.js", [
	[
		"PLACEMENTS 加 panel",
		`		const PLACEMENTS = [
			{ id: "bottom", label: "界面最底端（状态栏下面）" },
			{ id: "top", label: "界面最顶端" },
			{ id: "side", label: "右侧小面板" },
			{ id: "off", label: "不显示" },
		]`,
		`		const PLACEMENTS = [
			{ id: "bottom", label: "界面最底端（状态栏下面）" },
			{ id: "top", label: "界面最顶端" },
			{ id: "panel", label: "右侧窄栏（挤压主界面 · 可收起）" },
			{ id: "side", label: "右侧浮层（盖在界面上）" },
			{ id: "off", label: "不显示" },
		]
		/** 窄栏收起后只剩把手，主界面只让出这么宽。 */
		const RAIL_PX = 26`,
	],
	[
		"stripLayout 支持宽度挤压",
		`		function stripLayout(placement) {
			if (typeof document === "undefined" || !document.body) return null
			const root = document.getElementById("root") ?? document.body.firstElementChild ?? document.body
			if (!root || !root.style) return null
			const clear = () => {
				root.style.height = ""
				root.style.marginTop = ""
			}
			if (placement !== "bottom" && placement !== "top") {
				clear()
				return null
			}
			const apply = () => {
				const available = Math.max(240, window.innerHeight - TICKER_STRIP_PX)
				root.style.height = available + "px"
				root.style.marginTop = placement === "top" ? TICKER_STRIP_PX + "px" : ""
			}
			apply()
			window.addEventListener("resize", apply)
			return {
				describe: () => root.tagName + "#" + (root.id || "-") + "." + String(root.className || "-").slice(0, 60),
				dispose() {
					window.removeEventListener("resize", apply)
					clear()
				},
			}
		}`,
		`		/** 找窗口根容器：#root → body 第一个元素 → body。找不到就返回 null（不硬改布局）。 */
		function layoutRoot() {
			if (typeof document === "undefined" || !document.body) return null
			const root = document.getElementById("root") ?? document.body.firstElementChild ?? document.body
			return root && root.style ? root : null
		}

		/**
		 * 给浮层/窄栏腾地方 —— 我们无法改宿主布局，就把窗口根容器缩掉一条：
		 *   · 底/顶形态缩高度（状态栏 / 标题栏让位）
		 *   · panel 形态缩宽度（主界面变窄，右侧那一条留给窄栏）
		 * 全部跟随 resize 重算，切走形态时清空内联样式。
		 */
		function reserveSpace(placement, widthPx) {
			const root = layoutRoot()
			if (!root) return null
			const clear = () => {
				root.style.height = ""
				root.style.marginTop = ""
				root.style.width = ""
			}
			const vertical = placement === "bottom" || placement === "top"
			const horizontal = placement === "panel"
			if (!vertical && !horizontal) {
				clear()
				return null
			}
			const apply = () => {
				clear()
				if (vertical) {
					root.style.height = Math.max(240, window.innerHeight - TICKER_STRIP_PX) + "px"
					root.style.marginTop = placement === "top" ? TICKER_STRIP_PX + "px" : ""
				}
				if (horizontal) root.style.width = Math.max(320, window.innerWidth - widthPx) + "px"
			}
			apply()
			window.addEventListener("resize", apply)
			return {
				describe: () => root.tagName + "#" + (root.id || "-") + "." + String(root.className || "-").slice(0, 60),
				dispose() {
					window.removeEventListener("resize", apply)
					clear()
				},
			}
		}`,
	],
	[
		"OverlayHost 接入 panel",
		`		function OverlayHost() {
			const snapshot = useSnapshot()
			const placement = placementOf(snapshot)
			react.useEffect(() => {
				const handle = stripLayout(placement)
				if (handle) dspTrace("strip.layout", handle.describe() + " innerHeight=" + (typeof window === "undefined" ? "?" : window.innerHeight))
				return () => handle?.dispose()
			}, [placement])
			if (placement === "top") return h("div", { style: css.tickerTop }, h(Ticker, {}))
			if (placement === "bottom") return h("div", { style: css.tickerBottom }, h(Ticker, {}))
			if (placement === "side") return h(SideDock, { config: snapshot.body?.config })
			return null
		}`,
		`		function OverlayHost() {
			const snapshot = useSnapshot()
			const placement = placementOf(snapshot)
			const config = snapshot.body?.config
			// panel 形态由 DockedPanel 自己管占位（它知道当前是展开还是收起），其余形态在这里定。
			react.useEffect(() => {
				if (placement === "panel") return undefined
				const handle = reserveSpace(placement, 0)
				if (handle) dspTrace("strip.layout", placement + " " + handle.describe() + " innerHeight=" + (typeof window === "undefined" ? "?" : window.innerHeight))
				return () => handle?.dispose()
			}, [placement])
			if (placement === "top") return h("div", { style: css.tickerTop }, h(Ticker, {}))
			if (placement === "bottom") return h("div", { style: css.tickerBottom }, h(Ticker, {}))
			if (placement === "panel") return h(DockedPanel, { config })
			if (placement === "side") return h(SideDock, { config })
			return null
		}

		/**
		 * 右侧窄栏：**参与布局**的一列，不是浮层。
		 * 展开时把主界面缩掉 panelWidth（默认 216），自己占右侧那一条；
		 * 收起时只缩一条把手宽，主界面重新变宽。
		 */
		function DockedPanel({ config }) {
			const pinned = config?.sidePanelPinned !== false
			const [open, setOpen] = react.useState(pinned)
			react.useEffect(() => setOpen(pinned), [pinned])
			const width = Math.min(320, Math.max(160, Number(config?.panelWidth) || 216))
			const occupied = open ? width : RAIL_PX
			react.useEffect(() => {
				const handle = reserveSpace("panel", occupied)
				if (handle) dspTrace("panel.layout", handle.describe() + " 占 " + occupied + "px")
				return () => handle?.dispose()
			}, [occupied])
			if (!open) {
				return h(
					"div",
					{ style: { ...css.sideRail, top: "50%", bottom: "auto", width: RAIL_PX + "px" } },
					h("button", { type: "button", style: { ...css.sideRailButton, width: RAIL_PX + "px", height: "72px" }, title: "展开「大肥鱼炒股」", onClick: () => setOpen(true) }, "🐟"),
				)
			}
			return h(
				"div",
				{ style: { ...css.sidePanel, top: "0", bottom: "0", width: width + "px", borderRadius: "0" } },
				h("button", { type: "button", style: css.sideCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
				h(StockPanel, {}),
			)
		}`,
	],
	[
		"设置页宽度行同时服务 side / panel",
		`				current.tickerPlacement === "side"
					? h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h("span", { style: css.label }, "右侧面板宽度（px）"),
							h("input", {
								style: { ...css.input, width: "72px" },
								type: "number",
								min: 180,
								max: 460,
								value: current.sidePanelWidth,
								onChange: (event) => update({ sidePanelWidth: event.target.value }),
							}),`,
		`				current.tickerPlacement === "side" || current.tickerPlacement === "panel"
					? h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h("span", { style: css.label }, current.tickerPlacement === "panel" ? "窄栏宽度（px）" : "浮层面板宽度（px）"),
							h("input", {
								style: { ...css.input, width: "72px" },
								type: "number",
								min: current.tickerPlacement === "panel" ? 160 : 180,
								max: current.tickerPlacement === "panel" ? 320 : 460,
								value: current.tickerPlacement === "panel" ? current.panelWidth : current.sidePanelWidth,
								onChange: (event) =>
									update(
										current.tickerPlacement === "panel"
											? { panelWidth: event.target.value }
											: { sidePanelWidth: event.target.value },
									),
							}),`,
	],
	[
		"draft 带上 panelWidth",
		`				sidePanelWidth: config?.sidePanelWidth ?? 280,
				sidePanelPinned: config?.sidePanelPinned !== false,`,
		`				sidePanelWidth: config?.sidePanelWidth ?? 280,
				panelWidth: config?.panelWidth ?? 216,
				sidePanelPinned: config?.sidePanelPinned !== false,`,
	],
	[
		"save 带上 panelWidth",
		`					sidePanelWidth: Number(current.sidePanelWidth) || 280,`,
		`					sidePanelWidth: Number(current.sidePanelWidth) || 280,
					panelWidth: Number(current.panelWidth) || 216,`,
	],
])

console.log("done")
