/**
 * 行情层冒烟测试（M1）：不打网络，全部用真机抓下来的 payload 当 fixture。
 *
 * 覆盖：
 *   1. 标的 ID 归一化（用户手敲的十几种写法）
 *   2. 交易时段判定（用固定时间戳，不看当前时间）
 *   3. 三家 parser 的三市场字段（东财 JSON / 腾讯 ~ 分隔 / 新浪 , 分隔）
 *   4. 降级链：主源挂 -> 换源 -> 全挂 -> last-good 缓存 -> 占位，永不空白
 * 跑法：node test/feed-smoke.mjs
 */
import assert from "node:assert/strict"
import { normalizeList, normalizeSymbol, parseSymbol, sinaCode, tencentCode, eastmoneySecids } from "../lib/symbols.js"
import { marketSession } from "../lib/session.js"
import { parseEastmoney } from "../lib/feeds/eastmoney.js"
import { parseTencent } from "../lib/feeds/tencent.js"
import { parseSina } from "../lib/feeds/sina.js"
import { createFeedChain } from "../lib/feeds/chain.js"
import { makeQuote } from "../lib/feeds/quote.js"

// ---------------------------------------------------------------- 1. ID 归一化
{
	const cases = [
		["us:NVDA", "us:NVDA"],
		["US:NVDA", "us:NVDA"],
		["NVDA.US", "us:NVDA"],
		["nvda", "us:NVDA"],
		["sh600519", "sh:600519"],
		["600519.SH", "sh:600519"],
		["600519", "sh:600519"],
		["000001", "sz:000001"],
		["300750", "sz:300750"],
		["hk00700", "hk:00700"],
		["00700.HK", "hk:00700"],
		["00700", "hk:00700"],
		["hk:700", "hk:00700"],
		["  us:aapl  ", "us:AAPL"],
	]
	for (const [input, expected] of cases) {
		const result = normalizeSymbol(input)
		assert.equal(result.ok, true, input + " 应能识别")
		assert.equal(result.symbol, expected, input + " 归一化错误")
	}
	// 北交所明确拒绝，不猜成深市
	assert.equal(normalizeSymbol("830799").ok, false, "北交所代码应明确拒绝")
	assert.equal(normalizeSymbol("830799").reason, "unsupported-market")
	assert.equal(normalizeSymbol("").ok, false)
	assert.equal(normalizeSymbol("bad!!").ok, false)
	assert.equal(normalizeSymbol(42).ok, false, "非字符串应拒绝")

	const list = normalizeList(["us:NVDA", "nvda", "sh600519", "bad!!"])
	assert.deepEqual(list.symbols, ["us:NVDA", "sh:600519"], "应去重并保留顺序")
	assert.equal(list.rejected.length, 1)

	assert.equal(tencentCode("us:NVDA"), "usNVDA")
	assert.equal(tencentCode("sh600519"), "sh600519")
	assert.equal(tencentCode("hk:00700"), "hk00700")
	assert.equal(sinaCode("us:NVDA"), "gb_nvda")
	assert.equal(sinaCode("hk:00700"), "rt_hk00700")
	assert.equal(sinaCode("sz000001"), "sz000001")
	assert.deepEqual(eastmoneySecids("us:NVDA", null), ["105.NVDA", "106.NVDA", "107.NVDA"], "美股未知交易所时应带三个候选")
	assert.deepEqual(eastmoneySecids("us:NVDA", 105), ["105.NVDA"], "已知交易所后只带一个")
	assert.deepEqual(eastmoneySecids("sh:600519"), ["1.600519"])
	assert.deepEqual(eastmoneySecids("hk:00700"), ["116.00700"])
	assert.deepEqual(parseSymbol("us:NVDA"), { market: "us", code: "NVDA" })
	assert.equal(parseSymbol("nvda"), null, "未归一化的字符串不算 symbol")
}

