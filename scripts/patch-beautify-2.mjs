#!/usr/bin/env node
/** 美化第二步：把组件从内联 style 迁到 class（渐变色/宽度这类动态值仍留内联）。 */
import fs from "node:fs"

const FILE = "lib/client.js"
let source = fs.readFileSync(FILE, "utf8")
const before = source

function rep(label, from, to) {
	const at = source.indexOf(from)
	if (at < 0) throw new Error("找不到锚点：" + label)
	if (source.indexOf(from, at + 1) >= 0) throw new Error("锚点不唯一：" + label)
	source = source.slice(0, at) + to + source.slice(at + from.length)
	console.log("✓ " + label)
}

// ---- 药丸 ----
rep(
	"DisclaimerPill",
	`			return h("span", { style: css.pill }, DISCLAIMER)`,
	`			return h("span", { className: "dsp-pill" }, DISCLAIMER)`,
)

// ---- 行情行 ----
rep(
	"QuoteRow 全行",
	`			return h(
				"div",
				{ style: css.quoteRow, title: quote?.symbol ?? "" },
				h("span", { style: css.dot }, dot),
				h("span", { style: css.nameCell }, (quote?.name || quote?.code || "—").slice(0, 10)),
				h("span", { style: { ...css.priceCell, ...css[tone] } }, formatPrice(quote?.price, quote?.digits)),
				h("span", { style: { ...css.pctCell, ...css[tone] } }, formatPct(quote?.changePct)),
				h("span", { style: { ...css.small, flex: "0 0 auto", minWidth: "52px", textAlign: "right" } }, formatChange(quote?.change)),
			)`,
	`			return h(
				"div",
				{ className: "dsp-qrow", title: quote?.symbol ?? "" },
				h("span", { className: "dsp-dot", "data-fresh": freshness }, dot),
				h("span", { className: "dsp-name" }, (quote?.name || quote?.code || "—").slice(0, 10)),
				h("span", { className: "dsp-price dsp-" + tone }, formatPrice(quote?.price, quote?.digits)),
				h("span", { className: "dsp-pct dsp-" + tone }, formatPct(quote?.changePct)),
				h("span", { className: "dsp-chg" }, formatChange(quote?.change)),
			)`,
)

// ---- 说明行 ----
rep("SourcesLine 正常", `			return h("div", { style: css.small }, text)`, `			return h("div", { className: "dsp-src" }, text)`)
rep(
	"SourcesLine 空态",
	`				return h("div", { style: css.small }, props.quotes?.stale ? staleLabel(props.quotes?.delayMs) + "（无源可请求）" : "等待行情…")`,
	`				return h("div", { className: "dsp-src" }, props.quotes?.stale ? staleLabel(props.quotes?.delayMs) + "（无源可请求）" : "等待行情…")`,
)
rep(
	"MarketLine",
	`			return h("div", { style: css.small }, [label(markets.us, "美股"), label(markets.cn, "沪深"), label(markets.hk, "港股")].join(" · "))`,
	`			return h("div", { className: "dsp-mkt" }, [label(markets.us, "美股"), label(markets.cn, "沪深"), label(markets.hk, "港股")].join(" · "))`,
)
rep(
	"MarketLine 空态",
	`			if (!markets) return h("div", { style: css.small }, "时段判定中…")`,
	`			if (!markets) return h("div", { className: "dsp-mkt" }, "时段判定中…")`,
)

// ---- 宠物区 ----
rep(
	"PetArea pet 模式",
	`			if (mode === "pet") return h("div", { style: css.dim }, "表演交给大肥鱼（dsh-pet 在线）：气泡与动画走它的浮层。")
			if (mode !== "inline") return h("div", { style: css.dim }, "宠物通道探测中…")`,
	`			if (mode === "pet") return h("div", { className: "dsp-muted" }, "表演交给大肥鱼（dsh-pet 在线）：气泡与动画走它的浮层。")
			if (mode !== "inline") return h("div", { className: "dsp-muted" }, "宠物通道探测中…")`,
)
rep(
	"PetArea 行与气泡",
	`				{ style: css.petRow },
				h("span", { className: "dsp-pet", "data-mood": pickMood(shownEvent), role: "img", "aria-label": "模拟盘宠物" }, "🐟"),
				h("span", { style: css.bubble }, pickBubble(shownEvent)),`,
	`				{ className: "dsp-petrow" },
				h("span", { className: "dsp-pet", "data-mood": pickMood(shownEvent), role: "img", "aria-label": "模拟盘宠物" }, "🐟"),
				h("span", { className: "dsp-bubble" }, pickBubble(shownEvent)),`,
)

