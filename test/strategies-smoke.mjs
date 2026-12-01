/**
 * M3 · 预设策略冒烟测试（纯函数，零 token、不出网）
 *
 * 五个策略各跑一遍：产出必须是**同一形状**的 intent（LLM 以后走同一个出口，ADR-003），
 * 金额按本位币预算折算到标的币种，且认不出的策略名一律退回「躺平」。
 *
 * 跑法：node test/strategies-smoke.mjs
 */
import assert from "node:assert/strict"

const { STRATEGIES, STRATEGY_IDS, TIER_STRATEGY_ID, countSoldTiers, pickStrategy, runStrategy } = await import("../lib/strategies.js")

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
		// 卖出型策略要的两样东西：净值（算目标仓位）与账本（数已卸几档）
		nav: 100000,
		ledger: { trades: [] },
		...overrides,
	}
}

assert.deepEqual(STRATEGY_IDS, ["dca", "momentum", "reversion", "allin", "rebalance", "tiered", "idle"], "策略表顺序是面板下拉的顺序")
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

console.log("6. 再平衡：卖超配补低配，卖单必须排在买单前面")
{
	const held = { base: "CNY", cash: { CNY: 40000 }, holdings: { "us:NVDA": { qty: 40, avgCost: 150 } } }
	// NVDA 40 股 × 150 USD × 7.2 = 43200 CNY；nav 10 万 → 目标 15% = 15000
	const result = runStrategy(
		"rebalance",
		context({ account: held, nav: 100000, config: { targetPositionPct: 15, rebalanceBandPct: 3, maxOrdersPerRound: 5 } }),
	)
	assert.equal(result.intents[0].side, "sell", "先减超配 —— 卖单在前，回笼的钱才算得进本轮现金")
	assert.equal(result.intents[0].symbol, "us:NVDA")
	assert.equal(result.intents[0].qty, 26, "(43200-15000)/1080 = 26 股，实际 " + result.intents[0].qty)
	const buys = result.intents.filter((row) => row.side === "buy")
	assert.deepEqual(buys.map((row) => row.symbol), ["us:AAPL", "sh:600519", "hk:00700"], "低配的三只按自选顺序补")
	assert.ok(Math.abs(buys[0].notional - 15000 / 7.2) < 0.02, "补到 15000 CNY 折 USD，实际 " + buys[0].notional)
	assert.equal(buys[1].notional, 15000, "人民币标的不折汇")
	assert.ok(Math.abs(buys[2].notional - 15000 / 0.92) < 0.02, "港币标的折算，实际 " + buys[2].notional)

	// 死区：10 股 = 10800 CNY，目标 70000×15% = 10500，差 300 < 死区 315 → 不动手
	const balanced = runStrategy(
		"rebalance",
		context({
			account: { base: "CNY", cash: { CNY: 0 }, holdings: { "us:NVDA": { qty: 10, avgCost: 150 } } },
			watchlist: ["us:NVDA"],
			nav: 70000,
			config: { targetPositionPct: 15, rebalanceBandPct: 3 },
		}),
	)
	assert.equal(balanced.intents.length, 0, "在死区里就别来回倒")
	assert.match(balanced.comment, /附近|不动/)

	// 一轮最多动 maxOrdersPerRound 只（4 条需求 → 只留 2 条）
	const capped = runStrategy(
		"rebalance",
		context({ account: held, nav: 100000, config: { targetPositionPct: 15, rebalanceBandPct: 3, maxOrdersPerRound: 2 } }),
	)
	assert.equal(capped.intents.length, 2)

	assert.equal(runStrategy("rebalance", context({ account: held, nav: 0 })).intents.length, 0, "没估值就别动")
}

console.log("7. 分批止盈：涨一档卸一层，已卸几档从账本数")
{
	const setup = {
		account: { base: "CNY", cash: { CNY: 0 }, holdings: { "us:NVDA": { qty: 30, avgCost: 100 } } },
		quotes: [{ symbol: "us:NVDA", price: 150, changePct: 0, currency: "USD" }],
		watchlist: ["us:NVDA"],
		config: { tierStepPct: 10, tierSellPct: 34 },
	}
	// +50% → 账面该到第 5 档；账本一条都没有 → 先补第 1 档：34% × 30 = 10 股（美股 lot=1）
	const first = runStrategy("tiered", context(setup))
	assert.equal(first.intents.length, 1)
	assert.equal(first.intents[0].side, "sell")
	assert.equal(first.intents[0].qty, 10)
	assert.equal(first.intents[0].strategyId, TIER_STRATEGY_ID, "账本靠这个标记数档位")
	assert.match(first.intents[0].reason, /第 1 档/)

	const ticks = (n) => ({ trades: Array.from({ length: n }, () => ({ symbol: "us:NVDA", side: "sell", strategyId: TIER_STRATEGY_ID, qty: 10 })) })
	assert.equal(countSoldTiers(ticks(3)).get("us:NVDA"), 3, "数档位只认自己的标记")
	const second = runStrategy("tiered", context({ ...setup, ledger: ticks(1) }))
	assert.match(second.intents[0].reason, /第 2 档/, "账本里卸过一次，这轮补第 2 档")
	assert.equal(runStrategy("tiered", context({ ...setup, ledger: ticks(5) })).intents.length, 0, "档位追上了就别再卖")

	// A 股一手 100 股：34% 折算 68 股不足一手 → 卖一手，别让撮合以 lot-size 拒单
	const cn = runStrategy(
		"tiered",
		context({
			account: { base: "CNY", cash: { CNY: 0 }, holdings: { "sh:600519": { qty: 200, avgCost: 1000 } } },
			quotes: [{ symbol: "sh:600519", price: 1200, changePct: 0, currency: "CNY" }],
			watchlist: ["sh:600519"],
			config: { tierStepPct: 10, tierSellPct: 34 },
		}),
	)
	assert.equal(cn.intents[0].qty, 100, "不足一手就卖一手，实际 " + cn.intents[0].qty)

	assert.equal(
		runStrategy("tiered", context({ ...setup, quotes: [{ symbol: "us:NVDA", price: 105, changePct: 0, currency: "USD" }] })).intents.length,
		0,
		"+5% 还没到第一档",
	)
	assert.equal(runStrategy("tiered", context({ ...setup, config: { tierStepPct: 0, tierSellPct: 34 } })).intents.length, 0, "档位设 0 = 不启用")
	// 移出自选的持仓：任何策略都卖不掉（护栏只放行自选），别在台词里说空话
	assert.equal(
		runStrategy("tiered", context({ ...setup, watchlist: ["us:AAPL"] })).intents.length,
		0,
		"不在自选里的持仓不碰",
	)
}

console.log("8. 认不出 / 缺行情 / 没钱 都要安静降级")
{
	assert.equal(pickStrategy("nope").id, "idle")
	assert.equal(pickStrategy(undefined).id, "idle")
	assert.equal(runStrategy("nope", context()).strategyId, "idle")

	const noQuotes = runStrategy("dca", context({ quotes: [] }))
	assert.equal(noQuotes.intents.length, 0, "没行情不许凭空下单")

	const noMoney = runStrategy("allin", context({ account: { base: "CNY", cash: { CNY: 0 }, holdings: {} } }))
	assert.equal(noMoney.intents.length, 0)
}

console.log("9. 七个策略的产物形状一致（同构是 ADR-003 的硬要求）")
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

console.log("strategies-smoke OK：定投 / 动量 / 均值回归 / 梭哈 / 再平衡 / 分批止盈 / 躺平 + 降级 + 同构")
