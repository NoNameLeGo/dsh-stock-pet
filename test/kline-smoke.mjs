/**
 * M5 · 历史日线冒烟测试（纯解析 + 假 fetcher，不出网）
 *
 * 重点证三件事：
 *   1. **字段顺序**：东财是「开、收、高、低」，不是 OHLC —— 弄反了 K 线会画成镜像；
 *   2. 残缺行跳过、按日期升序、停牌（close=0）的 bar 不算数；
 *   3. 缓存：同一只票第二次读不打网络；超时后重取；取失败时退回旧数据而不是把曲线清空。
 *
 * 跑法：node test/kline-smoke.mjs
 */
import assert from "node:assert/strict"

const { DEFAULT_TTL_MS, MAX_BARS, buildUrl, createKlineReader, parseKline } = await import("../lib/feeds/kline.js")

/** 东财真实响应形状（2026-12-01 本机抓的 sh:600519 摘了两根）。 */
const FIXTURE = {
	data: {
		code: "600519",
		name: "贵州茅台",
		klines: [
			"2026-11-30,1465.00,1465.50,1490.00,1456.36,47754,7007969842.00,2.28",
			"2026-12-01,1464.33,1481.06,1486.43,1450.10,38560,5679880937.00,2.48",
		],
	},
}

console.log("1. 字段顺序：f52 开 / f53 收 / f54 高 / f55 低")
{
	const { bars, name, code } = parseKline(FIXTURE, "sh:600519")
	assert.equal(name, "贵州茅台")
	assert.equal(code, "600519")
	assert.equal(bars.length, 2)
	const [first, second] = bars
	assert.equal(first.date, "2026-11-30")
	assert.equal(first.open, 1465)
	assert.equal(first.close, 1465.5, "第二列是收盘价，不是最高价")
	assert.equal(first.high, 1490)
	assert.equal(first.low, 1456.36)
	assert.equal(first.volume, 47754)
	assert.equal(first.turnover, 7007969842)
	assert.equal(first.amplitudePct, 2.28)
	assert.equal(second.close, 1481.06)
	assert.ok(bars[0].ts < bars[1].ts, "时间戳要能比大小")
}

console.log("2. 残缺行与停牌 bar 一律跳过，不抛")
{
	const dirty = {
		data: {
			name: "X",
			klines: [
				"2026-01-02,10,11,12,9,100,1000,5",
				"坏行",
				"2026-01-03,0,0,0,0,0,0,0",       // 停牌：close=0
				"2026-01-04,10,11",                // 列数不够
				"2026-01-05,10,11,12,9,100,1000,5",
			],
		},
	}
	const { bars } = parseKline(dirty)
	assert.equal(bars.length, 2)
	assert.deepEqual(bars.map((bar) => bar.date), ["2026-01-02", "2026-01-05"])
	assert.deepEqual(parseKline(null).bars, [])
	assert.deepEqual(parseKline({ data: { klines: "不是数组" } }).bars, [])
}

console.log("3. 乱序返回时按日期升序（宁可多排一次，也别把 K 线画成折返）")
{
	const shuffled = { data: { klines: [FIXTURE.data.klines[1], FIXTURE.data.klines[0]] } }
	const { bars } = parseKline(shuffled)
	assert.deepEqual(bars.map((bar) => bar.date), ["2026-11-30", "2026-12-01"])
}

console.log("4. 请求 URL：日线 klt=101、前复权 fqt=1、字段表齐全")
{
	const url = buildUrl("1.600519", { beg: "20260101" })
	assert.ok(url.startsWith("https://push2his.eastmoney.com/api/qt/stock/kline/get?"))
	const params = new URL(url)
	assert.equal(params.searchParams.get("secid"), "1.600519")
	assert.equal(params.searchParams.get("klt"), "101")
	assert.equal(params.searchParams.get("fqt"), "1", "必须前复权，否则除权日会凭空跳空")
	assert.equal(params.searchParams.get("beg"), "20260101")
	assert.ok(params.searchParams.get("fields2").includes("f53"))
}

