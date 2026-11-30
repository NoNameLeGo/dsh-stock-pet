/**
 * 撮合引擎冒烟测试（M2）
 *
 * 契约 docs/09 §4（撮合）+ §9（测试要求）。覆盖：
 *   - 三档 × 三市场矩阵各打一发成交（9 笔）
 *   - 拒单码表全覆盖（§4.2 表是 14 行；§9 写「13 个」是笔误，按表格实现）
 *   - 费用算式硬数字（A 股 10 元买 100 股 → 佣金 5 / 印花税 0 / 现金 -1005.51）
 *   - 滑点方向（买加价、卖减价）、notional 整手对齐、simple 档零费零滑点小数股
 *   - 纯函数性：调用前后入参 structuredClone 快照 deepEqual
 *
 * 跑法：node test/matching-smoke.mjs（零依赖、不出网、不 import node:fs）
 */
import assert from "node:assert/strict"
import { MARKET_RULES, REJECT_CODES, matchOrder } from "../lib/matching.js"
import { makeQuote } from "../lib/feeds/quote.js"

/** 2026-11-30 14:00 北京时间（= 06:00 UTC）：既让「今天」好算，也避开跨日边界。 */
const NOW = Date.UTC(2026, 10, 30, 6, 0, 0)
const TODAY_SH = "2026-11-30"

/** 4 位小数内算相等（round4 的精度就是 4 位）。 */
function closeTo(actual, expected, label = "") {
	assert.equal(typeof actual, "number", label + " 应为数字，实际是 " + actual)
	assert.ok(Math.abs(actual - expected) <= 1e-4, label + " 期望 " + expected + "，实际 " + actual)
}

/** 造行情走 M1 的 makeQuote，保证形状与线上完全一致（多给的字段手动补）。 */
function quoteOf(symbol, price, extra = {}) {
	return { ...makeQuote({ symbol, source: "test", price, ...extra }), ...pickings(extra) }
}

/** makeQuote 只认它认识的字段（suspended 之类不在里面），额外字段单独摊上去。 */
function pickings(extra) {
	const out = {}
	for (const key of ["suspended"]) if (key in extra) out[key] = extra[key]
	return out
}

const CONFIG = {
	fillMode: "semi",
	allowShort: false,
	fees: { commissionPct: 0.025, minCommission: 5, stampTax: 0.05, slippagePct: 0.05 },
}

/** 造配置：只改要改的那几项，费用表浅合并。 */
function config(patch = {}) {
	return { ...CONFIG, ...patch, fees: { ...CONFIG.fees, ...(patch.fees ?? {}) } }
}

/** 造账户：默认三种币都够用，避免每个用例都写一遍现金。 */
function account({ cash = {}, holdings = {} } = {}) {
	return { base: "CNY", cash: { CNY: 500000, USD: 100000, HKD: 500000, ...cash }, holdings }
}

/** 造持仓（键必须是规范 id）。 */
function holdingsOf(symbol, qty, patch = {}) {
	return {
		[symbol]: { symbol, qty, avgCost: 10, lockedQty: 0, lockedOn: null, openedAt: NOW, lastTradeAt: NOW, ...patch },
	}
}

/** 断言拒单，并记账「这个码测过了」。 */
const hit = new Set()
function expectReject(label, result, code) {
	assert.equal(result.ok, false, label + " 应当被拒单")
	assert.equal(result.reject.code, code, label + " 拒单码不对：" + result.reject.code)
	assert.equal(typeof result.reject.message, "string", label + " 必须带中文提示")
	assert.ok(result.reject.message.length > 0 && result.reject.message.length <= 30, label + " 提示语应为 ≤30 字，实际 " + result.reject.message.length)
	assert.ok(REJECT_CODES[code], label + " 的码必须在 REJECT_CODES 里")
	hit.add(code)
	return result.reject
}

/** 一次撮合，省掉重复的 now/config。 */
function order(args, cfg = config()) {
	return matchOrder({ now: NOW, config: cfg, account: account(), ...args })
}

