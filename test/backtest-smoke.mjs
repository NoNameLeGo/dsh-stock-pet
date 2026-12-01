/**
 * M5 · 回测快进冒烟测试（纯函数，零 token、不出网）
 *
 * 要证的四件事：
 *   1. 「快进」走的是**同一撮合器 + 同一本哈希账本**（跑完链必须绿）；
 *   2. **不偷看未来**（把窗口之后的 bar 删掉，前面每一天的净值一分不差）；
 *   3. 风控先于策略、护栏与拒单都如实记账（drops / rejects 分开数）；
 *   4. 同输入必得同输出（回测能当回归测试用）。
 *
 * 跑法：node test/backtest-smoke.mjs
 */
import assert from "node:assert/strict"

const { DEFAULT_DAYS, MAX_DAYS, runBacktest } = await import("../lib/backtest.js")

/** 造一串日线（跳过周末）：base 价 + 每根固定涨跌 + 一点正弦噪声。 */
function makeBars({ start = "2026-06-01", count = 80, price = 100, drift = 0.004, wave = 0.01, skipWeekend = true } = {}) {
	const bars = []
	const cursor = new Date(start + "T00:00:00Z")
	let value = price
	let i = 0
	while (bars.length < count) {
		cursor.setUTCDate(cursor.getUTCDate() + 1)
		const day = cursor.getUTCDay()
		if (skipWeekend && (day === 0 || day === 6)) continue
		value = value * (1 + drift + Math.sin(i / 4) * wave)
		const close = Math.round(value * 100) / 100
		const date = cursor.toISOString().slice(0, 10)
		i += 1
		bars.push({ date, ts: cursor.getTime(), open: Math.round(close * 0.998 * 100) / 100, close, high: Math.round(close * 1.01 * 100) / 100, low: Math.round(close * 0.99 * 100) / 100, volume: 1000, turnover: close * 1000 })
	}
	return bars
}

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
	takeProfitPct: 0,
	stopLossPct: 0,
}

console.log("1. 没有历史数据：明确回 no-bars，不抛")
{
	const empty = runBacktest({ barsBySymbol: {}, config: CONFIG })
	assert.equal(empty.ok, false)
	assert.equal(empty.code, "no-bars")
	assert.deepEqual(runBacktest({}), { ok: false, code: "no-bars", message: empty.message })
}

console.log("2. 拼不出两个交易日：回 too-short")
{
	// 同一日期的两根 bar 会被去重成一根 —— 日历只剩一天，算不出任何一天的收益
	const single = makeBars({ count: 2 })
	const sameDay = [{ ...single[0], close: single[0].close + 1 }, single[0]]
	const short = runBacktest({ barsBySymbol: { "us:NVDA": sameDay }, config: CONFIG })
	assert.equal(short.ok, false)
	assert.equal(short.code, "too-short")
	// 只有一根 bar 的标的连日历都进不去
	const nothing = runBacktest({ barsBySymbol: { "us:NVDA": [single[0]] }, config: CONFIG })
	assert.equal(nothing.code, "no-bars")
}

console.log("3. 跑得通：曲线点数 = 交易日数，账本哈希链是绿的")
{
	const bars = makeBars({ count: 60 })
	const result = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: CONFIG, strategyId: "momentum", days: 30 })
	assert.equal(result.ok, true)
	assert.equal(result.days, 30)
	assert.equal(result.curve.length, 30)
	assert.equal(result.ledger.chainOk, true, "回测用的必须是同一本哈希账本，且跑完要能自检通过")
	assert.equal(result.base, "CNY")
	assert.equal(result.metrics.trades, result.ledger.trades)
	// 曲线每一点都得是正数，且现金 + 市值 = 净值
	for (const point of result.curve) {
		assert.ok(point.nav > 0, "净值不该是 0 或负数")
		assert.ok(Math.abs(point.cash + point.marketValue - point.nav) < 0.05, "现金 + 市值必须等于净值")
	}
	// 第一天就成交的话，净值 = 本金 - 手续费 - 滑点（不会平白无故高过本金）
	assert.ok(result.curve[0].nav <= 200000 && result.curve[0].nav > 199000, "第一天的净值只该被交易成本拉低一点点")
}

console.log("4. 不偷看未来：多喂后面 40 根 bar，前面任何一天的净值都不该变")
{
	const bars = makeBars({ count: 120, drift: 0.002 })
	// 两个窗口都从第 1 天开始：短的吃到第 80 根，长的吃到第 120 根
	const short = runBacktest({ barsBySymbol: { "us:NVDA": bars.slice(0, 80) }, config: CONFIG, strategyId: "momentum", days: 80 })
	const long = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: CONFIG, strategyId: "momentum", days: 120 })
	assert.equal(short.days, 80)
	assert.equal(long.days, 120)
	const head = long.curve.slice(0, 80).map((point) => [point.date, point.nav])
	assert.deepEqual(short.curve.map((point) => [point.date, point.nav]), head, "后面 40 天的数据不该回头改写前面的净值")
}

