/**
 * dsh-stock-pet —— 宿主半侧入口
 *
 * 阶段：M1（行情）。路由：
 *   GET  /dsh-stock-pet/ping          探活 + 降级链自检
 *   GET  /dsh-stock-pet/capabilities  宠物通道探测（ADR-009 兜底开关）
 *   GET  /dsh-stock-pet/config        读配置（含 warnings）
 *   POST /dsh-stock-pet/config        补丁式改配置（只提交改动的字段）
 *   GET  /dsh-stock-pet/quotes        行情（?symbols=us:NVDA,...&fresh=1）
 *   GET  /dsh-stock-pet/session       三市场开闭市状态
 *   GET  /dsh-stock-pet/snapshot      配置 + 行情 + 时段，一次拿全（前端只轮询这一个）
 *
 * 撮合 / 账本 / AI 决策还没落地（docs/01 §13）。
 *
 * ⚠️ 纯娱乐插件，无任何真实交易功能：不接券商 / 交易所 / 支付渠道，
 *    不发起真实委托，不碰真实资金（docs/01 §0、docs/04 ADR-008）。
 */

import fs from "node:fs"
import { createPetProbe } from "./capabilities.js"
import { MAX_WATCHLIST, filterByMarket, loadConfig, mergePatch, sanitizeConfig, saveConfig, watchSymbols } from "./config.js"
import { createFeedChain } from "./feeds/chain.js"
import { marketSnapshot } from "./session.js"
import { normalizeList, parseSymbol } from "./symbols.js"

/** 本插件全部 HTTP 路由的前缀。路由串属于本插件自有的稳定契约。 */
const ROUTE_PREFIX = "/dsh-stock-pet"

/** 稳定插件名（对应 cordis.patch.yml 的 insert id）。 */
const name = "dsh-stock-pet"

/** 阶段标记，ping 里回给前端 / 人看。 */
const STAGE = "M1-market"

/** 纯娱乐定位，随每条响应下发（ADR-008）。 */
const DISCLAIMER = "纯娱乐模拟盘 · 无真实交易功能"

/**
 * 浏览器半侧的加载轨迹（内存环形缓冲，最多 80 条）。
 * 客户端 bundle 一进来就往 /__boot 打点，用来排查「宿主加载了、页面没注册」。
 * 只存 stage/detail 两个短字符串，不含任何用户数据；重启即清空。
 */
const bootTrace = []

/** 配置写入的请求体上限，防止有人拿它当上传口。 */
const MAX_BODY_BYTES = 64 * 1024

/**
 * 只注入 webServer。
 * 宠物服务 petApi7340 **故意不写进 inject**：cordis 的 inject 是硬依赖，
 * 写进去就会在没装 dsh-pet 时让整个插件加载失败 —— 那正好和 ADR-009 的兜底相反。
 */
const inject = ["webServer"]

/** 读包版本；失败不抛，降级成占位串（磁盘异常不允许拖垮会话）。 */
function readVersion() {
	try {
		const file = new URL("../package.json", import.meta.url)
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
		return typeof parsed.version === "string" ? parsed.version : "0.0.0"
	} catch {
		return "0.0.0"
	}
}

/** 统一 JSON 响应，显式 no-store，避免 webview 缓存行情。 */
function sendJson(res, status, body) {
	const text = JSON.stringify(body)
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(text),
	})
	res.end(text)
}

/** 拆 query string；URL 解析失败就返回空参数（不抛）。 */
function parseQuery(req) {
	const query = String(req.url ?? "")
	const at = query.indexOf("?")
	if (at < 0) return new URLSearchParams()
	try {
		return new URLSearchParams(query.slice(at + 1))
	} catch {
		return new URLSearchParams()
	}
}