// ---------- 一、规则表自检（被别人 import 的常量不能写错） ----------
{
	assert.equal(MARKET_RULES.us.lotSize, 1, "美股最小 1 股")
	assert.equal(MARKET_RULES.sh.lotSize, 100, "A 股整手 100 股")
	assert.equal(MARKET_RULES.sz.lotSize, 100, "深市同沪市")
	assert.equal(MARKET_RULES.hk.lotSize, 100, "港股缺省 100 股（腾讯 00700）")
	assert.equal(MARKET_RULES.sh.t1, true, "A 股有 T+1")
	assert.equal(MARKET_RULES.us.t1, false, "美股没有 T+1")
	assert.equal(MARKET_RULES.hk.t1, false, "港股没有 T+1")
	assert.equal(MARKET_RULES.sh.priceLimited, true, "A 股有涨跌停")
	assert.equal(MARKET_RULES.hk.stampTaxPct.buy, 0.1, "港股印花税双边 0.1%")
	assert.equal(MARKET_RULES.us.stampTaxPct.sell, 0, "美股没有印花税")
}

// ---------- 二、三档 × 三市场矩阵：每格都要能成交 ----------
{
	const MATRIX = [
		{ market: "us", symbol: "us:NVDA", price: 150.49, qty: 10, currency: "USD" },
		{ market: "sh", symbol: "sh:600519", price: 1472.36, qty: 100, currency: "CNY" },
		{ market: "hk", symbol: "hk:00700", price: 352, qty: 100, currency: "HKD" },
	]
	for (const mode of ["simple", "semi", "real"]) {
		for (const row of MATRIX) {
			const res = order(
				{
					order: { symbol: row.symbol, side: "buy", qty: row.qty },
					quote: quoteOf(row.symbol, row.price, { prevClose: row.price }),
				},
				config({ fillMode: mode }),
			)
			const tag = mode + "/" + row.market
			assert.equal(res.ok, true, tag + " 应成交：" + JSON.stringify(res.reject ?? {}))
			assert.equal(res.fill.symbol, row.symbol, tag + " 成交 symbol 应为规范 id")
			assert.equal(res.fill.market, row.market, tag + " market")
			assert.equal(res.fill.qty, row.qty, tag + " qty")
			assert.equal(res.fill.currency, row.currency, tag + " currency")
			assert.equal(res.fill.refPrice, row.price, tag + " refPrice 必须是行情原价")
			closeTo(res.fill.gross, res.fill.qty * res.fill.price, tag + " gross = qty * price")
			closeTo(res.fill.cashDelta, -(res.fill.gross + res.fill.fee.total), tag + " 买入 cashDelta = -(gross+total)")
			if (mode === "simple") {
				assert.equal(res.fill.price, row.price, tag + " simple 档零滑点")
				assert.equal(res.fill.fee.total, 0, tag + " simple 档零费用")
				assert.equal(res.fill.slipPct, 0, tag + " simple 档滑点为 0")
			} else {
				assert.ok(res.fill.price > row.price, tag + " 买入成交价必须高于参考价（滑点方向）")
				assert.ok(res.fill.fee.total > 0, tag + " semi/real 必须收费用")
			}
		}
	}
}

