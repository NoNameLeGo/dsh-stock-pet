/**
 * 宿主半侧冒烟测试（M1）：不需要 DSH，用假 ctx 把 apply 跑一遍。
 *
 * 原则：**绝不出网**。所有行情请求都由 globalThis.fetch 替身接住，
 * 顺便验证「源挂了也不空白」的降级行为。
 *
 * 跑法：node test/host-smoke.mjs
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// 配置会落到 $DSH_HOME/dsh-stock-pet/，先在临时目录里跑，别碰用户真实配置
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-stock-pet-test-"))
process.env.DSH_HOME = tmpHome

const { apply, inject, name, STAGE, DISCLAIMER } = await import("../lib/index.js")
const { configPath, statePath } = await import("../lib/paths.js")
const { MAX_WATCHLIST } = await import("../lib/config.js")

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

/** 最小 req 替身：可选地吐一段请求体（模拟 POST）。 */
function makeReq(method, url, body, headers) {
	const handlers = {}
	const req = {
		method,
		url,
		// 只有「来源闸门」用例会传：真 HTTP 请求一定带 host 头，离线假 req 默认不带
		headers,
		on(event, callback) {
			;(handlers[event] ??= []).push(callback)
			return req
		},
	}
	setImmediate(() => {
		if (body !== undefined) for (const callback of handlers.data ?? []) callback(Buffer.from(body))
		for (const callback of handlers.end ?? []) callback()
	})
	return req
}

