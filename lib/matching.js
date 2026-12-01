/**
 * 撮合引擎（M2）
 *
 * 「一笔意图 → 成交 or 拒单」，契约唯一来源 docs/09 §4。四个取舍写在最前面：
 *
 * 1. **拒单是返回值，不是异常**。AI 与手滑用户都会给出离谱委托（负数、没行情、超出持仓），
 *    抛异常会顺着 HTTP handler 炸到宿主（硬约束 6：绝不因为交易失败拖垮会话）。
 *    所以连 order 为 null 这种编程错误也翻译成 bad-order 返回，外面永远不需要 try/catch。
 * 2. **纯函数**。入参一律不写，成交结果全是新对象；账户演进交给 portfolio.js，
 *    撮合只回答「这一笔能不能成、成了长什么样」（docs/09 §1 的模块划分）。
 * 3. **三档 fillMode 的差异集中在下面这张检查顺序表里**，不散落到各个 if：
 *    simple 零费零滑点 + 允许小数股；semi 加费用/滑点/整手整数；real 再加 T+1、
 *    涨跌停、停牌、限价校验。想调某一档只改动对应的那一处 mode 判断。
 * 4. **金额统一 round4**（docs/09 §2）。账本里不留浮点尾巴，显示层再格式化成 2/3 位。
 *
 * 检查顺序（测试按它写，改动要同步改测试）：
 *   委托形状（bad-order / unknown-symbol） → 行情（no-quote） → 数量换算（too-small）
 *   → 数量形状（qty-not-integer / lot-size，仅 semi+real） → 停牌（real）
 *   → 限价盘口（limit-price-miss） → 涨跌停（real） → 份额（short-not-allowed /
 *   insufficient-qty / t1-locked） → 现金（insufficient-cash）
 * 先怪委托、再怪市场、最后怪账户：用户看到的第一条错误应该是「自己填错的那一项」。
 */

import { MARKETS, parseSymbol } from "./symbols.js"

/**
 * 拒单码表（docs/09 §4.2）。键是稳定机器码，值是默认中文提示（≤ 30 字）。
 * 提示语只是兜底：路由层可以按 code 换成更贴上下文的话，但**码不能换**（面板与测试都认码）。
 */
const REJECT_CODES = Object.freeze({
	"bad-order": "委托不完整：缺代码、方向或数量",
	"unknown-symbol": "认不出这个代码，先看自选怎么写",
	"no-quote": "这只票没行情，先别动它",
	"suspended": "停牌中，下不了单",
	"insufficient-cash": "现金不够，这单买不起",
	"insufficient-qty": "可卖份额不足",
	"short-not-allowed": "没这么多持仓，也不许卖空",
	"t1-locked": "A 股 T+1，今天买的明天才能卖",
	"lot-size": "数量得是整手（如 A 股 100 股）",
	"qty-not-integer": "数量要整数，别带小数",
	"limit-up": "已涨停，买不进",
	"limit-down": "已跌停，卖不出",
	"too-small": "金额太小，连一手都凑不齐",
	"limit-price-miss": "限价对不上盘口",
})

/** 撮合档位（docs/09 §4.3）。semi 是默认：多数人想要「有点像真的」，而不是完全随便。 */
const FILL_MODES = ["simple", "semi", "real"]
const DEFAULT_FILL_MODE = "semi"

/** A 股佣金率默认值（百分数，万 2.5）与最低佣金；两者都能被 config.fees 覆盖（§4.4）。 */
const A_COMMISSION_PCT = 0.025
const A_MIN_COMMISSION = 5

/**
 * 港股每手股数。行情源不提供这一列，只能内置：这里只写确定已知的（腾讯 00700 = 100 股），
 * 其余统一缺省 100。猜错的代价只是整手校验偶尔放过/拦错一笔，模拟盘可以接受；
 * 反过来「没在表里就拒单」会让大半港股下不了单，那才是真问题。
 */
const HK_LOT_SIZE = { "00700": 100 }
const HK_DEFAULT_LOT = 100