// ---------- 三、A 股买入：手算得出来的那组硬数字（§9 举的例子） ----------
{
	// 用 10 元的「模拟价」而不是茅台真实价，纯粹为了手算
	const res = order({
		order: { symbol: "sh:600519", side: "buy", qty: 100 },
		quote: quoteOf("sh:600519", 10, { prevClose: 10, name: "贵州茅台" }),
	})
	assert.equal(res.ok, true, "A 股买入应成交")
	const fill = res.fill
	closeTo(fill.price, 10.005, "semi 买入价 = 10 * (1 + 0.05%)")
	assert.ok(fill.price > fill.refPrice, "买入滑点必须把成交价抬高")
	closeTo(fill.gross, 1000.5, "gross = 100 * 10.005")
	assert.equal(fill.fee.commission, 5, "佣金 max(5, 1000.5*0.025%) = 5（最低佣金生效）")
	assert.equal(fill.fee.stampTax, 0, "A 股买入不收印花税")
	closeTo(fill.fee.transfer, 0.01, "过户费 1000.5*0.001% = 0.010005 -> round4 = 0.01")
	closeTo(fill.fee.total, 5.01, "total = 5 + 0 + 0.01")
	closeTo(fill.cashDelta, -1005.51, "买入 cashDelta = -(1000.5 + 5.01)")
	assert.equal(fill.slipPct, 0.05, "买入滑点记正数（§3.1）")
	closeTo(fill.notional, 1000, "名义金额按参考价算 = 100 * 10")
}

// ---------- 四、A 股卖出：印花税 + 过户费 + 现金方向 ----------
{
	const res = order({
		order: { symbol: "sh:600519", side: "sell", qty: 100 },
		quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
		account: account({ holdings: holdingsOf("sh:600519", 100) }),
	})
	assert.equal(res.ok, true, "A 股卖出应成交")
	const fill = res.fill
	closeTo(fill.price, 9.995, "semi 卖出价 = 10 * (1 - 0.05%)")
	assert.ok(fill.price < fill.refPrice, "卖出滑点必须把成交价压低")
	closeTo(fill.gross, 999.5)
	assert.equal(fill.fee.commission, 5, "佣金仍按最低 5 元")
	closeTo(fill.fee.stampTax, 0.4998, "印花税 999.5 * 0.05% = 0.49975 -> round4")
	closeTo(fill.fee.transfer, 0.01, "过户费双边，卖出也收")
	closeTo(fill.fee.total, 5.5098, "total = 5 + 0.4998 + 0.01")
	closeTo(fill.cashDelta, 993.9902, "卖出 cashDelta = gross - total")
	assert.equal(fill.slipPct, -0.05, "卖出滑点记负数（§3.1）")
}

// ---------- 五、美股按股收佣 / 港股双边印花税 ----------
{
	const us = order({
		order: { symbol: "us:NVDA", side: "buy", qty: 10 },
		quote: quoteOf("us:NVDA", 150.49, { prevClose: 150.49 }),
	})
	assert.equal(us.ok, true, "美股应成交")
	closeTo(us.fill.price, 150.5652, "150.49 * 1.0005 = 150.565245 -> round4")
	closeTo(us.fill.gross, 1505.652)
	assert.equal(us.fill.fee.commission, 1, "美股佣金 max(1, 10*0.005) = 1")
	assert.equal(us.fill.fee.stampTax, 0, "美股没有印花税")
	assert.equal(us.fill.fee.transfer, 0, "美股没有过户费")
	closeTo(us.fill.fee.total, 1)
	closeTo(us.fill.cashDelta, -1506.652)

	const hk = order({
		order: { symbol: "hk:00700", side: "buy", qty: 100 },
		quote: quoteOf("hk:00700", 352, { prevClose: 352 }),
	})
	assert.equal(hk.ok, true, "港股应成交")
	closeTo(hk.fill.price, 352.176, "352 * 1.0005")
	closeTo(hk.fill.gross, 35217.6)
	closeTo(hk.fill.fee.commission, 10.5653, "港股佣金 0.03%（35217.6*0.0003=10.56528）")
	closeTo(hk.fill.fee.stampTax, 35.2176, "港股印花税买入也收 0.1%")
	assert.equal(hk.fill.fee.transfer, 0, "港股没有过户费")
	closeTo(hk.fill.fee.total, 45.7829)
	closeTo(hk.fill.cashDelta, -35263.3829)
}

