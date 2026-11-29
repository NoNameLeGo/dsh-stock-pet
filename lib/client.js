/**
 * dsh-stock-pet —— 浏览器半侧（M1 行情）
 *
 * 三处入口（槽位是 2026-11-29 用 live Slots Inspector 取证后定的，见 docs/03 §a2）：
 *   1. conversation.input.dock 输入框上方那条 ticker（每只轮播 3 秒）
 *   2. sidebarRightTabs.register 建 tab 类型 + sidebar.right.pane.tab 渲面板
 *   3. settings.section        设置卡片（自选股 / 市场开关 / 轮询 / 免责声明）
 *
 * ADR-009 的兜底仍在这里：面板里有一块「宠物区」，按宿主返回的 renderMode 二选一 ——
 *   pet   → dsh-pet 在线，表演交给大肥鱼，我们只写一行状态（不双画）
 *   inline→ 探测不到 dsh-pet，自己画一条 🐟 + 气泡
 *
 * 打包形态：window.__ModuleLoader__.load({ id, factory })，
 * factory(require) 返回 { name, apply }。
 *
 * ⚠️ 纯娱乐模拟盘 · 不构成投资建议（docs/01 §0、ADR-008）。
 */

/**
 * 诊断钩子：把加载过程打到宿主的 /dsh-stock-pet/__boot（宿主侧内存环形缓冲，重启清空）。
 * 只用来回答「模块明明在 web 插件表里，页面上为什么一点注册都没有」。
 * 只发 stage + 一小段文本，不含任何用户数据。
 */
const dspTrace = (() => {
	const url = "/dsh-stock-pet/__boot"
	let budget = 12 // 打点总量上限，避免全局 error 钩子长期往宿主灌噪音
	return (stage, detail) => {
		if (budget <= 0) return
		budget -= 1
		try {
			fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ stage: String(stage), detail: String(detail ?? "").slice(0, 700) }),
				keepalive: true,
			}).catch(() => {})
		} catch {
			// 打点不许把插件带崩
		}
	}
})()

dspTrace(
	"module.start",
	"baseURI=" + (typeof document === "undefined" ? "-" : document.baseURI) + " loader=" + (typeof window === "undefined" ? "no-window" : typeof window.__ModuleLoader__),
)

try {
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener("error", (event) => {
			dspTrace("window.error", (event?.message ?? "") + " @" + (event?.filename ?? "") + ":" + (event?.lineno ?? ""))
		})
		window.addEventListener("unhandledrejection", (event) => {
			const reason = event?.reason
			dspTrace("unhandledrejection", String(reason?.stack ?? reason))
		})
	}
} catch (error) {
	dspTrace("hook.failed", error?.message)
}

