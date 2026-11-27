/**
 * dsh-stock-pet —— 浏览器半侧（M0 空壳）
 *
 * 只做两件事，用来证明客户端半侧活着：
 *   1. 右侧栏一个 tab（sidebar.right.pane.tab）
 *   2. 设置页一张卡片（settings.section）
 * 两处都只显示 /dsh-stock-pet/ping 的探活结果。M1 起这里换成行情 ticker + 持仓面板。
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
		const DISCLAIMER = "模拟盘 · 不构成投资建议"

		/** M0 的配色/间距一律吃宿主主题变量，兜底值只保证不吃掉可读性。 */
		const css = {
			wrap: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 12px", fontSize: "12px", lineHeight: 1.5, color: "inherit" },
			row: { display: "flex", alignItems: "center", gap: "6px" },
			title: { fontSize: "13px", fontWeight: 600 },
			dim: { opacity: 0.65 },
			pill: { display: "inline-block", padding: "0 6px", borderRadius: "999px", border: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.45))", opacity: 0.75, fontSize: "11px" },
			code: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "11px", opacity: 0.7, wordBreak: "break-all" },
		}

		/**
		 * 探活 hook：status = loading | ok | error。
		 * 失败只降级成一行提示，不抛异常、不阻塞渲染。
		 */
		function usePing() {
			const [state, setState] = react.useState({ status: "loading" })
			react.useEffect(() => {
				let alive = true
				const ac = typeof AbortController === "function" ? new AbortController() : null
				const timer = setTimeout(() => ac?.abort?.(), 3000)
				fetch(PING_URL, { signal: ac?.signal })
					.then((res) => res.json())
					.then((body) => {
						if (!alive) return
						if (body?.ok === true) setState({ status: "ok", version: body.version, pid: body.pid, stage: body.stage })
						else setState({ status: "error", message: body?.error ?? "bad payload" })
					})
					.catch((error) => {
						if (alive) setState({ status: "error", message: String(error?.message ?? error) })
					})
					.finally(() => clearTimeout(timer))
				return () => {
					alive = false
					clearTimeout(timer)
				}
			}, [])
			return state
		}

		function PingLine(props) {
			const { state } = props
			const text =
				state.status === "loading"
					? "宿主半侧探测中…"
					: state.status === "ok"
						? "宿主半侧在线 · v" + String(state.version ?? "?") + " · pid " + String(state.pid ?? "?")
						: "宿主半侧未响应：" + String(state.message ?? "")
			return h("div", { style: css.row }, h("span", { style: state.status === "ok" ? css.dim : css.dim }, state.status === "ok" ? "●" : "○"), h("span", { style: css.code }, text))
		}

		/** 右侧栏 tab：M0 只显示探活 + 占位说明。 */
		function StockPanel() {
			const ping = usePing()
			return h(
				"div",
				{ style: css.wrap },
				h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h("span", { style: css.pill }, DISCLAIMER)),
				h(PingLine, { state: ping }),
				h("div", { style: css.dim }, "M0 骨架：行情 / 撮合 / 账本 / AI 决策尚未落地。"),
				h("div", { style: css.code }, "GET " + PING_URL)
			)
		}

		/** 设置页卡片：同一份探活信息，位置在 设置 → 插件。 */
		function SettingsCard() {
			const ping = usePing()
			return h(
				"div",
				{ style: css.wrap },
				h("div", { style: css.row }, h("span", { style: css.title }, "dsh-stock-pet"), h("span", { style: css.pill }, DISCLAIMER)),
				h(PingLine, { state: ping }),
				h("div", { style: css.dim }, "三市场行情 + 宠物模拟盘。纯娱乐，不接券商、不下真实委托、不碰真实资金。"),
				h("div", { style: css.dim }, "配置项（自选股 / 初始资金 / 撮合档位 / 模型）在 M2–M3 落地。")
			)
		}

		/** 槽位注册一律 try/catch：某个槽位在某版 DSH 里不存在时只丢这一个入口。 */
		function registerSlots(ctx) {
			try {
				ctx.slots.inject("sidebar.right.pane.tab", () =>
					ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN, order: 120 }, () => h(StockPanel, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] sidebar.right.pane.tab 注册失败（降级为无侧栏页）:", error)
			}
			try {
				ctx.slots.inject("settings.section", () =>
					ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}

		/** cordis 客户端入口。 */
		function apply(ctx) {
			registerSlots(ctx)
		}

		exports.apply = apply
		exports.name = PLUGIN
		return module.exports
	},
})