// ---------------------------------------------------------------- 2. 交易时段
{
	// 2026-11-27 是周五（实测行情日）。10:00 北京时间 = A 股交易中
	const fridayTen = Date.UTC(2026, 10, 27, 2, 0) // 10:00 +08:00
	assert.equal(marketSession("sh", fridayTen).open, true, "A 股周五 10:00 应开市")
	assert.equal(marketSession("hk", fridayTen).open, true, "港股周五 10:00 应开市")
	// 12:00 北京时间 = A 股午间休市
	const fridayNoon = Date.UTC(2026, 10, 27, 4, 0)
	assert.equal(marketSession("sh", fridayNoon).open, false, "A 股午休不应开市")
	assert.equal(marketSession("sh", fridayNoon).phase, "lunch")
	// 16:00 北京时间 = A 股已收盘、港股已收盘（16:10 前算交易中）
	const fridayClose = Date.UTC(2026, 10, 27, 8, 0)
	assert.equal(marketSession("sh", fridayClose).phase, "closed")
	assert.equal(marketSession("hk", fridayClose).open, true, "港股 16:00 仍在交易（到 16:10）")
	// 周六全天休市（12:00 UTC：北京 20:00、纽约 07:00，两边都落在周六）
	const saturday = Date.UTC(2026, 10, 28, 12, 0)
	assert.equal(marketSession("sh", saturday).phase, "weekend")
	assert.equal(marketSession("us", saturday).phase, "weekend")
	// 美股：2026-11-27 10:00 ET = 15:00 UTC（冬令时 UTC-5）
	const usMorning = Date.UTC(2026, 10, 27, 15, 0)
	assert.equal(marketSession("us", usMorning).open, true, "美股周五 10:00 ET 应开市")
	// 美股：09:00 ET 还没开
	assert.equal(marketSession("us", Date.UTC(2026, 10, 27, 14, 0)).open, false)
}

// ---------------------------------------------------------------- 3. 三家 parser
// fixture 全部来自 2026-11-27 真机抓取（values 已核对过一致性）
const EASTMONEY_FIXTURE = JSON.parse(
	'{"rc":0,"rt":11,"data":{"total":4,"diff":[' +
		'{"f1":3,"f2":150.49,"f3":0.8,"f4":1.19,"f5":185759641,"f6":27653075712.0,"f12":"NVDA","f13":105,"f14":"英伟达","f15":151.98,"f16":145.39,"f17":151.895,"f18":149.3},' +
		'{"f1":2,"f2":1472.36,"f3":0.23,"f4":3.36,"f5":39808,"f6":5849112431.0,"f12":"600519","f13":1,"f14":"贵州茅台","f15":1481.41,"f16":1452.99,"f17":1469.99,"f18":1469.0},' +
		'{"f1":2,"f2":12.23,"f3":-1.77,"f4":-0.22,"f5":2122408,"f6":2605535116.6,"f12":"000001","f13":0,"f14":"平安银行","f15":12.47,"f16":12.13,"f17":12.45,"f18":12.45},' +
		'{"f1":3,"f2":352.0,"f3":3.23,"f4":11.0,"f5":35593034,"f6":12403560960.0,"f12":"00700","f13":116,"f14":"腾讯控股","f15":353.4,"f16":339.6,"f17":340.0,"f18":341.0}' +
		"]}}",
)

const TENCENT_FIXTURE =
	'v_usNVDA="200~英伟达~NVDA.OQ~150.49~149.30~151.90~185759641~0~0~149.80~9900~0~0~0~0~0~0~0~0~149.81~100~0~0~0~0~0~0~0~0~~2026-11-27 13:00:01~1.19~0.80~151.98~145.39~USD~185759641";' +
	'v_sh600519="1~贵州茅台~600519~1472.36~1469.00~1469.99~39808~22287~17521~1472.32~1~1472.31~2~1472.30~2~1472.26~19~1472.25~7~1472.36~2~1473.00~6~1473.03~2~1473.60~3~1473.68~2~~20261127161454~3.36~0.23~1481.41~1452.99~1472.36/39808/5849112431";' +
	'v_hk00700="100~腾讯控股~00700~352.000~341.000~340.000~35593034.0~0~0~352.000~0~0~0~0~0~0~0~0~0~352.000~0~0~0~0~0~0~0~0~0~~2026/11/27 16:09:04~11.000~3.23~353.400~339.600~352.000";'

const SINA_FIXTURE =
	'var hq_str_sh600519="贵州茅台,1469.990,1469.000,1472.360,1481.410,1452.990,1472.320,1472.360,3980835,5849112431.000,100,1472.320,200,1472.310,200,1472.300,1900,1472.260,700,1472.250,235,1472.360,600,1473.000,200,1473.030,300,1473.600,200,1473.680,2026-11-27,15:34:59,00";\n' +
	'var hq_str_gb_nvda="英伟达,150.4900,0.80,2026-11-28 09:18:29,1.1900,151.8950,151.9800,145.3900,243.3700,124.5000,185759641,469584935,3626809148383,9.34,16.110000,0.00,0.00,0.00,0.00,24100000986,69,149.8000,-0.46,-0.69,Nov 27 04:59PM EST,Nov 27 01:00PM EST,149.3000,13069098,1,2026";\n' +
	'var hq_str_rt_hk00700="TENCENT,腾讯控股,340.000,341.000,353.400,339.600,352.000,11.000,3.226,352.000,352.200,12403560872.650,35593034,12.803,0.000,631.641,333.000,2026/11/27,16:09:03,100|0";'