window.__ModuleLoader__.load({
	id: "dsh-stock-pet",
	factory: (require) => {
		const module = { exports: {} }
		const exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" })

		dspTrace("factory.enter", "开始求值 factory")
		let react
		try {
			react = require("react")
			dspTrace("factory.react", typeof react?.createElement)
		} catch (error) {
			dspTrace("factory.react.failed", String(error?.stack ?? error))
			throw error
		}
		const h = react.createElement

		const PLUGIN = "dsh-stock-pet"
		/** 右侧栏 tab 的类型 id：既用于 sidebarRightTabs.register 的 id/kind，也用作 pane.tab 的 key。 */
		const TAB_ID = "dsh-stock-pet"
		const TAB_KIND = "dsh-stock-pet"
		/** 行情条可选的显示形态（与 config.tickerPlacement 一并校验，见 lib/config.js 的 ENUMS）。 */
		const PLACEMENTS = [
			{ id: "bottom", label: "界面最底端（状态栏下面）" },
			{ id: "top", label: "界面最顶端" },
			{ id: "panel", label: "右侧窄栏（挤压主界面 · 可收起）" },
			{ id: "side", label: "右侧浮层（盖在界面上）" },
			{ id: "off", label: "不显示" },
		]
		/** 右侧把手宽度：展开/收起两种状态下都占这一条，主界面让出来给它。 */
		const HANDLE_PX = 20
		/**
		 * 窄栏从窗口顶端往下这么多开始 —— 上面那条是宿主的标题栏（应用／编辑菜单 +
		 * 最小化/最大化/关闭），面板从 y=0 起会正好压住那三个按钮，收起按钮也会被挡着点不到。
		 */
		const PANEL_TOP_PX = 48
		/** 底/顶形态占的高度（px）：body 补同样多的内边距，状态栏才会让开而不是被盖住。 */
		const TICKER_STRIP_PX = 24
		const PING_URL = "/dsh-stock-pet/ping"
		const CAPS_URL = "/dsh-stock-pet/capabilities"
		const SNAPSHOT_URL = "/dsh-stock-pet/snapshot"
		const CONFIG_URL = "/dsh-stock-pet/config"
		const DISCLAIMER = "模拟盘 · 不构成投资建议"
		const FETCH_TIMEOUT_MS = 5000
		const TICKER_ROTATE_MS = 3000

		/**
		 * 事件 → 气泡文本。M0 的静态表，M3 起由决策/成交流水驱动，
		 * 与 docs/01 §10 的「事件→动作表」共用同一批 key。
		 */
		const BUBBLES = {
			idle: "还没开市，我先趴会儿…",
			thinking: "让我看看盘…",
			filled: "成交了，我记好了 📒",
			rejected: "这单被拒了…气",
			loss: "又绿了，丢人",
			high: "净值新高！",
			closed: "收盘了，睡着了",
			missing: "大肥鱼不在家，我先顶班",
		}

		/** 事件 → 情绪（决定 emoji 的动作）；M4 换 SVG 时直接复用。 */
		const MOODS = { filled: "idle", rejected: "sad", loss: "sad", high: "celebrate", thinking: "idle", closed: "idle", idle: "idle", missing: "idle" }

		/** 取气泡文本；未知事件退回 idle，永不返回 undefined。 */
		function pickBubble(event) {
			return Object.prototype.hasOwnProperty.call(BUBBLES, event) ? BUBBLES[event] : BUBBLES.idle
		}

		/** 取情绪；未知事件退回 idle。 */
		function pickMood(event) {
			return Object.prototype.hasOwnProperty.call(MOODS, event) ? MOODS[event] : "idle"
		}

		// ---------------------------------------------------------------- 纯函数
		// 这几只纯函数导出给 test/client-smoke.mjs 直接断言，不依赖 React。

		/** 价格格式化：按市场小数位；null 显示破折号（绝不显示 0）。 */
		function formatPrice(value, digits) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const places = Number.isInteger(digits) ? digits : 2
			return Number(value).toFixed(places)
		}

		/** 涨跌幅格式化：总是带符号，两位小数。 */
		function formatPct(value) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const rounded = Number(value).toFixed(2)
			return (Number(value) > 0 ? "+" : "") + rounded + "%"
		}

		/** 涨跌额格式化：带符号。 */
		function formatChange(value) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			return (Number(value) > 0 ? "+" : "") + Number(value).toFixed(2)
		}

		/**
		 * 涨跌颜色。A 股/港股「红涨绿跌」，美股「绿涨红跌」，由 colorScheme 决定；
		 * 零涨跌用中性色，避免 0.00% 也被染成红色让人误会。
		 */
		function toneOf(changePct, colorScheme) {
			const value = Number(changePct)
			if (!Number.isFinite(value) || value === 0) return "flat"
			const up = value > 0
			const cnStyle = (colorScheme ?? "cn") === "cn"
			if (cnStyle) return up ? "up" : "down"
			return up ? "down" : "up"
		}

		/** 行情新鲜度：live（本次抓的）/ stale（缓存或陈旧）/ missing（压根没数据）。 */
		function freshnessOf(quote) {
			if (!quote || quote.price === null || quote.price === undefined) return "missing"
			return quote.stale ? "stale" : "live"
		}

		/**
		 * 自选股输入框文本 -> 代码数组。
		 * 支持逗号 / 分号 / 换行 / 空格 / 顿号混合分隔；服务端还会再归一化一次（双保险）。
		 */
		function parseSymbolsText(text) {
			if (typeof text !== "string") return []
			return text
				.split(/[,;\s、，；]+/)
				.map((piece) => piece.trim())
				.filter(Boolean)
		}

		/** 陈旧数据的人话说明：多少秒/分钟前。 */
		function staleLabel(delayMs) {
			const seconds = Math.max(0, Math.round(Number(delayMs ?? 0) / 1000))
			if (seconds < 60) return "数据陈旧 " + seconds + "s"
			return "数据陈旧 " + Math.round(seconds / 60) + "min"
		}

		/** M1 配色：一律吃宿主主题变量，兜底值只保证可读。 */
		const css = {
			wrap: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 12px", fontSize: "12px", lineHeight: 1.5, color: "inherit" },
			row: { display: "flex", alignItems: "center", gap: "6px" },
			spread: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
			title: { fontSize: "13px", fontWeight: 600 },
			dim: { opacity: 0.65 },
			small: { fontSize: "11px", opacity: 0.7 },
			pill: { display: "inline-block", padding: "0 6px", borderRadius: "999px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", opacity: 0.75, fontSize: "11px" },
			code: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "11px", opacity: 0.7, wordBreak: "break-all" },
			quoteRow: { display: "flex", alignItems: "baseline", gap: "8px", padding: "3px 0", borderBottom: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.15))" },
			nameCell: { flex: "0 0 84px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			priceCell: { flex: "0 0 auto", fontVariantNumeric: "tabular-nums", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
			pctCell: { flex: "1 1 auto", textAlign: "right", fontVariantNumeric: "tabular-nums" },
			dot: { flex: "0 0 auto", fontSize: "9px", opacity: 0.6 },
			up: { color: "var(--dsw-alias-danger, #d64545)" },
			down: { color: "var(--dsw-alias-success, #2f9e63)" },
			flat: { opacity: 0.8 },
			petRow: { display: "flex", alignItems: "flex-start", gap: "8px", padding: "6px 0" },
			bubble: { flex: "1 1 auto", padding: "4px 8px", borderRadius: "10px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "var(--dsw-alias-bg-layer-2, transparent)" },
			ticker: { display: "flex", alignItems: "center", gap: "10px", padding: "2px 12px", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden" },
			tickerDock: { width: "100%", borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, transparent)" },
			tickerTop: { position: "fixed", top: "0", left: "0", right: "0", zIndex: 40, borderBottom: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.78))", backdropFilter: "blur(6px)" },
			tickerBottom: { position: "fixed", left: "0", right: "0", bottom: "0", zIndex: 40, borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.78))", backdropFilter: "blur(6px)" },
			sidePanel: { position: "fixed", top: "56px", right: "0", bottom: "96px", zIndex: 26, overflowY: "auto", overscrollBehavior: "contain", borderLeft: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.28))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.9))", backdropFilter: "blur(8px)", borderRadius: "10px 0 0 10px", boxShadow: "-6px 0 18px rgba(0,0,0,0.18)" },
			sideCollapse: { position: "absolute", top: "8px", right: "10px", zIndex: 27, width: "20px", height: "20px", padding: "0", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "transparent", color: "inherit", cursor: "pointer", lineHeight: "1", fontSize: "13px" },
			panelHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", padding: "8px 8px 4px 12px", borderBottom: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.2))", position: "sticky", top: "0", zIndex: 27, background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.96))" },
			panelCollapse: { width: "20px", height: "20px", padding: "0", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "transparent", color: "inherit", cursor: "pointer", lineHeight: "1", fontSize: "13px", flex: "0 0 auto" },
			railHandle: { position: "fixed", transform: "translateY(-50%)", zIndex: 28, pointerEvents: "auto", width: "20px", height: "58px", padding: "0", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", borderRight: "0", borderRadius: "8px 0 0 8px", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.94))", color: "inherit", cursor: "grab", fontSize: "13px", lineHeight: "1", display: "flex", alignItems: "center", justifyContent: "center", userSelect: "none", touchAction: "none", boxShadow: "-3px 0 10px rgba(0,0,0,0.18)" },
			sideRail: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 },
			sideRailButton: { width: "28px", height: "40px", padding: "0", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", borderRight: "0", borderRadius: "8px 0 0 8px", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.9))", color: "inherit", cursor: "pointer", fontSize: "15px", boxShadow: "-4px 0 12px rgba(0,0,0,0.2)" },
			input: { padding: "4px 6px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", background: "transparent", color: "inherit", fontFamily: "inherit", fontSize: "12px" },
			textarea: { width: "100%", minHeight: "56px", padding: "4px 6px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", background: "transparent", color: "inherit", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "12px", boxSizing: "border-box" },
			button: { padding: "3px 10px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", background: "var(--dsw-alias-bg-layer-2, transparent)", color: "inherit", fontSize: "12px", cursor: "pointer" },
			field: { display: "flex", flexDirection: "column", gap: "3px" },
			label: { fontSize: "11px", opacity: 0.7 },
		}

		/** 动作 keyframes 只注入一次；document 不存在（测试环境）时安静跳过。 */
		const CSS_ID = "dsh-stock-pet-style"
		const CSS_TEXT =
			"@keyframes dsp-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}" +
			".dsp-pet{display:inline-block;font-size:16px;line-height:1;animation:dsp-bob 3.2s ease-in-out infinite}" +
			'.dsp-pet[data-mood="sad"]{animation:none;transform:translateY(2px);filter:grayscale(0.5);opacity:0.8}' +
			'.dsp-pet[data-mood="celebrate"]{animation-duration:0.9s}'

		function injectCss() {
			try {
				if (typeof document === "undefined" || !document.head) return
				if (document.getElementById(CSS_ID)) return
				const style = document.createElement("style")
				style.id = CSS_ID
				style.textContent = CSS_TEXT
				document.head.appendChild(style)
			} catch (error) {
				console.warn("[dsh-stock-pet] 注入样式失败（不影响功能）:", error)
			}
		}

		// ---------------------------------------------------------------- 数据钩子

		/** 带超时 + JSON 解析的一次 GET。失败抛，由调用方决定怎么降级。 */
		function fetchJson(url, init) {
			const controller = typeof AbortController === "function" ? new AbortController() : null
			const timer = setTimeout(() => {
				controller?.abort?.()
			}, FETCH_TIMEOUT_MS)
			return fetch(url, { ...(init ?? {}), signal: controller?.signal })
				.then((res) => {
					if (!res.ok) throw new Error("HTTP " + res.status)
					return res.json()
				})
				.finally(() => clearTimeout(timer))
		}

		/**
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
		}

		/** 单次 GET（不轮询），给宠物能力探测与 ping 用。 */
		function useJson(url) {
			const [state, setState] = react.useState({ status: "loading" })
			react.useEffect(() => {
				let alive = true
				fetchJson(url)
					.then((body) => {
						if (alive) setState({ status: "ok", body })
					})
					.catch((error) => {
						if (alive) setState({ status: "error", message: String(error?.message ?? error) })
					})
				return () => {
					alive = false
				}
			}, [url])
			return state
		}

		// ---------------------------------------------------------------- 组件

		/** 免责声明药丸：showDisclaimer 关掉就不渲染（包与文档里的定位说明不跟着变）。 */
		function DisclaimerPill(props) {
			if (props.config && props.config.showDisclaimer === false) return null
			return h("span", { style: css.pill }, DISCLAIMER)
		}

		/** 一条行情：名称 + 价格 + 涨跌幅；缺失/陈旧分别用「—」和灰点表示。 */
		function QuoteRow(props) {
			const quote = props.quote
			const colorScheme = props.colorScheme
			const tone = toneOf(quote?.changePct, colorScheme)
			const freshness = freshnessOf(quote)
			const dot = freshness === "live" ? "●" : freshness === "stale" ? "◐" : "○"
			return h(
				"div",
				{ style: css.quoteRow, title: quote?.symbol ?? "" },
				h("span", { style: css.dot }, dot),
				h("span", { style: css.nameCell }, (quote?.name || quote?.code || "—").slice(0, 10)),
				h("span", { style: { ...css.priceCell, ...css[tone] } }, formatPrice(quote?.price, quote?.digits)),
				h("span", { style: { ...css.pctCell, ...css[tone] } }, formatPct(quote?.changePct)),
				h("span", { style: { ...css.small, flex: "0 0 auto", minWidth: "52px", textAlign: "right" } }, formatChange(quote?.change)),
			)
		}

		/** 降级链状态一行：东财 ✓ 12ms · 腾讯 ○ · 新浪 ○。 */
		function SourcesLine(props) {
			const sources = props.quotes?.sources
			if (!Array.isArray(sources) || !sources.length) {
				return h("div", { style: css.small }, props.quotes?.stale ? staleLabel(props.quotes?.delayMs) + "（无源可请求）" : "等待行情…")
			}
			const text = sources.map((source) => source.label + (source.ok ? " ✓ " + source.ms + "ms/" + source.count : " ○ " + (source.error ?? "失败"))).join(" · ")
			return h("div", { style: css.small }, text)
		}

		/**
		 * 宠物区（ADR-009）：
		 *   renderMode === "pet"    → 不画鱼，只说明表演交给了 dsh-pet
		 *   renderMode === "inline" → 自己画 🐟 + 气泡
		 *   探测中 / 探测失败        → 一行说明，绝不因为探测失败而不渲染
		 */
		function PetArea(props) {
			const caps = props.caps
			const event = props.event ?? "idle"
			const mode = caps.status === "ok" ? caps.body?.renderMode : undefined
			if (mode === "pet") return h("div", { style: css.dim }, "表演交给大肥鱼（dsh-pet 在线）：气泡与动画走它的浮层。")
			if (mode !== "inline") return h("div", { style: css.dim }, "宠物通道探测中…")
			const shownEvent = event === "idle" ? "missing" : event
			return h(
				"div",
				{ style: css.petRow },
				h("span", { className: "dsp-pet", "data-mood": pickMood(shownEvent), role: "img", "aria-label": "模拟盘宠物" }, "🐟"),
				h("span", { style: css.bubble }, pickBubble(shownEvent)),
			)
		}

		/** 三市场时段一行：美股 交易中 · 沪深 已收盘 · 港股 休市·周末。 */
		function MarketLine(props) {
			const markets = props.markets
			if (!markets) return h("div", { style: css.small }, "时段判定中…")
			const label = (entry, name) => name + " " + (entry?.open ? "● " : "○ ") + (entry?.label ?? "—")
			return h("div", { style: css.small }, [label(markets.us, "美股"), label(markets.cn, "沪深"), label(markets.hk, "港股")].join(" · "))
		}

		/** 底部 ticker：每 3 秒轮一只，一屏一只（docs/02「隐蔽度」需求）。 */
		function Ticker() {
			const snapshot = useSnapshot()
			const [index, setIndex] = react.useState(0)
			const quotes = snapshot.body?.quotes?.quotes ?? []
			react.useEffect(() => {
				const timer = setInterval(() => {
					setIndex((previous) => (quotes.length ? (previous + 1) % quotes.length : 0))
				}, TICKER_ROTATE_MS)
				return () => clearInterval(timer)
			}, [quotes.length])
			const config = snapshot.body?.config
			if (snapshot.status !== "ok") {
				return h("div", { style: css.ticker }, h("span", { style: css.small }, snapshot.status === "error" ? "行情不可用（不影响会话）" : "行情加载中…"))
			}
			if (!quotes.length) return h("div", { style: css.ticker }, h("span", { style: css.small }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"))
			const quote = quotes[index % quotes.length]
			const tone = toneOf(quote.changePct, config?.colorScheme)
			return h(
				"div",
				{ style: css.ticker },
				h("span", { style: css.small }, "🐟"),
				h("span", { style: { ...css.nameCell, flex: "0 0 auto" } }, quote.name || quote.code),
				h("span", { style: { ...css.priceCell, ...css[tone] } }, formatPrice(quote.price, quote.digits)),
				h("span", { style: { ...css.pctCell, ...css[tone], flex: "0 0 auto" } }, formatPct(quote.changePct)),
				h("span", { style: css.small }, quote.stale ? staleLabel(snapshot.body?.quotes?.delayMs) : index + 1 + "/" + quotes.length),
				h(DisclaimerPill, { config }),
			)
		}

		/** 读当前显示形态；配置没回来之前先按最底端处理（默认形态）。 */
		function placementOf(snapshot) {
			const placement = snapshot?.body?.config?.tickerPlacement
			return typeof placement === "string" ? placement : "bottom"
		}

		/**
		 * 浮层宿主：底端 / 顶端 ticker 与右侧小面板都挂在这里。
		 * shell.overlay 是 root 级浮层（不占布局、跨会话常驻），所以位置要自己 fixed；
		 * 顶/底形态再给 body 补一条内边距，把 DSH 自带的状态栏（轮次 · tok/s · 缓存命中）让开。
		 */
		/**
		 * 底/顶形态要让 DSH 自带的状态栏（轮次 · tok/s · 缓存命中）让位 ——
		 * 否则行情条只会盖在它身上，而不是排在它下面。
		 *
		 * padBottom/padTop 只对「窗口根容器」缩一条：找到就写死像素高度并跟随 resize 重算，
		 * 切走形态时把内联样式清干净（不污染宿主布局）。
		 * 根容器按 #root → body 第一个元素 → body 的顺序找。
		 */
		/** 找窗口根容器：#root → body 第一个元素 → body。找不到就返回 null（不硬改布局）。 */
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
		}

		function OverlayHost() {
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
		function clampPct(value) {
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
			// 收起时只留把手那一条，主界面几乎还原；展开时占「宽度 + 把手」，
			// 这样把手永远待在让出来的那一条里，不会盖住对话内容
			const occupied = open ? width + HANDLE_PX : HANDLE_PX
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

			if (!open) return handleButton
			return h(
				// 外层只负责占位宽度；顶部 PANEL_TOP_PX 那条留空且不吃点击，
				// 宿主的 最小化/最大化/关闭 就永远不会被我们挡住。
				"div",
				{
					style: {
						position: "fixed",
						top: "0",
						right: "0",
						bottom: "0",
						width: width + "px",
						zIndex: 26,
						display: "flex",
						flexDirection: "column",
						pointerEvents: "none",
					},
				},
				h("div", { style: { height: PANEL_TOP_PX + "px", flex: "0 0 auto" } }),
				handleButton,
				h(
					"div",
					{
						style: {
							flex: "1 1 auto",
							minHeight: "0",
							display: "flex",
							flexDirection: "column",
							overflowY: "auto",
							overscrollBehavior: "contain",
							pointerEvents: "auto",
							borderLeft: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.28))",
							background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.94))",
						},
					},
					h("div", { style: css.panelHead }, h("span", { style: { ...css.title, fontSize: "12px" } }, "🐟 炒股")),
					h(StockPanel, { hideHeader: true }),
				),
			)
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
		}

		/** 侧栏 tab 的 guide 卡片图标。 */
		function TabIcon() {
			return h("span", { style: { fontSize: "14px", lineHeight: 1 } }, "🐟")
		}

		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区（hideHeader 给窄栏自带标题行时用）。 */
		function StockPanel({ hideHeader } = {}) {
			const snapshot = useSnapshot()
			const caps = useJson(CAPS_URL)
			const config = snapshot.body?.config
			const envelope = snapshot.body?.quotes
			const quotes = envelope?.quotes ?? []
			const detail = config?.panelDetail ?? "A"
			return h(
				"div",
				{ style: css.wrap },
				hideHeader ? null : h("div", { style: css.spread }, h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })), h("span", { style: css.small }, "M1 行情")),
				h(MarketLine, { markets: snapshot.body?.markets }),
				snapshot.status === "error" ? h("div", { style: css.dim }, "行情不可用：" + String(snapshot.message ?? "")) : null,
				...quotes.map((quote) => h(QuoteRow, { key: quote.symbol, quote, colorScheme: config?.colorScheme })),
				quotes.length ? null : h("div", { style: css.dim }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"),
				h(SourcesLine, { quotes: envelope }),
				detail === "B" || detail === "C" || detail === "D" || detail === "E" ? h("div", { style: css.dim }, "持仓 / 成交流水 / 净值曲线在 M2–M5 落地（当前密度 " + detail + "）") : null,
				envelope?.rejected?.length ? h("div", { style: css.small }, "忽略了 " + envelope.rejected.length + " 个认不出的代码") : null,
				h(PetArea, { caps, event: envelope?.stale ? "loss" : "idle" }),
				h("div", { style: css.small }, "纯娱乐模拟盘：不接券商、不下真实委托、不碰真实资金。"),
			)
		}

		/** 设置卡片：自选股 + 市场开关 + 轮询 + 免责声明。保存走 POST /config 补丁。 */
		function SettingsCard() {
			const snapshot = useSnapshot()
			const config = snapshot.body?.config
			const [draft, setDraft] = react.useState(null)
			const [saving, setSaving] = react.useState(false)
			const [result, setResult] = react.useState(null)
			const current = draft ?? {
				watchlistText: (config?.watchlist ?? []).map((entry) => entry.symbol).join(", "),
				us: config?.market?.us !== false,
				cn: config?.market?.cn !== false,
				hk: config?.market?.hk !== false,
				pollIntervalSec: config?.pollIntervalSec ?? 5,
				showDisclaimer: config?.showDisclaimer !== false,
				tickerPlacement: config?.tickerPlacement ?? "dock",
				sidePanelWidth: config?.sidePanelWidth ?? 280,
				panelWidth: config?.panelWidth ?? 216,
				sidePanelPinned: config?.sidePanelPinned !== false,
			}
			const update = (patch) => setDraft({ ...current, ...patch })
			const save = () => {
				setSaving(true)
				const patch = {
					watchlist: parseSymbolsText(current.watchlistText),
					market: { us: current.us, cn: current.cn, hk: current.hk },
					pollIntervalSec: Number(current.pollIntervalSec) || 5,
					showDisclaimer: current.showDisclaimer,
					tickerPlacement: current.tickerPlacement,
					sidePanelWidth: Number(current.sidePanelWidth) || 280,
					panelWidth: Number(current.panelWidth) || 216,
					sidePanelPinned: current.sidePanelPinned,
				}
				fetchJson(CONFIG_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) })
					.then((body) => {
						setResult({ ok: true, warnings: body?.warnings ?? [], config: body?.config })
						setDraft(null)
					})
					.catch((error) => setResult({ ok: false, message: String(error?.message ?? error) }))
					.finally(() => setSaving(false))
			}
			return h(
				"div",
				{ style: css.wrap },
				h("div", { style: css.spread }, h("span", { style: css.title }, "dsh-stock-pet · 模拟炒股"), h(DisclaimerPill, { config })),
				h("div", { style: css.small }, "三市场行情 + 宠物模拟盘。纯娱乐，不接券商、不下真实委托、不碰真实资金。"),
				h(
					"div",
					{ style: css.field },
					h("span", { style: css.label }, "自选股（逗号 / 空格 / 换行分隔，最多 20 只）"),
					h("textarea", {
						style: css.textarea,
						value: current.watchlistText,
						placeholder: "us:NVDA, sh:600519, hk:00700（也可以直接写 600519 / NVDA）",
						onChange: (event) => update({ watchlistText: event.target.value }),
					}),
				),
				h(
					"div",
					{ style: css.row },
					h("label", { style: css.row }, h("input", { type: "checkbox", checked: current.us, onChange: (event) => update({ us: event.target.checked }) }), h("span", { style: css.small }, "美股")),
					h("label", { style: css.row }, h("input", { type: "checkbox", checked: current.cn, onChange: (event) => update({ cn: event.target.checked }) }), h("span", { style: css.small }, "A 股")),
					h("label", { style: css.row }, h("input", { type: "checkbox", checked: current.hk, onChange: (event) => update({ hk: event.target.checked }) }), h("span", { style: css.small }, "港股")),
				),
				h(
					"div",
					{ style: css.field },
					h("span", { style: css.label }, "行情条放哪儿"),
					h(
						"div",
						{ style: { ...css.row, flexWrap: "wrap" } },
						...PLACEMENTS.map((entry) =>
							h(
								"label",
								{ key: entry.id, style: css.row },
								h("input", {
									type: "radio",
									name: "dsp-ticker-placement",
									checked: current.tickerPlacement === entry.id,
									onChange: () => update({ tickerPlacement: entry.id }),
								}),
								h("span", { style: css.small }, entry.label),
							),
						),
					),
					h("span", { style: css.small }, "最底端会排在「轮次 · tok/s · 缓存命中」那条状态栏下面；右侧面板可以收起成一条竖把手"),
				),
				current.tickerPlacement === "side" || current.tickerPlacement === "panel"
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
							}),
							h(
								"label",
								{ style: css.row },
								h("input", {
									type: "checkbox",
									checked: current.sidePanelPinned,
									onChange: (event) => update({ sidePanelPinned: event.target.checked }),
								}),
								h("span", { style: css.small }, "默认常驻展开（取消勾选则默认收起）"),
							),
						)
					: null,
				h(
					"div",
					{ style: css.row },
					h("span", { style: css.label }, "轮询间隔（秒）"),
					h("input", { style: { ...css.input, width: "64px" }, type: "number", min: 2, max: 300, value: current.pollIntervalSec, onChange: (event) => update({ pollIntervalSec: event.target.value }) }),
					h("span", { style: css.small }, "休市时宿主自动降到 60s 一次"),
				),
				h(
					"label",
					{ style: css.row },
					h("input", { type: "checkbox", checked: current.showDisclaimer, onChange: (event) => update({ showDisclaimer: event.target.checked }) }),
					h("span", { style: css.small }, "显示「模拟盘 · 不构成投资建议」"),
				),
				h("div", { style: css.row }, h("button", { style: css.button, disabled: saving, onClick: save }, saving ? "保存中…" : "保存"), snapshot.status === "ok" ? null : h("span", { style: css.small }, "宿主未响应，先保存也行")),
				result?.ok ? h("div", { style: css.small }, "已保存" + (result.warnings?.length ? " · " + result.warnings.join(" · ") : "")) : null,
				result && !result.ok ? h("div", { style: css.small }, "保存失败：" + String(result.message ?? "")) : null,
				h("div", { style: css.small }, "配置落在 $DSH_HOME/dsh-stock-pet/config.json（只写这一个目录）。"),
			)
		}

		/**
		 * 槽位挂载。每一处都单独 try/catch：某版 DSH 没有这个槽、或槽被别人占着，
		 * 就只丢这一个入口，不能让另外两个陪葬。
		 *
		 * 三处去向是 2026-11-29 用 live client Slots Inspector 取证后定的（docs/03 §槽位实证）：
		 *   · shell.bottom 是 single 槽且已被 experimental-inspector 占住 → 不抢，改挂 dock；
		 *   · sidebar.right.pane.tab 只在「已有该 tab 类型」时才渲染 → 必须先注册类型；
		 *   · settings.section 是 list 槽，原样可用。
		 */
		function registerSlots(ctx) {
			registerSideTab(ctx)
			registerTicker(ctx)
			registerSettings(ctx)
		}

		/** 右侧栏：先注册 tab 类型，再注册 body。两步缺一不可，少了哪步界面都是空的。 */
		function registerSideTab(ctx) {
			try {
				const tabs = ctx.get?.("sidebarRightTabs")
				if (tabs === undefined || typeof tabs.register !== "function") {
					console.warn("[dsh-stock-pet] 没有 sidebarRightTabs 服务，右侧栏面板降级为不存在")
					return
				}
				const dispose = tabs.register({
					id: TAB_ID,
					kind: TAB_KIND,
					priority: "extension",
					title: () => "大肥鱼炒股",
					guide: [
						{
							id: TAB_KIND,
							order: 400,
							title: () => "大肥鱼炒股",
							description: () => "三市场行情 · 自选股 · 模拟盘（不构成投资建议）",
							icon: TabIcon,
						},
					],
				})
				ctx.effect?.(() => () => dispose?.(), "dsh-stock-pet: sidebar tab type")
				ctx.slots.inject("sidebar.right.pane.tab", function* () {
					yield ctx.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID, order: 120 }, () => h(StockPanel, {}))
				})
			} catch (error) {
				console.warn("[dsh-stock-pet] 右侧栏 tab 注册失败（降级为无侧栏页）:", error)
			}
		}

		/**
		 * 行情条/面板的挂载点：只挂 shell.overlay 一处（root 级浮层，跨会话常驻），
		 * 由组件按 config.tickerPlacement 自门控选底端 / 顶端 / 右侧面板。
		 * 换形态立刻生效，不用重挂槽位。
		 */
		function registerTicker(ctx) {
			try {
				ctx.slots.inject("shell.overlay", () =>
					ctx.slots.register({ name: "shell.overlay", id: PLUGIN, order: 30 }, () => h(OverlayHost, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] shell.overlay 不可用（顶部/底部/侧栏都上不去）:", error)
			}
		}

		/** 设置页：list 槽，一行导航 + 一张卡片。 */
		function registerSettings(ctx) {
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}

		/** cordis 客户端入口。 */
		function apply(ctx) {
			dspTrace("apply.enter", "slots=" + typeof ctx?.slots + " get=" + typeof ctx?.get + " effect=" + typeof ctx?.effect)
			injectCss()
			try {
				registerSlots(ctx)
				dspTrace("apply.done", "三处注册流程已走完")
			} catch (error) {
				dspTrace("apply.failed", String(error?.stack ?? error))
			}
		}

		exports.isPlugin = true
		/**
		 * cordis 客户端插件的服务依赖。**必须导出，哪怕只用到一个**：
		 * 加载器靠「isPlugin / inject / apply」判定这个模块是不是插件，
		 * 只有 apply + name 的模块会被当成普通库直接丢掉 —— 本轮就是踩在这上面
		 * （factory 跑完、apply 从没被调用，界面上一点动静都没有）。
		 * 我们只用 ctx.slots；sidebarRightTabs 走 ctx.get，不写进 inject（缺了也能降级）。
		 */
		exports.inject = ["slots"]
		exports.apply = apply
		exports.name = PLUGIN
		// 纯函数导出，给 test/client-smoke.mjs 直接断言
		exports.pickBubble = pickBubble
		exports.pickMood = pickMood
		exports.BUBBLES = BUBBLES
		exports.MOODS = MOODS
		exports.formatPrice = formatPrice
		exports.formatPct = formatPct
		exports.formatChange = formatChange
		exports.toneOf = toneOf
		exports.freshnessOf = freshnessOf
		exports.parseSymbolsText = parseSymbolsText
		exports.staleLabel = staleLabel
		dspTrace("factory.done", "exports=" + Object.keys(exports).join(","))
		return module.exports
	},
})
