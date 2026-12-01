/**
 * intent（下单意图）的 schema 校验 + 确定性护栏（M3）
 *
 * 为什么单独一层：LLM 只许产出 intent，**撮合记账一行都不碰**（ADR-003 / docs/01 §9）。
 * 所以「模型说要买什么」到「真的能下单」之间必须隔一层纯函数，把不合规的意图拦掉或裁剪；
 * 预设策略走同一个入口，两条路径出来的东西一模一样，撮合/账本/UI 全部复用。
 *
 * 这一层只做数学与形状判断，不碰网络、不碰磁盘、不读时间（时间由调用方给）。
 */

import { toBase } from "./fx.js"
import { lotSizeOf } from "./matching.js"
import { currencyOf, normalizeSymbol } from "./symbols.js"

/**
 * 护栏拒收码（docs/12 §3）。键是稳定机器码，值是给用户看的中文兜底提示。
 * 码不能换：面板、测试、决策记录都认码。
 */
const DROP_CODES = Object.freeze({
	"bad-intent": "意图不完整：缺代码 / 方向 / 数量或金额",
	"not-watched": "不在自选里，跳过",
	"short-not-allowed": "没有这么多持仓，也不许卖空",
	duplicate: "同一只票重复下单，只留第一条",
	"too-many-orders": "单轮委托数超过上限，后面的丢掉",
	"position-cap": "单只仓位到顶，这单买不进",
	"insufficient-cash": "现金不够，这单调小或跳过",
	"too-small": "金额太小，连一手都凑不齐",
})

/** 裁剪后小于这个数（本位币）就别下单了：连一手零股都凑不齐，只会换来一堆拒单。 */
const MIN_NOTIONAL_BASE = 200

/**
 * 同一轮里卖出的钱能供后面的买单用（见 applyGuardrails 的 sell 分支）。
 * 按 99.5% 折 —— 给佣金 / 印花税 / 滑点留点余量：宁可买少一点，也别让撮合层去拒单。
 */
const SELL_PROCEEDS_HAIRCUT = 0.995

/** 单条 reason 的长度上限（与账本 Trade.reason 一致，别把整段模型输出塞进账本）。 */
const MAX_REASON = 120

function numberOrNull(value) {
	if (value === null || value === undefined || value === "") return null
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : null
}

function round2(value) {
	return Math.round(Number(value) * 100) / 100
}

/**
 * 把任意形状的 intent 收成规范形态。
 * @returns {{ok: true, intent: object} | {ok: false, code: string, detail: string}}
 */
function normalizeIntent(raw) {
	if (!raw || typeof raw !== "object") return { ok: false, code: "bad-intent", detail: "不是对象" }
	// 用 normalizeSymbol（会补零、转大写、吃后缀写法），别用 parseSymbol（那只是校验，不做归一）
	const parsed = typeof raw.symbol === "string" ? normalizeSymbol(raw.symbol) : null
	if (!parsed?.ok) return { ok: false, code: "bad-intent", detail: "认不出代码 " + String(raw.symbol ?? "") }
	const symbol = parsed.symbol
	const side = raw.side === "sell" ? "sell" : raw.side === "buy" ? "buy" : null
	if (!side) return { ok: false, code: "bad-intent", detail: "方向只能是 buy / sell" }

	const qty = numberOrNull(raw.qty)
	const notional = numberOrNull(raw.notional)
	if ((qty === null || qty <= 0) && (notional === null || notional <= 0)) {
		return { ok: false, code: "bad-intent", detail: "qty 与 notional 至少要给一个正数" }
	}
	const type = raw.type === "limit" ? "limit" : "market"
	const limitPrice = type === "limit" ? numberOrNull(raw.limitPrice) : null
	if (type === "limit" && (limitPrice === null || limitPrice <= 0)) {
		return { ok: false, code: "bad-intent", detail: "限价单必须带正数 limitPrice" }
	}
	const reason = typeof raw.reason === "string" ? raw.reason.slice(0, MAX_REASON) : ""
	// qty 优先（与撮合契约一致：两个都给就只看 qty），所以给了 qty 就把 notional 清掉
	return {
		ok: true,
		intent: {
			symbol,
			side,
			qty: qty !== null && qty > 0 ? qty : null,
			notional: qty !== null && qty > 0 ? null : notional,
			type,
			limitPrice,
			reason,
			strategyId: typeof raw.strategyId === "string" ? raw.strategyId.slice(0, 40) : "",
		},
	}
}

/** 行情索引：允许传数组或 {symbol: quote} 对象。 */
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

