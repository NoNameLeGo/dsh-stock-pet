/**
 * LLM 桥（M3.5）：三种调用方式共用一套出口。
 *
 *   1. session  复用当前会话模型 —— 走 DSH 的 `agentDefaultModel.currentSelection()`
 *   2. provider 选 DSH 模型配置里的某个 provider/model —— 读 `llm.listProviders()/listModels()`
 *   3. custom   插件自己的自定义接口（OpenAI 兼容 baseURL + model + key）
 *
 * 前两种**一律不自己存 key**：请求走 DSH 的 `llm` 服务，凭据由 DSH 的 credentials 管；
 * 我们只负责「发什么、收什么」。第三种才会碰 key，且优先读环境变量（`DSP_LLM_KEY`），
 * 配置里填的 key 只是兜底 —— 面板上会明确提示这一点。
 *
 * 这一层只做「发请求 + 收文本」，不判断该不该下单（那是 intent.js 的护栏）。
 */

/** provider/model 目录缓存时间：设置页反复打开不至于每次打一遍 DSH 服务。 */
const OPTIONS_TTL_MS = 30_000

/** 自定义接口默认超时。模型想久了也不该把面板卡死。 */
const CUSTOM_TIMEOUT_MS = 60_000

/** 环境变量兜底（custom 模式）：配置里留空就用它。 */
const API_KEY_ENV = "DSP_LLM_KEY"

/**
 * 决策方式（docs/13）。**默认 off —— 一个都不启用**，装完由用户自己选。
 * 前三种（session / provider）都不在插件里存 key：请求走 DSH 的 llm 服务。
 */
const LLM_MODES = [
	{ id: "off", label: "不启用", describe: "只用预设策略，零 token。装完默认就是这一档。" },
	{ id: "session", label: "复用会话模型", describe: "跟随你在 DSH 里选的模型，走 DSH 的 llm 服务，不另存 key。" },
	{ id: "provider", label: "选 DSH 模型分组", describe: "从「设置 → 模型」那几组里挑一个（含你自己加的自定义接口）。" },
	{ id: "custom", label: "自定义接口", describe: "填 baseURL / model / key，直连 OpenAI 兼容端点。" },
]

const LLM_MODE_IDS = LLM_MODES.map((item) => item.id)

function str(value) {
	return typeof value === "string" ? value : ""
}

/** 把 OpenAI 兼容的响应收成我们要的形状；流式与非流式都能吃。 */
function normalizeUsage(raw) {
	const source = raw && typeof raw === "object" ? raw : {}
	const input = Number(source.inputTokens ?? source.prompt_tokens ?? source.promptTokens ?? 0)
	const output = Number(source.outputTokens ?? source.completion_tokens ?? source.completionTokens ?? 0)
	const total = Number(source.totalTokens ?? source.total_tokens ?? input + output)
	return {
		input: Number.isFinite(input) ? Math.max(0, Math.round(input)) : 0,
		output: Number.isFinite(output) ? Math.max(0, Math.round(output)) : 0,
		total: Number.isFinite(total) ? Math.max(0, Math.round(total)) : 0,
	}
}

/**
 * LLM 桥。
 * @param {any} ctx cordis 上下文（用 ctx.get 拿服务，插件没装 llm 时自动降级）
 */
