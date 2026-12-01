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
 * M2 追加（撮合 / 账本 / 盈亏 / 出入金）：
 *   POST /dsh-stock-pet/order     下单（拒单是正经结果，回 reject.code）
 *   GET  /dsh-stock-pet/portfolio 账户四段 + 持仓 + 估值
 *   GET  /dsh-stock-pet/history   成交流水 / 出入金流水
 *   POST /dsh-stock-pet/cash      出入金
 *   POST /dsh-stock-pet/reset     重置账本（需 confirm）
 *   GET  /dsh-stock-pet/verify    哈希链自检
 *
 * AI 决策（M3）还没落地（docs/01 §13）。
 *
 * ⚠️ 纯娱乐插件，无任何真实交易功能：不接券商 / 交易所 / 支付渠道，
 *    不发起真实委托，不碰真实资金（docs/01 §0、docs/04 ADR-008）。
 */

import fs from "node:fs"
import { createPetProbe } from "./capabilities.js"
import { MAX_WATCHLIST, filterByMarket, loadConfig, mergePatch, sanitizeConfig, saveConfig, watchSymbols } from "./config.js"
import { planDecision } from "./decision.js"
import { createFeedChain } from "./feeds/chain.js"
import { marketSnapshot } from "./session.js"
import { normalizeFx, fxRate } from "./fx.js"
import { allRecords, appendCashFlow, appendTrade, verifyChain } from "./ledger.js"
import { matchOrder } from "./matching.js"
import { applyCashFlow, applyTrade, nav as computeNav, pnlSummary, positions as computePositions } from "./portfolio.js"
import { appendDecision, appendNavPoint, createState, openStore, round4 } from "./store.js"
import { STRATEGIES } from "./strategies.js"
import { normalizeList, parseSymbol } from "./symbols.js"

/** 本插件全部 HTTP 路由的前缀。路由串属于本插件自有的稳定契约。 */
const ROUTE_PREFIX = "/dsh-stock-pet"

/** 稳定插件名（对应 cordis.patch.yml 的 insert id）。 */
const name = "dsh-stock-pet"

/** 阶段标记，ping 里回给前端 / 人看。 */
const STAGE = "M3-decide"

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
 * 行情数组 -> { symbol: quote } 映射（portfolio 的估值接口吃映射）。
 */
function quoteMapOf(quotes) {
	const map = {}
	for (const quote of Array.isArray(quotes) ? quotes : []) {
		if (quote?.symbol) map[quote.symbol] = quote
	}
	return map
}

/** 账本里出现过的持仓代码（估值要行情，得先拼进请求）。 */
function holdingSymbols(account) {
	return Object.keys(account?.holdings ?? {})
}

/** 去重合并代码列表，保持先后顺序。 */
function unionSymbols(...lists) {
	const seen = new Set()
	const out = []
	for (const list of lists) {
		for (const symbol of Array.isArray(list) ? list : []) {
			if (!symbol || seen.has(symbol)) continue
			seen.add(symbol)
			out.push(symbol)
		}
	}
	return out
}

/** 账本里的出入金 -> portfolio 的 TWR 输入。 */
function cashFlowFeed(ledger) {
	return (Array.isArray(ledger?.cashflows) ? ledger.cashflows : []).map((row) => ({ ts: row.ts, amount: row.amount, ccy: row.ccy, type: row.type }))
}

/**
 * 账户视图：估值 + 四段收益，一次算全。
 * /portfolio、/snapshot、/order 三处共用，防止口径分叉（尤其收益率的出入金剔除，docs/01 §7）。
 */
function accountView({ state, config, quotes }) {
	const account = state.account
	const base = account.base ?? "CNY"
	const fx = normalizeFx(config?.fx)
	const map = quoteMapOf(quotes)
	const navInfo = computeNav(account, map, fx, base)
	const positions = computePositions(account, map, fx, base)
	const pnl = pnlSummary({ account, navInfo, fx, base, history: state.navHistory, flows: cashFlowFeed(state.ledger) })
	return {
		base,
		updatedAt: state.updatedAt,
		cash: navInfo.cashBase,
		marketValue: navInfo.marketValueBase,
		nav: navInfo.nav,
		initialCapital: pnl.initialCapital,
		netDeposit: pnl.netDeposit,
		pnl: pnl.pnl,
		// portfolio 内部用比例（0.05 = 5%）；UI 的 formatPct 与行情 changePct 都吃百分数，
		// 在出口统一乘 100，避免面板出现「0.05%」这种离谱数字。
		pnlPct: percentOf(pnl.pnlPct),
		twr: percentOf(pnl.twr),
		byCurrency: navInfo.byCurrency,
		positions,
	}
}

