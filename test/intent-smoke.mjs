/**
 * M3 · intent 护栏冒烟测试（纯函数，不出网、不碰磁盘）
 *
 * 覆盖两件事：
 *   1. schema 收口：认不出的代码 / 方向 / 缺数量 / 限价缺价，一律进 dropped 而不是抛异常
 *   2. 确定性护栏：自选、卖空、去重、单轮数量、单只仓位、现金、整手预检
 *
 * 跑法：node test/intent-smoke.mjs
 */
import assert from "node:assert/strict"

const { DROP_CODES, MIN_NOTIONAL_BASE, applyGuardrails, normalizeIntent } = await import("../lib/intent.js")

const FX = { USD: 7.2, HKD: 0.92 }
const WATCH = ["us:NVDA", "us:AAPL", "sh:600519", "hk:00700"]
const QUOTES = [
	{ symbol: "us:NVDA", price: 150, changePct: 2.5, currency: "USD" },
	{ symbol: "us:AAPL", price: 350, changePct: 1.2, currency: "USD" },
	{ symbol: "sh:600519", price: 1472.36, changePct: -3.2, currency: "CNY" },
	{ symbol: "hk:00700", price: 350, changePct: -1.1, currency: "HKD" },
]

/** 默认账户：20 万本位币现金，无持仓。 */
function account(overrides = {}) {
	return { base: "CNY", cash: { CNY: 200000, USD: 0, HKD: 0 }, holdings: {}, ...overrides }
}

function guard(intents, overrides = {}) {
	return applyGuardrails({
		intents,
		config: { maxOrdersPerRound: 5, maxPositionPct: 30, allowShort: false, ...(overrides.config ?? {}) },
		watchlist: WATCH,
		quotes: overrides.quotes ?? QUOTES,
		account: overrides.account ?? account(),
		fx: FX,
		base: "CNY",
		nav: overrides.nav ?? 200000,
	})
}

console.log("1. normalizeIntent 收口")
{
	const ok = normalizeIntent({ symbol: "us:nvda", side: "buy", notional: 1000 })
	assert.equal(ok.ok, true, "合法 intent 应通过")
	assert.equal(ok.intent.symbol, "us:NVDA", "代码要归一成规范 id")
	assert.equal(ok.intent.notional, 1000)
	assert.equal(ok.intent.type, "market", "默认市价单")

	const qtyFirst = normalizeIntent({ symbol: "us:NVDA", side: "buy", qty: 2, notional: 9999 })
	assert.equal(qtyFirst.intent.qty, 2)
	assert.equal(qtyFirst.intent.notional, null, "qty 优先（与撮合契约一致），notional 要清掉")

	for (const [label, raw, code] of [
		["认不出的代码", { symbol: "???", side: "buy", notional: 100 }, "bad-intent"],
		["方向不对", { symbol: "us:NVDA", side: "hold", notional: 100 }, "bad-intent"],
		["没有数量也没有金额", { symbol: "us:NVDA", side: "buy" }, "bad-intent"],
		["限价单没给价", { symbol: "us:NVDA", side: "buy", qty: 1, type: "limit" }, "bad-intent"],
		["不是对象", null, "bad-intent"],
	]) {
		const result = normalizeIntent(raw)
		assert.equal(result.ok, false, label + " 应该被拒")
		assert.equal(result.code, code, label + " 的码要稳定")
	}

	const limit = normalizeIntent({ symbol: "us:NVDA", side: "buy", qty: 1, type: "limit", limitPrice: 149 })
	assert.equal(limit.ok, true)
	assert.equal(limit.intent.type, "limit")
	assert.equal(limit.intent.limitPrice, 149)
}

console.log("2. 单条想买 → 原样放行")
{
	const result = guard([{ symbol: "us:NVDA", side: "buy", notional: 500 }])
	assert.equal(result.intents.length, 1)
	assert.equal(result.dropped.length, 0)
	assert.equal(result.intents[0].notional, 500, "没触顶时不许动用户的金额")
}

console.log("3. 不在自选里 → not-watched")
{
	const result = guard([{ symbol: "us:TSLA", side: "buy", notional: 500 }])
	assert.equal(result.intents.length, 0)
	assert.equal(result.dropped[0].code, "not-watched")
}

console.log("4. 同一只票两条 → 只留第一条")
{
	const result = guard([
		{ symbol: "us:NVDA", side: "buy", notional: 500 },
		{ symbol: "us:NVDA", side: "buy", notional: 800 },
	])
	assert.equal(result.intents.length, 1)
	assert.equal(result.intents[0].notional, 500)
	assert.equal(result.dropped[0].code, "duplicate")
}

console.log("5. 单只仓位上限 30%：超了就裁剪，不整单丢")
{
	// nav 20 万 → 单只上限 6 万；5000 USD ≈ 36000 CNY 还在限内，8000 USD ≈ 57600 也在限内
	// 用 12000 USD（86400 CNY）才超：裁到 60000 CNY
	const result = guard([{ symbol: "us:NVDA", side: "buy", notional: 12000 }])
	assert.equal(result.intents.length, 1, "裁到上限内就该保留")
	assert.ok(Math.abs(result.intents[0].notional - 60000 / 7.2) < 0.02, "应按 60000 CNY 折算，实际 " + result.intents[0].notional)
}

console.log("6. 仓位已满 → position-cap")
{
	const holdings = { "us:NVDA": { qty: 400, avgCost: 150 } } // 400 × 150 × 7.2 = 432000 > 60000
	const result = guard([{ symbol: "us:NVDA", side: "buy", notional: 500 }], { account: account({ holdings }) })
	assert.equal(result.intents.length, 0)
	assert.equal(result.dropped[0].code, "position-cap")
}

