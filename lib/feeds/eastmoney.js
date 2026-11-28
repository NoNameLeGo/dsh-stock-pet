/**
 * 东财 push2 行情源（主源，docs/04 ADR-006）
 *
 * 零 key、零特殊头、一次请求拿三市场（实测 2026-11-27）：
 *   GET https://push2.eastmoney.com/api/qt/ulist.np/get
 *       ?fltt=2&invt=2&fields=...&secids=105.NVDA,1.600519,0.000001,116.00700
 *
 * 字段（fltt=2 时已经是小数）：
 *   f2 现价 · f3 涨跌幅% · f4 涨跌额 · f5 成交量 · f6 成交额
 *   f12 代码 · f13 市场号 · f14 名称 · f15 最高 · f16 最低 · f17 今开 · f18 昨收
 *   f20 总市值 · f21 流通市值 · f1 小数位
 *
 * 美股市场号未知时一次带 105/106/107 三个候选：实测错的市场号只返回 null，
 * 不会返回别人的数据，所以这样做安全，命中后把交易所记进缓存（chain 负责存）。
 */

import { eastmoneySecids, marketFromSecid, parseSymbol } from "../symbols.js"
import { MAX_SYMBOLS_PER_REQUEST, fetchJson, num } from "./common.js"
import { makeQuote } from "./quote.js"

const ID = "eastmoney"
const BASE_URL = "https://push2.eastmoney.com/api/qt/ulist.np/get"
const FIELDS = "f1,f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f20,f21"

/** 东财对 Referer 没硬要求，但带上更像正常访问（docs/02 反爬边界）。 */
const HEADERS = { accept: "application/json", referer: "https://quote.eastmoney.com/" }

/**
 * 纯解析：payload -> { quotes, exchanges }。给离线测试直接喂 fixture。
 * @param {any} payload ulist.np/get 的响应体
 * @param {number} [asOf]
 */
function parseEastmoney(payload, asOf = Date.now()) {
	const quotes = []
	const exchanges = new Map()
	const rows = payload?.data?.diff
	if (!Array.isArray(rows)) return { quotes, exchanges }
	for (const row of rows) {
		const market = marketFromSecid(row?.f13)
		const code = String(row?.f12 ?? "").trim()
		if (!market || !code) continue
		const symbol = market + ":" + code
		const parsed = parseSymbol(symbol)
		if (!parsed) continue
		if (market === "us") exchanges.set(parsed.code, Number(row.f13))
		quotes.push(
			makeQuote({
				symbol,
				source: ID,
				name: String(row?.f14 ?? "").trim(),
				price: num(row?.f2),
				prevClose: num(row?.f18),
				open: num(row?.f17),
				high: num(row?.f15),
				low: num(row?.f16),
				change: num(row?.f4),
				changePct: num(row?.f3),
				volume: num(row?.f5),
				turnover: num(row?.f6),
				digits: num(row?.f1) ?? undefined,
				asOf,
			}),
		)
	}
	return { quotes, exchanges }
}

/** 拼请求 URL（导出便于测试与排查）。 */
function buildUrl(symbols, usExchange) {
	const secids = []
	for (const symbol of symbols) {
		const parsed = parseSymbol(symbol)
		const known = parsed && parsed.market === "us" ? usExchange?.get(parsed.code) : null
		for (const secid of eastmoneySecids(symbol, known ?? null)) secids.push(secid)
	}
	const params = new URLSearchParams({ fltt: "2", invt: "2", fields: FIELDS, secids: secids.join(",") })
	return BASE_URL + "?" + params.toString()
}

/**
 * 抓一批行情。失败一律抛（由 chain 决定降级），不在这里吞。
 * @returns {Promise<{ quotes: any[], exchanges: Map<string, number> }>}
 */
async function fetchQuotes(symbols, options = {}) {
	if (!symbols.length) return { quotes: [], exchanges: new Map() }
	const batch = symbols.slice(0, MAX_SYMBOLS_PER_REQUEST)
	const payload = await fetchJson(buildUrl(batch, options.usExchange), { headers: HEADERS, timeoutMs: options.timeoutMs })
	return parseEastmoney(payload, Date.now())
}

export { ID, buildUrl, fetchQuotes, parseEastmoney }
