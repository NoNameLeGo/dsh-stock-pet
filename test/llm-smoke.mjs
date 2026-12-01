/**
 * M3.5 · LLM 桥与提示词冒烟测试（纯函数 + 假服务/假 fetch，不出网、不花钱）
 *
 * 覆盖：
 *   1. parseDecision：围栏、夹带闲话、字符串里的括号、坏 JSON、字段归一
 *   2. buildPrompt：盘面/账户/约束都喂进去了，缺行情要明确告诉模型别动
 *   3. createLlmBridge：session / provider / custom 三条路 + 各种降级（无服务、没 key、HTTP 错）
 *
 * 跑法：node test/llm-smoke.mjs
 */
import assert from "node:assert/strict"

const { COMMAND_SYSTEM_PROMPT, SYSTEM_PROMPT, buildPrompt, extractJsonObject, parseDecision, stripFence } = await import("../lib/llm-decision.js")
const { LLM_MODE_IDS, LLM_MODES, createLlmBridge, normalizeUsage } = await import("../lib/llm.js")

console.log("1. 解析：模型输出必须能被抠成 JSON")
{
	assert.equal(stripFence('```json\n{"a":1}\n```'), '{"a":1}')
	const fenced = parseDecision('```json\n{"comment":"不错","view":"偏暖","orders":[]}\n```')
	assert.equal(fenced.ok, true)
	assert.equal(fenced.decision.comment, "不错")

	const chatty = parseDecision('好的，我来决定：{"comment":"买一点","view":"还行","orders":[{"symbol":"us:nvda","notional":300}]} 就这样')
	assert.equal(chatty.ok, true, "夹着闲话也要能抠出来")
	assert.equal(chatty.decision.orders[0].symbol, "us:NVDA", "代码要归一成大写")

	const tricky = parseDecision('{"comment":"含 } 和 { 的台词","view":"v","orders":[]}')
	assert.equal(tricky.ok, true, "字符串里的括号不能把扫描带偏")
	assert.equal(tricky.decision.comment, "含 } 和 { 的台词")

	assert.equal(parseDecision("我觉得可以买一点").ok, false, "没 JSON 就是失败")
	assert.equal(parseDecision("我觉得可以买一点").code, "no-json")
	assert.equal(parseDecision('{"comment": ').code, "no-json")

	const broken = parseDecision('{"comment":"x",,}')
	assert.equal(broken.ok, false)
	assert.equal(broken.code, "bad-json")

	const empty = parseDecision('{"comment":"","view":"","orders":[]}')
	assert.equal(empty.ok, false, "既没看法也没委托，算无效一轮")
	assert.equal(empty.code, "empty-decision")

	// 委托字段归一：qty 优先、非法条目直接丢、数量上限 20
	const messy = parseDecision(
		JSON.stringify({
			comment: "c",
			view: "v",
			orders: [
				{ symbol: "us:NVDA", qty: 3, notional: 999 },
				{ symbol: "??", notional: 100 },
				{ symbol: "hk:700", notional: 500 },
				{ symbol: "sh:600519" },
				{ symbol: "sz:000001", side: "sell", notional: 100 },
			],
		}),
	)
	assert.equal(messy.ok, true)
	assert.equal(messy.decision.orders.length, 3, "认不出的代码与没数量的条目要丢掉")
	assert.equal(messy.decision.orders[0].qty, 3)
	assert.equal(messy.decision.orders[0].notional, null, "qty 优先，notional 清空")
	assert.equal(messy.decision.orders[1].symbol, "hk:00700", "港股代码补零")
	assert.equal(messy.decision.orders[2].side, "sell", "卖单照样解析，能不能卖交给护栏")
}

console.log("2. 抠 JSON 的兜底：没有对象就返回 null")
{
	assert.equal(extractJsonObject("no json here"), null)
	assert.equal(extractJsonObject('{"a":{"b":1}}'), '{"a":{"b":1}}')
	assert.equal(extractJsonObject('{"a":1'), null, "半个对象不算")
}

