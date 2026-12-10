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
 *   GET  /dsh-stock-pet/hot           热门榜（东财成交额榜，三市场各一张，自带 45s 缓存）
 *   GET  /dsh-stock-pet/lookup?q=     标的搜索（名字/代码 → symbol，顺带带行情）
 *
 * M2 追加（撮合 / 账本 / 盈亏 / 出入金）：
 *   POST /dsh-stock-pet/order     下单（拒单是正经结果，回 reject.code）
 *   GET  /dsh-stock-pet/portfolio 账户四段 + 持仓 + 估值
 *   GET  /dsh-stock-pet/history   成交流水 / 出入金流水
 *   POST /dsh-stock-pet/cash      出入金
 *   POST /dsh-stock-pet/reset     重置账本（需 confirm）
 *   GET  /dsh-stock-pet/verify    哈希链自检
 *
 * 决策 / 宠物（M3 → M4）：
 *   GET  /dsh-stock-pet/decide    最近几轮决策 + 策略表 + 触发状态 + 宠物状态
 *   POST /dsh-stock-pet/decide    跑一轮（strategy / mode / text 可选；
 *                                 text = 玩家自己说的一句话 → 模型翻译成委托，docs/17）
 *   POST /dsh-stock-pet/order     手动下单（撮合、账本、净值点全走这一条）
 *
 * ⚠️ 纯娱乐插件，无任何真实交易功能：不接券商 / 交易所 / 支付渠道，
 *    不发起真实委托，不碰真实资金（docs/01 §0、docs/04 ADR-008）。
 */

import fs from "node:fs"
import { createPetProbe } from "./capabilities.js"
import { MAX_WATCHLIST, filterByMarket, loadConfig, mergePatch, sanitizeConfig, saveConfig, watchSymbols } from "./config.js"
import { planDecision, planFromIntents } from "./decision.js"
import { createFeedChain } from "./feeds/chain.js"
import { createHotBoard } from "./feeds/hot.js"
import { createSearcher } from "./feeds/search.js"
import { makeRequestGuard } from "./guard.js"
import { classifyCommand, subjectOf } from "./lookup.js"
import { marketSnapshot } from "./session.js"
import { normalizeFx, fxRate } from "./fx.js"
import { allRecords, appendCashFlow, appendTrade, verifyChain } from "./ledger.js"
import { matchOrder } from "./matching.js"
import { API_KEY_ENV, LLM_MODES, LLM_MODE_IDS, createLlmBridge } from "./llm.js"
import { COMMAND_SYSTEM_PROMPT, SYSTEM_PROMPT, buildPrompt, parseDecision } from "./llm-decision.js"
import { applyCashFlow, applyTrade, nav as computeNav, pnlSummary, positions as computePositions, settleConversion, withConvertibleCash } from "./portfolio.js"
import { appendBacktest, appendDecision, appendNavPoint, bumpLlmUsage, createState, llmUsageToday, openStore, round4 } from "./store.js"
import { TRIGGERS, createTriggerRuntime } from "./trigger.js"
import { planRiskExits } from "./risk.js"
import { createPetBridge } from "./pet.js"
import { createKlineReader } from "./feeds/kline.js"
import { runBacktest } from "./backtest.js"
import { STRATEGIES } from "./strategies.js"
import { normalizeList, parseSymbol } from "./symbols.js"

/** 本插件全部 HTTP 路由的前缀。路由串属于本插件自有的稳定契约。 */
const ROUTE_PREFIX = "/dsh-stock-pet"

/** 稳定插件名（对应 cordis.patch.yml 的 insert id）。 */
const name = "dsh-stock-pet"

/** 阶段标记，ping 里回给前端 / 人看。随发布版本走（改版本时同步 test/live-m2.mjs 的 KNOWN_STAGES）。 */
const STAGE = "0.1.1"

/** 纯娱乐定位，随每条响应下发（ADR-008）。 */
const DISCLAIMER = "纯娱乐模拟盘 · 无真实交易功能"

/**
 * 浏览器半侧的加载轨迹（内存环形缓冲，最多 80 条）。
 * 客户端 bundle 一进来就往 /__boot 打点，用来排查「宿主加载了、页面没注册」。
 * 只存 stage/detail 两个短字符串，不含任何用户数据；重启即清空。
 */
const bootTrace = []

/**
 * 给浏览器的配置副本：把 llmApiKey 抹掉，只回「有没有存过」。
 * 面板会频繁轮询 /snapshot，key 不该出现在每一次响应里（本机也不行，页面 JS 能读到）。
 */
function publicConfig(config) {
	const source = config && typeof config === "object" ? config : {}
	return { ...source, llmApiKey: "", hasApiKey: Boolean(source.llmApiKey) }
}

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
 * 模拟盘自动换汇（ADR-014）的两个助手 withConvertibleCash / settleConversion
 * 在 M5 搬进了 lib/portfolio.js —— 回测也要按同一套口径换汇（AI 决策走同一份护栏，
 * 回测走同一份撮合，换汇没有理由例外）。这里只保留 import，不再留第二份实现。
 */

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


/** 「1.23 亿 / 4560 万」—— 回话里的成交额/市值用这一种写法。 */
function humanMoney(value) {
	if (!Number.isFinite(value)) return null
	if (Math.abs(value) >= 1e8) return (value / 1e8).toFixed(1) + " 亿"
	if (Math.abs(value) >= 1e4) return Math.round(value / 1e4) + " 万"
	return String(Math.round(value))
}

