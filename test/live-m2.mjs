/**
 * 真机联调（M2）：对着**正在运行的 DSH** 跑一遍撮合 / 账本 / 出入金的手动链路。
 *
 * 和 host-smoke 的分工：host-smoke 用假 ctx + 假行情，验「代码逻辑」；
 * 这个脚本打真实进程的 HTTP 路由，验「装进 profile 之后真的是这套代码在跑」
 * （最容易踩的坑是 profile 里还是旧副本 —— 见 docs/11-dev-loop.md）。
 *
 * 跑法（在仓库根目录）：
 *   node test/live-m2.mjs                  # 体检 + 一轮买/拒/出入金，账本保留（面板能看到结果）
 *   node test/live-m2.mjs --clean          # 跑完重置回本金，不留痕
 *   DSP_BASE=http://127.0.0.1:1761 node test/live-m2.mjs
 *
 * 会改账本：买 10 股 NVDA、入金 5 万（都是虚拟数字）。要干净就从 --clean 开始。
 * 只打本机回环，不出网。
 */

const base = (process.env.DSP_BASE || "http://127.0.0.1:" + (process.env.DSP_PORT || 1761)).replace(/\/+$/, "")
const clean = process.argv.slice(2).includes("--clean")

const results = []
function check(name, ok, detail) {
	results.push({ name, ok, detail })
	return ok
}

async function call(method, route, body) {
	const response = await fetch(base + "/dsh-stock-pet" + route, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	const text = await response.text()
	let json = null
	try {
		json = JSON.parse(text)
	} catch {
		/* 非 JSON 就把原文当 detail */
	}
	return { status: response.status, json, text }
}

const money = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "—")

console.log("目标:", base)
console.log("")

// ── 0) 探活：先确认这个进程跑的是哪一版代码 ────────────────────────────────
const ping = await call("GET", "/ping")
if (!ping.json || !ping.json.ok) {
	console.log("✗ 打不到插件路由：", ping.status, ping.text.slice(0, 200))
	console.log("  排查：DSH 是否在跑 / 端口对不对（DSP_BASE）/ 插件是否被禁用（include:dsh-stock-pet）")
	process.exit(1)
}
check("ping 通", true, "pid=" + ping.json.pid + " node=" + ping.json.node + " stage=" + ping.json.stage)
// 认得的阶段：M2 账本 / M3 决策。M1-market 说明 profile 里跑的还是旧代码（docs/11 §四）
const KNOWN_STAGES = ["0.1.1", "0.1.0", "M5-polish", "M4-command", "M4-rebalance", "M4-trigger", "M3.5-llm", "M3-decide", "M2-ledger"]
check(
	"stage 不是旧代码",
	KNOWN_STAGES.includes(ping.json.stage),
	"实际 " + ping.json.stage + (KNOWN_STAGES.includes(ping.json.stage) ? "" : " → 关掉再打开 include:dsh-stock-pet 重载（docs/11）"),
)

const session = await call("GET", "/session")
if (check("/session", session.json?.ok === true, ["us", "cn", "hk"].map((key) => key + "=" + (session.json?.markets?.[key]?.label ?? "?")).join(" · "))) {
	// 时段只做记录：M2 不拦未开市的委托（docs/10 §五）
}

// ── 1) 起始账户 ────────────────────────────────────────────────────────────
const before = await call("GET", "/portfolio")
check("/portfolio 可读", before.json?.ok === true, "nav=" + money(before.json?.account?.nav) + " cash=" + money(before.json?.account?.cash) + " 持仓 " + (before.json?.account?.positions?.length ?? 0) + " 只")
const navBefore = Number(before.json?.account?.nav)

// 单只仓位上限 30%（默认本金 20 万 → 6 万），买 10 股 NVDA 远低于上限；换汇由 ADR-014 自动处理
// ── 2) 买 10 股 NVDA ───────────────────────────────────────────────────────
const order = await call("POST", "/order", { symbol: "us:NVDA", side: "buy", qty: 10, reason: "live-m2 验收" })
if (order.json?.ok === true) {
	check("买入成交", true, order.json.fill.symbol + " " + order.json.fill.qty + " @ " + money(order.json.fill.price) + " " + order.json.fill.currency + " 费用 " + money(order.json.fill.fee?.total) + " 滑点 " + money(order.json.fill.slipPct) + "%")
} else {
	check("买入成交", false, "被拒 " + (order.json?.reject?.code ?? order.status) + " " + (order.json?.reject?.message ?? JSON.stringify(order.json ?? order.text).slice(0, 120)))
}