/** 某只票当前的持仓市值（本位币）。没行情就按成本价估，与面板口径一致。 */
function positionValueBase({ account, symbol, quote, fx, base }) {
	const holding = account?.holdings?.[symbol]
	const qty = numberOrNull(holding?.qty) ?? 0
	if (qty <= 0) return 0
	const price = numberOrNull(quote?.price) ?? numberOrNull(holding?.avgCost) ?? 0
	if (price <= 0) return 0
	const ccy = quote?.currency ?? currencyOf(symbol) ?? base
	return toBase(qty * price, ccy, base, fx)
}

/**
 * 确定性护栏：把一批 intent 收成「可以真的去撮合」的清单。
 *
 * 顺序即优先级（与撮合「先怪委托、再怪市场、最后怪账户」保持一致）：
 *   形状 → 自选 → 卖空 → 去重 → 数量上限 → 单只仓位上限 → 现金。
 *
 * 卖出不受「数量上限 / 仓位上限 / 现金」约束（卖不花钱），但**卖出所得会折成本位币充进 cashLeft**，
 * 这样「同一轮先卖超配、再买低配」的再平衡才算得过来（M4 收尾，docs/16 §三）。
 *
 * 仓位与现金是**顺序**算的：一条被裁剪后剩下的钱/额度要算进下一条，否则 5 条各买 30%
 * 就会一起过闸（每一条单独看都合规），最后靠撮合拒单兜底，用户看到的是一堆 insufficient-cash。
 *
 * @param {object} input
 * @param {any[]} input.intents 原始意图（LLM 或预设策略产出）
 * @param {object} input.config 插件配置（只用 maxOrdersPerRound / maxPositionPct / allowShort）
 * @param {string[]} input.watchlist 自选股 symbol 列表
 * @param {any} input.quotes 行情（数组或 {symbol: quote} 对象）
 * @param {object} input.account state.account
 * @param {object} input.fx 汇率表
 * @param {string} input.base 本位币
 * @param {number} input.nav 当前净值（本位币），算仓位上限用
 * @returns {{intents: object[], dropped: Array<{index: number, code: string, message: string, symbol?: string, detail?: string}>}}
 */
