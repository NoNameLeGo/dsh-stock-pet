/**
 * 账户演进 / 持仓 / 市值 / NAV / 盈亏 / TWR（M2；契约 docs/09 §2、§5、§6）
 *
 * 分工：ledger 管「发生过什么」（不可变记录流），本模块管「这些事把账户变成什么样」。
 * 两者都不碰 IO（落盘只在 store.js / index.js，docs/09 §1），所以 replay 才能纯函数地
 * 从账本推出账户，并用 deepEqual 当验收判据（docs/09 §3.4、§10 判据 5）。
 *
 * 口径（要写进 docs/10，这里先记死，免得下一个接手的人重新推一遍）：
 *   - 均价 avgCost **不含费用**：买入时 avgCost = (avgCost*qty + gross) / (qty + 买入量)。
 *     费用不摊进成本而是单独冲减 realized。理由是费用属于一次性现金流，摊进均价会让「均价」
 *     随手费率变形、看图时反而更难判断「我买在什么位置」；同时也与客户端显示的「成本」对齐。
 *   - 卖出不动 avgCost，realized += gross - avgCost*qty - fee.total；清仓删除持仓。
 *   - 出入金只动 cash 与 netDeposit，绝不动 realized：否则「自己打钱进来」会被算成盈利。
 *   - 行情 price 为 null（源全挂 / 停牌）时市值按 avgCost 兜底并标 stale:true，
 *     NAV 因此「冻结在成本」而不是跳水 —— 行情挂了不该让宠物以为自己爆仓了（硬约束 6 的精神）。
 */

import { CURRENCIES, fxRate, normalizeCurrency, toBase } from "./fx.js"
import { allRecords } from "./ledger.js"
import { currencyOf, parseSymbol } from "./symbols.js"

/** TWR 判「分母近似 0」的阈值；真的除以 0 会得到 Infinity 把整条收益率毁掉。 */
const TWR_EPS = 1e-9

/** 保留 4 位小数（与 ledger / docs/09 §2 同口径）。 */
function round4(value) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return 0
	return Math.round(parsed * 10000) / 10000
}

/** 宽松取数：认不出就当 0。 */
function num(value) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : 0
}

