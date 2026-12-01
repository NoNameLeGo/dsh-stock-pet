/**
 * 账本持久化（M2）
 *
 * 只此一处碰 state.json。matching / ledger / portfolio 三个纯模块都不许 import node:fs，
 * 落盘全部收口在这里，理由：纯模块才好测、才好重放（回测与实盘共用同一账本格式）。
 *
 * 文件：$DSH_HOME/dsh-stock-pet/state.json（路径只由 lib/paths.js 提供）
 * 写盘：同目录临时文件 -> fsync -> rename（照 lib/config.js 的做法，半路断电不会写坏）
 * 容错：文件损坏 / 版本不符 -> 原文件改名成 state.json.corrupt-<ts> 留证据，然后回落空账本。
 *       绝不抛异常（AGENTS.md 硬约束 6：账本坏了也不能拖垮会话）。
 */

import fs from "node:fs"
import path from "node:path"
import { CURRENCIES } from "./fx.js"
import { pluginDataDir, statePath } from "./paths.js"

/** 状态文件版本。字段结构有破坏性变化时 +1，并在 sanitizeState 里做迁移。 */
const STATE_VERSION = 1

/** NAV 历史环形上限（盘中每次成交 + 每次估值都会追加一点，别让它无限长）。 */
const MAX_NAV_POINTS = 2000

/** 决策记录环形上限（M3）：面板只需要「最近几轮」，账本不该被决策日志撑大。 */
const MAX_DECISIONS = 20

/** 保留 4 位小数，抹掉浮点尾巴（0.1+0.2 那种）。 */
function round4(value) {
	const num = Number(value)
	if (!Number.isFinite(num)) return 0
	return Math.round(num * 10000) / 10000
}

/** 三币种表：缺的补 0，非法值补 0。 */
function currencyTable(input) {
	const source = input && typeof input === "object" ? input : {}
	const table = {}
	for (const ccy of CURRENCIES) table[ccy] = round4(Number.isFinite(Number(source[ccy])) ? Number(source[ccy]) : 0)
	return table
}

/** 空账户。initialCash 是单个数字（本位币）或三币种表。 */
function emptyAccount({ base = "CNY", initialCash = 200000, now = Date.now() } = {}) {
	const seed = typeof initialCash === "number" ? { [base]: initialCash } : currencyTable(initialCash)
	const opening = currencyTable(seed)
	return {
		base,
		startedAt: now,
		initialCash: { ...opening },
		cash: { ...opening },
		realized: currencyTable({}),
		netDeposit: { ...opening },
		holdings: {},
	}
}

/** 空账本（形状必须与 lib/ledger.js 的 createLedger 一致）。 */
function emptyLedger() {
	return { seq: 0, lastHash: "", trades: [], cashflows: [] }
}

/** 空状态。 */
function createState({ base = "CNY", initialCash = 200000, now = Date.now() } = {}) {
	return {
		version: STATE_VERSION,
		createdAt: now,
		updatedAt: now,
		account: emptyAccount({ base, initialCash, now }),
		ledger: emptyLedger(),
		navHistory: [],
		// M3：最近几轮决策（面板「本轮看法」用）。不参与账本哈希 —— 决策不是成交。
		decisions: [],
		// M3.5：AI 决策的每日用量（按本地日期归零）。只统计，不算钱。
		llmUsage: { date: "", calls: 0, tokens: 0 },
	}
}

/** 本地日期（YYYY-MM-DD）；用量按天归零，跨时区以本机为准。 */
function localDay(now = Date.now()) {
	const date = new Date(now)
	const pad = (value) => String(value).padStart(2, "0")
	return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate())
}

/** 今天的用量（读，不改）。 */
function llmUsageToday(state, now = Date.now()) {
	const usage = state?.llmUsage
	const day = localDay(now)
	if (!usage || usage.date !== day) return { date: day, calls: 0, tokens: 0 }
	return { date: day, calls: Math.max(0, Math.trunc(Number(usage.calls) || 0)), tokens: Math.max(0, Math.trunc(Number(usage.tokens) || 0)) }
}

