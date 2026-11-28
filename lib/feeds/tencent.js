/**
 * 腾讯行情源（兜底，docs/04 ADR-006）
 *
 *   GET https://qt.gtimg.cn/q=usNVDA,sh600519,sz000001,hk00700
 *   v_usNVDA="200~英伟达~NVDA.OQ~150.49~149.30~151.90~..." ;
 *
 * 两个坑（docs/02 实测）：
 *   1. 返回 GBK，必须 arrayBuffer + TextDecoder("gb18030")，否则中文全乱码；
 *   2. 代码前缀三市场各一套：usNVDA / sh600519 / hk00700。
 *
 * 字段（~ 分隔，实测美股 73 段、A 股 88 段、港股 78 段，长度不定所以只按下标取）：
 *   1 名称 · 3 现价 · 4 昨收 · 5 今开 · 6 成交量 · 30 源时间 · 31 涨跌额 · 32 涨跌幅% · 33 最高 · 34 最低
 *
 * 量额刻意留空：A 股 6 是「手」、美股是「股」，单位不统一，宁可给 null 也不给错一个量级。
 */

import { parseSymbol, tencentCode } from "../symbols.js"
import { MAX_SYMBOLS_PER_REQUEST, fetchText, num } from "./common.js"
import { makeQuote } from "./quote.js"

const ID = "tencent"
const BASE_URL = "https://qt.gtimg.cn/q="
const HEADERS = { accept: "*/*", referer: "https://gu.qq.com/" }

/** 腾讯代码 -> 内部 symbol。认不出返回 null。 */
function symbolFromTencent(key) {
	const text = String(key ?? "").trim()
	if (/^us[A-Z0-9]+$/i.test(text)) return "us:" + text.slice(2).toUpperCase()
	if (/^(sh|sz)\d{6}$/i.test(text)) return text.slice(0, 2).toLowerCase() + ":" + text.slice(2)
	if (/^hk\d{4,5}$/i.test(text)) return "hk:" + text.slice(2).padStart(5, "0")
	return null
}

/**
 * 纯解析：GBK 已解码的文本 -> quotes。离线测试直接喂 fixture。
 * @param {string} text
 * @param {number} [asOf]
 */
function parseTencent(text, asOf = Date.now()) {
	const quotes = []
	const pattern = /v_([A-Za-z0-9_]+)="([^"]*)"/g
	let match
	while ((match = pattern.exec(String(text ?? ""))) !== null) {
		const symbol = symbolFromTencent(match[1])
		if (!symbol) continue
		const parts = match[2].split("~")
		if (parts.length < 35) continue
		const parsed = parseSymbol(symbol)
		if (!parsed) continue
		const sourceTime = String(parts[30] ?? "").trim()
		quotes.push(
			makeQuote({
				symbol,
				source: ID,
				name: String(parts[1] ?? "").trim(),
				price: num(parts[3]),
				prevClose: num(parts[4]),
				open: num(parts[5]),
				change: num(parts[31]),
				changePct: num(parts[32]),
				high: num(parts[33]),
				low: num(parts[34]),
				sourceTime: sourceTime || null,
				asOf,
			}),
		)
	}
	return quotes
}

/** 拼请求 URL（导出便于测试与排查）。 */
function buildUrl(symbols) {
	const codes = symbols.map((symbol) => tencentCode(symbol)).filter(Boolean)
	return BASE_URL + codes.join(",")
}

/** 抓一批行情；失败抛给 chain 处理。 */
async function fetchQuotes(symbols, options = {}) {
	if (!symbols.length) return []
	const batch = symbols.slice(0, MAX_SYMBOLS_PER_REQUEST)
	const text = await fetchText(buildUrl(batch), { headers: HEADERS, encoding: "gb18030", timeoutMs: options.timeoutMs })
	return parseTencent(text, Date.now())
}

export { ID, buildUrl, fetchQuotes, parseTencent, symbolFromTencent }
