/**
 * 宿主半侧冒烟测试：不需要 DSH，用假 ctx 把 apply 跑一遍，断言路由行为。
 * 跑法：node test/host-smoke.mjs
 */
import assert from "node:assert/strict"
import { apply, inject, name } from "../lib/index.js"

const routes = []
const disposers = []
const ctx = {
	webServer: {
		register(route) {
			routes.push(route)
			return () => routes.splice(routes.indexOf(route), 1)
		},
	},
	effect(fn, label) {
		const disposer = fn()
		disposers.push({ label, disposer })
		return disposer
	},
}

assert.equal(name, "dsh-stock-pet", "插件名必须等于 cordis.patch.yml 的 insert id")
assert.deepEqual(inject, ["webServer"], "M0 只注入 webServer")

apply(ctx)

assert.equal(routes.length, 1, "应当注册且仅注册一条路由")
assert.equal(routes[0].kind, "prefix", "路由类型应为 prefix")
assert.equal(routes[0].path, "/dsh-stock-pet", "路由前缀不对")
assert.equal(typeof routes[0].handler, "function", "handler 应为函数")
assert.equal(disposers.length, 1, "路由 disposer 必须挂到 ctx.effect 上")
assert.equal(typeof disposers[0].disposer, "function", "disposer 应可调用")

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

const handler = routes[0].handler

// 1) 探活路由
{
	const res = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/ping" }, res)
	const out = res.out
	assert.equal(out.status, 200, "ping 应返回 200")
	assert.match(out.headers["content-type"], /application\/json/, "ping 应返回 JSON")
	const body = JSON.parse(out.body)
	assert.equal(body.ok, true)
	assert.equal(body.plugin, "dsh-stock-pet")
	assert.equal(body.stage, "M0-skeleton")
	assert.equal(typeof body.version, "string")
	assert.equal(body.disclaimer, "纯娱乐模拟盘 · 无真实交易功能", "探测响应必须带纯娱乐定位")
}

// 2) query string 不应影响路由匹配
{
	const res = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/ping?cacheBust=1" }, res)
	assert.equal(res.out.status, 200, "带 query 的 ping 仍应命中")
	assert.equal(JSON.parse(res.out.body).ok, true)
}

// 3) 未知路径 → 404 JSON（不是 HTML）
{
	const res = makeRes()
	await handler({ method: "GET", url: "/dsh-stock-pet/nope" }, res)
	assert.equal(res.out.status, 404)
	assert.equal(JSON.parse(res.out.body).error, "not-found")
}

// 4) 非 GET 的 ping → 404（M0 不做写接口）
{
	const res = makeRes()
	await handler({ method: "POST", url: "/dsh-stock-pet/ping" }, res)
	assert.equal(res.out.status, 404, "M0 不接受任何写请求")
}

// 5) handler 内部异常不得外抛
{
	let threw = false
	try {
		await handler({
			method: "GET",
			url: "/dsh-stock-pet/ping",
			get headers() {
				throw new Error("boom")
			},
		}, { writeHead() {}, end() {} })
	} catch {
		threw = true
	}
	assert.equal(threw, false, "handler 不允许把异常抛回宿主请求链")
}

console.log("host-smoke OK：1 路由 / ping 200 / 404 / 拒写 / 不抛异常")
