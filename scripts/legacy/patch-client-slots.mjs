#!/usr/bin/env node
/**
 * 一次性补丁：把 lib/client.js 的三处槽位挂载改成 live Inspector 取证后的正确形态。
 *
 * 取证结论（2026-11-29，DSH live client Slots Inspector）：
 *   1. sidebar.right.pane.tab 是 keyed 槽，按「tab 类型 id」派发；
 *      不先向 sidebarRightTabs 服务注册 tab 类型，body 永远没人渲染。
 *   2. shell.bottom 是 **single** 槽，已被 experimental-inspector 占住 → 不能抢。
 *      ticker 改挂 conversation.input.dock（list，输入框上方整条）。
 *   3. settings.section 是 list 槽，原样可用。
 *
 * 幂等：已经打过补丁就什么都不做。
 * 跑法：node scripts/patch-client-slots.mjs
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CLIENT = path.join(ROOT, "lib", "client.js")

let source = fs.readFileSync(CLIENT, "utf8")
const before = source

function replaceOnce(label, from, to) {
	const at = source.indexOf(from)
	if (at < 0) throw new Error("找不到锚点：" + label)
	if (source.indexOf(from, at + 1) >= 0) throw new Error("锚点不唯一：" + label)
	source = source.slice(0, at) + to + source.slice(at + from.length)
	console.log("✓ " + label)
}

const OLD_BLOCK = `		/** 槽位注册一律 try/catch：某版 DSH 没有这个槽就只丢这一个入口。 */
		function registerSlots(ctx) {
			try {
				ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN, order: 120 }, () => h(StockPanel, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] sidebar.right.pane.tab 注册失败（降级为无侧栏页）:", error)
			}
			try {
				ctx.slots.inject("shell.bottom", () => ctx.slots.register({ name: "shell.bottom", id: PLUGIN, order: 30 }, () => h(Ticker, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] shell.bottom 注册失败（降级为无底部 ticker）:", error)
			}
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}`

const NEW_BLOCK = `		/**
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

		/** 底部 ticker：优先输入框上方的 dock 整条；没有这个槽才退到浮层贴底。 */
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
		}

		/** 设置页：list 槽，一行导航 + 一张卡片。 */
		function registerSettings(ctx) {
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}`

if (source.includes(NEW_BLOCK)) {
	console.log("· 槽位挂载已是新形态，跳过")
} else {
	replaceOnce("槽位挂载块", OLD_BLOCK, NEW_BLOCK)
}

replaceOnce(
	"常量 TAB_ID / TAB_KIND",
	`		const PLUGIN = "dsh-stock-pet"`,
	`		const PLUGIN = "dsh-stock-pet"
		/** 右侧栏 tab 的类型 id：既用于 sidebarRightTabs.register 的 id/kind，也用作 pane.tab 的 key。 */
		const TAB_ID = "dsh-stock-pet"
		const TAB_KIND = "dsh-stock-pet"`,
)

replaceOnce(
	"css.ticker 之后补 dock / 浮层外形",
	`			ticker: { display: "flex", alignItems: "center", gap: "10px", padding: "2px 12px", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden" },`,
	`			ticker: { display: "flex", alignItems: "center", gap: "10px", padding: "2px 12px", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden" },
			tickerDock: { width: "100%", borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, transparent)" },
			tickerFloat: { position: "fixed", left: "0", right: "0", bottom: "0", zIndex: 30, borderTop: "1px solid var(--dsw-alias-border, rgba(128,128,128,0.22))", background: "var(--dsw-alias-bg-layer-1, rgba(20,20,24,0.72))", backdropFilter: "blur(6px)" },`,
)

replaceOnce(
	"TickerDock / TickerFloat / TabIcon",
	`		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区。 */`,
	`		/** dock 槽给的是整条宽度，边框和底色由我们补。 */
		function TickerDock() {
			return h("div", { style: css.tickerDock }, h(Ticker, {}))
		}

		/** 退路：浮层里贴底（不占布局，靠自己 fixed 定位）。 */
		function TickerFloat() {
			return h("div", { style: css.tickerFloat }, h(Ticker, {}))
		}

		/** 侧栏 tab 的 guide 卡片图标。 */
		function TabIcon() {
			return h("span", { style: { fontSize: "14px", lineHeight: 1 } }, "🐟")
		}

		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区。 */`,
)

if (source === before) {
	console.log("· 文件无变化")
} else {
	fs.writeFileSync(CLIENT, source)
	console.log("已写入 lib/client.js")
}