/** 建一个假 cordis ctx：webServer.register 收集路由，get 提供可选服务。 */
function makeCtx(services = {}) {
	const routes = []
	const disposers = []
	// 假定时器：把触发层的回调存下来，测试里手动打拍子（真等 30 秒不现实）
	const intervals = []
	const ctx = {
		webServer: {
			register(route) {
				routes.push(route)
				return () => routes.splice(routes.indexOf(route), 1)
			},
		},
		interval(callback, delay) {
			intervals.push({ callback, delay })
			return () => intervals.splice(intervals.indexOf(callback), 1)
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
	assert.equal(routes[0].auth, "required", "路由要显式声明宿主准入策略（docs/23）")
	assert.equal(disposers.length, 4, "路由 / 触发层 / 宠物播报 / 宠物菜单 都要挂到 ctx.effect 上")
	const handler = routes[0].handler
	// 测试可以直接打一拍触发层，不用真等 30 秒
	handler.tickTrigger = async () => {
		const entry = intervals[0]
		if (!entry) return null
		await entry.callback()
		return entry
	}
	return handler
}

/** 假 Response：只实现 fetchJson / fetchText 用得到的那几样。 */
function fakeResponse(text) {
	const bytes = Buffer.from(text, "utf8")
	return {
		ok: true,
		status: 200,
		async arrayBuffer() {
			// 拷一份 ArrayBuffer，避免 Buffer 池共享
			return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
		},
	}
}

/** 已知标的的假行情表（值取自 2026-11-27 真机抓取）。 */
const FAKE_ROWS = {
	"105.NVDA": { f13: 105, f12: "NVDA", f14: "英伟达", f2: 150.49, f18: 149.3, f1: 3 },
	"105.AAPL": { f13: 105, f12: "AAPL", f14: "苹果", f2: 358.54, f18: 355.58, f1: 3 },
	"105.TSLA": { f13: 105, f12: "TSLA", f14: "特斯拉", f2: 400, f18: 380.14, f1: 3 },
	"1.600519": { f13: 1, f12: "600519", f14: "贵州茅台", f2: 1472.36, f18: 1469, f1: 2 },
	"0.000001": { f13: 0, f12: "000001", f14: "平安银行", f2: 12.23, f18: 12.45, f1: 2 },
	"116.00700": { f13: 116, f12: "00700", f14: "腾讯控股", f2: 352, f18: 341, f1: 3 },
}

/** 正常源：按 secids 回东财 JSON。 */
function fetchAllOk() {
	return async (url) => {
		const text = String(url)
		if (!text.includes("push2.eastmoney.com")) throw new Error("unexpected url: " + text)
		const secids = new URL(text).searchParams.get("secids")?.split(",") ?? []
		const diff = secids.map((secid) => FAKE_ROWS[secid]).filter(Boolean)
		return fakeResponse(JSON.stringify({ rc: 0, data: { total: diff.length, diff } }))
	}
}

/** 东财挂、只留腾讯可用：验证降级链真的会换源（腾讯内容是 ASCII，省掉 GBK 讨论）。 */
function fetchEastmoneyDown() {
	return async (url) => {
		const text = String(url)
		if (text.includes("push2.eastmoney.com")) throw new Error("eastmoney down")
		if (text.includes("qt.gtimg.cn")) {
			return fakeResponse('v_usNVDA="200~NVIDIA~NVDA.OQ~150.49~149.30~151.90~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~2026-11-27 13:00:01~1.19~0.80~151.98~145.39~USD~0";')
		}
		throw new Error("all sources down")
	}
}

const originalFetch = globalThis.fetch

// ---------- 场景一：没装 dsh-pet，配置为空，源正常 ----------
{
	globalThis.fetch = fetchAllOk()
	const handler = makeCtx()

	// 1) 探活
	const pingRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/ping"), pingRes)
	assert.equal(pingRes.out.status, 200, "ping 应返回 200")
	assert.match(pingRes.out.headers["content-type"], /application\/json/, "ping 应返回 JSON")
	const ping = JSON.parse(pingRes.out.body)
	assert.equal(ping.ok, true)
	assert.equal(ping.plugin, "dsh-stock-pet")
	assert.equal(ping.stage, STAGE)
	assert.equal(ping.disclaimer, "纯娱乐模拟盘 · 无真实交易功能", "探测响应必须带纯娱乐定位")
	assert.deepEqual(ping.feed.sources, ["eastmoney", "tencent", "sina"], "自检要能看到降级链顺序")

	// 1b) 来源闸门（docs/23）：跨源写请求与 DNS rebinding 必须被拒
	const crossRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ quoteRefreshSec: 10 }), { host: "127.0.0.1:11951", origin: "https://evil.example" }), crossRes)
	assert.equal(crossRes.out.status, 403, "跨源写请求必须 403")
	assert.equal(JSON.parse(crossRes.out.body).error, "origin-mismatch")

	const rebindRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/ping", undefined, { host: "evil.example:11951", origin: "http://evil.example:11951" }), rebindRes)
	assert.equal(rebindRes.out.status, 403, "DNS rebinding 必须 403")
	assert.equal(JSON.parse(rebindRes.out.body).error, "host-not-allowed")

	const sameRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/ping", undefined, { host: "127.0.0.1:11951", "sec-fetch-site": "same-origin" }), sameRes)
	assert.equal(sameRes.out.status, 200, "同源请求必须照常放行")

	// 2) query string 不影响匹配
	const queryRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/ping?cacheBust=1"), queryRes)
	assert.equal(queryRes.out.status, 200, "带 query 的 ping 仍应命中")

	// 3) 能力探测：没有宠物服务、也没有 web origin → 判为 inline
	const capsRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/capabilities"), capsRes)
	const caps = JSON.parse(capsRes.out.body)
	assert.equal(caps.pet.present, false)
	assert.equal(caps.renderMode, "inline", "ADR-009：探测失败必须切到自绘兜底")

	// 4) 配置：默认值 + 首次运行不写盘
	const configRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/config"), configRes)
	assert.equal(configRes.out.status, 200)
	const firstConfig = JSON.parse(configRes.out.body)
	assert.equal(firstConfig.existed, false, "首次运行不应有配置文件")
	assert.equal(firstConfig.config.watchlist.length, 6, "默认 6 只自选")
	assert.equal(firstConfig.config.initialCash, 200000, "默认本金 20 万（ADR-005）")
	assert.equal(firstConfig.config.showDisclaimer, true, "免责声明默认开")
	// M1.5 显示形态：默认仍是 dock（输入框上方），侧栏宽度与常驻开关要有默认值
	assert.equal(firstConfig.config.tickerPlacement, "bottom", "行情条默认贴界面最底端（状态栏下面）")
	assert.equal(firstConfig.config.sidePanelWidth, 280, "右侧面板默认宽度 280")
	assert.equal(firstConfig.config.sidePanelPinned, true, "右侧面板默认常驻展开")
	assert.equal(fs.existsSync(configPath()), false, "只读配置不允许写盘")

	// 5) 行情：默认自选 6 只，全部来自东财
	const quotesRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/quotes"), quotesRes)
	assert.equal(quotesRes.out.status, 200)
	const quotes = JSON.parse(quotesRes.out.body)
	assert.equal(quotes.ok, true)
	assert.equal(quotes.quotes.length, 6, "请求几只就回几只")
	assert.equal(quotes.quotes.every((quote) => quote.price !== null), true, "源正常时不应有占位")
	assert.equal(quotes.quotes[0].source, "eastmoney")
	assert.equal(quotes.disclaimer, DISCLAIMER)

	// 6) 指定 symbols + 非法代码
	const subsetRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/quotes?symbols=us:NVDA,600519,bad!!"), subsetRes)
	const subset = JSON.parse(subsetRes.out.body)
	assert.equal(subset.quotes.length, 2, "非法代码应被剔除")
	assert.deepEqual(subset.quotes.map((quote) => quote.symbol), ["us:NVDA", "sh:600519"])
	assert.equal(subset.rejected.length, 1)
	assert.equal(subset.rejected[0].input, "bad!!")

	// 7) snapshot 一次拿全：配置 + 时段 + 行情
	const snapshotRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/snapshot"), snapshotRes)
	const snapshot = JSON.parse(snapshotRes.out.body)
	assert.equal(snapshot.ok, true)
	assert.equal(typeof snapshot.markets.us.open, "boolean", "snapshot 必须带开闭市状态")
	assert.equal(snapshot.config.watchlist.length, 6)
	assert.equal(snapshot.quotes.quotes.length, 6)
	assert.equal(snapshot.stage, STAGE)

	// 8) session
	const sessionRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/session"), sessionRes)
	const session = JSON.parse(sessionRes.out.body)
	assert.ok(session.markets.cn && session.markets.hk && session.markets.us, "三市场时段都要有")

	// 9) 写配置：补丁式，只改传进来的字段
	const saveRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ watchlist: ["600519", "nvda", "hk:700"], market: { hk: false }, pollIntervalSec: 7 })), saveRes)
	assert.equal(saveRes.out.status, 200)
	const saved = JSON.parse(saveRes.out.body)
	assert.deepEqual(saved.config.watchlist.map((entry) => entry.symbol), ["sh:600519", "us:NVDA", "hk:00700"], "自选应被归一化")
	assert.equal(saved.config.pollIntervalSec, 7)
	assert.equal(saved.config.market.hk, false, "市场开关应写入")
	assert.equal(saved.config.market.us, true, "没提交的字段保持原值")
	assert.equal(fs.existsSync(configPath()), true, "POST 后应写出配置文件")
	assert.ok(configPath().startsWith(tmpHome), "配置文件只能落在 $DSH_HOME 下")
	const onDisk = JSON.parse(fs.readFileSync(configPath(), "utf8"))
	assert.equal(onDisk.watchlist.length, 3, "磁盘上的配置应与响应一致")

	// 10) 关掉港股后，自选里过滤掉港股
	const filteredRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/quotes"), filteredRes)
	const filtered = JSON.parse(filteredRes.out.body)
	assert.deepEqual(filtered.quotes.map((quote) => quote.symbol), ["sh:600519", "us:NVDA"], "港股开关关掉后不应再拉港股")

	// 11) 请求体不是 JSON -> 400，且不能抛
	const badJsonRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", "{not json"), badJsonRes)
	assert.equal(badJsonRes.out.status, 400)
	assert.equal(JSON.parse(badJsonRes.out.body).error, "bad-json")

	// 12) 未知路径 / 不支持的方法 -> 404 JSON
	const notFound = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/nope"), notFound)
	assert.equal(notFound.out.status, 404)
	assert.equal(JSON.parse(notFound.out.body).error, "not-found")
	const wrongMethod = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/ping"), wrongMethod)
	assert.equal(wrongMethod.out.status, 404, "M1 仍不接受除 /config 外的写请求")

	// 13) handler 内部异常不得外抛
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

// ---------- 场景二：dsh-pet 在线 ----------
{
	globalThis.fetch = fetchAllOk()
	const handler = makeCtx({ petApi7340: { balance: { register() {} }, voice: { register() {} } } })
	const capsRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/capabilities"), capsRes)
	const caps = JSON.parse(capsRes.out.body)
	assert.equal(caps.pet.present, true, "服务在时应判为在线")
	assert.equal(caps.pet.source, "service", "应走服务探测，不浪费 HTTP")
	assert.equal(caps.renderMode, "pet", "在线时必须把表演交给 dsh-pet，不能双画")
}

// ---------- 场景三：服务探测抛异常也不许炸 ----------
{
	globalThis.fetch = fetchAllOk()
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
	await routes[0].handler(makeReq("GET", "/dsh-stock-pet/capabilities"), capsRes)
	assert.equal(capsRes.out.status, 200, "服务探测抛异常时应降级而不是 500")
	assert.equal(JSON.parse(capsRes.out.body).renderMode, "inline")
}

// ---------- 场景四：主源挂 + 备源可用的降级 ----------
{
	globalThis.fetch = fetchEastmoneyDown()
	const handler = makeCtx()
	const res = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/quotes?symbols=us:NVDA"), res)
	const body = JSON.parse(res.out.body)
	assert.equal(res.out.status, 200, "源挂了也必须 200")
	assert.equal(body.quotes.length, 1)
	assert.equal(body.quotes[0].price, 150.49, "应降级到腾讯拿到价格")
	assert.equal(body.quotes[0].source, "tencent")
	assert.equal(body.sources[0].ok, false, "东财失败要如实记账")
	assert.equal(body.sources[1].ok, true, "腾讯应被记为成功")
}

// ---------- 场景五：全部源都挂 -> last-good / 占位，绝不空白 ----------
{
	globalThis.fetch = async () => {
		throw new Error("network down")
	}
	const handler = makeCtx()
	const res = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/quotes?symbols=us:NVDA,us:AAPL&fresh=1"), res)
	assert.equal(res.out.status, 200, "全部源挂掉也要 200")
	const body = JSON.parse(res.out.body)
	assert.equal(body.quotes.length, 2, "两个都要有对象，不能少")
	assert.equal(body.quotes.every((quote) => quote.price === null), true, "没数据时价格是 null 而不是 0")
	assert.equal(body.quotes.every((quote) => quote.stale === true), true)
	assert.deepEqual(body.missing.sort(), ["us:AAPL", "us:NVDA"])
}

// ---------- 场景六：M2 撮合 / 账本 / 盈亏 / 出入金 ----------
{
	globalThis.fetch = fetchAllOk()
	const stateFile = path.join(tmpHome, "dsh-stock-pet", "state.json")
	fs.rmSync(stateFile, { force: true })
	const handler = makeCtx()

	// 档位与面板密度都能改
	const cfgRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ fillMode: "semi", panelDetail: "B" })), cfgRes)
	assert.equal(JSON.parse(cfgRes.out.body).config.fillMode, "semi")
	assert.equal(fs.existsSync(stateFile), false, "只读配置不该凭空写出账本")

	// 1) 买 10 股 NVDA：CNY 账户靠自动换汇（ADR-014）
	const buyRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/order", JSON.stringify({ symbol: "us:NVDA", side: "buy", qty: 10 })), buyRes)
	const buy = JSON.parse(buyRes.out.body)
	assert.equal(buy.ok, true, "买 10 股 NVDA 应成交：" + JSON.stringify(buy.reject ?? ""))
	assert.equal(buy.event, "filled", "成交要给宠物 filled 事件")
	assert.equal(buy.fill.qty, 10)
	assert.equal(buy.fill.currency, "USD")
	assert.ok(buy.fill.price > buy.fill.refPrice, "买入成交价必须含正向滑点")
	assert.ok(fs.existsSync(stateFile), "成交后必须落 state.json")

	// 2) 组合：持仓出现、现金变少、NAV 只差费用与滑点
	const portRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), portRes)
	const port = JSON.parse(portRes.out.body)
	assert.equal(port.account.base, "CNY")
	assert.equal(port.account.positions.length, 1)
	assert.equal(port.account.positions[0].symbol, "us:NVDA")
	assert.equal(port.account.positions[0].qty, 10)
	assert.ok(port.account.cash < 200000, "成交后现金必须变少")
	assert.ok(Math.abs(port.account.nav - 200000) < 60, "成交瞬间 NAV 只该差个费用与滑点，实际 " + port.account.nav)

	// 3) 入金 5 万：现值涨上去，收益率不许跟着暴涨（docs/01 §7 最容易做错的一处）
	const cashRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/cash", JSON.stringify({ type: "deposit", amount: 50000 })), cashRes)
	const deposit = JSON.parse(cashRes.out.body)
	assert.equal(deposit.ok, true)
	assert.ok(Math.abs(deposit.account.nav - 250000) < 80, "入金后现值应约 25 万，实际 " + deposit.account.nav)
	assert.ok(Math.abs(deposit.account.pnlPct) < 0.2, "入金不许把收益率顶成暴涨，实际 " + deposit.account.pnlPct)

	// 4) 流水两条 + 哈希链自检
	const histRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history"), histRes)
	const hist = JSON.parse(histRes.out.body)
	assert.equal(hist.trades.length, 1)
	assert.equal(hist.cashflows.length, 1)
	assert.equal(hist.total, 2)
	assert.equal(hist.trades[0].kind, "trade")
	assert.equal(hist.cashflows[0].kind, "cashflow")

	const verifyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/verify"), verifyRes)
	assert.equal(JSON.parse(verifyRes.out.body).chain.ok, true, "干净账本必须自校验通过")

	// 5) 拒单是正经结果：A 股 1 股不足一手
	const lotRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/order", JSON.stringify({ symbol: "sh:600519", side: "buy", qty: 1 })), lotRes)
	const lot = JSON.parse(lotRes.out.body)
	assert.equal(lot.ok, false)
	assert.equal(lot.reject.code, "lot-size")
	assert.equal(lot.event, "rejected", "拒单要给宠物 rejected 事件")
	assert.ok(String(lot.reject.message).length > 0, "拒单必须带人话原因")

	// 6) 出金超过现金 -> insufficient-cash
	const overRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/cash", JSON.stringify({ type: "withdraw", amount: 99999999 })), overRes)
	assert.equal(JSON.parse(overRes.out.body).reject.code, "insufficient-cash")

	// 7) 重置必须带 confirm
	const noConfirm = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/reset", JSON.stringify({})), noConfirm)
	assert.equal(noConfirm.out.status, 400)

	const resetRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/reset", JSON.stringify({ confirm: true })), resetRes)
	const reset = JSON.parse(resetRes.out.body)
	assert.equal(reset.ok, true)
	assert.equal(reset.account.positions.length, 0)
	assert.ok(Math.abs(reset.account.nav - 200000) < 0.01, "重置后回到本金")

	// 8) 快照要带账本摘要（面板 A 一眼看到总资产）
	const snapRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/snapshot"), snapRes)
	const snap = JSON.parse(snapRes.out.body)
	assert.equal(snap.account.base, "CNY")
	assert.ok(Math.abs(snap.account.nav - 200000) < 0.01)
}

