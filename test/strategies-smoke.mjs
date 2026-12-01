/**
 * M3 · 预设策略冒烟测试（纯函数，零 token、不出网）
 *
 * 五个策略各跑一遍：产出必须是**同一形状**的 intent（LLM 以后走同一个出口，ADR-003），
 * 金额按本位币预算折算到标的币种，且认不出的策略名一律退回「躺平」。
 *
 * 跑法：node test/strategies-smoke.mjs
 */
import assert from "node:assert/strict"

const { STRATEGIES, STRATEGY_IDS, pickStrategy, runStrategy } = await import("../lib/strategies.js")

const FX = { USD: 7.2, HKD: 0.92 }
const WATCH = ["us:NVDA", "us:AAPL", "sh:600519", "hk:00700"]
const QUOTES = [
	{ symbol: "us:NVDA", price: 150, changePct: 2.5, currency: "USD" },
	{ symbol: "us:AAPL", price: 350, changePct: 1.2, currency: "USD" },
	{ symbol: "sh:600519", price: 1472.36, changePct: -3.2, currency: "CNY" },
	{ symbol: "hk:00700", price: 350, changePct: -1.1, currency: "HKD" },
]

function context(overrides = {}) {
	return {
		quotes: QUOTES,
		watchlist: WATCH,
		account: { base: "CNY", cash: { CNY: 100000, USD: 0, HKD: 0 }, holdings: {} },
		config: { dcaNotional: 5000, maxOrdersPerRound: 5 },
		fx: FX,
		base: "CNY",
		...overrides,
	}
}

assert.deepEqual(STRATEGY_IDS, ["dca", "momentum", "reversion", "allin", "idle"], "策略表顺序是面板下拉的顺序")
for (const item of STRATEGIES) {
	assert.equal(typeof item.label, "string")
	assert.ok(item.label.length >= 2)
	assert.equal(typeof item.describe, "string")
}

console.log("1. 定投：只补没持仓的，金额按汇率折到标的币种")
{
	const result = runStrategy("dca", context())
	assert.equal(result.intents.length, 4, "四只都没持仓，各买一笔")
	assert.ok(Math.abs(result.intents[0].notional - 5000 / 7.2) < 0.01, "5000 CNY → USD，实际 " + result.intents[0].notional)
	assert.equal(result.intents[0].symbol, "us:NVDA", "顺序跟自选走")
	assert.equal(result.intents[0].side, "buy")
	assert.equal(result.intents[0].strategyId, "dca")

	const withHolding = runStrategy("dca", context({ account: { base: "CNY", cash: { CNY: 100000 }, holdings: { "us:NVDA": { qty: 10, avgCost: 150 } } } }))
	assert.equal(withHolding.intents.length, 3, "已持仓的不再补")
	assert.equal(withHolding.intents.some((row) => row.symbol === "us:NVDA"), false)
}

console.log("2. 动量：只挑红的，最多两只，每只 15% 现金")
{
	const result = runStrategy("momentum", context())
	assert.equal(result.intents.length, 2)
	assert.deepEqual(
		result.intents.map((row) => row.symbol),
		["us:NVDA", "us:AAPL"],
		"按涨幅从高到低",
	)
	const budget = 100000 * 0.15
	assert.ok(Math.abs(result.intents[0].notional - budget / 7.2) < 0.02, "15% 现金折 USD，实际 " + result.intents[0].notional)
	assert.match(result.comment, /跟一档|势头/)

	const allRed = runStrategy("momentum", { ...context(), quotes: QUOTES.map((row) => ({ ...row, changePct: -1 })) })
	assert.equal(allRed.intents.length, 0, "全绿就空手")
}

console.log("3. 均值回归：只捡跌超 2% 的，跌得最狠的排前面")
{
	const result = runStrategy("reversion", context())
	assert.equal(result.intents.length, 1, "只有茅台跌超 2%")
	assert.equal(result.intents[0].symbol, "sh:600519")
	assert.equal(result.intents[0].notional, 15000, "人民币标的不折汇")
	assert.match(result.intents[0].reason, /捡跌/)

	const calm = runStrategy("reversion", { ...context(), quotes: QUOTES.map((row) => ({ ...row, changePct: -0.5 })) })
	assert.equal(calm.intents.length, 0, "没跌到位就不动手")
}

console.log("4. 梭哈：压涨幅第一，金额=全部现金（仓位上限交给护栏剪）")
{
	const result = runStrategy("allin", context())
	assert.equal(result.intents.length, 1)
	assert.equal(result.intents[0].symbol, "us:NVDA")
	assert.ok(Math.abs(result.intents[0].notional - 100000 / 7.2) < 0.02, "全部现金折 USD，实际 " + result.intents[0].notional)
	assert.equal(result.intents[0].strategyId, "allin")
}

console.log("5. 躺平：零委托，但有话说")
{
	const result = runStrategy("idle", context())
	assert.equal(result.intents.length, 0)
	assert.ok(result.comment.length >= 4, "躺平也要给一句台词")
	assert.match(result.view, /自选平均/)
}

console.log("6. 认不出 / 缺行情 / 没钱 都要安静降级")
{
	assert.equal(pickStrategy("nope").id, "idle")
	assert.equal(pickStrategy(undefined).id, "idle")
	assert.equal(runStrategy("nope", context()).strategyId, "idle")

	const noQuotes = runStrategy("dca", context({ quotes: [] }))
	assert.equal(noQuotes.intents.length, 0, "没行情不许凭空下单")

	const noMoney = runStrategy("allin", context({ account: { base: "CNY", cash: { CNY: 0 }, holdings: {} } }))
	assert.equal(noMoney.intents.length, 0)
}

console.log("7. 五个策略的产物形状一致（同构是 ADR-003 的硬要求）")
{
	for (const id of STRATEGY_IDS) {
		const result = runStrategy(id, context())
		assert.equal(result.strategyId, id)
		assert.equal(typeof result.comment, "string")
		assert.equal(typeof result.view, "string")
		for (const intent of result.intents) {
			assert.equal(typeof intent.symbol, "string")
			assert.ok(intent.side === "buy" || intent.side === "sell")
			assert.ok(intent.qty !== undefined || intent.notional !== undefined, "至少要有数量或金额")
			assert.equal(typeof intent.reason, "string")
			assert.equal(intent.strategyId, id)
		}
	}
}

console.log("strategies-smoke OK：定投 / 动量 / 均值回归 / 梭哈 / 躺平 + 降级 + 同构")
