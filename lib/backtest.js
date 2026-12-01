/**
 * 回测快进（M5）
 *
 * 「快进」不是另写一套交易逻辑，而是**把同一撮合器喂历史日线**：
 *   逐日 for bar in calendar:
 *     quotes = 当日收盘价（上一根 bar 的收盘价当昨收）
 *     → 风控（止盈止损）→ 预设策略 → intent 护栏 → matchOrder → appendTrade → applyTrade
 *     → 记一个净值点
 *
 * 所以回测出来的曲线与实盘走的是**同一份撮合规则、同一套费用、同一条哈希账本**
 * （ADR-003：撮合记账只有一份代码）。这既是回测可信的唯一理由，也让它天然能当回归测试
 * —— 回测跑完 verifyChain 必须绿，否则说明撮合/记账被动过手脚。
 *
 * 三条边界，故意画死：
 *   1. **不调用模型**。回测只跑预设策略（零 token）——「不自动烧 token」（docs/05 运行边界 4）。
 *      想测 AI 决策就得为 60 天 × 每天一次调用付钱，那是另一个功能，先不做。
 *   2. **不写盘**。回测用独立的账户与账本，跑完就扔，绝不碰 state.json。
 *   3. **不偷看未来**。第 t 天只能看见第 t 天及以前的 bar；昨收来自 t-1，没有「全量数据先算一遍」。
 *
 * 纯函数：行情、配置、初始资金全从外面喂。时间戳由 bar 的日期推出来，不读系统时钟，
 * 所以同输入必得同输出（能拿来做断言）。
 */

import { planDecision } from "./decision.js"
import { makeQuote } from "./feeds/quote.js"
import { CURRENCIES, normalizeFx, toBase } from "./fx.js"
import { appendTrade, createLedger, verifyChain } from "./ledger.js"
import { matchOrder } from "./matching.js"
import { applyTrade, createAccount, nav as computeNav, settleConversion, withConvertibleCash } from "./portfolio.js"
import { planRiskExits } from "./risk.js"

/** 回测窗口上限（交易日）。再多也只是把同一条曲线拉长，却要等更久。 */
const MAX_DAYS = 250
/** 默认窗口：三个月左右，够看出策略脾气又不至于等太久。 */
const DEFAULT_DAYS = 60
/** 同时回测的标的数上限，与自选股上限一致。 */
const MAX_SYMBOLS = 20
/** 年化用的交易日数。 */
const TRADING_DAYS = 252
/** 曲线最多回给前端多少个点（多了 SVG 也画不出区别，只是白占带宽）。 */
const MAX_CURVE_POINTS = 260
/** 成交明细只回最近这么多笔（面板上本来就是摘要）。 */
const MAX_FILLS = 30

/** 保留 4 位小数（与 ledger / portfolio 同口径）。 */
function round4(value) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return 0
	return Math.round(parsed * 10000) / 10000
}

/** 比例 -> 百分数，非法值给 null（UI 显示破折号而不是 NaN%）。 */
function pct(ratio, digits = 2) {
	const parsed = Number(ratio)
	if (!Number.isFinite(parsed)) return null
	const factor = Math.pow(10, digits)
	return Math.round(parsed * 100 * factor) / factor
}

/** 一只票的 bar 按日期建索引；顺便丢掉同一日期的重复根（保留后出现的）。 */
function indexByDate(bars) {
	const map = new Map()
	for (const bar of Array.isArray(bars) ? bars : []) {
		if (!bar || typeof bar.date !== "string" || !(Number(bar.close) > 0)) continue
		map.set(bar.date, bar)
	}
	return map
}

/** 所有标的的日期并集，升序。这就是回测的「日历」——有人过节假日就有人不交易。 */
function buildCalendar(indexes) {
	const dates = new Set()
	for (const index of indexes) for (const date of index.keys()) dates.add(date)
	return Array.from(dates).sort()
}

/** 账户里三币种已实现盈亏折成本位币（判单笔卖出是赚是亏用）。 */
function realizedBase(account, fx, base) {
	let sum = 0
	for (const ccy of CURRENCIES) sum += toBase(Number(account?.realized?.[ccy]) || 0, ccy, base, fx)
	return round4(sum)
}