/** 记一次调用（跨天自动归零）。返回新 state。 */
function bumpLlmUsage(state, { calls = 1, tokens = 0, now = Date.now() } = {}) {
	const current = llmUsageToday(state, now)
	const addCalls = Math.max(1, Math.trunc(Number(calls) || 1))
	const addTokens = Math.max(0, Math.trunc(Number(tokens) || 0))
	return {
		...state,
		llmUsage: { date: current.date, calls: current.calls + addCalls, tokens: current.tokens + addTokens },
	}
}

/** 决策记录归一：只留契约里的字段，非法条目直接丢（决策日志坏了不该影响账本）。 */
function normalizeDecisions(input) {
	const list = Array.isArray(input) ? input : []
	const out = []
	const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "")
	const rows = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [])
	for (const raw of list) {
		if (!raw || typeof raw !== "object") continue
		const ts = Number(raw.ts)
		if (!Number.isFinite(ts)) continue
		out.push({
			id: text(raw.id, 60) || "dec-" + ts.toString(36),
			ts,
			source: text(raw.source, 20) || "builtin",
			strategyId: text(raw.strategyId, 40),
			strategyLabel: text(raw.strategyLabel, 40),
			// M4 收尾：玩家自己开口那一轮记下原话，事后翻面板 / 账本才知道「它听成什么了」
			command: text(raw.command, 200),
			model: text(raw.model, 120),
			comment: text(raw.comment, 160),
			view: text(raw.view, 160),
			intents: rows(raw.intents)
				.slice(0, 20)
				.map((row) => ({ symbol: text(row.symbol, 20), side: row.side === "sell" ? "sell" : "buy", qty: round4(row.qty) || null, notional: round4(row.notional) || null })),
			accepted: rows(raw.accepted)
				.slice(0, 20)
				.map((row) => ({ symbol: text(row.symbol, 20), side: row.side === "sell" ? "sell" : "buy", qty: round4(row.qty), price: round4(row.price), currency: text(row.currency, 3) })),
			rejected: rows(raw.rejected)
				.slice(0, 20)
				.map((row) => ({ symbol: text(row.symbol, 20), code: text(row.code, 40), message: text(row.message, 120) })),
			dropped: rows(raw.dropped)
				.slice(0, 20)
				.map((row) => ({ symbol: text(row.symbol, 20), code: text(row.code, 40), message: text(row.message, 120) })),
			tokensUsed: Number.isFinite(Number(raw.tokensUsed)) ? Math.max(0, Math.trunc(Number(raw.tokensUsed))) : 0,
		})
	}
	return out.slice(-MAX_DECISIONS)
}

/** 持仓归一：数量/均价非法就丢掉这条（宁可少一条持仓，也别让 NaN 传染净值）。 */
function normalizeHoldings(input) {
	const source = input && typeof input === "object" ? input : {}
	const holdings = {}
	for (const [symbol, raw] of Object.entries(source)) {
		if (!raw || typeof raw !== "object") continue
		const qty = Number(raw.qty)
		const avgCost = Number(raw.avgCost)
		if (!Number.isFinite(qty) || !Number.isFinite(avgCost) || qty <= 0) continue
		holdings[symbol] = {
			symbol,
			qty: round4(qty),
			avgCost: round4(avgCost),
			lockedQty: round4(Number.isFinite(Number(raw.lockedQty)) ? Number(raw.lockedQty) : 0),
			lockedOn: typeof raw.lockedOn === "string" ? raw.lockedOn : "",
			openedAt: Number.isFinite(Number(raw.openedAt)) ? Number(raw.openedAt) : Date.now(),
			lastTradeAt: Number.isFinite(Number(raw.lastTradeAt)) ? Number(raw.lastTradeAt) : 0,
		}
	}
	return holdings
}