// ---------- 场景六：M3 决策（预设策略，零 token）----------
{
	globalThis.fetch = fetchAllOk()
	const handler = makeCtx()

	// 1) dryRun：只看它会买什么，账本一动不动
	const dryRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ strategy: "dca", dryRun: true })), dryRes)
	const dry = JSON.parse(dryRes.out.body)
	assert.equal(dry.ok, true)
	assert.equal(dry.dryRun, true)
	assert.equal(dry.decision.strategyId, "dca")
	assert.ok(dry.decision.intents.length >= 1, "定投总该想买点什么")
	assert.equal(dry.decision.accepted.length, 0, "dryRun 不许真的下单")
	assert.ok(Math.abs(dry.account.nav - 200000) < 0.01, "dryRun 后净值不变")

	// 2) 真跑一轮定投：intent → 护栏 → 撮合 → 账本，一条路走通
	const runRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ strategy: "dca" })), runRes)
	const run = JSON.parse(runRes.out.body)
	assert.equal(run.ok, true)
	assert.equal(run.decision.strategyId, "dca")
	assert.equal(run.decision.source, "manual", "Decision.source 记的是「谁触发的」：人点 = manual")
	assert.equal(run.decision.model, "builtin", "预设策略的 model 字段固定 builtin")
	assert.equal(run.decision.tokensUsed, 0, "预设策略不许记 token（docs/05 运行边界 4）")
	assert.ok(run.decision.comment.length >= 4, "决策必须带一句人话")
	assert.equal(typeof run.decision.view, "string")
	assert.ok(run.decision.accepted.length >= 1, "美股/港股一手就买得起，应当有成交")
	assert.ok(run.decision.accepted.length + run.decision.rejected.length + run.decision.dropped.length >= 1)

	// 3) 成交真的进账本：组合有持仓、现金变少、流水带 strategyId
	const portfolioRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), portfolioRes)
	const portfolio = JSON.parse(portfolioRes.out.body)
	assert.equal(portfolio.ok, true)
	assert.ok(portfolio.account.positions.length >= 1, "决策成交后应有持仓")
	assert.ok(portfolio.account.cash < 200000, "现金应当减少")

	const historyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history"), historyRes)
	const history = JSON.parse(historyRes.out.body)
	assert.ok(history.trades.length >= 1)
	assert.ok(history.trades.some((row) => row.strategyId === "dca"), "账本要记住是哪个策略下的单")

	// 4) 决策走的是同一条记账路径 → 哈希链照样自校验
	const verifyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/verify"), verifyRes)
	assert.equal(JSON.parse(verifyRes.out.body).chain.ok, true)

	// 5) GET /decide 读回最近一条，策略表也一并下发
	const readRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/decide"), readRes)
	const read = JSON.parse(readRes.out.body)
	assert.equal(read.ok, true)
	assert.equal(read.last.id, run.decision.id)
	assert.equal(read.strategies.length, 7, "面板下拉要有七个预设策略（含再平衡 / 分批止盈）")

	// 6) 快照里顺手带最近一条决策（面板一屏够用）
	const snapRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/snapshot"), snapRes)
	const snap = JSON.parse(snapRes.out.body)
	assert.equal(snap.decision.id, run.decision.id)

	// 7) 认不出的策略名 → 回落躺平，绝不因为拼错就乱下单
	const bogusRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ strategy: "yolo" })), bogusRes)
	const bogus = JSON.parse(bogusRes.out.body)
	assert.equal(bogus.decision.strategyId, "idle")
	assert.equal(bogus.decision.accepted.length, 0)

	// 8) 一轮 `decisions` 里最多留 5 条给面板
	assert.ok(Array.isArray(bogus.decision.dropped))

	// 9) M4 触发层：状态要能从 /decide 读出来，手动打一拍不许崩
	const triggerRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/decide"), triggerRes)
	const triggerInfo = JSON.parse(triggerRes.out.body).trigger
	assert.equal(triggerInfo.id, "manual", "默认手动触发")
	assert.equal(triggerInfo.list.length, 4, "四档触发方式要下发给面板")
	assert.equal(typeof triggerInfo.autoLlmAck, "boolean")

	await handler.tickTrigger()
	const afterTick = JSON.parse((await tickAndRead(handler)).out.body).trigger
	assert.equal(typeof afterTick.last.reason, "string", "打一拍后要有可读状态")
	assert.equal(afterTick.last.armed, false, "manual 档打拍子不该真的跑一轮")
}