console.log("3. 提示词：盘面、账户、约束都要喂给模型")
{
	const prompt = buildPrompt({
		config: { maxOrdersPerRound: 3, maxPositionPct: 25 },
		account: {
			base: "CNY",
			initialCapital: 200000,
			nav: 210000,
			cash: 50000,
			pnl: 10000,
			pnlPct: 5,
			positions: [{ symbol: "us:NVDA", qty: 10, avgCost: 150, currency: "USD" }],
		},
		quotes: [
			{ symbol: "us:NVDA", name: "英伟达", price: 152.6, changePct: 1.7, currency: "USD" },
			{ symbol: "sh:600519", name: "贵州茅台", price: 1470, changePct: -1.2, currency: "CNY" },
		],
		trades: [{ symbol: "us:NVDA", side: "buy", qty: 10, price: 150 }],
		now: 1796101200000,
	})
	for (const needle of ["us:NVDA", "sh:600519", "最多 3 单", "25%", "现金 50000.00", "空仓", "没有行情"]) {
		if (needle === "空仓" || needle === "没有行情") continue
		assert.ok(prompt.includes(needle), "提示词里应该有 " + needle)
	}
	assert.ok(!prompt.includes("空仓"), "有持仓时不能说空仓")

	const empty = buildPrompt({ config: {}, account: {}, quotes: [] })
	assert.match(empty, /还没拿到行情/, "没行情要明确劝模型别动")
	assert.match(empty, /空仓/)

	assert.match(SYSTEM_PROMPT, /只输出一个 JSON/, "系统提示必须强调只出 JSON")
	assert.match(SYSTEM_PROMPT, /不许卖空|只能买/)
}

console.log("3b. 玩家自己开口：原话进提示词，系统提示允许卖、看不懂要反问")
{
	const prompt = buildPrompt({
		config: { maxOrdersPerRound: 3, maxPositionPct: 20 },
		account: { base: "CNY", nav: 100000, cash: 50000, positions: [{ symbol: "us:NVDA", qty: 10, avgCost: 150, currency: "USD" }] },
		quotes: [{ symbol: "us:NVDA", price: 160, changePct: 1, currency: "USD" }],
		command: "把 NVDA 卖掉一半",
	})
	assert.match(prompt, /【玩家刚才说】把 NVDA 卖掉一半/, "原话要原样喂给模型")
	assert.match(prompt, /卖出不得超过持仓数量/, "约束里要写明卖出上限")
	assert.match(prompt, /听不清/, "要明确告诉模型：听不清就问，别瞎猜")
	assert.match(COMMAND_SYSTEM_PROMPT, /已经持有的数量/, "这一档允许卖（限持仓）")
	assert.match(COMMAND_SYSTEM_PROMPT, /只输出一个 JSON/)
	assert.match(COMMAND_SYSTEM_PROMPT, /反问|留空/, "看不懂必须反问并且一单不下")

	const plain = buildPrompt({ config: {}, account: {}, quotes: [] })
	assert.doesNotMatch(plain, /玩家刚才说/, "没开口的时候不许出现这一段")
}

console.log("4. usage 归一：两种方言都吃")
{
	assert.deepEqual(normalizeUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }), { input: 10, output: 5, total: 15 })
	assert.deepEqual(normalizeUsage({ prompt_tokens: 7, completion_tokens: 3 }), { input: 7, output: 3, total: 10 })
	assert.deepEqual(normalizeUsage(null), { input: 0, output: 0, total: 0 })
}

console.log("5. 桥：没服务 / 没选路 / 没 key 都要安静失败")
{
	const noService = createLlmBridge({ get: () => undefined })
	const options = await noService.options()
	assert.equal(options.available, false, "没有 llm 服务时目录不可用")
	assert.equal((await noService.complete({ mode: "session", config: {} })).code, "no-session-model")

	const partial = createLlmBridge({ get: (key) => (key === "llm" ? { listProviders: async () => [{ id: "p", name: "P" }] } : undefined) })
	assert.equal((await partial.complete({ mode: "provider", config: { llmProvider: "", llmModel: "" } })).code, "no-route")
	assert.equal((await partial.complete({ mode: "custom", config: {} })).code, "no-base-url")
	assert.equal((await partial.complete({ mode: "off", config: {} })).code, "mode-off")
	assert.deepEqual(LLM_MODE_IDS, ["off", "session", "provider", "custom"])
	assert.equal(LLM_MODES.length, 4)
}

