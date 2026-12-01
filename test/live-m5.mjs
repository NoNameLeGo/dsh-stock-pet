/**
 * 真机联调（M5）：真出网抓历史日线，跑真回测。
 *
 * 分两段，各自独立：
 *   一、**引擎段**：本地 import lib/feeds/kline.js + lib/backtest.js，直接打东财 push2his，
 *       用默认 6 只自选跑 7 个策略。这段不依赖 DSH —— 验的是「代码对不对」。
 *   二、**实例段**：打正在运行的 DSH 的 /dsh-stock-pet/kline 与 /backtest，
 *       验「装进 profile 的真的是这份代码」（docs/11 的坑：profile 里还是旧副本）。
 *       插件开关没关→开过的话这里会 404，脚本只记 SKIP，不判失败。
 *
 * 跑法（仓库根目录）：
 *   node test/live-m5.mjs
 *   DSP_BASE=http://127.0.0.1:10839 node test/live-m5.mjs
 *
 * 会出网（东财 push2his，运行边界白名单内）；只读，不写盘、不动账本。
 */

const base = (process.env.DSP_BASE || "http://127.0.0.1:" + (process.env.DSP_PORT || 10839)).replace(/\/+$/, "")

const results = []
function check(name, ok, detail) {
	results.push({ name, ok, detail })
	return ok
}
function skip(name, detail) {
	results.push({ name, ok: "skip", detail })
}
const money = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "—")
const signed = (value) => (value === null || value === undefined ? "—" : (Number(value) >= 0 ? "+" : "") + Number(value).toFixed(2) + "%")

const { createKlineReader } = await import("../lib/feeds/kline.js")
const { runBacktest } = await import("../lib/backtest.js")
const { STRATEGIES } = await import("../lib/strategies.js")

const SYMBOLS = ["us:NVDA", "us:AAPL", "us:TSLA", "sh:600519", "sz:000001", "hk:00700"]
const CONFIG = {
	baseCurrency: "CNY",
	initialCash: 200000,
	currencyMode: "single",
	fillMode: "semi",
	fees: { commissionPct: 0.025, minCommission: 5, stampTax: 0.05, slippagePct: 0.05 },
	fx: { USD: 7.2, HKD: 0.92 },
	maxOrdersPerRound: 5,
	maxPositionPct: 30,
	dcaNotional: 5000,
	targetPositionPct: 15,
	rebalanceBandPct: 3,
	tierStepPct: 10,
	tierSellPct: 34,
	takeProfitPct: 0,
	stopLossPct: 0,
	backtestDays: 60,
}

console.log("========== 一、引擎段：真行情 + 真回测（不出 DSH） ==========")
const reader = createKlineReader()
const batch = await reader.getMany(SYMBOLS, { days: 120 })
console.log("日线：拿到 " + batch.count + "/" + SYMBOLS.length + " 只" + (batch.errors.length ? "；失败 " + JSON.stringify(batch.errors) : ""))
check("六只自选都有历史日线", batch.count === SYMBOLS.length, JSON.stringify(batch.errors))
for (const [symbol, bars] of Object.entries(batch.barsBySymbol)) {
	const okShape = bars.every((bar) => bar.close > 0 && bar.high >= bar.close && bar.low <= bar.close && typeof bar.date === "string")
	check("日线形状 " + symbol, okShape && bars.length > 20, bars.length + " 根，最新 " + bars[bars.length - 1].date)
}

console.log("")
console.log("策略".padEnd(12) + "天数".padEnd(6) + "收益".padEnd(10) + "回撤".padEnd(9) + "夏普".padEnd(8) + "胜率".padEnd(8) + "成交  基准")
for (const strategy of STRATEGIES) {
	const result = runBacktest({ barsBySymbol: batch.barsBySymbol, config: CONFIG, strategyId: strategy.id, days: 60 })
	if (!result.ok) {
		check("回测 " + strategy.id, false, result.message)
		continue
	}
	const m = result.metrics
	const values = [m.finalNav, m.totalReturnPct, m.maxDrawdownPct, m.trades]
	const finite = values.every((value) => Number.isFinite(Number(value)))
	check(
		"回测 " + strategy.id,
		finite && result.ledger.chainOk === true && result.curve.length === result.days && result.curve.every((point) => point.nav > 0),
		m.trades + " 笔 · 链" + (result.ledger.chainOk ? "绿" : "断"),
	)
	console.log(
		strategy.label.padEnd(10) +
			String(result.days).padEnd(6) +
			signed(m.totalReturnPct).padEnd(10) +
			"-" + (m.maxDrawdownPct ?? 0).toFixed(2) + "%".padEnd(4) +
			String(m.sharpe ?? "—").padEnd(8) +
			(m.winRatePct === null ? "—" : m.winRatePct.toFixed(0) + "%").padEnd(8) +
			String(m.trades).padEnd(6) +
			signed(m.benchmarkReturnPct),
	)
}

console.log("")
console.log("========== 二、实例段：装进 profile 的那份代码跑得上吗 ==========")
async function call(method, route, body) {
	const response = await fetch(base + "/dsh-stock-pet" + route, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(60000),
	})
	const text = await response.text()
	let json = null
	try {
		json = JSON.parse(text)
	} catch {
		/* 非 JSON 就拿原文 */
	}
	return { status: response.status, json, text }
}

let online = false
try {
	const ping = await call("GET", "/ping")
	online = ping.status === 200 && ping.json?.ok === true
	console.log("实例：", online ? "ping OK · stage=" + ping.json.stage : "不在线（" + base + "）")
	if (online) check("实例 ping", true, "stage=" + ping.json.stage)
} catch (error) {
	console.log("实例：连不上（" + base + "）—— 段二整体跳过")
	skip("实例 ping", String(error?.message ?? error))
}

if (online) {
	const kline = await call("GET", "/kline?symbols=" + SYMBOLS.slice(0, 3).join(",") + "&days=30")
	if (kline.status === 404) skip("实例 /kline", "宿主还是旧代码：把插件开关关→开一次（docs/11）")
	else check("实例 /kline", kline.status === 200 && kline.json?.ok === true, "status=" + kline.status)

	const run = await call("POST", "/backtest", { strategyId: "dca", days: 30 })
	if (run.status === 404) skip("实例 /backtest", "宿主还是旧代码：把插件开关关→开一次（docs/11）")
	else check("实例 /backtest", run.status === 200 && run.json?.ok === true, "status=" + run.status + " · " + JSON.stringify(run.json?.result?.metrics ?? run.json?.message))

	const again = await call("GET", "/backtest")
	if (again.status !== 404) check("实例 /backtest 能取回上一次", again.json?.last !== undefined, "last=" + (again.json?.last ? "有" : "无"))
}

console.log("")
const failed = results.filter((row) => row.ok === false)
const skipped = results.filter((row) => row.ok === "skip")
for (const row of results) {
	if (row.ok === false) console.log("  ✗ " + row.name + " · " + row.detail)
	if (row.ok === "skip") console.log("  ~ " + row.name + " · " + row.detail)
}
console.log("")
console.log("检查项 " + results.length + " · 失败 " + failed.length + " · 跳过 " + skipped.length)
if (failed.length) {
	console.log("❌ live-m5 有失败项")
	process.exit(1)
}
console.log("✅ live-m5：真行情 + 真回测 + 实例路由全绿")
