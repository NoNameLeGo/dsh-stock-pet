/**
 * 历史日线（M5 回测）：东财 push2his kline
 *
 * 为什么只用东财：运行边界（docs/05 §运行边界 1）里的出网白名单只有
 * 东财 push2 / **push2his**、腾讯 qt.gtimg.cn、新浪 hq.sinajs.cn。腾讯的历史日线在
 * web.ifzq.gtimg.cn（另一台主机），不在白名单里 —— 加外联目标要先问用户，所以这一版
 * **不做跨源降级**：东财挂了就老实返回空 bars + error，让上层降级到「不画曲线」，
 * 绝不让回测把会话拖垮（硬约束 6）。
 *
 * 接口（2026-12-01 本机实测三市场全通）：
 *   GET https://push2his.eastmoney.com/api/qt/stock/kline/get
 *       ?secid=1.600519&fields1=f1,f2,f3,f4,f5,f6
 *       &fields2=f51,f52,f53,f54,f55,f56,f57,f58&klt=101&fqt=1&beg=20250101&end=20500101
 *
 * 字段（fqt=1 前复权，backtest 要的连续性靠它；不复权会在除权日凭空跳空）：
 *   f51 日期 · f52 开 · f53 **收** · f54 高 · f55 低 · f56 成交量 · f57 成交额 · f58 振幅%
 *   注意顺序是「开、收、高、低」而不是常见的 OHLC —— 换成 OHLC 顺序会让 K 线画反。
 *
 * 美股 secid 没有交易所信息时按 105/106/107 依次试（和行情源同一套候选逻辑）：
 * 实测错的市场号返回 data:null，不会返回别人的数据，所以逐个试是安全的。
 */

import { eastmoneySecids, marketFromSecid, parseSymbol } from "../symbols.js"
import { fetchJson, num } from "./common.js"

const ID = "eastmoney-kline"
const BASE_URL = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
const FIELDS1 = "f1,f2,f3,f4,f5,f6"
const FIELDS2 = "f51,f52,f53,f54,f55,f56,f57,f58"

/** 东财对 Referer 没硬要求，带上更像正常访问（docs/02 反爬边界）。 */
const HEADERS = { accept: "application/json", referer: "https://quote.eastmoney.com/" }

/** 日线 klt=101；周线 102 用不上，留在注释里省得下次再查。 */
const KLT_DAY = 101
/** 前复权。 */
const FQT_QFQ = 1

/** 单只票最多留多少根 bar（250 个交易日 ≈ 一年，够回测也够画缩略图）。 */
const MAX_BARS = 400

/** 缓存默认 10 分钟：历史日线一天只变一次，反复点回测不该反复出网。 */
const DEFAULT_TTL_MS = 10 * 60 * 1000

/** 本地日期 YYYYMMDD（东财 beg/end 吃这个格式）。 */
function compactDate(date) {
	const pad = (value) => String(value).padStart(2, "0")
	return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate())
}

/** 「N 个交易日之前」大致是几个自然日：留 1.8 倍 + 10 天缓冲，够覆盖周末与长假。 */
function begForDays(days, now = Date.now()) {
	const span = Math.ceil(Math.max(1, days) * 1.8) + 10
	return compactDate(new Date(now - span * 86400000))
}

/** 拼请求 URL（导出便于排查与离线断言）。 */
function buildUrl(secid, { beg, end = "20500101", klt = KLT_DAY, fqt = FQT_QFQ } = {}) {
	const params = new URLSearchParams({
		secid,
		fields1: FIELDS1,
		fields2: FIELDS2,
		klt: String(klt),
		fqt: String(fqt),
		beg: beg ?? begForDays(120),
		end,
	})
	return BASE_URL + "?" + params.toString()
}

/** "2026-12-01" -> 该日中午的 UTC 时间戳。 */
function barTs(date) {
	const parsed = Date.parse(String(date) + "T12:00:00Z")
	return Number.isFinite(parsed) ? parsed : null
}

/**
 * 纯解析：payload -> { name, code, bars }。给离线测试直接喂 fixture。
 * 残缺行一律跳过，不抛 —— 一根坏 bar 不该让整条曲线消失。
 */
function parseKline(payload, symbol = "") {
	const data = payload?.data
	const bars = []
	const rows = Array.isArray(data?.klines) ? data.klines : []
	for (const row of rows) {
		const parts = String(row ?? "").split(",")
		if (parts.length < 6) continue
		const date = parts[0].trim()
		const ts = barTs(date)
		const open = num(parts[1])
		const close = num(parts[2])
		const high = num(parts[3])
		const low = num(parts[4])
		// 停牌日的 close 可能是 0 / 空 —— 这种 bar 没有任何意义，直接丢
		if (!ts || !(close > 0) || !(open > 0)) continue
		bars.push({
			date,
			ts,
			open,
			close,
			high: high > 0 ? high : close,
			low: low > 0 ? low : close,
			volume: num(parts[5]) ?? 0,
			turnover: num(parts[6]) ?? 0,
			amplitudePct: num(parts[7]) ?? null,
		})
	}
	bars.sort((a, b) => a.ts - b.ts)
	return {
		symbol,
		name: typeof data?.name === "string" ? data.name.trim() : "",
		code: data?.code === undefined || data?.code === null ? "" : String(data.code),
		bars,
	}
}

/**
 * 抓单只票的日线。
 * @returns {Promise<{ok: boolean, symbol: string, name: string, bars: any[], source: string, error?: string}>}
 */
