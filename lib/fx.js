/**
 * 汇率换算（M2）
 *
 * ADR-013：M2 不接汇率源。出网白名单只有东财 / 腾讯 / 新浪三家行情源，加个汇率接口
 * 就要再开一个口子、再做一条降级链，而模拟盘对汇率精度没那么敏感。所以：
 *   - 内置静态表（1 单位外币 = X 人民币），用户可在设置里覆盖
 *   - 历史记录不回溯：Trade 里存当时的币种，NAV 一律用当前汇率现算
 * 这条取舍写在 docs/09 §7、docs/10「已知限制」。
 */

/** 支持的币种。与 lib/symbols.js 的 MARKETS[*].currency 对齐。 */
const CURRENCIES = ["CNY", "USD", "HKD"]

/** 默认汇率：1 单位该币种 = 多少 CNY。 */
const DEFAULT_FX = { CNY: 1, USD: 7.2, HKD: 0.92 }

/** 汇率夹取范围：防止用户手滑写成 9999 让净值飞天。 */
const MIN_RATE = 0.01
const MAX_RATE = 1000

/** 认不出币种就回 CNY（宁可算错一点，也不要 NaN 传染整条链路）。 */
function normalizeCurrency(ccy) {
	const code = typeof ccy === "string" ? ccy.trim().toUpperCase() : ""
	return CURRENCIES.includes(code) ? code : "CNY"
}

/**
 * 收口汇率表。缺的补默认值，非法值回落默认值，不抛异常。
 * @param {any} input 用户配置里的 fx
 * @returns {{ CNY: number, USD: number, HKD: number }}
 */
function normalizeFx(input) {
	const source = input && typeof input === "object" ? input : {}
	const fx = { CNY: 1 }
	for (const ccy of CURRENCIES) {
		if (ccy === "CNY") continue
		const parsed = Number(source[ccy])
		const fallback = DEFAULT_FX[ccy]
		fx[ccy] = Number.isFinite(parsed) && parsed >= MIN_RATE && parsed <= MAX_RATE ? parsed : fallback
	}
	return fx
}

/**
 * 一个单位 from 折成多少单位 to。
 * @returns {number} 汇率；认出不出币种时回 1
 */
function fxRate(from, to, fx) {
	const table = normalizeFx(fx)
	const a = normalizeCurrency(from)
	const b = normalizeCurrency(to)
	if (a === b) return 1
	const rate = table[a] / table[b]
	return Number.isFinite(rate) && rate > 0 ? rate : 1
}

/** 把 amount（from 币种）换成 to 币种。 */
function convert(amount, from, to, fx) {
	const value = Number(amount)
	if (!Number.isFinite(value)) return 0
	return value * fxRate(from, to, fx)
}

/** 把 amount（ccy 币种）换成 base 币种。 */
function toBase(amount, ccy, base, fx) {
	return convert(amount, ccy, base, fx)
}

export { CURRENCIES, DEFAULT_FX, convert, fxRate, normalizeCurrency, normalizeFx, toBase }
