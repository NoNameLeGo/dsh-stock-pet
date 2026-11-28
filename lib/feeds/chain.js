/**
 * 行情降级链（M1，docs/04 ADR-006）
 *
 *   东财 -> 腾讯 -> 新浪 -> last-good 本地缓存
 *
 * 三条硬规则：
 *   1. **永不空白**：请求里每个标的都要有返回对象；一个源都没给就返回占位行情（price=null），
 *      UI 显示「—」，绝不让面板塌成空白（docs/01 §12 风险 1）。
 *   2. **永不抛**：单个源失败只记进 sources 报告，继续下一个源。
 *   3. **缓存带时间**：命中缓存的行情要能说出「这是几分钟前的数据」，UI 才好标陈旧。
 *
 * 轮询节奏不在这一层做（没有后台定时器），而是按「缓存 TTL」惰性刷新：
 * 有人来要行情、且缓存过期了才去抓。好处是没人看就不出网，也不会留下僵尸定时器。
 */

import * as eastmoney from "./eastmoney.js"
import * as sina from "./sina.js"
import * as tencent from "./tencent.js"
import { makeMissingQuote } from "./quote.js"

/** 默认降级顺序。 */
const DEFAULT_SOURCES = [
	{ id: eastmoney.ID, label: "东财", fetch: eastmoney.fetchQuotes },
	{ id: tencent.ID, label: "腾讯", fetch: tencent.fetchQuotes },
	{ id: sina.ID, label: "新浪", fetch: sina.fetchQuotes },
]

/** 盘中/休市两档缓存 TTL（毫秒）。休市拉长到 60s，符合 docs/01 §5「休市不请求」。 */
const DEFAULT_TTL_OPEN_MS = 3000
const DEFAULT_TTL_CLOSED_MS = 60000

/** last-good 缓存最多留多少条，防止天天换自选把内存堆起来。 */
const MAX_CACHE_ENTRIES = 200

export { DEFAULT_SOURCES, DEFAULT_TTL_CLOSED_MS, DEFAULT_TTL_OPEN_MS }

/**
 * 建一条降级链。每个插件实例一条，缓存与出网记录都挂在这上面。
 * @param {{ sources?: any[], now?: () => number, ttlOpenMs?: number, ttlClosedMs?: number, timeoutMs?: number }} [options]
 */