/** 打一拍触发层，再读 GET /decide（返回 res 替身，调用方自己 JSON.parse）。 */
async function tickAndRead(handler) {
	await handler.tickTrigger()
	const res = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/decide"), res)
	return res
}

// ---------- 场景七：M3.5 模型决策（假 llm 服务，绝不真调模型）----------
{
	globalThis.fetch = fetchAllOk()
	const calls = []
	/** 假 llm 服务：形状照 host Service 的 llm 契约（listProviders / listModels / stream）。 */
	const fakeLlm = {
		async listProviders() {
			return [
				{ id: "deepseek", name: "DeepSeek" },
				{ id: "my-custom", name: "我的中转" },
			]
		},
		async listModels(provider) {
			if (provider === "my-custom") throw new Error("这个组拉不到模型列表")
			return [{ provider, id: "deepseek-chat", name: "DeepSeek Chat" }]
		},
		async *stream(options) {
			calls.push(options)
			yield {
				type: "text-delta",
				index: 0,
				text: '{"comment":"英伟达看着还行","view":"自选偏暖，别追高","orders":[{"symbol":"us:NVDA","side":"buy","notional":300,"reason":"模型让买的"}]}',
			}
			yield { type: "usage", usage: { inputTokens: 120, outputTokens: 40, totalTokens: 160 } }
			yield { type: "finish", reason: { kind: "stop" } }
		},
	}
	const handler = makeCtx({
		llm: fakeLlm,
		agentDefaultModel: { currentSelection: () => ({ provider: "deepseek", model: "deepseek-chat" }) },
	})

	// 1) 默认不启用任何 AI 方式（装完就该是这一档）
	const llmRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/llm"), llmRes)
	const llmInfo = JSON.parse(llmRes.out.body)
	assert.equal(llmInfo.ok, true)
	assert.equal(llmInfo.mode, "off", "默认必须是 off —— 一个都不启用")
	assert.equal(llmInfo.modes.length, 4)
	assert.equal(llmInfo.options.available, true)
	assert.equal(llmInfo.options.providers.length, 2, "provider 目录来自 DSH 设置里的模型分组")
	assert.deepEqual(llmInfo.options.providers[1].models, [], "拉不到模型的 provider 要降级成空列表，不能整页空掉")
	assert.equal(llmInfo.session.provider, "deepseek", "session 模式要能读到当前会话模型")
	assert.equal(llmInfo.hasApiKey, false, "只回有没有 key，不回 key 本身")

	// 2) 选「复用会话模型」：真跑一轮，模型订单走同一条护栏 + 记账路径
	const saveRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ llmMode: "session", dailyCallBudget: 5 })), saveRes)
	assert.equal(JSON.parse(saveRes.out.body).ok, true)

	const runRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), runRes)
	const run = JSON.parse(runRes.out.body)
	assert.equal(run.ok, true)
	assert.equal(run.decision.source, "manual", "手动点的；是不是模型看 model/tokensUsed")
	assert.equal(run.decision.model, "deepseek/deepseek-chat")
	assert.ok(run.decision.tokensUsed > 0, "模型调用要记 token（面板要显示花了多少）")
	assert.ok(run.llm.calls >= 1)
	assert.equal(calls.length, 1, "一次成功就不该重试")
	assert.equal(calls[0].provider, "deepseek")
	assert.equal(calls[0].model, "deepseek-chat")
	assert.ok(Array.isArray(calls[0].messages) && calls[0].messages[0].role === "user", "消息形状要合 llm 契约")
	assert.equal(run.decision.comment, "英伟达看着还行")
	assert.ok(run.decision.accepted.length >= 1, "模型让买的应当真的成交")
	assert.equal(run.decision.strategyId, "llm")
	assert.equal(run.usage.calls, 1, "今日用量要 +1")

	// 3) 账本里能认出这单是模型下的
	const historyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history"), historyRes)
	const history = JSON.parse(historyRes.out.body)
	assert.ok(history.trades.some((row) => row.strategyId === "llm"), "账本要记住是模型下的单")

	// 4) 「只让它说」：订单来自预设策略（这里选躺平 → 零委托），模型只出文案
	const advisoryCfg = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ llmAdvisory: true, strategy: "idle" })), advisoryCfg)
	const advisoryRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), advisoryRes)
	const advisory = JSON.parse(advisoryRes.out.body)
	assert.equal(advisory.decision.strategyId, "llm-advisory")
	assert.equal(advisory.decision.comment, "英伟达看着还行", "文案来自模型")
	assert.equal(advisory.decision.accepted.length, 0, "躺平那一档不该下单")

	// 5) 每日额度用完 → 直接拒，不调模型
	const budgetCfg = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ llmAdvisory: false, dailyCallBudget: 1 })), budgetCfg)
	const blockedRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), blockedRes)
	const blocked = JSON.parse(blockedRes.out.body)
	assert.equal(blocked.ok, false)
	assert.equal(blocked.code, "budget-exhausted")

	// 6) 解析失败重试 1 次后放弃，且两次都记账
	let badCalls = 0
	const badHandler = makeCtx({
		llm: {
			async listProviders() {
				return []
			},
			async listModels() {
				return []
			},
			async *stream() {
				badCalls += 1
				yield { type: "text-delta", index: 0, text: "我觉得可以买一点（不是 JSON）" }
				yield { type: "finish", reason: { kind: "stop" } }
			},
		},
		agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "m" }) },
	})
	await badHandler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ llmMode: "session", dailyCallBudget: 20 })), makeRes())
	const beforeDecide = makeRes()
	await badHandler(makeReq("GET", "/dsh-stock-pet/decide"), beforeDecide)
	const usageBefore = JSON.parse(beforeDecide.out.body).llm.usage.calls
	const badRes = makeRes()
	await badHandler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), badRes)
	const bad = JSON.parse(badRes.out.body)
	assert.equal(bad.ok, false)
	assert.equal(badCalls, 2, "解析失败要重试一次，总共两次调用")
	assert.equal(bad.llm.calls, 2)
	assert.equal(bad.usage.calls, usageBefore + 2, "失败了也照样记用量（钱已经花了）")
}

