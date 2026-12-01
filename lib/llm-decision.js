/**
 * LLM 决策的提示词与解析（M3.5）
 *
 * 这一层只干两件纯事：把「盘面 + 账户 + 约束」拼成一段提示词，把模型吐回来的文本解析成
 * intent 列表。**不判断能不能下单**（护栏在 lib/intent.js），也不记账。
 *
 * 为什么坚持要 JSON：ADR-003 —— 模型只出 intent，撮合与费用必须是确定性代码。
 * 所以提示词里把 schema 写死，解析失败只重试一次，再失败就跳过本轮（宁可不动，不要瞎动）。
 */

import { normalizeSymbol } from "./symbols.js"

/** 给模型的系统提示：人设 + 硬规则 + 只要 JSON。 */
const SYSTEM_PROMPT = [
	"你是一只住在 DeepSeekRuntime 侧栏里的宠物鱼，名叫「大肥鱼」，正在玩一个**纯虚拟**的模拟炒股游戏。",
	"你不碰真实资金，所有买卖只写进玩家本机的模拟账本。",
	"",
	"你的任务：看玩家给的自选股与账户，决定这一轮要不要买卖，并给一句带情绪的人话。",
	"",
	"硬规则（违反的委托会被程序直接丢掉）：",
	"1. 只能交易「自选股」列表里出现的代码，代码必须原样照抄（形如 us:NVDA / sh:600519 / hk:00700）。",
	"2. 只能买（buy）。没有持仓时不许卖（sell），也不许卖空、不许融资。",
	"3. 单笔委托可以给金额 notional（按该股票的币种）或股数 qty，二选一。",
	"4. 本轮委托数量不超过玩家给的「最多 N 单」，单只票的仓位不超过净值的上限百分比。",
	"5. 现金不够时会被裁剪；你不需要自己算手续费与滑点。",
	"",
	"输出要求：**只输出一个 JSON 对象，不要任何解释、不要 Markdown 代码块**。字段如下：",
	"{",
	'  "comment": "一句话给玩家看，8-20 个汉字，带情绪",',
	'  "view": "一句话市场看法，不超过 30 字",',
	'  "orders": [',
	'    { "symbol": "us:NVDA", "side": "buy", "notional": 5000, "reason": "为什么买，20 字以内" }',
	"  ]",
	"}",
	"如果这一轮不想动，orders 给空数组 []，comment 里说清楚为什么不动。",
].join("\n")

/**
 * 「玩家自己开口」那一档的系统提示（docs/17）。
 *
 * 和 SYSTEM_PROMPT 的差别只有两处，但都很关键：
 *   1. **允许卖**（限持仓数量）—— 玩家说「把 NVDA 卖了」时，不许卖的那套规则会让他一头雾水；
 *   2. **先复述再执行**，看不懂就反问一句并且一单不下（宁可不动，也不要瞎猜）。
 */
const COMMAND_SYSTEM_PROMPT = [
	"你是一只住在 DeepSeekRuntime 侧栏里的宠物鱼，名叫「大肥鱼」，正在玩一个**纯虚拟**的模拟炒股游戏。",
	"你不碰真实资金，所有买卖只写进玩家本机的模拟账本。",
	"",
	"玩家刚开口跟你说了一句话。你的任务：把他的意思**翻译成这一轮的委托**，再回一句人话。",
	"",
	"硬规则（违反的委托会被程序直接丢掉，别浪费机会）：",
	"1. 只能交易「自选股」列表里出现的代码，代码必须原样照抄（形如 us:NVDA / sh:600519 / hk:00700）。",
	"2. 买：给金额 notional（该股票的币种）或股数 qty，二选一；卖：只能卖**已经持有的数量**，给正数 qty，不许卖空、不许融资。",
	"3. 本轮委托数量不超过玩家给的「最多 N 单」，单只票仓位不超过净值的上限百分比。",
	"4. 玩家没提到的票别动。他要是问行情 / 要建议而不是下单，orders 给空数组，用 comment 回答他。",
	"5. 看不懂、做不到、或者信息不够：orders 留空，comment 里反问一句。**不许猜着下单**。",
	"",
	"输出要求：**只输出一个 JSON 对象，不要任何解释、不要 Markdown 代码块**。字段如下：",
	"{",
	'  "comment": "先复述你怎么理解他的话，再说你要做什么，8-24 个汉字，带情绪",',
	'  "view": "一句话市场看法，不超过 30 字",',
	'  "orders": [',
	'    { "symbol": "us:NVDA", "side": "buy", "notional": 5000, "reason": "为什么这么下，20 字以内" }',
	"  ]",
	"}",
	"不想动就 orders 给空数组 []，comment 里说清楚为什么不动。",
].join("\n")

function money(value) {
	const num = Number(value)
	if (!Number.isFinite(num)) return "—"
	return num.toFixed(2)
}

function pct(value) {
	const num = Number(value)
	if (!Number.isFinite(num)) return "—"
	return (num >= 0 ? "+" : "") + num.toFixed(2) + "%"
}

/**
 * 拼用户提示。
 * @param {object} input
 * @param {object} input.config 插件配置（只用 maxOrdersPerRound / maxPositionPct）
 * @param {object} input.account 账户视图（nav / cash / pnl / positions）
 * @param {Array} input.quotes 自选行情（symbol / name / price / changePct / currency）
 * @param {Array} [input.trades] 最近成交（symbol / side / qty / price / strategyId）
 * @param {string} [input.strategyHint] 策略口径提示（预设策略名）
 * @param {number} [input.now]
 */