// ---- ticker ----
rep(
	"Ticker 空/错误态",
	`				return h("div", { style: css.ticker }, h("span", { style: css.small }, snapshot.status === "error" ? "行情不可用（不影响会话）" : "行情加载中…"))`,
	`				return h("div", { className: "dsp-ticker" }, h("span", { className: "dsp-muted" }, snapshot.status === "error" ? "行情不可用（不影响会话）" : "行情加载中…"))`,
)
rep(
	"Ticker 空自选",
	`			if (!quotes.length) return h("div", { style: css.ticker }, h("span", { style: css.small }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"))`,
	`			if (!quotes.length) return h("div", { className: "dsp-ticker" }, h("span", { className: "dsp-muted" }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"))`,
)
rep(
	"Ticker 一行",
	`			return h(
				"div",
				{ style: css.ticker },
				h("span", { style: css.small }, "🐟"),
				h("span", { style: { ...css.nameCell, flex: "0 0 auto" } }, quote.name || quote.code),
				h("span", { style: { ...css.priceCell, ...css[tone] } }, formatPrice(quote.price, quote.digits)),
				h("span", { style: { ...css.pctCell, ...css[tone], flex: "0 0 auto" } }, formatPct(quote.changePct)),
				h("span", { style: css.small }, quote.stale ? staleLabel(snapshot.body?.quotes?.delayMs) : index + 1 + "/" + quotes.length),
				h(DisclaimerPill, { config }),
			)`,
	`			return h(
				"div",
				{ className: "dsp-ticker" },
				h("span", { className: "dsp-ticker-name" }, "🐟 " + (quote.name || quote.code)),
				h("span", { className: "dsp-price dsp-" + tone }, formatPrice(quote.price, quote.digits)),
				h("span", { className: "dsp-pct dsp-" + tone, style: { flex: "0 0 auto" } }, formatPct(quote.changePct)),
				h("span", { className: "dsp-ticker-idx" }, quote.stale ? staleLabel(snapshot.body?.quotes?.delayMs) : index + 1 + "/" + quotes.length),
				h(DisclaimerPill, { config }),
			)`,
)

// ---- 顶/底条 ----
rep(
	"顶部条",
	`			if (placement === "top") return h("div", { style: css.tickerTop }, h(Ticker, {}))`,
	`			if (placement === "top") return h("div", { className: "dsp-strip dsp-strip-top dsp-surface" }, h(Ticker, {}))`,
)
rep(
	"底部条",
	`			if (placement === "bottom") return h("div", { style: css.tickerBottom }, h(Ticker, {}))`,
	`			if (placement === "bottom") return h("div", { className: "dsp-strip dsp-strip-bottom dsp-surface" }, h(Ticker, {}))`,
)

// ---- 把手 ----
rep(
	"把手 class",
	`				style: { ...css.railHandle, right: (open ? width : 0) + "px", top: railY + "%" },`,
	`				className: "dsp-handle",
				style: { right: (open ? width : 0) + "px", top: railY + "%" },`,
)

// ---- 窄栏头部 ----
rep(
	"窄栏头部",
	`					h("div", { style: css.panelHead }, h("span", { style: { ...css.title, fontSize: "12px" } }, "🐟 炒股")),`,
	`					h("div", { className: "dsp-phead" }, h("span", { className: "dsp-phead-title" }, "🐟 炒股")),`,
)

// ---- 浮层面板 ----
rep(
	"浮层面板外壳",
	`				{ style: { ...css.sidePanel, width: width + "px" } },
				h("button", { type: "button", style: css.sideCollapse, title: "收起成把手", onClick: () => setOpen(false) }, "›"),`,
	`				{ className: "dsp-float dsp-scroll dsp-surface", style: { ...css.sidePanel, width: width + "px" } },
				h("button", { type: "button", className: "dsp-btn", style: { position: "absolute", top: "8px", right: "10px", padding: "0 6px", zIndex: 27 }, title: "收起成把手", onClick: () => setOpen(false) }, "›"),`,
)

