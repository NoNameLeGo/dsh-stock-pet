/**
 * dsh-stock-pet —— 浏览器半侧（M0 骨架）
 *
 * 两处入口，用来证明客户端半侧活着：
 *   1. 右侧栏 tab（sidebar.right.pane.tab）
 *   2. 设置页卡片（settings.section）
 *
 * ADR-009 的兜底在这里落地：面板里有一块「宠物区」，按宿主返回的 renderMode 二选一 ——
 *   pet   → dsh-pet 在线，表演交给大肥鱼，我们只写一行状态（不双画）
 *   inline→ 探测不到 dsh-pet，自己画一条 🐟 + 气泡（M4 再把 emoji 换成内联 SVG + CSS 动作）
 *
 * 打包形态：window.__ModuleLoader__.load({ id, factory })，
 * factory(require) 返回 { name, apply }；DSH 模块系统把它作为
 * /plugins/dsh-stock-pet/client.js 注入页面（取证见 docs/03 §二、dsh-pet/lib/client.js 尾部）。
 *
 * ⚠️ 纯娱乐模拟盘 · 不构成投资建议（docs/01 §0、ADR-008）。
 */

window.__ModuleLoader__.load({
	id: "dsh-stock-pet",
	factory: (require) => {
		const module = { exports: {} }
		const exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" })

		const react = require("react")
		const h = react.createElement

		const PLUGIN = "dsh-stock-pet"
		const PING_URL = "/dsh-stock-pet/ping"
		const CAPS_URL = "/dsh-stock-pet/capabilities"
		const DISCLAIMER = "模拟盘 · 不构成投资建议"
		const FETCH_TIMEOUT_MS = 3000

		/**
		 * 事件 → 气泡文本。现在是 M0 的静态表，M3 起由决策/成交流水驱动，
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

		/** M0 的配色/间距一律吃宿主主题变量，兜底值只保证不吃掉可读性。 */
		const css = {
			wrap: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 12px", fontSize: "12px", lineHeight: 1.5, color: "inherit" },
			row: { display: "flex", alignItems: "center", gap: "6px" },
			title: { fontSize: "13px", fontWeight: 600 },
			dim: { opacity: 0.65 },
			pill: { display: "inline-block", padding: "0 6px", borderRadius: "999px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", opacity: 0.75, fontSize: "11px" },
			code: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "11px", opacity: 0.7, wordBreak: "break-all" },
			petRow: { display: "flex", alignItems: "flex-start", gap: "8px", padding: "6px 0" },
			bubble: { flex: "1 1 auto", padding: "4px 8px", borderRadius: "10px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))", background: "var(--dsw-alias-bg-layer-2, transparent)" },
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

		/** 通用 GET JSON hook：超时 / 失败都只降级成 error 状态。 */
		function useJson(url) {
			const [state, setState] = react.useState({ status: "loading" })
			react.useEffect(() => {
				let alive = true
				const controller = typeof AbortController === "function" ? new AbortController() : null
				const timer = setTimeout(() => controller?.abort?.(), FETCH_TIMEOUT_MS)
				fetch(url, { signal: controller?.signal })
					.then((res) => res.json())
					.then((body) => {
						if (alive) setState({ status: "ok", body })
					})
					.catch((error) => {
						if (alive) setState({ status: "error", message: String(error?.message ?? error) })
					})
					.finally(() => clearTimeout(timer))
				return () => {
					alive = false
					clearTimeout(timer)
				}
			}, [url])
			return state
		}

		function PingLine(props) {
			const state = props.state
			const text =
				state.status === "loading"
					? "宿主半侧探测中…"
					: state.status === "ok"
						? "宿主半侧在线 · v" + String(state.body?.version ?? "?") + " · pid " + String(state.body?.pid ?? "?")
						: "宿主半侧未响应：" + String(state.message ?? "")
			return h("div", { style: css.row }, h("span", { style: css.dim }, state.status === "ok" ? "●" : "○"), h("span", { style: css.code }, text))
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
			if (mode === "pet") {
				return h("div", { style: css.dim }, "表演交给大肥鱼（dsh-pet 在线）：气泡与动画走它的浮层。")
			}
			if (mode !== "inline") {
				return h("div", { style: css.dim }, "宠物通道探测中…")
			}
			const shownEvent = event === "idle" ? "missing" : event
			return h(
				"div",
				{ style: css.petRow },
				h("span", { className: "dsp-pet", "data-mood": pickMood(shownEvent), role: "img", "aria-label": "模拟盘宠物" }, "🐟"),
				h("span", { style: css.bubble }, pickBubble(shownEvent)),
			)
		}

		/** 右侧栏 tab：探活 + 宠物区 + 占位说明。 */
		function StockPanel() {
			const ping = useJson(PING_URL)
			const caps = useJson(CAPS_URL)
			return h(
				"div",
				{ style: css.wrap },
				h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h("span", { style: css.pill }, DISCLAIMER)),
				h(PingLine, { state: ping }),
				h(PetArea, { caps, event: "idle" }),
				h("div", { style: css.dim }, "M0 骨架：行情 / 撮合 / 账本 / AI 决策尚未落地。"),
				h("div", { style: css.code }, "GET " + PING_URL + " · GET " + CAPS_URL),
			)
		}

		/** 设置页卡片：同一份探活 + 兜底状态说明。 */
		function SettingsCard() {
			const ping = useJson(PING_URL)
			const caps = useJson(CAPS_URL)
			const mode = caps.status === "ok" ? caps.body?.renderMode : undefined
			const petLine =
				mode === "pet"
					? "宠物表演：dsh-pet 在线"
					: mode === "inline"
						? "宠物表演：dsh-pet 未探测到，改在面板内自绘（兜底）"
						: "宠物表演：探测中…"
			return h(
				"div",
				{ style: css.wrap },
				h("div", { style: css.row }, h("span", { style: css.title }, "dsh-stock-pet"), h("span", { style: css.pill }, DISCLAIMER)),
				h(PingLine, { state: ping }),
				h("div", { style: css.dim }, petLine),
				h("div", { style: css.dim }, "三市场行情 + 宠物模拟盘。纯娱乐，不接券商、不下真实委托、不碰真实资金。"),
				h("div", { style: css.dim }, "配置项（自选股 / 初始资金 / 撮合档位 / 模型）在 M2–M3 落地。"),
			)
		}

		/** 槽位注册一律 try/catch：某版 DSH 没有这个槽就只丢这一个入口。 */
		function registerSlots(ctx) {
			try {
				ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN, order: 120 }, () => h(StockPanel, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] sidebar.right.pane.tab 注册失败（降级为无侧栏页）:", error)
			}
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}

		/** cordis 客户端入口。 */
		function apply(ctx) {
			injectCss()
			registerSlots(ctx)
		}

		exports.apply = apply
		exports.name = PLUGIN
		// 纯函数导出，给 test/client-smoke.mjs 直接断言（ADR-009 的文案/情绪映射）
		exports.pickBubble = pickBubble
		exports.pickMood = pickMood
		exports.BUBBLES = BUBBLES
		return module.exports
	},
})