/**
 * 市场规则表（§4.4）。只放「撮合要用到」的几列，币种与时区从 lib/symbols.js 的 MARKETS
 * 派生 —— 那是行情与解析用的表，重复抄一份迟早两张表打架。
 *
 * 单位约定：stampTaxPct / transferPct 都是**百分数**（0.05 = 0.05%），与 config.fees 同口径，
 * 省掉「这里除 100、那里乘 100」这种最经典的事故。
 * A 股 stampTaxPct.sell 写成 null 表示「取 config.fees.stampTax」（用户可改的那一项）。
 */
const MARKET_RULES = Object.freeze({
	us: Object.freeze({
		lotSize: 1,
		t1: false,
		priceLimited: false,
		commissionKind: "per-share",
		commissionPerShare: 0.005,
		commissionPct: null,
		minCommission: 1,
		stampTaxPct: Object.freeze({ buy: 0, sell: 0 }),
		transferPct: 0,
	}),
	sh: Object.freeze({
		lotSize: 100,
		t1: true,
		priceLimited: true,
		commissionKind: "pct",
		commissionPerShare: 0,
		commissionPct: A_COMMISSION_PCT,
		minCommission: A_MIN_COMMISSION,
		stampTaxPct: Object.freeze({ buy: 0, sell: null }),
		transferPct: 0.001,
	}),
	sz: Object.freeze({
		lotSize: 100,
		t1: true,
		priceLimited: true,
		commissionKind: "pct",
		commissionPerShare: 0,
		commissionPct: A_COMMISSION_PCT,
		minCommission: A_MIN_COMMISSION,
		stampTaxPct: Object.freeze({ buy: 0, sell: null }),
		transferPct: 0.001,
	}),
	hk: Object.freeze({
		lotSize: HK_DEFAULT_LOT,
		t1: false,
		priceLimited: false,
		commissionKind: "pct",
		commissionPerShare: 0,
		commissionPct: 0.03,
		minCommission: 3,
		// 港股印花税是双边的（买卖都收 0.1%），这点和 A 股不一样，别照抄
		stampTaxPct: Object.freeze({ buy: 0.1, sell: 0.1 }),
		transferPct: 0,
	}),
})

/** 金额统一 4 位小数（docs/09 §2：钱不许留浮点尾巴）。局部实现，不借别人的内部函数。 */
function round4(value) {
	if (!Number.isFinite(value)) return 0
	return Math.round(value * 10000) / 10000
}

/** 比较用的极小量：0.1+0.2 这类浮点尾巴不该决定「钱够不够」。 */
const EPS = 1e-9

/** 数字宽松解析：数字或数字字符串都收，null / undefined / NaN / 空串都回 null。 */
function toNumber(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : null
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value)
		return Number.isFinite(parsed) ? parsed : null
	}
	return null
}

/** 拒单结果。detail 只给排查用（前端不展示），message 才是给人看的那句。 */
function reject(code, detail) {
	const result = { ok: false, reject: { code, message: REJECT_CODES[code] ?? code } }
	if (detail !== undefined) result.reject.detail = detail
	return result
}

/** 档位收口：认不出的档位按默认 semi 处理（与 config.js「能不废就不废」同一条原则）。 */
function normalizeMode(value) {
	return FILL_MODES.includes(value) ? value : DEFAULT_FILL_MODE
}

/**
 * 收口费用配置。缺项补 §4.4 的默认值，非法值也回落默认 ——
 * 撮合不该因为用户把 slippagePct 写成 "abc" 就拒掉所有单。
 */
function normalizeFees(input) {
	const source = input && typeof input === "object" ? input : {}
	const pick = (value, fallback) => {
		const parsed = toNumber(value)
		return parsed === null ? fallback : Math.max(0, parsed)
	}
	return {
		commissionPct: pick(source.commissionPct, A_COMMISSION_PCT),
		minCommission: pick(source.minCommission, A_MIN_COMMISSION),
		stampTax: pick(source.stampTax, 0.05),
		slippagePct: pick(source.slippagePct, 0.05),
	}
}