// ── 3) 组合里持仓 / 现金 / 净值对得上 ──────────────────────────────────────
const afterBuy = await call("GET", "/portfolio")
const account = afterBuy.json?.account ?? {}
const nvda = (account.positions ?? []).find((row) => row.symbol === "us:NVDA")
check("持仓混进组合", Boolean(nvda) && nvda.qty >= 10, nvda ? "qty=" + nvda.qty + " 均价=" + money(nvda.avgCost) + " 市值(本位)=" + money(nvda.marketValueBase) : "组合里没有 us:NVDA")
check("现金减少", Number(account.cash) < Number(before.json?.account?.cash), money(before.json?.account?.cash) + " → " + money(account.cash))
check("净值仍对得上", Math.abs(Number(account.nav) - (Number(account.cash) + Number(account.marketValue))) < 1, "cash+市值=" + money(Number(account.cash) + Number(account.marketValue)) + " nav=" + money(account.nav))

// ── 4) 入金 5 万：净值涨、收益率不跳 ──────────────────────────────────────
const deposit = await call("POST", "/cash", { type: "deposit", amount: 50000, ccy: "CNY", note: "live-m2 验收" })
check("入金 5 万", deposit.json?.ok === true, "record=" + (deposit.json?.record?.seq ?? "?") + " 现值=" + money(deposit.json?.account?.nav))
const pnlPctBefore = Number(account.pnlPct)
const pnlPctAfter = Number(deposit.json?.account?.pnlPct)
check("入金不吃收益率", Number.isFinite(pnlPctBefore) && Number.isFinite(pnlPctAfter) && Math.abs(pnlPctAfter - pnlPctBefore) < 0.5, money(pnlPctBefore) + "% → " + money(pnlPctAfter) + "%")
check("净值涨了入金那么多", Math.abs(Number(deposit.json?.account?.nav) - (navBefore + 50000)) < 50, money(navBefore) + " + 50000 ≈ " + money(deposit.json?.account?.nav))

// ── 5) 流水两条 + 哈希链自校验 ────────────────────────────────────────────
const history = await call("GET", "/history?limit=50")
check("流水有成交", (history.json?.trades?.length ?? 0) >= 1, "trades=" + (history.json?.trades?.length ?? 0) + " cashflows=" + (history.json?.cashflows?.length ?? 0) + " total=" + (history.json?.total ?? 0))
const verify = await call("GET", "/verify")
check("哈希链自校验", verify.json?.chain?.ok === true, "checked=" + verify.json?.chain?.checked + (verify.json?.chain?.ok === false ? " brokenAt=" + verify.json.chain.brokenAt : ""))

// ── 6) A 股 1 股必须被拒（lot-size）──────────────────────────────────────
const lotOrder = await call("POST", "/order", { symbol: "sh:600519", side: "buy", qty: 1 })
check("A 股 1 股被拒", lotOrder.json?.ok === false && lotOrder.json?.reject?.code === "lot-size", lotOrder.json?.reject?.code ?? "没被拒：" + JSON.stringify(lotOrder.json).slice(0, 120))

// ── 7) 出金超额必须被拒（insufficient-cash）──────────────────────────────
const withdraw = await call("POST", "/cash", { type: "withdraw", amount: 1e9, ccy: "CNY" })
check("超额出金被拒", withdraw.json?.ok === false && withdraw.json?.reject?.code === "insufficient-cash", withdraw.json?.reject?.code ?? "没被拒")

// ── 8) 重置必须带 confirm ────────────────────────────────────────────────
const bare = await call("POST", "/reset", {})
check("重置要 confirm", bare.status === 400 && bare.json?.error === "need-confirm", "status=" + bare.status + " error=" + bare.json?.error)

// ── 收尾：--clean 才把账本重置回本金 ─────────────────────────────────────
const cleaned = clean ? await call("POST", "/reset", { confirm: true }) : null
if (cleaned) check("已重置回本金", cleaned.json?.ok === true, "nav=" + money(cleaned.json?.account?.nav))