function createLlmBridge(ctx) {
	const service = () => {
		try {
			return typeof ctx?.get === "function" ? ctx.get("llm") : undefined
		} catch {
			return undefined
		}
	}
	const defaultModel = () => {
		try {
			return typeof ctx?.get === "function" ? ctx.get("agentDefaultModel") : undefined
		} catch {
			return undefined
		}
	}

	let cache = { at: 0, providers: [], models: new Map() }

	/** 当前会话模型（session 模式用；DSH 没装默认模型服务时返回 null）。 */
	function currentSelection() {
		try {
			const selection = defaultModel()?.currentSelection?.()
			if (!selection || !str(selection.provider) || !str(selection.model)) return null
			return { provider: str(selection.provider), model: str(selection.model), reasoningEffort: str(selection.reasoningEffort) || "" }
		} catch {
			return null
		}
	}

	/**
	 * 可选的 provider / model 目录（就是 DSH「设置 → 模型」里那几组）。
	 * 单个 provider 拉不到模型时降级成「只有 id 没有模型列表」，不让整页空掉。
	 */
	async function options({ force = false } = {}) {
		const llm = service()
		if (!llm || typeof llm.listProviders !== "function") {
			return { available: false, reason: "DSH 没有提供 llm 服务", providers: [] }
		}
		if (!force && Date.now() - cache.at < OPTIONS_TTL_MS) return { available: true, providers: cache.providers }
		let providers = []
		try {
			const list = await llm.listProviders()
			providers = await Promise.all(
				(Array.isArray(list) ? list : []).map(async (info) => {
					let models = []
					try {
						const rows = typeof llm.listModels === "function" ? await llm.listModels(info.id) : []
						models = (Array.isArray(rows) ? rows : []).map((row) => ({ id: str(row.id), name: str(row.name) || str(row.id) }))
					} catch {
						models = []
					}
					return { id: str(info.id), name: str(info.name) || str(info.id), models }
				}),
			)
		} catch (error) {
			return { available: false, reason: String(error?.message ?? error), providers: [] }
		}
		cache = { at: Date.now(), providers, models: new Map(providers.map((row) => [row.id, row.models])) }
		return { available: true, providers }
	}

	/** 走 DSH 的 llm 服务（session / provider 两种模式共用）。 */
	async function completeViaService({ provider, model, reasoningEffort, system, prompt, temperature, maxTokens, signal }) {
		const llm = service()
		if (!llm || typeof llm.stream !== "function") return { ok: false, code: "no-llm-service", message: "DSH 没有提供 llm 服务" }
		const startedAt = Date.now()
		let text = ""
		let usage = { input: 0, output: 0, total: 0 }
		let failure = null
		try {
			const stream = llm.stream({
				provider,
				model,
				reasoningEffort: reasoningEffort || undefined,
				messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
				system,
				temperature,
				maxTokens,
				signal,
			})
			for await (const chunk of stream) {
				if (chunk?.type === "text-delta") text += str(chunk.text)
				else if (chunk?.type === "usage") usage = normalizeUsage(chunk.usage)
				else if (chunk?.type === "finish" && chunk.reason?.kind === "error") failure = chunk.reason.failure
				else if (chunk?.type === "finish" && chunk.reason?.kind === "aborted") failure = chunk.reason.failure
			}
		} catch (error) {
			return { ok: false, code: "llm-failed", message: String(error?.message ?? error), provider, model, ms: Date.now() - startedAt }
		}
		if (failure) return { ok: false, code: str(failure.code) || "llm-failed", message: str(failure.message) || "模型调用失败", provider, model, ms: Date.now() - startedAt }
		return { ok: true, text, usage, provider, model, ms: Date.now() - startedAt }
	}

	/** 直连 OpenAI 兼容接口（custom 模式）。key 优先读环境变量。 */
	async function completeViaHttp({ config, system, prompt, temperature, maxTokens, signal }) {
		const base = str(config?.llmBaseUrl).trim().replace(/\/+$/, "")
		const model = str(config?.llmModel).trim()
		if (!base) return { ok: false, code: "no-base-url", message: "自定义接口没填 baseURL" }
		if (!model) return { ok: false, code: "no-model", message: "自定义接口没填 model" }
		const key = str(config?.llmApiKey).trim() || str(process.env?.[API_KEY_ENV]).trim()
		if (!key) return { ok: false, code: "no-api-key", message: "自定义接口没有 key：填配置或用环境变量 " + API_KEY_ENV }
		const startedAt = Date.now()
		const timeout = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(CUSTOM_TIMEOUT_MS) : undefined
		const combined = signal && timeout && typeof AbortSignal?.any === "function" ? AbortSignal.any([signal, timeout]) : signal ?? timeout
		let response
		try {
			response = await fetch(base + "/chat/completions", {
				method: "POST",
				headers: { "content-type": "application/json", authorization: "Bearer " + key },
				body: JSON.stringify({
					model,
					messages: [
						{ role: "system", content: system },
						{ role: "user", content: prompt },
					],
					temperature,
					max_tokens: maxTokens,
					stream: false,
				}),
				signal: combined,
			})
		} catch (error) {
			return { ok: false, code: "network", message: "请求自定义接口失败：" + String(error?.message ?? error), ms: Date.now() - startedAt }
		}
		const raw = await response.text().catch(() => "")
		if (!response.ok) {
			return { ok: false, code: "http-" + response.status, message: "自定义接口返回 " + response.status + "：" + raw.slice(0, 200), ms: Date.now() - startedAt }
		}
		let body
		try {
			body = JSON.parse(raw)
		} catch {
			return { ok: false, code: "bad-json", message: "自定义接口返回的不是 JSON", ms: Date.now() - startedAt }
		}
		const text = str(body?.choices?.[0]?.message?.content)
		if (!text) return { ok: false, code: "empty", message: "自定义接口没有返回内容", ms: Date.now() - startedAt }
		return { ok: true, text, usage: normalizeUsage(body?.usage), provider: "custom", model, ms: Date.now() - startedAt }
	}

	/**
	 * 按配置发一次请求，拿回纯文本。
	 * @param {object} input
	 * @param {string} input.mode off / preset / session / provider / custom
	 * @param {object} input.config 插件配置
	 * @param {string} input.system 系统提示
	 * @param {string} input.prompt 用户提示
	 * @param {AbortSignal} [input.signal]
	 */
	async function complete({ mode, config, system, prompt, signal }) {
		const temperature = Number(config?.llmTemperature)
		const maxTokens = Number(config?.llmMaxTokens)
		const shared = {
			system,
			prompt,
			temperature: Number.isFinite(temperature) ? temperature : undefined,
			maxTokens: Number.isFinite(maxTokens) ? maxTokens : undefined,
			signal,
		}
		if (mode === "session") {
			const selection = currentSelection()
			if (!selection) return { ok: false, code: "no-session-model", message: "拿不到当前会话模型（DSH 没装默认模型服务？）" }
			return completeViaService({ ...shared, ...selection })
		}
		if (mode === "provider") {
			const provider = str(config?.llmProvider).trim()
			const model = str(config?.llmModel).trim()
			if (!provider || !model) return { ok: false, code: "no-route", message: "还没选 DSH 模型配置里的 provider / model" }
			return completeViaService({ ...shared, provider, model })
		}
		if (mode === "custom") return completeViaHttp({ ...shared, config })
		return { ok: false, code: "mode-off", message: "没有启用任何 AI 决策方式" }
	}

	return { complete, currentSelection, options }
}

export { API_KEY_ENV, CUSTOM_TIMEOUT_MS, LLM_MODES, LLM_MODE_IDS, createLlmBridge, normalizeUsage }
