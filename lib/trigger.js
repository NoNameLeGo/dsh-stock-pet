/**
 * 触发层（M4 的前半截）：什么时候该自己跑一轮决策。
 *
 * 四档（与 config.decisionTrigger 的枚举一一对应）：
 *   manual            只有人点
 *   interval          每 N 分钟一次（只在有市场开市时）
 *   session-open-close 某市场开盘/收盘的那一刻（边沿触发，不是电平）
 *   volatility        自选里出现 ±X% 的大波动（带冷却）
 *
 * 两条安全线，写死在这里而不是靠调用方记得：
 *   1. **休市不跑**（interval / volatility 都要求至少一个市场开着）——夜里每 30 秒算一次没有意义
 *   2. **定时绝不偷偷烧 token**：调度器只负责「该跑了」，用哪种决策方式由 index.js 按
 *      `llmMode !== "off" && autoLlmAck` 决定 —— 没勾授权就只跑预设策略（零 token）
 *
 * 这一层是纯函数 + 一个薄运行时；时间、行情、配置全部从外面喂，方便测。
 */

/** 波动触发的最短冷却：同一个大波动不该每 30 秒重跑一轮。 */
const VOLATILITY_COOLDOWN_MS = 10 * 60 * 1000

/** 任何自动触发之间的最小间隔（防止配置写错把自己刷爆）。 */
const MIN_GAP_MS = 60 * 1000

/** 页面上下拉用的名字与说明（config 的 ENUM 直接吃 id）。 */
const TRIGGERS = [
	{ id: "manual", label: "手动", describe: "只有你点「让它动一手 / 想一轮」时才决策。" },
	{ id: "interval", label: "定时", describe: "每 N 分钟跑一轮（只在该市场开市时，休市不跑）。" },
	{ id: "session-open-close", label: "开收盘", describe: "某市场开盘或收盘的那一刻跑一轮。" },
	{ id: "volatility", label: "波动", describe: "自选里出现 ±X% 的急涨急跌才跑（10 分钟冷却）。" },
]

const TRIGGER_IDS = TRIGGERS.map((item) => item.id)

function num(value, fallback = 0) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : fallback
}

/** 至少一个市场开着。markets 形状同 /session 的 markets。 */
function anyMarketOpen(markets) {
	if (!markets || typeof markets !== "object") return false
	return ["us", "cn", "hk"].some((key) => markets[key]?.open === true)
}

/** 涨跌幅最猛的那只（没有 changePct 就返回 null）。 */
function wildest(quotes) {
	let pick = null
	for (const quote of Array.isArray(quotes) ? quotes : []) {
		const pct = num(quote?.changePct, Number.NaN)
		if (!Number.isFinite(pct)) continue
		if (!pick || Math.abs(pct) > Math.abs(pick.pct)) pick = { symbol: quote.symbol, pct }
	}
	return pick
}

/** 从 markets 里抽出三市场的开关状态，用来做「开收盘」的边沿检测。 */
function openStateOf(markets) {
	const state = {}
	for (const key of ["us", "cn", "hk"]) state[key] = markets?.[key]?.open === true
	return state
}

/**
 * 判断这一拍要不要跑。
 *
 * @param {object} input
 * @param {string} input.trigger manual / interval / session-open-close / volatility
 * @param {object} input.config 插件配置（用 decisionIntervalMin / volatilityThresholdPct）
 * @param {number} input.now 当前时间
 * @param {number} [input.lastFiredAt] 上一次自动触发的时间（0 = 没跑过）
 * @param {object|null} [input.lastOpen] 上一拍的 openState（没有就是第一拍，不做边沿判断）
 * @param {object} input.markets /session 的 markets
 * @param {Array} [input.quotes] 自选行情（波动触发用）
 * @returns {{fire: boolean, source: string, reason: string, openState?: object, gapMs?: number}}
 */