console.log("5. 同输入必得同输出（回测能当回归测试）")
{
	const bars = makeBars({ count: 60 })
	const args = { barsBySymbol: { "us:NVDA": bars, "hk:00700": makeBars({ count: 60, price: 350, drift: -0.001 }) }, config: CONFIG, strategyId: "rebalance", days: 25 }
	const a = runBacktest(args)
	const b = runBacktest(args)
	assert.deepEqual(a, b, "两次跑必须完全一致")
}

console.log("6. 定投：第一天铺底仓，之后「手里都有了」不再追")
{
	const bars = makeBars({ count: 30, price: 150 })
	const result = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: CONFIG, strategyId: "dca", days: 10 })
	assert.ok(result.metrics.trades >= 1, "定投第一轮应该真的买进来")
	assert.ok(result.comments.some((item) => item.comment.includes("手里都有了")), "台词要说清「为什么不买了」")
	assert.equal(result.ledger.chainOk, true)
}

console.log("7. 买不起整手：护栏砍单进 drops（不是撮合拒单）")
{
	// 茅台 1472 一手 100 股 ≈ 14.7 万，20 万本金 + 30% 仓位上限 = 一定买不起
	const bars = makeBars({ count: 30, price: 1472 })
	const result = runBacktest({ barsBySymbol: { "sh:600519": bars }, config: { ...CONFIG, dcaNotional: 5000 }, strategyId: "dca", days: 10 })
	assert.equal(result.metrics.trades, 0)
	assert.ok(result.drops.total >= 1, "砍单要计数")
	assert.deepEqual(Object.keys(result.drops.byCode), ["too-small"])
	assert.equal(result.rejects.total, 0, "没走到撮合就不该算拒单")
}

console.log("8. 风控先于策略：止盈触发那天必须出现卖单")
{
	const bars = makeBars({ count: 40, drift: 0.02, wave: 0 })
	// 先建仓，再打开止盈：takeProfitPct=1 几乎第二天就会触发
	const build = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: { ...CONFIG, fillMode: "simple" }, strategyId: "dca", days: 30 })
	assert.ok(build.metrics.trades >= 1)
	const result = runBacktest({
		barsBySymbol: { "us:NVDA": bars },
		config: { ...CONFIG, fillMode: "simple", strategyId: "dca", takeProfitPct: 1 },
		strategyId: "dca",
		days: 30,
	})
	assert.ok(result.metrics.trades >= 2, "买入 + 止盈卖出")
	assert.equal(result.metrics.wins + result.metrics.losses >= 1, true, "卖出要能判出胜负")
	assert.ok(result.metrics.winRatePct !== null, "有卖出就该有胜率")
}

console.log("9. 费用与滑点：simple 档零费零滑点，semi 档成交价更差")
{
	const bars = makeBars({ count: 20, drift: 0 })
	const simple = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: { ...CONFIG, fillMode: "simple" }, strategyId: "dca", days: 5 })
	const semi = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: { ...CONFIG, fillMode: "semi" }, strategyId: "dca", days: 5 })
	assert.equal(simple.fills[0].fee, 0, "simple 档不算费用")
	assert.ok(semi.fills[0].fee > 0, "semi 档必须算费用")
	assert.ok(semi.fills[0].price > simple.fills[0].price, "买入滑点是加价，成交价只会更差")
}

console.log("10. 基准与超额：等权躺平的收益要如实算出来")
{
	const up = makeBars({ count: 40, drift: 0.01, wave: 0 })
	const result = runBacktest({ barsBySymbol: { "us:NVDA": up }, config: CONFIG, strategyId: "idle", days: 20 })
	assert.ok(result.metrics.benchmarkReturnPct > 0, "单边上涨的基准必须是正的")
	assert.equal(result.metrics.trades, 0, "躺平策略一笔都不该成交")
	assert.ok(
		Math.abs(result.metrics.excessPct - (result.metrics.totalReturnPct - result.metrics.benchmarkReturnPct)) < 0.02,
		"超额收益 = 策略收益 - 基准收益",
	)
	assert.equal(result.curve[0].nav, 200000, "一笔都不成交时，第一天净值就是本金")
	assert.equal(result.symbols.length, 1)
	assert.ok(result.symbols[0].kline.length > 0, "K 线缩略图数据要一起回")
}

console.log("11. 天数护栏：默认 60、上限 250，超出就夹住")
{
	assert.equal(DEFAULT_DAYS, 60)
	assert.equal(MAX_DAYS, 250)
	const bars = makeBars({ count: 400 })
	const result = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: CONFIG, strategyId: "idle", days: 9999 })
	assert.equal(result.days, 250)
	const short = runBacktest({ barsBySymbol: { "us:NVDA": bars }, config: CONFIG, strategyId: "idle", days: 1 })
	assert.ok(short.days >= 2, "至少要两天才有收益可算")
}

console.log("\n✅ 回测冒烟：11 段全绿")