/** 比例 -> 百分数；非法值给 null（UI 显示破折号而不是 NaN%）。 */
function percentOf(ratio) {
	const value = Number(ratio)
	return Number.isFinite(value) ? Math.round(value * 1000000) / 10000 : null
}

/**
 * 模拟盘自动换汇（ADR-014）。
 *
 * 默认 currencyMode = "single"：账户只有一池本位币，买外股时按汇率自动换汇，
 * 否则「20 万人民币账户」连一股美股都买不了 —— 默认自选里三只都是美股，那样第一次用就是满屏拒单。
 * currencyMode = "per-market" 时不做换汇：各市场各用各的钱，钱不够就老老实实拒单。
 *
 * 做法分两步，避免凭空多换：
 *   1. 撮合前把「base 现金能换多少」临时挂到目标币种上，让撮合只看钱够不够；
 *   2. 撮合成功后按实际成交金额（含费用）换汇 —— 精确到分，不留浮点零头。
 */
function withConvertibleCash({ account, ccy, fx }) {
	const base = account.base
	const baseCash = account.cash[base] ?? 0
	const convertible = fxRate(ccy, base, fx) > 0 ? baseCash / fxRate(ccy, base, fx) : 0
	return { ...account, cash: { ...account.cash, [ccy]: round4((account.cash[ccy] ?? 0) + convertible) } }
}

/** 撮合成功后真正扣汇：把 spending（目标币种）从 base 现金里折出去。 */
function settleConversion({ account, ccy, spending, fx }) {
	const base = account.base
	if (ccy === base) return account
	const costBase = round4(spending * fxRate(ccy, base, fx))
	const cash = { ...account.cash }
	// 先补回目标币种（applyTrade 已经把它扣成负的了），再从 base 扣掉等值人民币
	cash[ccy] = round4((cash[ccy] ?? 0) + spending)
	cash[base] = round4((cash[base] ?? 0) - costBase)
	return { ...account, cash }
}