/**
 * 市场时区的本地日期字符串（YYYY-MM-DD），用来判 T+1 的「今天」。
 * 用 Intl 现算而不是引 tz 库：本插件零依赖（硬约束）；而 en-CA 的日期格式恰好就是
 * ISO 形状（2026-11-30），省掉手工拼月/日补零这类容易写错的小事。
 */
function localDate(now, timeZone) {
	try {
		return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now))
	} catch {
		// 时区表坏了也不许炸：退到 UTC 日期，宁可多锁一天也不要抛
		return new Date(now).toISOString().slice(0, 10)
	}
}

/**
 * A 股涨跌停幅度（§4.4）：创业板 300 / 科创板 688 为 ±20%，名字里带 ST 的 ±5%，其余 ±10%。
 * 判定顺序按契约字面：板块前缀优先、ST 次之 —— 创业板 ST 这类冲突情形走 20%。
 * name 是行情源的启发式字段，认不出就按 10% 兜底（宁可少拦一次，不要误拒所有单）。
 */
function priceLimitPct(code, name) {
	if (code.startsWith("300") || code.startsWith("688")) return 20
	if (typeof name === "string" && name.toUpperCase().includes("ST")) return 5
	return 10
}

/** A 股涨跌停价按 2 位小数（交易所口径），顺手抹掉 -0。 */
function roundCents(value) {
	return Math.round(value * 100) / 100 + 0
}

/** 持仓数量（没持仓就是 0，绝不让 undefined 参与算术）。 */
function holdingQty(account, symbol) {
	const holding = account && typeof account === "object" ? account.holdings?.[symbol] : null
	const qty = toNumber(holding && typeof holding === "object" ? holding.qty : null)
	return qty === null || qty < 0 ? 0 : qty
}

/**
 * 可卖数量 = 持仓 - 当日买入的锁定份额。
 * 锁定只在「市场有 T+1」且 lockedOn 正好是今天时成立；lockedOn 是旧日期就视为已解锁
 * （portfolio.js 不一定腾得出手清理 lockedQty，撮合这里现算最稳，也就不依赖它的写法）。
 */
function sellableQty(account, symbol, { t1, now, timeZone }) {
	const total = holdingQty(account, symbol)
	if (!t1) return total
	const holding = account && typeof account === "object" ? account.holdings?.[symbol] : null
	const locked = toNumber(holding && typeof holding === "object" ? holding.lockedQty : null) ?? 0
	if (locked <= 0) return total
	const today = localDate(now, timeZone)
	if (holding.lockedOn !== today) return total
	return Math.max(0, total - locked)
}

/**
 * 费用（§4.4 公式）。三个市场三种口径，不抽象成一张万能表：港股印花税双边、A 股只在卖出、
 * 美股按股数收佣金，硬抽象了反而要写更多分支，还容易把「百分数 vs 小数」搞混。
 */
function calcFee({ market, rules, fees, gross, qty, side }) {
	let commission
	if (rules.commissionKind === "per-share") {
		commission = Math.max(rules.minCommission, qty * rules.commissionPerShare)
	} else {
		// A 股的佣金率 / 最低佣金允许 config.fees 覆盖（§4.4 明说）；港股 0.03%/最低 3 是市场口径，不开放
		const isA = market === "sh" || market === "sz"
		const pct = isA ? fees.commissionPct : rules.commissionPct
		const min = isA ? fees.minCommission : rules.minCommission
		commission = Math.max(min, (gross * pct) / 100)
	}
	// 印花税：A 股 sell 侧是 null -> 取 config.fees.stampTax；港股双侧固定 0.1%；美股没有
	const stampPct = rules.stampTaxPct[side] ?? (side === "sell" ? fees.stampTax : 0)
	const stampTax = (gross * stampPct) / 100
	const transfer = (gross * rules.transferPct) / 100
	const result = {
		commission: round4(commission),
		stampTax: round4(stampTax),
		transfer: round4(transfer),
	}
	result.total = round4(result.commission + result.stampTax + result.transfer)
	return result
}

