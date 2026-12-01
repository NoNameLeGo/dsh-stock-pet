#!/usr/bin/env node
/**
 * 面板预览 / 尺寸自检（离线，不出网）。
 *
 * 把 lib/client.js 的**浏览器半侧原样**装进一个假宿主页面（假标题栏 + 假浮层容器 +
 * 迷你 React），用真 CSS、真快照数据渲染，然后用本机 Chrome 截图并量尺寸。
 *
 * 为什么不用真浏览器窗口：DSH 的 web 页面要登录 token，插件面板又藏在 shell.overlay 里，
 * 想量「216px 窄栏里这一行到底溢出了几像素」只能靠一个能复现同样 box 模型的壳。
 *
 * 用法：
 *   node scripts/panel-preview.mjs                      # 默认 216 宽（窄栏默认值）
 *   node scripts/panel-preview.mjs --width 260 --scale 1.5
 *   node scripts/panel-preview.mjs --width 216 --out scratch/panel.png --json
 *
 * 退出码：0 = 渲染成功；量到横向溢出时打印清单（不致命，用来对照修前/修后）。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const SCRATCH = path.join(ROOT, "scratch")

function arg(name, fallback) {
	const at = process.argv.indexOf("--" + name)
	if (at < 0) return fallback
	const value = process.argv[at + 1]
	return value && !value.startsWith("--") ? value : true
}

const width = Number(arg("width", 216))
const scale = Number(arg("scale", 1.5))
const hostFont = Number(arg("host-font", 15))
const viewportHeight = Number(arg("height", 900))
const detail = String(arg("detail", ""))
const collapsed = Boolean(arg("collapsed", false))
/** --lookup：把决策卡换成一张「查行情」回来的结果（看 .dsp-look 那一行长什么样）。 */
const lookupDemo = Boolean(arg("lookup", false))
/**
 * --placement panel|side|tab：面板落点。
 *   panel = 自己挤出来的右侧窄栏（宽 160–320，宿主不受影响）
 *   side  = 右侧浮层（宽 180–460）
 *   tab   = 宿主自己的 sidebar.right.pane.tab（**宽度由宿主给**，用来量这条没量过的路）
 */
const placementArg = String(arg("placement", "panel"))
const placement = ["side", "tab"].includes(placementArg) ? placementArg : "panel"
const keep = Boolean(arg("keep", false))
const asJson = Boolean(arg("json", false))
const outFile = path.join(SCRATCH, String(arg("out", "panel-" + width + ".png")).replace(/^.*[\\/]/, ""))

const PLUGIN_ORIGIN = String(arg("origin", "http://127.0.0.1:4504"))

// ------------------------------------------------------------------ 快照数据
const FIXTURE = {
	ok: true,
	config: {
		tickerPlacement: "panel",
		panelWidth: width,
		panelDetail: "A",
		colorScheme: "cn",
		pollIntervalSec: 5,
		showDisclaimer: true,
	},
	markets: {
		us: { open: true, label: "交易中" },
		cn: { open: false, label: "已收盘" },
		hk: { open: false, label: "休市·周末" },
	},
	quotes: {
		ok: true,
		stale: false,
		delayMs: 0,
		sources: [{ id: "eastmoney", label: "东财", ok: true, ms: 118, count: 3 }],
		quotes: [
			{ symbol: "us:NVDA", name: "英伟达", price: 152.55, changePct: 1.37, change: 2.06, digits: 3, stale: false },
			{ symbol: "us:AAPL", name: "苹果", price: 354.0, changePct: -1.21, change: -4.34, digits: 3, stale: false },
			{ symbol: "us:TSLA", name: "特斯拉", price: 413.73, changePct: 3.45, change: 13.8, digits: 3, stale: false },
			{ symbol: "cn:600519", name: "贵州茅台", price: 1481.06, changePct: 1.06, change: 15.5, digits: 2, stale: false },
			{ symbol: "cn:601318", name: "平安银行", price: 12.16, changePct: -0.49, change: -0.06, digits: 2, stale: false },
			{ symbol: "hk:00700", name: "腾讯控股", price: 350.0, changePct: -2.5, change: -9.0, digits: 2, stale: false },
		],
	},
	account: {
		base: "CNY",
		initialCapital: 200000,
		netDeposit: 200000,
		nav: 199965.95,
		pnl: -34.05,
		pnlPct: -0.02,
		cash: 185180.85,
		marketValue: 14785.1,
		twr: -0.01,
		positions: [
			{ symbol: "us:NVDA", qty: 10, price: 152.55, digits: 3, unrealized: 12.5, unrealizedPct: 0.82, currency: "USD" },
			{ symbol: "us:AAPL", qty: 5, price: 354.0, digits: 3, unrealized: -8.1, unrealizedPct: -0.45, currency: "USD" },
			{ symbol: "cn:600519", qty: 4, price: 1481.06, digits: 2, unrealized: 32.4, unrealizedPct: 0.55, currency: "CNY" },
			{ symbol: "hk:00700", qty: 20, price: 350.0, digits: 2, unrealized: -20.0, unrealizedPct: -0.28, currency: "HKD" },
		],
	},
	decision: {
		at: Date.now(),
		strategyId: "dca",
		strategyLabel: "定投",
		say: "又攒一点，慢慢铺底仓",
		view: "自选平均 0.26%，偏暖",
		accepted: [{ symbol: "us:NVDA", side: "buy", qty: 1 }],
		rejected: [
			{ symbol: "cn:600519", code: "too-small", message: "一手 100 股要 ¥148,106，钱不够" },
			{ symbol: "hk:00700", code: "too-small", message: "一手 100 股要 HK$35,000，钱不够" },
		],
		tokens: 0,
	},
	strategies: [{ id: "dca", label: "定投", describe: "给还没持仓的自选各买一笔固定金额" }],
	llm: { mode: "off", modes: [], hasApiKey: false },
	trigger: { mode: "manual" },
	curve: null,
}