/** 最大回撤：从历史最高点往下的最大跌幅（正数百分比）。 */
function maxDrawdown(curve) {
	let peak = -Infinity
	let worst = 0
	for (const point of curve) {
		const value = Number(point.nav)
		if (!Number.isFinite(value)) continue
		if (value > peak) peak = value
		if (peak > 0) {
			const drop = (peak - value) / peak
			if (drop > worst) worst = drop
		}
	}
	return worst
}

/** 日收益序列（相邻净值点）。 */
function dailyReturns(curve) {
	const returns = []
	for (let i = 1; i < curve.length; i += 1) {
		const prev = Number(curve[i - 1].nav)
		const next = Number(curve[i].nav)
		if (!(prev > 0) || !Number.isFinite(next)) continue
		returns.push((next - prev) / prev)
	}
	return returns
}

/** 年化夏普（rf = 0）与年化波动。样本不足或没有波动时给 null，不硬编 0。 */
function riskStats(returns) {
	if (returns.length < 2) return { sharpe: null, volatilityPct: null }
	const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
	const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
	const std = Math.sqrt(variance)
	const volatilityPct = std > 0 ? pct(std * Math.sqrt(TRADING_DAYS)) : 0
	const sharpe = std > 0 ? Math.round((mean / std) * Math.sqrt(TRADING_DAYS) * 100) / 100 : null
	return { sharpe, volatilityPct }
}

/** K 线缩略图用的紧凑形态（前端只画棍，不需要成交额）。 */
function compactBars(bars, limit = 60) {
	return (Array.isArray(bars) ? bars : []).slice(-limit).map((bar) => ({
		date: bar.date,
		open: bar.open,
		high: bar.high,
		low: bar.low,
		close: bar.close,
	}))
}

/**
 * 跑一次回测。
 *
 * @param {object} input
 * @param {Record<string, any[]>} input.barsBySymbol 历史日线（lib/feeds/kline.js 的输出）
 * @param {object} input.config 插件配置（费用 / 滑点 / 仓位上限 / 止盈止损都从这儿来）
 * @param {string} [input.strategyId] 策略 id；缺省用 config.strategy
 * @param {number} [input.days] 回看多少个交易日（默认 60，上限 250）
 * @param {number} [input.initialCash] 初始资金（默认 config.initialCash）
 * @param {string} [input.base] 本位币（默认 config.baseCurrency）
 * @returns {object} 曲线 + 指标 + 成交摘要（失败时 { ok:false, code, message }）
 */