/** 账本归一：记录原样保留（哈希是自证的，别在读取时改字段）。 */
function normalizeLedger(input) {
	const source = input && typeof input === "object" ? input : {}
	const trades = Array.isArray(source.trades) ? source.trades.filter((row) => row && typeof row === "object") : []
	const cashflows = Array.isArray(source.cashflows) ? source.cashflows.filter((row) => row && typeof row === "object") : []
	const seq = Math.max(
		Number.isFinite(Number(source.seq)) ? Number(source.seq) : 0,
		...[trades, cashflows].flat().map((row) => (Number.isFinite(Number(row.seq)) ? Number(row.seq) : 0)),
	)
	return { seq, lastHash: typeof source.lastHash === "string" ? source.lastHash : "", trades, cashflows }
}

/**
 * 把磁盘上任意对象收口成合法 state。
 * 原则同 lib/config.js：能救就救，救不了才回落，绝不抛。
 */
function sanitizeState(raw, seed = {}) {
	const warnings = []
	const fallback = createState(seed)
	if (!raw || typeof raw !== "object") {
		if (raw !== undefined) warnings.push("账本文件内容不是对象，已重建")
		return { state: fallback, warnings }
	}
	const version = Number(raw.version)
	if (version !== STATE_VERSION) {
		warnings.push("账本版本 " + String(raw.version ?? "缺失") + " 与当前 " + STATE_VERSION + " 不符，按当前结构尽量兼容读取")
	}
	const accountInput = raw.account && typeof raw.account === "object" ? raw.account : {}
	const base = CURRENCIES.includes(accountInput.base) ? accountInput.base : fallback.account.base
	const account = {
		base,
		startedAt: Number.isFinite(Number(accountInput.startedAt)) ? Number(accountInput.startedAt) : fallback.account.startedAt,
		initialCash: currencyTable(accountInput.initialCash ?? fallback.account.initialCash),
		cash: currencyTable(accountInput.cash ?? fallback.account.cash),
		realized: currencyTable(accountInput.realized),
		netDeposit: currencyTable(accountInput.netDeposit ?? fallback.account.netDeposit),
		holdings: normalizeHoldings(accountInput.holdings),
	}
	const navHistory = (Array.isArray(raw.navHistory) ? raw.navHistory : [])
		.filter((point) => point && Number.isFinite(Number(point.nav)))
		.map((point) => ({
			ts: Number.isFinite(Number(point.ts)) ? Number(point.ts) : 0,
			nav: round4(point.nav),
			cash: round4(point.cash ?? 0),
			marketValue: round4(point.marketValue ?? 0),
			base: CURRENCIES.includes(point.base) ? point.base : base,
		}))
		.slice(-MAX_NAV_POINTS)
	return {
		state: {
			version: STATE_VERSION,
			createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : fallback.createdAt,
			updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : fallback.updatedAt,
			account,
			ledger: normalizeLedger(raw.ledger),
			navHistory,
			decisions: normalizeDecisions(raw.decisions),
			llmUsage: {
				date: typeof raw.llmUsage?.date === "string" ? raw.llmUsage.date.slice(0, 10) : "",
				calls: Math.max(0, Math.trunc(Number(raw.llmUsage?.calls) || 0)),
				tokens: Math.max(0, Math.trunc(Number(raw.llmUsage?.tokens) || 0)),
			},
		},
		warnings,
	}
}

/** 损坏文件留证据：改名而不是删除（用户可能想自己捞数据）。失败就算了，不影响主流程。 */
function quarantine(file, log) {
	const target = file + ".corrupt-" + Date.now()
	try {
		fs.renameSync(file, target)
		return target
	} catch (error) {
		log?.warn?.("[dsh-stock-pet] 损坏账本改名失败:", error?.message ?? error)
		return null
	}
}

/**
 * 读账本。文件不存在 = 首次运行（不写盘，等真正成交/入金时再落）。
 * @param {{ log?: any, base?: string, initialCash?: number }} [options]
 */
