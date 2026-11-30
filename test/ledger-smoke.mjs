/**
 * 账本 / 组合冒烟测试（M2；契约 docs/09 §3、§5、§6、§9）
 *
 * 全内存：零依赖、不出网、不碰 $DSH_HOME、不需要装 DSH。
 * 跑法：node test/ledger-smoke.mjs
 *
 * 覆盖的判据：哈希链能被篡改定位（§9）、canonicalJson 键序稳定（§3.3）、
 * replay 与逐条 apply deepEqual（§3.4 / §10 判据 5）、TWR 两组样例（§6）、
 * 均价 / 已实现盈亏手算（§5 末段）、出入金不污染 realized。
 */
import assert from "node:assert/strict"
import { allRecords, appendCashFlow, appendTrade, canonicalJson, createLedger, hashRecord, verifyChain } from "../lib/ledger.js"
import {
	applyCashFlow,
	applyTrade,
	computeTwr,
	createAccount,
	nav,
	pnlSummary,
	positions,
	replay,
	sellableQty,
} from "../lib/portfolio.js"
import { makeQuote } from "../lib/feeds/quote.js"
import { DEFAULT_FX } from "../lib/fx.js"

let passed = 0

/** 一个断言块：跑通就 +1 并打一行，挂了直接把 assert 的堆栈抛出去。 */
function ok(label, fn) {
	fn()
	passed += 1
	console.log("  ✓ " + label)
}

/** 小数容差比较（比率类断言用，避免纠结 1e-16 的尾巴）。 */
function closeTo(actual, expected, epsilon, label) {
	assert.ok(Math.abs(actual - expected) < epsilon, label + "：期望 " + expected + "，实际 " + actual)
}

function section(title) {
	console.log("\n" + title)
}

/** 所有时间戳都用固定值，测试结果才能逐字节复现。 */
const T0 = 1764000000000

/** 一笔 A 股成交草稿；over 覆盖需要变的字段。 */
function tradeDraft(over) {
	return {
		mode: "live",
		symbol: "sh:600519",
		market: "sh",
		side: "buy",
		qty: 10,
		refPrice: 100,
		price: 100,
		currency: "CNY",
		gross: 1000,
		slipPct: 0,
		fee: { commission: 5, stampTax: 0, transfer: 0, total: 5 },
		cashDelta: -1005,
		realized: null,
		strategyId: "manual",
		reason: "",
		...over,
	}
}

/** 拍一份纯 JSON 快照，用来验证「入参没被改」。 */
function snapshot(value) {
	return JSON.parse(JSON.stringify(value))
}

// ---------------------------------------------------------------------------
section("1. canonicalJson / hashRecord")
// ---------------------------------------------------------------------------

ok("同样内容、不同键序 → 同一个序列化结果与同一个哈希", () => {
	const a = { b: 1, a: [2, { d: 3, c: 4 }] }
	const b = { a: [2, { c: 4, d: 3 }], b: 1 }
	assert.equal(canonicalJson(a), canonicalJson(b))
	assert.equal(canonicalJson(a), '{"a":[2,{"c":4,"d":3}],"b":1}')
	assert.equal(hashRecord(a, "prev"), hashRecord(b, "prev"))
})

ok("无空格、数组保序、哈希恒为 64 位小写十六进制", () => {
	assert.equal(canonicalJson([3, 1, 2]), "[3,1,2]")
	assert.equal(canonicalJson({ x: "中", y: true, z: null }), '{"x":"中","y":true,"z":null}')
	assert.match(hashRecord({ x: 1 }, ""), /^[0-9a-f]{64}$/)
})

ok("prevHash 参与哈希；记录里残留的 hash 字段被剥掉", () => {
	assert.notEqual(hashRecord({ x: 1 }, "a"), hashRecord({ x: 1 }, "b"))
	assert.equal(hashRecord({ x: 1, hash: "deadbeef" }, "p"), hashRecord({ x: 1 }, "p"))
})

// ---------------------------------------------------------------------------
section("2. 追加记录 / 全局单链 / verifyChain")
// ---------------------------------------------------------------------------

