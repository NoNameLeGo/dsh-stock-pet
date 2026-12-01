/**
 * M6 · 热门榜冒烟测试（纯解析 + 假 fetch，不出网）
 *
 * 重点证四件事：
 *   1. **过滤口径**：停牌（价格 null）、仙股（< 1）、美股认股权证（PIIIW 这种带 W/U 后缀）
 *      都不能出现在「热门」里 —— 涨幅榜上全是这些，看着像 bug；
 *   2. 顺序：东财按 fid=f6 已经排好了，解析**不许**再排一遍（否则就不是「成交额榜」了）；
 *   3. 请求 URL：fid 必须是 f6（成交额），fs 三个市场各不相同；
 *   4. 降级：网络挂了回空列表 + error，绝不抛；有上一批就退回上一批（标 cached）。
 *
 * 跑法：node test/hot-smoke.mjs
 */
import assert from "node:assert/strict"

const { DEFAULT_LIMIT, MAX_LIMIT, buildUrl, createHotBoard, normalizeLimit, normalizeMarket, parseHotBoard } = await import(
	"../lib/feeds/hot.js"
)

/** 东财 clist 真实响应形状（2026-12-01 本机抓的 A股成交额榜，截了 6 行）。 */
const FIXTURE = {
	data: {
		total: 5565,
		diff: [
			{ f1: 2, f2: 494.81, f3: -7.02, f6: 21870000000, f12: "300308", f13: 0, f14: "中际旭创" },
			{ f1: 2, f2: 220.92, f3: -8.1, f6: 21200000000, f12: "300502", f13: 0, f14: "新易盛" },
			{ f1: 2, f2: 1067.2, f3: -6.79, f6: 12940000000, f12: "688256", f13: 1, f14: "寒武纪" },
			{ f1: 2, f2: "-", f3: "-", f6: 0, f12: "600999", f13: 1, f14: "停牌股" },
			{ f1: 2, f2: 0.42, f3: 3.1, f6: 900000000, f12: "01888", f13: 116, f14: "仙股" },
			{ f1: 3, f2: 0.002, f3: 171.43, f6: 800000000, f12: "PIIIW", f13: 105, f14: "P3 Health Partners Inc Wt" },
		],
	},
}

console.log("1. 过滤：停牌 / 仙股 / 美股认股权证都不进榜")
{
	const items = parseHotBoard(FIXTURE, { limit: 8 })
	assert.deepEqual(
		items.map((item) => item.symbol),
		["sz:300308", "sz:300502", "sh:688256"],
		"只留三只有价、价格 >= 1、代码合法的",
	)
	assert.equal(items[0].name, "中际旭创")
	assert.equal(items[0].price, 494.81)
	assert.equal(items[0].changePct, -7.02)
	assert.equal(items[0].turnover, 21870000000)
	assert.equal(items[0].digits, 2)
	assert.ok(!items.some((item) => item.symbol === "us:PIIIW"), "美股权证（带 W 后缀）要滤掉")
}

console.log("2. 顺序：解析不改顺序（东财已经按成交额排好）")
{
	const items = parseHotBoard(FIXTURE, { limit: 8 })
	assert.equal(items[0].turnover > items[1].turnover, true)
	assert.equal(items[1].turnover > items[2].turnover, true)
}

console.log("3. limit：截断到 limit，非法 limit 回默认 8，越界夹到 3–20")
{
	assert.equal(parseHotBoard(FIXTURE, { limit: 3 }).length, 3)
	assert.equal(parseHotBoard(FIXTURE, { limit: 2 }).length, 3, "低于下限（3）会被夹到 3")
	assert.equal(parseHotBoard(FIXTURE, { limit: 0 }).length, 3, "limit 0 同样夹到 3")
	assert.equal(normalizeLimit(undefined), DEFAULT_LIMIT)
	assert.equal(normalizeLimit("abc"), DEFAULT_LIMIT)
	assert.equal(normalizeLimit(1), 3)
	assert.equal(normalizeLimit(999), MAX_LIMIT)
}

console.log("4. 空/坏响应：返回空数组，不抛")
{
	assert.deepEqual(parseHotBoard(null), [])
	assert.deepEqual(parseHotBoard({}), [])
	assert.deepEqual(parseHotBoard({ data: { diff: "nope" } }), [])
	assert.deepEqual(parseHotBoard({ data: { diff: [{ f12: "", f13: 0 }] } }), [])
}

console.log("5. URL：fid=f6（成交额），三个市场的 fs 各不同，pz 有放大但不超上限")
{
	const cn = buildUrl("cn", 8)
	assert.ok(cn.includes("fid=f6"), "必须是成交额排序，不是涨幅")
	assert.ok(cn.includes(encodeURIComponent("m:0+t:6")), "A股板块串要在")
	assert.ok(cn.includes("fltt=2") && cn.includes("invt=2"))
	const hk = buildUrl("hk", 8)
	const us = buildUrl("us", 8)
	assert.ok(hk.includes(encodeURIComponent("m:116+t:3")))
	assert.ok(us.includes(encodeURIComponent("m:105")))
	assert.notEqual(cn, hk)
	const big = buildUrl("cn", MAX_LIMIT)
	const pz = Number(new URL(big).searchParams.get("pz"))
	assert.ok(pz >= MAX_LIMIT && pz <= MAX_LIMIT, "放大之后也不超过 MAX_LIMIT")
	assert.equal(normalizeMarket("HK"), "hk")
	assert.equal(normalizeMarket("火星"), "cn", "认不出的市场回 cn")
}

console.log("6. 降级：网络挂了回空列表 + error，不抛")
{
	const originalFetch = globalThis.fetch
	globalThis.fetch = async () => {
		throw new Error("net-down")
	}
	const board = await createHotBoard({ ttlMs: 0 })
	const result = await board.get("cn", 8)
	assert.deepEqual(result.items, [])
	assert.equal(result.error, "net-down")
	assert.equal(result.market, "cn")
	globalThis.fetch = originalFetch
}

console.log("7. 缓存：ttl 内不打网络；fresh 穿透；失败时退回上一批（标 cached）")
{
	const originalFetch = globalThis.fetch
	let calls = 0
	let fail = false
	globalThis.fetch = async () => {
		calls += 1
		if (fail) throw new Error("boom")
		return {
			ok: true,
			status: 200,
			async text() {
				return JSON.stringify(FIXTURE)
			},
			async arrayBuffer() {
				return new TextEncoder().encode(JSON.stringify(FIXTURE)).buffer
			},
		}
	}
	let clock = 1000
	const board = createHotBoard({ ttlMs: 45000, now: () => clock })
	const first = await board.get("cn", 8)
	assert.equal(calls, 1)
	assert.equal(first.items.length, 3)
	assert.equal(first.cached, false)

	clock += 1000
	const second = await board.get("cn", 8)
	assert.equal(calls, 1, "45 秒内再问一次不该出网")
	assert.equal(second.cached, true)

	clock += 60000
	fail = true
	const third = await board.get("cn", 8)
	assert.equal(calls, 2, "过期后要重取")
	assert.equal(third.items.length, 3, "取失败时退回上一批，别把榜单清空")
	assert.equal(third.cached, true)
	assert.equal(third.error, "boom")

	fail = false
	await board.get("cn", 8, { fresh: true })
	assert.equal(calls, 3, "fresh=1 必须穿透缓存")
	globalThis.fetch = originalFetch
}

console.log("\n✅ 热门榜冒烟：7 段全绿")