// ---------- 场景八：M4 止盈止损（风控先于策略，卖单照样走账本）----------
{
	globalThis.fetch = fetchAllOk()
	const handler = makeCtx()

	// 先看一眼手上有啥（前面的场景已经买过）
	const beforeRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), beforeRes)
	const before = JSON.parse(beforeRes.out.body)
	assert.ok(before.account.positions.length >= 1, "前面的场景应当留下持仓")

	// 止损阈值调到 0.01%：刚才买在滑点上方，浮亏必然超过这条线 → 应该全清
	const cfgRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ stopLossPct: 0.01, takeProfitPct: 0, llmMode: "off", strategy: "idle" })), cfgRes)
	assert.equal(JSON.parse(cfgRes.out.body).ok, true)

	const runRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), runRes)
	const run = JSON.parse(runRes.out.body)
	assert.equal(run.ok, true)
	assert.equal(run.decision.strategyId, "idle", "这轮策略是躺平，只该有风控卖单")
	assert.match(run.decision.comment, /止盈止损动了/, "风控动手时台词要换成风控自己的，别念策略那句")
	assert.ok(run.decision.accepted.length >= 1, "止损应当真的卖出")
	assert.ok(run.decision.accepted.every((row) => row.side === "sell"), "风控只出卖单")
	assert.equal(run.decision.intents.every((row) => row.side === "sell"), true)

	const afterRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), afterRes)
	const after = JSON.parse(afterRes.out.body)
	assert.equal(after.account.positions.length, 0, "止损后应当空仓")

	const historyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history?limit=50"), historyRes)
	const history = JSON.parse(historyRes.out.body)
	assert.ok(history.trades.some((row) => row.strategyId === "stop-loss"), "账本要记住这是止损单")

	const verifyRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/verify"), verifyRes)
	assert.equal(JSON.parse(verifyRes.out.body).chain.ok, true, "卖单也走同一条哈希链")
}

// ---------- 场景九：M4 收尾 —— 目标仓位再平衡 / 分批止盈（卖出型策略）----------
{
	globalThis.fetch = fetchAllOk()
	const handler = makeCtx()

	// 1) 先铺一层底仓（场景八把仓位清空了），再关掉止损，免得这轮被风控抢走卖单
	const seedCfg = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ stopLossPct: 0, takeProfitPct: 0, strategy: "dca" })), seedCfg)
	const seedRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), seedRes)
	assert.ok(JSON.parse(seedRes.out.body).decision.accepted.length >= 1, "先得有点持仓才谈得上再平衡")

	// 2) 目标仓位压到 1%：现持仓（每只约 5000 元）立刻变成超配 → 该卖出
	const rebalCfg = makeRes()
	await handler(
		makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ targetPositionPct: 1, rebalanceBandPct: 0, strategy: "rebalance" })),
		rebalCfg,
	)
	const rebalConfig = JSON.parse(rebalCfg.out.body)
	assert.equal(rebalConfig.ok, true)
	assert.equal(rebalConfig.config.targetPositionPct, 1, "新配置字段要能落盘并读回")

	const rebalRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({})), rebalRes)
	const rebal = JSON.parse(rebalRes.out.body)
	assert.equal(rebal.ok, true)
	assert.equal(rebal.decision.strategyId, "rebalance")
	assert.equal(rebal.decision.intents[0].side, "sell", "再平衡必须把卖单排在买单前面（回笼的钱才算得进去）")
	assert.ok(rebal.decision.accepted.some((row) => row.side === "sell"), "超配的持仓应当真的卖出")
	assert.equal(rebal.decision.model, "builtin", "预设策略永远是 builtin，零 token")

	// 3) 分批止盈：浮盈没到第一档就一单不出，但要说人话
	const tierCfg = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ tierStepPct: 10, tierSellPct: 34 })), tierCfg)
	const tierRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ strategy: "tiered" })), tierRes)
	const tier = JSON.parse(tierRes.out.body)
	assert.equal(tier.decision.strategyId, "tiered")
	assert.equal(tier.decision.intents.length, 0, "刚买完还没涨到第一档，不该卸货")
	assert.match(tier.decision.comment, /档位|落袋/, "没动手也要给一句能看懂的话")

	// 4) 账本记的是策略名，别混进风控
	const rebalHistory = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history?limit=80"), rebalHistory)
	const trades = JSON.parse(rebalHistory.out.body).trades
	assert.ok(trades.some((row) => row.strategyId === "rebalance" && row.side === "sell"), "账本要记住这是再平衡的卖单")

	const verifyRebal = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/verify"), verifyRebal)
	assert.equal(JSON.parse(verifyRebal.out.body).chain.ok, true, "新增的卖出路径照样在哈希链上")
}

