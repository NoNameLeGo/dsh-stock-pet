/**
 * 预设策略（M3）：5 个零 token 的确定性策略，产出与 LLM **同构**的 intent（ADR-003）。
 *
 * 为什么要预设策略：LLM 决策要花钱、要配 provider、还可能被限流；而「定投 / 动量 / 均值回归」
 * 这类规则本身就是确定性的，用代码写出来又快又免费，还能当 LLM 的对照组。
 * 两条路径的产物必须一模一样，撮合 / 账本 / 面板才能完全复用。
 *
 * 这一层不碰网络与磁盘：行情、账户、配置都由调用方给（纯函数，好测）。
 */

import { convert } from "./fx.js"

/** 策略 id 与面板下拉的顺序一致（config.js 的 ENUM 直接吃这个表）。 */
const STRATEGIES = [
	{ id: "dca", label: "定投", describe: "给还没持仓的自选各买一笔固定金额，摊成本" },
	{ id: "momentum", label: "动量", describe: "追当日涨幅最大的两只，买最多 15% 现金" },
	{ id: "reversion", label: "均值回归", describe: "捡当日跌超 2% 的前两只，买最多 15% 现金" },
	{ id: "allin", label: "梭哈", describe: "把现金压在涨幅第一的那只（仍受单只 30% 上限）" },
	{ id: "idle", label: "躺平", describe: "这轮不交易，只看一眼行情" },
]

const STRATEGY_IDS = STRATEGIES.map((item) => item.id)

function numberOrNull(value) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : null
}

function round2(value) {
	return Math.round(Number(value) * 100) / 100
}

/** 行情统一成 Map<symbol, quote>（数组和对象都吃）。 */
function quoteMap(quotes) {
	const map = new Map()
	if (Array.isArray(quotes)) {
		for (const quote of quotes) if (quote?.symbol) map.set(quote.symbol, quote)
		return map
	}
	if (quotes && typeof quotes === "object") {
		for (const [symbol, quote] of Object.entries(quotes)) map.set(symbol, quote)
	}
	return map
}

function holdingQty(account, symbol) {
	const value = numberOrNull(account?.holdings?.[symbol]?.qty)
	return value !== null && value > 0 ? value : 0
}

/** 本位币金额 -> 标的币种金额（按 fx 表折，ADR-013）。 */
function toQuoteCurrency(amountBase, symbol, quote, fx, base) {
	const ccy = quote?.currency ?? (symbol.startsWith("hk:") ? "HKD" : symbol.startsWith("us:") ? "USD" : base)
	return round2(convert(amountBase, base, ccy, fx))
}

/** 自选里有行情的那些（没行情的跳过：策略不猜价）。 */
function tradable(context) {
	const quotes = quoteMap(context?.quotes)
	const list = Array.isArray(context?.watchlist) ? context.watchlist : []
	return list
		.map((symbol) => ({ symbol, quote: quotes.get(symbol) ?? null }))
		.filter((item) => item.quote && numberOrNull(item.quote.price) !== null && Number(item.quote.price) > 0)
}

/** 现金（本位币）。currencyMode=per-market 时其它币种的钱不算进来，宁可少买。 */
function cashBase(context) {
	const base = context?.base ?? "CNY"
	const value = numberOrNull(context?.account?.cash?.[base])
	return value !== null && value > 0 ? value : 0
}

/** 自选平均涨跌幅（view 用）；没有一只带 changePct 就返回 null。 */
function averageChangePct(context) {
	const rows = tradable(context)
		.map((item) => numberOrNull(item.quote.changePct))
		.filter((value) => value !== null)
	if (!rows.length) return null
	return rows.reduce((sum, value) => sum + value, 0) / rows.length
}

/** 一句话行情看法（不给情绪，情绪交给 comment）。 */
function marketView(context) {
	const avg = averageChangePct(context)
	if (avg === null) return "行情还没到手"
	const tone = avg > 1 ? "普涨" : avg > 0.2 ? "偏暖" : avg < -1 ? "普跌" : avg < -0.2 ? "偏弱" : "横着走"
	return "自选平均 " + avg.toFixed(2) + "%，" + tone
}

function buyIntent(symbol, amountInQuoteCcy, reason, strategyId) {
	return { symbol, side: "buy", notional: amountInQuoteCcy, type: "market", reason, strategyId }
}

/** 定投：只补没持仓的，账面已经有货的不追。 */
function runDca(context) {
	const cfg = context?.config ?? {}
	const perRound = numberOrNull(cfg.dcaNotional) ?? 5000
	const fx = context?.fx
	const base = context?.base ?? "CNY"
	const picked = tradable(context).filter((item) => holdingQty(context.account, item.symbol) === 0)
	const intents = picked
		.slice(0, Math.max(1, numberOrNull(cfg.maxOrdersPerRound) ?? 5))
		.map((item) => buyIntent(item.symbol, toQuoteCurrency(perRound, item.symbol, item.quote, fx, base), "定投 · 摊成本", "dca"))
	if (!intents.length) {
		return { intents, comment: picked.length ? "手里都有了，这轮不补" : "自选都是空的？先加两只" }
	}
	// 别在台词里报数字：护栏事后可能再砍掉几只（一手买不起那种），说「都铺上」会自相矛盾
	return { intents, comment: "又攒一点，慢慢铺底仓" }
}