function applyGuardrails(input) {
	const args = input && typeof input === "object" ? input : {}
	const config = args.config && typeof args.config === "object" ? args.config : {}
	const account = args.account && typeof args.account === "object" ? args.account : {}
	const fx = args.fx
	const base = typeof args.base === "string" ? args.base : "CNY"
	const nav = numberOrNull(args.nav) ?? 0
	const watch = new Set(Array.isArray(args.watchlist) ? args.watchlist : [])
	const quotes = quoteIndex(args.quotes)
	const rawList = Array.isArray(args.intents) ? args.intents : []
	const maxOrders = Math.max(1, Math.min(50, numberOrNull(config.maxOrdersPerRound) ?? 5))
	const maxPositionPct = Math.max(1, Math.min(100, numberOrNull(config.maxPositionPct) ?? 30))

	const dropped = []
	const seen = new Set()
	const accepted = []
	let cashLeft = Math.max(0, numberOrNull(account?.cash?.[base]) ?? 0)
	// 已用仓位额度：每只票各自算（同一只的第二条要接着第一条占用的额度往下算）
	const usedPosition = new Map()

	const drop = (index, code, extra = {}) => {
		dropped.push({ index, code, message: DROP_CODES[code] ?? code, ...extra })
	}

	for (let index = 0; index < rawList.length; index += 1) {
		const normalized = normalizeIntent(rawList[index])
		if (!normalized.ok) {
			drop(index, normalized.code, { detail: normalized.detail })
			continue
		}
		const intent = normalized.intent
		if (!watch.has(intent.symbol)) {
			drop(index, "not-watched", { symbol: intent.symbol })
			continue
		}
		const key = intent.side + ":" + intent.symbol
		if (seen.has(key)) {
			drop(index, "duplicate", { symbol: intent.symbol })
			continue
		}
		const quote = quotes.get(intent.symbol) ?? null
		const ccy = quote?.currency ?? currencyOf(intent.symbol) ?? base

		// 卖出：先看有没有这么多持仓（allowShort 在 M2/M3 都不产生空头，见 docs/09 §0）
		if (intent.side === "sell") {
			const holding = numberOrNull(account?.holdings?.[intent.symbol]?.qty) ?? 0
			if (holding <= 0) {
				drop(index, "short-not-allowed", { symbol: intent.symbol })
				continue
			}
			const price = numberOrNull(quote?.price)
			if (intent.qty !== null) {
				if (intent.qty > holding) {
					// 裁剪到全部持仓：不卖空，但也不因为多写了一点就整单丢掉
					intent.qty = holding
					intent.notional = null
				}
			} else if (price && price > 0) {
				const wantQty = intent.notional / price
				if (wantQty > holding) intent.notional = round2(holding * price)
			}
			// 卖出回笼的钱充进本轮的可用现金：/decide 是**顺序**执行的，卖单排在前面时确实先回款，
			// 后面的买单才有钱补（再平衡策略靠这条才能「先减超配、再补低配」，docs/16）。
			// 卖单排在买单后面也安全：那时买单已经按旧现金算过了，只是保守一点，不会透支。
			if (price && price > 0) {
				const sellQty = intent.qty !== null ? intent.qty : Math.floor(intent.notional / price)
				if (sellQty > 0) cashLeft = round2(cashLeft + toBase(sellQty * price, ccy, base, fx) * SELL_PROCEEDS_HAIRCUT)
			}
			seen.add(key)
			accepted.push(intent)
			continue
		}

		// 买入：先折算成本位币的名义金额，再依次过「数量上限 / 单只仓位 / 现金」
		if (accepted.length >= maxOrders) {
			drop(index, "too-many-orders", { symbol: intent.symbol, max: maxOrders })
			continue
		}
		const price = numberOrNull(quote?.price)
		let notionalBaseCheck =
			intent.notional === null && intent.qty !== null && price && price > 0
				? toBase(intent.qty * price, ccy, base, fx)
				: toBase(intent.notional ?? 0, ccy, base, fx)

		// 单只仓位上限：现有持仓市值 + 这一单 ≤ maxPositionPct% × NAV
		if (nav > 0) {
			const already = usedPosition.get(intent.symbol) ?? positionValueBase({ account, symbol: intent.symbol, quote, fx, base })
			const room = round2((nav * maxPositionPct) / 100 - already)
			if (room <= 0) {
				drop(index, "position-cap", { symbol: intent.symbol, positionPct: maxPositionPct })
				continue
			}
			if (notionalBaseCheck > room) {
				if (intent.qty !== null) {
					if (!price || price <= 0) {
						drop(index, "bad-intent", { symbol: intent.symbol, detail: "没有行情，算不出能买几股" })
						continue
					}
					const maxQty = Math.floor(room / toBase(price, ccy, base, fx))
					if (maxQty <= 0) {
						drop(index, "position-cap", { symbol: intent.symbol, positionPct: maxPositionPct })
						continue
					}
					intent.qty = maxQty
				} else {
					const ratio = notionalBaseCheck > 0 ? room / notionalBaseCheck : 0
					intent.notional = round2((intent.notional ?? 0) * ratio)
				}
				notionalBaseCheck = Math.min(notionalBaseCheck, room)
			}
		}

		// 现金：顺序扣减，剩下的钱不够就调小；调小到连一手都凑不齐就丢掉
		if (notionalBaseCheck > cashLeft) {
			if (cashLeft < MIN_NOTIONAL_BASE) {
				drop(index, "insufficient-cash", { symbol: intent.symbol, cash: round2(cashLeft) })
				continue
			}
			const ratio = cashLeft / notionalBaseCheck
			if (intent.qty !== null) {
				if (!price || price <= 0) {
					drop(index, "bad-intent", { symbol: intent.symbol, detail: "没有行情，算不出能买几股" })
					continue
				}
				const affordable = Math.floor(cashLeft / toBase(price, ccy, base, fx))
				if (affordable <= 0) {
					drop(index, "insufficient-cash", { symbol: intent.symbol, cash: round2(cashLeft) })
					continue
				}
				intent.qty = affordable
			} else {
				intent.notional = round2((intent.notional ?? 0) * ratio)
			}
			notionalBaseCheck = round2(notionalBaseCheck * ratio)
		}

		if (notionalBaseCheck < MIN_NOTIONAL_BASE) {
			drop(index, "too-small", { symbol: intent.symbol, cash: round2(cashLeft) })
			continue
		}

		// 整手预检：5000 元买茅台这种「钱不够一手」的单，别留到撮合才拒 —— 面板上要能看出是金额问题
		const lot = lotSizeOf(intent.symbol)
		if (lot > 1 && price && price > 0) {
			const estQty = intent.qty !== null ? intent.qty : Math.floor((intent.notional ?? 0) / price)
			if (estQty < lot) {
				drop(index, "too-small", { symbol: intent.symbol, detail: "一手 " + lot + " 股，约 " + round2(lot * price) + " " + ccy })
				continue
			}
		}

		cashLeft = round2(cashLeft - notionalBaseCheck)
		usedPosition.set(intent.symbol, (usedPosition.get(intent.symbol) ?? positionValueBase({ account, symbol: intent.symbol, quote, fx, base })) + notionalBaseCheck)
		seen.add(key)
		accepted.push(intent)
	}

	return { intents: accepted, dropped }
}

export { DROP_CODES, MAX_REASON, MIN_NOTIONAL_BASE, applyGuardrails, normalizeIntent }