ok("createLedger 形状与 docs/09 §2 一致", () => {
	assert.deepEqual(createLedger(), { seq: 0, lastHash: "", trades: [], cashflows: [] })
})

const ledger0 = createLedger() // 用来验证 append 不改入参
let ledger = createLedger()

const first = appendTrade(ledger, tradeDraft({ ts: T0 }))
ok("appendTrade 补全 kind / seq / id / ts / prevHash / hash", () => {
	assert.equal(first.record.kind, "trade")
	assert.equal(first.record.seq, 1)
	assert.equal(first.record.id, "T-000001")
	assert.equal(first.record.ts, T0)
	assert.equal(first.record.prevHash, "")
	assert.match(first.record.hash, /^[0-9a-f]{64}$/)
	assert.equal(first.record.currency, "CNY")
	assert.equal(first.record.fee.total, 5)
})

ok("append 不改入参（账本与 draft 都不动）", () => {
	assert.deepEqual(ledger, ledger0)
	const draft = tradeDraft({ ts: T0 })
	const draftCopy = snapshot(draft)
	appendTrade(ledger, draft)
	assert.deepEqual(draft, draftCopy)
})

ledger = first.ledger
const second = appendCashFlow(ledger, { ts: T0 + 1000, type: "deposit", ccy: "CNY", amount: 50000, note: "追加本金" })
ledger = second.ledger
const third = appendTrade(ledger, tradeDraft({ ts: T0 + 2000, side: "sell", price: 120, gross: 1200, refPrice: 120, fee: { commission: 6, stampTax: 0, transfer: 0, total: 6 }, cashDelta: 1194, realized: 194 }))
ledger = third.ledger
const fourth = appendCashFlow(ledger, { ts: T0 + 3000, type: "withdraw", ccy: "CNY", amount: 20000, note: "取点钱" })
const clean = fourth.ledger

ok("trades 与 cashflows 共用一条 seq / prevHash 链（id 用全局 seq）", () => {
	assert.equal(second.record.kind, "cashflow")
	assert.equal(second.record.id, "C-000002")
	assert.equal(second.record.seq, 2)
	assert.equal(second.record.prevHash, first.record.hash)
	assert.equal(third.record.seq, 3)
	assert.equal(fourth.record.seq, 4)
	assert.equal(clean.seq, 4)
	assert.equal(clean.lastHash, fourth.record.hash)
	assert.equal(clean.trades.length, 2)
	assert.equal(clean.cashflows.length, 2)
	assert.deepEqual(allRecords(clean).map((record) => record.seq), [1, 2, 3, 4])
})

ok("干净账本 verifyChain → { ok: true, checked: 4 }", () => {
	const result = verifyChain(clean)
	assert.equal(result.ok, true)
	assert.equal(result.checked, 4)
	assert.equal(result.brokenAt, undefined)
})

// ---------------------------------------------------------------------------
section("3. 篡改定位 brokenAt")
// ---------------------------------------------------------------------------

/** 只改一条记录，返回新账本（不改原对象）。 */
function patchRecord(source, seq, patch) {
	return {
		...source,
		trades: source.trades.map((record) => (record.seq === seq ? { ...record, ...patch } : record)),
		cashflows: source.cashflows.map((record) => (record.seq === seq ? { ...record, ...patch } : record)),
	}
}

ok("改中间一条的 amount → brokenAt === 2", () => {
	const result = verifyChain(patchRecord(clean, 2, { amount: 999 }))
	assert.equal(result.ok, false)
	assert.equal(result.brokenAt, 2)
	assert.equal(result.checked, 1)
})

ok("改中间一条的 qty → brokenAt === 3", () => {
	const result = verifyChain(patchRecord(clean, 3, { qty: 999 }))
	assert.equal(result.ok, false)
	assert.equal(result.brokenAt, 3)
})

ok("改一条的 prevHash → brokenAt === 3", () => {
	const result = verifyChain(patchRecord(clean, 3, { prevHash: "0".repeat(64) }))
	assert.equal(result.ok, false)
	assert.equal(result.brokenAt, 3)
})

