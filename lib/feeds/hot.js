/**
 * 热门榜（东财 clist 排序接口，M6 新增）
 *
 * 口径：**按成交额（f6）降序**。
 * 为什么不用涨幅榜：实测下来涨幅榜前几名永远是「涨停的小盘股 / 0.4 港元的仙股 /
 * 美股认股权证（PIIIW 这种）」—— 拿来当「热门」只会让人一脸问号。
 * 成交额榜是真金白银在里面的票，用户一看就认识（A股：中际旭创、宁德时代；
 * 港股：腾讯、阿里、中芯；美股：SPY、NVDA、AAPL）。
 *
 * 与行情主链（chain.js）的关系：**完全独立的一条路**。
 *   · 榜单只是「发现候选」，不参与估值，也不碰账本；
 *   · 失败一律返回空列表 + error（硬约束 6：网络失败只降级、不抛）；
 *   · 自带 45 秒缓存：面板轮询再快也不会把东财打爆。
 *
 * 路由：GET /dsh-stock-pet/hot?market=cn|hk|us&limit=8&fresh=1
 */

import { marketFromSecid } from "../symbols.js"
import { fetchJson, num } from "./common.js"

const ID = "eastmoney-hot"
const BASE_URL = "https://push2.eastmoney.com/api/qt/clist/get"
/** f1 小数位 · f2 现价 · f3 涨跌幅 · f6 成交额 · f12 代码 · f13 市场号 · f14 名称 */
const FIELDS = "f1,f2,f3,f6,f12,f13,f14"
const HEADERS = { accept: "application/json", referer: "https://quote.eastmoney.com/" }

/** 三张榜的 fs 过滤串（东财的「板块串」，改动前先实测）。 */
const BOARDS = {
	cn: { label: "A股", fs: "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23" },
	hk: { label: "港股", fs: "m:116+t:3,m:116+t:4" },
	us: { label: "美股", fs: "m:105,m:106,m:107" },
}
const BOARD_IDS = Object.keys(BOARDS)
const DEFAULT_MARKET = "cn"
const DEFAULT_LIMIT = 8
const MIN_LIMIT = 3
const MAX_LIMIT = 20
/** 一次多要几只，过滤掉仙股/权证之后还能凑够 limit。 */
const OVERSAMPLE = 6
const DEFAULT_TTL_MS = 45_000

export { BOARD_IDS, BOARDS, DEFAULT_LIMIT, DEFAULT_MARKET, DEFAULT_TTL_MS, ID, MAX_LIMIT }

/** 认不出的市场一律回 cn（不抛、不空）。 */
function normalizeMarket(value) {
	const text = String(value ?? "").trim().toLowerCase()
	return BOARD_IDS.includes(text) ? text : DEFAULT_MARKET
}

/** 条数夹取；非法值用默认 8。 */
function normalizeLimit(value) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return DEFAULT_LIMIT
	return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.round(parsed)))
}

/**
 * 过滤口径（都写在一处，测试直接喂 fixture 就能验）：
 *   · 价格要有（null/0 的票在停牌或没数据）
 *   · 价格 >= 1：0.4 港元的仙股不算「热门」
 *   · 美股代码只留 1–5 个大写字母：认股权证 / 单元（PIIIW、WSTNU）会带 W / U 后缀
 */
function isWorthShowing(item) {
	if (!item || !item.symbol || !item.name) return false
	if (!Number.isFinite(item.price) || item.price < 1) return false
	if (item.market === "us" && !/^[A-Z]{1,5}$/.test(item.code)) return false
	return true
}

/**
 * 纯解析：clist 响应 -> 候选列表（已过滤、已按返回顺序截断到 limit）。
 * @param {any} payload clist/get 的响应体
 * @param {{ market?: string, limit?: number }} [options]
 * @returns {Array<{ symbol: string, market: string, code: string, name: string, price: number, change: number|null, changePct: number|null, turnover: number|null, digits: number }>}
 */
function parseHotBoard(payload, options = {}) {
	const limit = normalizeLimit(options.limit)
	const rows = payload?.data?.diff
	if (!Array.isArray(rows)) return []
	const items = []
	for (const row of rows) {
		const market = marketFromSecid(row?.f13)
		const code = String(row?.f12 ?? "").trim()
		if (!market || !code) continue
		const digits = num(row?.f1)
		const item = {
			symbol: market + ":" + code,
			market,
			code,
			name: String(row?.f14 ?? "").trim(),
			price: num(row?.f2),
			changePct: num(row?.f3),
			turnover: num(row?.f6),
			digits: typeof digits === "number" ? digits : undefined,
		}
		if (!isWorthShowing(item)) continue
		items.push(item)
		if (items.length >= limit) break
	}
	return items
}

/** 拼请求 URL（导出便于测试与排查）。 */
function buildUrl(market, limit) {
	const board = BOARDS[normalizeMarket(market)]
	const size = Math.min(MAX_LIMIT, Math.max(normalizeLimit(limit) + OVERSAMPLE, 12))
	const params = new URLSearchParams({
		pn: "1",
		pz: String(size),
		po: "1",
		np: "1",
		fltt: "2",
		invt: "2",
		fid: "f6",
		fs: board.fs,
		fields: FIELDS,
	})
	return BASE_URL + "?" + params.toString()
}

/** 抓一张榜。失败抛，由 createHotBoard 兜成空列表。 */
async function fetchHotBoard(market, limit, options = {}) {
	const board = BOARDS[normalizeMarket(market)]
	const payload = await fetchJson(buildUrl(market, limit), { headers: HEADERS, timeoutMs: options.timeoutMs })
	return { board: board.label, items: parseHotBoard(payload, { limit }) }
}

/**
 * 带缓存的榜单读取器（每个插件实例一个）。
 * @param {{ now?: () => number, ttlMs?: number, timeoutMs?: number }} [options]
 */
function createHotBoard(options = {}) {
	const now = options.now ?? (() => Date.now())
	const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
	const cache = new Map()

	/**
	 * @param {string} market
	 * @param {number} [limit]
	 * @param {{ fresh?: boolean }} [readOptions]
	 * @returns {Promise<{ market: string, label: string, limit: number, items: any[], at: number|null, cached: boolean, error: string|null }>}
	 */
	async function get(market, limit, readOptions = {}) {
		const id = normalizeMarket(market)
		const size = normalizeLimit(limit)
		const key = id + ":" + size
		const hit = cache.get(key)
		const at = now()
		if (!readOptions.fresh && hit && at - hit.at < ttlMs) {
			return { market: id, label: BOARDS[id].label, limit: size, items: hit.items, at: hit.at, cached: true, error: null }
		}
		try {
			const { board, items } = await fetchHotBoard(id, size, { timeoutMs: options.timeoutMs })
			cache.set(key, { items, at: now() })
			return { market: id, label: board, limit: size, items, at: now(), cached: false, error: null }
		} catch (error) {
			// 降级：优先给上一批（标成 cached），没有就空列表 —— 面板显示「榜单暂时取不到」
			const message = String(error?.message ?? error)
			if (hit) return { market: id, label: BOARDS[id].label, limit: size, items: hit.items, at: hit.at, cached: true, error: message }
			return { market: id, label: BOARDS[id].label, limit: size, items: [], at: null, cached: false, error: message }
		}
	}

	return { get, clear: () => cache.clear() }
}

export { buildUrl, createHotBoard, fetchHotBoard, normalizeLimit, normalizeMarket, parseHotBoard }