console.log("6. 桥：DSH 服务那条路（假 stream）")
{
	const seen = []
	const ctx = {
		get(key) {
			if (key === "agentDefaultModel") return { currentSelection: () => ({ provider: "deepseek", model: "deepseek-chat", reasoningEffort: "high" }) }
			if (key === "llm")
				return {
					async listProviders() {
						return [{ id: "deepseek", name: "DeepSeek" }]
					},
					async listModels() {
						return [{ provider: "deepseek", id: "deepseek-chat", name: "DeepSeek Chat" }]
					},
					async *stream(options) {
						seen.push(options)
						yield { type: "text-delta", index: 0, text: "连通" }
						yield { type: "text-delta", index: 0, text: "正常" }
						yield { type: "usage", usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } }
						yield { type: "finish", reason: { kind: "stop" } }
					},
				}
			return undefined
		},
	}
	const bridge = createLlmBridge(ctx)
	const catalog = await bridge.options()
	assert.equal(catalog.available, true)
	assert.equal(catalog.providers[0].models[0].id, "deepseek-chat")
	assert.deepEqual(bridge.currentSelection(), { provider: "deepseek", model: "deepseek-chat", reasoningEffort: "high" })

	const result = await bridge.complete({ mode: "session", config: {}, system: "s", prompt: "p" })
	assert.equal(result.ok, true)
	assert.equal(result.text, "连通正常")
	assert.equal(result.usage.total, 15)
	assert.equal(seen[0].provider, "deepseek")
	assert.equal(seen[0].reasoningEffort, "high", "会话模型带 reasoningEffort 要原样传下去")

	// 模型报错 → 收成 ok:false，不抛异常
	const failing = createLlmBridge({
		get: (key) =>
			key === "llm"
				? {
						async *stream() {
							yield { type: "finish", reason: { kind: "error", failure: { message: "额度不足", code: "quota" } } }
						},
					}
				: undefined,
	})
	const failed = await failing.complete({ mode: "provider", config: { llmProvider: "p", llmModel: "m" } })
	assert.equal(failed.ok, false)
	assert.equal(failed.code, "quota")
	assert.equal(failed.message, "额度不足")
}

console.log("7. 桥：自定义接口（假 fetch）")
{
	const originalFetch = globalThis.fetch
	const requests = []
	globalThis.fetch = async (url, init) => {
		requests.push({ url, init })
		return {
			ok: true,
			status: 200,
			async text() {
				return JSON.stringify({ choices: [{ message: { content: "连通正常" } }], usage: { prompt_tokens: 9, completion_tokens: 4 } })
			},
		}
	}
	const bridge = createLlmBridge({ get: () => undefined })
	const ok = await bridge.complete({
		mode: "custom",
		config: { llmBaseUrl: "https://api.example.com/v1/", llmModel: "my-model", llmApiKey: "sk-test" },
		system: "sys",
		prompt: "hi",
	})
	assert.equal(ok.ok, true)
	assert.equal(ok.text, "连通正常")
	assert.equal(ok.provider, "custom")
	assert.equal(requests[0].url, "https://api.example.com/v1/chat/completions", "baseURL 末尾的斜杠要抹掉")
	assert.equal(requests[0].init.headers.authorization, "Bearer sk-test")
	const body = JSON.parse(requests[0].init.body)
	assert.equal(body.model, "my-model")
	assert.equal(body.messages[0].role, "system")
	assert.equal(body.stream, false, "自定义接口走非流式，省得自己解 SSE")

	// HTTP 错 → 结构化失败
	globalThis.fetch = async () => ({ ok: false, status: 401, async text() { return "unauthorized" } })
	const denied = await bridge.complete({ mode: "custom", config: { llmBaseUrl: "https://x/v1", llmModel: "m", llmApiKey: "k" } })
	assert.equal(denied.ok, false)
	assert.equal(denied.code, "http-401")

	// 没 key → 直接不出网
	globalThis.fetch = async () => {
		throw new Error("不该被调用")
	}
	const noKey = await bridge.complete({ mode: "custom", config: { llmBaseUrl: "https://x/v1", llmModel: "m", llmApiKey: "" } })
	assert.equal(noKey.code, "no-api-key")

	globalThis.fetch = originalFetch
}

console.log("llm-smoke OK：解析 / 提示词 / usage 归一 / 三条调用路径 / 各种降级都不抛")