ok("删掉第 2 条（seq 断裂）→ brokenAt === 3；verifyChain 不抛", () => {
	const broken = { ...clean, cashflows: clean.cashflows.filter((record) => record.seq !== 2) }
	const result = verifyChain(broken)
	assert.equal(result.ok, false)
	assert.equal(result.brokenAt, 3)
	assert.doesNotThrow(() => verifyChain(null))
	assert.equal(verifyChain(null).ok, true)
})

ok("链尾 lastHash 被改 → 也算断链", () => {
	const result = verifyChain({ ...clean, lastHash: "f".repeat(64) })
	assert.equal(result.ok, false)
	assert.equal(result.brokenAt, 4)
})

// ---------------------------------------------------------------------------
section("4. replay 与逐条 apply 必须 deepEqual")
// ---------------------------------------------------------------------------

ok("replay(ledger) 与逐条 applyTrade/applyCashFlow 结果一致", () => {
	const base = { base: "CNY", initialCash: 100000, now: T0 }
	let incremental = createAccount(base)
	for (const record of allRecords(clean)) {
		incremental = record.kind === "cashflow" ? applyCashFlow(incremental, record) : applyTrade(incremental, record)
	}
	const replayed = replay(clean, base)
	assert.deepEqual(replayed, incremental)
	// 顺手把重放出来的关键数字钉住：本金 10 万，买 1000+5，入金 5 万，卖 1200-6，出金 2 万
	assert.equal(replayed.cash.CNY, 130189)
	assert.equal(replayed.netDeposit.CNY, 130000)
	assert.equal(replayed.realized.CNY, 194)
	assert.equal(replayed.holdings["sh:600519"], undefined)
})

ok("applyTrade / applyCashFlow 不改入参 account", () => {
	const account = createAccount({ base: "CNY", initialCash: 100000, now: T0 })
	const before = snapshot(account)
	applyTrade(account, allRecords(clean)[0])
	applyCashFlow(account, allRecords(clean)[1])
	assert.deepEqual(account, before)
})

// ---------------------------------------------------------------------------
section("5. 均价 / 已实现盈亏（手算样例，docs/09 §5 末段）")
// ---------------------------------------------------------------------------

let ledgerAvg = createLedger()
const avgBuy1 = appendTrade(ledgerAvg, tradeDraft({ ts: T0, qty: 10, price: 100, gross: 1000, refPrice: 100, cashDelta: -1005 }))
ledgerAvg = avgBuy1.ledger
const avgBuy2 = appendTrade(ledgerAvg, tradeDraft({ ts: T0 + 1000, qty: 10, price: 110, gross: 1100, refPrice: 110, cashDelta: -1105 }))
ledgerAvg = avgBuy2.ledger
const avgSell = appendTrade(ledgerAvg, tradeDraft({ ts: T0 + 2000, side: "sell", qty: 10, price: 120, gross: 1200, refPrice: 120, fee: { commission: 6, stampTax: 0, transfer: 0, total: 6 }, cashDelta: 1194, realized: 144 }))
ledgerAvg = avgSell.ledger

ok("10 股 @100 买 + 10 股 @110 买 → avgCost 105（不含费用）", () => {
	let account = createAccount({ base: "CNY", initialCash: 100000, now: T0 })
	account = applyTrade(account, avgBuy1.record)
	assert.equal(account.holdings["sh:600519"].avgCost, 100)
	assert.equal(account.holdings["sh:600519"].qty, 10)
	account = applyTrade(account, avgBuy2.record)
	assert.equal(account.holdings["sh:600519"].avgCost, 105)
	assert.equal(account.holdings["sh:600519"].qty, 20)
	// 费用只进现金，不进均价：现金 = 100000 - 1005 - 1105
	assert.equal(account.cash.CNY, 97890)
})

ok("10 股 @120 卖 → realized = 150 - 6 ⏎ = 144，avgCost 不动", () => {
	let account = createAccount({ base: "CNY", initialCash: 100000, now: T0 })
	account = applyTrade(account, avgBuy1.record)
	account = applyTrade(account, avgBuy2.record)
	account = applyTrade(account, avgSell.record)
	// gross 1200 - cost(105 * 10 = 1050) = 150，再扣卖出费用 6 → 144
	assert.equal(account.realized.CNY, 144)
	assert.equal(account.holdings["sh:600519"].qty, 10)
	assert.equal(account.holdings["sh:600519"].avgCost, 105)
	assert.equal(account.cash.CNY, 99084)
	// 记录里带的 realized 与账户累计口径一致
	assert.equal(avgSell.record.realized, 144)
})