/** 一行行情文案：英伟达（us:NVDA）152.55 +1.37% */
function quoteLine(quote) {
	const digits = Number.isFinite(quote?.digits) ? quote.digits : 2
	const price = Number.isFinite(quote?.price) ? quote.price.toFixed(digits) : "—"
	const pct = Number.isFinite(quote?.changePct) ? (quote.changePct > 0 ? "+" : "") + quote.changePct.toFixed(2) + "%" : "—"
	return String(quote?.name ?? "—") + "（" + String(quote?.symbol ?? "") + "）" + price + " " + pct
}

/** 回话说「查不到」时的统一形状（仍然 ok:true —— 这是正经回答，不是接口错误）。 */
function quoteReply({ command, source, comment, view, quote, inWatchlist, matches }) {
	return {
		status: 200,
		body: {
			ok: true,
			decision: {
				id: "qry-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
				ts: Date.now(),
				source,
				strategyId: "quote-lookup",
				strategyLabel: "查行情",
				command,
				model: "builtin",
				comment,
				view: view ?? "",
				accepted: [],
				rejected: [],
				dropped: [],
				tokens: 0,
				quote: quote ?? null,
				inWatchlist: inWatchlist === true,
				matches: Array.isArray(matches) ? matches : [],
			},
			disclaimer: DISCLAIMER,
		},
	}
}

/**
 * 「查一下 Anthropic 最近的行情」——确定性回答，不调模型、不下单、不动账本。
 *
 * 三步：先在自己自选里按名字/代码找（零网络）→ 找不到就搜东财 suggest →
 * 拿到 symbol 再拉一次行情。全程失败都只是「回一句话」，绝不抛。
 */
async function answerQuoteQuery({ command, source, searcher, chain, cfg }) {
	const subject = subjectOf(command)
	if (!subject) {
		return quoteReply({ command, source, comment: "想查哪只？说个名字或代码就行（Anthropic / 600519 / 00700）", view: "查行情不花 token，也不会下单。" })
	}
	const watch = filterByMarket(watchSymbols(cfg), cfg.market)
	const lower = subject.toLowerCase()
	// 1) 自选里命中：名字包含、或代码相等
	let hit = null
	try {
		const envelope = await chain.getQuotes(watch, { ttlMs: ttlFor(watch, chain, marketSnapshot()) })
		hit = (envelope.quotes ?? []).find((quote) => {
			const name = String(quote.name ?? "").replace(/\s+/g, "")
			const code = String(quote.symbol ?? "").split(":")[1] ?? ""
			return (name && (name.includes(subject) || subject.includes(name))) || code.toLowerCase() === lower
		})
	} catch {
		hit = null
	}
	if (hit) {
		return quoteReply({
			command,
			source,
			comment: quoteLine(hit),
			view: "在自选里 · 数据源 " + String(hit.source ?? "—") + (hit.stale ? "（行情有点旧）" : ""),
			quote: hit,
			inWatchlist: true,
		})
	}
	// 2) 搜东财：名字/代码 → symbol
	let found = { items: [], error: null }
	try {
		found = await searcher.search(subject, 5)
	} catch (error) {
		found = { items: [], error: String(error?.message ?? error) }
	}
	if (!found.items.length) {
		return quoteReply({
			command,
			source,
			comment: "查不到「" + subject + "」这只票",
			view: found.error ? "搜索接口没响应：" + found.error + "（不影响别的功能）" : "换个写法试试：美股直接给代码（NVDA），A股给 6 位代码（600519），港股给 5 位（00700）。",
		})
	}
	const best = found.items[0]
	let quote = null
	try {
		const envelope = await chain.getQuotes([best.symbol], { ttlMs: 0 })
		quote = (envelope.quotes ?? [])[0] ?? null
	} catch {
		quote = null
	}
	const others = found.items.slice(1, 4).map((item) => item.name + "（" + item.symbol + "）")
	const lines = []
	if (quote) {
		const turnover = humanMoney(Number(quote.turnover))
		lines.push("不在自选里 · 点「＋」把它加进自选后，宠物才会考虑它")
		if (turnover) lines.push("成交额 " + turnover)
		if (quote.source) lines.push("数据源 " + quote.source)
	} else {
		lines.push("找到了这只票，但行情这会儿没取到（网络问题，过会儿再说）")
	}
	if (others.length) lines.push("相近的还有：" + others.join("、"))
	return quoteReply({
		command,
		source,
		comment: quote ? quoteLine(quote) : best.name + "（" + best.symbol + "）",
		view: lines.join(" · "),
		quote,
		inWatchlist: false,
		matches: found.items.slice(0, 3).map((item) => ({ symbol: item.symbol, name: item.name })),
	})
}

/**
 * 跑一轮决策。**路由与调度器共用这一条路** —— 手动点、定时跑、波动触发，走的都是它，
 * 区别只有传进来的 `source` 与 `mode`。
 *
 * @param {object} input
 * @param {object} input.books 账本 store
 * @param {object} input.store 配置 store
 * @param {object} input.chain 行情降级链
 * @param {object} input.llm LLM 桥
 * @param {string} [input.source] manual / schedule / threshold（写进 Decision.source）
 * @param {string} [input.mode] 临时覆盖 config.llmMode
 * @param {string} [input.strategyId] 临时覆盖 config.strategy
 * @param {string} [input.command] 玩家自己说的一句话（自然语言下单，走 COMMAND_SYSTEM_PROMPT，docs/17）
 * @param {boolean} [input.dryRun]
 * @returns {Promise<{status: number, body: object}>}
 */
