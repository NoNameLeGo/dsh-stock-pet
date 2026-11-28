/**
 * 行情源的公共小工具（M1）
 *
 * 只放三件事：数值清洗、带超时的 fetch、GBK 解码。
 * 三个市场的字段解析**一律各写一份**（docs/02「必踩的坑·字段顺序」）——
 * 这里刻意不提供通用 parser，因为抽公共解析正是踩坑的那一步。
 */

/** 单源超时。docs/01 §12：超时 3s，失败只降级不抛。 */
const DEFAULT_TIMEOUT_MS = 3000

/** 单次请求最多带多少个标的（docs/02 反爬边界：单次 50-100 只）。 */
const MAX_SYMBOLS_PER_REQUEST = 80

export { DEFAULT_TIMEOUT_MS, MAX_SYMBOLS_PER_REQUEST }

/**
 * 把源返回的原始值转成数字。
 * 三个源都用 "-" / "" / null 表示「没有这个字段」，一律变 null 而不是 NaN/0 ——
 * 0 会被 UI 当成真实的零，比 null 危险得多。
 */
function num(value) {
	if (value === null || value === undefined) return null
	if (typeof value === "number") return Number.isFinite(value) ? value : null
	const text = String(value).trim()
	if (!text || text === "-" || text === "--" || text === "null") return null
	const parsed = Number(text)
	return Number.isFinite(parsed) ? parsed : null
}

/** 带超时的 fetch，返回 Response；超时/网络失败都由调用方决定怎么降级。 */
async function fetchWithTimeout(url, options = {}) {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), timeoutMs)
	try {
		return await fetch(url, { method: "GET", headers: options.headers ?? {}, signal: controller.signal })
	} finally {
		clearTimeout(timer)
	}
}

/**
 * 腾讯 / 新浪返回 GBK，直接 res.text() 会得到乱码（docs/02 实测）。
 * 所以先 arrayBuffer 再按指定编码解码。
 */
async function fetchText(url, options = {}) {
	const res = await fetchWithTimeout(url, options)
	if (!res.ok) throw new Error("http-" + res.status)
	const buffer = Buffer.from(await res.arrayBuffer())
	const encoding = options.encoding ?? "utf-8"
	return new TextDecoder(encoding).decode(buffer)
}

/** 东财是 JSON：统一走 fetchText + JSON.parse，超时与编码只有一处实现。 */
async function fetchJson(url, options = {}) {
	const text = await fetchText(url, { ...options, encoding: "utf-8" })
	try {
		return JSON.parse(text)
	} catch {
		throw new Error("bad-json")
	}
}

/** 秒级/毫秒级时间戳统一成毫秒；非法返回 null。 */
function toMillis(value) {
	const parsed = num(value)
	if (parsed === null || parsed <= 0) return null
	return parsed > 1e12 ? Math.round(parsed) : Math.round(parsed * 1000)
}

export { fetchJson, fetchText, fetchWithTimeout, num, toMillis }