/**
 * 单笔意图 → 成交 or 拒单。
 *
 * @param {object} input
 * @param {{symbol: string, side: "buy"|"sell", qty?: number, notional?: number,
 *          type?: "market"|"limit", limitPrice?: number, reason?: string}} input.order 委托
 * @param {object} input.quote   M1 规范行情（lib/feeds/quote.js `makeQuote`），至少要有 price
 * @param {object} input.account state.account（只读 cash / holdings）
 * @param {object} input.config  插件配置（只用 fillMode / fees / allowShort）
 * @param {number} [input.now]   当前时间戳，判 T+1 用；缺省 Date.now()
 * @returns {{ok: true, fill: object} | {ok: false, reject: {code: string, message: string, detail?: any}}}
 */
function matchOrder(input) {
	const args = input && typeof input === "object" ? input : {}
	const now = toNumber(args.now) ?? Date.now()
	try {
		return runMatch(args, now)
	} catch (error) {
		// 兜底：正常路径走不到这里。留下来是因为「撮合绝不抛异常」是硬性契约 ——
		// 连 account 上挂个会抛的 getter 这种畸形入参，也不能炸掉宿主的请求链。
		return reject("bad-order", { reason: "internal-error", message: String((error && error.message) || error) })
	}
}

/** 真正的撮合流程，顺序即文件头的检查顺序表。 */
function runMatch(args, now) {
	const order = args.order
	const quote = args.quote && typeof args.quote === "object" ? args.quote : null
	const account = args.account && typeof args.account === "object" ? args.account : {}
	const config = args.config && typeof args.config === "object" ? args.config : {}
	const mode = normalizeMode(config.fillMode)
	const fees = normalizeFees(config.fees)
	const extras = { fillMode: mode }

	// ---- 一、委托形状：代码 / 方向 / 数量 ----
	if (!order || typeof order !== "object") return reject("bad-order", { field: "order" })
	const side = order.side
	if (side !== "buy" && side !== "sell") return reject("bad-order", { field: "side", side: order.side ?? null })

	const rawSymbol = order.symbol
	if (rawSymbol === undefined || rawSymbol === null || (typeof rawSymbol === "string" && rawSymbol.trim() === "")) {
		return reject("bad-order", { field: "symbol" })
	}
	const parsed = parseSymbol(typeof rawSymbol === "string" ? rawSymbol.trim() : rawSymbol)
	if (!parsed) return reject("unknown-symbol", { symbol: rawSymbol })
	// 一律用规范 id 当账本键：用户写成 "US:NVDA" 之类在解析这步就已经被挡住了，
	// 但拼回规范形态能省掉「空格/大小写不同的两个 key」这种阴间 bug
	const symbol = parsed.market + ":" + parsed.code

	const meta = MARKETS[parsed.market] ?? MARKETS.us
	const rules = MARKET_RULES[parsed.market] ?? MARKET_RULES.us
	const currency = meta.currency
	const timeZone = meta.timeZone
	const lotSize = parsed.market === "hk" ? (HK_LOT_SIZE[parsed.code] ?? HK_DEFAULT_LOT) : rules.lotSize
	extras.market = parsed.market
	extras.currency = currency
	extras.lotSize = lotSize

	const hasQty = order.qty !== undefined && order.qty !== null && order.qty !== ""
	const hasNotional = order.notional !== undefined && order.notional !== null && order.notional !== ""
	if (!hasQty && !hasNotional) return reject("bad-order", { field: "qty|notional" })
	const givenQty = hasQty ? toNumber(order.qty) : null
	const givenNotional = hasQty ? null : toNumber(order.notional)
	// qty 优先（§4.1）：两个都给了就只看 qty；给了 qty 但明显不合法就直接拒，不偷偷回落到 notional
	if (hasQty && (givenQty === null || givenQty <= 0)) return reject("bad-order", { field: "qty", qty: order.qty })
	if (!hasQty && (givenNotional === null || givenNotional <= 0)) return reject("bad-order", { field: "notional", notional: order.notional })

	// ---- 二、行情：price 为 null 说明源全挂或停牌，后面所有算式都没有意义 ----
	const refPrice = quote ? toNumber(quote.price) : null
	if (refPrice === null || refPrice <= 0) {
		return reject("no-quote", { symbol, price: quote ? (quote.price ?? null) : null })
	}

	// ---- 三、滑点与成交价（simple 档零滑点）----
	// 滑点夹到 0–50%：config 已经把 slippagePct 限到 5，但 config 可能是任意对象（测试/直调），
	// 夹一手才不会出现「卖出滑点 200% → 成交价负数」这种把账本写坏的情况
	const slipPct = mode === "simple" ? 0 : Math.min(Math.max(fees.slippagePct, 0), 50)
	const slip = slipPct / 100
	// 成交价按最坏方向算：买加价、卖减价（§4.4）。宁可低估收益，也不要事后加钱
	const rawPrice = side === "buy" ? refPrice * (1 + slip) : refPrice * (1 - slip)
	const price = round4(rawPrice)
	if (!(price > 0)) return reject("no-quote", { symbol, price: refPrice, reason: "slippage" })

	// ---- 四、数量：qty 直给 / notional 换算（§4.5）----
	let qty
	if (hasQty) {
		qty = givenQty
		extras.qtySource = "qty"
	} else if (mode === "simple") {
		// simple 允许小数股，所以不做 floor：§4.5 的整手对齐本来就是给 semi/real 的
		qty = round4(givenNotional / price)
		extras.requestedNotional = round4(givenNotional)
		extras.qtySource = "notional"
		if (!(qty > 0)) return reject("too-small", { notional: round4(givenNotional), price, lotSize })
	} else {
		// 先按最坏成交价估股数，再对齐整手：宁可少买一手，也不要因为多买的零头把现金打穿
		const raw = Math.floor(givenNotional / price)
		qty = Math.floor(raw / lotSize) * lotSize
		extras.requestedNotional = round4(givenNotional)
		extras.qtySource = "notional"
		if (qty <= 0) return reject("too-small", { notional: round4(givenNotional), price, lotSize })
	}

	const gross = round4(qty * price)
	const fee = mode === "simple"
		? { commission: 0, stampTax: 0, transfer: 0, total: 0 }
		: calcFee({ market: parsed.market, rules, fees, gross, qty, side })

	// ---- 五、数量形状：整数 / 整手（semi + real）----
	if (mode !== "simple") {
		if (!Number.isInteger(qty)) return reject("qty-not-integer", { qty })
		if (qty % lotSize !== 0) return reject("lot-size", { qty, lotSize, symbol })
	}

	// ---- 六、市场状态：停牌 / 限价盘口 / 涨跌停 ----
	if (mode === "real" && quote.suspended === true) return reject("suspended", { symbol })

	const type = order.type === "limit" ? "limit" : "market"
	extras.type = type
	if (type === "limit") {
		const limitPrice = toNumber(order.limitPrice)
		// 限价单没给限价 = 委托不完整。用 bad-order 而不是新造一个码，保持码表封闭
		if (limitPrice === null || limitPrice <= 0) return reject("bad-order", { field: "limitPrice", limitPrice: order.limitPrice ?? null })
		extras.limitPrice = limitPrice
		// 盘口只有行情价可用（M1 不存买卖五档），所以拿 refPrice 当对手价：
		// 买价低于现价挂不上，卖价高于现价也挂不上（§4.2 limit-price-miss）
		if (side === "buy" && limitPrice + EPS < refPrice) return reject("limit-price-miss", { side, limitPrice, refPrice })
		if (side === "sell" && limitPrice - EPS > refPrice) return reject("limit-price-miss", { side, limitPrice, refPrice })
		// 成交价仍按 refPrice ± 滑点算（§4.4 公式），限价只用来判「挂不挂得上」：
		// 让成交价优于限价会让账本出现「买得比限价还便宜」这种没法解释的数字
	}

	if (mode === "real" && rules.priceLimited) {
		const prevClose = toNumber(quote.prevClose)
		if (prevClose === null || prevClose <= 0) {
			// 契约允许跳过：没有昨收就算不出涨跌停价，硬拒会让所有缺 prevClose 的源都下不了单
			extras.note = "缺少昨收价，跳过涨跌停检查"
		} else {
			const pct = priceLimitPct(parsed.code, quote.name)
			const limitUp = roundCents(prevClose * (1 + pct / 100))
			const limitDown = roundCents(prevClose * (1 - pct / 100))
			extras.priceLimitPct = pct
			extras.limitUp = limitUp
			extras.limitDown = limitDown
			if (side === "buy" && refPrice >= limitUp - EPS) return reject("limit-up", { price: refPrice, limitUp, limitPct: pct })
			if (side === "sell" && refPrice <= limitDown + EPS) return reject("limit-down", { price: refPrice, limitDown, limitPct: pct })
		}
	}

	// ---- 七、份额（卖）/ 现金（买）----
	if (side === "sell") {
		const holding = holdingQty(account, symbol)
		if (qty > holding + EPS) {
			// 超出全部持仓就是「卖空」范畴：不允许时明确说 short-not-allowed
			if (config.allowShort !== true) return reject("short-not-allowed", { qty, holding, symbol })
			// allowShort 在 M2 只是留字段（docs/09 §0 不做卖空），置 true 也不产生空头持仓，
			// 所以仍然拒，但换成「可卖份额不足」这个更贴切的码，免得让人以为卖空成交了
			return reject("insufficient-qty", { qty, holding, sellable: 0, symbol, note: "allowShort 在 M2 不产生空头" })
		}
		// T+1 只在 real 档模拟（§4.3：semi 不含 T+1）。semi/simple 要能当天买当天卖，
		// 所以这里按档位决定是否扣锁定份额，否则半真实档会莫名其妙拒掉所有日内卖出
		const sellable = sellableQty(account, symbol, { t1: mode === "real" && rules.t1, now, timeZone })
		if (qty > sellable + EPS) {
			return reject("t1-locked", { qty, sellable, holding, lockedOn: account.holdings?.[symbol]?.lockedOn ?? null })
		}
	} else {
		const cash = toNumber(account.cash?.[currency]) ?? 0
		const need = round4(gross + fee.total)
		if (cash + EPS < need) return reject("insufficient-cash", { need, cash, currency, gross, fee: fee.total })
	}

	// ---- 八、成交 ----
	// 卖出滑点记负数（§3.1 "卖出为负向"）；simple 档是 0，别把 0 写成 -0
	const slipOut = slipPct === 0 ? 0 : side === "buy" ? slipPct : -slipPct
	const fill = {
		symbol,
		market: parsed.market,
		side,
		qty: round4(qty),
		refPrice,
		price,
		gross,
		currency,
		slipPct: slipOut,
		fee,
		cashDelta: round4(side === "buy" ? -(gross + fee.total) : gross - fee.total),
		// 名义金额按参考价算（不含滑点），方便和用户下单时说的「买一千块」对照；
		// 实际成交额看 gross，两者差的就是滑点
		notional: round4(qty * refPrice),
		extras,
	}
	return { ok: true, fill }
}

/**
 * 某只票的最小交易单位（股）：A 股 100、港股按映射表、美股 1。
 * 撮合内部本来就按这个算，M3 的护栏也要用同一份口径先筛一遍
 * （不然一条「5000 元买茅台」会一路走到撮合才被 too-small 拒，面板上看着像撮合有问题）。
 */
function lotSizeOf(symbol) {
	const parsed = parseSymbol(typeof symbol === "string" ? symbol : "")
	if (!parsed) return 1
	if (parsed.market === "hk") return HK_LOT_SIZE[parsed.code] ?? HK_DEFAULT_LOT
	return (MARKET_RULES[parsed.market] ?? MARKET_RULES.us).lotSize
}

export { MARKET_RULES, REJECT_CODES, lotSizeOf, matchOrder }
