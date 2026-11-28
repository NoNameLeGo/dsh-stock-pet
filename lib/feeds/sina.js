/**
 * 新浪行情源（第三档，docs/04 ADR-006）
 *
 *   GET https://hq.sinajs.cn/list=sh600519,gb_nvda,rt_hk00700
 *   var hq_str_sh600519="贵州茅台,1469.990,...";
 *
 * 三个坑（docs/02 实测）：
 *   1. **必带 Referer**，否则 403（防盗链）；
 *   2. 返回 GBK，要 TextDecoder("gb18030")；
 *   3. 三市场前缀完全不同，字段顺序也各自一套 —— 这份文件里写三个 parser，别合并。
 *
 * 字段：
 *   A 股   1 今开 · 2 昨收 · 3 现价 · 4 最高 · 5 最低 · 8 成交量(股) · 9 成交额(元) · 30 日期 · 31 时间
 *   美股   1 现价 · 2 涨跌幅% · 3 时间字符串 · 4 涨跌额 · 6 最高 · 7 最低 · 10 成交量 · 26 昨收
 *   港股   2 今开 · 3 昨收 · 4 最高 · 5 最低 · 6 现价 · 7 涨跌额 · 8 涨跌幅% · 11 成交额 · 12 成交量 · 17 日期 · 18 时间
 */

import { parseSymbol, sinaCode } from "../symbols.js"
import { MAX_SYMBOLS_PER_REQUEST, fetchText, num } from "./common.js"
import { makeQuote } from "./quote.js"

const ID = "sina"
const BASE_URL = "https://hq.sinajs.cn/list="
/** 没有 Referer 会被 403，这条不是可选项。 */
const HEADERS = { accept: "*/*", referer: "https://finance.sina.com.cn/" }

/** 新浪键名 -> 内部 symbol。 */
function symbolFromSina(key) {
	const text = String(key ?? "").trim()
	if (/^gb_[A-Za-z0-9]+$/.test(text)) return "us:" + text.slice(3).toUpperCase()
	if (/^rt_hk\d{4,5}$/.test(text)) return "hk:" + text.slice(5).padStart(5, "0")
	if (/^(sh|sz)\d{6}$/.test(text)) return text.slice(0, 2) + ":" + text.slice(2)
	return null
}

/** A 股 parser：名称,今开,昨收,现价,最高,最低,... */
function parseSinaA(parts, symbol, asOf) {
	if (parts.length < 32) return null
	const date = String(parts[30] ?? "").trim()
	const time = String(parts[31] ?? "").trim()
	return makeQuote({
		symbol,
		source: ID,
		name: String(parts[0] ?? "").trim(),
		open: num(parts[1]),
		prevClose: num(parts[2]),
		price: num(parts[3]),
		high: num(parts[4]),
		low: num(parts[5]),
		volume: num(parts[8]),
		turnover: num(parts[9]),
		sourceTime: date && time ? date + " " + time : null,
		asOf,
	})
}

/** 美股 parser：名称,现价,涨跌幅%,时间,涨跌额,...（顺序和前两个完全不同） */
function parseSinaUS(parts, symbol, asOf) {
	if (parts.length < 27) return null
	return makeQuote({
		symbol,
		source: ID,
		name: String(parts[0] ?? "").trim(),
		price: num(parts[1]),
		changePct: num(parts[2]),
		change: num(parts[4]),
		high: num(parts[6]),
		low: num(parts[7]),
		volume: num(parts[10]),
		prevClose: num(parts[26]),
		sourceTime: String(parts[3] ?? "").trim() || null,
		asOf,
	})
}

/** 港股 parser：英文名,中文名,今开,昨收,最高,最低,现价,涨跌额,涨跌幅% ... */
function parseSinaHK(parts, symbol, asOf) {
	if (parts.length < 19) return null
	const date = String(parts[17] ?? "").trim()
	const time = String(parts[18] ?? "").trim()
	return makeQuote({
		symbol,
		source: ID,
		name: String(parts[1] ?? parts[0] ?? "").trim(),
		open: num(parts[2]),
		prevClose: num(parts[3]),
		high: num(parts[4]),
		low: num(parts[5]),
		price: num(parts[6]),
		change: num(parts[7]),
		changePct: num(parts[8]),
		turnover: num(parts[11]),
		volume: num(parts[12]),
		sourceTime: date && time ? date + " " + time : null,
		asOf,
	})
}

/**
 * 纯解析：GBK 已解码文本 -> quotes。
 * 三市场按 symbol 的 market 分派，绝不靠字段个数去猜。
 */
function parseSina(text, asOf = Date.now()) {
	const quotes = []
	const pattern = /var hq_str_([A-Za-z0-9_]+)="([^"]*)"/g
	let match
	while ((match = pattern.exec(String(text ?? ""))) !== null) {
		const symbol = symbolFromSina(match[1])
		const parsed = symbol ? parseSymbol(symbol) : null
		if (!symbol || !parsed) continue
		const parts = match[2].split(",")
		if (parts.length < 2) continue
		const built =
			parsed.market === "us"
				? parseSinaUS(parts, symbol, asOf)
				: parsed.market === "hk"
					? parseSinaHK(parts, symbol, asOf)
					: parseSinaA(parts, symbol, asOf)
		if (built) quotes.push(built)
	}
	return quotes
}

/** 拼请求 URL（导出便于测试与排查）。 */
function buildUrl(symbols) {
	const codes = symbols.map((symbol) => sinaCode(symbol)).filter(Boolean)
	return BASE_URL + codes.join(",")
}

/** 抓一批行情；失败抛给 chain 处理。 */
async function fetchQuotes(symbols, options = {}) {
	if (!symbols.length) return []
	const batch = symbols.slice(0, MAX_SYMBOLS_PER_REQUEST)
	const text = await fetchText(buildUrl(batch), { headers: HEADERS, encoding: "gb18030", timeoutMs: options.timeoutMs })
	return parseSina(text, Date.now())
}

export { ID, buildUrl, fetchQuotes, parseSina, parseSinaA, parseSinaHK, parseSinaUS, symbolFromSina }