ok("全部卖出 → 持仓被删除（不留 qty:0 的幽灵持仓）", () => {
	let account = createAccount({ base: "CNY", initialCash: 100000, now: T0 })
	account = applyTrade(account, avgBuy1.record)
	account = applyTrade(account, avgBuy2.record)
	account = applyTrade(account, avgSell.record)
	account = applyTrade(account, { ...avgSell.record, qty: 10, gross: 1200, cashDelta: 1194 })
	assert.equal(account.holdings["sh:600519"], undefined)
	assert.equal(account.realized.CNY, 288)
})

// ---------------------------------------------------------------------------
section("6. 出入金只动 cash / netDeposit，不进 realized")
// ---------------------------------------------------------------------------

ok("入金 5 万 / 出金 2 万：realized 一分不动", () => {
	let account = createAccount({ base: "CNY", initialCash: 100000, now: T0 })
	account = applyTrade(account, avgBuy1.record)
	account = applyTrade(account, avgBuy2.record)
	account = applyTrade(account, avgSell.record)
	assert.equal(account.realized.CNY, 144)
	account = applyCashFlow(account, { kind: "cashflow", type: "deposit", ccy: "CNY", amount: 50000, ts: T0 + 3000 })
	assert.equal(account.cash.CNY, 149084)
	assert.equal(account.netDeposit.CNY, 150000)
	assert.equal(account.initialCash.CNY, 100000) // 本金只在开户时写一次
	account = applyCashFlow(account, { kind: "cashflow", type: "withdraw", ccy: "CNY", amount: 20000, ts: T0 + 4000 })
	assert.equal(account.cash.CNY, 129084)
	assert.equal(account.netDeposit.CNY, 130000)
	assert.equal(account.realized.CNY, 144)
})

// ---------------------------------------------------------------------------
section("7. TWR 两组判据（docs/09 §6）+ pnlSummary 六个数")
// ---------------------------------------------------------------------------

// 判据一：初始 10 万 → 入金 10 万 → 净值 20 万。pnlPct 是 0%，twr 也必须是 0%（不许出现「暴涨 100%」）
const sumA = (() => {
	const account = applyCashFlow(createAccount({ base: "CNY", initialCash: 100000, now: 0 }), { type: "deposit", ccy: "CNY", amount: 100000, ts: 2000 })
	const history = [{ ts: 0, nav: 100000 }, { ts: 3000, nav: 200000 }]
	const flows = [{ ts: 2000, amount: 100000, ccy: "CNY", type: "deposit" }]
	return pnlSummary({ account, navInfo: { nav: 200000 }, fx: DEFAULT_FX, base: "CNY", history, flows })
})()

ok("判据一：入金 10 万把净值顶到 20 万 → twr 0%（比例 0，容差 1e-6）", () => {
	closeTo(sumA.twr, 0, 1e-6, "twr")
	closeTo(sumA.pnlPct, 0, 1e-6, "pnlPct")
	assert.equal(sumA.netDeposit, 200000)
	assert.equal(sumA.currentValue, 200000)
	assert.equal(sumA.pnl, 0)
	assert.equal(sumA.initialCapital, 100000)
})

// 判据二：10 万涨到 15 万再入金 15 万 → twr 50%。
// 注意（契约歧义，已在回报里写明）：docs/09 §6 说此时「现值 30 万，净入金 30 万，pnlPct 0%」，
// 但本金 10 万 + 入金 15 万 = 净入金 25 万，按 §5 的 pnlPct = pnl / netDeposit 应是 20%。
// 这里按**账本实际净入金**断言（25 万 → 20%），只把 twr = 50% 当硬判据。
const sumB = (() => {
	const account = applyCashFlow(createAccount({ base: "CNY", initialCash: 100000, now: 0 }), { type: "deposit", ccy: "CNY", amount: 150000, ts: 2000 })
	const history = [{ ts: 0, nav: 100000 }, { ts: 1000, nav: 150000 }, { ts: 3000, nav: 300000 }]
	const flows = [{ ts: 2000, amount: 150000, ccy: "CNY", type: "deposit" }]
	return pnlSummary({ account, navInfo: { nav: 300000 }, fx: DEFAULT_FX, base: "CNY", history, flows })
})()