// ---------- 场景十：M4 收尾 —— 右键菜单「说一句就下单」（自然语言）----------
{
	globalThis.fetch = fetchAllOk()
	// 假模型：把「买点苹果」翻译成一条买单
	const handler = makeCtx({
		llm: {
			async listProviders() {
				return []
			},
			async listModels() {
				return []
			},
			async *stream() {
				yield {
					type: "text-delta",
					index: 0,
					text: '{"comment":"行，听你的","view":"苹果稳一点","orders":[{"symbol":"us:AAPL","side":"buy","notional":3000,"reason":"你说买点苹果"}]}',
				}
				yield { type: "finish", reason: { kind: "stop" } }
			},
		},
		agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "m" }) },
	})

	// 1) 没开 AI 时说话：明确回绝，**一分账都不动**（绝不拿预设策略替他下单）
	await handler(
		makeReq(
			"POST",
			"/dsh-stock-pet/config",
			// 前面的场景把自选砍到 3 只了，这里补回来（苹果得在自选里才能被护栏放行）
			JSON.stringify({
				llmMode: "off",
				strategy: "rebalance",
				stopLossPct: 0,
				takeProfitPct: 0,
				watchlist: ["us:NVDA", "us:AAPL", "sh:600519", "hk:00700"],
				market: { us: true, cn: true, hk: true },
			}),
		),
		makeRes(),
	)
	const beforeRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), beforeRes)
	const before = JSON.parse(beforeRes.out.body)
	const offRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "把 NVDA 卖了" })), offRes)
	const off = JSON.parse(offRes.out.body)
	assert.equal(off.ok, false)
	assert.equal(off.code, "ai-off", "AI 没开就说听不懂，而不是偷偷用预设策略")
	assert.match(off.message, /没开|不启用/)
	const afterRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), afterRes)
	assert.ok(Math.abs(JSON.parse(afterRes.out.body).account.nav - before.account.nav) < 0.01, "回绝时账本一分不动")

	// 2) 开了 AI：一句话 → 委托 → 护栏 → 撮合 → 账本，一条路走通
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ llmMode: "session" })), makeRes())
	const sayRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "买点苹果" })), sayRes)
	const say = JSON.parse(sayRes.out.body)
	assert.equal(say.ok, true)
	assert.equal(say.decision.strategyId, "llm-command", "这一档有自己的 strategyId")
	assert.equal(say.decision.command, "买点苹果", "原话要存进决策记录")
	assert.equal(say.decision.comment, "行，听你的", "台词来自模型")
	assert.equal(say.decision.intents[0].symbol, "us:AAPL", "模型给的委托原样进护栏")
	assert.equal(say.decision.dropped.length, 0, "这单不该被护栏丢掉：" + JSON.stringify(say.decision.dropped))
	assert.ok(say.decision.accepted.some((row) => row.symbol === "us:AAPL"), "该真的买进苹果")

	const commandHistory = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/history?limit=80"), commandHistory)
	assert.ok(
		JSON.parse(commandHistory.out.body).trades.some((row) => row.strategyId === "llm-command"),
		"账本要记住这笔是「听懂你说的」下的",
	)

	// 3) 空话：等于普通那一轮（让它自己决定），不是「听不懂」
	const blankRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "   " })), blankRes)
	const blank = JSON.parse(blankRes.out.body)
	assert.equal(blank.decision.strategyId, "llm", "空话退回普通 AI 决策")

	// 4) 菜单的「等你说话」信号：没人点就是 null，字段本身要在
	const decideRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/decide"), decideRes)
	const decideInfo = JSON.parse(decideRes.out.body)
	assert.equal(decideInfo.pendingPrompt, null, "没人点菜单时没有待办")
	assert.deepEqual(decideInfo.menuLabels, ["看看炒股", "让它决策", "说一句就下单"], "菜单三项要下发给面板")
	const snapPending = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/snapshot"), snapPending)
	assert.equal(JSON.parse(snapPending.out.body).pendingPrompt, null, "快照里也要带这个字段")
}