console.log("5. 缓存：第二次读不打网络，超时后重取，关掉缓存就用旧数据")
{
	let calls = 0
	const fake = async (symbol, { days }) => {
		calls += 1
		if (symbol === "boom:XXX") throw new Error("net-down")
		return { ok: true, symbol, name: symbol, bars: Array.from({ length: days }, (_, i) => ({ date: "2026-01-01", ts: i, open: 1, close: 2, high: 3, low: 1 })), source: "fake" }
	}
	const reader = createKlineReader({ ttlMs: 1000, fetchImpl: fake })
	const a = await reader.get("us:NVDA", { days: 30 })
	assert.equal(a.ok, true)
	assert.equal(calls, 1)
	const b = await reader.get("us:NVDA", { days: 10 })
	assert.equal(calls, 1, "TTL 内不该重复出网")
	assert.equal(b.bars.length, 10, "缓存命中也要按请求的天数裁")
	assert.equal(b.cached, true)
	const stale = await reader.get("us:NVDA", { days: 10, fresh: true })
	assert.equal(calls, 2, "fresh=1 要重新取")
	assert.equal(stale.bars.length, 10)
	assert.ok(reader.inspect().cached >= 1)
	reader.clear()
	assert.equal(reader.inspect().cached, 0)
}

console.log("5b. 缓存窗口不够长时要重抓（面板 60 天后回测要 250 天，不能拿 60 根充数）")
{
	let calls = 0
	const fake = async (symbol, { days }) => {
		calls += 1
		return { ok: true, symbol, name: symbol, bars: Array.from({ length: days }, (_, i) => ({ date: "2026-01-01", ts: i, open: 1, close: 2, high: 3, low: 1 })), source: "fake" }
	}
	const reader = createKlineReader({ ttlMs: 60000, fetchImpl: fake })
	await reader.get("us:NVDA", { days: 60 })
	assert.equal(calls, 1)
	const longer = await reader.get("us:NVDA", { days: 250 })
	assert.equal(calls, 2, "缓存里只有 120 根，要 250 根必须重抓")
	assert.equal(longer.bars.length, 250, "重抓后要够数")
	const shorter = await reader.get("us:NVDA", { days: 30 })
	assert.equal(calls, 2, "要更短的窗口，缓存够用就不该再出网")
	assert.equal(shorter.bars.length, 30)
}

console.log("6. 网络挂了：返回空 bars + error，绝不抛（硬约束 6）")
{
	const reader = createKlineReader({ fetchImpl: async () => { throw new Error("net-down") } })
	const result = await reader.get("us:NVDA")
	assert.equal(result.ok, false)
	assert.deepEqual(result.bars, [])
	assert.equal(result.error, "net-down")
	// 有旧缓存时，取新失败要退回旧数据，而不是把曲线清空
	let fail = false
	const flaky = createKlineReader({ ttlMs: 0, fetchImpl: async (symbol) => {
		if (fail) throw new Error("net-down")
		return { ok: true, symbol, name: symbol, bars: [{ date: "2026-01-02", ts: 1, open: 1, close: 2, high: 2, low: 1 }], source: "fake" }
	} })
	await flaky.get("us:NVDA")
	fail = true
	const fallback = await flaky.get("us:NVDA")
	assert.equal(fallback.ok, true, "取新失败要退回旧数据")
	assert.equal(fallback.stale, true)
	assert.equal(fallback.error, "net-down")
}

console.log("7. 批量读：一只失败不影响其他只（部分覆盖好过全空）")
{
	const reader = createKlineReader({ fetchImpl: async (symbol) => {
		if (symbol === "us:BAD") throw new Error("net-down")
		return { ok: true, symbol, name: symbol, bars: [{ date: "2026-01-02", ts: 1, open: 1, close: 2, high: 2, low: 1 }, { date: "2026-01-03", ts: 2, open: 1, close: 3, high: 3, low: 1 }], source: "fake" }
	} })
	const batch = await reader.getMany(["us:NVDA", "us:BAD", "us:NVDA"])
	assert.equal(batch.count, 1)
	assert.ok(batch.barsBySymbol["us:NVDA"])
	assert.equal(batch.errors.length, 1)
	assert.equal(batch.errors[0].symbol, "us:BAD")
}

console.log("8. 常量：默认 TTL 10 分钟，最多留 400 根")
{
	assert.equal(DEFAULT_TTL_MS, 600000)
	assert.equal(MAX_BARS, 400)
}

console.log("\n✅ 历史日线冒烟：9 段全绿")
