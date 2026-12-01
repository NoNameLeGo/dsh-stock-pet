#!/usr/bin/env node
/**
 * 把「输入框上方」这种落点删掉，并把「界面最底端」改成真正的窗口最底边：
 * 给 body 补一条底部内边距，让 DSH 自带的状态栏（轮次 / tok/s / 缓存命中）上移，
 * ticker 落在这条状态栏下面 —— 而不是盖在它身上。
 */
import fs from "node:fs"

const CLIENT = "lib/client.js"
const CONFIG = "lib/config.js"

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

// ---------------- config.js：默认改 bottom，枚举去掉 dock ----------------
patch(CONFIG, [
	[
		"默认落点改 bottom",
		`	// 行情条放哪儿：dock=输入框上方（默认）/ top=界面最顶端 / bottom=界面最底端 /
	// side=右侧小面板（可收起）/ off=不显示
	tickerPlacement: "dock",`,
		`	// 行情条放哪儿：bottom=界面最底端（默认，排在状态栏下面）/ top=界面最顶端 /
	// side=右侧小面板（可收起）/ off=不显示
	// （原「输入框上方」dock 已按用户要求移除）
	tickerPlacement: "bottom",`,
	],
	["枚举去掉 dock", `	tickerPlacement: ["dock", "top", "bottom", "side", "off"],`, `	tickerPlacement: ["top", "bottom", "side", "off"],`],
])

// ---------------- client.js ----------------
patch(CLIENT, [
	[
		"PLACEMENTS 去掉 dock",
		`		/** 行情条可选的显示形态（与 config.tickerPlacement 一并校验，见 lib/config.js 的 ENUMS）。 */
		const PLACEMENTS = [
			{ id: "dock", label: "输入框上方" },
			{ id: "top", label: "界面最顶端" },
			{ id: "bottom", label: "界面最底端" },
			{ id: "side", label: "右侧小面板" },
			{ id: "off", label: "不显示" },
		]`,
		`		/** 行情条可选的显示形态（与 config.tickerPlacement 一并校验，见 lib/config.js 的 ENUMS）。 */
		const PLACEMENTS = [
			{ id: "bottom", label: "界面最底端（状态栏下面）" },
			{ id: "top", label: "界面最顶端" },
			{ id: "side", label: "右侧小面板" },
			{ id: "off", label: "不显示" },
		]
		/** 底/顶形态占的高度（px）：body 补同样多的内边距，状态栏才会让开而不是被盖住。 */
		const TICKER_STRIP_PX = 24`,
	],
	[
		"CSS 增加 body 让位类",
		`			'.dsp-pet[data-mood="celebrate"]{animation-duration:0.9s}'`,
		`			'.dsp-pet[data-mood="celebrate"]{animation-duration:0.9s}' +
			// 底/顶形态：给 body 让出同高的一条，DSH 自带状态栏/标题栏上移或下移，
			// 行情条落在它们外侧，而不是压在上面。
			"body.dsp-strip-bottom{padding-bottom:" +
			TICKER_STRIP_PX +
			"px !important}" +
			"body.dsp-strip-top{padding-top:" +
			TICKER_STRIP_PX +
			"px !important}"`,
	],
	[
		"删掉 TickerDock、改为只由浮层承载",
		`		/** dock 槽给的是整条宽度，边框和底色由我们补；只在 dock 形态下出现。 */
		function TickerDock() {
			const snapshot = useSnapshot()
			if (placementOf(snapshot) !== "dock") return null
			return h("div", { style: css.tickerDock }, h(Ticker, {}))
		}

		/**
		 * 浮层宿主：顶端 / 底端 ticker 与右侧小面板都挂在这里。
		 * shell.overlay 是 root 级浮层（不占布局、跨会话常驻），所以位置要自己 fixed。
		 */
		function OverlayHost() {
			const snapshot = useSnapshot()
			const placement = placementOf(snapshot)
			if (placement === "top") return h("div", { style: css.tickerTop }, h(Ticker, {}))
			if (placement === "bottom") return h("div", { style: css.tickerBottom }, h(Ticker, {}))
			if (placement === "side") return h(SideDock, { config: snapshot.body?.config })
			return null
		}`,
		`		/**
		 * 浮层宿主：底端 / 顶端 ticker 与右侧小面板都挂在这里。
		 * shell.overlay 是 root 级浮层（不占布局、跨会话常驻），所以位置要自己 fixed；
		 * 顶/底形态再给 body 补一条内边距，把 DSH 自带的状态栏（轮次 · tok/s · 缓存命中）让开。
		 */
		function OverlayHost() {
			const snapshot = useSnapshot()
			const placement = placementOf(snapshot)
			react.useEffect(() => {
				if (typeof document === "undefined" || !document.body) return undefined
				const body = document.body
				body.classList.toggle("dsp-strip-bottom", placement === "bottom")
				body.classList.toggle("dsp-strip-top", placement === "top")
				return () => {
					body.classList.remove("dsp-strip-bottom")
					body.classList.remove("dsp-strip-top")
				}
			}, [placement])
			if (placement === "top") return h("div", { style: css.tickerTop }, h(Ticker, {}))
			if (placement === "bottom") return h("div", { style: css.tickerBottom }, h(Ticker, {}))
			if (placement === "side") return h(SideDock, { config: snapshot.body?.config })
			return null
		}`,
	],
	[
		"placementOf 默认值改 bottom",
		`		/** 读当前显示形态；配置没回来之前先按 dock 处理，避免闪一下空白。 */
		function placementOf(snapshot) {
			const placement = snapshot?.body?.config?.tickerPlacement
			return typeof placement === "string" ? placement : "dock"
		}`,
		`		/** 读当前显示形态；配置没回来之前先按最底端处理（默认形态）。 */
		function placementOf(snapshot) {
			const placement = snapshot?.body?.config?.tickerPlacement
			return typeof placement === "string" ? placement : "bottom"
		}`,
	],
	[
		"registerTicker 只留浮层",
		`		/**
		 * 行情条/面板的挂载点：两个槽都注册，由组件按 config.tickerPlacement 自门控。
		 *   · conversation.input.dock  → dock 形态（输入框上方整条，占布局不遮内容）
		 *   · shell.overlay            → top / bottom / side（浮层，自己 fixed 定位）
		 * 两处都挂的好处：设置里换形态立刻生效，不用重挂槽位。
		 */
		function registerTicker(ctx) {
			try {
				ctx.slots.inject("conversation.input.dock", () =>
					ctx.slots.register({ name: "conversation.input.dock", id: PLUGIN, order: 30 }, () => h(TickerDock, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] conversation.input.dock 不可用（dock 形态没有位置）:", error)
			}
			try {`,
		`		/**
		 * 行情条/面板的挂载点：只挂 shell.overlay 一处（root 级浮层，跨会话常驻），
		 * 由组件按 config.tickerPlacement 自门控选底端 / 顶端 / 右侧面板。
		 * 换形态立刻生效，不用重挂槽位。
		 */
		function registerTicker(ctx) {
			try {`,
	],
	[
		"设置页文案跟着改",
		`					h("span", { style: css.small }, "顶端 / 底端 / 右侧走浮层，不占聊天区域高度；右侧面板可以收起成一条竖把手"),`,
		`					h("span", { style: css.small }, "最底端会排在「轮次 · tok/s · 缓存命中」那条状态栏下面；右侧面板可以收起成一条竖把手"),`,
	],
])

console.log("done")