function planTick(input) {
	const args = input && typeof input === "object" ? input : {}
	const trigger = TRIGGER_IDS.includes(args.trigger) ? args.trigger : "manual"
	const config = args.config ?? {}
	const now = num(args.now, Date.now())
	const lastFiredAt = num(args.lastFiredAt, 0)
	const openState = openStateOf(args.markets)
	const sinceLast = lastFiredAt > 0 ? now - lastFiredAt : Number.POSITIVE_INFINITY
	const open = anyMarketOpen(args.markets)

	if (trigger === "manual") return { fire: false, source: "", reason: "手动：等你自己点" }
	if (!open) return { fire: false, source: "", reason: "三市场都休市，不跑", openState }

	const intervalMs = Math.min(24 * 60, Math.max(1, num(config.decisionIntervalMin, 30))) * 60 * 1000
	if (sinceLast < MIN_GAP_MS) return { fire: false, source: "", reason: "离上一次不到 1 分钟", openState, gapMs: MIN_GAP_MS - sinceLast }

	if (trigger === "interval") {
		if (sinceLast < intervalMs) {
			const left = Math.ceil((intervalMs - sinceLast) / 60000)
			return { fire: false, source: "", reason: "还有约 " + left + " 分钟", openState }
		}
		return { fire: true, source: "schedule", reason: "定时：每 " + Math.round(intervalMs / 60000) + " 分钟", openState }
	}

	if (trigger === "session-open-close") {
		const prev = args.lastOpen && typeof args.lastOpen === "object" ? args.lastOpen : null
		if (!prev) return { fire: false, source: "", reason: "记下当前开闭市状态，等切换", openState }
		const flipped = ["us", "cn", "hk"].filter((key) => Boolean(prev[key]) !== openState[key])
		if (!flipped.length) return { fire: false, source: "", reason: "没有市场刚开关", openState }
		const labels = flipped.map((key) => (key === "us" ? "美股" : key === "cn" ? "A股" : "港股") + (openState[key] ? "开盘" : "收盘"))
		return { fire: true, source: "schedule", reason: "开收盘：" + labels.join("、"), openState }
	}

	// volatility
	const threshold = Math.min(50, Math.max(0.5, num(config.volatilityThresholdPct, 5)))
	const pick = wildest(args.quotes)
	if (!pick) return { fire: false, source: "", reason: "还没行情，判不了波动", openState }
	if (Math.abs(pick.pct) < threshold) {
		return { fire: false, source: "", reason: "最大波动 " + pick.symbol.replace(/^[a-z]+:/, "") + " " + pick.pct.toFixed(2) + "%（阈值 " + threshold + "%）", openState }
	}
	// 波动触发用自己的冷却：大波动会持续好几拍，不该每拍都跑
	if (lastFiredAt > 0 && now - lastFiredAt < VOLATILITY_COOLDOWN_MS) {
		return { fire: false, source: "", reason: "刚因波动跑过，冷却中", openState }
	}
	return { fire: true, source: "threshold", reason: "波动：" + pick.symbol.replace(/^[a-z]+:/, "") + " " + pick.pct.toFixed(2) + "% 超 " + threshold + "%", openState }
}

/**
 * 薄运行时：每 30 秒醒一次问 `planTick`，该跑就跑。
 *
 * 用 ctx.interval（cordis timer 插件提供）而不是裸 setInterval —— 插件卸载时定时器要跟着没。
 * 测试里没有 ctx.interval 也没有全局 setInterval 时，`start()` 会安静返回 null（只留 `tick()` 手动打）。
 *
 * @param {object} input
 * @param {any} input.ctx cordis 上下文
 * @param {() => Promise<{trigger: string, config: object, markets: object, quotes?: any[]}|null>} input.getContext
 * @param {(job: {source: string, reason: string}) => Promise<any>} input.onFire
 * @param {number} [input.tickMs]
 */
function createTriggerRuntime({ ctx, getContext, onFire, tickMs = 30_000 } = {}) {
	let lastFiredAt = 0
	let lastOpen = null
	let running = false
	let status = { at: 0, firedAt: 0, source: "", reason: "还没开始", armed: false }

	async function tick() {
		if (running) return status
		running = true
		let plan = null
		try {
			const context = typeof getContext === "function" ? await getContext() : null
			if (!context) return status
			plan = planTick({
				trigger: context.trigger,
				config: context.config,
				now: Date.now(),
				lastFiredAt,
				lastOpen,
				markets: context.markets,
				quotes: context.quotes,
			})
			if (plan.openState) lastOpen = plan.openState
			status = { at: Date.now(), firedAt: lastFiredAt, source: plan.source ?? "", reason: plan.reason, armed: plan.fire === true }
			if (plan.fire) {
				lastFiredAt = Date.now()
				await onFire({ source: plan.source, reason: plan.reason })
			}
		} catch (error) {
			status = { at: Date.now(), firedAt: lastFiredAt, source: "", reason: "触发失败：" + String(error?.message ?? error), armed: false }
		} finally {
			running = false
		}
		return status
	}

	/**
	 * 起定时器；返回 disposer（没有可用定时器时返回 null）。
	 * 默认只用 `ctx.interval`（cordis timer 插件），**不碰全局 setInterval** ——
	 * 否则测试环境会留一个 30 秒的定时器把进程吊住。真要退到全局定时器就显式传 allowGlobal。
	 */
	function start({ allowGlobal = false } = {}) {
		// 优先走 `ctx.get("timer")`：宿主没声明 inject 时属性访问 ctx.interval 会直接抛
		// 「cannot get property "timer" without inject」（2026-12-01 真机撞到），
		// 而 ctx.get 是「可选服务」的合规拿法（和 llm / agentDefaultModel 一样）。
		let service = null
		try {
			service = typeof ctx?.get === "function" ? ctx.get("timer") : null
		} catch {
			service = null
		}
		if (service && typeof service.interval === "function") return service.interval(tick, tickMs)
		// 宿主已经把 timer 注进 fiber 的话，属性访问也是合法的
		try {
			if (typeof ctx?.interval === "function") return ctx.interval(tick, tickMs)
		} catch {
			/* 没 inject 就不走这条路 */
		}
		if (!allowGlobal || typeof globalThis.setInterval !== "function") return null
		const handle = globalThis.setInterval(tick, tickMs)
		handle?.unref?.()
		return () => globalThis.clearInterval(handle)
	}

	/** 手动打一拍（调试 / 测试用）。 */
	return { start, tick, status: () => status, plan: (input) => planTick(input) }
}

export { MIN_GAP_MS, TRIGGERS, TRIGGER_IDS, VOLATILITY_COOLDOWN_MS, anyMarketOpen, createTriggerRuntime, openStateOf, planTick, wildest }
