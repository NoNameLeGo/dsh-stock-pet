/**
 * 标的搜索（东财 suggest，M6.5）
 *
 * 只干一件事：**人话 / 名字 / 代码 → 我们的内部 symbol**（us:ANT · sh:600519 · hk:00700）。
 * 面板里「查一下 Anthropic」那条路要先知道它对应哪只票，靠的就是这里。
 *
 * 东财这个接口是它自己网页版的搜索框在用的：
 *   GET https://searchapi.eastmoney.com/api/suggest/get?input=Anthropic&type=14&token=…&count=8
 * 返回 QuotationCodeTable.Data[]，每条带 Code / Name / MktNum（市场号，与 secid 同义）/ SecurityTypeName。
 * token 是东财前端的公开常量，不是任何用户凭据（docs/04 ADR-008：这里不碰账号）。
 *
 * 三个硬规矩：
 *   1. 只认我们支持的市场（美股/A股/港股）—— 英股、德股、板块、指数一律挡掉，
 *      否则「查茅台」会先命中「腾安指数」这种东西；
 *   2. 失败只降级：回空列表 + error，绝不抛（硬约束 6）；
 *   3. 30 秒缓存：面板连点几次同一个名字不该连打东财。
 */

import { marketFromSecid } from "../symbols.js"
import { fetchJson } from "./common.js"

const ID = "eastmoney-suggest"
const SEARCH_URL = "https://searchapi.eastmoney.com/api/suggest/get"
/** 东财网页版搜索框自带的公开 token（写死在它前端 bundle 里）。 */
const TOKEN = "D43BF722C8E33BDC906FB84D85E326E8"
const HEADERS = { accept: "application/json, text/plain, */*", referer: "https://quote.eastmoney.com/" }

/** 只收这些证券类型；「板块/指数/英股/德股/债券/基金(场外)」都不要。 */
const ALLOWED_TYPES = new Set(["沪A", "深A", "京A", "A股", "美股", "港股"])
const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10
const DEFAULT_TTL_MS = 30_000

export { ALLOWED_TYPES, DEFAULT_LIMIT, DEFAULT_TTL_MS, ID, MAX_LIMIT }

function normalizeLimit(value) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return DEFAULT_LIMIT
	return Math.min(MAX_LIMIT, Math.max(1, Math.round(parsed)))
}

/**
 * 纯解析：suggest 响应 -> 候选列表（已按市场/类型过滤，保持东财自己的相关度顺序）。
 * @param {any} payload
 * @param {{ limit?: number }} [options]
 */
function parseSuggest(payload, options = {}) {
	const limit = normalizeLimit(options.limit)
	const rows = payload?.QuotationCodeTable?.Data
	if (!Array.isArray(rows)) return []
	const items = []
	const seen = new Set()
	for (const row of rows) {
		const market = marketFromSecid(row?.MktNum)
		const code = String(row?.Code ?? "").trim()
		const name = String(row?.Name ?? "").trim()
		const typeName = String(row?.SecurityTypeName ?? "").trim()
		if (!market || !code || !name) continue
		if (typeName && !ALLOWED_TYPES.has(typeName)) continue
		const symbol = market + ":" + code
		if (seen.has(symbol)) continue
		seen.add(symbol)
		items.push({ symbol, market, code, name, typeName })
		if (items.length >= limit) break
	}
	return items
}

/** 拼请求 URL（导出便于测试与排查）。 */
function buildUrl(query, limit) {
	const params = new URLSearchParams({
		input: String(query ?? ""),
		type: "14",
		token: TOKEN,
		count: String(Math.max(normalizeLimit(limit), 8)),
	})
	return SEARCH_URL + "?" + params.toString()
}

/** 抓一次搜索。失败抛，由 createSearcher 兜成空列表。 */
async function fetchSuggest(query, limit, options = {}) {
	const payload = await fetchJson(buildUrl(query, limit), { headers: HEADERS, timeoutMs: options.timeoutMs })
	return parseSuggest(payload, { limit })
}

/**
 * 带缓存的搜索器（每个插件实例一个）。
 * @param {{ now?: () => number, ttlMs?: number, timeoutMs?: number }} [options]
 */
function createSearcher(options = {}) {
	const now = options.now ?? (() => Date.now())
	const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
	const cache = new Map()

	/**
	 * @param {string} query
	 * @param {number} [limit]
	 * @param {{ fresh?: boolean }} [readOptions]
	 * @returns {Promise<{ query: string, items: any[], at: number|null, cached: boolean, error: string|null }>}
	 */
	async function search(query, limit, readOptions = {}) {
		const text = String(query ?? "").trim()
		const size = normalizeLimit(limit)
		if (!text) return { query: "", items: [], at: null, cached: false, error: null }
		const key = size + "|" + text.toLowerCase()
		const hit = cache.get(key)
		const at = now()
		if (!readOptions.fresh && hit && at - hit.at < ttlMs) {
			return { query: text, items: hit.items, at: hit.at, cached: true, error: null }
		}
		try {
			const items = await fetchSuggest(text, size, { timeoutMs: options.timeoutMs })
			cache.set(key, { items, at: now() })
			return { query: text, items, at: now(), cached: false, error: null }
		} catch (error) {
			const message = String(error?.message ?? error)
			if (hit) return { query: text, items: hit.items, at: hit.at, cached: true, error: message }
			return { query: text, items: [], at: null, cached: false, error: message }
		}
	}

	return { search, clear: () => cache.clear() }
}

export { buildUrl, createSearcher, fetchSuggest, normalizeLimit, parseSuggest }
