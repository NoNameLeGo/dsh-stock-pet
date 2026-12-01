/**
 * 真机联调（M6 / M6.5）：热门榜 + 标的搜索 + 「说一句查行情」。
 *
 * 只读，**不动账本**：
 *   · 热门榜三市场各拉一次（真出网打东财 clist，白名单内）；
 *   · 标的搜索把名字翻成 symbol（东财 suggest）；
 *   · 「查一下 XXX 的行情」走的是确定性分流 —— 会校验 `tokens: 0` 且 `/history` 总数不变。
 *
 * **故意不做**的一件事：发「买一手 NVDA」这种真下单的指令。那会动账本，
 * 而且这台机器的 AI 是开着的（会走模型）。下单链路的真机验收在 `test/live-m2.mjs`。
 *
 * 跑法（仓库根目录）：
 *   node test/live-m6.mjs
 *   DSP_BASE=http://127.0.0.1:2037 node test/live-m6.mjs
 *   端口没给就依次探 2037 / 4504 / 10839，探到 /ping 通的那个。
 */

const explicit = process.env.DSP_BASE || (process.env.DSP_PORT ? "http://127.0.0.1:" + process.env.DSP_PORT : "")
const CANDIDATES = explicit ? [explicit] : ["http://127.0.0.1:2037", "http://127.0.0.1:4504", "http://127.0.0.1:10839"]

const results = []
function check(name, ok, detail) {
	results.push({ name, ok: Boolean(ok), detail })
	return ok
}
function skip(name, detail) {
	results.push({ name, ok: "skip", detail })
}
const pct = (value) => (value === null || value === undefined ? "—" : (Number(value) >= 0 ? "+" : "") + Number(value).toFixed(2) + "%")

async function getJson(base, path) {
	const res = await fetch(base + path, { signal: AbortSignal.timeout(15000) })
	return { status: res.status, body: await res.json() }
}
async function postJson(base, path, payload) {
	const res = await fetch(base + path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload ?? {}),
		signal: AbortSignal.timeout(30000),
	})
	return { status: res.status, body: await res.json() }
}

// ---------------------------------------------------------------- 找实例
let base = null
for (const candidate of CANDIDATES) {
	try {
		const ping = await getJson(candidate, "/dsh-stock-pet/ping")
		if (ping.status === 200 && ping.body?.ok) {
			base = candidate
			console.log("实例：" + candidate + " · stage=" + ping.body.stage)
			check("探活 /ping", true, "stage=" + ping.body.stage)
			break
		}
	} catch {
		// 这个端口没起，试下一个
	}
}
if (!base) {
	console.log("✗ 没找到在跑的 DSH 实例（试过 " + CANDIDATES.join(" / ") + "）")
	console.log("  用 DSP_BASE=http://127.0.0.1:<port> 指定，端口看 DSH 窗口标题栏那条 URL")
	process.exit(1)
}

// ---------------------------------------------------------------- 一、热门榜
for (const market of ["cn", "hk", "us"]) {
	const { body } = await getJson(base, "/dsh-stock-pet/hot?market=" + market + "&limit=6")
	const items = Array.isArray(body.items) ? body.items : []
	const good = items.filter((item) => /^(us|sh|sz|hk):/.test(String(item.symbol)) && Number(item.price) > 0 && item.name)
	check("热门榜 " + market + " 有货", items.length >= 3, "items=" + items.length + " · error=" + String(body.error ?? "无"))
	check("热门榜 " + market + " 字段齐", good.length === items.length, "合格 " + good.length + "/" + items.length)
	if (items[0]) console.log("   " + market + " 第一名：" + items[0].name + " " + items[0].price + " " + pct(items[0].changePct))
}

{
	const first = await getJson(base, "/dsh-stock-pet/hot?market=cn&limit=6")
	const second = await getJson(base, "/dsh-stock-pet/hot?market=cn&limit=6")
	check("热门榜 45s 缓存", second.body.cached === true || first.body.cached === true, "第二次 cached=" + String(second.body.cached))
	const fresh = await getJson(base, "/dsh-stock-pet/hot?market=cn&limit=6&fresh=1")
	check("热门榜 fresh=1 穿透缓存", fresh.body.cached === false, "cached=" + String(fresh.body.cached))
	const odd = await getJson(base, "/dsh-stock-pet/hot?market=%E7%81%AB%E6%98%9F&limit=99")
	check("热门榜 认不出的市场回 cn", odd.body.market === "cn", "market=" + String(odd.body.market))
}

// ---------------------------------------------------------------- 二、标的搜索
for (const [query, expect] of [
	["%E8%8B%B1%E4%BC%9F%E8%BE%BE", "us:NVDA"], // 英伟达
	["600519", "sh:600519"],
	["%E8%85%BE%E8%AE%AF", "hk:00700"], // 腾讯
]) {
	const { body } = await getJson(base, "/dsh-stock-pet/lookup?q=" + query + "&limit=5")
	const top = (body.matches ?? [])[0]
	check("搜索「" + decodeURIComponent(query) + "」→ " + expect, top?.symbol === expect, "实际 " + String(top?.symbol ?? "无") + " · 候选 " + (body.matches ?? []).length)
	if (top) check("搜索「" + decodeURIComponent(query) + "」带行情", Number((body.quotes ?? [])[0]?.price) > 0, "price=" + String((body.quotes ?? [])[0]?.price))
}

// ---------------------------------------------------------------- 三、说一句查行情（零 token、不动账本）
{
	const before = await getJson(base, "/dsh-stock-pet/history?limit=1")
	const totalBefore = before.body.total

	const ask = await postJson(base, "/dsh-stock-pet/decide", { text: "查一下 英伟达 最近的行情" })
	const decision = ask.body.decision ?? {}
	check("查行情：回的是查行情", decision.strategyId === "quote-lookup", "strategyId=" + String(decision.strategyId) + " · ok=" + String(ask.body.ok))
	check("查行情：拿到真行情", decision.quote?.symbol === "us:NVDA" && Number(decision.quote?.price) > 0, "quote=" + String(decision.quote?.symbol) + " " + String(decision.quote?.price))
	check("查行情：零 token", decision.tokens === 0, "tokens=" + String(decision.tokens))
	console.log("   回话：" + String(decision.comment ?? "").slice(0, 60))

	const empty = await postJson(base, "/dsh-stock-pet/decide", { text: "查一下" })
	check("查行情：没说查哪只时会反问", String(empty.body.decision?.comment ?? "").includes("想查哪只"), "comment=" + String(empty.body.decision?.comment ?? "").slice(0, 30))

	const after = await getJson(base, "/dsh-stock-pet/history?limit=1")
	check("查行情：账本一分没动", after.body.total === totalBefore, "before=" + totalBefore + " after=" + after.body.total)

	const snap = await getJson(base, "/dsh-stock-pet/snapshot")
	check("快照下发自选上限", Number(snap.body.limits?.watchlist) >= 20, "limits.watchlist=" + String(snap.body.limits?.watchlist))
}

console.log("")
const failed = results.filter((row) => row.ok === false)
const skipped = results.filter((row) => row.ok === "skip")
for (const row of results) {
	if (row.ok === false) console.log("  ✗ " + row.name + " · " + row.detail)
	if (row.ok === "skip") console.log("  ~ " + row.name + " · " + row.detail)
}
console.log("")
console.log("检查项 " + results.length + " · 失败 " + failed.length + " · 跳过 " + skipped.length)
if (failed.length) {
	console.log("❌ live-m6 有失败项")
	process.exit(1)
}
console.log("✅ live-m6：热门榜 + 搜索 + 查行情（真机、只读）全绿")