/** 「查一下 XXX」回来的那张决策卡（--lookup 用）。 */
const LOOKUP_DECISION = {
	id: "qry-demo",
	ts: Date.now(),
	source: "manual",
	strategyId: "quote-lookup",
	strategyLabel: "查行情",
	command: "查一下 Anthropic 最近的行情",
	model: "builtin",
	comment: "Anthropic（us:ANT）106.450 +15.86%",
	view: "不在自选里 · 点「＋」把它加进自选后，宠物才会考虑它 · 成交额 390.3 亿 · 数据源 eastmoney",
	accepted: [],
	rejected: [],
	dropped: [],
	tokens: 0,
	quote: { symbol: "us:ANT", name: "Anthropic", price: 106.45, changePct: 15.86, digits: 3 },
	inWatchlist: false,
	matches: [],
}

/** 热门榜样本（真取不到时用；结构与 /hot 的响应一致）。 */
const HOT_FIXTURE = {
	ok: true,
	market: "cn",
	label: "A股",
	limit: 8,
	cached: false,
	error: null,
	items: [
		{ symbol: "sz:300308", market: "sz", code: "300308", name: "中际旭创", price: 494.81, changePct: -7.02, turnover: 21870000000 },
		{ symbol: "sz:300502", market: "sz", code: "300502", name: "新易盛", price: 220.92, changePct: -8.1, turnover: 21200000000 },
		{ symbol: "sh:688256", market: "sh", code: "688256", name: "寒武纪", price: 1067.2, changePct: -6.79, turnover: 12940000000 },
		{ symbol: "sz:002384", market: "sz", code: "002384", name: "东山精密", price: 88.19, changePct: 0.5, turnover: 14880000000 },
		{ symbol: "sh:603986", market: "sh", code: "603986", name: "兆易创新", price: 242.63, changePct: 1.49, turnover: 14000000000 },
	],
}

/** 取一张真榜（失败回样本）。 */
async function loadHotBoard(origin) {
	try {
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), 2500)
		const res = await fetch(origin + "/dsh-stock-pet/hot?market=cn&limit=8", { signal: controller.signal })
		clearTimeout(timer)
		if (!res.ok) throw new Error("HTTP " + res.status)
		const body = await res.json()
		if (!Array.isArray(body.items)) throw new Error("bad-shape")
		return body
	} catch {
		return HOT_FIXTURE
	}
}

