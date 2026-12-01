/**
 * M6.5 · 「说一句」分流 + 标的搜索冒烟测试（纯函数 + 假 fetch，不出网）
 *
 * 起因：用户把「查一下 Anthropic 最近的行情」打进面板那个输入框，回的是
 * 「不在自选里，无法下单」—— 因为那一档只会把话翻译成**委托**。
 * 现在先做确定性分流：查行情不走模型、不下单、不花 token。
 *
 * 这里验三件事：
 *   1. `classifyCommand` 把「查」和「买卖」分开（既有「多少」又有「买一手」时算下单）；
 *   2. `subjectOf` 能从一句话里抠出「到底在说哪只票」；
 *   3. 东财 suggest 的解析只留认得的市场/类型，失败只降级不抛，30 秒缓存。
 *
 * 跑法：node test/lookup-smoke.mjs
 */
import assert from "node:assert/strict"

const { classifyCommand, subjectOf } = await import("../lib/lookup.js")
const { buildUrl, createSearcher, parseSuggest } = await import("../lib/feeds/search.js")

console.log("1. 分流：查行情 / 下单 / 认不出")
{
	assert.equal(classifyCommand("查一下 Anthropic 最近的行情"), "query")
	assert.equal(classifyCommand("Anthropic"), "query")
	assert.equal(classifyCommand("茅台多少钱"), "query")
	assert.equal(classifyCommand("600519"), "query")
	assert.equal(classifyCommand("宁德时代现在怎么样"), "query")
	assert.equal(classifyCommand("看看腾讯"), "query")
	assert.equal(classifyCommand("把 NVDA 卖了"), "trade")
	assert.equal(classifyCommand("买点便宜的"), "trade")
	assert.equal(classifyCommand("梭哈"), "trade")
	assert.equal(classifyCommand("查一下茅台多少钱，然后买一手"), "trade", "既有查询词又有下单动词 → 算下单")
	assert.equal(classifyCommand(""), "unknown")
	assert.equal(classifyCommand("嗯嗯嗯嗯嗯嗯嗯"), "unknown", "纯粹的语气词不算查询")
}

console.log("2. 抠标的：把客气话/动词/『的行情』都去掉")
{
	assert.equal(subjectOf("查一下 Anthropic 最近的行情"), "Anthropic")
	assert.equal(subjectOf("帮我查查台积电"), "台积电")
	assert.equal(subjectOf("茅台多少钱"), "茅台")
	assert.equal(subjectOf("宁德时代现在怎么样"), "宁德时代")
	assert.equal(subjectOf("600519"), "600519")
	assert.equal(subjectOf("查一下"), "", "只剩动词时要老实回空（好让宿主问『想查哪只』）")
	assert.equal(subjectOf("最近行情怎么样"), "")
}

/** 东财 suggest 真实响应形状（2026-12-01 本机抓的 "Anthropic"）。 */
const FIXTURE = {
	QuotationCodeTable: {
		Data: [
			{ Code: "ANT", Name: "Anthropic", MktNum: "105", SecurityTypeName: "美股" },
			{ Code: "ANTW", Name: "Anthropic AI Lab Ecosystem ETF", MktNum: "107", SecurityTypeName: "美股" },
			{ Code: "0ANT", Name: "ANTHROPIC PBC COM USD0.00001 CL", MktNum: "155", SecurityTypeName: "英股" },
			{ Code: "BK1161", Name: "英伟达概念", MktNum: "90", SecurityTypeName: "板块" },
			{ Code: "000847", Name: "腾讯济安", MktNum: "1", SecurityTypeName: "指数" },
			{ Code: "300750", Name: "宁德时代", MktNum: "0", SecurityTypeName: "深A" },
			{ Code: "00700", Name: "腾讯控股", MktNum: "116", SecurityTypeName: "港股" },
			{ Code: "ANT", Name: "Anthropic", MktNum: "105", SecurityTypeName: "美股" },
		],
	},
}

console.log("3. 解析：只留美股/A股/港股，英股与板块、指数挡掉，重复的去重")
{
	const items = parseSuggest(FIXTURE, { limit: 10 })
	assert.deepEqual(
		items.map((item) => item.symbol),
		["us:ANT", "us:ANTW", "sz:300750", "hk:00700"],
		"英股 0ANT / 板块 / 指数 都不该进来，us:ANT 只出现一次",
	)
	assert.equal(items[0].name, "Anthropic")
	assert.equal(items[0].typeName, "美股")
	assert.deepEqual(parseSuggest(null), [])
	assert.deepEqual(parseSuggest({ QuotationCodeTable: { Data: "nope" } }), [])
}

console.log("4. URL：type=14 + 东财搜索 token，count 至少 8（多要点才好按相关度挑）")
{
	const url = buildUrl("Anthropic", 5)
	const params = new URL(url).searchParams
	assert.equal(params.get("type"), "14")
	assert.ok(params.get("token"), "要有东财搜索的公开 token")
	assert.equal(params.get("input"), "Anthropic")
	assert.ok(Number(params.get("count")) >= 8)
}

console.log("5. 缓存与降级：30 秒内不打网络、fresh 穿透、挂了回空列表 + error")
{
	const originalFetch = globalThis.fetch
	let calls = 0
	let fail = false
	globalThis.fetch = async () => {
		calls += 1
		if (fail) throw new Error("net-down")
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
	const searcher = createSearcher({ ttlMs: 30000, now: () => clock })
	const first = await searcher.search("Anthropic", 5)
	assert.equal(calls, 1)
	assert.equal(first.items.length, 4)
	assert.equal(first.cached, false)

	clock += 1000
	const second = await searcher.search("anthropic", 5)
	assert.equal(calls, 1, "大小写不同但 30 秒内仍走缓存")
	assert.equal(second.cached, true)

	await searcher.search("Anthropic", 5, { fresh: true })
	assert.equal(calls, 2, "fresh=1 必须重新出网")

	clock += 60000
	fail = true
	const third = await searcher.search("Anthropic", 5)
	assert.equal(third.items.length, 4, "挂了要退回上一批，别把候选清空")
	assert.equal(third.error, "net-down")

	const none = await searcher.search("没搜过的东西", 5)
	assert.deepEqual(none.items, [])
	assert.equal(none.error, "net-down", "没有上一批就空列表 + error，绝不抛")
	assert.equal((await searcher.search("", 5)).items.length, 0, "空 query 直接回空，不打网络")
	globalThis.fetch = originalFetch
}

console.log("\n✅ 「说一句」分流 + 标的搜索冒烟：5 段全绿")