ok("判据二：10 万 → 15 万 → 入金 15 万 → twr 50%（比例 0.5，容差 1e-6）", () => {
	closeTo(sumB.twr, 0.5, 1e-6, "twr")
	assert.equal(sumB.netDeposit, 250000)
	assert.equal(sumB.currentValue, 300000)
	assert.equal(sumB.pnl, 50000)
	closeTo(sumB.pnlPct, 0.2, 1e-6, "pnlPct")
})

ok("computeTwr 边界：点不足 / 空输入 / 出金方向 / 分母为 0 都不抛", () => {
	assert.equal(computeTwr([], [], { base: "CNY", fx: DEFAULT_FX }), 0)
	assert.equal(computeTwr([{ ts: 0, nav: 100000 }], [], { base: "CNY", fx: DEFAULT_FX }), 0)
	assert.equal(computeTwr(undefined, undefined, {}), 0)
	// 出金 5 万把净值从 10 万拉到 5 万：没亏没赚，twr 应为 0
	const twrWithdraw = computeTwr(
		[{ ts: 0, nav: 100000 }, { ts: 2000, nav: 50000 }],
		[{ ts: 1000, amount: 50000, ccy: "CNY", type: "withdraw" }],
		{ base: "CNY", fx: DEFAULT_FX },
	)
	closeTo(twrWithdraw, 0, 1e-6, "twr")
})

ok("单期纯涨幅 20% → twr 与 pnlPct 都是 0.2（无出入金时两者一致）", () => {
	const account = createAccount({ base: "CNY", initialCash: 100000, now: 0 })
	const history = [{ ts: 0, nav: 100000 }, { ts: 1000, nav: 120000 }]
	const summary = pnlSummary({ account, navInfo: { nav: 120000 }, fx: DEFAULT_FX, base: "CNY", history, flows: [] })
	assert.equal(summary.pnl, 20000)
	closeTo(summary.pnlPct, 0.2, 1e-6, "pnlPct")
	closeTo(summary.twr, 0.2, 1e-6, "twr")
})

// ---------------------------------------------------------------------------
section("8. positions / nav（多币种 + 行情挂掉时 stale 兜底）")
// ---------------------------------------------------------------------------

const multi = (() => {
	let account = createAccount({ base: "CNY", initialCash: { CNY: 100000, USD: 10000 }, now: T0 })
	account = applyTrade(account, {
		symbol: "us:NVDA", market: "us", side: "buy", qty: 10, price: 150, refPrice: 150,
		currency: "USD", gross: 1500, fee: { commission: 5, stampTax: 0, transfer: 0, total: 5 }, cashDelta: -1505, ts: T0,
	})
	account = applyTrade(account, {
		symbol: "sh:600519", market: "sh", side: "buy", qty: 100, price: 10, refPrice: 10,
		currency: "CNY", gross: 1000, fee: { commission: 5, stampTax: 0, transfer: 0, total: 5 }, cashDelta: -1005, ts: T0,
	})
	const quotes = [makeQuote({ symbol: "us:NVDA", source: "test", price: 160 }), makeQuote({ symbol: "sh:600519", source: "none", price: null })]
	return { account, quotes, list: positions(account, quotes, DEFAULT_FX, "CNY"), navInfo: nav(account, quotes, DEFAULT_FX, "CNY") }
})()

ok("positions 按 base 市值降序，字段齐全", () => {
	const [nvda, a] = multi.list
	assert.equal(multi.list.length, 2)
	assert.equal(nvda.symbol, "us:NVDA")
	assert.equal(nvda.qty, 10)
	assert.equal(nvda.avgCost, 150)
	assert.equal(nvda.price, 160)
	assert.equal(nvda.cost, 1500)
	assert.equal(nvda.marketValue, 1600)
	assert.equal(nvda.unrealized, 100)
	assert.equal(nvda.unrealizedPct, 0.0667)
	assert.equal(nvda.currency, "USD")
	assert.equal(nvda.marketValueBase, 11520) // 1600 * 7.2
	assert.equal(nvda.stale, false)
	assert.equal(a.symbol, "sh:600519")
	assert.equal(a.marketValueBase, 1000)
})

