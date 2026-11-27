/**
 * 宿主半侧冒烟测试：不需要 DSH，用假 ctx 把 apply 跑一遍，断言路由与能力探测行为。
 * 跑法：node test/host-smoke.mjs
 */
import assert from "node:assert/strict"
import { apply, inject, name } from "../lib/index.js"

/** 最小 res 替身：记录 status / headers / body。 */
function makeRes() {
	const out = { status: 0, headers: null, body: "" }
	return {
		out,
		writeHead(status, headers) {
			out.status = status
			out.headers = headers
		},
		end(chunk) {
			out.body = chunk ?? ""
		},
	}
}

/** 建一个假 cordis ctx：webServer.register 收集路由，optional 参数注入其它服务。 */
function makeCtx(services = {}) {
	const routes = []
	const disposers = []
	const ctx = {
		webServer: {
			register(route) {
				routes.push(route)
				return () => routes.splice(routes.indexOf(route), 1)
			},
		},
		get(serviceName) {
			return services[serviceName]
		},
		effect(fn, label) {
			const disposer = fn()
			disposers.push({ label, disposer })
			return disposer
		},
	}
	apply(ctx)
	assert.equal(routes.length, 1, "应当注册且仅注册一条路由")
	assert.equal(routes[0].kind, "prefix", "路由类型应为 prefix")
	assert.equal(routes[0].path, "/dsh-stock-pet", "路由前缀不对")
	assert.equal(typeof routes[0].handler, "function", "handler 应为函数")
	assert.equal(disposers.length, 1, "路由 disposer 必须挂到 ctx.effect 上")
	assert.equal(typeof disposers[0].disposer, "function", "disposer 应可调用")
	return routes[0].handler
}

assert.equal(name, "dsh-stock-pet", "插件名必须等于 cordis.patch.yml 的 insert id")
assert.deepEqual(inject, ["webServer"], "宠物服务不能写进 inject，否则没装 dsh-pet 时插件整个加载失败")

// ---------- 场景一：没装 dsh-pet（无 petApi7340、无 webServer origin） ----------
{
	const handler = makeCtx()

	// 1) 探活
	const pingRes = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/ping" }, pingRes)
	assert.equal(pingRes.out.status, 200, "ping 应返回 200")
	assert.match(pingRes.out.headers["content-type"], /application\/json/, "ping 应返回 JSON")
	const ping = JSON.parse(pingRes.out.body)
	assert.equal(ping.ok, true)
	assert.equal(ping.plugin, "dsh-stock-pet")
	assert.equal(ping.stage, "M0-skeleton")
	assert.equal(ping.disclaimer, "纯娱乐模拟盘 · 无真实交易功能", "探测响应必须带纯娱乐定位")

	// 2) query string 不影响匹配
	const queryRes = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/ping?cacheBust=1" }, queryRes)
	assert.equal(queryRes.out.status, 200, "带 query 的 ping 仍应命中")

	// 3) 能力探测：没有宠物服务、也没有 web origin → 不应出网，直接判为 inline
	const capsRes = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/capabilities" }, capsRes)
	assert.equal(capsRes.out.status, 200, "capabilities 应返回 200")
	const caps = JSON.parse(capsRes.out.body)
	assert.equal(caps.ok, true)
	assert.equal(caps.pet.present, false, "没有宠物服务时应判为不在")
	assert.equal(caps.pet.source, "none", "既无服务也无 origin 时应标记 source=none")
	assert.equal(caps.renderMode, "inline", "ADR-009：探测失败必须切到自绘兜底")

	// 4) 未知路径 → 404 JSON
	const notFound = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/nope" }, notFound)
	assert.equal(notFound.out.status, 404)
	assert.equal(JSON.parse(notFound.out.body).error, "not-found")

	// 5) 非 GET 一律拒绝（M0 没有任何写接口）
	const rejected = makeRes()
	await handler({ method: "POST", url: "/dsh-stock-pet/ping" }, rejected)
	assert.equal(rejected.out.status, 404, "M0 不接受任何写请求")

	// 6) handler 内部异常不得外抛
	let threw = false
	try {
		await handler(
			{
				method: "GET",
				url: "/dsh-stock-pet/ping",
				get headers() {
					throw new Error("boom")
				},
			},
			{ writeHead() {}, end() {} },
		)
	} catch {
		threw = true
	}
	assert.equal(threw, false, "handler 不允许把异常抛回宿主请求链")
}

// ---------- 场景二：dsh-pet 在线（petApi7340 服务在） ----------
{
	const handler = makeCtx({ petApi7340: { balance: { register() {} }, voice: { register() {} } } })
	const capsRes = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/capabilities" }, capsRes)
	const caps = JSON.parse(capsRes.out.body)
	assert.equal(caps.pet.present, true, "服务在时应判为在线")
	assert.equal(caps.pet.source, "service", "应走服务探测，不浪费 HTTP")
	assert.equal(caps.renderMode, "pet", "在线时必须把表演交给 dsh-pet，不能双画")
}

// ---------- 场景三：服务内 get 抛异常也不许炸 ----------
{
	const routes = []
	const ctx = {
		webServer: { register: (route) => (routes.push(route), () => {}) },
		get() {
			throw new Error("service registry exploded")
		},
		effect: (fn) => fn(),
	}
	apply(ctx)
	const capsRes = makeRes()
	await routes[0].handler({ method: "GET", url: "/dsh-stock-pet/capabilities" }, capsRes)
	assert.equal(capsRes.out.status, 200, "服务探测抛异常时应降级而不是 500")
	assert.equal(JSON.parse(capsRes.out.body).renderMode, "inline")
}

console.log("host-smoke OK：ping 200 / 404 / 拒写 / 不抛异常 / 无宠物→inline / 有宠物→pet / 服务异常降级")
