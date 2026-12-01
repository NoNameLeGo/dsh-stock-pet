/**
 * 止盈止损（M4）：把「这只已经涨太多 / 跌太多」翻译成卖出意图。
 *
 * 为什么单独一层：这是**风控规则**，不是策略。不管这一轮用预设策略还是模型决策，
 * 止盈止损都该先跑一遍 —— 挂了 20% 的票不该因为模型今天心情好就被留着。
 *
 * 纯函数：行情、持仓、规则都从外面喂，不碰网络与磁盘。产出的 intent 和策略/模型产出的
 * 一模一样，后面走同一套护栏（不许卖空、超量裁到持仓）与同一条记账路径（ADR-003）。
 */

/** 百分比转成小数用的精度。 */
function round2(value) {
	return Math.round(Number(value) * 100) / 100
}

function num(value, fallback = 0) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : fallback
}

/** 行情统一成 Map<symbol, quote>（数组和对象都吃，和 intent.js 保持一致）。 */
function quoteIndex(quotes) {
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

/**
 * 从持仓里挑出触发止盈 / 止损的，产出卖出意图。
 *
 * 规则口径：
 *   - `takeProfitPct`：相对**持仓均价**的浮盈百分比，达到就全卖（0 = 不启用）
 *   - `stopLossPct`：相对持仓均价的浮亏百分比（存正数，10 表示 -10%），达到就全卖（0 = 不启用）
 *   - 没有行情（price 为 null）就跳过：不知道现价就没法判盈亏，宁可不动
 *   - 同一只票只出一条，止盈优先（不会同时触发，但代码顺序要确定）
 *
 * @param {object} input
 * @param {object} input.account state.account（只用 holdings）
 * @param {any} input.quotes 行情（数组或 {symbol: quote}）
 * @param {object} input.rules { takeProfitPct, stopLossPct }
 * @returns {Array<{symbol: string, side: "sell", qty: number, type: "market", reason: string, strategyId: string}>}
 */
function planRiskExits(input) {
	const args = input && typeof input === "object" ? input : {}
	const account = args.account && typeof args.account === "object" ? args.account : {}
	const rules = args.rules && typeof args.rules === "object" ? args.rules : {}
	const take = Math.min(1000, Math.max(0, num(rules.takeProfitPct, 0)))
	const stop = Math.min(100, Math.max(0, num(rules.stopLossPct, 0)))
	if (!take && !stop) return []
	const quotes = quoteIndex(args.quotes)
	const holdings = account.holdings && typeof account.holdings === "object" ? account.holdings : {}
	const exits = []
	for (const [symbol, holding] of Object.entries(holdings)) {
		const qty = num(holding?.qty, 0)
		const avgCost = num(holding?.avgCost, 0)
		if (qty <= 0 || avgCost <= 0) continue
		const price = num(quotes.get(symbol)?.price, Number.NaN)
		if (!Number.isFinite(price) || price <= 0) continue
		const pct = round2(((price - avgCost) / avgCost) * 100)
		const hitTake = take > 0 && pct >= take
		const hitStop = stop > 0 && pct <= -stop
		if (!hitTake && !hitStop) continue
		exits.push({
			symbol,
			side: "sell",
			qty,
			type: "market",
			reason: (hitTake ? "止盈 +" + pct.toFixed(1) + "%" : "止损 " + pct.toFixed(1) + "%") + "（成本 " + avgCost + " → " + price + "）",
			strategyId: hitTake ? "take-profit" : "stop-loss",
		})
	}
	// 顺序稳定：先止盈后止损，同类按 symbol 排（测试与面板都好读）
	return exits.sort((a, b) => {
		if (a.strategyId !== b.strategyId) return a.strategyId === "take-profit" ? -1 : 1
		return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0
	})
}

export { planRiskExits }