console.log("7. 现金不够 → 顺序裁剪，裁不动就 insufficient-cash")
{
	const result = guard(
		[
			{ symbol: "us:NVDA", side: "buy", notional: 2777.78 }, // ≈ 20000 CNY
			{ symbol: "us:AAPL", side: "buy", notional: 2777.78 }, // 还想再来 20000 CNY
		],
		{ account: account({ cash: { CNY: 30000, USD: 0, HKD: 0 } }) },
	)
	assert.equal(result.intents.length, 2, "第二条应该被调小而不是丢掉")
	assert.ok(result.intents[1].notional < 1500, "第二条要按剩下的 1 万裁剪，实际 " + result.intents[1].notional)

	const broke = guard([{ symbol: "us:NVDA", side: "buy", notional: 500 }], {
		account: account({ cash: { CNY: 150, USD: 0, HKD: 0 } }),
	})
	assert.equal(broke.intents.length, 0)
	assert.equal(broke.dropped[0].code, "insufficient-cash")
	assert.ok(MIN_NOTIONAL_BASE > 150)
}

console.log("8. 单轮数量上限")
{
	const result = guard(
		[
			{ symbol: "us:NVDA", side: "buy", notional: 300 },
			{ symbol: "us:AAPL", side: "buy", notional: 300 },
			{ symbol: "sh:600519", side: "buy", notional: 300000 },
		],
		{ config: { maxOrdersPerRound: 2 } },
	)
	assert.equal(result.intents.length, 2)
	assert.equal(result.dropped.some((row) => row.code === "too-many-orders"), true, "第三条应撞数量上限")
}

console.log("9. 卖：没持仓不许卖空，超量裁到持仓")
{
	const short = guard([{ symbol: "hk:00700", side: "sell", qty: 10 }])
	assert.equal(short.intents.length, 0)
	assert.equal(short.dropped[0].code, "short-not-allowed")

	const holdings = { "hk:00700": { qty: 50, avgCost: 340 } }
	const sell = guard([{ symbol: "hk:00700", side: "sell", qty: 200 }], { account: account({ holdings }) })
	assert.equal(sell.intents.length, 1)
	assert.equal(sell.intents[0].qty, 50, "超量卖要裁到全部持仓")

	const byNotional = guard([{ symbol: "hk:00700", side: "sell", notional: 999999 }], { account: account({ holdings }) })
	assert.equal(byNotional.intents.length, 1)
	assert.ok(Math.abs(byNotional.intents[0].notional - 50 * 350) < 0.01, "按持仓市值折算，实际 " + byNotional.intents[0].notional)
}

console.log("10. 整手预检：5000 元买茅台 → too-small（不是撮合才拒）")
{
	const result = guard([{ symbol: "sh:600519", side: "buy", notional: 5000 }])
	assert.equal(result.intents.length, 0)
	assert.equal(result.dropped[0].code, "too-small")
	assert.match(result.dropped[0].detail ?? "", /一手 100 股/, "要告诉用户一手多少股")
}

console.log("11. 码表封闭：护栏只吐 DROP_CODES 里有的码")
{
	const result = guard([
		{ symbol: "us:TSLA", side: "buy", notional: 500 },
		{ symbol: "us:NVDA", side: "buy", notional: 500 },
		{ symbol: "us:NVDA", side: "buy", notional: 500 },
		{ symbol: "hk:00700", side: "sell", qty: 1 },
		{ symbol: "sh:600519", side: "buy", notional: 100 },
	])
	for (const row of result.dropped) {
		assert.ok(Object.prototype.hasOwnProperty.call(DROP_CODES, row.code), "认不出的拒收码: " + row.code)
	}
	assert.ok(result.dropped.length >= 4)
}

console.log("12. 同一轮卖出回笼的钱能供后面的买单用（再平衡靠这条才能先减后补）")
{
	// 200 股 NVDA × 150 × 7.2 = 216000 CNY 市值；现金只剩 1000
	const holdings = { "us:NVDA": { qty: 200, avgCost: 100 } }
	const poor = { cash: { CNY: 1000, USD: 0, HKD: 0 }, holdings }
	const result = guard(
		[
			{ symbol: "us:NVDA", side: "sell", qty: 100 }, // 回笼 ≈ 108000 CNY（折 99.5%）
			{ symbol: "us:AAPL", side: "buy", notional: 10000 }, // ≈ 72000 CNY，纯靠卖出的钱
		],
		{ account: account(poor), nav: 400000 },
	)
	assert.equal(result.intents.length, 2, "先卖后买要都能过闸")
	assert.equal(result.intents[0].side, "sell")
	assert.equal(result.intents[1].side, "buy")
	assert.ok(Math.abs(result.intents[1].notional - 10000) < 0.01, "有钱就按原额买，实际 " + result.intents[1].notional)

	// 反证：把买单放在卖单前面，只算账上那 1000 → 同一个买意被打到 138.89 USD
	const reversed = guard(
		[
			{ symbol: "us:AAPL", side: "buy", notional: 10000 },
			{ symbol: "us:NVDA", side: "sell", qty: 100 },
		],
		{ account: account(poor), nav: 400000 },
	)
	const reversedBuy = reversed.intents.find((row) => row.side === "buy")
	assert.ok(reversedBuy && reversedBuy.notional < 200, "顺序敏感是刻意的：买单先算就只能买到一点点，实际 " + reversedBuy?.notional)
}

console.log("intent-smoke OK：schema 收口 / 自选 / 去重 / 数量上限 / 单只仓位 / 现金顺序裁剪 / 卖空 / 整手预检 / 卖出回笼")
