/**
 * 哈希链账本（M2；契约 docs/09 §3、§5）
 *
 * 为什么做哈希链：账本就跑在用户自己磁盘上的 state.json 里，谁都能改。哈希链防不住篡改
 * （本地文件谁都写得动），但能把「改过」变成**可探测**：每条记录把 prevHash 与自身内容一起
 * 做 sha256，改一条 → 它自己与后面所有记录的 hash 全对不上，/verify 直接报出断在第几条，
 * 不用全量 diff，也不用靠第二份备份互相比对。
 *
 * 为什么不上签名 / Merkle 树：零依赖 + 不做真钱（ADR-008），sha256 自洽足够撑起「宠物没作弊」
 * 的可信度；上到签名就得管密钥，收益远小于复杂度。
 *
 * 铁律（docs/09 §1）：纯函数模块 —— **不 import node:fs**，只在缺 ts 时读一次 Date.now()。
 * 所有写操作都返回新对象，同一份账本可以被多个调用方共享而不会互相踩。
 */

import { createHash } from "node:crypto"
import { normalizeCurrency } from "./fx.js"

/** 记录 id 前缀：成交走 T，出入金走 C，后接 6 位**全局** seq（trades 与 cashflows 共用）。 */
const ID_PREFIXES = { trade: "T", cashflow: "C" }

/** 保留 4 位小数（docs/09 §2「钱的字段一律 round4」）；非数字回 0，别让 NaN 顺着算下去传染整条链。 */
function round4(value) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return 0
	return Math.round(parsed * 10000) / 10000
}

/** 宽松取数：认不出就当 0（账本要能重放，宁可记 0 也别让一条脏记录炸掉整次校验）。 */
function num(value) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 稳定序列化：对象键**递归字典序**、无空格、数组保序。
 *
 * 为什么要它：JSON.stringify 按插入顺序输出，同一份内容换个字段顺序就换一个 hash，
 * 跨进程 / 跨版本读回来的账本会「自己判自己造假」。所以哈希的输入必须是唯一形态。
 * 数字用 JSON.stringify 的默认表示；NaN / Infinity 退化成 null —— JSON 本来也不支持，
 * 而真出现这俩说明上游算炸了，此时让哈希照常算出来比抛异常更有用（verifyChain 才不抛）。
 */
