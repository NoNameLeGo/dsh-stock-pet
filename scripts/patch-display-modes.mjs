#!/usr/bin/env node
/**
 * M1.5 显示形态补丁：行情条位置可配置 + 右侧可收起小面板。
 *
 * 改 lib/client.js：
 *   1. usePoll/useSnapshot → 一条共享轮询（ticker / 面板 / 设置卡片同时挂载时只请求一次）
 *   2. 新增 OverlayHost / TickerTop / TickerBottom / SideDock
 *   3. registerTicker：dock 与 shell.overlay 两处注册，组件各自按配置自门控
 *   4. 设置卡片：加「行情条位置 / 右侧面板宽度 / 默认展开」
 *
 * 幂等：已经打过就跳过。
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

const MARK = "snapshotStore"
if (source.includes(MARK)) {
	console.log("· 已经打过补丁，跳过")
	process.exit(0)
}

// ---------------------------------------------------------------- 1. 共享轮询
const OLD_POLL = `		/**
		 * 轮询钩子：失败保留上一次成功的数据（只标 error），
		 * 这样网络抖一下不会让面板闪成空白（docs/01 §6 网络失败只降级）。
		 */
		function usePoll(url, intervalMs) {
			const [state, setState] = react.useState({ status: "loading" })
			const period = Math.max(2000, Number(intervalMs) || 5000)
			react.useEffect(() => {
				let alive = true
				let timer = null
				const tick = () => {
					fetchJson(url)
						.then((body) => {
							if (alive) setState({ status: "ok", body, at: Date.now(), error: null })
						})
						.catch((error) => {
							if (!alive) return
							setState((previous) =>
								previous && previous.status === "ok"
									? { ...previous, error: String(error?.message ?? error) }
									: { status: "error", message: String(error?.message ?? error) },
							)
						})
						.finally(() => {
							if (alive) timer = setTimeout(tick, period)
						})
				}
				tick()
				return () => {
					alive = false
					if (timer) clearTimeout(timer)
				}
			}, [url, period])
			return state
		}

		/** 快照轮询：配置里给的 pollIntervalSec 决定周期（默认 5s）。 */
		function useSnapshot() {
			const [intervalMs, setIntervalMs] = react.useState(5000)
			const state = usePoll(SNAPSHOT_URL, intervalMs)
			react.useEffect(() => {
				const configured = state.body?.config?.pollIntervalSec
				if (configured) setIntervalMs(Math.max(2, Number(configured)) * 1000)
			}, [state.body?.config?.pollIntervalSec])
			return state
		}`

const NEW_POLL = `		/**
		 * 共享快照轮询。
		 *
		 * 行情条现在有 4 个可能的落点（dock / 顶端 / 底端 / 右侧面板），再加上设置卡片，
		 * 各自独立轮询就是 5 倍请求同一个接口。所以只留一条循环、多个订阅者；
		 * 行情条与面板都从 store 读，切换显示形态不会重开轮询。
		 *
		 * 失败保留上一次成功的数据（只标 error），网络抖一下不会让面板闪成空白
		 * （docs/01 §6 网络失败只降级）。
		 */
		const snapshotStore = (() => {
			const listeners = new Set()
			let state = { status: "loading" }
			let period = 5000
			let timer = null
			let running = false
			const emit = () => {
				for (const listener of listeners) {
					try {
						listener(state)
					} catch {
						// 单个订阅者出错不许拖垮别人
					}
				}
			}
			const tick = () => {
				timer = null
				fetchJson(SNAPSHOT_URL)
					.then((body) => {
						state = { status: "ok", body, at: Date.now(), error: null }
					})
					.catch((error) => {
						const message = String(error?.message ?? error)
						state = state.status === "ok" ? { ...state, error: message } : { status: "error", message }
					})
					.finally(() => {
						emit()
						if (running) timer = setTimeout(tick, period)
					})
			}
			return {
				get: () => state,
				setPeriod(seconds) {
					const next = Math.max(2000, Math.round((Number(seconds) || 5) * 1000))
					if (next === period) return
					period = next
					if (!running) return
					if (timer) clearTimeout(timer)
					timer = setTimeout(tick, period)
				},
				subscribe(listener) {
					listeners.add(listener)
					listener(state)
					if (!running) {
						running = true
						tick()
					}
					return () => {
						listeners.delete(listener)
						if (listeners.size === 0) {
							running = false
							if (timer) clearTimeout(timer)
							timer = null
						}
					}
				},
			}
		})()

		/** 快照钩子：多个入口共用同一条轮询。 */
		function useSnapshot() {
			const [state, setState] = react.useState(snapshotStore.get())
			react.useEffect(() => snapshotStore.subscribe(setState), [])
			const configured = state.body?.config?.pollIntervalSec
			react.useEffect(() => {
				if (configured) snapshotStore.setPeriod(configured)
			}, [configured])
			return state
		}`

replaceOnce("共享轮询 store", OLD_POLL, NEW_POLL)

// ---------------------------------------------------------------- 2. 顶/底/侧 外形
replaceOnce(
	"css 新增 top/bottom/side",
	`			tickerDock: { width: "100%", borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, transparent)" },
			tickerFloat: { position: "fixed", left: "0", right: "0", bottom: "0", zIndex: 30, borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.72))", backdropFilter: "blur(6px)" },`,
	`			tickerDock: { width: "100%", borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, transparent)" },
			tickerTop: { position: "fixed", top: "0", left: "0", right: "0", zIndex: 40, borderBottom: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.78))", backdropFilter: "blur(6px)" },
			tickerBottom: { position: "fixed", left: "0", right: "0", bottom: "0", zIndex: 40, borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.78))", backdropFilter: "blur(6px)" },
			sidePanel: { position: "fixed", top: "56px", right: "0", bottom: "96px", zIndex: 26, overflowY: "auto", overscrollBehavior: "contain", borderLeft: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.28))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.9))", backdropFilter: "blur(8px)", borderRadius: "10px 0 0 10px", boxShadow: "-6px 0 18px rgba(0,0,0,0.18)" },
			sideCollapse: { position: "absolute", top: "8px", right: "10px", zIndex: 27, width: "20px", height: "20px", padding: "0", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "transparent", color: "inherit", cursor: "pointer", lineHeight: "1", fontSize: "13px" },
			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },
			sideRailButton: { width: "28px", height: "40px", padding: "0", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", borderRight: "0", borderRadius: "8px 0 0 8px", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.9))", color: "inherit", cursor: "pointer", fontSize: "15px", boxShadow: "-4px 0 12px rgba(0,0,0,0.2)" },`,
)