function loadState(options = {}) {
	const log = options.log ?? console
	const file = statePath()
	const seed = { base: options.base ?? "CNY", initialCash: options.initialCash ?? 200000 }
	let raw
	try {
		raw = fs.readFileSync(file, "utf8")
	} catch (error) {
		if (error?.code !== "ENOENT") log?.warn?.("[dsh-stock-pet] 读账本失败，改用空账本:", error?.message ?? error)
		return { state: createState(seed), warnings: [], file, existed: false }
	}
	let parsed
	try {
		parsed = JSON.parse(raw)
	} catch (error) {
		log?.warn?.("[dsh-stock-pet] 账本不是合法 JSON，已隔离并重建:", error?.message ?? error)
		const moved = quarantine(file, log)
		return { state: createState(seed), warnings: ["账本文件损坏，已重建" + (moved ? "（旧文件留在 " + path.basename(moved) + "）" : "")], file, existed: true }
	}
	const result = sanitizeState(parsed, seed)
	return { state: result.state, warnings: result.warnings, file, existed: true }
}

/**
 * 原子写账本（同步）。
 * @returns {{ file: string, bytes: number }}
 */
function saveState(state, log = console) {
	const dir = pluginDataDir()
	fs.mkdirSync(dir, { recursive: true })
	const file = statePath()
	const payload = { ...state, version: STATE_VERSION, updatedAt: Date.now() }
	const tmp = path.join(dir, "state.json." + process.pid + ".tmp")
	const text = JSON.stringify(payload, null, "  ") + String.fromCharCode(10)
	const fd = fs.openSync(tmp, "w")
	try {
		fs.writeFileSync(fd, text, "utf8")
		fs.fsyncSync(fd)
	} finally {
		fs.closeSync(fd)
	}
	fs.renameSync(tmp, file)
	return { file, bytes: Buffer.byteLength(text) }
}

/** 追加一个 NAV 点（超过上限丢最老的）。返回新 state，不改入参。 */
function appendNavPoint(state, point) {
	const point$ = {
		ts: Number.isFinite(Number(point?.ts)) ? Number(point.ts) : Date.now(),
		nav: round4(point?.nav),
		cash: round4(point?.cash ?? 0),
		marketValue: round4(point?.marketValue ?? 0),
		base: CURRENCIES.includes(point?.base) ? point.base : state?.account?.base ?? "CNY",
	}
	const history = Array.isArray(state?.navHistory) ? state.navHistory.concat([point$]) : [point$]
	return { ...state, navHistory: history.slice(-MAX_NAV_POINTS) }
}

/** 追加一条决策记录（超过上限丢最老的）。返回新 state，不改入参。 */
function appendDecision(state, decision) {
	const list = Array.isArray(state?.decisions) ? state.decisions : []
	return { ...state, decisions: normalizeDecisions(list.concat([decision])) }
}

/**
 * 有状态的门面：路由层用它拿同一份内存账本，避免每次请求都读盘。
 * 语义：get() 读缓存；reload() 重读盘；commit(nextState) 落盘成功后才替换缓存。
 */
function openStore({ log = console, base = "CNY", initialCash = 200000 } = {}) {
	let cache = null
	const ensure = () => {
		if (!cache) cache = loadState({ log, base, initialCash })
		return cache
	}
	return {
		get() {
			return ensure().state
		},
		info() {
			const loaded = ensure()
			return { file: loaded.file, existed: loaded.existed, warnings: loaded.warnings }
		},
		reload() {
			cache = loadState({ log, base, initialCash })
			return cache.state
		},
		/** 落盘并替换缓存；写失败不抛，返回 { ok, error } 让路由层降级回话。 */
		commit(nextState) {
			// 内存态也跟着盖时间戳：前端拿 updatedAt 当「账本变了」的信号重取流水
			const stamped = { ...nextState, updatedAt: Date.now() }
			try {
				saveState(stamped, log)
				cache = { ...ensure(), state: stamped, existed: true }
				return { ok: true }
			} catch (error) {
				log?.warn?.("[dsh-stock-pet] 账本落盘失败（内存态已更新）:", error?.message ?? error)
				cache = { ...ensure(), state: stamped, existed: true }
				return { ok: false, error: String(error?.message ?? error) }
			}
		},
	}
}

export {
	MAX_NAV_POINTS,
	STATE_VERSION,
	appendDecision,
	appendNavPoint,
	bumpLlmUsage,
	createState,
	currencyTable,
	emptyAccount,
	emptyLedger,
	llmUsageToday,
	loadState,
	openStore,
	round4,
	sanitizeState,
	saveState,
}