/** 抓行情 + 算账户视图。symbols 只含持仓与自选，绝不多打请求。 */
async function valueAccount({ state, config, chain, extraSymbols = [] }) {
	const symbols = unionSymbols(holdingSymbols(state.account), extraSymbols)
	if (!symbols.length) return accountView({ state, config, quotes: [] })
	const markets = marketSnapshot()
	const ttlMs = ttlFor(symbols, chain, markets)
	const envelope = await chain.getQuotes(symbols, { ttlMs })
	return accountView({ state, config, quotes: envelope.quotes ?? [] })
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
 * 单笔下单的完整流程：撮合 → 写哈希账本 → 重估 → 追加净值点。
 *
 * `/order`（手动）与 `/decide`（预设策略 / 以后的 LLM）共用这一条路径 —— ADR-003 的要求：
 * 不管 intent 是谁产出的，撮合与记账只能有一份代码。
 * 返回的 `state` 是**尚未落盘**的新状态，提交时机交给调用方
 * （/order 一单一次；/decide 一轮可能好几单，攒完只写一次盘）。
 *
 * @param {object} input
 * @param {object} input.raw 委托（symbol / side / qty|notional / type / limitPrice / reason）
 * @param {object} input.state 当前 state（未提交）
 * @param {object} input.config 配置
 * @param {object} input.chain 行情降级链
 * @param {{strategyId?: string, reason?: string}} [input.origin] 这笔单是谁下的
 * @returns {Promise<{ok: boolean, reject?: object, fill?: object, state: object, account?: object}>}
 */
async function executeOrder({ raw, state, config, chain, origin = {} }) {
	const symbol = normalizeList([String(raw?.symbol ?? "")]).symbols[0]
	if (!symbol) {
		return { ok: false, reject: { code: "unknown-symbol", message: "只认得 us: / sh: / sz: / hk: 开头的股票代码" }, state }
	}
	const markets = marketSnapshot()
	const fetched = await chain.getQuotes([symbol], { ttlMs: ttlFor([symbol], chain, markets) })
	const quote = (fetched.quotes ?? []).find((row) => row.symbol === symbol) ?? null
	const base = state.account.base
	const fxTable = normalizeFx(config.fx)
	const quoteCcy = quote?.currency ?? base
	const autoConvert = config.currencyMode !== "per-market" && quoteCcy !== base
	const accountForMatch = autoConvert ? withConvertibleCash({ account: state.account, ccy: quoteCcy, fx: fxTable }) : state.account
	const result = matchOrder({ order: { ...raw, symbol }, quote, account: accountForMatch, config, now: Date.now() })
	// 拒单是正经结果：把当前 state 原样带回去，让调用方自己决定怎么回话
	if (!result.ok) return { ok: false, reject: result.reject, state }
	const draft = {
		...result.fill,
		mode: "live",
		strategyId: typeof origin.strategyId === "string" && origin.strategyId ? origin.strategyId : "manual",
		reason: typeof origin.reason === "string" ? origin.reason.slice(0, 120) : "",
		ts: Date.now(),
	}
	const appended = appendTrade(state.ledger, draft)
	let account = applyTrade(state.account, appended.record)
	if (autoConvert && result.fill.side === "buy") {
		account = settleConversion({ account, ccy: quoteCcy, spending: -result.fill.cashDelta, fx: fxTable })
	}
	let next = { ...state, account, ledger: appended.ledger }
	const valued = await valueAccount({ state: next, config, chain })
	next = appendNavPoint(next, { ts: Date.now(), nav: valued.nav, cash: valued.cash, marketValue: valued.marketValue, base: valued.base })
	return { ok: true, fill: result.fill, state: next, account: valued }
}

/**
 * 路由处理器。读接口为主，唯一的写接口是配置补丁。
 * @param {object} deps
 */
function makeHandler(deps) {
	const { version, probePet, chain, store, books, ctx } = deps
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
				const current = books.get()
				const symbols = resolveSymbols(query, state.config)
				// 持仓也要行情才能估值：并进同一次请求，别为账本多打一轮
				const wanted = unionSymbols(symbols.symbols, holdingSymbols(current.account))
				const markets = marketSnapshot()
				const ttlMs = query.get("fresh") ? 0 : ttlFor(wanted, chain, markets)
				const quotes = await chain.getQuotes(wanted, { ttlMs })
				// 账本坏了也不能让快照挂掉：账户视图单独兜底，失败就只回账本为空
				let account = null
				try {
					account = accountView({ state: current, config: state.config, quotes: quotes.quotes ?? [] })
				} catch (error) {
					account = { base: current?.account?.base ?? "CNY", error: String(error?.message ?? error) }
				}
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					version,
					stage: STAGE,
					disclaimer: DISCLAIMER,
					config: state.config,
					markets,
					quotes,
					account,
					// M3：面板一屏要看「这轮看法」，顺手带在快照里，省一次请求
					decision: Array.isArray(current.decisions) && current.decisions.length ? current.decisions[current.decisions.length - 1] : null,
					strategies: STRATEGIES,
					rejected: symbols.rejected,
				})
				return
			}

			// ------------------------------------------------ M2 撮合 / 账本 / 出入金
			if (req.method === "POST" && path === ROUTE_PREFIX + "/order") {
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const cfg = store.get().config
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const result = await executeOrder({
					raw,
					state: books.get(),
					config: cfg,
					chain,
					origin: { strategyId: "manual", reason: typeof raw.reason === "string" ? raw.reason : "手动下单" },
				})
				if (!result.ok) {
					// 拒单是正经结果：回拒绝原因 + 当前账户，让面板和宠物都能反应（docs/01 §8）
					const view = await valueAccount({ state: result.state, config: cfg, chain })
					sendJson(res, 200, { ok: false, reject: result.reject, event: "rejected", account: view, disclaimer: DISCLAIMER })
					return
				}
				const saved = books.commit(result.state)
				sendJson(res, 200, { ok: true, event: "filled", fill: result.fill, account: result.account, persisted: saved.ok, disclaimer: DISCLAIMER })
				return
			}

			// ------------------------------------------------ M3 决策（预设策略，零 token）
			if (req.method === "GET" && path === ROUTE_PREFIX + "/decide") {
				const current = books.get()
				const list = Array.isArray(current.decisions) ? current.decisions : []
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					strategy: store.get().config.strategy,
					strategies: STRATEGIES,
					last: list.length ? list[list.length - 1] : null,
					recent: list.slice(-5).reverse(),
					tokensUsed: list.reduce((sum, row) => sum + (Number(row.tokensUsed) || 0), 0),
					disclaimer: DISCLAIMER,
				})
				return
			}

			if ((req.method === "POST" || req.method === "PUT") && path === ROUTE_PREFIX + "/decide") {
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const cfg = store.get().config
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const strategyId = typeof raw.strategy === "string" && raw.strategy ? raw.strategy : cfg.strategy
				const current = books.get()
				const base = current.account.base
				const watch = filterByMarket(watchSymbols(cfg), cfg.market).slice(0, MAX_WATCHLIST)
				const markets = marketSnapshot()
				const envelope = await chain.getQuotes(watch, { ttlMs: ttlFor(watch, chain, markets) })
				const quotes = envelope.quotes ?? []
				// 护栏要 NAV：直接用这批行情算，别再为估值多打一轮请求
				const before = accountView({ state: current, config: cfg, quotes })
				const plan = planDecision({
					strategyId,
					config: cfg,
					watchlist: watch,
					quotes,
					account: current.account,
					fx: normalizeFx(cfg.fx),
					base,
					nav: before.nav,
				})
				const ts = Date.now()
				const decision = {
					id: "dec-" + ts.toString(36) + "-" + Math.random().toString(36).slice(2, 6),
					ts,
					// M3 只有手动触发（定时 / 阈值触发要等 M3.5 与 LLM 一起做，docs/12 §6）
					source: "manual",
					strategyId: plan.strategyId,
					strategyLabel: plan.strategyLabel,
					model: "builtin",
					tokensUsed: 0,
					comment: plan.comment,
					view: plan.view,
					intents: plan.intents.map((row) => ({ symbol: row.symbol, side: row.side, qty: row.qty, notional: row.notional })),
					accepted: [],
					rejected: [],
					dropped: plan.dropped.map((row) => ({
						symbol: row.symbol ?? "",
						code: row.code,
						// 护栏给的 detail（比如「一手 100 股，约 147236 元」）并进 message，面板才有话可说
						message: row.detail ? row.message + "（" + row.detail + "）" : row.message,
					})),
				}
				if (raw.dryRun === true) {
					// 只看不动：给「先看看它会买什么」留个口子，也方便测试
					sendJson(res, 200, { ok: true, dryRun: true, decision, account: before, disclaimer: DISCLAIMER })
					return
				}
				let next = current
				for (const intent of plan.intents) {
					// 逐单走 /order 的同一条路径：撮合、费用、换汇、账本、净值点全复用
					const result = await executeOrder({
						raw: intent,
						state: next,
						config: cfg,
						chain,
						origin: { strategyId: plan.strategyId, reason: intent.reason || plan.comment },
					})
					if (result.ok) {
						next = result.state
						decision.accepted.push({
							symbol: result.fill.symbol,
							side: result.fill.side,
							qty: result.fill.qty,
							price: result.fill.price,
							currency: result.fill.currency,
						})
					} else {
						decision.rejected.push({ symbol: intent.symbol, code: result.reject?.code ?? "rejected", message: result.reject?.message ?? "" })
					}
				}
				if (decision.accepted.length) {
					next = appendDecision(next, decision)
					const saved = books.commit(next)
					const view = await valueAccount({ state: next, config: cfg, chain })
					sendJson(res, 200, { ok: true, decision, account: view, persisted: saved.ok, disclaimer: DISCLAIMER })
					return
				}
				// 一单都没成交：也记一条（面板要显示「这轮为什么没动」），但不写净值点
				const record = appendDecision(next, decision)
				const saved = books.commit(record)
				sendJson(res, 200, { ok: true, decision, account: before, persisted: saved.ok, disclaimer: DISCLAIMER })
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/portfolio") {
				const state = store.get()
				const current = books.get()
				const view = await valueAccount({ state: current, config: state.config, chain })
				sendJson(res, 200, { ok: true, ts: Date.now(), disclaimer: DISCLAIMER, account: view, info: books.info() })
				return
			}

			if (req.method === "GET" && path === ROUTE_PREFIX + "/history") {
				const query = parseQuery(req)
				const limit = Math.min(200, Math.max(1, Number(query.get("limit")) || 50))
				const offset = Math.max(0, Number(query.get("offset")) || 0)
				const current = books.get()
				const records = allRecords(current.ledger).slice().reverse()
				const page = records.slice(offset, offset + limit)
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					total: records.length,
					offset,
					limit,
					trades: page.filter((row) => row.kind === "trade"),
					cashflows: page.filter((row) => row.kind === "cashflow"),
				})
				return
			}

			if (req.method === "POST" && path === ROUTE_PREFIX + "/cash") {
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const cfg = store.get().config
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const type = raw.type === "withdraw" ? "withdraw" : "deposit"
				const amount = Number(raw.amount)
				const ccy = ["CNY", "USD", "HKD"].includes(String(raw.ccy ?? "").toUpperCase()) ? String(raw.ccy).toUpperCase() : books.get().account.base
				if (!Number.isFinite(amount) || amount <= 0) {
					sendJson(res, 200, { ok: false, reject: { code: "bad-amount", message: "金额要大于 0" } })
					return
				}
				const current = books.get()
				if (type === "withdraw" && (current.account.cash[ccy] ?? 0) < amount) {
					const view = await valueAccount({ state: current, config: cfg, chain })
					sendJson(res, 200, { ok: false, reject: { code: "insufficient-cash", message: "现金不足，提不出来" }, account: view })
					return
				}
				const draft = {
					type,
					ccy,
					amount: Math.round(amount * 10000) / 10000,
					fxRate: fxRate(ccy, current.account.base, normalizeFx(cfg.fx)),
					note: typeof raw.note === "string" ? raw.note.slice(0, 60) : "",
					ts: Date.now(),
				}
				const appended = appendCashFlow(current.ledger, draft)
				const account = applyCashFlow(current.account, appended.record)
				let next = { ...current, account, ledger: appended.ledger }
				const valued = await valueAccount({ state: next, config: cfg, chain })
				next = appendNavPoint(next, { ts: Date.now(), nav: valued.nav, cash: valued.cash, marketValue: valued.marketValue, base: valued.base })
				books.commit(next)
				sendJson(res, 200, { ok: true, record: appended.record, account: valued, disclaimer: DISCLAIMER })
				return
			}

			if (req.method === "POST" && path === ROUTE_PREFIX + "/reset") {
				const body = await readJsonBody(req)
				const raw = body.ok && body.value && typeof body.value === "object" ? body.value : {}
				if (raw.confirm !== true) {
					sendJson(res, 400, { ok: false, error: "need-confirm", message: "重置会清空全部成交与出入金，请求体需带 { confirm: true }" })
					return
				}
				const cfg = store.get().config
				const base = ["CNY", "USD", "HKD"].includes(raw.base) ? raw.base : cfg.baseCurrency
				const initialCash = Number.isFinite(Number(raw.initialCash)) ? Number(raw.initialCash) : cfg.initialCash
				const fresh = createState({ base, initialCash, now: Date.now() })
				books.commit(fresh)
				const valued = await valueAccount({ state: fresh, config: cfg, chain })
				sendJson(res, 200, { ok: true, account: valued, disclaimer: DISCLAIMER })
				return
			}

			if ((req.method === "GET" || req.method === "POST") && path === ROUTE_PREFIX + "/verify") {
				const chain$ = verifyChain(books.get().ledger)
				sendJson(res, 200, { ok: true, chain: chain$, ts: Date.now() })
				return
			}

			sendJson(res, 404, {
				ok: false,
				error: "not-found",
				method: req.method,
				path,
				hint:
					"GET " + ROUTE_PREFIX + "/{ping,capabilities,config,quotes,session,snapshot,portfolio,history,verify}；POST " +
					ROUTE_PREFIX + "/{config,order,cash,reset}",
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
	// 账本与配置分开：配置是用户改的、账本是程序写的（docs/09 §2）。
	// 首次运行不写盘 —— 等真正成交 / 入金时 openStore.commit 才落 state.json。
	const books = openStore({ log: ctx?.logger ?? console, base: state.config.baseCurrency, initialCash: state.config.initialCash })
	const handler = makeHandler({ version, probePet, chain, store, books, ctx })
	ctx.effect(() => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, handler }), "dsh-stock-pet: http routes")
}

// 纯函数导出，给 test/host-smoke.mjs 直接断言
export { DISCLAIMER, ROUTE_PREFIX, STAGE, accountView, apply, cashFlowFeed, inject, name, unionSymbols }