// ---------- 六、notional 路径：换算后必须是整手倍数（§4.5） ----------
{
	const res = order({
		order: { symbol: "sh:600519", side: "buy", notional: 100000 },
		quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
	})
	assert.equal(res.ok, true, "notional 路径应成交")
	// floor(100000 / 10.005) = 9995 股 -> 对齐 100 股 -> 9900
	assert.equal(res.fill.qty, 9900, "notional 换算结果应是 9900 股")
	assert.equal(res.fill.qty % MARKET_RULES.sh.lotSize, 0, "换算后必须是整手倍数")
	assert.equal(res.fill.extras.qtySource, "notional", "extras 要能看出数量来源")
	closeTo(res.fill.notional, 99000, "名义金额 = 9900 * 10（参考价口径）")

	// 美股最小 1 股：floor(1000 / 150.5652) = 6
	const us = order({
		order: { symbol: "us:NVDA", side: "buy", notional: 1000 },
		quote: quoteOf("us:NVDA", 150.49, { prevClose: 150.49 }),
	})
	assert.equal(us.fill.qty, 6, "美股按 1 股对齐")
	assert.equal(us.fill.qty % MARKET_RULES.us.lotSize, 0)
}

// ---------- 七、simple 档：零费用、零滑点、允许小数股与非整手 ----------
{
	const res = order(
		{
			order: { symbol: "sh:600519", side: "buy", qty: 150 },
			quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
		},
		config({ fillMode: "simple" }),
	)
	assert.equal(res.ok, true, "simple 档不看整手，150 股应成交")
	assert.equal(res.fill.qty, 150)
	assert.equal(res.fill.price, 10, "simple 档零滑点 = 参考价")
	closeTo(res.fill.fee.total, 0, "simple 档零费用")
	assert.equal(res.fill.fee.commission + res.fill.fee.stampTax + res.fill.fee.transfer, 0, "三项费用都必须为 0")
	closeTo(res.fill.cashDelta, -1500, "simple 档 cashDelta 就是 -gross")

	const frac = order(
		{
			order: { symbol: "us:NVDA", side: "buy", qty: 0.5 },
			quote: quoteOf("us:NVDA", 150.49, { prevClose: 150.49 }),
		},
		config({ fillMode: "simple" }),
	)
	assert.equal(frac.ok, true, "simple 档允许小数股")
	closeTo(frac.fill.qty, 0.5)
	closeTo(frac.fill.cashDelta, -75.245, "0.5 * 150.49 = 75.245（零费用）")

	// notional 在 simple 档也不 floor：1000 / 150.49 = 6.6449 -> 6.645
	const notionalFrac = order(
		{
			order: { symbol: "us:NVDA", side: "buy", notional: 1000 },
			quote: quoteOf("us:NVDA", 150.49, { prevClose: 150.49 }),
		},
		config({ fillMode: "simple" }),
	)
	assert.equal(notionalFrac.ok, true)
	assert.equal(Number.isInteger(notionalFrac.fill.qty), false, "simple 档 notional 不做 floor，会得到小数股")
	closeTo(notionalFrac.fill.qty, 6.645)
}