{
	const { quotes, exchanges } = parseEastmoney(EASTMONEY_FIXTURE, 1_800_000_000_000)
	assert.equal(quotes.length, 4, "东财应解析出 4 条")
	const bySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]))
	assert.deepEqual([...bySymbol.keys()].sort(), ["hk:00700", "sh:600519", "sz:000001", "us:NVDA"], "市场号应还原成内部 symbol")

	const nvda = bySymbol.get("us:NVDA")
	assert.equal(nvda.name, "英伟达")
	assert.equal(nvda.price, 150.49)
	assert.equal(nvda.prevClose, 149.3)
	assert.equal(nvda.open, 151.895)
	assert.equal(nvda.high, 151.98)
	assert.equal(nvda.low, 145.39)
	assert.equal(nvda.changePct, 0.8)
	assert.equal(nvda.currency, "USD")
	assert.equal(nvda.source, "eastmoney")
	assert.equal(nvda.digits, 3)
	assert.equal(exchanges.get("NVDA"), 105, "美股交易所应被记下来")

	const hk = bySymbol.get("hk:00700")
	assert.equal(hk.currency, "HKD")
	assert.equal(hk.name, "腾讯控股")
	assert.equal(hk.price, 352)

	const a = bySymbol.get("sh:600519")
	assert.equal(a.currency, "CNY")
	// 东财没给涨跌额时不能编一个 0，应当由 price - prevClose 现算
	assert.ok(Math.abs(a.change - 3.36) < 1e-9, "涨跌额应由现价与昨收算出来")
}

{
	const quotes = parseTencent(TENCENT_FIXTURE, 1_800_000_000_000)
	assert.equal(quotes.length, 3, "腾讯应解析出 3 条")
	const bySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]))
	const nvda = bySymbol.get("us:NVDA")
	assert.equal(nvda.price, 150.49)
	assert.equal(nvda.prevClose, 149.3)
	assert.equal(nvda.changePct, 0.8)
	assert.equal(nvda.high, 151.98)
	assert.equal(nvda.low, 145.39)
	assert.equal(nvda.name, "英伟达", "GBK 解码后的中文名应保留")
	assert.equal(nvda.volume, null, "量额单位不统一时宁可留空，也不给错量级")

	const a = bySymbol.get("sh:600519")
	assert.equal(a.price, 1472.36)
	assert.equal(a.name, "贵州茅台")
	assert.equal(a.changePct, 0.23)
	assert.equal(a.digits, 2, "腾讯不给小数位，A 股应按市场默认 2 位")
	assert.equal(nvda.digits, 2, "腾讯不给小数位，美股应按市场默认 2 位")

	const hk = bySymbol.get("hk:00700")
	assert.equal(hk.price, 352)
	assert.equal(hk.changePct, 3.23)
	assert.equal(hk.prevClose, 341)
}

{
	const quotes = parseSina(SINA_FIXTURE, 1_800_000_000_000)
	assert.equal(quotes.length, 3, "新浪应解析出 3 条")
	const bySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]))

	const a = bySymbol.get("sh:600519")
	assert.equal(a.name, "贵州茅台")
	assert.equal(a.open, 1469.99)
	assert.equal(a.prevClose, 1469)
	assert.equal(a.price, 1472.36)
	assert.equal(a.high, 1481.41)
	assert.equal(a.low, 1452.99)
	assert.equal(a.volume, 3980835)
	assert.ok(Math.abs(a.change - 3.36) < 1e-9)

	const us = bySymbol.get("us:NVDA")
	assert.equal(us.price, 150.49)
	assert.equal(us.changePct, 0.8)
	assert.equal(us.prevClose, 149.3, "美股昨收在第 27 个字段，最容易抄错")
	assert.equal(us.high, 151.98)
	assert.equal(us.low, 145.39)

	const hk = bySymbol.get("hk:00700")
	assert.equal(hk.open, 340)
	assert.equal(hk.prevClose, 341)
	assert.equal(hk.price, 352)
	assert.equal(hk.changePct, 3.226)
	assert.equal(hk.name, "腾讯控股", "港股取中文名而不是英文名")
}