function createFeedChain(options = {}) {
	const sources = options.sources ?? DEFAULT_SOURCES
	const now = options.now ?? (() => Date.now())
	const ttlOpenMs = options.ttlOpenMs ?? DEFAULT_TTL_OPEN_MS
	const ttlClosedMs = options.ttlClosedMs ?? DEFAULT_TTL_CLOSED_MS
	const timeoutMs = options.timeoutMs

	/** symbol -> { quote, at }：last-good 缓存，也是「陈旧数据」的来源。 */
	const cache = new Map()
	/** 美股 code -> 东财市场号（105/106/107），探测到一次就记住，省掉后续的候选扩散。 */
	const usExchange = new Map()
	/** 同标的集合的并发请求合并成一次出网。 */
	const inflight = new Map()

	/** 写缓存并按上限淘汰最旧的条目。 */
	function remember(quote) {
		cache.delete(quote.symbol)
		cache.set(quote.symbol, { quote, at: now() })
		if (cache.size > MAX_CACHE_ENTRIES) {
			const oldest = cache.keys().next()
			if (!oldest.done) cache.delete(oldest.value)
		}
	}

	/** 按降级顺序补齐缺失标的；任何一个源抛异常都只是记一笔。 */
	async function fetchMissing(need) {
		let missing = need.slice()
		const winners = []
		const report = []
		for (const source of sources) {
			if (!missing.length) break
			const startedAt = now()
			try {
				const output = await source.fetch(missing.slice(), { usExchange, timeoutMs })
				const quotes = Array.isArray(output) ? output : (output?.quotes ?? [])
				const exchanges = Array.isArray(output) ? null : output?.exchanges
				if (exchanges && typeof exchanges.forEach === "function") {
					exchanges.forEach((secid, code) => usExchange.set(code, secid))
				}
				// 只认有价格的条目：源可能返回「有行但没价」的数据，那等于没拿到
				const usable = quotes.filter((quote) => quote && quote.symbol && quote.price !== null)
				for (const quote of usable) {
					remember(quote)
					winners.push(quote)
				}
				const got = new Set(usable.map((quote) => quote.symbol))
				missing = missing.filter((symbol) => !got.has(symbol))
				report.push({ id: source.id, label: source.label, ok: true, ms: now() - startedAt, count: got.size })
			} catch (error) {
				report.push({ id: source.id, label: source.label, ok: false, ms: now() - startedAt, count: 0, error: String(error?.message ?? error) })
			}
		}
		return { winners, missing, report }
	}

	/** 真正干活的一次取数（不含并发合并）。 */
	async function fetchBatch(symbols, ttlMs) {
		const ts = now()
		const need = []
		const fresh = new Map()
		for (const symbol of symbols) {
			const entry = cache.get(symbol)
			if (entry && ts - entry.at < ttlMs) fresh.set(symbol, entry.quote)
			else need.push(symbol)
		}
		let report = []
		let winners = []
		if (need.length) {
			const outcome = await fetchMissing(need)
			winners = outcome.winners
			report = outcome.report
		}
		const bySymbol = new Map([...fresh, ...winners.map((quote) => [quote.symbol, quote])])
		const quotes = []
		const missing = []
		let stale = false
		for (const symbol of symbols) {
			const hit = bySymbol.get(symbol)
			if (hit) {
				quotes.push(hit)
				continue
			}
			const fallback = cache.get(symbol)
			if (fallback) {
				// 本次没抓到，但以前抓到过：给陈旧数据，UI 标「数据陈旧 HH:mm」
				stale = true
				quotes.push({ ...fallback.quote, stale: true, staleReason: "last-good" })
				continue
			}
			quotes.push({ ...makeMissingQuote(symbol, ts), stale: true, staleReason: "no-data" })
			missing.push(symbol)
		}
		const delayMs = quotes.reduce((acc, quote) => Math.max(acc, ts - Number(quote.asOf ?? ts)), 0)
		return { ok: true, ts, ttlMs, delayMs, stale, quotes, sources: report, missing }
	}

	return {
		/**
		 * 取一批行情。symbols 必须是已规范 id（调用方用 normalizeList 收口）。
		 * 永不抛：最差情况返回全占位行情。
		 * @param {string[]} symbols
		 * @param {{ ttlMs?: number }} [requestOptions]
		 */
		async getQuotes(symbols, requestOptions = {}) {
			const list = Array.isArray(symbols) ? symbols.filter((symbol) => typeof symbol === "string" && symbol) : []
			const ttlMs = requestOptions.ttlMs ?? ttlOpenMs
			if (!list.length) return { ok: true, ts: now(), ttlMs, delayMs: 0, stale: false, quotes: [], sources: [], missing: [] }
			// 同一批标的的并发请求合并，避免多个面板同时打开时打两倍请求
			const key = list.join(",") + "|" + ttlMs
			const running = inflight.get(key)
			if (running) return running
			const task = fetchBatch(list, ttlMs)
				.catch((error) => ({
					ok: false,
					ts: now(),
					ttlMs,
					delayMs: 0,
					stale: true,
					quotes: list.map((symbol) => ({ ...makeMissingQuote(symbol, now()), stale: true, staleReason: "error" })),
					sources: [],
					missing: list,
					error: String(error?.message ?? error),
				}))
				.finally(() => inflight.delete(key))
			inflight.set(key, task)
			return task
		},
		/** 供 /ping 之类做自检：缓存了多少条、发现了哪些美股交易所。 */
		inspect() {
			return {
				cached: cache.size,
				usExchange: Object.fromEntries(usExchange),
				sources: sources.map((source) => source.id),
				ttlOpenMs,
				ttlClosedMs,
			}
		},
		/** 测试与「清空缓存」用。 */
		reset() {
			cache.clear()
			usExchange.clear()
			inflight.clear()
		},
		/** 冻结的默认 TTL，路由层按开闭市挑一个。 */
		ttl: { openMs: ttlOpenMs, closedMs: ttlClosedMs },
	}
}

export { createFeedChain }
