/**
 * 宠物通道能力探测（ADR-009）
 *
 * 「dsh-pet 在不在」不能当常量处理：它可能根本没装、被关掉，或者升级后把
 * /dsh-pet-7340 路由串与 petApi7340 键名改掉（docs/03 §三 判定这两样是**偶然实现**）。
 * 所以每次判活都要探测，且任何一步失败都只能降级，不能抛。
 *
 * 两层探测，从便宜到贵：
 *   1. cordis 服务 petApi7340 —— 纯内存，零 IO；
 *   2. HTTP 探 GET /dsh-pet-7340/state —— 据 dsh-pet 的 parseStateWaitQuery：
 *      不带 since/timeout 时 kind="none"，立即返回全量快照，不会长轮询。
 *      所以这个探测不会挂住我们的请求。
 *
 * 结果缓存 CACHE_TTL_MS，避免前端轮询把探测放大。
 */

const PET_SERVICE = "petApi7340"
const PET_ROUTE = "/dsh-pet-7340"
const PROBE_TIMEOUT_MS = 500
const CACHE_TTL_MS = 8000

export { PET_ROUTE, PET_SERVICE }

/**
 * @param {any} ctx cordis 上下文（只用到 get / webServer）
 * @returns {(options?: { fresh?: boolean }) => Promise<{ present: boolean, source: string, detail: string }>}
 */
export function createPetProbe(ctx) {
	let cached = null
	let cachedAt = 0

	/** 第一层：问 cordis 服务。取不到就是不在，不报错。 */
	function viaService() {
		try {
			if (typeof ctx?.get !== "function") return null
			const service = ctx.get(PET_SERVICE)
			if (service) return { present: true, source: "service", detail: PET_SERVICE }
		} catch {
			/* 服务名不存在 / 访问被拒，都当没有 */
		}
		return null
	}

	/** 本机 origin：优先 webServer.getOrigin()，退回 webServer.port，都不行就放弃 HTTP 探测。 */
	function origin() {
		try {
			const fromService = ctx?.webServer?.getOrigin?.()
			if (typeof fromService === "string" && fromService) return fromService
		} catch {
			/* getOrigin 可能在某些宿主形态下抛，忽略 */
		}
		const port = ctx?.webServer?.port
		return typeof port === "number" && port > 0 ? "http://127.0.0.1:" + port : null
	}

	/** 第二层：探本机 HTTP 路由（只打 127.0.0.1，不出网）。 */
	async function viaHttp() {
		const base = origin()
		if (!base) return { present: false, source: "none", detail: "no-web-origin" }
		if (typeof fetch !== "function") return { present: false, source: "none", detail: "no-fetch" }
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
		try {
			const res = await fetch(base + PET_ROUTE + "/state", { signal: controller.signal, headers: { accept: "application/json" } })
			return { present: res.ok === true, source: "http", detail: PET_ROUTE + "/state " + String(res.status) }
		} catch {
			return { present: false, source: "http", detail: "unreachable" }
		} finally {
			clearTimeout(timer)
		}
	}

	return async function probe(options = {}) {
		const now = Date.now()
		if (!options.fresh && cached && now - cachedAt < CACHE_TTL_MS) return cached
		const result = viaService() ?? (await viaHttp())
		cached = result
		cachedAt = now
		return result
	}
}
