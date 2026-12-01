/**
 * 预设策略（M3 / M4 收尾）：7 个零 token 的确定性策略，产出与 LLM **同构**的 intent（ADR-003）。
 *
 * M4 收尾补了两个**卖出型**策略（护栏与账本早就支持卖出，缺的只是会卖的策略）：
 *   rebalance  目标仓位再平衡 —— 卖超配、补低配，把每只拉回 nav × targetPositionPct%
 *   tiered     分批止盈 —— 浮盈每 +tierStepPct% 卸一档，每档卖 tierSellPct%
 *
 * 为什么要预设策略：LLM 决策要花钱、要配 provider、还可能被限流；而「定投 / 动量 / 均值回归」
 * 这类规则本身就是确定性的，用代码写出来又快又免费，还能当 LLM 的对照组。
 * 两条路径的产物必须一模一样，撮合 / 账本 / 面板才能完全复用。
 *
 * 这一层不碰网络与磁盘：行情、账户、配置都由调用方给（纯函数，好测）。
 */

import { convert, toBase } from "./fx.js"
import { lotSizeOf } from "./matching.js"

/** 策略 id 与面板下拉的顺序一致（config.js 的 ENUM 直接吃这个表）。 */
const STRATEGIES = [
	{ id: "dca", label: "定投", describe: "给还没持仓的自选各买一笔固定金额，摊成本" },
	{ id: "momentum", label: "动量", describe: "追当日涨幅最大的两只，买最多 15% 现金" },
	{ id: "reversion", label: "均值回归", describe: "捡当日跌超 2% 的前两只，买最多 15% 现金" },
	{ id: "allin", label: "梭哈", describe: "把现金压在涨幅第一的那只（仍受单只 30% 上限）" },
	{ id: "rebalance", label: "再平衡", describe: "卖超配补低配，把每只拉回目标仓位（默认 15%）" },
	{ id: "tiered", label: "分批止盈", describe: "浮盈每涨一档卸一层货，不一次清仓" },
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

/** 标的的计价币种（行情没带就按代码前缀猜，与 symbols.js 的口径一致）。 */
function quoteCurrency(symbol, quote, base) {
	return quote?.currency ?? (symbol.startsWith("hk:") ? "HKD" : symbol.startsWith("us:") ? "USD" : base)
}

/** 本位币金额 -> 标的币种金额（按 fx 表折，ADR-013）。 */
function toQuoteCurrency(amountBase, symbol, quote, fx, base) {
	return round2(convert(amountBase, base, quoteCurrency(symbol, quote, base), fx))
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
	const rows = tradable(context)
	const picked = rows.filter((item) => holdingQty(context.account, item.symbol) === 0)
	const intents = picked
		.slice(0, Math.max(1, numberOrNull(cfg.maxOrdersPerRound) ?? 5))
		.map((item) => buyIntent(item.symbol, toQuoteCurrency(perRound, item.symbol, item.quote, fx, base), "定投 · 摊成本", "dca"))
	if (!intents.length) {
		// 两种「空」要说清是哪一种：有行情但都持有 vs 连行情都没有。
		// （以前这里判的是 picked.length —— 两种情况下它都是 0，于是「手里都有了」时
		//  面板会显示「自选都是空的？先加两只」，被 M5 回测的台词采样抓出来。）
		return { intents, comment: rows.length ? "手里都有了，这轮不补" : "自选都是空的？先加两只" }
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

/** 卖出一笔：qty 是股数，不是金额（撮合契约里卖出只认数量）。 */
function sellIntent(symbol, qty, reason, strategyId) {
	return { symbol, side: "sell", qty, type: "market", reason, strategyId }
}

/** 分批止盈专用的账本标记：卖出记录带这个 strategyId 就算「卸过一档」。 */
const TIER_STRATEGY_ID = "take-profit-tier"

/**
 * 从账本数「每只票已经卸过几档」。
 *
 * 为什么不另存一份状态：账本是 append-only 的真相源（docs/09 §3），重算永远比同步两份状态可靠 ——
 * 少一个字段要归一、少一处漏写、少一次 schema 迁移。代价只是每轮扫一遍 trades（几十条而已）。
 */
function countSoldTiers(ledger) {
	const map = new Map()
	const trades = Array.isArray(ledger?.trades) ? ledger.trades : []
	for (const row of trades) {
		if (!row || row.side !== "sell" || row.strategyId !== TIER_STRATEGY_ID) continue
		const symbol = typeof row.symbol === "string" ? row.symbol : ""
		if (!symbol) continue
		map.set(symbol, (map.get(symbol) ?? 0) + 1)
	}
	return map
}

/**
 * 再平衡：把每只自选都拉回 nav × targetPositionPct% 的权重，偏离超过死区才动手。
 *
 * 两条必须说清的实现约束：
 *   1. **卖单排在买单前面不是排版讲究**：护栏按顺序扣现金，只有卖单先过一遍，
 *      回笼的钱才算得进本轮的可用现金（lib/intent.js 的 sell 分支负责这笔账）。
 *   2. **死区**（rebalanceBandPct）是为了省手续费：偏离 3 个百分点以内不动手，
 *      否则每轮都会为了几十块钱来回倒。
 * 只打理自选里的票；自选外又没行情的持仓不碰（不猜价）。
 */
function runRebalance(context) {
	const cfg = context?.config ?? {}
	const fx = context?.fx
	const base = context?.base ?? "CNY"
	const nav = numberOrNull(context?.nav) ?? 0
	const targetPct = Math.min(100, Math.max(1, numberOrNull(cfg.targetPositionPct) ?? 15))
	const bandPct = Math.min(50, Math.max(0, numberOrNull(cfg.rebalanceBandPct) ?? 3))
	if (!(nav > 0)) return { intents: [], comment: "账户还没估值，先别乱动" }
	const target = round2((nav * targetPct) / 100)
	const band = (bandPct / 100) * target
	const sells = []
	const buys = []
	for (const item of tradable(context)) {
		const price = Number(item.quote.price)
		const ccy = quoteCurrency(item.symbol, item.quote, base)
		const priceBase = toBase(price, ccy, base, fx)
		if (!(priceBase > 0)) continue
		const qty = holdingQty(context.account, item.symbol)
		const value = round2(qty * priceBase)
		if (value - target > band) {
			const lot = lotSizeOf(item.symbol)
			const wanted = Math.floor((value - target) / priceBase)
			const sellQty = Math.min(qty, Math.floor(wanted / lot) * lot)
			if (sellQty > 0) sells.push({ symbol: item.symbol, qty: sellQty, gap: round2(value - target) })
			continue
		}
		if (target - value > band) {
			const gap = round2(target - value)
			buys.push({ symbol: item.symbol, notional: toQuoteCurrency(gap, item.symbol, item.quote, fx, base), gap })
		}
	}
	// 先减超配（多的先卖），再补低配；一轮最多动 maxOrdersPerRound 只
	sells.sort((a, b) => b.gap - a.gap)
	buys.sort((a, b) => b.gap - a.gap)
	const maxOrders = Math.max(1, numberOrNull(cfg.maxOrdersPerRound) ?? 5)
	const rows = sells
		.map((row) => sellIntent(row.symbol, row.qty, "再平衡 · 减超配", "rebalance"))
		.concat(buys.map((row) => buyIntent(row.symbol, row.notional, "再平衡 · 补低配", "rebalance")))
		.slice(0, maxOrders)
	if (!rows.length) return { intents: rows, comment: "仓位都在目标附近，不用动" }
	return { intents: rows, comment: "把仓位拉回目标" + (sells.length ? "，先减后补" : "，只补不卖") }
}

/**
 * 分批止盈：浮盈每 +tierStepPct% 卸一档，每档卖持仓的 tierSellPct%。
 *
 * 三处刻意的保守，都是踩过的坑：
 *   1. **一轮最多补一档**：跳空暴涨不会一口气清仓，逐档落袋才是「分批」。
 *   2. **不足一手就卖一手**：A 股 100 股一手，34% 折算出来 0 股会被撮合以 lot-size 拒掉。
 *   3. **已卸几档从账本数**（countSoldTiers）：重算胜过存状态。
 * 和 risk.js 的止盈（take-profit，一次清仓）是两码事：这个是策略，那个是全局风控。
 */
function runTiered(context) {
	const cfg = context?.config ?? {}
	const step = Math.min(1000, Math.max(0, numberOrNull(cfg.tierStepPct) ?? 10))
	const sellPct = Math.min(100, Math.max(1, numberOrNull(cfg.tierSellPct) ?? 34))
	if (!(step > 0)) return { intents: [], comment: "分批止盈没设档位（每档 +% = 0），这轮不动" }
	const quotes = quoteMap(context?.quotes)
	const account = context?.account && typeof context.account === "object" ? context.account : {}
	const holdings = account.holdings && typeof account.holdings === "object" ? account.holdings : {}
	const sold = countSoldTiers(context?.ledger)
	// 只卖自选里的（护栏同样只放行自选：移出自选的票任何策略都卖不掉，别在台词里说空话）
	const watch = Array.isArray(context?.watchlist) && context.watchlist.length ? new Set(context.watchlist) : null
	const targets = []
	for (const [symbol, holding] of Object.entries(holdings)) {
		if (watch && !watch.has(symbol)) continue
		const qty = holdingQty(account, symbol)
		const avgCost = numberOrNull(holding?.avgCost) ?? 0
		if (qty <= 0 || avgCost <= 0) continue
		const price = numberOrNull(quotes.get(symbol)?.price)
		if (price === null || price <= 0) continue
		const pct = round2(((price - avgCost) / avgCost) * 100)
		const reached = Math.floor(pct / step)
		const already = sold.get(symbol) ?? 0
		if (reached < 1 || already >= reached) continue
		const lot = lotSizeOf(symbol)
		let sellQty = Math.floor((qty * sellPct) / 100 / lot) * lot
		if (sellQty < lot) sellQty = Math.min(qty, lot)
		if (sellQty >= qty) sellQty = qty
		targets.push({ symbol, qty: sellQty, pct, level: already + 1 })
	}
	// 涨得最狠的先卸；一轮最多动 maxOrdersPerRound 只（和再平衡同一个上限，别一口气甩一堆卖单）
	targets.sort((a, b) => b.pct - a.pct)
	const picked = targets.slice(0, Math.max(1, numberOrNull(cfg.maxOrdersPerRound) ?? 5))
	const intents = picked.map((row) =>
		sellIntent(row.symbol, row.qty, "分批止盈 +" + row.pct.toFixed(1) + "%（第 " + row.level + " 档）", TIER_STRATEGY_ID),
	)
	if (!intents.length) return { intents, comment: "还没涨到该卸货的档位" }
	return { intents, comment: "涨到第 " + picked[0].level + " 档，先落一部分袋" }
}

const RUNNERS = { dca: runDca, momentum: runMomentum, reversion: runReversion, allin: runAllin, rebalance: runRebalance, tiered: runTiered, idle: runIdle }

/** 认不出的 id 一律回落到 idle（宁可不动，也不要因为拼错策略名就乱下单）。 */
function pickStrategy(id) {
	const key = typeof id === "string" && STRATEGY_IDS.includes(id) ? id : "idle"
	return STRATEGIES.find((item) => item.id === key) ?? STRATEGIES[STRATEGIES.length - 1]
}

/**
 * 跑一轮策略。
 * @param {string} id 策略 id
 * @param {object} context { quotes, watchlist, account, config, fx, base, nav, ledger }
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

export { STRATEGIES, STRATEGY_IDS, TIER_STRATEGY_ID, countSoldTiers, pickStrategy, runStrategy }