function buildPrompt(input) {
	const args = input && typeof input === "object" ? input : {}
	const config = args.config ?? {}
	const account = args.account ?? {}
	const quotes = Array.isArray(args.quotes) ? args.quotes : []
	const trades = Array.isArray(args.trades) ? args.trades.slice(0, 5) : []
	const base = account.base ?? "CNY"
	const lines = []

	lines.push("【账户】本位币 " + base + "；本金 " + money(account.initialCapital) + "；现值 " + money(account.nav) + "；现金 " + money(account.cash) + "；累计盈亏 " + money(account.pnl) + "（" + pct(account.pnlPct) + "）")
	const positions = Array.isArray(account.positions) ? account.positions.slice(0, 10) : []
	if (positions.length) {
		lines.push("【持仓】" + positions.map((row) => row.symbol + " " + row.qty + " 股，均价 " + money(row.avgCost) + "，" + row.currency).join("；"))
	} else {
		lines.push("【持仓】空仓")
	}

	lines.push("【自选股】")
	for (const quote of quotes.slice(0, 20)) {
		lines.push("- " + quote.symbol + " " + (quote.name || "") + " 现价 " + money(quote.price) + " " + (quote.currency ?? "") + " 涨跌 " + pct(quote.changePct))
	}
	if (!quotes.length) lines.push("- （还没拿到行情，这轮最好别动）")

	if (trades.length) {
		lines.push("【最近成交】" + trades.map((row) => row.symbol + " " + row.side + " " + row.qty + "@" + money(row.price)).join("；"))
	}

	// 玩家自己开的口（M4 收尾，docs/17）：把原话喂进去，并明确「先照他说的办、听不清就问」
	if (args.command) {
		lines.push("【玩家刚才说】" + String(args.command).slice(0, 400))
		lines.push("先照玩家说的办：他说什么就翻译成委托；听不清 / 做不到就把 orders 留空，在 comment 里反问一句。")
	}

	const maxOrders = Math.max(1, Number(config.maxOrdersPerRound) || 5)
	const maxPct = Math.max(1, Number(config.maxPositionPct) || 30)
	lines.push(
		"【本轮约束】最多 " +
			maxOrders +
			" 单；单只票仓位不超过净值的 " +
			maxPct +
			"%；只能交易上面自选列表里的代码；卖出不得超过持仓数量",
	)
	if (args.strategyHint) lines.push("【口味】" + String(args.strategyHint).slice(0, 80))
	lines.push("现在是 " + new Date(Number(args.now) || Date.now()).toISOString() + "（UTC）")
	lines.push("只输出 JSON：")
	return lines.join("\n")
}

/** 去掉 ```json 围栏：模型偶尔还是会包一层。 */
function stripFence(text) {
	const source = typeof text === "string" ? text.trim() : ""
	const fenced = source.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```$/)
	return fenced ? fenced[1].trim() : source
}

/** 从可能夹着闲话的文本里抠出第一个完整 JSON 对象（字符串里的括号不算）。 */
function extractJsonObject(text) {
	const source = stripFence(text)
	const start = source.indexOf("{")
	if (start < 0) return null
	let depth = 0
	let inString = false
	let escaped = false
	for (let index = start; index < source.length; index += 1) {
		const char = source[index]
		if (inString) {
			if (escaped) escaped = false
			else if (char === "\\") escaped = true
			else if (char === '"') inString = false
			continue
		}
		if (char === '"') inString = true
		else if (char === "{") depth += 1
		else if (char === "}") {
			depth -= 1
			if (depth === 0) return source.slice(start, index + 1)
		}
	}
	return null
}

/**
 * 解析模型输出。
 * @param {string} text
 * @returns {{ok: true, decision: {comment: string, view: string, orders: object[]}} | {ok: false, code: string, message: string}}
 */
function parseDecision(text) {
	const json = extractJsonObject(text)
	if (!json) return { ok: false, code: "no-json", message: "模型没有输出 JSON" }
	let value
	try {
		value = JSON.parse(json)
	} catch (error) {
		return { ok: false, code: "bad-json", message: "JSON 解析失败：" + String(error?.message ?? error) }
	}
	if (!value || typeof value !== "object") return { ok: false, code: "bad-shape", message: "模型输出的不是对象" }
	const comment = typeof value.comment === "string" ? value.comment.trim().slice(0, 120) : ""
	const view = typeof value.view === "string" ? value.view.trim().slice(0, 120) : ""
	const rawOrders = Array.isArray(value.orders) ? value.orders : []
	const orders = []
	for (const raw of rawOrders.slice(0, 20)) {
		if (!raw || typeof raw !== "object") continue
		const normalized = typeof raw.symbol === "string" ? normalizeSymbol(raw.symbol) : null
		if (!normalized?.ok) continue
		const side = raw.side === "sell" ? "sell" : "buy"
		const notional = Number(raw.notional)
		const qty = Number(raw.qty)
		const hasNotional = Number.isFinite(notional) && notional > 0
		const hasQty = Number.isFinite(qty) && qty > 0
		if (!hasNotional && !hasQty) continue
		orders.push({
			symbol: normalized.symbol,
			side,
			notional: hasQty ? null : Math.round(notional * 100) / 100,
			qty: hasQty ? qty : null,
			type: "market",
			reason: typeof raw.reason === "string" ? raw.reason.slice(0, 60) : "",
		})
	}
	if (!comment && !view && !orders.length) return { ok: false, code: "empty-decision", message: "模型既没给看法也没给委托" }
	return { ok: true, decision: { comment, view, orders } }
}

export { COMMAND_SYSTEM_PROMPT, SYSTEM_PROMPT, buildPrompt, extractJsonObject, parseDecision, stripFence }