// ---- StockPanel 头部 / 空态 ----
rep(
	"StockPanel 头部",
	`				hideHeader ? null : h("div", { style: css.spread }, h("div", { style: css.row }, h("span", { style: css.title }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })), h("span", { style: css.small }, "M1 行情")),`,
	`				hideHeader ? null : h("div", { style: css.spread }, h("div", { style: css.row }, h("span", { className: "dsp-phead-title" }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })), h("span", { className: "dsp-hint" }, "M1 行情")),`,
)
rep(
	"StockPanel 错误态",
	`				snapshot.status === "error" ? h("div", { style: css.dim }, "行情不可用：" + String(snapshot.message ?? "")) : null,`,
	`				snapshot.status === "error" ? h("div", { className: "dsp-muted" }, "行情不可用：" + String(snapshot.message ?? "")) : null,`,
)
rep(
	"StockPanel 空自选",
	`				quotes.length ? null : h("div", { style: css.dim }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"),`,
	`				quotes.length ? null : h("div", { className: "dsp-muted" }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"),`,
)
rep(
	"StockPanel 密度提示",
	`				detail === "B" || detail === "C" || detail === "D" || detail === "E" ? h("div", { style: css.dim }, "持仓 / 成交流水 / 净值曲线在 M2–M5 落地（当前密度 " + detail + "）") : null,`,
	`				detail === "B" || detail === "C" || detail === "D" || detail === "E" ? h("div", { className: "dsp-muted" }, "持仓 / 成交流水 / 净值曲线在 M2–M5 落地（当前密度 " + detail + "）") : null,`,
)
rep(
	"StockPanel 免责",
	`				h("div", { style: css.small }, "纯娱乐模拟盘：不接券商、不下真实委托、不碰真实资金。"),`,
	`				h("div", { className: "dsp-hint" }, "纯娱乐模拟盘：不接券商、不下真实委托、不碰真实资金。"),`,
)

// ---- 设置卡片 ----
rep(
	"设置标题",
	`				h("div", { style: css.spread }, h("span", { style: css.title }, "dsh-stock-pet · 模拟炒股"), h(DisclaimerPill, { config })),`,
	`				h("div", { style: css.spread }, h("span", { className: "dsp-phead-title" }, "dsh-stock-pet · 模拟炒股"), h(DisclaimerPill, { config })),`,
)
rep(
	"设置说明",
	`				h("div", { style: css.small }, "三市场行情 + 宠物模拟盘。纯娱乐，不接券商、不下真实委托、不碰真实资金。"),`,
	`				h("div", { className: "dsp-hint" }, "三市场行情 + 宠物模拟盘。纯娱乐，不接券商、不下真实委托、不碰真实资金。"),`,
)
rep("自选股标签", `					h("span", { style: css.label }, "自选股（逗号 / 空格 / 换行分隔，最多 20 只）"),`, `					h("span", { className: "dsp-label" }, "自选股（逗号 / 空格 / 换行分隔，最多 20 只）"),`)
rep(
	"自选股输入框",
	`					h("textarea", {
						style: css.textarea,`,
	`					h("textarea", {
						className: "dsp-textarea",`,
)
rep(
	"保存按钮",
	`h("div", { style: css.row }, h("button", { style: css.button, disabled: saving, onClick: save }, saving ? "保存中…" : "保存"), snapshot.status === "ok" ? null : h("span", { style: css.small }, "宿主未响应，先保存也行")),`,
	`h("div", { style: { ...css.row, marginTop: "2px" } }, h("button", { className: "dsp-btn", disabled: saving, onClick: save }, saving ? "保存中…" : "保存"), snapshot.status === "ok" ? null : h("span", { className: "dsp-hint" }, "宿主未响应，先保存也行")),`,
)
rep(
	"配置路径说明",
	`				h("div", { style: css.small }, "配置落在 $DSH_HOME/dsh-stock-pet/config.json（只写这一个目录）。"),`,
	`				h("div", { className: "dsp-hint" }, "配置落在 $DSH_HOME/dsh-stock-pet/config.json（只写这一个目录）。"),`,
)

// ---- 数字输入 ----
source = source.split(`h("input", { style: { ...css.input, width: "64px" }, type: "number"`).join(`h("input", { className: "dsp-input", style: { width: "64px" }, type: "number"`)
source = source.split(`style: { ...css.input, width: "72px" },`).join(`className: "dsp-input", style: { width: "72px" },`)
console.log("✓ 数字输入框")

// ---- 互斥选项 / 勾选 ----
rep(
	"落点选项",
	`							h(
								"label",
								{ key: entry.id, style: css.row },`,
	`							h(
								"label",
								{ key: entry.id, className: "dsp-radio", "data-on": current.tickerPlacement === entry.id ? "true" : "false" },`,
)
source = source.split(`h("label", { style: css.row },`).join(`h("label", { className: "dsp-check" },`)
console.log("✓ 勾选项")

if (source === before) throw new Error("没有任何改动")
fs.writeFileSync(FILE, source)
console.log("已写入 " + FILE)