async function loadSnapshot() {
	const cached = path.join(SCRATCH, "snapshot.json")
	if (process.argv.includes("--fixture")) return FIXTURE
	try {
		if (existsSync(cached)) {
			const stat = await import("node:fs").then((fs) => fs.statSync(cached))
			if (Date.now() - stat.mtimeMs < 5 * 60 * 1000) return JSON.parse(readFileSync(cached, "utf8"))
		}
	} catch {
		// 缓存坏了就直接网络取
	}
	try {
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), 2500)
		const res = await fetch(PLUGIN_ORIGIN + "/dsh-stock-pet/snapshot", { signal: controller.signal })
		clearTimeout(timer)
		if (!res.ok) throw new Error("HTTP " + res.status)
		const body = await res.json()
		mkdirSync(SCRATCH, { recursive: true })
		writeFileSync(cached, JSON.stringify(body))
		return body
	} catch (error) {
		if (!asJson) console.log("[preview] 取不到真快照（" + String(error?.message ?? error) + "），改用内置样本")
		return FIXTURE
	}
}

// ------------------------------------------------------------------ Chrome
function findChrome() {
	const candidates = [
		process.env.CHROME_PATH,
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
		"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	]
	for (const candidate of candidates) {
		if (candidate && existsSync(candidate)) return candidate
	}
	return null
}

function findPuppeteer() {
	const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh")
	const profile = process.env.DSH_PROFILE || "desktop"
	const candidates = [
		path.join(dshHome, "profiles", profile, "node_modules", "puppeteer-core"),
		path.join(ROOT, "node_modules", "puppeteer-core"),
	]
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate
	}
	return null
}

