/**
 * M4 · 止盈止损冒烟测试（纯函数，不出网）
 *
 * 口径：相对**持仓均价**的浮盈/浮亏百分比；0 = 不启用；没行情就跳过；止盈排在止损前。
 *
 * 跑法：node test/risk-smoke.mjs
 */
import assert from "node:assert/strict"

const { planRiskExits } = await import("../lib/risk.js")

const account = {
	base: "CNY",
	holdings: {
		"us:NVDA": { qty: 10, avgCost: 100 },
		"us:AAPL": { qty: 5, avgCost: 200 },
		"us:TSLA": { qty: 3, avgCost: 100 },
		"sh:600519": { qty: 0, avgCost: 1400 },
	},
}
const quotes = [
	{ symbol: "us:NVDA", price: 130, currency: "USD" },
	{ symbol: "us:AAPL", price: 150, currency: "USD" },
	{ symbol: "us:TSLA", price: 100.5, currency: "USD" },
	{ symbol: "sh:600519", price: 1500, currency: "CNY" },
]

console.log("1. 都不启用就是空数组（默认不卖）")
{
	assert.deepEqual(planRiskExits({ account, quotes, rules: {} }), [])
	assert.deepEqual(planRiskExits({ account, quotes, rules: { takeProfitPct: 0, stopLossPct: 0 } }), [])
	assert.deepEqual(planRiskExits({}), [])
}

console.log("2. 止盈 +20% / 止损 -10%")
{
	const exits = planRiskExits({ account, quotes, rules: { takeProfitPct: 20, stopLossPct: 10 } })
	assert.equal(exits.length, 2, "NVDA 涨 30% 止盈、AAPL 跌 25% 止损，TSLA 0.5% 不动")
	const take = exits.find((row) => row.symbol === "us:NVDA")
	const stop = exits.find((row) => row.symbol === "us:AAPL")
	assert.equal(take.strategyId, "take-profit")
	assert.equal(take.side, "sell")
	assert.equal(take.qty, 10, "止损止盈都是清仓")
	assert.match(take.reason, /止盈 \+30\.0%/)
	assert.equal(stop.strategyId, "stop-loss")
	assert.match(stop.reason, /止损 -25\.0%/)
	assert.equal(exits[0].strategyId, "take-profit", "顺序稳定：先止盈后止损")
}

console.log("3. 只开止盈 / 只开止损")
{
	const onlyTake = planRiskExits({ account, quotes, rules: { takeProfitPct: 20 } })
	assert.deepEqual(onlyTake.map((row) => row.symbol), ["us:NVDA"])
	const onlyStop = planRiskExits({ account, quotes, rules: { stopLossPct: 10 } })
	assert.deepEqual(onlyStop.map((row) => row.symbol), ["us:AAPL"])
}

console.log("4. 阈值要能卡住")
{
	assert.deepEqual(planRiskExits({ account, quotes, rules: { takeProfitPct: 40, stopLossPct: 30 } }), [], "30% 涨不过 40% 的线、25% 跌不过 30% 的线")
	const tight = planRiskExits({ account, quotes, rules: { takeProfitPct: 0.4 } })
	assert.deepEqual(tight.map((row) => row.symbol), ["us:NVDA", "us:TSLA"], "0.4% 以上都算止盈（含 TSLA 的 0.5%）")
}

console.log("5. 没行情 / 零仓位要跳过")
{
	const noQuote = planRiskExits({ account, quotes: [{ symbol: "us:TSLA", price: 100 }], rules: { takeProfitPct: 20, stopLossPct: 10 } })
	assert.deepEqual(noQuote, [], "其余三只没有行情，判不了盈亏就不动")

	const half = planRiskExits({ account, quotes: [{ symbol: "us:NVDA", price: null }], rules: { takeProfitPct: 20 } })
	assert.deepEqual(half, [], "price 为 null 等于没行情")

	const zero = planRiskExits({ account: { holdings: { "us:NVDA": { qty: 0, avgCost: 100 } } }, quotes, rules: { takeProfitPct: 20 } })
	assert.deepEqual(zero, [], "零仓位不该产出卖单")
}

console.log("6. 行情传对象也行（与 intent.js 一致）")
{
	const exits = planRiskExits({ account, quotes: { "us:NVDA": { symbol: "us:NVDA", price: 130 } }, rules: { takeProfitPct: 20 } })
	assert.equal(exits.length, 1)
	assert.equal(exits[0].qty, 10)
}

console.log("risk-smoke OK：默认关 / 止盈止损 / 只开一边 / 阈值 / 没行情与零仓位跳过 / 对象行情")