async function runDecision({ books, store, chain, llm, pet, searcher, source = "manual", mode, strategyId, command, dryRun = false }) {
	const cfg = store.get().config
	const resolvedMode = LLM_MODE_IDS.includes(mode) ? mode : cfg.llmMode
	const resolvedStrategy = typeof strategyId === "string" && strategyId ? strategyId : cfg.strategy
	// 玩家自己开口那一档（docs/17）：要理解人话就必须有模型。
	// AI 没开就**直接回绝**，绝不偷偷拿预设策略替他把单下了 —— 他说「把茅台卖了」，
	// 我们却按定投买一圈，这比不干活糟糕得多。
	const rawCommand = typeof command === "string" ? command.trim().slice(0, 400) : ""
	// 「说一句」先过确定性分流（M6.5）：查行情不走模型、不下单、不花 token，
	// 所以它排在「AI 没开就回绝」之前 —— AI 关着也能查（用户 2026-12-01 撞到的就是这个场景）。
	if (rawCommand && classifyCommand(rawCommand) !== "trade") {
		return answerQuoteQuery({ command: rawCommand, source, searcher, chain, cfg })
	}
	if (rawCommand && resolvedMode === "off") {
		return {
			status: 200,
			body: {
				ok: false,
				code: "ai-off",
				command: rawCommand,
				message: "听不懂人话：AI 决策还没开（设置 → 模拟炒股 → AI 决策方式，现在是「不启用」）。这句话没有下单。",
				disclaimer: DISCLAIMER,
			},
		}
	}
	const current = books.get()
	const base = current.account.base
	const watch = filterByMarket(watchSymbols(cfg), cfg.market).slice(0, MAX_WATCHLIST)
	const markets = marketSnapshot()
	const envelope = await chain.getQuotes(watch, { ttlMs: ttlFor(watch, chain, markets) })
	const quotes = envelope.quotes ?? []
	// 护栏要 NAV：直接用这批行情算，别再为估值多打一轮请求
	const before = accountView({ state: current, config: cfg, quotes })
	// 风控先于策略与模型：止盈止损是全确定性的，不该取决于这一轮谁在拿主意
	const riskIntents = planRiskExits({ account: current.account, quotes, rules: cfg })
	const shared = {
		config: cfg,
		watchlist: watch,
		quotes,
		account: current.account,
		fx: normalizeFx(cfg.fx),
		base,
		nav: before.nav,
		riskIntents,
		// 分批止盈要从账本数「这只已经卸过几档」（strategies.js 的 countSoldTiers）
		ledger: current.ledger,
	}

	let plan = null
	let llmRun = null
	if (resolvedMode === "off") {
		plan = planDecision({ ...shared, strategyId: resolvedStrategy })
	} else {
		const usage = llmUsageToday(current)
		const budget = Math.max(0, Number(cfg.dailyCallBudget) || 0)
		if (budget > 0 && usage.calls >= budget) {
			return {
				status: 200,
				body: {
					ok: false,
					code: "budget-exhausted",
					message: "今天的 AI 调用额度用完了（" + usage.calls + "/" + budget + "），可在设置里调高或等明天",
					usage,
					budget,
					disclaimer: DISCLAIMER,
				},
			}
		}
		const trades = allRecords(current.ledger)
			.filter((row) => row.kind === "trade")
			.slice(-5)
			.reverse()
		// 有原话就把原话喂进去，并换一套「允许卖 / 看不懂要反问」的系统提示
		const prompt = buildPrompt({ config: cfg, account: before, quotes, trades, now: Date.now(), command: rawCommand || undefined })
		let call = await llm.complete({ mode: resolvedMode, config: cfg, system: rawCommand ? COMMAND_SYSTEM_PROMPT : SYSTEM_PROMPT, prompt })
		let parsed = call.ok ? parseDecision(call.text) : { ok: false, code: call.code, message: call.message }
		let calls = 1
		let tokens = Number(call.usage?.total) || 0
		if (call.ok && !parsed.ok) {
			// 解析失败重试 1 次（docs/12 §6），再失败就跳过本轮 —— 宁可不动，不要瞎动
			call = await llm.complete({ mode: resolvedMode, config: cfg, system: SYSTEM_PROMPT, prompt: prompt + "\n\n上一次输出没法解析成 JSON。请严格只输出那个 JSON 对象。" })
			parsed = call.ok ? parseDecision(call.text) : { ok: false, code: call.code, message: call.message }
			calls += 1
			tokens += Number(call.usage?.total) || 0
		}
		llmRun = { mode: resolvedMode, calls, tokens, provider: String(call.provider ?? ""), model: String(call.model ?? ""), ms: Number(call.ms) || 0 }
		if (!parsed.ok) {
			const next = bumpLlmUsage(current, { calls, tokens })
			books.commit(next)
			return {
				status: 200,
				body: { ok: false, code: parsed.code ?? "llm-failed", message: parsed.message ?? "模型这一轮没给出可用结果", llm: llmRun, usage: llmUsageToday(next), disclaimer: DISCLAIMER },
			}
		}
		// 「只让它说」：订单仍由预设策略出（含风控），模型只贡献 comment/view —— 最便宜的试水方式
		const advisory = cfg.llmAdvisory === true
		if (rawCommand) {
			// 玩家自己开的单：模型给的 orders 就是他这句话的直接翻译（风控单仍排前面）。
			// 这一档不吃 llmAdvisory —— 他都开口了，还只点评不下单就是耍人。
			plan = planFromIntents({
				intents: riskIntents.concat(parsed.decision.orders),
				comment: parsed.decision.comment,
				view: parsed.decision.view,
				source: "llm",
				strategyId: "llm-command",
				strategyLabel: "听懂你说的",
				...shared,
			})
		} else if (advisory) {
			const presetPlan = planDecision({ ...shared, strategyId: resolvedStrategy })
			plan = {
				...presetPlan,
				comment: parsed.decision.comment || presetPlan.comment,
				view: parsed.decision.view || presetPlan.view,
				source: "llm",
				strategyId: "llm-advisory",
				strategyLabel: "模型点评 + 策略下单",
			}
		} else {
			plan = planFromIntents({
				// 风控意图排在模型订单之前：该止盈止损的先卖掉，再谈模型想买什么
				intents: riskIntents.concat(parsed.decision.orders),
				comment: parsed.decision.comment,
				view: parsed.decision.view,
				source: "llm",
				strategyId: "llm",
				strategyLabel: "模型决策 · " + resolvedMode,
				...shared,
			})
		}
	}
	const ts = Date.now()
	const decision = {
		id: "dec-" + ts.toString(36) + "-" + Math.random().toString(36).slice(2, 6),
		ts,
		// manual=人点的 / schedule=定时与开收盘 / threshold=波动触发（docs/12 §5 的契约）
		source: typeof source === "string" && source ? source : "manual",
		strategyId: plan.strategyId,
		strategyLabel: plan.strategyLabel,
		// 只有「玩家自己开口」那一轮才有原话；面板据此显示「它把你的话听成什么」
		command: rawCommand,
		model: resolvedMode === "off" ? "builtin" : llmRun?.provider ? llmRun.provider + "/" + llmRun.model : resolvedMode,
		tokensUsed: llmRun?.tokens ?? 0,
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
	const withUsage = (state) => (llmRun ? bumpLlmUsage(state, { calls: llmRun.calls, tokens: llmRun.tokens }) : state)

	if (dryRun) {
		// 只看不动：给「先看看它会买什么」留个口子，也方便测试；模型调用照样记账（钱已经花了）
		const next = withUsage(current)
		if (llmRun) books.commit(next)
		return { status: 200, body: { ok: true, dryRun: true, decision, account: before, llm: llmRun, usage: llmUsageToday(next), disclaimer: DISCLAIMER } }
	}
	let next = current
	let riskFills = 0
	for (const intent of plan.intents) {
		// 逐单走 /order 的同一条路径：撮合、费用、换汇、账本、净值点全复用
		const result = await executeOrder({
			raw: intent,
			state: next,
			config: cfg,
			chain,
			// intent 自己带的 strategyId 优先：风控卖单记 stop-loss / take-profit，
			// 策略买单记 dca，模型单记 llm —— 事后翻账本才知道每笔是谁下的
			origin: { strategyId: intent.strategyId || plan.strategyId, reason: intent.reason || plan.comment },
		})
		if (result.ok) {
			next = result.state
			if (intent.strategyId === "stop-loss" || intent.strategyId === "take-profit") riskFills += 1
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
	// 风控真的动了手：台词换成风控自己的，别再念策略那句「躺着最舒服」
	if (riskFills > 0 && plan.source !== "llm") {
		decision.comment = "止盈止损动了 " + riskFills + " 笔，先落袋"
	}
	// 宠物表演：成交就庆祝，没成交也让它说一句（失败只降级，不影响决策结果）
	const announce = async () => {
		if (cfg.petEnabled === false || !pet) return
		try {
			await pet.announce(decision, { speak: cfg.petVoice === true })
		} catch {
			/* 宠物通道出问题不许影响账本 */
		}
	}
	if (decision.accepted.length) {
		next = withUsage(appendDecision(next, decision))
		const saved = books.commit(next)
		const view = await valueAccount({ state: next, config: cfg, chain })
		await announce()
		return { status: 200, body: { ok: true, decision, account: view, persisted: saved.ok, llm: llmRun, usage: llmUsageToday(next), disclaimer: DISCLAIMER } }
	}
	// 一单都没成交：也记一条（面板要显示「这轮为什么没动」），但不写净值点
	const record = withUsage(appendDecision(next, decision))
	const saved = books.commit(record)
	await announce()
	return { status: 200, body: { ok: true, decision, account: before, persisted: saved.ok, llm: llmRun, usage: llmUsageToday(record), disclaimer: DISCLAIMER } }
}

/**
 * 路由处理器。读接口为主，唯一的写接口是配置补丁。
 * @param {object} deps
 */
function makeHandler(deps) {
	const { version, probePet, chain, store, books, ctx, llm, trigger, pet, menu, onDecision, klines, backtest, hotBoard, searcher, guard } = deps
	return async function handle(req, res, peer) {
		// 来源闸门先于一切路由逻辑（docs/23）：宿主 0.2.3+ 会先过自己的准入，
		// 更早的宿主没有任何检查 —— 那时这道栅栏是唯一一层。
		let blocked = null
		try {
			blocked = typeof guard === "function" ? guard(req, peer) : null
		} catch {
			// 闸门自己出问题就当作拒绝：宁可不服务，也不把写接口裸奔（硬约束 6 的另一面）
			blocked = { status: 403, reason: "guard-error" }
		}
		if (blocked) {
			sendJson(res, blocked.status ?? 403, { ok: false, error: blocked.reason ?? "forbidden", disclaimer: DISCLAIMER })
			return
		}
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
				sendJson(res, 200, { ok: true, ts: Date.now(), config: publicConfig(state.config), warnings: state.warnings, file: state.file, existed: state.existed })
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
				sendJson(res, 200, { ok: true, ts: Date.now(), config: publicConfig(sanitized.config), warnings: sanitized.warnings, rejected: sanitized.rejected })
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

			// 标的搜索：GET /lookup?q=Anthropic&limit=5
			// 只回「名字 → symbol」（顺带把前几只的行情带上），面板/调试都用得着
			if (req.method === "GET" && path === ROUTE_PREFIX + "/lookup") {
				const query = parseQuery(req)
				const text = String(query.get("q") ?? "").trim()
				const limit = query.get("limit") ?? 5
				const found = await searcher.search(text, limit, { fresh: Boolean(query.get("fresh")) })
				const symbols = found.items.map((item) => item.symbol)
				let quotes = []
				if (symbols.length) {
					try {
						const envelope = await chain.getQuotes(symbols, { ttlMs: 0 })
						quotes = envelope.quotes ?? []
					} catch {
						quotes = []
					}
				}
				sendJson(res, 200, { ok: true, ts: Date.now(), disclaimer: DISCLAIMER, query: found.query, cached: found.cached, error: found.error, matches: found.items, quotes })
				return
			}

			// 热门榜：GET /hot?market=cn|hk|us&limit=8&fresh=1
			// 失败也回 200（ok:true + error + 空列表/上一批），面板只显示一行说明，不弹错
			if (req.method === "GET" && path === ROUTE_PREFIX + "/hot") {
				const query = parseQuery(req)
				const hotConfig = store.get().config
				const board = await hotBoard.get(query.get("market") ?? hotConfig.hotBoardMarket, query.get("limit") ?? hotConfig.hotBoardCount, {
					fresh: Boolean(query.get("fresh")),
				})
				sendJson(res, 200, { ok: true, ts: Date.now(), disclaimer: DISCLAIMER, ...board })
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
					config: publicConfig(state.config),
					markets,
					quotes,
					account,
					// M5 净值曲线：只带最近 120 个点（账本里最多留几百），面板直接画折线。
					// 点只在成交 / 出入金时追加（docs/10 已知限制 6），所以线是「有事才动」的台阶状曲线。
					curve: (Array.isArray(current.navHistory) ? current.navHistory : []).slice(-120).map((point) => ({ ts: point.ts, nav: point.nav })),
					// M3：面板一屏要看「这轮看法」，顺手带在快照里，省一次请求
					decision: Array.isArray(current.decisions) && current.decisions.length ? current.decisions[current.decisions.length - 1] : null,
					strategies: STRATEGIES,
					// 面板要用到的硬上限：自选满了就给「＋」按钮置灰（不靠前端写死 20）
					limits: { watchlist: MAX_WATCHLIST },
					// 菜单点了「说一句就下单」但还没说 → 面板据此展开并聚焦输入框
					pendingPrompt: typeof menu?.pending === "function" ? menu.pending() : null,
					// M3.5：决策方式（不含任何 key；面板据此决定按钮文案与额度提示）
					llm: {
						mode: state.config.llmMode,
						modes: LLM_MODES,
						provider: state.config.llmProvider,
						model: state.config.llmModel,
						advisory: state.config.llmAdvisory === true,
						usage: llmUsageToday(current),
						budget: Math.max(0, Number(state.config.dailyCallBudget) || 0),
					},
					trigger: {
						id: state.config.decisionTrigger,
						list: TRIGGERS,
						intervalMin: state.config.decisionIntervalMin,
						thresholdPct: state.config.volatilityThresholdPct,
						autoLlmAck: state.config.autoLlmAck === true,
						last: typeof trigger?.status === "function" ? trigger.status() : null,
					},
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

			// ------------------------------------------------ M3 / M3.5 决策（预设策略 or 模型）
			if (req.method === "GET" && path === ROUTE_PREFIX + "/decide") {
				const current = books.get()
				const cfg = store.get().config
				const list = Array.isArray(current.decisions) ? current.decisions : []
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					strategy: cfg.strategy,
					strategies: STRATEGIES,
					pendingPrompt: typeof menu?.pending === "function" ? menu.pending() : null,
					menuLabels: Array.isArray(menu?.labels) ? menu.labels : [],
					// M4：触发层状态（定时/开收盘/波动）。manual 时 reason 就是「等你自己点」。
					trigger: {
						id: cfg.decisionTrigger,
						list: TRIGGERS,
						intervalMin: cfg.decisionIntervalMin,
						thresholdPct: cfg.volatilityThresholdPct,
						autoLlmAck: cfg.autoLlmAck === true,
						last: typeof trigger?.status === "function" ? trigger.status() : null,
					},
					llm: {
						mode: cfg.llmMode,
						modes: LLM_MODES,
						provider: cfg.llmProvider,
						model: cfg.llmModel,
						advisory: cfg.llmAdvisory === true,
						usage: llmUsageToday(current),
						budget: Math.max(0, Number(cfg.dailyCallBudget) || 0),
					},
					last: list.length ? list[list.length - 1] : null,
					recent: list.slice(-5).reverse(),
					// M4：宠物表演通道的最近一次结果（隐藏 / 不在 / 正常都能看出来）
					pet: typeof pet?.status === "function" ? pet.status() : null,
					tokensUsed: list.reduce((sum, row) => sum + (Number(row.tokensUsed) || 0), 0),
					disclaimer: DISCLAIMER,
				})
				return
			}

			// ------------------------------------------------ M3.5 LLM 决策方式（可选，会花 token）
			if (req.method === "GET" && path === ROUTE_PREFIX + "/llm") {
				const cfg = store.get().config
				const current = books.get()
				// provider/model 目录就是 DSH「设置 → 模型」里那几组（含用户自建的自定义接口）
				const options = await llm.options()
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					mode: cfg.llmMode,
					modes: LLM_MODES,
					options,
					session: llm.currentSelection(),
					provider: cfg.llmProvider,
					model: cfg.llmModel,
					baseUrl: cfg.llmBaseUrl,
					// 只回「有没有」，绝不把 key 回给前端
					hasApiKey: Boolean(cfg.llmApiKey),
					apiKeyEnv: API_KEY_ENV,
					advisory: cfg.llmAdvisory === true,
					temperature: cfg.llmTemperature,
					maxTokens: cfg.llmMaxTokens,
					usage: llmUsageToday(current),
					budget: Math.max(0, Number(cfg.dailyCallBudget) || 0),
					disclaimer: DISCLAIMER,
				})
				return
			}

			if (req.method === "POST" && path === ROUTE_PREFIX + "/llm/test") {
				// 真发一次最小请求：面板上的按钮写明了「会花一点点 token」
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const cfg = store.get().config
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const mode = LLM_MODE_IDS.includes(raw.mode) ? raw.mode : cfg.llmMode
				if (mode === "off") {
					sendJson(res, 200, { ok: false, code: "mode-off", message: "还没选决策方式（默认就是「不启用」）" })
					return
				}
				const usage = llmUsageToday(books.get())
				const budget = Math.max(0, Number(cfg.dailyCallBudget) || 0)
				if (budget > 0 && usage.calls >= budget) {
					sendJson(res, 200, { ok: false, code: "budget-exhausted", message: "今天的额度用完了（" + usage.calls + "/" + budget + "）", usage, budget })
					return
				}
				const result = await llm.complete({ mode, config: cfg, system: "你是一个连通性测试端点。", prompt: "只回复四个字：连通正常" })
				const next = bumpLlmUsage(books.get(), { tokens: result.usage?.total ?? 0 })
				books.commit(next)
				sendJson(res, 200, {
					ok: result.ok === true,
					mode,
					provider: result.provider ?? "",
					model: result.model ?? "",
					text: String(result.text ?? "").slice(0, 200),
					usage: result.usage ?? null,
					ms: result.ms ?? 0,
					code: result.code,
					message: result.message,
					usageToday: llmUsageToday(next),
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
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const result = await runDecision({
					books,
					store,
					chain,
					llm,
					pet,
					searcher,
					source: typeof raw.source === "string" && raw.source ? raw.source : "manual",
					mode: raw.mode,
					strategyId: raw.strategy,
					// 自然语言下单：text 是正文，command 兼容旧写法
					command: typeof raw.text === "string" ? raw.text : typeof raw.command === "string" ? raw.command : undefined,
					dryRun: raw.dryRun === true,
				})
				// 人已经动过手了：把「等你说话」的信号清掉，别让面板一直闪
				if (typeof menu?.clear === "function") menu.clear()
				// 记一次决策时间（定时播报那套要避让刚说的话）
				if (result.body?.decision && typeof onDecision === "function") onDecision()
				sendJson(res, result.status, result.body)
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

			// ---------------------------------------------------------------- 回测（M5）
			//
			// 「快进」不是另写一套交易逻辑，而是把历史日线喂给**同一个撮合器**
			// （lib/backtest.js 里逐日跑 risk → strategy → guardrail → matchOrder）。
			// 三条边界：只跑预设策略（零 token）、不写盘、不动真实账本。
			if (req.method === "POST" && path === ROUTE_PREFIX + "/backtest") {
				const body = await readJsonBody(req)
				if (!body.ok) {
					sendJson(res, 400, { ok: false, error: body.reason })
					return
				}
				const raw = body.value && typeof body.value === "object" ? body.value : {}
				const cfg = store.get().config
				const days = Math.max(2, Math.min(250, Math.trunc(Number(raw.days) || Number(cfg.backtestDays) || 60)))
				const strategyId = typeof raw.strategyId === "string" && raw.strategyId ? raw.strategyId : cfg.strategy
				const picked =
					Array.isArray(raw.symbols) && raw.symbols.length
						? normalizeList(raw.symbols.map((item) => String(item))).symbols
						: filterByMarket(watchSymbols(cfg), cfg.market)
				const wanted = picked.slice(0, 20)
				if (!wanted.length) {
					sendJson(res, 200, { ok: false, code: "no-symbols", message: "自选股是空的，没东西可回测", disclaimer: DISCLAIMER })
					return
				}
				const started = Date.now()
				const batch = await klines.getMany(wanted, { days: Math.max(days, 120), fresh: raw.fresh === true })
				const result = runBacktest({
					barsBySymbol: batch.barsBySymbol,
					config: cfg,
					strategyId,
					days,
					initialCash: raw.initialCash,
				})
				const payload = {
					ok: result.ok === true,
					ts: Date.now(),
					elapsedMs: Date.now() - started,
					days,
					strategyId,
					requested: wanted,
					missing: batch.errors,
					result: result.ok ? result : null,
					code: result.ok ? null : result.code,
					message: result.ok ? null : result.message,
					note: "回测只跑预设策略（零 token），用独立账户与独立账本，不碰真实模拟盘",
					disclaimer: DISCLAIMER,
				}
				if (result.ok) {
					backtest.last = { at: payload.ts, days, strategyId, result }
					// 留档到 state.json（v2 起）：宿主重启后还能回答「上个月那两次跑成什么样」
					const archived = appendBacktest(books.get(), {
						at: payload.ts,
						strategyId: result.strategyId,
						strategyLabel: result.strategyLabel,
						days: result.days,
						base: result.base,
						initialCash: result.initialCash,
						startDate: result.startDate,
						endDate: result.endDate,
						trades: result.metrics.trades,
						chainOk: result.ledger?.chainOk === true,
						metrics: result.metrics,
					})
					books.commit(archived)
				}
				sendJson(res, 200, payload)
				return
			}

			// 上次的回测结果：刷新页面不必重跑（60 天 × 20 只是要抓一回日线的）
			if (req.method === "GET" && path === ROUTE_PREFIX + "/backtest") {
				const stored = books.get()
				sendJson(res, 200, {
					ok: true,
					ts: Date.now(),
					last: backtest.last,
					// 留档（v2）：只存摘要，按时间正序，面板倒着显示最近几次
					history: Array.isArray(stored.backtests) ? stored.backtests : [],
					kline: klines.inspect(),
					disclaimer: DISCLAIMER,
				})
				return
			}

			// K 线缩略图：只回紧凑字段（date/open/high/low/close），缺数据的标的进 errors 而不是整条失败
			if (req.method === "GET" && path === ROUTE_PREFIX + "/kline") {
				const query = parseQuery(req)
				const cfg = store.get().config
				const raw = query.get("symbols")
				const picked = raw
					? normalizeList(String(raw).split(",")).symbols
					: filterByMarket(watchSymbols(cfg), cfg.market)
				const days = Math.max(2, Math.min(250, Math.trunc(Number(query.get("days")) || Number(cfg.backtestDays) || 60)))
				const wanted = picked.slice(0, 20)
				const batch = await klines.getMany(wanted, { days })
				const bars = {}
				for (const [symbol, list] of Object.entries(batch.barsBySymbol)) {
					bars[symbol] = list.slice(-days).map((bar) => ({
						date: bar.date,
						open: bar.open,
						high: bar.high,
						low: bar.low,
						close: bar.close,
					}))
				}
				sendJson(res, 200, { ok: true, ts: Date.now(), days, bars, names: batch.names, errors: batch.errors, disclaimer: DISCLAIMER })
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
					"GET " + ROUTE_PREFIX + "/{ping,capabilities,config,quotes,session,snapshot,hot,lookup,portfolio,history,verify,kline,backtest}；POST " +
					ROUTE_PREFIX + "/{config,order,cash,reset,decide,llm/test,backtest}",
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
	// 热门榜（M6）：与行情主链完全独立的一条路 —— 只用来「发现候选」，不参与估值
	const hotBoard = createHotBoard()
	// 标的搜索（M6.5）：面板「查一下 Anthropic」这条路要用它把名字翻成 symbol
	const searcher = createSearcher()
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
	const llm = createLlmBridge(ctx)
	// 宠物表演通道（M4）：只走 dsh-pet 已暴露的 HTTP 路由，不在就安静降级
	const pet = createPetBridge({ ctx, petId: state.config.petId })
	/**
	 * 触发层：每 30 秒醒一次，问「该不该跑一轮」。manual 时它什么都不做。
	 * 定时器用 ctx.interval（cordis timer），跟着插件 fiber 一起没（docs/01 §5）。
	 */
	const trigger = createTriggerRuntime({
		ctx,
		tickMs: 30_000,
		getContext: async () => {
			const cfg = state.config
			const markets = marketSnapshot()
			if (cfg.decisionTrigger === "manual") return { trigger: "manual", config: cfg, markets, quotes: [] }
			const watch = filterByMarket(watchSymbols(cfg), cfg.market).slice(0, MAX_WATCHLIST)
			// 行情走降级链的缓存：开市 3-5s / 休市 60s，这一拍多半是白拿
			const envelope = watch.length ? await chain.getQuotes(watch, { ttlMs: ttlFor(watch, chain, markets) }) : { quotes: [] }
			return { trigger: cfg.decisionTrigger, config: cfg, markets, quotes: envelope.quotes ?? [] }
		},
		onFire: async ({ source, reason }) => {
			const cfg = state.config
			// 定时绝不偷偷烧 token：没勾 autoLlmAck 就只跑预设策略（零 token）
			const mode = cfg.llmMode !== "off" && cfg.autoLlmAck === true ? cfg.llmMode : "off"
			const result = await runDecision({ books, store, chain, llm, pet, source, mode })
			const body = result.body ?? {}
			const line = body.ok === true ? "成交 " + (body.decision?.accepted?.length ?? 0) + " 笔 · " + (body.decision?.comment ?? "") : (body.message ?? body.code ?? "失败")
			ctx?.logger?.info?.("[dsh-stock-pet] 自动决策（" + reason + "）→ " + line)
		},
	})
	// ---------------------------------------------------------------- 宠物右键菜单（M4 收尾）
	//
	// dsh-pet 的菜单是「第三方注册 + 轮询取点击」：POST /menu/item 注册（owner 级整体覆盖），
	// GET /menu/events 查「我这一项被点了没有」（查询即清空）。所以这里只做两件事：
	// 注册两个菜单项，然后每 5 秒问一次有没有人点。
	const MENU_LABELS = ["看看炒股", "让它决策", "说一句就下单"]
	let menuRegistered = false
	/**
	 * 「说一句就下单」被点亮的时刻（M4 收尾，docs/17）。
	 *
	 * dsh-pet 的菜单只回 label，拿不到文字 —— 所以这里只留一个「请你说话」的信号：
	 * 面板看到它就把侧栏展开、把输入框聚焦好。120 秒没下文自动过期，
	 * 免得半小时后打开面板还在那儿闪。
	 */
	let pendingPromptAt = 0
	const PROMPT_TTL_MS = 120000
	const promptPending = () => (pendingPromptAt && Date.now() - pendingPromptAt < PROMPT_TTL_MS ? { at: pendingPromptAt, ttlMs: PROMPT_TTL_MS } : null)
	/** 最近一次决策的时间：定时播报要避让，别把刚说的话盖掉。 */
	let lastDecisionAt = 0
	/** 最近一次播报账户的时间：按 petSummarySec 节流（不然 5 秒一拍会一直刷）。 */
	let lastSummaryAt = 0
	const timerService = (() => {
		try {
			return typeof ctx?.get === "function" ? ctx.get("timer") : null
		} catch {
			return null
		}
	})()

	/** 账户概览那句话（菜单「看看炒股」、面板点鱼、定时播报共用同一句，口径不分叉）。 */
	async function portfolioLine() {
		const cfg = store.get().config
		const current = books.get()
		const view = await valueAccount({ state: current, config: cfg, chain })
		const pct = Number(view.pnlPct) || 0
		return {
			line:
				"现值 " +
				(view.nav / 10000).toFixed(1) +
				" 万，" +
				(pct >= 0 ? "+" : "") +
				pct.toFixed(2) +
				"%，持仓 " +
				view.positions.length +
				" 只",
			view,
		}
	}

	/** 让宠物报一句账户概览。 */
	async function reportPortfolio(options = {}) {
		const { line } = await portfolioLine()
		return pet?.say?.(line, { anim: false, duration: options.duration })
	}

	/** 处理一次菜单点击。失败只记日志，绝不把轮询带崩。 */
	async function handleMenuClick(label) {
		try {
			if (label === "让它决策") {
				lastDecisionAt = Date.now()
				await runDecision({ books, store, chain, llm, pet, source: "manual" })
				return
			}
			if (label === "看看炒股") {
				await reportPortfolio()
			}
			if (label === "说一句就下单") {
				// 先让它开口要话，再把面板叫出来（面板只认这个时间戳，不认菜单）
				pendingPromptAt = Date.now()
				const aiOff = store.get().config.llmMode === "off"
				await pet?.say?.(
					aiOff
						? "我听不懂人话呀 —— AI 决策还没开，去设置里挑一种方式吧。"
						: "你说：买什么、卖什么？右侧面板里写一句 —— 不写我就自己拿主意。",
					{ anim: false },
				)
			}
		} catch (error) {
			ctx?.logger?.warn?.("[dsh-stock-pet] 菜单动作失败:", error?.message ?? error)
		}
	}

	/** 注册（幂等）：dsh-pet 可能比我们晚加载，失败就等下一拍再试。 */
	async function ensureMenu() {
		if (menuRegistered || typeof pet?.registerMenu !== "function") return
		try {
			const result = await pet.registerMenu(MENU_LABELS)
			menuRegistered = result.ok === true
		} catch {
			menuRegistered = false
		}
	}

	/** 一拍：确保注册 + 取一次点击。 */
	async function pollMenuOnce() {
		await ensureMenu()
		if (!menuRegistered || typeof pet?.pollMenu !== "function") return
		try {
			const result = await pet.pollMenu(0)
			if (!result.ok) {
				// unknown-owner = 菜单被清了（dsh-pet 重启），下一拍重新注册
				menuRegistered = false
				return
			}
			for (const event of result.events) await handleMenuClick(event.label)
		} catch {
			menuRegistered = false
		}
	}

	const klines = createKlineReader()
	/** 上一次回测结果（内存，重启即清）—— 面板刷新/切密度时直接复用，不重复抓日线。 */
	const backtest = { last: null }
	/**
	 * 请求闸门（docs/23）。`getOrigin()` 在端口绑定前会抛，闸门内部兜住；
	 * 反向代理 / hosts 别名用户可以走 DSH_STOCK_PET_TRUSTED_HOSTS 放行。
	 */
	const guard = makeRequestGuard({
		origin: () => ctx?.webServer?.getOrigin?.(),
		trustedHosts: String(process.env.DSH_STOCK_PET_TRUSTED_HOSTS ?? "")
			.split(",")
			.map((item) => item.trim())
			.filter(Boolean),
	})

	const handler = makeHandler({
		version,
		guard,
		probePet,
		chain,
		// 热门榜（M6）：只读、自带缓存，和行情主链互不影响
		hotBoard,
		// 标的搜索（M6.5）：「查一下 XXX」用它把名字翻成 symbol
		searcher,
		klines,
		backtest,
		store,
		books,
		ctx,
		llm,
		trigger,
		pet,
		// 菜单里「说一句就下单」的状态：GET 侧读，POST /decide 后清
		menu: { labels: MENU_LABELS, pending: promptPending, clear: () => { pendingPromptAt = 0 } },
		onDecision: () => {
			lastDecisionAt = Date.now()
		},
	})
	// auth: "required" 是宿主 0.2.3+ 的默认值，显式写出来让准入契约可见；
	// 0.2.2 及更早的宿主会忽略这个字段，保护由上面那道 guard 兜住。
	ctx.effect(() => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, auth: "required", handler }), "dsh-stock-pet: http routes")
	// 调度器只在这个 effect 里活着：插件卸载 / 热重载时定时器一起收掉
	ctx.effect(() => {
		const dispose = trigger.start()
		return () => {
			if (typeof dispose === "function") dispose()
		}
	}, "dsh-stock-pet: decision trigger")
	// 宠物定时播报：只有 petSummarySec > 0 时才轮询（默认关），刚决策过就跳过一拍
	ctx.effect(() => {
		if (!timerService || typeof timerService.interval !== "function") return () => {}
		const dispose = timerService.interval(() => {
			const seconds = Number(state.config.petSummarySec) || 0
			if (seconds <= 0 || state.config.petEnabled === false) return
			const now = Date.now()
			// 按「秒」节流：这一拍先看够不够时间，别 5 秒就刷一次
			if (lastSummaryAt > 0 && now - lastSummaryAt < seconds * 1000) return
			// 刚决策过就避让，让决策台词先说完
			if (now - lastDecisionAt < 20_000) return
			lastSummaryAt = now
			void reportPortfolio({ duration: Math.min(seconds * 1000, 15000) }).catch(() => {})
		}, 5000)
		return () => {
			if (typeof dispose === "function") dispose()
		}
	}, "dsh-stock-pet: pet summary")
	// 宠物右键菜单：每 5 秒问一次有没有被点；卸载时把自己的菜单项注销掉
	ctx.effect(() => {
		void pollMenuOnce()
		const dispose =
			timerService && typeof timerService.interval === "function"
				? timerService.interval(() => {
						void pollMenuOnce()
					}, 5000)
				: null
		return () => {
			if (typeof dispose === "function") dispose()
			void pet?.clearMenu?.()
		}
	}, "dsh-stock-pet: pet menu")
}

// 纯函数导出，给 test/host-smoke.mjs 直接断言
export { DISCLAIMER, ROUTE_PREFIX, STAGE, accountView, apply, cashFlowFeed, inject, name, publicConfig, unionSymbols }