function canonicalJson(value) {
	if (value === null || value === undefined) return "null"
	const type = typeof value
	if (type === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null"
	if (type === "string" || type === "boolean") return JSON.stringify(value)
	if (Array.isArray(value)) return "[" + value.map((item) => canonicalJson(item)).join(",") + "]"
	if (type === "object") {
		const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
		const parts = []
		for (const key of keys) parts.push(JSON.stringify(key) + ":" + canonicalJson(value[key]))
		return "{" + parts.join(",") + "}"
	}
	// function / symbol / bigint 不该出现在记录里；退化成字符串，保证此处永不抛
	return JSON.stringify(String(value))
}

/** 空账本。seq / lastHash 是链的状态，trades / cashflows 是分表存的两类记录。 */
function createLedger() {
	return { seq: 0, lastHash: "", trades: [], cashflows: [] }
}

/**
 * 一条记录的指纹：sha256hex(prevHash + "|" + canonicalJson(记录去掉 hash))。
 *
 * 分隔符 "|" 不能省：否则 prevHash 的末位与正文首字符的拼接会出现第二种合法解释，
 * 两条不同记录理论上能撞出同一个哈希输入（长度扩展类歧义），加个不在 hex / JSON 里的字符最省事。
 * 这里防御性剥掉 hash 字段，调用方传完整记录也不会算出「另一种 64 hex」。
 */
function hashRecord(recordWithoutHash, prevHash = "") {
	const body = { ...(recordWithoutHash ?? {}) }
	delete body.hash
	const head = typeof prevHash === "string" ? prevHash : ""
	return createHash("sha256").update(head + "|" + canonicalJson(body), "utf8").digest("hex")
}

/** 由全局 seq 拼出稳定可读的记录 id：T-000007 / C-000003。 */
function nextId(kind, seq) {
	const prefix = ID_PREFIXES[kind] ?? "X"
	return prefix + "-" + String(seq).padStart(6, "0")
}

/** 费用四件套收口（docs/09 §3.1）：缺省的 total 由三项相加补上，全部 round4。 */
function buildFee(input) {
	const source = input && typeof input === "object" ? input : {}
	const commission = round4(num(source.commission))
	const stampTax = round4(num(source.stampTax))
	const transfer = round4(num(source.transfer))
	const total = source.total === undefined || source.total === null ? round4(commission + stampTax + transfer) : round4(num(source.total))
	return { commission, stampTax, transfer, total }
}

/**
 * 补齐一笔 Trade 的固定字段（顺序照 docs/09 §3.1，便于人眼读 state.json）。
 * 只做「形状」不做「业务」：价格 / 费用 / 滑点算得对不对是 matching 的事，
 * 账本一旦自己重算，就等于给了第二个真相来源，重放时两边会打架。
 */
function buildTrade(draft) {
	const source = draft && typeof draft === "object" ? draft : {}
	const qty = round4(Math.abs(num(source.qty)))
	const price = round4(num(source.price))
	const gross = source.gross === undefined || source.gross === null ? round4(qty * price) : round4(num(source.gross))
	const fee = buildFee(source.fee)
	const side = source.side === "sell" ? "sell" : "buy"
	// cashDelta 由撮合层算好（方向含费用）；没给就按 docs/09 §4.4 兜一份，
	// 让账本能独立重放，不依赖调用方有没有把每个字段都填全
	const cashDelta =
		source.cashDelta === undefined || source.cashDelta === null
			? round4(side === "buy" ? -(gross + fee.total) : gross - fee.total)
			: round4(num(source.cashDelta))
	return {
		mode: source.mode === "replay" ? "replay" : "live",
		symbol: typeof source.symbol === "string" ? source.symbol : "",
		market: typeof source.market === "string" ? source.market : "",
		side,
		qty,
		refPrice: source.refPrice === undefined || source.refPrice === null ? price : round4(num(source.refPrice)),
		price,
		currency: normalizeCurrency(source.currency),
		gross,
		slipPct: round4(num(source.slipPct)),
		fee,
		cashDelta,
		// 只有卖出才带已实现盈亏（含费用）；买入恒 null，免得下游把「买入时 realized=0」
		// 误读成「这笔没亏没赚」
		realized: side === "sell" && source.realized !== undefined && source.realized !== null ? round4(num(source.realized)) : null,
		strategyId: source.strategyId ? String(source.strategyId).slice(0, 40) : "manual",
		reason: typeof source.reason === "string" ? source.reason.slice(0, 200) : "",
	}
}

/**
 * 补齐一笔 CashFlow 的固定字段（docs/09 §3.2）。
 * amount 恒为正、方向由 type 决定 —— 让「正负号」只有一处定义，重放时不可能出现双重取反。
 */
function buildCashFlow(draft) {
	const source = draft && typeof draft === "object" ? draft : {}
	const rate = num(source.fxRate)
	return {
		type: source.type === "withdraw" ? "withdraw" : "deposit",
		ccy: normalizeCurrency(source.ccy),
		amount: round4(Math.abs(num(source.amount))),
		fxRate: Number.isFinite(rate) && rate > 0 ? round4(rate) : 1,
		note: typeof source.note === "string" ? source.note.slice(0, 120) : "",
	}
}

/** draft.ts 给了就用给的（重放 / 回测要能伪造时间），没给才取当前时刻。 */
function pickTs(draft) {
	const raw = draft && typeof draft === "object" ? draft.ts : undefined
	if (raw === undefined || raw === null || raw === "") return Date.now()
	const parsed = Number(raw)
	return Number.isFinite(parsed) ? parsed : Date.now()
}

/**
 * 追加一条记录的公共流程：定 seq / id / ts / prevHash，算 hash，返回**新账本** + 完整记录。
 * 入参账本与 draft 都不改（数组浅拷贝而不是 push）—— 纯函数才敢在多个调用方之间共享同一个账本。
 */
function append(ledger, kind, draft) {
	const base = ledger && typeof ledger === "object" ? ledger : createLedger()
	const trades = Array.isArray(base.trades) ? base.trades : []
	const cashflows = Array.isArray(base.cashflows) ? base.cashflows : []
	// seq 是 trades 与 cashflows 共用的全局序号（docs/09 §3.3），所以不能各算各的
	const seq = Number.isInteger(base.seq) && base.seq >= 0 ? base.seq + 1 : trades.length + cashflows.length + 1
	const prevHash = typeof base.lastHash === "string" ? base.lastHash : ""
	const body = kind === "trade" ? buildTrade(draft) : buildCashFlow(draft)
	const record = { kind, id: nextId(kind, seq), seq, ts: pickTs(draft), ...body, prevHash }
	record.hash = hashRecord(record, prevHash)
	const next = {
		...base,
		seq,
		lastHash: record.hash,
		trades: kind === "trade" ? [...trades, record] : trades.slice(),
		cashflows: kind === "cashflow" ? [...cashflows, record] : cashflows.slice(),
	}
	return { ledger: next, record }
}

/**
 * 追加一笔成交。
 * @param {object} ledger 当前账本
 * @param {object} draft 撮合层给的成交草稿（不含 seq / id / prevHash / hash / kind，这些由账本补）
 * @returns {{ ledger: object, record: object }} 新账本 + 补全后的记录，入参一律不动
 */
function appendTrade(ledger, draft) {
	return append(ledger, "trade", draft)
}

/**
 * 追加一笔出入金。
 * @param {object} ledger 当前账本
 * @param {object} draft { type, ccy, amount, fxRate?, note?, ts? }
 * @returns {{ ledger: object, record: object }}
 */
function appendCashFlow(ledger, draft) {
	return append(ledger, "cashflow", draft)
}

/** 按 seq 升序合并 trades + cashflows（全局单链，seq 即时间线，docs/09 §3.3）。 */
function allRecords(ledger) {
	const trades = Array.isArray(ledger?.trades) ? ledger.trades : []
	const cashflows = Array.isArray(ledger?.cashflows) ? ledger.cashflows : []
	return [...trades, ...cashflows].sort((a, b) => num(a?.seq) - num(b?.seq))
}

/**
 * 从头重算整条链。**不抛异常**（硬约束 6 的延伸：诊断功能自己不许变成新的故障源）。
 *
 * brokenAt 语义：第一条不合格记录的 seq（链尾 lastHash 对不上时取最后一条的 seq；
 * 空账本但 lastHash 脏了则取 0）。checked 是「已经通过的记录条数」，brokenAt 那条不计入。
 * 除了 hash 对不上，seq 不连续 / prevHash 断链也判 breaking —— 删掉一条记录同样要能抓出来。
 *
 * @returns {{ ok: boolean, checked: number, brokenAt?: number }}
 */
function verifyChain(ledger) {
	const records = allRecords(ledger)
	let prevHash = ""
	let checked = 0
	for (let index = 0; index < records.length; index += 1) {
		const record = records[index]
		const expectedSeq = index + 1
		if (record?.seq !== expectedSeq) return { ok: false, checked, brokenAt: record?.seq ?? expectedSeq }
		if (record.prevHash !== prevHash) return { ok: false, checked, brokenAt: record.seq }
		const body = { ...record }
		delete body.hash
		if (hashRecord(body, record.prevHash) !== record.hash) return { ok: false, checked, brokenAt: record.seq }
		prevHash = record.hash
		checked += 1
	}
	// 链尾缓存也校验：append 时写进去的 lastHash 必须等于最后一条记录的 hash
	const lastHash = typeof ledger?.lastHash === "string" ? ledger.lastHash : ""
	if (lastHash !== prevHash) return { ok: false, checked, brokenAt: records.length ? records[records.length - 1].seq : 0 }
	return { ok: true, checked }
}

export { allRecords, appendCashFlow, appendTrade, canonicalJson, createLedger, hashRecord, verifyChain }