// ---------- 八、拒单码全覆盖（§4.2 表逐条） ----------
{
	// 1) bad-order：缺 side
	expectReject(
		"缺 side",
		order({ order: { symbol: "us:NVDA", qty: 10 }, quote: quoteOf("us:NVDA", 150.49) }),
		"bad-order",
	)
	// 1b) bad-order：qty 非正 / 两者都没给
	expectReject("qty 为负", order({ order: { symbol: "us:NVDA", side: "buy", qty: -5 }, quote: quoteOf("us:NVDA", 150.49) }), "bad-order")
	expectReject("qty 与 notional 都没给", order({ order: { symbol: "us:NVDA", side: "buy" }, quote: quoteOf("us:NVDA", 150.49) }), "bad-order")

	// 2) unknown-symbol
	expectReject("认不出的代码", order({ order: { symbol: "bad!!", side: "buy", qty: 1 }, quote: quoteOf("us:NVDA", 150.49) }), "unknown-symbol")

	// 3) no-quote：price 为 null（源全挂 / 停牌）
	expectReject(
		"没行情",
		order({ order: { symbol: "us:NVDA", side: "buy", qty: 1 }, quote: makeQuote({ symbol: "us:NVDA", source: "none", price: null }) }),
		"no-quote",
	)

	// 4) suspended：只有 real 档看这个字段
	expectReject(
		"停牌（real）",
		order(
			{
				order: { symbol: "us:NVDA", side: "buy", qty: 10 },
				quote: quoteOf("us:NVDA", 150.49, { prevClose: 150.49, suspended: true }),
			},
			config({ fillMode: "real" }),
		),
		"suspended",
	)

	// 5) insufficient-cash
	expectReject(
		"现金不够",
		order({ order: { symbol: "us:NVDA", side: "buy", qty: 10 }, quote: quoteOf("us:NVDA", 150.49), account: account({ cash: { USD: 100 } }) }),
		"insufficient-cash",
	)

	// 6) insufficient-qty：持仓够不着且 allowShort 置 true（M2 仍不产生空头）
	expectReject(
		"份额不足（allowShort 下也不做空）",
		order(
			{
				order: { symbol: "us:NVDA", side: "sell", qty: 200 },
				quote: quoteOf("us:NVDA", 150.49),
				account: account({ holdings: holdingsOf("us:NVDA", 100) }),
			},
			config({ allowShort: true }),
		),
		"insufficient-qty",
	)

	// 7) short-not-allowed：没持仓也不许卖空
	expectReject(
		"不许卖空",
		order({ order: { symbol: "us:NVDA", side: "sell", qty: 10 }, quote: quoteOf("us:NVDA", 150.49) }),
		"short-not-allowed",
	)

	// 8) t1-locked：real 档、A 股、今日买入的 100 股被锁
	expectReject(
		"T+1 锁定",
		order(
			{
				order: { symbol: "sh:600519", side: "sell", qty: 100 },
				quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
				account: account({ holdings: holdingsOf("sh:600519", 100, { lockedQty: 100, lockedOn: TODAY_SH }) }),
			},
			config({ fillMode: "real" }),
		),
		"t1-locked",
	)

	// 9) lot-size：A 股 150 股不是整手
	expectReject("非整手", order({ order: { symbol: "sh:600519", side: "buy", qty: 150 }, quote: quoteOf("sh:600519", 10) }), "lot-size")

	// 10) qty-not-integer
	expectReject("小数股", order({ order: { symbol: "us:NVDA", side: "buy", qty: 0.5 }, quote: quoteOf("us:NVDA", 150.49) }), "qty-not-integer")

	// 11) limit-up：昨收 10，涨停 11，现价就在 11
	expectReject(
		"涨停买不进",
		order({ order: { symbol: "sh:600519", side: "buy", qty: 100 }, quote: quoteOf("sh:600519", 11, { prevClose: 10 }) }, config({ fillMode: "real" })),
		"limit-up",
	)

	// 12) limit-down：现价 9 = 跌停，卖不出
	expectReject(
		"跌停卖不出",
		order(
			{
				order: { symbol: "sh:600519", side: "sell", qty: 100 },
				quote: quoteOf("sh:600519", 9, { prevClose: 10 }),
				account: account({ holdings: holdingsOf("sh:600519", 100) }),
			},
			config({ fillMode: "real" }),
		),
		"limit-down",
	)

	// 13) too-small：500 元买 10 元的 A 股，连一手（100 股，约 1000 元）都凑不齐
	expectReject(
		"金额太小",
		order({ order: { symbol: "sh:600519", side: "buy", notional: 500 }, quote: quoteOf("sh:600519", 10) }),
		"too-small",
	)

	// 14) limit-price-miss：限价 9.9 低于现价 10，买单挂不上
	expectReject(
		"限价对不上盘口",
		order({ order: { symbol: "sh:600519", side: "buy", qty: 100, type: "limit", limitPrice: 9.9 }, quote: quoteOf("sh:600519", 10) }),
		"limit-price-miss",
	)

	// 退让检查：限价单价格对得上就该成交（免得上面那条其实是「限价单一律拒」）
	const limitOk = order({ order: { symbol: "sh:600519", side: "buy", qty: 100, type: "limit", limitPrice: 10.1 }, quote: quoteOf("sh:600519", 10) })
	assert.equal(limitOk.ok, true, "限价高于现价的买单应成交")
	assert.equal(limitOk.fill.extras.type, "limit")
}