/** 有值的数字就用，否则用兜底（0 是合法值，所以不能写成 `|| 兜底`）。 */
function numOr(value, fallback) {
	if (value === null || value === undefined || value === "") return fallback
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 日期键（T+1 判定用）。刻意用 UTC 而不是本地时区：A 股交易时段（09:30–15:00 北京 = 01:30–07:00 UTC）
 * 落在同一个 UTC 日内，结论与本地日期一致；而 UTC 不随机器时区 / 夏令时漂移，重放与测试都可复现。
 */
function dayKey(ts) {
	const value = Number(ts)
	if (!Number.isFinite(value)) return ""
	return new Date(value).toISOString().slice(0, 10)
}

/** T+1 只对 A 股（sh / sz）生效；美股 / 港股当日买入即可卖（docs/09 §4.4 市场规则表）。 */
function isT1Market(symbol) {
	const parsed = parseSymbol(symbol)
	return parsed ? parsed.market === "sh" || parsed.market === "sz" : false
}

/**
 * 三张币种表收口：**永远**含 CNY / USD / HKD 三个键。
 * 缺键补 0 而不是留 undefined —— undefined 一旦参与算术就是 NaN，而 NaN 会顺着市值 →
 * NAV → 收益率一路污染到面板，且很难看出是哪一步开始的。
 *
 * input 既可能是数字（记到 base），也可能是 §2 的币种表。
 */
function cashTable(input, base) {
	const table = { CNY: 0, USD: 0, HKD: 0 }
	if (input && typeof input === "object") {
		for (const ccy of CURRENCIES) table[ccy] = round4(num(input[ccy]))
		return table
	}
	table[normalizeCurrency(base)] = round4(num(input))
	return table
}

/** 深拷贝持仓表：新 account 要能安全改 qty / avgCost，不能与旧 account 共享引用。 */
function cloneHoldings(input) {
	const source = input && typeof input === "object" ? input : {}
	const out = {}
	for (const symbol of Object.keys(source)) {
		const holding = source[symbol]
		if (!holding || typeof holding !== "object") continue
		out[symbol] = { ...holding }
	}
	return out
}

/**
 * 深拷账户（一条记录的「未改动版」）。持仓逐条浅拷 + 三张币种表逐键重建，
 * 保证 applyTrade / applyCashFlow 拿到的是自己的副本，改完不会顺手改到调用方的 account。
 */
function cloneAccount(account) {
	const source = account && typeof account === "object" ? account : {}
	const base = normalizeCurrency(source.base)
	return {
		...source,
		base,
		startedAt: numOr(source.startedAt, Date.now()),
		initialCash: cashTable(source.initialCash, base),
		cash: cashTable(source.cash, base),
		realized: cashTable(source.realized, base),
		netDeposit: cashTable(source.netDeposit, base),
		holdings: cloneHoldings(source.holdings),
	}
}

/**
 * 开户 / 重置账户（docs/09 §2 account 段）。
 * initialCash 既是「本金」也是「初始现金」与「初始净入金」：pnl 要从本金开始算，
 * 所以三者一开始必须相等，之后只有出入金能同时改 cash 与 netDeposit（initialCash 永不再变）。
 *
 * @param {{ base?: string, initialCash?: number|object, now?: number }} [options]
 */
function createAccount(options = {}) {
	const base = normalizeCurrency(options.base)
	const startedAt = numOr(options.now, Date.now())
	const initialCash = cashTable(options.initialCash === undefined || options.initialCash === null ? 200000 : options.initialCash, base)
	return {
		base,
		startedAt,
		initialCash: { ...initialCash },
		cash: { ...initialCash },
		realized: { CNY: 0, USD: 0, HKD: 0 },
		netDeposit: { ...initialCash },
		holdings: {},
	}
}

/**
 * 吃一条 trade 记录，产出**新账户**（不改入参、不碰账本，账本由 ledger 管）。
 *
 * @param {object} account 当前账户（state.account）
 * @param {object} record lib/ledger.js 补全后的 Trade 记录
 * @returns {object} 新账户
 */
function applyTrade(account, record) {
	const next = cloneAccount(account)
	const source = record && typeof record === "object" ? record : {}
	const symbol = typeof source.symbol === "string" ? source.symbol : ""
	if (!symbol) return next // 残缺记录不改账户，交给 verifyChain 去报
	const side = source.side === "sell" ? "sell" : "buy"
	const ccy = normalizeCurrency(source.currency || currencyOf(symbol) || next.base)
	const qty = round4(Math.abs(num(source.qty)))
	if (qty === 0) return next
	const price = num(source.price)
	const gross = source.gross === undefined || source.gross === null ? round4(qty * price) : round4(num(source.gross))
	const feeTotal = round4(num(source.fee?.total))
	const ts = numOr(source.ts, Date.now())
	// 现金优先用撮合层算好的 cashDelta（含费用方向）；缺了就按 docs/09 §4.4 兜一份
	const cashDelta =
		source.cashDelta === undefined || source.cashDelta === null
			? round4(side === "buy" ? -(gross + feeTotal) : gross - feeTotal)
			: round4(num(source.cashDelta))
	next.cash[ccy] = round4(next.cash[ccy] + cashDelta)
	const existing = next.holdings[symbol]
	const prevQty = existing ? num(existing.qty) : 0
	const prevAvg = existing ? num(existing.avgCost) : 0
	const day = dayKey(ts)
	const t1 = isT1Market(symbol)
	if (side === "buy") {
		const totalQty = round4(prevQty + qty)
		// 均价不含费用：费用已经进了 cashDelta，再摊进成本就是重复计算（口径见文件头）
		const avgCost = totalQty > 0 ? round4((prevAvg * prevQty + gross) / totalQty) : 0
		// T+1 锁定按「哪天买的」记：lockedOn 过期即自动解锁，不需要定时任务来清
		const lockedQty = !t1 ? 0 : existing && existing.lockedOn === day ? round4(num(existing.lockedQty) + qty) : qty
		next.holdings[symbol] = {
			symbol,
			qty: totalQty,
			avgCost,
			lockedQty,
			lockedOn: t1 ? day : null,
			openedAt: numOr(existing?.openedAt, ts),
			lastTradeAt: ts,
		}
		return next
	}
	// 卖出：不动 avgCost，只把「卖出净额 - 成本 - 费用」累进 realized
	if (prevQty <= 0) {
		// 账本里出现无持仓的卖出（正常链路由撮合层拦住）。这里不抛，只把净额记成已实现，
		// 让重放结果与「记录里写的事实」一致，而不是让整条重放挂掉
		next.realized[ccy] = round4(next.realized[ccy] + (gross - feeTotal))
		return next
	}
	const soldQty = Math.min(qty, prevQty)
	next.realized[ccy] = round4(next.realized[ccy] + round4(gross - prevAvg * soldQty - feeTotal))
	const leftQty = round4(prevQty - soldQty)
	if (leftQty <= 0) {
		delete next.holdings[symbol] // 清仓删除持仓（docs/09 §5 末段）
	} else {
		const lockedQty = !t1 ? 0 : round4(Math.min(num(existing.lockedQty), leftQty))
		next.holdings[symbol] = { ...existing, qty: leftQty, lockedQty, lastTradeAt: ts }
	}
	return next
}

/**
 * 吃一条 cashflow 记录，产出新账户。
 * 只动 cash 与 netDeposit，realized 一个数都不许改 —— 出入金不是盈利，动了它
 * 「pnl 不跳变」这条验收判据（docs/09 §10 判据 2）立刻破功。
 */
function applyCashFlow(account, record) {
	const next = cloneAccount(account)
	const source = record && typeof record === "object" ? record : {}
	const ccy = normalizeCurrency(source.ccy || next.base)
	const amount = round4(Math.abs(num(source.amount)))
	if (amount === 0) return next
	const sign = source.type === "withdraw" ? -1 : 1
	next.cash[ccy] = round4(next.cash[ccy] + sign * amount)
	next.netDeposit[ccy] = round4(next.netDeposit[ccy] + sign * amount)
	return next
}

/**
 * A 股可卖数量（T+1）。非 A 股直接返回全部持仓。
 * 语义：lockedOn 是「哪一天买入的」，只有 lockedOn 与 now 同一天才扣掉锁定部分；
 * 隔天（甚至隔一个周末）自动全解锁，不需要额外状态。
 */
function sellableQty(account, symbol, now = Date.now()) {
	const holding = account?.holdings?.[symbol]
	if (!holding) return 0
	const qty = num(holding.qty)
	const lockedQty = num(holding.lockedQty)
	if (lockedQty <= 0 || !isT1Market(symbol)) return qty
	if (holding.lockedOn !== dayKey(now)) return qty
	return round4(Math.max(0, qty - lockedQty))
}

/**
 * 行情收口：接受「行情数组 / symbol→quote 的对象 / 单条行情 / null」。
 * 三种形态都吃，是因为路由层有时手上是 chain 的快照数组、有时是缓存 Map 化的对象，
 * 让它自己转一次比让调用方到处转更不容易漏。
 */
function quoteIndex(quotes) {
	const index = new Map()
	if (Array.isArray(quotes)) {
		for (const quote of quotes) if (quote && typeof quote === "object" && typeof quote.symbol === "string") index.set(quote.symbol, quote)
		return index
	}
	if (quotes && typeof quotes === "object") {
		if (typeof quotes.symbol === "string" && "price" in quotes) {
			index.set(quotes.symbol, quotes)
			return index
		}
		for (const [symbol, quote] of Object.entries(quotes)) {
			if (quote && typeof quote === "object") index.set(symbol, quote)
		}
	}
	return index
}

/**
 * 持仓明细（docs/09 §5）。按 base 市值降序，面板直接照数组画就行。
 *
 * **price 为 null / 缺失（源全挂、停牌）时按 avgCost 兜底并标 stale:true**：
 * 市值宁可「冻结在成本」，也不要因为一次行情失败显示成 0 —— 那会让净值假跳水、
 * 还会让 AI（M3）看到假亏损去做决策。
 *
 * @returns {Array<object>} [{ symbol, qty, avgCost, price, cost, marketValue, unrealized,
 *                              unrealizedPct, currency, marketValueBase, stale,
 *                              lockedQty, lockedOn }]
 */
function positions(account, quotes, fx, base) {
	const source = account && typeof account === "object" ? account : {}
	const baseCcy = normalizeCurrency(base ?? source.base)
	const holdings = source.holdings && typeof source.holdings === "object" ? source.holdings : {}
	const index = quoteIndex(quotes)
	const list = []
	for (const symbol of Object.keys(holdings)) {
		const holding = holdings[symbol]
		if (!holding || typeof holding !== "object") continue
		const qty = num(holding.qty)
		if (qty === 0) continue
		const avgCost = round4(num(holding.avgCost))
		const quote = index.get(symbol) ?? null
		const quoted = quote && quote.price !== null && quote.price !== undefined ? Number(quote.price) : NaN
		const stale = !Number.isFinite(quoted)
		const price = stale ? avgCost : round4(quoted)
		const currency = normalizeCurrency(quote?.currency || currencyOf(symbol) || baseCcy)
		const cost = round4(qty * avgCost)
		const marketValue = round4(qty * price)
		const unrealized = round4(marketValue - cost)
		list.push({
			symbol,
			qty,
			avgCost,
			price,
			cost,
			marketValue,
			unrealized,
			unrealizedPct: cost === 0 ? 0 : round4(unrealized / cost),
			currency,
			marketValueBase: round4(toBase(marketValue, currency, baseCcy, fx)),
			stale,
			// 附加字段（契约之外但面板要用）：A 股 T+1 后 lockedQty 仍有值，可卖数要现算
			lockedQty: num(holding.lockedQty),
			lockedOn: typeof holding.lockedOn === "string" ? holding.lockedOn : null,
		})
	}
	return list.sort((a, b) => b.marketValueBase - a.marketValueBase)
}

/**
 * 当前净值：现金（折 base）+ 持仓市值（折 base）。
 * byCurrency 给面板画「三币种分别有多少」，币种键固定三档便于前端无脑遍历。
 *
 * @returns {{ nav: number, cashBase: number, marketValueBase: number,
 *             byCurrency: Record<string, {cash: number, marketValue: number}> }}
 */
function nav(account, quotes, fx, base) {
	const source = account && typeof account === "object" ? account : {}
	const baseCcy = normalizeCurrency(base ?? source.base)
	const cash = cashTable(source.cash, baseCcy)
	const list = positions(source, quotes, fx, baseCcy)
	const byCurrency = {}
	for (const ccy of CURRENCIES) {
		const marketValue = round4(list.filter((item) => item.currency === ccy).reduce((sum, item) => sum + item.marketValue, 0))
		byCurrency[ccy] = { cash: round4(cash[ccy]), marketValue }
	}
	const cashBase = round4(CURRENCIES.reduce((sum, ccy) => sum + toBase(cash[ccy], ccy, baseCcy, fx), 0))
	const marketValueBase = round4(list.reduce((sum, item) => sum + item.marketValueBase, 0))
	return { nav: round4(cashBase + marketValueBase), cashBase, marketValueBase, byCurrency }
}

/**
 * 六个数（docs/09 §5）：initialCapital / netDeposit / currentValue / pnl / pnlPct / twr，全部 base 计。
 *
 * pnlPct 是**简单口径** pnl / netDeposit（面板主显示，用户直觉对得上「我投了多少、赚了多少」）；
 * twr 是**时间加权口径**（剔除出入金，M5 画曲线用）。两者可能差很远，这不是 bug：
 * 中途大额入金会稀释 pnlPct，而 twr 只看「每一段钱生钱的效率」。
 *
 * navInfo 允许传数字或 nav() 的返回对象，路由层不必为两种形态写分支。
 *
 * @param {{ account: object, navInfo?: object|number, fx?: object, base?: string,
 *           history?: Array<{ts: number, nav: number}>,
 *           flows?: Array<{ts: number, amount: number, ccy?: string, type?: string}> }} options
 * @returns {{ initialCapital: number, netDeposit: number, currentValue: number,
 *             pnl: number, pnlPct: number, twr: number }}
 */
function pnlSummary(options = {}) {
	const account = options.account && typeof options.account === "object" ? options.account : {}
	const base = normalizeCurrency(options.base ?? account.base)
	const fx = options.fx
	const initialCapital = round4(
		CURRENCIES.reduce((sum, ccy) => sum + toBase(num(account.initialCash?.[ccy]), ccy, base, fx), 0),
	)
	const netDeposit = round4(CURRENCIES.reduce((sum, ccy) => sum + toBase(num(account.netDeposit?.[ccy]), ccy, base, fx), 0))
	const currentValue = round4(typeof options.navInfo === "number" ? options.navInfo : num(options.navInfo?.nav))
	const pnl = round4(currentValue - netDeposit)
	// 净入金为 0（还没进过钱）时不除零，百分比给 0；显示层据此写「—」
	const pnlPct = netDeposit === 0 ? 0 : round4(pnl / netDeposit)
	const twr = round4(computeTwr(options.history, options.flows, { base, fx }))
	return { initialCapital, netDeposit, currentValue, pnl, pnlPct, twr }
}

/**
 * 时间加权收益率（docs/09 §6）。返回**比例**不是百分数（0.5 = 50%），与 pnlPct 同单位。
 *
 * 公式（契约原文）：r_i = (V_i - V_{i-1} - CF_i) / (V_{i-1} + CF_i)，TWR = Π(1 + r_i) - 1。
 * 端点取「每个估值点 ∪ 每笔出入金时间点」的并集（§6 字面口径）：出入金那一拍的 V 用最近一个
 * 估值点顺延（carry forward），CF_i 是落在 (t_{i-1}, t_i] 内的净入金（折 base，出金为负）。
 * 这样「入金把净值顶上去」会被 r_i 里的 -CF_i 与分母的 +CF_i 同时抵消，不会被算成涨幅 ——
 * §6 的两组判据（10 万 → 入金 10 万 → 20 万 得 0%；10 万 → 15 万 → 入金 15 万 得 50%）就是这么过的。
 *
 * 边界：估值点少于 2 个 → 0；分母近似 0 的区间跳过（不出 Infinity）；
 * 首个有效端点之前没有估值可比，期间的出入金不计入（硬编一个会让结果更假）。
 *
 * @param {Array<{ts: number, nav: number}>} history 升序估值点
 * @param {Array<{ts: number, amount: number, ccy?: string, type?: string}>} flows 出入金
 * @param {{ base?: string, fx?: object }} [options]
 * @returns {number} TWR 比例（0.5 = 50%）
 */
function computeTwr(history, flows, options = {}) {
	const base = normalizeCurrency(options.base)
	const fx = options.fx
	const points = (Array.isArray(history) ? history : [])
		.map((point) => ({ ts: Number(point?.ts), nav: Number(point?.nav) }))
		.filter((point) => Number.isFinite(point.ts) && Number.isFinite(point.nav))
		.sort((a, b) => a.ts - b.ts)
	if (points.length < 2) return 0
	const cashFlows = (Array.isArray(flows) ? flows : [])
		.map((flow) => ({
			ts: Number(flow?.ts),
			// 方向由 type 决定：deposit 流入（+），withdraw 流出（-）；amount 契约上恒为正
			amountBase: toBase(Number(flow?.amount), flow?.ccy, base, fx) * (flow?.type === "withdraw" ? -1 : 1),
		}))
		.filter((flow) => Number.isFinite(flow.ts) && Number.isFinite(flow.amountBase))
	const stamps = Array.from(new Set([...points.map((point) => point.ts), ...cashFlows.map((flow) => flow.ts)])).sort((a, b) => a - b)
	let growth = 1
	let prevNav = null
	let prevTs = null
	let pointIndex = 0
	for (const stamp of stamps) {
		// 顺延最近一个已发生的估值点（跨到下一个估值点之前，V 保持不变）
		while (pointIndex + 1 < points.length && points[pointIndex + 1].ts <= stamp) pointIndex += 1
		if (points[pointIndex].ts > stamp) continue // 首个估值点之前，没有基准可比
		const value = points[pointIndex].nav
		const inflow = cashFlows.filter((flow) => (prevTs === null || flow.ts > prevTs) && flow.ts <= stamp).reduce((sum, flow) => sum + flow.amountBase, 0)
		if (prevNav === null) {
			prevNav = value
			prevTs = stamp
			continue
		}
		const denominator = prevNav + inflow
		if (Math.abs(denominator) >= TWR_EPS) growth *= 1 + (value - prevNav - inflow) / denominator
		prevNav = value
		prevTs = stamp
	}
	return round4(growth - 1)
}

/**
 * 从账本重放出账户（docs/09 §3.4）。结果必须与「逐条 applyTrade / applyCashFlow」bit 级一致，
 * 这是 M2 的验收判据（§10 判据 5），也是「账本说的是真的」唯一证明。
 *
 * startedAt 反推不出来（本金是哪一刻打的，账本里没有单独一条记录），所以调用方要给 now：
 * 想跟 state.account deepEqual，就传 account.startedAt；不给则用首条记录的时间。
 *
 * @param {object} ledger lib/ledger.js 的账本
 * @param {{ base?: string, initialCash?: number|object, now?: number }} [options]
 * @returns {object} 重放出来的账户
 */
function replay(ledger, options = {}) {
	const records = allRecords(ledger)
	const startedAt = numOr(options.now, records.length ? num(records[0].ts) : Date.now())
	let account = createAccount({ base: options.base, initialCash: options.initialCash, now: startedAt })
	for (const record of records) {
		account = record?.kind === "cashflow" ? applyCashFlow(account, record) : applyTrade(account, record)
	}
	return account
}

/**
 * 模拟盘自动换汇 · 撮合前（ADR-014，M2 起 index.js 里长出来的，M5 回测要复用同一份口径所以搬到这里）。
 *
 * currencyMode = "single" 时账户只有一池本位币，买外股时先按汇率「预支」目标币种现金，
 * 让撮合的现金检查看到的是「换得动多少钱」，而不是「这个币种一分都没有」。
 * 只影响这次撮合的入参，不改真实账户（真正的扣汇在 settleConversion）。
 *
 * @param {{account: object, ccy: string, fx?: object}} input
 * @returns {object} 新账户（够不够钱由撮合判，这里只做「看得见」
 */
function withConvertibleCash(input) {
	const args = input && typeof input === "object" ? input : {}
	const account = args.account && typeof args.account === "object" ? args.account : {}
	const ccy = normalizeCurrency(args.ccy ?? account.base)
	const base = normalizeCurrency(account.base)
	const cash = account.cash && typeof account.cash === "object" ? account.cash : {}
	const baseCash = num(cash[base])
	const rate = fxRate(ccy, base, args.fx)
	const convertible = rate > 0 ? baseCash / rate : 0
	return { ...account, cash: { ...cash, [ccy]: round4(num(cash[ccy]) + convertible) } }
}

/**
 * 模拟盘自动换汇 · 成交后（ADR-014）：把实际花掉的 spending（目标币种）从本位币现金里折出去。
 *
 * applyTrade 已经按目标币种记过账（卖出是加、买入是减），这里做的是第二步：
 * 把「预支」的那部分补回目标币种、同时从 base 扣掉等值金额 —— 精确到分，不留浮点零头。
 * 买入与卖出都要换（买入把 base 换成外币，卖出把外币换回 base）。
 *
 * @param {{account: object, ccy: string, spending: number, fx?: object}} input
 *        spending 为正表示「该币种净流出多少」（即买入成交额 + 费用）
 * @returns {object} 新账户
 */
function settleConversion(input) {
	const args = input && typeof input === "object" ? input : {}
	const account = args.account && typeof args.account === "object" ? args.account : {}
	const ccy = normalizeCurrency(args.ccy ?? account.base)
	const base = normalizeCurrency(account.base)
	if (ccy === base) return account
	const spending = round4(num(args.spending))
	if (!spending) return account
	const costBase = round4(spending * fxRate(ccy, base, args.fx))
	const cash = { ...(account.cash && typeof account.cash === "object" ? account.cash : {}) }
	cash[ccy] = round4(num(cash[ccy]) + spending)
	cash[base] = round4(num(cash[base]) - costBase)
	return { ...account, cash }
}

export {
	applyCashFlow,
	applyTrade,
	computeTwr,
	createAccount,
	nav,
	pnlSummary,
	positions,
	replay,
	sellableQty,
	settleConversion,
	withConvertibleCash,
}