/** 动量：追当日涨幅最大的两只。 */
function runMomentum(context) {
	const cfg = context?.config ?? {}
	const budget = round2(cashBase(context) * 0.15)
	const fx = context?.fx
	const base = context?.base ?? "CNY"
	const rows = tradable(context)
		.filter((item) => {
			const pct = numberOrNull(item.quote.changePct)
			return pct !== null && pct > 0
		})
		.sort((a, b) => Number(b.quote.changePct) - Number(a.quote.changePct))
		.slice(0, 2)
	const intents = budget <= 0
		? []
		: rows.map((item) =>
				buyIntent(item.symbol, toQuoteCurrency(budget, item.symbol, item.quote, fx, base), "动量 · 追涨", "momentum"),
			)
	if (!intents.length) return { intents, comment: "全线没劲，我先看着" }
	return { intents, comment: "势头不错，跟一档！" }
}

/** 均值回归：捡跌超 2% 的，跌得越狠越靠前。 */
function runReversion(context) {
	const budget = round2(cashBase(context) * 0.15)
	const fx = context?.fx
	const base = context?.base ?? "CNY"
	const rows = tradable(context)
		.filter((item) => {
			const pct = numberOrNull(item.quote.changePct)
			return pct !== null && pct <= -2
		})
		.sort((a, b) => Number(a.quote.changePct) - Number(b.quote.changePct))
		.slice(0, 2)
	const intents = budget <= 0
		? []
		: rows.map((item) =>
				buyIntent(item.symbol, toQuoteCurrency(budget, item.symbol, item.quote, fx, base), "均值回归 · 捡跌", "reversion"),
			)
	if (!intents.length) return { intents, comment: "还没跌到我觉得便宜的价" }
	return { intents, comment: "跌这么狠，捡一点试试" }
}

/** 梭哈：把现金压到涨幅第一的那只（单只仓位上限会把它剪到 30%）。 */
function runAllin(context) {
	const fx = context?.fx
	const base = context?.base ?? "CNY"
	const cash = cashBase(context)
	const rows = tradable(context)
		.filter((item) => numberOrNull(item.quote.changePct) !== null)
		.sort((a, b) => Number(b.quote.changePct) - Number(a.quote.changePct))
	if (!rows.length || cash <= 0) return { intents: [], comment: "没行情也没钱，梭不动" }
	const target = rows[0]
	return {
		intents: [buyIntent(target.symbol, toQuoteCurrency(cash, target.symbol, target.quote, fx, base), "梭哈 · 全压", "allin")],
		comment: "看好这只，押上！" + (numberOrNull(target.quote.changePct) ?? 0).toFixed(1) + "%",
	}
}

/** 躺平：不产生任何委托。 */
function runIdle(context) {
	const avg = averageChangePct(context)
	if (avg === null) return { intents: [], comment: "行情都没来，躺着" }
	if (avg > 1) return { intents: [], comment: "涨是涨，不如躺着看" }
	if (avg < -1) return { intents: [], comment: "跌就跌吧，我躺着不动" }
	return { intents: [], comment: "不折腾，躺着最舒服" }
}

const RUNNERS = { dca: runDca, momentum: runMomentum, reversion: runReversion, allin: runAllin, idle: runIdle }

/** 认不出的 id 一律回落到 idle（宁可不动，也不要因为拼错策略名就乱下单）。 */
function pickStrategy(id) {
	const key = typeof id === "string" && STRATEGY_IDS.includes(id) ? id : "idle"
	return STRATEGIES.find((item) => item.id === key) ?? STRATEGIES[STRATEGIES.length - 1]
}

/**
 * 跑一轮策略。
 * @param {string} id 策略 id
 * @param {object} context { quotes, watchlist, account, config, fx, base }
 * @returns {{strategyId: string, strategyLabel: string, intents: object[], comment: string, view: string}}
 */
function runStrategy(id, context) {
	const strategy = pickStrategy(id)
	const runner = RUNNERS[strategy.id] ?? runIdle
	const result = runner(context ?? {})
	return {
		strategyId: strategy.id,
		strategyLabel: strategy.label,
		intents: Array.isArray(result.intents) ? result.intents : [],
		comment: typeof result.comment === "string" ? result.comment : "",
		view: marketView(context ?? {}),
	}
}

export { STRATEGIES, STRATEGY_IDS, pickStrategy, runStrategy }