// ---------- 场景 N：M5 回测（同一撮合器喂历史日线，绝不写盘） ----------
{
	/** 造一段日线（跳过周末），按 secid 现编 —— 历史日线的形状就是 klines: ["日期,开,收,高,低,量,额,幅"]。 */
	const klineBars = (count = 130, price = 100) => {
		const rows = []
		const cursor = new Date("2026-06-01T00:00:00Z")
		let value = price
		let i = 0
		while (rows.length < count) {
			cursor.setUTCDate(cursor.getUTCDate() + 1)
			const day = cursor.getUTCDay()
			if (day === 0 || day === 6) continue
			value *= 1 + 0.002 + Math.sin(i / 5) * 0.012
			i += 1
			const date = cursor.toISOString().slice(0, 10)
			const close = Math.round(value * 100) / 100
			const open = Math.round(value * 0.998 * 100) / 100
			const high = Math.round(value * 1.01 * 100) / 100
			const low = Math.round(value * 0.99 * 100) / 100
			rows.push([date, open, close, high, low, 1000, close * 1000, 1.2].join(","))
		}
		return rows
	}
	globalThis.fetch = async (url) => {
		const text = String(url)
		if (text.includes("push2his.eastmoney.com")) {
			const secid = new URL(text).searchParams.get("secid") || "1.000000"
			return fakeResponse(JSON.stringify({ rc: 0, data: { code: secid.split(".")[1], name: "假股票", klines: klineBars() } }))
		}
		if (text.includes("push2.eastmoney.com")) {
			const secids = new URL(text).searchParams.get("secids")?.split(",") ?? []
			const diff = secids.map((secid) => FAKE_ROWS[secid]).filter(Boolean)
			return fakeResponse(JSON.stringify({ rc: 0, data: { total: diff.length, diff } }))
		}
		throw new Error("unexpected url: " + text)
	}
	const handler = makeCtx()

	// 1) K 线缩略图：紧凑字段 + 按天数裁
	const klineRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/kline?days=30"), klineRes)
	assert.equal(klineRes.out.status, 200)
	const kline = JSON.parse(klineRes.out.body)
	assert.equal(kline.ok, true)
	const symbols = Object.keys(kline.bars)
	assert.ok(symbols.length >= 3, "自选里的票都该有 K 线：" + JSON.stringify(kline.errors))
	for (const symbol of symbols) {
		const bars = kline.bars[symbol]
		assert.ok(bars.length > 0 && bars.length <= 30, "天数要被裁到请求值")
		assert.deepEqual(Object.keys(bars[0]).sort(), ["close", "date", "high", "low", "open"], "缩略图只回五个字段")
		assert.ok(bars[0].close > 0)
	}

	// 2) 回测：跑得通、账本是绿的、曲线点数 = 交易日数
	const beforeRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), beforeRes)
	const navBefore = JSON.parse(beforeRes.out.body).account.nav

	const runRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/backtest", JSON.stringify({ strategyId: "idle", days: 30 })), runRes)
	assert.equal(runRes.out.status, 200)
	const run = JSON.parse(runRes.out.body)
	assert.equal(run.ok, true, "回测该成功：" + JSON.stringify(run.message))
	assert.equal(run.days, 30)
	assert.equal(run.result.days, 30)
	assert.equal(run.result.curve.length, 30)
	assert.equal(run.result.ledger.chainOk, true, "回测用的必须是同一本哈希账本")
	assert.equal(run.result.metrics.trades, 0, "躺平策略不该成交")
	assert.ok(run.result.metrics.benchmarkReturnPct !== null, "要算等权躺平的基准")
	assert.equal(run.disclaimer, "纯娱乐模拟盘 · 无真实交易功能")
	assert.match(run.note, /零 token/, "回测不消耗 token 这件事要说给前端听")

	// 3) 回测**绝不碰真实账本**（ADR-008 / 运行边界：回测用独立账户与独立账本）
	const afterRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/portfolio"), afterRes)
	assert.equal(JSON.parse(afterRes.out.body).account.nav, navBefore, "回测跑完，模拟盘的净值一分都不能动")

	// 4) 上一次的结果留在内存里，刷新不必重跑
	const lastRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/backtest"), lastRes)
	const last = JSON.parse(lastRes.out.body)
	assert.equal(last.ok, true)
	assert.ok(last.last, "跑过一次之后要能取回结果")
	assert.equal(last.last.days, 30)
	assert.ok(last.kline.cached >= 1, "日线缓存要能自检")

	// 4b) 留档（state.json v2）：每跑一次多一条，且真的落到盘上
	assert.equal(Array.isArray(last.history), true, "GET /backtest 要带回留档数组")
	assert.equal(last.history.length, 1, "跑了一次应该正好一条留档")
	assert.equal(last.history[0].strategyId, "idle")
	assert.equal(last.history[0].chainOk, true, "留档要记住那次哈希链是不是绿的")
	assert.equal(typeof last.history[0].metrics.totalReturnPct, "number")
	assert.equal(last.history[0].metrics.benchmarkReturnPct !== undefined, true, "留档要带基准，否则没法对比")

	const run2Res = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/backtest", JSON.stringify({ strategyId: "dca", days: 20 })), run2Res)
	assert.equal(JSON.parse(run2Res.out.body).ok, true, "第二次回测也要能跑")
	const last2Res = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/backtest"), last2Res)
	const last2 = JSON.parse(last2Res.out.body)
	assert.equal(last2.history.length, 2, "第二次跑完应该是两条留档")
	assert.deepEqual(last2.history.map((row) => row.strategyId), ["idle", "dca"], "留档按时间正序（面板自己倒着显示）")
	assert.ok(last2.history.every((row) => row.days <= 250 && row.metrics && row.base), "留档字段要齐")

	const diskState = JSON.parse(fs.readFileSync(statePath(), "utf8"))
	assert.equal(diskState.version, 2, "账本版本应该升到 v2")
	assert.equal(diskState.backtests.length, 2, "留档要真的写进 state.json")

	// 5) 自选为空时明确回 no-symbols，不是 500
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ watchlist: [], market: { us: false, cn: false, hk: false } })), makeRes())
	const emptyRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/backtest", JSON.stringify({ days: 10 })), emptyRes)
	const empty = JSON.parse(emptyRes.out.body)
	assert.equal(empty.ok, false)
	assert.equal(empty.code, "no-symbols")
}

// ---------- 场景十一：M6 热门榜（只用来发现候选，不碰账本） ----------
{
	/** clist 的 diff 行：停牌的（价格 "-"）和 0.42 元的仙股都不该出现在「热门」里。 */
	const HOT_ROWS = [
		{ f1: 2, f2: 494.81, f3: -7.02, f6: 21870000000, f12: "300308", f13: 0, f14: "中际旭创" },
		{ f1: 2, f2: "-", f3: "-", f6: 0, f12: "600999", f13: 1, f14: "停牌股" },
		{ f1: 2, f2: 0.42, f3: 3.1, f6: 900000000, f12: "01888", f13: 116, f14: "仙股" },
		{ f1: 2, f2: 152.55, f3: 1.37, f6: 42670000000, f12: "NVDA", f13: 105, f14: "英伟达" },
	]
	let hotCalls = 0
	globalThis.fetch = async (url) => {
		const text = String(url)
		if (!text.includes("/api/qt/clist/get")) throw new Error("unexpected url: " + text)
		hotCalls += 1
		return fakeResponse(JSON.stringify({ rc: 0, data: { total: HOT_ROWS.length, diff: HOT_ROWS } }))
	}
	const handler = makeCtx()

	// 1) 过滤 + 字段：停牌与仙股不进榜，symbol 是内部形态
	const hotRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/hot?market=cn&limit=5"), hotRes)
	if (hotRes.out.status !== 200) console.log("[debug hot]", hotRes.out.body)
	assert.equal(hotRes.out.status, 200, "榜单接口不该因为过滤后剩两条就报错")
	const hot = JSON.parse(hotRes.out.body)
	assert.equal(hot.ok, true)
	assert.equal(hot.market, "cn")
	assert.deepEqual(hot.items.map((item) => item.symbol), ["sz:300308", "us:NVDA"])
	assert.equal(hot.items[0].name, "中际旭创")
	assert.equal(hot.cached, false)
	assert.equal(hot.error, null)
	assert.equal(hotCalls, 1)

	// 2) 45 秒缓存：同一张榜再问一次不该再出网
	const againRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/hot?market=cn&limit=5"), againRes)
	const again = JSON.parse(againRes.out.body)
	assert.equal(again.cached, true, "45 秒内应该命中缓存")
	assert.equal(hotCalls, 1)

	// 3) fresh=1 穿透缓存
	await handler(makeReq("GET", "/dsh-stock-pet/hot?market=cn&limit=5&fresh=1"), makeRes())
	assert.equal(hotCalls, 2, "fresh=1 必须重新出网")

	// 4) 认不出的市场回 cn；limit 越界被夹住
	const oddRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/hot?market=%E7%81%AB%E6%98%9F&limit=999"), oddRes)
	const odd = JSON.parse(oddRes.out.body)
	assert.equal(odd.market, "cn", "认不出的市场回 cn，不抛也不空")
	assert.equal(odd.limit, 20, "limit 上限 20")

	// 5) 网络挂了：200 + 空列表 + error（面板显示一行说明，不弹错）
	globalThis.fetch = async () => {
		throw new Error("net-down")
	}
	const downRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/hot?market=hk&limit=5&fresh=1"), downRes)
	assert.equal(downRes.out.status, 200)
	const down = JSON.parse(downRes.out.body)
	assert.deepEqual(down.items, [], "取不到就空列表")
	assert.equal(down.error, "net-down", "错误原因要如实回给面板")

	// 6) 快照带 limits.watchlist（面板据此判断「自选满了」）
	globalThis.fetch = async (url) => {
		const text = String(url)
		if (text.includes("/api/qt/clist/get")) return fakeResponse(JSON.stringify({ rc: 0, data: { total: 0, diff: [] } }))
		return fetchAllOk()(url)
	}
	const snapRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/snapshot"), snapRes)
	const snap = JSON.parse(snapRes.out.body)
	assert.equal(snap.limits.watchlist, MAX_WATCHLIST, "自选上限要由宿主告诉面板，别在前端写死")

	// 7) 「＋」按钮做的事：POST /config 追加一只（自选就是宠物的候选池）
	const addRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ watchlist: ["sz:300308"] })), addRes)
	const added = JSON.parse(addRes.out.body)
	assert.equal(added.ok, true)
	assert.deepEqual(added.config.watchlist.map((entry) => entry.symbol), ["sz:300308"])
	assert.equal(added.config.hotBoardEnabled, true, "热门榜默认开着")
}

