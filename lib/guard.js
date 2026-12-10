/**
 * lib/guard.js —— 路由闸门（Host / Origin 栅栏，纯函数，离线可测）
 *
 * 为什么需要它：DSH 的 webServer 路由准入（`register({ auth })`，默认 `required`）
 * 是 **0.2.3 才落地**的。宿主 0.2.2 及更早版本上，第三方插件注册的路由没有任何
 * 凭据 / 来源检查 —— 同机浏览器里打开的任意网页都能直接打到
 * `/dsh-stock-pet/*`（下单、出入金、改配置全是写操作）。
 * 这是 awesome-dsh-plugin#22049 合入后维护者补的审查意见，见 docs/23。
 *
 * 这里补一道与 DSH connection 同形状的栅栏（纯函数、不读盘、不出网）：
 *
 *   1. **Host 白名单**：必须是环回地址、宿主自己的 origin，或用户显式信任的
 *      authority。挡住 DNS rebinding —— `evil.com` 解析到 127.0.0.1 时
 *      Host 头仍然是 `evil.com`，Origin 与 Host 一致也没用。
 *   2. **Origin 必须与 Host 完全一致**：浏览器在跨源请求与所有 POST 上必带
 *      Origin，这条挡住「任意网页 fetch 我们的写接口」。
 *   3. **Sec-Fetch-Site: cross-site 直接拒**：没带 Origin 的 GET 也拦得住。
 *
 * 宿主 0.2.3+ 会先把请求过一遍自己的准入（`auth: 'required'` 是默认值），
 * 那时这道栅栏只是第二层；2.2 及更早版本上它是唯一一层。
 *
 * ⚠️ 缺陷模式：闸门只做「来源」判断，不认证身份 —— 页面里同源的另一段脚本
 * 仍然能调；那种情况只有宿主准入（Owner Peer）能区分。所以两件事都要有。
 */

/** 环回主机名（`localhost`、IPv6 环回及其 IPv4 映射写法）。 */
const LOOPBACK_EXACT = new Set(["localhost", "::1", "::ffff:127.0.0.1"])

/**
 * 把 `Origin`（带 scheme 的 URL）或 `Host`（裸 authority）归一成
 * `host:port` 形式的小写 authority。认不动就返回空串。
 *
 * @param {unknown} value 头值
 * @returns {string} 归一后的 authority（可能是空串）
 */
export function normalizeAuthority(value) {
	const text = String(value ?? "").trim().toLowerCase()
	if (!text) return ""
	let authority = text
	const schemeAt = text.indexOf("://")
	if (schemeAt >= 0) {
		try {
			authority = new URL(text).host
		} catch {
			return ""
		}
	}
	return authority.replace(/\/+$/, "")
}

/**
 * 从 authority 里取主机名：去掉端口与 IPv6 方括号。
 *
 * @param {unknown} authority 归一后的 authority
 * @returns {string} 主机名（小写）
 */
export function hostNameOf(authority) {
	const text = String(authority ?? "").trim().toLowerCase()
	if (!text) return ""
	if (text.startsWith("[")) {
		const end = text.indexOf("]")
		return end < 0 ? text.slice(1) : text.slice(1, end)
	}
	const colon = text.lastIndexOf(":")
	if (colon < 0) return text
	// 冒号多于一个又没有方括号 —— 不是合法的 authority，原样返回（会被拒）
	if (text.indexOf(":") !== colon) return text
	return text.slice(0, colon)
}

/**
 * 是不是环回地址：`localhost`、`::1`，或 127.0.0.0/8。
 *
 * @param {unknown} name 主机名
 * @returns {boolean} 环回为 true
 */
export function isLoopbackName(name) {
	const host = String(name ?? "").trim().toLowerCase()
	if (!host) return false
	if (LOOPBACK_EXACT.has(host)) return true
	return /^127(\.\d{1,3}){3}$/.test(host)
}

/**
 * 造一个请求闸门。
 *
 * @param {object} [options] 选项
 * @param {string | (() => string | undefined)} [options.origin] 宿主自己的 origin
 *   （传函数是为了兼容 `getOrigin()` 在端口绑定前会抛的宿主行为）
 * @param {string[]} [options.trustedHosts] 额外信任的 authority（反向代理 / hosts 别名）
 * @returns {(req: any, peer?: any) => null | { status: number, reason: string }} 判定函数：
 *   放行回 `null`，拒绝回 `{ status, reason }`
 */
export function makeRequestGuard(options = {}) {
	const originOf = typeof options.origin === "function" ? options.origin : () => options.origin
	const trusted = (options.trustedHosts ?? []).map(normalizeAuthority).filter(Boolean)

	/** 当前允许的完整 authority 集合（每次现算：端口要等宿主绑完才知道）。 */
	function allowedAuthorities() {
		const allowed = new Set(trusted)
		let served = ""
		try {
			served = normalizeAuthority(originOf() ?? "")
		} catch {
			served = ""
		}
		if (served) allowed.add(served)
		return allowed
	}

	return function guard(req, peer) {
		// 宿主已经准入并给了身份（0.2.3+ 的 `auth: 'required'`）——来源问题已由宿主判过
		if (peer) return null
		const headers = req?.headers
		// 没有头对象（进程内调用、离线测试的假 req）不判：真 HTTP 请求一定有 host
		if (!headers || typeof headers !== "object") return null
		const host = normalizeAuthority(headers.host)
		if (!host) return null
		// 1. DNS rebinding：Host 必须是环回 / 宿主 origin / 显式信任
		if (!isLoopbackName(hostNameOf(host)) && !allowedAuthorities().has(host)) {
			return { status: 403, reason: "host-not-allowed" }
		}
		// 2. 跨站请求（浏览器自己标的，最省事的一条）
		const site = String(headers["sec-fetch-site"] ?? "").trim().toLowerCase()
		if (site === "cross-site") return { status: 403, reason: "cross-site-request" }
		// 3. Origin 与 Host 必须一致。`null` 是桌面端 file:// 页面，放行（它带不了凭据也带不了别的源）
		const rawOrigin = headers.origin
		if (typeof rawOrigin === "string") {
			const origin = rawOrigin.trim().toLowerCase()
			if (origin && origin !== "null" && normalizeAuthority(origin) !== host) {
				return { status: 403, reason: "origin-mismatch" }
			}
		}
		return null
	}
}