// 源返回空/垃圾时 parser 必须是空数组而不是抛
assert.deepEqual(parseEastmoney(null), { quotes: [], exchanges: new Map() })
assert.deepEqual(parseEastmoney({ data: { diff: [] } }).quotes, [])
assert.deepEqual(parseTencent(""), [])
assert.deepEqual(parseSina("garbage"), [])
assert.deepEqual(parseTencent('v_usNVDA="200~英伟达~NVDA" ;'), [], "字段不足的行应跳过而不是崩")

// ---------------------------------------------------------------- 4. 降级链
{
	let now = 1_000_000
	const calls = []
	const sourceA = {
		id: "a",
		label: "主源",
		async fetch(symbols) {
			calls.push(["a", symbols.slice()])
			throw new Error("network down")
		},
	}
	const sourceB = {
		id: "b",
		label: "备源",
		async fetch(symbols) {
			calls.push(["b", symbols.slice()])
			// 源必须吐规范行情对象（由各自 parser 里的 makeQuote 产出）
			return [makeQuote({ symbol: symbols[0], source: "b", name: "备源股", price: 10, prevClose: 8, asOf: now })]
		},
	}
	const chain = createFeedChain({ sources: [sourceA, sourceB], now: () => now, ttlOpenMs: 1000, ttlClosedMs: 5000 })

	// 第一次：主源挂，备源补上第一个；第二个没人给 -> 占位（永不空白）
	const first = await chain.getQuotes(["us:AAA", "us:BBB"], { ttlMs: 1000 })
	assert.equal(first.quotes.length, 2, "请求几个标的就要回几个对象")
	assert.equal(first.quotes[0].source, "b")
	assert.equal(first.quotes[0].price, 10)
	assert.equal(first.quotes[0].changePct, 25, "备源只给价与昨收，涨跌幅应现算")
	assert.equal(first.quotes[1].price, null, "没有任何源时应给占位而不是丢弃")
	assert.equal(first.quotes[1].stale, true)
	assert.deepEqual(first.missing, ["us:BBB"])
	assert.deepEqual(first.sources.map((entry) => entry.ok), [false, true], "主源失败要记一笔，不能影响备源")

	// 第二次（TTL 内）：走缓存，不再出网
	calls.length = 0
	const cached = await chain.getQuotes(["us:AAA"], { ttlMs: 1000 })
	assert.equal(calls.length, 0, "TTL 内不应再出网")
	assert.equal(cached.quotes[0].price, 10)

	// TTL 过期 + 两个源全挂 -> last-good，标记陈旧
	now += 5000
	const both = [{ id: "a", label: "主源", async fetch() { throw new Error("down") } }, { id: "b", label: "备源", async fetch() { throw new Error("down too") } }]
	const fallbackChain = createFeedChain({ sources: both, now: () => now, ttlOpenMs: 1000, ttlClosedMs: 5000 })
	assert.equal((await fallbackChain.getQuotes(["us:AAA"], { ttlMs: 1000 })).quotes[0].price, null, "冷启动且全挂时应给占位")

	// 用同一条链制造「先成功、后全挂」
	let flip = true
	const flakyChain = createFeedChain({
		sources: [
			{
				id: "f",
				label: "抖源",
				async fetch() {
					if (flip) return [makeQuote({ symbol: "us:AAA", source: "f", price: 12, prevClose: 10, asOf: now })]
					throw new Error("down")
				},
			},
		],
		now: () => now,
	})
	const warm = await flakyChain.getQuotes(["us:AAA"], { ttlMs: 1000 })
	assert.equal(warm.quotes[0].price, 12)
	flip = false
	now += 10_000
	const stale = await flakyChain.getQuotes(["us:AAA"], { ttlMs: 1000 })
	assert.equal(stale.quotes[0].price, 12, "抓不到时应退回过期缓存")
	assert.equal(stale.quotes[0].stale, true)
	assert.equal(stale.quotes[0].staleReason, "last-good")
	assert.equal(stale.stale, true)
	assert.ok(stale.delayMs >= 10_000, "陈旧程度要能算出来，UI 才好标注")

	// 请求里混进非法 symbol 也不能抛
	const dirty = await chain.getQuotes(["", null, "us:AAA"], { ttlMs: 1000 })
	assert.ok(dirty.quotes.length >= 1)
	assert.equal(dirty.quotes.every((quote) => typeof quote === "object"), true)

	// 空请求
	const empty = await chain.getQuotes([], {})
	assert.deepEqual(empty.quotes, [])
	assert.equal(empty.ok, true)
}

console.log("feed-smoke OK：ID 归一化 / 时段判定 / 三家 parser × 三市场 / 降级链不空白")