// ---------------------------------------------------------------- 3. 组件
replaceOnce(
	"新增 OverlayHost / 侧面板组件",
	`		/** dock 槽给的是整条宽度，边框和底色由我们补。 */
		function TickerDock() {
			return h("div", { style: css.tickerDock }, h(Ticker, {}))
		}

		/** 退路：浮层里贴底（不占布局，靠自己 fixed 定位）。 */
		function TickerFloat() {
			return h("div", { style: css.tickerFloat }, h(Ticker, {}))
		}`,
	`		/** 读当前显示形态；配置没回来之前先按 dock 处理，避免闪一下空白。 */
		function placementOf(snapshot) {
			const placement = snapshot?.body?.config?.tickerPlacement
			return typeof placement === "string" ? placement : "dock"
		}

		/** dock 槽给的是整条宽度，边框和底色由我们补；只在 dock 形态下出现。 */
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
		}

		/**
		 * 右侧小面板：可常驻、可收起成一条竖把手。
		 * 「常驻/收起」的默认值来自配置（sidePanelPinned），但用户在界面上点过之后以点过的为准。
		 */
		function SideDock({ config }) {
			const pinned = config?.sidePanelPinned !== false
			const [open, setOpen] = react.useState(pinned)
			react.useEffect(() => setOpen(pinned), [pinned])
			const width = Math.min(460, Math.max(180, Number(config?.sidePanelWidth) || 280))
			if (!open) {
				return h(
					"div",
					{ style: css.sideRail },
					h("button", { type: "button", style: css.sideRailButton, title: "展开「大肥鱼炒股」", onClick: () => setOpen(true) }, "🐟"),
				)
			}
			return h(
				"div",
				{ style: { ...css.sidePanel, width: width + "px" } },
				h("button", { type: "button", style: css.sideCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
				h(StockPanel, {}),
			)
		}`,
)

// ---------------------------------------------------------------- 4. 注册
replaceOnce(
	"registerTicker 两处注册",
	`		/** 底部 ticker：优先输入框上方的 dock 整条；没有这个槽才退到浮层贴底。 */
		function registerTicker(ctx) {
			try {
				ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: PLUGIN, order: 30 }, () => h(TickerDock, {})))
				return
			} catch (error) {
				console.warn("[dsh-stock-pet] conversation.input.dock 不可用，ticker 退到浮层:", error)
			}
			try {
				ctx.slots.inject("shell.overlay", () => ctx.slots.register({ name: "shell.overlay", id: PLUGIN, order: 30 }, () => h(TickerFloat, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] shell.overlay 也不可用（降级为无底部 ticker）:", error)
			}
		}`,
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
			try {
				ctx.slots.inject("shell.overlay", () =>
					ctx.slots.register({ name: "shell.overlay", id: PLUGIN, order: 30 }, () => h(OverlayHost, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] shell.overlay 不可用（顶部/底部/侧栏都上不去）:", error)
			}
		}`,
)

if (source === before) throw new Error("没有任何改动，检查锚点")
fs.writeFileSync(FILE, source)
console.log("已写入 " + FILE)