// ------------------------------------------------------------------ 页面
function buildHtml(snapshot, mock) {
	const config = { ...(snapshot.config || {}) }
	config.panelWidth = width
	config.sidePanelWidth = width
	config.tickerPlacement = placement
	if (detail) config.panelDetail = detail
	// --collapsed：以「收起成把手」的状态开场（看把手位置对不对）
	config.sidePanelPinned = !collapsed
	// 注意：mock 里喂给页面的必须是**改过 config 的**那份快照，否则面板宽度永远读配置里的旧值
	const patched = { ...snapshot, config, strictWidth: width }
	// 注意：patched 才是喂给页面的那份（下面 mock 里已经换成它）
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>panel preview ${width}</title>
<style>
  :root{
    --dsw-alias-bg-layer-1:#17171c; --dsw-alias-bg-layer-2:#202027; --dsw-alias-bg-mask-2:#000;
    --dsw-alias-label-primary:#e6e6ef; --dsw-alias-brand-primary:#6f8cff;
    --dsw-alias-state-business-primary:#6f8cff; --dsw-alias-success:#3fae74; --dsw-alias-danger:#dc5b5b;
    --dsw-alias-warning:#cf9f2a; --dsw-alias-border:#2c2c34;
  }
  html,body{margin:0;height:100%;background:#0f0f13;color:#e6e6ef;
    font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:${hostFont}px;line-height:1.6}
  #bar{height:46px;box-sizing:border-box;display:flex;align-items:center;justify-content:flex-end;gap:10px;
    padding:0 16px;border-bottom:1px solid #24242b;color:#8a8a99;font-size:12px}
  #root{position:absolute;top:46px;left:0;right:0;bottom:0;box-sizing:border-box;overflow:hidden;padding:14px 18px;
    font-size:${hostFont}px;color:#7e7e8c}
  #overlaywrap{position:absolute;top:50px;left:0;right:0;bottom:0;transform:translateZ(0)}
  #mount{position:absolute;inset:0}
  ${placement === "tab" ? "#overlaywrap{background:#141419;padding:10px} #mount{position:relative;inset:auto;width:" + width + "px}" : ""}
</style></head>
<body>
  <header id="bar">— ☐ ✕</header>
  <div id="root">这里是宿主的主界面（占位）。面板应该只吃掉右边那一条，且从标题栏下沿开始。</div>
  <div id="overlaywrap"><div id="mount"></div></div>
  <script>window.__DSP_HARNESS = ${JSON.stringify({ mock, placement })};</script>
  <script>window.__ModuleLoader__ = { load(definition) { window.__dspDef = definition } };</script>
  <script src="./client.js"></script>
  <script src="./panel-preview-boot.js"></script>
  <script>
    window.__dspBoot();
    // 首帧之后把状态与埋点捞出来给 runner
    setTimeout(function () {
      var el = document.querySelector(".dsp-dock") || document.querySelector(".dsp-float")
      window.__dspStable = Boolean(el)
    }, 60)
  </script>
</body></html>`
}

// ------------------------------------------------------------------ main
const snapshot = await loadSnapshot()
const hotBoard = await loadHotBoard(PLUGIN_ORIGIN)
const mock = {
	"/dsh-stock-pet/snapshot": snapshot,
	"/dsh-stock-pet/capabilities": { ok: true, renderMode: "inline", petId: null },
	"/dsh-stock-pet/hot": hotBoard,
	"/dsh-stock-pet/history": { ok: true, trades: [] },
	"/dsh-stock-pet/kline": { ok: true, bars: [] },
	"/dsh-stock-pet/backtest": { ok: true, history: [] },
	"/dsh-stock-pet/llm": { ok: true, mode: "off" },
	"/dsh-stock-pet/config": { ok: true, config: snapshot.config || {} },
	"/dsh-stock-pet/ping": { ok: true, stage: "preview" },
}

mkdirSync(SCRATCH, { recursive: true })
copyFileSync(path.join(ROOT, "lib", "client.js"), path.join(SCRATCH, "client.js"))
copyFileSync(path.join(HERE, "panel-preview-boot.js"), path.join(SCRATCH, "panel-preview-boot.js"))
const htmlPath = path.join(SCRATCH, "preview-" + placement + "-" + width + ".html")
const html = buildHtml(snapshot, { ...mock, "/dsh-stock-pet/snapshot": {
		...snapshot,
		config: { ...(snapshot.config || {}), panelWidth: width, sidePanelWidth: width, tickerPlacement: placement, sidePanelPinned: !collapsed, ...(detail ? { panelDetail: detail } : {}) },
		...(lookupDemo ? { decision: LOOKUP_DECISION } : {}),
	} })
writeFileSync(htmlPath, html)

const chrome = findChrome()
const puppeteerPath = findPuppeteer()
if (!chrome || !puppeteerPath) {
	console.error("[preview] 找不到 Chrome（" + String(chrome) + "）或 puppeteer-core（" + String(puppeteerPath) + "）")
	process.exit(2)
}
const require = createRequire(import.meta.url)
const puppeteer = require(puppeteerPath)

const mainWidth = 420
const browser = await puppeteer.launch({
	executablePath: chrome,
	headless: true,
	args: ["--no-first-run", "--no-default-browser-check", "--hide-scrollbars=false", "--force-device-scale-factor=" + scale],
})
try {
	const page = await browser.newPage()
	await page.setViewport({ width: width + mainWidth, height: viewportHeight, deviceScaleFactor: scale })
	const problems = []
	page.on("pageerror", (error) => problems.push(String(error)))
	await page.goto("file:///" + htmlPath.replace(/\\/g, "/"), { waitUntil: "load" })
	await page.waitForFunction("window.__dspReady === true", { timeout: 8000 }).catch(() => {})
	await new Promise((resolve) => setTimeout(resolve, 350))
	const metrics = await page.evaluate(() => window.__dspMetrics || null)
	await page.screenshot({ path: outFile, fullPage: false })

	if (asJson) {
		console.log(JSON.stringify({ out: outFile, problems, metrics }, null, 2))
	} else {
		const dock = metrics?.dock
		console.log("[preview] 视口 " + metrics?.viewport.w + "×" + metrics?.viewport.h + "（dpr " + scale + "） → " + path.relative(ROOT, outFile))
		console.log("[preview] 面板 " + (dock ? dock.w + "×" + dock.h + "，起点 y=" + dock.y + "，横向溢出 " + dock.overflowX + "px" : "没渲染出来"))
		console.log("[preview] 表头 y=" + (metrics?.header ? metrics.header.y : "-") + " · 把手 " + (metrics?.handle ? "y=" + metrics.handle.y : "无（展开态没有浮动把手）"))
		console.log("[preview] 密度档位 " + (metrics?.wrap ? metrics.wrap.size + " / narrow=" + metrics.wrap.narrow : "-"))
		if (metrics?.overflowing?.length) {
			console.log("[preview] 超出面板右沿的元素（" + metrics.overflowing.length + "）：")
			for (const item of metrics.overflowing) console.log("  · 超 " + item.over + "px ← " + item.cls + " 「" + item.text + "」")
		}
		if (problems.length) console.log("[preview] 页面报错：" + problems.slice(0, 4).join(" | "))
		if (metrics?.errors?.boot) console.log("[preview] 引导失败：" + metrics.errors.boot)
	}
} finally {
	await browser.close()
	// scratch/ 是 gitignore 的临时目录：client.js / boot.js / preview-*.html 原样留着，
	// 想手动打开页面看效果就直接双击那个 html（不用再跑一遍脚本）
	if (keep) console.log("[preview] 页面：scratch/preview-" + placement + "-" + width + ".html")
}