function runBacktest(input) {
	const args = input && typeof input === "object" ? input : {}
	const config = args.config && typeof args.config === "object" ? args.config : {}
	const barsBySymbol = args.barsBySymbol && typeof args.barsBySymbol === "object" ? args.barsBySymbol : {}
	const base = typeof args.base === "string" && args.base ? args.base : typeof config.baseCurrency === "string" ? config.baseCurrency : "CNY"
	const fx = normalizeFx(config.fx)
	const initialCash = Number.isFinite(Number(args.initialCash)) && Number(args.initialCash) > 0 ? Number(args.initialCash) : Number(config.initialCash) || 200000
	const strategyId = typeof args.strategyId === "string" && args.strategyId ? args.strategyId : config.strategy
	const wantDays = Math.max(2, Math.min(MAX_DAYS, Math.trunc(Number(args.days) || DEFAULT_DAYS)))

	const symbols = Object.keys(barsBySymbol)
		.filter((symbol) => Array.isArray(barsBySymbol[symbol]) && barsBySymbol[symbol].length >= 2)
		.slice(0, MAX_SYMBOLS)
	if (!symbols.length) {
		return { ok: false, code: "no-bars", message: "没有可用的历史日线：东财 push2his 没返回数据，或自选股全空" }
	}

	const indexes = new Map(symbols.map((symbol) => [symbol, indexByDate(barsBySymbol[symbol])]))
	const calendar = buildCalendar(indexes.values())
	if (calendar.length < 2) {
		return { ok: false, code: "too-short", message: "历史窗口不足两个交易日，没法回测" }
	}
	// 只取最后 wantDays 个交易日，但**昨收要取窗口前一根**，否则第一天没有涨跌幅
	const startIndex = Math.max(0, calendar.length - wantDays)
	const window = calendar.slice(startIndex)
	const prevDate = startIndex > 0 ? calendar[startIndex - 1] : null

	// 昨收：窗口前一天的收盘价；没有就用窗口内第一根自己的开盘价兜底（不会出现 0 昨收）
	const lastClose = {}
	for (const symbol of symbols) {
		const index = indexes.get(symbol)
		const seed = (prevDate ? index.get(prevDate) : null) ?? index.get(window[0]) ?? null
		lastClose[symbol] = seed ? seed.close : 0
	}

	let account = createAccount({ base, initialCash, now: Date.parse(window[0] + "T12:00:00Z") })
	let ledger = createLedger()
	const curve = []
	const fills = []
	const rejects = []
	const rejectByCode = {}
	/** 护栏砍掉的意图（不是撮合拒单）：这是「为什么今天没动」最常见的原因，必须回给面板。 */
	const drops = {}
	let dropTotal = 0
	let wins = 0
	let losses = 0
	let sells = 0
	let firstPlan = null
	/** 每次跑出来的策略说法，面板上显示「它在想什么」。 */
	const comments = []

	for (const date of window) {
		const ts = Date.parse(date + "T12:00:00Z")
		/** 当日有新鲜 bar 的标的（才允许交易）。 */
		const freshQuotes = []
		const tradable = []
		const quoteMap = {}
		for (const symbol of symbols) {
			const bar = indexes.get(symbol).get(date)
			if (bar) {
				const quote = makeQuote({
					symbol,
					source: "backtest",
					name: symbol,
					price: bar.close,
					prevClose: lastClose[symbol] > 0 ? lastClose[symbol] : bar.open,
					open: bar.open,
					high: bar.high,
					low: bar.low,
					volume: bar.volume,
					turnover: bar.turnover,
					asOf: ts,
				})
				quoteMap[symbol] = quote
				freshQuotes.push(quote)
				tradable.push(symbol)
				lastClose[symbol] = bar.close
				continue
			}
			// 当天没开盘（别的市场在过节）：用最近收盘价估值，但不许交易 ——
			// 没有当天价格却让它成交，等于凭空造出一个成交价
			if (lastClose[symbol] > 0) {
				quoteMap[symbol] = makeQuote({
					symbol,
					source: "backtest-stale",
					name: symbol,
					price: lastClose[symbol],
					prevClose: lastClose[symbol],
					asOf: ts,
				})
			}
		}
		const navInfo = computeNav(account, quoteMap, fx, base)

		// 风控 → 策略 → 护栏：与实盘 /decide 一模一样的顺序（docs/15 §二）
		const riskIntents = planRiskExits({
			account,
			// 只让有当日价格的票参与风控：不然节假日那天会把持仓按旧价「止盈」掉
			quotes: freshQuotes,
			rules: { takeProfitPct: config.takeProfitPct, stopLossPct: config.stopLossPct },
		})
		const plan = planDecision({
			strategyId,
			config,
			watchlist: tradable,
			quotes: quoteMap,
			account,
			fx,
			base,
			nav: navInfo.nav,
			ledger,
			riskIntents,
		})
		if (!firstPlan) firstPlan = plan
		if (plan.comment && comments.length < 8) comments.push({ date, comment: plan.comment })
		for (const dropped of Array.isArray(plan.dropped) ? plan.dropped : []) {
			const code = dropped?.code ?? "unknown"
			drops[code] = (drops[code] ?? 0) + 1
			dropTotal += 1
		}

		for (const intent of plan.intents) {
			const quote = quoteMap[intent.symbol]
			if (!quote) {
				rejects.push({ date, code: "no-quote", symbol: intent.symbol })
				rejectByCode["no-quote"] = (rejectByCode["no-quote"] ?? 0) + 1
				continue
			}
			const ccy = quote.currency ?? base
			const autoConvert = config.currencyMode !== "per-market" && ccy !== base
			const accountForMatch = autoConvert ? withConvertibleCash({ account, ccy, fx }) : account
			const result = matchOrder({ order: intent, quote, account: accountForMatch, config, now: ts })
			if (!result.ok) {
				const code = result.reject?.code ?? "unknown"
				rejects.push({ date, code, symbol: intent.symbol, message: result.reject?.message ?? "" })
				rejectByCode[code] = (rejectByCode[code] ?? 0) + 1
				continue
			}
			const before = realizedBase(account, fx, base)
			// mode 用 replay：这段成交属于「历史重放」，不是实盘发生的事（docs/09 §3.1）
			const appended = appendTrade(ledger, {
				...result.fill,
				mode: "replay",
				strategyId: intent.strategyId || strategyId,
				reason: intent.reason ?? "",
				ts,
			})
			ledger = appended.ledger
			account = applyTrade(account, appended.record)
			if (autoConvert && result.fill.side === "buy") {
				account = settleConversion({ account, ccy, spending: -result.fill.cashDelta, fx })
			}
			if (result.fill.side === "sell") {
				sells += 1
				const delta = round4(realizedBase(account, fx, base) - before)
				if (delta > 0) wins += 1
				else if (delta < 0) losses += 1
			}
			fills.push({
				date,
				symbol: result.fill.symbol,
				side: result.fill.side,
				qty: result.fill.qty,
				price: result.fill.price,
				currency: result.fill.currency,
				fee: result.fill.fee?.total ?? 0,
				reason: String(intent.reason ?? "").slice(0, 80),
			})
		}

		// 收盘后再估一次：当天的成交要算进当天的净值里
		const settled = computeNav(account, quoteMap, fx, base)
		curve.push({
			date,
			ts,
			nav: settled.nav,
			cash: settled.cashBase,
			marketValue: settled.marketValueBase,
		})
	}

	const first = curve[0]
	const last = curve[curve.length - 1]
	const finalNav = last ? last.nav : round4(initialCash)
	const openingNav = first ? first.nav : initialCash
	const returns = dailyReturns(curve)
	const stats = riskStats(returns)
	const drawdown = maxDrawdown(curve)
	const tradeCount = ledger.trades.length
	const totalReturn = openingNav > 0 ? (finalNav - openingNav) / openingNav : 0

	// 基准 = 等权买入持有（同期同标的、不做任何择时）。跑不赢它就说明策略在瞎忙
	let benchSum = 0
	let benchCount = 0
	const perSymbol = []
	for (const symbol of symbols) {
		const bars = (barsBySymbol[symbol] ?? []).filter((bar) => bar.date >= window[0] && bar.date <= window[window.length - 1])
		if (bars.length < 2) continue
		const startClose = bars[0].close
		const endClose = bars[bars.length - 1].close
		if (!(startClose > 0)) continue
		const ret = endClose / startClose - 1
		benchSum += ret
		benchCount += 1
		perSymbol.push({ symbol, bars: bars.length, returnPct: pct(ret), kline: compactBars(bars) })
	}
	const benchmarkReturn = benchCount > 0 ? benchSum / benchCount : null

	return {
		ok: true,
		strategyId: firstPlan?.strategyId ?? strategyId,
		strategyLabel: firstPlan?.strategyLabel ?? "",
		view: firstPlan?.view ?? "",
		comments,
		base,
		initialCash: round4(initialCash),
		days: window.length,
		startDate: window[0],
		endDate: window[window.length - 1],
		symbols: perSymbol,
		curve: curve.length > MAX_CURVE_POINTS ? curve.slice(-MAX_CURVE_POINTS) : curve,
		metrics: {
			finalNav: round4(finalNav),
			totalReturnPct: pct(totalReturn),
			maxDrawdownPct: pct(drawdown),
			sharpe: stats.sharpe,
			volatilityPct: stats.volatilityPct,
			winRatePct: sells > 0 ? pct(wins / sells) : null,
			trades: tradeCount,
			wins,
			losses,
			rejected: rejects.length,
			benchmarkReturnPct: pct(benchmarkReturn),
			excessPct: benchmarkReturn === null ? null : pct(totalReturn - benchmarkReturn),
		},
		rejects: { total: rejects.length, byCode: rejectByCode, sample: rejects.slice(0, 10) },
		drops: { total: dropTotal, byCode: drops },
		fills: fills.length > MAX_FILLS ? fills.slice(-MAX_FILLS) : fills,
		// 回测跑完自检哈希链：绿了才能说「这段曲线是同一本账走出来的」
		ledger: { trades: tradeCount, seq: ledger.seq, chainOk: verifyChain(ledger).ok === true },
	}
}

export { DEFAULT_DAYS, MAX_DAYS, MAX_SYMBOLS, runBacktest }
