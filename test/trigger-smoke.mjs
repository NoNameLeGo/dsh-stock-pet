/**
 * M4 · 触发层冒烟测试（纯函数 + 假定时器，不睡觉、不出网）
 *
 * 覆盖四档触发（manual / interval / session-open-close / volatility）的判定，
 * 以及两条硬线：**休市不跑**、**1 分钟内不重复跑**。
 *
 * 跑法：node test/trigger-smoke.mjs
 */
import assert from "node:assert/strict"

const { MIN_GAP_MS, TRIGGER_IDS, TRIGGERS, VOLATILITY_COOLDOWN_MS, anyMarketOpen, createTriggerRuntime, openStateOf, planTick, wildest } = await import(
	"../lib/trigger.js"
)

const OPEN = { us: { open: true, label: "盘中" }, cn: { open: true, label: "盘中" }, hk: { open: true, label: "盘中" } }
const CLOSED = { us: { open: false, label: "已收盘" }, cn: { open: false, label: "已收盘" }, hk: { open: false, label: "已收盘" } }
const MIXED = { us: { open: false, label: "已收盘" }, cn: { open: true, label: "盘中" }, hk: { open: true, label: "盘中" } }
const NOW = 1796101200000

const config = { decisionIntervalMin: 30, volatilityThresholdPct: 5 }
const quotes = [
	{ symbol: "us:NVDA", changePct: 2.1 },
	{ symbol: "sh:600519", changePct: -1.2 },
]

console.log("1. 表与工具函数")
{
	assert.deepEqual(TRIGGER_IDS, ["manual", "interval", "session-open-close", "volatility"])
	assert.equal(TRIGGERS.length, 4)
	for (const item of TRIGGERS) assert.ok(item.label && item.describe)
	assert.equal(anyMarketOpen(OPEN), true)
	assert.equal(anyMarketOpen(MIXED), true, "有一个市场开着就算开")
	assert.equal(anyMarketOpen(CLOSED), false)
	assert.deepEqual(openStateOf(MIXED), { us: false, cn: true, hk: true })
	const pick = wildest([{ symbol: "a", changePct: 1 }, { symbol: "b", changePct: -7.5 }, { symbol: "c" }])
	assert.deepEqual(pick, { symbol: "b", pct: -7.5 }, "看绝对值最大的那只，没涨跌的忽略")
	assert.equal(wildest([]), null)
}

console.log("2. manual：人点才跑，调度器什么都不做")
{
	const plan = planTick({ trigger: "manual", config, now: NOW, markets: OPEN, quotes })
	assert.equal(plan.fire, false)
	assert.match(plan.reason, /等你/)
}

console.log("3. 硬线：休市不跑")
{
	assert.equal(planTick({ trigger: "interval", config, now: NOW, lastFiredAt: 0, markets: CLOSED, quotes }).fire, false)
	assert.equal(planTick({ trigger: "volatility", config, now: NOW, lastFiredAt: 0, markets: CLOSED, quotes: [{ symbol: "us:NVDA", changePct: 9 }] }).fire, false)
	const closed = planTick({ trigger: "interval", config, now: NOW, lastFiredAt: 0, markets: CLOSED, quotes })
	assert.match(closed.reason, /休市/)
}

console.log("4. 定时：按间隔跑，且 1 分钟内不重复")
{
	const first = planTick({ trigger: "interval", config, now: NOW, lastFiredAt: 0, markets: OPEN, quotes })
	assert.equal(first.fire, true, "没跑过就该跑")
	assert.equal(first.source, "schedule")

	const tooSoon = planTick({ trigger: "interval", config, now: NOW, lastFiredAt: NOW - 30_000, markets: OPEN, quotes })
	assert.equal(tooSoon.fire, false)
	assert.match(tooSoon.reason, /不到 1 分钟|还有/)

	const waiting = planTick({ trigger: "interval", config, now: NOW, lastFiredAt: NOW - 5 * 60_000, markets: OPEN, quotes })
	assert.equal(waiting.fire, false)
	assert.match(waiting.reason, /还有约 25 分钟/)

	const due = planTick({ trigger: "interval", config, now: NOW, lastFiredAt: NOW - 31 * 60_000, markets: OPEN, quotes })
	assert.equal(due.fire, true)
	assert.match(due.reason, /每 30 分钟/)
}

