#!/usr/bin/env node
/**
 * 把收起/展开合并成一个「右侧把手」：
 *   · 位置恒定：贴在窄栏左沿（收起时贴窗口右沿），垂直位置由 railY% 决定
 *   · 可拖动：按住上下移动，松手记住（写进 config.railY）
 *   · 轻点=切换展开/收起；拖过 3px 就算拖动，不触发切换
 * 收起时不再占宽度（主界面完全还原），只留一个浮起的小把手。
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

// ---------------- config.js ----------------
patch("lib/config.js", [
	[
		"新增 railY",
		`	sidePanelWidth: 280,
	panelWidth: 216,`,
		`	sidePanelWidth: 280,
	panelWidth: 216,
	// 右侧把手在窗口高度上的位置（百分比）：用户拖动后记住，5–95 之间
	railY: 50,`,
	],
	[
		"sanitize railY",
		`	config.panelWidth = clampNumber(source.panelWidth ?? base.panelWidth, 160, 320, base.panelWidth)`,
		`	config.panelWidth = clampNumber(source.panelWidth ?? base.panelWidth, 160, 320, base.panelWidth)
	config.railY = clampNumber(source.railY ?? base.railY, 5, 95, base.railY)`,
	],
])

// ---------------- client.js ----------------
patch("lib/client.js", [
	[
		"css：把手样式",
		`			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },`,
		`			railHandle: { position: "fixed", transform: "translateY(-50%)", zIndex: 28, pointerEvents: "auto", width: "20px", height: "58px", padding: "0", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", borderRight: "0", borderRadius: "8px 0 0 8px", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.94))", color: "inherit", cursor: "grab", fontSize: "13px", lineHeight: "1", display: "flex", alignItems: "center", justifyContent: "center", userSelect: "none", touchAction: "none", boxShadow: "-3px 0 10px rgba(0,0,0,0.18)" },
			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },`,
	],
	[
		"DockedPanel：一个把手 + 收起不占宽",
		`		function DockedPanel({ config }) {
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
			}`,
		`		function clampPct(value) {
			const numeric = Number(value)
			if (!Number.isFinite(numeric)) return 50
			return Math.min(95, Math.max(5, numeric))
		}

		function DockedPanel({ config }) {
			const pinned = config?.sidePanelPinned !== false
			const [open, setOpen] = react.useState(pinned)
			react.useEffect(() => setOpen(pinned), [pinned])
			const width = Math.min(320, Math.max(160, Number(config?.panelWidth) || 216))
			// 把手的垂直位置：拖动后写进 config.railY，重启也记得
			const [railY, setRailY] = react.useState(clampPct(config?.railY ?? 50))
			react.useEffect(() => setRailY(clampPct(config?.railY ?? 50)), [config?.railY])
			// 收起时完全不占宽度，主界面还原；只留一个浮起的把手
			const occupied = open ? width : 0
			react.useEffect(() => {
				const handle = reserveSpace("panel", occupied)
				if (handle) dspTrace("panel.layout", handle.describe() + " 占 " + occupied + "px")
				return () => handle?.dispose()
			}, [occupied])

			/**
			 * 按住上下拖 = 改位置；轻点 = 收起/展开。
			 * 位移超过 3px 就判定为拖动，松手时不再切换。
			 */
			const beginDrag = (event) => {
				event.preventDefault?.()
				const startY = event.clientY
				const startPct = railY
				let moved = false
				const onMove = (moveEvent) => {
					const delta = moveEvent.clientY - startY
					if (Math.abs(delta) > 3) moved = true
					setRailY(clampPct(startPct + (delta / Math.max(1, window.innerHeight)) * 100))
				}
				const onUp = () => {
					window.removeEventListener("pointermove", onMove)
					window.removeEventListener("pointerup", onUp)
					if (!moved) {
						setOpen((value) => !value)
						return
					}
					setRailY((value) => {
						const rounded = Math.round(clampPct(value))
						fetchJson(CONFIG_URL, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ railY: rounded }),
						}).catch(() => {})
						return rounded
					})
				}
				window.addEventListener("pointermove", onMove)
				window.addEventListener("pointerup", onUp)
			}

			const handleButton = h("button", {
				type: "button",
				key: "dsp-rail-handle",
				style: { ...css.railHandle, right: (open ? width : 0) + "px", top: railY + "%" },
				title: open ? "点一下收起 · 按住可上下拖动" : "点一下展开 · 按住可上下拖动",
				onPointerDown: beginDrag,
			}, open ? "›" : "🐟")

			if (!open) return handleButton`,
	],
	[
		"DockedPanel：渲染时带上把手、去掉头部按钮",
		`				h(
					"div",
					{
						style: {
							flex: "1 1 auto",`,
		`				handleButton,
				h(
					"div",
					{
						style: {
							flex: "1 1 auto",`,
	],
	[
		"窄栏头部去掉收起按钮（统一用把手）",
		`					h(
						"div",
						{ style: css.panelHead },
						h("span", { style: { ...css.title, fontSize: "12px" } }, "🐟 炒股"),
						h("button", { type: "button", style: css.panelCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
					),`,
		`					h("div", { style: css.panelHead }, h("span", { style: { ...css.title, fontSize: "12px" } }, "🐟 炒股")),`,
	],
])

console.log("done")