ok("行情 price 为 null → price 按 avgCost 兜底 + stale:true（市值不跳水）", () => {
	const a = multi.list[1]
	assert.equal(a.stale, true)
	assert.equal(a.price, 10)
	assert.equal(a.marketValue, 1000)
	assert.equal(a.unrealized, 0)
	assert.equal(a.unrealizedPct, 0)
})

ok("nav = cashBase + marketValueBase，byCurrency 三档齐全", () => {
	assert.equal(multi.navInfo.cashBase, 160159) // 98995 + 8495 * 7.2
	assert.equal(multi.navInfo.marketValueBase, 12520) // 11520 + 1000
	assert.equal(multi.navInfo.nav, 172679)
	assert.deepEqual(Object.keys(multi.navInfo.byCurrency), ["CNY", "USD", "HKD"])
	assert.deepEqual(multi.navInfo.byCurrency.CNY, { cash: 98995, marketValue: 1000 })
	assert.deepEqual(multi.navInfo.byCurrency.USD, { cash: 8495, marketValue: 1600 })
	assert.deepEqual(multi.navInfo.byCurrency.HKD, { cash: 0, marketValue: 0 })
})

ok("positions 能直接吃 symbol→quote 的对象与 null", () => {
	const fromMap = positions(multi.account, { "us:NVDA": makeQuote({ symbol: "us:NVDA", source: "test", price: 160 }) }, DEFAULT_FX, "CNY")
	assert.equal(fromMap.length, 2)
	assert.equal(fromMap.find((item) => item.symbol === "us:NVDA").stale, false)
	assert.equal(fromMap.find((item) => item.symbol === "sh:600519").stale, true)
	assert.equal(fromMap.find((item) => item.symbol === "sh:600519").price, 10)
	assert.equal(positions(multi.account, null, DEFAULT_FX, "CNY").every((item) => item.stale), true)
})

// ---------------------------------------------------------------------------
section("9. sellableQty（A 股 T+1）")
// ---------------------------------------------------------------------------

const day1 = Date.UTC(2026, 10, 30, 2, 0, 0) // 2026-11-30 10:00 北京
const day2 = Date.UTC(2026, 11, 1, 2, 0, 0) // 次日

ok("A 股当日买入不可卖，隔日全解锁", () => {
	const account = applyTrade(createAccount({ base: "CNY", initialCash: 100000, now: day1 }), {
		symbol: "sh:600519", market: "sh", side: "buy", qty: 100, price: 10, refPrice: 10,
		currency: "CNY", gross: 1000, fee: { commission: 5, stampTax: 0, transfer: 0, total: 5 }, cashDelta: -1005, ts: day1,
	})
	assert.equal(account.holdings["sh:600519"].lockedQty, 100)
	assert.equal(sellableQty(account, "sh:600519", day1), 0)
	assert.equal(sellableQty(account, "sh:600519", day2), 100)
	assert.equal(sellableQty(account, "us:NVDA", day1), 0)
})

ok("美股无 T+1：当日买入即可卖", () => {
	const account = applyTrade(createAccount({ base: "CNY", initialCash: { USD: 10000 }, now: day1 }), {
		symbol: "us:NVDA", market: "us", side: "buy", qty: 10, price: 100, refPrice: 100,
		currency: "USD", gross: 1000, fee: { commission: 1, stampTax: 0, transfer: 0, total: 1 }, cashDelta: -1001, ts: day1,
	})
	assert.equal(sellableQty(account, "us:NVDA", day1), 10)
	assert.equal(account.holdings["us:NVDA"].lockedQty, 0)
	assert.equal(account.holdings["us:NVDA"].lockedOn, null)
})

// ---------------------------------------------------------------------------
console.log("\n✅ ledger-smoke 全部通过（" + passed + " 项）")