/** 读请求体并解析 JSON。没有可读流（测试里的假 req）就当空对象。 */
function readJsonBody(req) {
	return new Promise((resolve) => {
		if (typeof req?.on !== "function") {
			resolve({ ok: true, value: null })
			return
		}
		const chunks = []
		let size = 0
		let settled = false
		const done = (result) => {
			if (settled) return
			settled = true
			resolve(result)
		}
		req.on("data", (chunk) => {
			size += chunk?.length ?? 0
			if (size > MAX_BODY_BYTES) {
				done({ ok: false, reason: "body-too-large" })
				return
			}
			chunks.push(chunk)
		})
		req.on("error", () => done({ ok: false, reason: "body-stream-error" }))
		req.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8").trim()
			if (!text) {
				done({ ok: true, value: null })
				return
			}
			try {
				done({ ok: true, value: JSON.parse(text) })
			} catch {
				done({ ok: false, reason: "bad-json" })
			}
		})
	})
}

/**
 * 挑选缓存 TTL：只要有开市的市场就用盘中频率（3-5s），全休市拉长到 60s。
 * 这就是「休市不请求」的落地方式 —— 没有后台定时器，全靠 TTL 惰性刷新。
 */
function ttlFor(symbols, chain, snapshot) {
	const markets = snapshot ?? marketSnapshot()
	const open = symbols.some((symbol) => {
		const parsed = parseSymbol(symbol)
		if (!parsed) return false
		if (parsed.market === "us") return markets.us.open
		if (parsed.market === "hk") return markets.hk.open
		return markets.cn.open
	})
	return open ? chain.ttl.openMs : chain.ttl.closedMs
}

/**
 * 路由处理器。读接口为主，唯一的写接口是配置补丁。
 * @param {object} deps
 */