// ---------- 九、涨跌停的 board 判定与「缺昨收则跳过」 ----------
{
	// 创业板 300 开头 ±20%：昨收 10 -> 涨停 12；现价 11.5 不算涨停
	const gem = order(
		{ order: { symbol: "sz:300750", side: "buy", qty: 100 }, quote: quoteOf("sz:300750", 11.5, { prevClose: 10 }) },
		config({ fillMode: "real" }),
	)
	assert.equal(gem.ok, true, "创业板现价 11.5 未到 20% 涨停，应成交")
	assert.equal(gem.fill.extras.priceLimitPct, 20, "300 开头按 ±20%")
	closeTo(gem.fill.extras.limitUp, 12)

	// 科创板 688 也是 ±20%
	const star = order(
		{ order: { symbol: "sh:688981", side: "buy", qty: 100 }, quote: quoteOf("sh:688981", 10, { prevClose: 8.5 }) },
		config({ fillMode: "real" }),
	)
	assert.equal(star.ok, true)
	assert.equal(star.fill.extras.priceLimitPct, 20, "688 开头按 ±20%")

	// 名字带 ST 的 ±5%：昨收 10 -> 涨停 10.5，现价 10.5 就该拒
	expectReject(
		"ST ±5% 涨停",
		order(
			{ order: { symbol: "sh:600519", side: "buy", qty: 100 }, quote: quoteOf("sh:600519", 10.5, { prevClose: 10, name: "*ST某某" }) },
			config({ fillMode: "real" }),
		),
		"limit-up",
	)

	// 缺 prevClose：跳过涨跌停检查并记 extras.note（不是拒单）
	const noPrev = order(
		{ order: { symbol: "sh:600519", side: "buy", qty: 100 }, quote: quoteOf("sh:600519", 10, { prevClose: null }) },
		config({ fillMode: "real" }),
	)
	assert.equal(noPrev.ok, true, "缺昨收时必须放行")
	assert.match(noPrev.fill.extras.note ?? "", /昨收/, "跳过的原因要写进 extras.note")

	// 非 real 档不做涨跌停检查
	const semiAtUp = order({ order: { symbol: "sh:600519", side: "buy", qty: 100 }, quote: quoteOf("sh:600519", 11, { prevClose: 10 }) })
	assert.equal(semiAtUp.ok, true, "semi 档不看涨跌停")
}

// ---------- 十、T+1 解锁：lockedOn 不是今天就算已解锁，semi 档不看锁定 ----------
{
	const oldLock = order(
		{
			order: { symbol: "sh:600519", side: "sell", qty: 100 },
			quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
			account: account({ holdings: holdingsOf("sh:600519", 100, { lockedQty: 100, lockedOn: "2026-11-27" }) }),
		},
		config({ fillMode: "real" }),
	)
	assert.equal(oldLock.ok, true, "lockedOn 是前天，锁定已失效，应能卖")

	const semiToday = order(
		{
			order: { symbol: "sh:600519", side: "sell", qty: 100 },
			quote: quoteOf("sh:600519", 10, { prevClose: 10 }),
			account: account({ holdings: holdingsOf("sh:600519", 100, { lockedQty: 100, lockedOn: TODAY_SH }) }),
		},
		config({ fillMode: "semi" }),
	)
	assert.equal(semiToday.ok, true, "semi 档不模拟 T+1，当日买入当日可卖")
}