console.log("5. 开收盘：边沿触发，电平不触发")
{
	const first = planTick({ trigger: "session-open-close", config, now: NOW, lastFiredAt: 0, lastOpen: null, markets: OPEN, quotes })
	assert.equal(first.fire, false, "第一拍只记状态，不乱跑")
	assert.deepEqual(first.openState, { us: true, cn: true, hk: true })

	const stable = planTick({ trigger: "session-open-close", config, now: NOW, lastFiredAt: 0, lastOpen: { us: true, cn: true, hk: true }, markets: OPEN, quotes })
	assert.equal(stable.fire, false)
	assert.match(stable.reason, /没有市场刚开关/)

	const closedUs = planTick({ trigger: "session-open-close", config, now: NOW, lastFiredAt: 0, lastOpen: { us: true, cn: true, hk: true }, markets: { ...OPEN, us: { open: false } }, quotes })
	assert.equal(closedUs.fire, true)
	assert.equal(closedUs.source, "schedule")
	assert.match(closedUs.reason, /美股收盘/)

	const openedCn = planTick({ trigger: "session-open-close", config, now: NOW, lastFiredAt: 0, lastOpen: { us: false, cn: false, hk: false }, markets: MIXED, quotes })
	assert.equal(openedCn.fire, true)
	assert.match(openedCn.reason, /A股开盘/)
	assert.match(openedCn.reason, /港股开盘/)
}

console.log("6. 波动：超阈值才跑，带 10 分钟冷却")
{
	const calm = planTick({ trigger: "volatility", config, now: NOW, lastFiredAt: 0, markets: OPEN, quotes })
	assert.equal(calm.fire, false)
	assert.match(calm.reason, /阈值 5%/)

	const wild = planTick({ trigger: "volatility", config, now: NOW, lastFiredAt: 0, markets: OPEN, quotes: [{ symbol: "us:NVDA", changePct: 5.2 }] })
	assert.equal(wild.fire, true)
	assert.equal(wild.source, "threshold")
	assert.match(wild.reason, /NVDA 5\.20% 超 5%/)

	const cooling = planTick({
		trigger: "volatility",
		config,
		now: NOW,
		lastFiredAt: NOW - VOLATILITY_COOLDOWN_MS + 60_000,
		markets: OPEN,
		quotes: [{ symbol: "us:NVDA", changePct: 5.2 }],
	})
	assert.equal(cooling.fire, false)
	assert.match(cooling.reason, /冷却/)

	const again = planTick({
		trigger: "volatility",
		config,
		now: NOW,
		lastFiredAt: NOW - VOLATILITY_COOLDOWN_MS - 60_000,
		markets: OPEN,
		quotes: [{ symbol: "us:NVDA", changePct: -6.4 }],
	})
	assert.equal(again.fire, true, "冷却过了还能再触发")

	// 阈值可配：调宽到 8% 之后 5.2% 就不算数了
	const strict = planTick({ trigger: "volatility", config: { ...config, volatilityThresholdPct: 8 }, now: NOW, lastFiredAt: 0, markets: OPEN, quotes: [{ symbol: "us:NVDA", changePct: 5.2 }] })
	assert.equal(strict.fire, false)
}

console.log("7. 运行时：手动打拍子（假定时器，不睡 30 秒）")
{
	const fired = []
	let context = { trigger: "manual", config, markets: OPEN, quotes }
	let captured = null
	const runtime = createTriggerRuntime({
		ctx: {
			interval(callback, delay) {
				captured = { callback, delay }
				return () => {}
			},
		},
		tickMs: 30_000,
		getContext: async () => context,
		onFire: async (job) => {
			fired.push(job)
		},
	})

	const dispose = runtime.start()
	assert.equal(typeof dispose, "function")
	assert.equal(captured.delay, 30_000, "30 秒一拍")

	await runtime.tick()
	assert.equal(fired.length, 0, "manual 不该自己跑")
	assert.equal(runtime.status().armed, false)

	context = { trigger: "interval", config, markets: OPEN, quotes }
	await runtime.tick()
	assert.equal(fired.length, 1, "改成定时后就该跑一轮")
	assert.equal(fired[0].source, "schedule")
	assert.match(fired[0].reason, /每 30 分钟/)

	await runtime.tick()
	assert.equal(fired.length, 1, "刚跑过，1 分钟内不许再跑")
	assert.equal(runtime.status().armed, false)
	assert.ok(runtime.status().firedAt > 0, "跑过就记时间")

	// getContext 抛异常也不许把定时器带崩
	const broken = createTriggerRuntime({
		ctx: { interval: () => () => {} },
		getContext: async () => {
			throw new Error("boom")
		},
		onFire: async () => {
			throw new Error("不该被调用")
		},
	})
	await broken.tick()
	assert.match(broken.status().reason, /触发失败/)
}

console.log("8. 没 ctx.interval 时安静降级（不给测试留 30 秒定时器）")
{
	const runtime = createTriggerRuntime({ ctx: {}, getContext: async () => null, onFire: async () => {} })
	assert.equal(runtime.start(), null, "没有 ctx.interval 就返回 null，不偷偷起全局定时器")
	assert.ok(MIN_GAP_MS >= 60_000)
}

console.log("trigger-smoke OK：四档触发 / 休市不跑 / 1 分钟去重 / 冷却 / 假定时器 / 异常不崩")
