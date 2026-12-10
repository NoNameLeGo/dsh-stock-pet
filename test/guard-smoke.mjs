/**
 * 请求闸门冒烟（docs/23）：不需要 DSH、不出网，纯函数判定。
 *
 * 跑法：node test/guard-smoke.mjs
 *
 * 这一段的由来：awesome-dsh-plugin#22049 合入后，列表维护者指出「注册了 webServer
 * 路由且未接入 DSH 宿主准入层」——宿主 0.2.2 及更早版本上第三方路由没有任何来源检查，
 * 同机浏览器里随便哪个网页都能打我们的写接口。闸门就是补这一层。
 */
import assert from "node:assert/strict"

const { makeRequestGuard, normalizeAuthority, hostNameOf, isLoopbackName } = await import("../lib/guard.js")

// ---------- 归一化 ----------
assert.equal(normalizeAuthority("HTTP://127.0.0.1:11951/"), "127.0.0.1:11951", "Origin 要取 host")
assert.equal(normalizeAuthority("  LocalHost:3000  "), "localhost:3000", "大小写与空白要吃掉")
assert.equal(normalizeAuthority("not a url"), "not a url", "认不动的原样返回（随后会被拒）")
assert.equal(hostNameOf("127.0.0.1:11951"), "127.0.0.1", "要去端口")
assert.equal(hostNameOf("[::1]:11951"), "::1", "IPv6 要去方括号")
assert.equal(hostNameOf("localhost"), "localhost")
assert.equal(isLoopbackName("127.0.0.1"), true)
assert.equal(isLoopbackName("127.1.2.3"), true, "整个 127/8 都是环回")
assert.equal(isLoopbackName("::1"), true)
assert.equal(isLoopbackName("localhost"), true)
assert.equal(isLoopbackName("10.0.0.2"), false, "局域网地址不是环回")
assert.equal(isLoopbackName("evil.example"), false)

// ---------- 闸门判定 ----------
const served = "http://127.0.0.1:11951"
const guard = makeRequestGuard({ origin: () => served })

function req(headers) {
	return { method: "GET", url: "/dsh-stock-pet/ping", headers }
}

// 1) 同源 GET：放行
assert.equal(guard(req({ host: "127.0.0.1:11951" })), null, "同源 GET 要放行")
assert.equal(guard(req({ host: "localhost:11951" })), null, "localhost 也算环回")
assert.equal(guard(req({ host: "127.0.0.1:11951", origin: served })), null, "Origin 与 Host 一致要放行")
assert.equal(guard(req({ host: "127.0.0.1:11951", "sec-fetch-site": "same-origin" })), null)

// 2) 跨源写请求：拒（浏览器在 POST 上必带 Origin）
const crossSite = guard(req({ host: "127.0.0.1:11951", origin: "https://evil.example" }))
assert.deepEqual(crossSite, { status: 403, reason: "origin-mismatch" }, "跨源 POST 必须拒")
assert.deepEqual(
	guard(req({ host: "127.0.0.1:11951", origin: "http://127.0.0.1:8080" })),
	{ status: 403, reason: "origin-mismatch" },
	"本机另一个端口的页面同样是跨源",
)

// 3) DNS rebinding：Host 是外部域名，Origin 与 Host 一致也没用
assert.deepEqual(
	guard(req({ host: "evil.example:11951", origin: "http://evil.example:11951" })),
	{ status: 403, reason: "host-not-allowed" },
	"rebinding 必须被 Host 白名单挡住",
)

// 4) 没带 Origin 的跨站 GET：靠 Sec-Fetch-Site 拦
assert.deepEqual(
	guard(req({ host: "127.0.0.1:11951", "sec-fetch-site": "cross-site" })),
	{ status: 403, reason: "cross-site-request" },
)

// 5) 宿主已经准入（0.2.3+ 的 auth: 'required' 给了 peer）：不再重复判来源
assert.equal(guard(req({ host: "evil.example:11951" }), { principal: "owner" }), null, "宿主准入过的不再拦")

// 6) 桌面端 file:// 页面：Origin 是字符串 "null"
assert.equal(guard(req({ host: "127.0.0.1:11951", origin: "null" })), null, "file:// 页面放行")

// 7) 没有头对象（进程内调用 / 离线测试的假 req）不判
assert.equal(guard({ method: "GET", url: "/" }), null)
assert.equal(guard(req({})), null, "没有 Host 头不是浏览器请求")

// 8) 宿主 origin 换了（比如绑到局域网地址）：该 authority 也要放行
const lanGuard = makeRequestGuard({ origin: () => "http://192.168.1.5:11951" })
assert.equal(lanGuard(req({ host: "192.168.1.5:11951", origin: "http://192.168.1.5:11951" })), null, "宿主自己绑的地址要放行")
assert.deepEqual(lanGuard(req({ host: "127.0.0.1:11951", origin: "https://evil.example" })), { status: 403, reason: "origin-mismatch" })

// 9) getOrigin() 在端口绑定前会抛：闸门不许被它带崩，环回照放、rebinding 照拦
const earlyGuard = makeRequestGuard({
	origin: () => {
		throw new Error("webserver: origin read before the listener bound a port")
	},
})
assert.equal(earlyGuard(req({ host: "127.0.0.1:11951" })), null, "取不到 origin 时环回仍放行")
assert.deepEqual(earlyGuard(req({ host: "evil.example:11951", origin: "http://evil.example:11951" })), { status: 403, reason: "host-not-allowed" })

// 10) 反向代理 / hosts 别名：显式信任的 authority 放行
const proxyGuard = makeRequestGuard({ origin: () => served, trustedHosts: ["dsh.internal:11951"] })
assert.equal(proxyGuard(req({ host: "dsh.internal:11951", origin: "http://dsh.internal:11951" })), null, "显式信任要放行")
assert.deepEqual(proxyGuard(req({ host: "other.internal:11951" })), { status: 403, reason: "host-not-allowed" }, "没信任的别名仍拒")

console.log("guard-smoke: 全部通过（归一化 / 同源 / 跨源 / rebinding / 宿主准入 / 代理白名单）")