// ---------- 十一、纯函数性：调用前后入参 deepEqual 不变 ----------
{
	// 11a) 成交路径
	const order1 = { symbol: "sh:600519", side: "buy", qty: 100, reason: "纯函数" }
	const quote1 = quoteOf("sh:600519", 10, { prevClose: 10, name: "贵州茅台" })
	const acct1 = account({ holdings: holdingsOf("sh:600519", 100) })
	const cfg1 = config()
	const snap1 = { order: structuredClone(order1), quote: structuredClone(quote1), account: structuredClone(acct1), config: structuredClone(cfg1) }
	const filled = matchOrder({ order: order1, quote: quote1, account: acct1, config: cfg1, now: NOW })
	assert.equal(filled.ok, true)
	assert.deepEqual(order1, snap1.order, "matchOrder 不许改 order")
	assert.deepEqual(quote1, snap1.quote, "matchOrder 不许改 quote")
	assert.deepEqual(acct1, snap1.account, "matchOrder 不许改 account")
	assert.deepEqual(cfg1, snap1.config, "matchOrder 不许改 config")

	// 11b) 拒单路径同样不许改（现实里最容易在拒单分支里「顺手修一下入参」）
	const order2 = { symbol: "sh:600519", side: "sell", qty: 100 }
	const quote2 = quoteOf("sh:600519", 10, { prevClose: 10 })
	const acct2 = account({ holdings: holdingsOf("sh:600519", 100, { lockedQty: 100, lockedOn: TODAY_SH }) })
	const cfg2 = config({ fillMode: "real" })
	const snap2 = { order: structuredClone(order2), quote: structuredClone(quote2), account: structuredClone(acct2), config: structuredClone(cfg2) }
	const rejected = matchOrder({ order: order2, quote: quote2, account: acct2, config: cfg2, now: NOW })
	expectReject("纯函数·拒单路径", rejected, "t1-locked")
	assert.deepEqual(order2, snap2.order, "拒单时也不许改 order")
	assert.deepEqual(quote2, snap2.quote, "拒单时也不许改 quote")
	assert.deepEqual(acct2, snap2.account, "拒单时也不许改 account")
	assert.deepEqual(cfg2, snap2.config, "拒单时也不许改 config")
}

// ---------- 十二、绝不抛异常：畸形入参只会变成 bad-order ----------
{
	const garbage = [
		undefined,
		null,
		"nope",
		{},
		{ order: null },
		{ order: {} },
		{ order: { symbol: "us:NVDA", side: "buy", qty: -1 } },
		{ order: { symbol: "us:NVDA", side: "sideways", qty: 1 } },
		{ get order() { throw new Error("boom") } },
	]
	for (const bad of garbage) {
		let result
		assert.doesNotThrow(() => {
			result = matchOrder(bad)
		}, "matchOrder 绝不抛异常")
		assert.equal(result.ok, false, "畸形入参必须返回拒单")
		assert.equal(result.reject.code, "bad-order")
		assert.ok(REJECT_CODES[result.reject.code])
	}
	// 缺省 now 也不能因为少了时间参数就炸
	assert.equal(matchOrder({ order: { symbol: "us:NVDA", side: "buy", qty: 1 }, quote: quoteOf("us:NVDA", 150.49), account: account(), config: config() }).ok, true)
}

// ---------- 十三、收尾：码表全覆盖 ----------
{
	const codes = Object.keys(REJECT_CODES)
	assert.equal(codes.length, 14, "§4.2 表共 14 行（§9 写「13 个」是笔误）")
	const missing = codes.filter((code) => !hit.has(code))
	assert.deepEqual(missing, [], "还有拒单码没被测到：" + missing.join(","))
}

console.log(
	"matching-smoke OK：三档×三市场 9 笔成交 / 拒单码 " +
		hit.size +
		"/" +
		Object.keys(REJECT_CODES).length +
		" 全覆盖 / 费用公式硬数字 / 滑点方向 / notional 整手对齐 / simple 零费零滑点小数股 / T+1 解锁 / 纯函数性入参不变 / 畸形入参不抛异常",
)