// ── M3 决策：只验「不动账本」的两条路径，跑完不污染持仓 ──────────────────
if (ping.json.stage !== "M2-ledger") {
	// M3 起的所有检查都挂在这一段（M1/M2 的老实例没有这些路由）
	const decide = await call("GET", "/decide")
	check("策略表 7 个", (decide.json?.strategies?.length ?? 0) === 7, (decide.json?.strategies ?? []).map((row) => row.label).join(" / "))


	const dryRun = await call("POST", "/decide", { strategy: "allin", dryRun: true })
	check("dryRun 不下单", dryRun.json?.ok === true && dryRun.json?.dryRun === true && (dryRun.json?.decision?.accepted?.length ?? 0) === 0, "会买：" + (dryRun.json?.decision?.intents ?? []).map((row) => row.symbol + " " + money(row.notional)).join(" / "))

	// M4 收尾的两个卖出型策略：dryRun 走一遍，证明路由认这两档且不会动账本
	const rebalDry = await call("POST", "/decide", { strategy: "rebalance", dryRun: true })
	check(
		"再平衡 dryRun 不下单",
		rebalDry.json?.ok === true && rebalDry.json?.dryRun === true && (rebalDry.json?.decision?.accepted?.length ?? 0) === 0,
		(rebalDry.json?.decision?.intents ?? []).map((row) => row.symbol + " " + row.side).join(" / ") || "这轮不用动",
	)
	const tierDry = await call("POST", "/decide", { strategy: "tiered", dryRun: true })
	check("分批止盈 dryRun 不下单", tierDry.json?.ok === true && tierDry.json?.dryRun === true, tierDry.json?.decision?.comment ?? "")

	// 躺平：零委托、零 token，最安全的一轮真实决策（会写一条 decisions 记录）
	const idle = await call("POST", "/decide", { strategy: "idle" })
	check("躺平不成交", idle.json?.ok === true && idle.json?.decision?.strategyId === "idle" && (idle.json?.decision?.accepted?.length ?? 0) === 0, "comment: " + (idle.json?.decision?.comment ?? ""))
	check("决策零 token", (idle.json?.decision?.tokensUsed ?? 1) === 0, "tokensUsed=" + (idle.json?.decision?.tokensUsed ?? "?"))

	const verifyAfter = await call("GET", "/verify")
	check("决策后链仍完整", verifyAfter.json?.chain?.ok === true, "checked=" + verifyAfter.json?.chain?.checked)

	// ── M3.5：三种 AI 决策方式的目录与红线（都不发请求、不花钱）──────────────
	const llm = await call("GET", "/llm")
	const modes = llm.json?.modes ?? []
	check("决策方式 4 档", modes.length === 4 && modes[0]?.id === "off", modes.map((row) => row.id).join(" / "))
	check("默认不启用", ["off", "session", "provider", "custom"].includes(llm.json?.mode), "当前 " + llm.json?.mode)
	const providers = llm.json?.options?.providers ?? []
	check("DSH 模型分组可读", llm.json?.options?.available === true, providers.length + " 组：" + providers.slice(0, 4).map((row) => row.id).join(", "))
	check("会话模型可读", Boolean(llm.json?.session?.model), (llm.json?.session?.provider ?? "?") + "/" + (llm.json?.session?.model ?? "?"))
	check("不回传 API key", llm.json?.hasApiKey !== undefined && !("llmApiKey" in (llm.json ?? {})), "只回 hasApiKey=" + String(llm.json?.hasApiKey))

	// 配置与快照里也不许出现真 key（页面 JS 能读到，本机也不行）
	const config = await call("GET", "/config")
	const snapKey = await call("GET", "/snapshot")
	check(
		"配置/快照抹掉 key",
		(config.json?.config?.llmApiKey ?? "") === "" && (snapKey.json?.config?.llmApiKey ?? "") === "",
		"hasApiKey=" + String(config.json?.config?.hasApiKey),
	)

	// ── M4：触发层（只读检查，不改用户的触发配置）──────────────────────────
	const trigger = decide.json?.trigger ?? {}
	check("触发方式 4 档", (trigger.list?.length ?? 0) === 4, (trigger.list ?? []).map((row) => row.id).join(" / "))
	check("触发状态可读", typeof trigger.last?.reason === "string", "当前 " + trigger.id + " → " + (trigger.last?.reason ?? "?"))
	check("自动模型授权默认关", trigger.autoLlmAck === false, "autoLlmAck=" + String(trigger.autoLlmAck))
}

console.log("")
for (const row of results) console.log((row.ok ? "✓" : "✗") + " " + row.name.padEnd(20, " ") + " " + (row.detail ?? ""))
const failed = results.filter((row) => !row.ok)
console.log("")
console.log(failed.length ? "✗ 有 " + failed.length + " 项没过" : "✓ 全部 " + results.length + " 项通过")
// 用 exitCode 而不是 process.exit：体内还挂着 fetch 的 keep-alive socket，
// 直接 exit 会在 Windows 上撞 libuv 断言（uv_handle.c:76），看着像脚本自己崩了。
process.exitCode = failed.length ? 1 : 0
