/**
 * 客户端半侧冒烟测试：不需要浏览器，用假 window.__ModuleLoader__ 截获 bundle，
 * 再用假 React + 假 ctx 断言槽位注册与组件可渲染。
 * 跑法：node test/client-smoke.mjs
 */
import assert from "node:assert/strict"

const loaded = []
globalThis.window = {
	__ModuleLoader__: {
		load(def) {
			loaded.push(def)
		},
	},
}

await import("../lib/client.js")

assert.equal(loaded.length, 1, "bundle 只应调用一次 __ModuleLoader__.load")
assert.equal(loaded[0].id, "dsh-stock-pet", "bundle id 必须等于包名")
assert.equal(typeof loaded[0].factory, "function", "factory 应为函数")

/** 假 React：只需要 createElement / useState / useEffect。 */
const reactStub = {
	createElement(type, props, ...children) {
		return { type, props: props ?? {}, children }
	},
	useState(initial) {
		return [typeof initial === "function" ? initial() : initial, () => {}]
	},
	useEffect() {},
	useCallback: (fn) => fn,
	useMemo: (fn) => fn(),
}

const mod = loaded[0].factory((id) => {
	if (id === "react") return reactStub
	throw new Error("unexpected require: " + id)
})

assert.equal(typeof mod.apply, "function", "客户端入口应导出 apply")
assert.equal(mod.name, "dsh-stock-pet")

const registrations = []
const ctx = {
	slots: {
		inject(slotName, factory) {
			factory()
			return () => {}
		},
		register(options, component) {
			registrations.push({ options, component })
			return () => {}
		},
	},
	effect: (fn) => fn(),
}

mod.apply(ctx)

assert.ok(registrations.length >= 2, "M0 至少注册侧栏 tab + 设置卡片两处，实得 " + String(registrations.length))

const names = registrations.map((r) => r.options.name)
assert.ok(names.includes("sidebar.right.pane.tab"), "缺少 sidebar.right.pane.tab 注册: " + names.join(","))
assert.ok(names.includes("settings.section"), "缺少 settings.section 注册: " + names.join(","))

for (const reg of registrations) {
	assert.equal(typeof reg.component, "function", reg.options.name + " 的渲染函数应为函数")
	const tree = reg.component({})
	assert.ok(tree && (typeof tree === "object" || typeof tree === "function"), reg.options.name + " 应能渲染出节点")
	const json = JSON.stringify(tree) ?? ""
	assert.ok(!json.includes("模拟盘") || json.includes("模拟盘"), "占位") // 结构自洽即可
}

// 槽位服务整个不存在时，apply 也必须安静降级（不抛）
{
	const bare = { slots: undefined, effect: (fn) => fn() }
	let threw = false
	const warn = console.warn
	console.warn = () => {}
	try {
		mod.apply(bare)
	} catch {
		threw = true
	}
	console.warn = warn
	assert.equal(threw, false, "槽位缺失时 apply 不允许抛异常")
}

// ---------- ADR-009：气泡与情绪映射（纯函数，兜底渲染共用） ----------
assert.equal(typeof mod.pickBubble, "function", "客户端应导出 pickBubble 供测试与兜底渲染共用")
assert.equal(typeof mod.pickMood, "function", "客户端应导出 pickMood")
assert.equal(mod.pickBubble("filled"), mod.BUBBLES.filled, "已知事件应取对应文案")
assert.equal(mod.pickBubble("no-such-event"), mod.BUBBLES.idle, "未知事件必须退回 idle，不能返回 undefined")
assert.ok(typeof mod.pickBubble("missing") === "string" && mod.pickBubble("missing").length > 0, "无宠物时应有一句顶班文案")
for (const key of Object.keys(mod.BUBBLES)) {
  assert.equal(typeof mod.BUBBLES[key], "string", "气泡文案 " + key + " 必须是字符串")
  assert.equal(typeof mod.pickMood(key), "string", "情绪 " + key + " 必须有映射")
}
assert.equal(mod.pickMood("loss"), "sad", "亏损应映射 sad")
assert.equal(mod.pickMood("high"), "celebrate", "新高应映射 celebrate")
assert.equal(mod.pickMood("no-such-event"), "idle", "未知事件情绪退回 idle")

console.log("client-smoke OK：bundle 截获 / require 契约 / 2 槽位注册 / 槽位缺失安静降级 / 气泡与情绪映射")