// ---------- 场景十二：M6.5「查一下 XXX」——查行情不走模型、不动账本 ----------
{
	/** 东财搜索的响应形状（"Anthropic"）。 */
	const SUGGEST = {
		QuotationCodeTable: {
			Data: [
				{ Code: "ANT", Name: "Anthropic", MktNum: "105", SecurityTypeName: "美股" },
				{ Code: "ANTW", Name: "Anthropic AI Lab Ecosystem ETF", MktNum: "107", SecurityTypeName: "美股" },
				{ Code: "0ANT", Name: "ANTHROPIC PBC", MktNum: "155", SecurityTypeName: "英股" },
			],
		},
	}
	let suggestCalls = 0
	const baseFetch = fetchAllOk()
	globalThis.fetch = async (url) => {
		const text = String(url)
		if (text.includes("searchapi.eastmoney.com")) {
			suggestCalls += 1
			return fakeResponse(JSON.stringify(SUGGEST))
		}
		if (!text.includes("push2.eastmoney.com")) throw new Error("unexpected url: " + text)
		const secids = new URL(text).searchParams.get("secids")?.split(",") ?? []
		if (!secids.includes("105.ANT")) return baseFetch(url)
		const rows = secids
			.map((secid) => (secid === "105.ANT" ? { f13: 105, f12: "ANT", f14: "Anthropic", f2: 106.45, f18: 92, f1: 2, f6: 39030000000 } : FAKE_ROWS[secid]))
			.filter(Boolean)
		return fakeResponse(JSON.stringify({ rc: 0, data: { total: rows.length, diff: rows } }))
	}
	const handler = makeCtx()

	// 先把配置恢复成正常：两只自选 + 三市场开 + AI 关（上一个场景把自选清空了）
	await handler(makeReq("POST", "/dsh-stock-pet/config", JSON.stringify({ watchlist: ["us:NVDA", "sh:600519"], market: { us: true, cn: true, hk: true }, llmMode: "off" })), makeRes())

	const historyTotal = async () => {
		const res = makeRes()
		await handler(makeReq("GET", "/dsh-stock-pet/history"), res)
		return JSON.parse(res.out.body).total
	}

	// 1) 搜索路由：名字 → symbol，英股挡掉
	const lookRes = makeRes()
	await handler(makeReq("GET", "/dsh-stock-pet/lookup?q=Anthropic"), lookRes)
	const look = JSON.parse(lookRes.out.body)
	assert.equal(look.ok, true)
	assert.equal(look.matches[0].symbol, "us:ANT", "Anthropic 要解析成 us:ANT")
	assert.ok(!look.matches.some((row) => row.symbol.includes(":0ANT")), "英股不该进候选")
	assert.equal(look.quotes[0].price, 106.45, "顺带把行情带回来")

	// 2) 「查一下 Anthropic 最近的行情」→ 查行情（AI 关着也行，零 token）
	const beforeTotal = await historyTotal()
	const askRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "查一下 Anthropic 最近的行情" })), askRes)
	const ask = JSON.parse(askRes.out.body)
	assert.equal(ask.ok, true, "查行情是正经回答，不该回 ai-off")
	assert.equal(ask.decision.strategyId, "quote-lookup")
	assert.equal(ask.decision.quote.symbol, "us:ANT")
	assert.equal(ask.decision.quote.price, 106.45)
	assert.equal(ask.decision.inWatchlist, false, "不在自选里要如实说，并给「＋」")
	assert.equal(ask.decision.tokens, 0, "查行情零 token")
	assert.match(ask.decision.comment, /Anthropic/)

	// 3) 自选里已有的票：直接命中，不必去搜网络
	suggestCalls = 0
	const ownRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "600519 多少钱" })), ownRes)
	const own = JSON.parse(ownRes.out.body)
	assert.equal(own.decision.quote.symbol, "sh:600519")
	assert.equal(own.decision.inWatchlist, true)
	assert.equal(suggestCalls, 0, "自选里能命中就别去搜")

	// 4) 账本一分没动
	assert.equal(await historyTotal(), beforeTotal, "查行情绝不动账本")

	// 5) 「买一手 NVDA」在 AI 关着时仍然明确回绝 —— 新分流不许把这条带坏
	const buyRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "买一手 NVDA" })), buyRes)
	const buy = JSON.parse(buyRes.out.body)
	assert.equal(buy.ok, false)
	assert.equal(buy.code, "ai-off", "下单动词 + AI 关闭 = 明确回绝")

	// 6) 搜索挂了：只回一句「查不到」，不抛、不 500
	globalThis.fetch = async () => {
		throw new Error("net-down")
	}
	const downRes = makeRes()
	await handler(makeReq("POST", "/dsh-stock-pet/decide", JSON.stringify({ text: "查一下 ZZZQQQ" })), downRes)
	assert.equal(downRes.out.status, 200)
	const down = JSON.parse(downRes.out.body)
	assert.equal(down.ok, true)
	assert.match(down.decision.comment, /查不到/)
}


globalThis.fetch = originalFetch
fs.rmSync(tmpHome, { recursive: true, force: true })

console.log("host-smoke OK：M1 路由 / 配置读写归一化 / 行情降级不空白 / 三市场时段 / M2 撮合账本出入金 / M3 决策（dryRun + 真跑）/ M3.5 模型决策（session + 只让它说 + 额度 + 解析失败重试）/ M4 触发状态 + 止盈止损卖出 / M4 收尾 再平衡 + 分批止盈 / 自然语言下单（AI 没开就回绝）/ M5 K 线与回测（不碰真实账本，留档写进 state.json v2）/ M6 热门榜（过滤 + 缓存 + 降级）/ M6.5 「查一下 XXX」分流（查行情零 token、不动账本）/ 不抛异常 / 只落 DSH_HOME")