function makeHandler(deps) {
	const { version, probePet, chain, store, ctx } = deps
	return async function handle(req, res) {
		const path = String(req.url ?? "").split("?")[0]
		try {
			if (req.method === "GET" && path === ROUTE_PREFIX + "/ping") {
				sendJson(res, 200, {
					ok: true,
					plugin: name,
					version,
					ts: Date.now(),
					pid: process.pid,
					node: process.version,
					stage: STAGE,
					disclaimer: DISCLAIMER,
					feed: chain.inspect(),
				})
				return
			}

			// 诊断口：浏览器半侧的加载轨迹（客户端一进来就往上打点）。
			// 用来回答「模块在 web 插件表里、页面上却没有任何注册」。
			if (path === ROUTE_PREFIX + "/__boot") {
				if (req.method === "POST") {
					const body = await readJsonBody(req)
					if (body.ok && body.value) {
						bootTrace.push({
							ts: Date.now(),
							stage: String(body.value.stage ?? ""),
							detail: String(body.value.detail ?? "").slice(0, 800),
						})
						if (bootTrace.length > 80) bootTrace.splice(0, bootTrace.length - 80)
					}
					sendJson(res, 200, { ok: true })
					return
				}
				sendJson(res, 200, { ok: true, ts: Date.now(), pid: process.pid, trace: bootTrace })
				return
			}

			// 诊断口（只读）：宿主 clientModules（web 插件表）到底怎么看我们。
			// 用它回答「为什么浏览器半侧没加载」。不含任何用户数据。
			if (req.method === "GET" && path === ROUTE_PREFIX + "/__client") {
				const report = { ok: true, ts: Date.now(), plugin: name }
				try {
					const clientModules = ctx?.get?.("clientModules")
					if (clientModules === undefined) {
						report.error = "宿主没有 clientModules 服务"
					} else {
						const graph = typeof clientModules.graph === "function" ? clientModules.graph() : undefined
						report.graphKeys = graph && typeof graph === "object" ? Object.keys(graph) : null
						try {
							report.graph = JSON.parse(JSON.stringify(graph ?? null))
						} catch (error) {
							report.graph = "序列化失败：" + String(error?.message ?? error)
						}
						report.clientPath = typeof clientModules.clientPath === "function" ? clientModules.clientPath(name) : null
						report.baseline = typeof clientModules.artifactBaseline === "function" ? clientModules.artifactBaseline(name) : null
						report.rebuilt = typeof clientModules.rebuilt === "function" ? clientModules.rebuilt(name) : null
					}
				} catch (error) {
					report.error = String(error?.stack ?? error)
				}
				sendJson(res, 200, report)
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/capabilities") {
				const pet = await probePet()
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					pet,
					// 前端只认这个字段决定「让大肥鱼表演」还是「自己画鱼兜底」（ADR-009）
					renderMode: pet?.present === true ? "pet" : "inline",
				})
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/config") {
				const state = store.get()
				sendJson(res, 200, { ok: true, ts: Date.now(), config: state.config, warnings: state.warnings, file: state.file, existed: state.existed })
				return
			}

			if ((req.method === "POST" || req.method === "PUT") && path === ROUTE_PREFIX + "/config") {
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const patch = body.value && typeof body.value === "object" && body.value.config && typeof body.value.config === "object" ? body.value.config : body.value
				const current = store.get().config
				const merged = mergePatch(current, patch ?? {})
				const sanitized = sanitizeConfig(merged, { base: current })
				try {
					const saved = saveConfig(sanitized.config)
					store.set(sanitized.config, [], saved.file, true)
				} catch (error) {
					// 写盘失败（权限 / 磁盘满）不能让界面以为成功了
					sendJson(res, 500, { ok: false, error: "save-failed", message: String(error?.message ?? error) })
					return
				}
				sendJson(res, 200, { ok: true, ts: Date.now(), config: sanitized.config, warnings: sanitized.warnings, rejected: sanitized.rejected })
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/session") {
				sendJson(res, 200, { ok: true, markets: marketSnapshot() })
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/quotes") {
				const query = parseQuery(req)
				const symbols = resolveSymbols(query, store.get().config)
				const ttlMs = query.get("fresh") ? 0 : ttlFor(symbols.symbols, chain)
				const quotes = await chain.getQuotes(symbols.symbols, { ttlMs })
				sendJson(res, 200, { ok: true, disclaimer: DISCLAIMER, ...quotes, rejected: symbols.rejected })
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/snapshot") {
				const query = parseQuery(req)
				const state = store.get()
				const symbols = resolveSymbols(query, state.config)
				const markets = marketSnapshot()
				const ttlMs = query.get("fresh") ? 0 : ttlFor(symbols.symbols, chain, markets)
				const quotes = await chain.getQuotes(symbols.symbols, { ttlMs })
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					version,
					stage: STAGE,
					disclaimer: DISCLAIMER,
					config: state.config,
					markets,
					quotes,
					rejected: symbols.rejected,
				})
				return
			}

			sendJson(res, 404, {
				ok: false,
				error: "not-found",
				method: req.method,
				path,
				hint: "M1 提供 GET " + ROUTE_PREFIX + "/{ping,capabilities,config,quotes,session,snapshot} 与 POST " + ROUTE_PREFIX + "/config",
			})
		} catch (error) {
			// 兜底：连 500 都写不出去也不能抛，否则会污染宿主请求链
			try {
				sendJson(res, 500, { ok: false, error: "internal", message: String(error?.message ?? error) })
			} catch {
				/* 响应已断开，忽略 */
			}
		}
	}
}

/** query 里的 symbols 优先；没给就用配置里的自选（并按市场开关过滤）。 */
function resolveSymbols(query, config) {
	const raw = query.get("symbols")
	if (raw) {
		const parsed = normalizeList(String(raw).split(","))
		return { symbols: parsed.symbols.slice(0, MAX_WATCHLIST), rejected: parsed.rejected }
	}
	const watch = filterByMarket(watchSymbols(config), config.market)
	return { symbols: watch.slice(0, MAX_WATCHLIST), rejected: [] }
}

/**
 * cordis 插件入口。路由 disposer 归 ctx.effect 管，插件卸载不留僵尸。
 * @param {any} ctx
 */
function apply(ctx) {
	const version = readVersion()
	const probePet = createPetProbe(ctx)
	const chain = createFeedChain()
	// 配置在内存里存一份，写盘成功后同步更新；读失败一律回落默认值（config.js 负责）
	let state = loadConfig(ctx?.logger ?? console)
	const store = {
		get() {
			return state
		},
		set(config, warnings, file, existed) {
			state = { config, warnings, file, existed }
		},
	}
	const handler = makeHandler({ version, probePet, chain, store, ctx })
	ctx.effect(() => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, handler }), "dsh-stock-pet: http routes")
}

export { DISCLAIMER, STAGE, apply, inject, name }
