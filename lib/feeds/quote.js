/**
 * 统一行情对象（M1）
 *
 * 三家源、三个市场最后必须收敛成同一个形状，否则 UI 要按源分支 ——
 * 那正是「字段顺序坑」的延伸（docs/02）。约定：
 *   - 缺失值一律 null，绝不用 0 顶替（0 会被当成真实的零价）
 *   - 价格字段不做四舍五入，交给 UI 按市场小数位格式化
 *   - change / changePct 缺了就由 price 与 prevClose 现算，两个源给的精度不一致时以算出来的为准
 */

import { MARKETS, parseSymbol } from "../symbols.js"

/** 保留 4 位小数，抹掉浮点尾巴（0.30000000000000004 这种）。 */
function round4(value) {
	return value === null ? null : Math.round(value * 10000) / 10000
}

/**
 * 造一个规范行情对象。
 * @param {object} input 至少给 symbol / source / price
 */
function makeQuote(input) {
	const parsed = parseSymbol(input.symbol)
	const market = parsed ? parsed.market : "us"
	const meta = MARKETS[market] ?? MARKETS.us
	const price = input.price ?? null
	const prevClose = input.prevClose ?? null
	// 两个源偶尔只给其中一项，缺的那项现算，避免 UI 出现「涨跌额 0 但涨跌幅 3%」
	const change = input.change ?? (price !== null && prevClose !== null ? round4(price - prevClose) : null)
	const changePct =
		input.changePct ?? (price !== null && prevClose !== null && prevClose !== 0 ? round4(((price - prevClose) / prevClose) * 100) : null)
	return {
		symbol: input.symbol,
		market,
		code: parsed ? parsed.code : String(input.symbol ?? ""),
		name: input.name || (parsed ? parsed.code : ""),
		price,
		prevClose,
		open: input.open ?? null,
		high: input.high ?? null,
		low: input.low ?? null,
		change,
		changePct,
		volume: input.volume ?? null,
		turnover: input.turnover ?? null,
		currency: meta.currency,
		digits: input.digits ?? meta.digits,
		source: input.source,
		sourceTime: input.sourceTime ?? null,
		asOf: input.asOf ?? Date.now(),
	}
}

/** 占位行情：所有源都没有、缓存也没有。价格 null，UI 显示「—」而不是 0。 */
function makeMissingQuote(symbol, asOf = Date.now()) {
	return makeQuote({ symbol, source: "none", name: "", price: null, asOf })
}

export { makeMissingQuote, makeQuote, round4 }