async function fetchKline(symbol, options = {}) {
	const parsed = parseSymbol(typeof symbol === "string" ? symbol : "")
	if (!parsed) return { ok: false, symbol: String(symbol ?? ""), name: "", bars: [], source: ID, error: "unknown-symbol" }
	const days = Math.max(1, Math.min(MAX_BARS, Number(options.days) || 120))
	const beg = begForDays(days, Date.now())
	const candidates = eastmoneySecids(symbol, options.usExchange ?? null)
	let lastError = ""
	for (const secid of candidates) {
		try {
			const payload = await fetchJson(buildUrl(secid, { beg }), { headers: HEADERS, timeoutMs: options.timeoutMs })
			const result = parseKline(payload, symbol)
			if (!result.bars.length) {
				lastError = "no-bars"
				continue
			}
			const secidMarket = marketFromSecid(String(secid).split(".")[0])
			return {
				ok: true,
				symbol,
				name: result.name || parsed.code,
				bars: result.bars.slice(-days),
				source: ID,
				secid,
				secidMarket,
			}
		} catch (error) {
			lastError = String((error && error.message) || error)
		}
	}
	return { ok: false, symbol, name: parsed.code, bars: [], source: ID, error: lastError || "no-bars" }
}

/**
 * 带内存缓存的历史日线读取器（宿主侧单例）。
 * 网络失败**不抛**：返回 { ok:false, bars:[] }，由上层决定怎么降级（硬约束 6）。
 *
 * @param {{ttlMs?: number, fetchImpl?: Function}} [options]
 */
function createKlineReader(options = {}) {
	const ttlMs = Number.isFinite(Number(options.ttlMs)) ? Number(options.ttlMs) : DEFAULT_TTL_MS
	const fetcher = typeof options.fetchImpl === "function" ? options.fetchImpl : fetchKline
	/** Map<symbol, {at: number, result: object}> */
	const cache = new Map()

	async function get(symbol, { days = 120, fresh = false } = {}) {
		const key = String(symbol ?? "")
		if (!key) return { ok: false, symbol: key, name: "", bars: [], source: ID, error: "unknown-symbol" }
		const hit = cache.get(key)
		const now = Date.now()
		// 缓存够不够长也要看：面板先按 60 天抓过，回测再要 250 天时不能拿 60 根充数
		const longEnough = Boolean(hit) && Array.isArray(hit.result.bars) && hit.result.bars.length >= days
		if (!fresh && hit && longEnough && now - hit.at < ttlMs) return { ...hit.result, cached: true, bars: hit.result.bars.slice(-days) }
		let result
		try {
			// 上次已经探到美股交易所号就带过去，省掉「105/106/107 依次试」里的前两次
			const knownSecid = hit?.result?.secidMarket === "us" ? Number(String(hit.result.secid).split(".")[0]) : null
			result = await fetcher(key, { days: Math.max(days, 120), usExchange: Number.isFinite(knownSecid) ? knownSecid : null })
		} catch (error) {
			result = { ok: false, symbol: key, name: "", bars: [], source: ID, error: String((error && error.message) || error) }
		}
		if (result?.ok) cache.set(key, { at: now, result })
		else if (hit) return { ...hit.result, cached: true, stale: true, bars: hit.result.bars.slice(-days), error: result?.error ?? "fetch-failed" }
		return { ...result, bars: Array.isArray(result?.bars) ? result.bars.slice(-days) : [] }
	}

	/** 一次拿一批；任一只失败只影响它自己（部分覆盖好过全空）。 */
	async function getMany(symbols, { days = 120, fresh = false } = {}) {
		const list = Array.from(new Set((Array.isArray(symbols) ? symbols : []).filter((item) => typeof item === "string" && item)))
		const results = await Promise.all(list.map((symbol) => get(symbol, { days, fresh })))
		// 并发抓六只时东财偶尔对其中一两只回「data:null + rc:100」—— 分不清是限流还是没有这只票。
		// 因为缺一只就等于整条回测少一只，所以对失败的那几只**顺序补一次**（最多一轮、250ms 间隔），
		// 补不回来就算了：回测照样按剩下的几只跑，缺失项如实回给上层。
		const missing = results.filter((item) => !(item.bars?.length))
		if (missing.length) {
			await new Promise((resolve) => setTimeout(resolve, 250))
			for (const miss of missing) {
				const retried = await get(miss.symbol, { days, fresh: true })
				if (!retried.bars?.length) continue
				const at = results.findIndex((item) => item.symbol === miss.symbol)
				if (at >= 0) results[at] = retried
			}
		}
		const barsBySymbol = {}
		const errors = []
		const names = {}
		for (const result of results) {
			if (result.bars?.length) {
				barsBySymbol[result.symbol] = result.bars
				names[result.symbol] = result.name
			} else {
				errors.push({ symbol: result.symbol, error: result.error ?? "no-bars" })
			}
		}
		return { barsBySymbol, names, errors, count: Object.keys(barsBySymbol).length }
	}

	function inspect() {
		return { source: ID, ttlMs, cached: cache.size, symbols: Array.from(cache.keys()) }
	}

	function clear() {
		cache.clear()
	}

	return { get, getMany, inspect, clear }
}

export { DEFAULT_TTL_MS, ID, MAX_BARS, buildUrl, createKlineReader, fetchKline, parseKline }
