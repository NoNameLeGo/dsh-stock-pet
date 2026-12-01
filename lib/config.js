/**
 * 插件配置（M1）
 *
 * 为什么不走 cordis 的 schemastery Config：那需要宿主侧的 schemastery 包，
 * 插件装进 profile 后不一定解析得到；而本插件坚持零构建零依赖。所以：
 *   - 配置落 $DSH_HOME/dsh-stock-pet/config.json（自己读写、自己校验、自己出表单）
 *   - 设置页 UI 在 client.js 里，通过 GET/POST /dsh-stock-pet/config 沟通
 * 这个取舍记在 docs/06（ADR-010）。
 *
 * 校验原则：用户手写的配置一律「能不废就不废」—— 认不出的值回落到默认值并记 warning，
 * 绝不因为一个手滑的字段让整个插件起不来。
 */

import fs from "node:fs"
import path from "node:path"
import { configPath, pluginDataDir } from "./paths.js"
import { STRATEGY_IDS } from "./strategies.js"
import { normalizeList } from "./symbols.js"

/** 自选股上限。docs/01 M1 判据是「三市场 20 只」。 */
/**
 * 自选上限。M1 时是 20（够看），M6 加热门榜之后放到 40 ——
 * 因为「榜单上看到想买的，点＋加不进自选」是个死路；源侧单次能带 80 只，40 绰绰有余。
 */
const MAX_WATCHLIST = 40

/** 默认自选：按 ADR-005 建议偏向中低价股 + 美股（20 万本金买不动高价 A 股一手）。 */
const DEFAULT_WATCHLIST = ["us:NVDA", "us:AAPL", "us:TSLA", "sh:600519", "sz:000001", "hk:00700"]

/** 默认配置（docs/01 §11 全表；M1 只用得上行情相关几项，其余先占位）。 */
const DEFAULT_CONFIG = {
	watchlist: DEFAULT_WATCHLIST.map((symbol) => ({ symbol, alias: "" })),
	hotFallback: ["us:NVDA", "us:TSLA", "us:AAPL", "sh:600519", "hk:00700"],
	market: { us: true, cn: true, hk: true },
	initialCash: 200000,
	baseCurrency: "CNY",
	currencyMode: "single",
	fillMode: "semi",
	fees: { commissionPct: 0.025, minCommission: 5, stampTax: 0.05, slippagePct: 0.05 },
	// 汇率（ADR-013）：M2 不接汇率源，1 单位外币 = 多少人民币，用户可改。
	// 只影响「多币种持仓折成本位币」的显示与盈亏，不回溯历史记录。
	fx: { USD: 7.2, HKD: 0.92 },
	decisionTrigger: "manual",
	decisionIntervalMin: 30,
	volatilityThresholdPct: 5,
	// M3：预设策略（零 token）。默认定投 —— 最温和的一档，手动点一次就是「铺一层底仓」。
	strategy: "dca",
	dcaNotional: 5000,
	// M3.5：AI 决策方式。**默认 off —— 一个都不启用**，等用户自己选（docs/13）。
	// 只有下面四档（ENUMS.llmMode 是事实源）：M3.5 曾设想的 "preset" 档没落地、已并入 off，
	// 手写 preset 会被 toEnum 回落成 off 并记一条 warning —— 别再往注释里加回来。
	//   off      不启用（只用预设策略，零 token。默认）
	//   session  复用当前会话模型（走 DSH 的 llm 服务，不另存 key）
	//   provider 选 DSH 模型配置里的某一个 provider/model（含用户自建的自定义接口）
	//   custom   插件自己的自定义接口（OpenAI 兼容 baseURL + model + key）
	llmMode: "off",
	llmProvider: "",
	llmModel: "",
	llmBaseUrl: "",
	llmApiKey: "",
	/** 只让模型说、不让模型下单：订单仍来自预设策略（最便宜的试水方式）。 */
	llmAdvisory: false,
	llmTemperature: 0.4,
	llmMaxTokens: 600,
	/**
	 * 定时/波动触发时允许调模型（默认 false）。
	 * 没勾这一项，自动触发只跑预设策略（零 token）—— 「不自动烧 token」的硬约束（docs/05 运行边界 4）。
	 */
	autoLlmAck: false,
	/** 止盈 / 止损（M4）：相对持仓均价的百分比，0 = 不启用。风控先于策略与模型。 */
	takeProfitPct: 0,
	stopLossPct: 0,
	/**
	 * M4 收尾 · 再平衡策略（strategy=rebalance）：
	 * 每只自选都拉回 nav × targetPositionPct%，偏离超过 rebalanceBandPct 个百分点才动手。
	 * 死区是为了省手续费 —— 不设死区的话每轮都会为几十块钱来回倒。
	 */
	targetPositionPct: 15,
	rebalanceBandPct: 3,
	/**
	 * M4 收尾 · 分批止盈策略（strategy=tiered）：
	 * 浮盈每 +tierStepPct% 卸一档，每档卖持仓的 tierSellPct%（0 = 不启用）。
	 * 已经卸到第几档由账本里 take-profit-tier 的成交条数推出来，不另存状态。
	 */
	tierStepPct: 10,
	tierSellPct: 34,
	/**
	 * 宠物 id：**空 = 自动探测**（读 dsh-pet 的 main-config.jsonc，读不到回落 main）。
	 * 本机实测 id 是 `main`（名字「蓝毛小女仆」），旧文档里的 whale-girl 早就不存在了。
	 */
	petId: "",
	/**
	 * 宠物播报账户的间隔（秒，0 = 关，默认 300 = 每 5 分钟一次）。>0 时每隔这么久把
	 * 「现值 / 收益率 / 持仓」挂到宠物气泡上。
	 * 桌面宠物的「点击」在 dsh-pet 渲染端本地完成、宿主收不到（docs/15 §一.6），
	 * 所以想「一抬眼就看到账户」只能靠主动播报或右键菜单 / 面板点鱼。
	 */
	petSummarySec: 300,
	maxOrdersPerRound: 5,
	maxPositionPct: 30,
	allowShort: false,
	modelSource: "plugin",
	provider: "",
	model: "",
	reasoningEffort: "",
	dailyCallBudget: 20,
	/**
	 * M5 回测：默认回看多少个交易日（面板上可以临时改，这里只是默认值）。
	 * 上限 250 ≈ 一年 —— 再多也只是把同一条曲线拉长，却要等更久、算更多。
	 */
	backtestDays: 60,
	panelDetail: "A",
	/**
	 * 热门榜（M6）：面板里那张「今日成交额榜」。
	 * 只是**发现候选**，不参与估值、不碰账本；点「＋」才把标的写进自选。
	 * 默认开着 —— 自选只有 20 个空位，用户多半想先看看市场在炒什么。
	 */
	hotBoardEnabled: true,
	hotBoardMarket: "cn",
	hotBoardCount: 8,
	petEnabled: true,
	petVoice: false,
	colorScheme: "cn",
	pollIntervalSec: 5,
	showDisclaimer: true,
	petFallback: "auto",
	// 行情条放哪儿：bottom=界面最底端（默认，排在状态栏下面）/ top=界面最顶端 /
	// side=右侧小面板（可收起）/ off=不显示
	// （原「输入框上方」dock 已按用户要求移除）
	tickerPlacement: "bottom",
	// 面板宽度与默认展开状态（「常驻」= true）
	//   side  = 浮层面板，宽 180–460（默认 280）
	//   panel = 挤压主界面的右侧窄栏，宽 160–320（默认 216，窄一点才好常驻）
	sidePanelWidth: 280,
	// M5 收尾：右侧窄栏默认加宽到 260 —— 216 时内容区只剩 190px，
	// 「决策卡标题 + 按钮」同行会被挤成两行（面板改成宽度自适应，但底子也别太窄）
	panelWidth: 260,
	// 右侧把手在窗口高度上的位置（百分比）：用户拖动后记住，5–95 之间
	railY: 50,
	sidePanelPinned: true,
}

const ENUMS = {
	baseCurrency: ["CNY", "USD", "HKD"],
	// 只留两档真实现了的（M5 收尾）：notional / usd 是早期占位，
	// 没有一个 code path 会读它们 —— 留着只会让人以为「填了就会变」。
	currencyMode: ["single", "per-market"],
	fillMode: ["simple", "semi", "real"],
	decisionTrigger: ["manual", "session-open-close", "interval", "volatility"],
	strategy: STRATEGY_IDS,
	llmMode: ["off", "session", "provider", "custom"],
	modelSource: ["plugin", "session"],
	panelDetail: ["A", "B", "C", "D", "E"],
	hotBoardMarket: ["cn", "hk", "us"],
	tickerPlacement: ["top", "bottom", "side", "panel", "off"],
	colorScheme: ["cn", "us"],
	petFallback: ["auto", "off"],
}

/** 深拷贝默认配置，避免调用方改到模块级常量。 */
function defaults() {
	return JSON.parse(JSON.stringify(DEFAULT_CONFIG))
}

/** 数字夹取；非法值保持 fallback（不写 0，0 往往意味着「用户想关掉」）。 */
function clampNumber(value, min, max, fallback) {
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) return fallback
	return Math.min(max, Math.max(min, parsed))
}

/** 布尔宽松解析："false" / 0 / "off" 都当 false。 */
function toBool(value, fallback) {
	if (typeof value === "boolean") return value
	if (typeof value === "number") return value !== 0
	if (typeof value === "string") {
		const text = value.trim().toLowerCase()
		if (["true", "1", "yes", "on"].includes(text)) return true
		if (["false", "0", "no", "off"].includes(text)) return false
	}
	return fallback
}

/** 枚举校验；认不出就回落默认值。 */
function toEnum(value, allowed, fallback) {
	return allowed.includes(value) ? value : fallback
}

/**
 * 收口自选股：字符串数组或 { symbol, alias } 数组都能吃。
 * @returns {{ watchlist: Array<{symbol: string, alias: string}>, rejected: any[] }}
 */
function sanitizeWatchlist(input, warnings) {
	const items = Array.isArray(input) ? input : []
	const entries = []
	const rejected = []
	for (const item of items) {
		const raw = typeof item === "string" ? item : item && typeof item === "object" ? item.symbol : null
		if (!raw) {
			rejected.push({ input: item, reason: "no-symbol" })
			continue
		}
		const normalized = normalizeList([raw])
		if (!normalized.symbols.length) {
			rejected.push({ input: raw, reason: normalized.rejected[0]?.reason ?? "bad-symbol" })
			continue
		}
		const symbol = normalized.symbols[0]
		const alias = typeof item === "object" && typeof item.alias === "string" ? item.alias.trim().slice(0, 24) : ""
		entries.push({ symbol, alias })
	}
	// 去重：同 symbol 只留第一条（保留用户写的 alias）
	const seen = new Set()
	const watchlist = []
	for (const entry of entries) {
		if (seen.has(entry.symbol)) continue
		seen.add(entry.symbol)
		watchlist.push(entry)
	}
	if (watchlist.length > MAX_WATCHLIST) warnings.push("自选股超过 " + MAX_WATCHLIST + " 只，已截断（自选上限）")
	return { watchlist: watchlist.slice(0, MAX_WATCHLIST), rejected }
}

/**
 * 把任意输入收口成合法配置。
 * @param {any} input 磁盘上的或前端提交的对象
 * @param {{ base?: any }} [options] base 用来做「只改一个字段」的合并
 */
function sanitizeConfig(input, options = {}) {
	const base = options.base ?? defaults()
	const source = input && typeof input === "object" ? input : {}
	const warnings = []
	const config = { ...base }

	const watchlistInput = source.watchlist !== undefined ? source.watchlist : base.watchlist
	const watch = sanitizeWatchlist(watchlistInput, warnings)
	config.watchlist = watch.watchlist
	if (watch.rejected.length) warnings.push("忽略了 " + watch.rejected.length + " 个认不出的自选代码")

	const hot = sanitizeWatchlist(source.hotFallback !== undefined ? source.hotFallback : base.hotFallback, warnings)
	config.hotFallback = hot.watchlist.map((entry) => entry.symbol)

	const marketInput = source.market && typeof source.market === "object" ? source.market : base.market
	config.market = {
		us: toBool(marketInput.us, base.market.us),
		cn: toBool(marketInput.cn, base.market.cn),
		hk: toBool(marketInput.hk, base.market.hk),
	}

	config.initialCash = clampNumber(source.initialCash ?? base.initialCash, 0, 1e12, base.initialCash)
	config.baseCurrency = toEnum(source.baseCurrency, ENUMS.baseCurrency, base.baseCurrency)
	config.currencyMode = toEnum(source.currencyMode, ENUMS.currencyMode, base.currencyMode)
	config.fillMode = toEnum(source.fillMode, ENUMS.fillMode, base.fillMode)

	const feesInput = source.fees && typeof source.fees === "object" ? source.fees : base.fees
	config.fees = {
		commissionPct: clampNumber(feesInput.commissionPct ?? base.fees.commissionPct, 0, 5, base.fees.commissionPct),
		minCommission: clampNumber(feesInput.minCommission ?? base.fees.minCommission, 0, 1000, base.fees.minCommission),
		stampTax: clampNumber(feesInput.stampTax ?? base.fees.stampTax, 0, 5, base.fees.stampTax),
		slippagePct: clampNumber(feesInput.slippagePct ?? base.fees.slippagePct, 0, 5, base.fees.slippagePct),
	}

	const fxInput = source.fx && typeof source.fx === "object" ? source.fx : base.fx
	config.fx = {
		USD: clampNumber(fxInput.USD ?? base.fx.USD, 0.01, 1000, base.fx.USD),
		HKD: clampNumber(fxInput.HKD ?? base.fx.HKD, 0.01, 1000, base.fx.HKD),
	}

	config.decisionTrigger = toEnum(source.decisionTrigger, ENUMS.decisionTrigger, base.decisionTrigger)
	config.strategy = toEnum(source.strategy, ENUMS.strategy, base.strategy)
	config.dcaNotional = clampNumber(source.dcaNotional ?? base.dcaNotional, 100, 1e7, base.dcaNotional)
	config.llmMode = toEnum(source.llmMode, ENUMS.llmMode, base.llmMode)
	config.llmProvider = typeof source.llmProvider === "string" ? source.llmProvider.slice(0, 80) : base.llmProvider
	config.llmModel = typeof source.llmModel === "string" ? source.llmModel.slice(0, 120) : base.llmModel
	config.llmBaseUrl = typeof source.llmBaseUrl === "string" ? source.llmBaseUrl.slice(0, 300) : base.llmBaseUrl
	config.llmApiKey = typeof source.llmApiKey === "string" ? source.llmApiKey.slice(0, 300) : base.llmApiKey
	config.llmAdvisory = toBool(source.llmAdvisory, base.llmAdvisory)
	config.llmTemperature = clampNumber(source.llmTemperature ?? base.llmTemperature, 0, 2, base.llmTemperature)
	config.autoLlmAck = toBool(source.autoLlmAck, base.autoLlmAck)
	config.takeProfitPct = clampNumber(source.takeProfitPct ?? base.takeProfitPct, 0, 1000, base.takeProfitPct)
	config.stopLossPct = clampNumber(source.stopLossPct ?? base.stopLossPct, 0, 100, base.stopLossPct)
	config.targetPositionPct = clampNumber(source.targetPositionPct ?? base.targetPositionPct, 1, 100, base.targetPositionPct)
	config.rebalanceBandPct = clampNumber(source.rebalanceBandPct ?? base.rebalanceBandPct, 0, 50, base.rebalanceBandPct)
	config.tierStepPct = clampNumber(source.tierStepPct ?? base.tierStepPct, 0, 1000, base.tierStepPct)
	config.tierSellPct = clampNumber(source.tierSellPct ?? base.tierSellPct, 1, 100, base.tierSellPct)
	config.petId = typeof source.petId === "string" && source.petId.trim() ? source.petId.trim().slice(0, 60) : base.petId
	config.petSummarySec = clampNumber(source.petSummarySec ?? base.petSummarySec, 0, 3600, base.petSummarySec)
	config.backtestDays = clampNumber(source.backtestDays ?? base.backtestDays, 2, 250, base.backtestDays)
	config.llmMaxTokens = clampNumber(source.llmMaxTokens ?? base.llmMaxTokens, 100, 4000, base.llmMaxTokens)
	config.decisionIntervalMin = clampNumber(source.decisionIntervalMin ?? base.decisionIntervalMin, 1, 1440, base.decisionIntervalMin)
	config.volatilityThresholdPct = clampNumber(source.volatilityThresholdPct ?? base.volatilityThresholdPct, 0.5, 50, base.volatilityThresholdPct)
	config.maxOrdersPerRound = clampNumber(source.maxOrdersPerRound ?? base.maxOrdersPerRound, 1, 20, base.maxOrdersPerRound)
	config.maxPositionPct = clampNumber(source.maxPositionPct ?? base.maxPositionPct, 1, 100, base.maxPositionPct)
	config.allowShort = toBool(source.allowShort, base.allowShort)
	config.modelSource = toEnum(source.modelSource, ENUMS.modelSource, base.modelSource)
	config.provider = typeof source.provider === "string" ? source.provider.slice(0, 80) : base.provider
	config.model = typeof source.model === "string" ? source.model.slice(0, 120) : base.model
	config.reasoningEffort = typeof source.reasoningEffort === "string" ? source.reasoningEffort.slice(0, 40) : base.reasoningEffort
	config.dailyCallBudget = clampNumber(source.dailyCallBudget ?? base.dailyCallBudget, 0, 1000, base.dailyCallBudget)
	config.panelDetail = toEnum(source.panelDetail, ENUMS.panelDetail, base.panelDetail)
	config.hotBoardEnabled = toBool(source.hotBoardEnabled, base.hotBoardEnabled)
	config.hotBoardMarket = toEnum(source.hotBoardMarket, ENUMS.hotBoardMarket, base.hotBoardMarket)
	config.hotBoardCount = clampNumber(source.hotBoardCount ?? base.hotBoardCount, 3, 20, base.hotBoardCount)
	config.petEnabled = toBool(source.petEnabled, base.petEnabled)
	config.petVoice = toBool(source.petVoice, base.petVoice)
	config.colorScheme = toEnum(source.colorScheme, ENUMS.colorScheme, base.colorScheme)
	// 盘中 3-5s / 休市 60s（docs/01 §5）由路由层挑 TTL；这里只控制前端轮询间隔
	config.pollIntervalSec = clampNumber(source.pollIntervalSec ?? base.pollIntervalSec, 2, 300, base.pollIntervalSec)
	config.showDisclaimer = toBool(source.showDisclaimer, base.showDisclaimer)
	config.tickerPlacement = toEnum(source.tickerPlacement, ENUMS.tickerPlacement, base.tickerPlacement)
	config.sidePanelWidth = clampNumber(source.sidePanelWidth ?? base.sidePanelWidth, 180, 460, base.sidePanelWidth)
	config.sidePanelPinned = toBool(source.sidePanelPinned, base.sidePanelPinned)
	config.panelWidth = clampNumber(source.panelWidth ?? base.panelWidth, 160, 320, base.panelWidth)
	config.railY = clampNumber(source.railY ?? base.railY, 5, 95, base.railY)
	config.petFallback = toEnum(source.petFallback, ENUMS.petFallback, base.petFallback)

	return { config, warnings, rejected: watch.rejected }
}

/** 自选 -> 纯 symbol 列表。 */
function watchSymbols(config) {
	const list = Array.isArray(config?.watchlist) ? config.watchlist : []
	return list.map((entry) => (typeof entry === "string" ? entry : entry?.symbol)).filter(Boolean)
}

/** 按市场开关过滤（market.us / .cn / .hk 三档）。 */
function filterByMarket(symbols, marketSwitches) {
	const switches = marketSwitches ?? { us: true, cn: true, hk: true }
	return symbols.filter((symbol) => {
		if (symbol.startsWith("us:")) return switches.us !== false
		if (symbol.startsWith("sh:") || symbol.startsWith("sz:")) return switches.cn !== false
		if (symbol.startsWith("hk:")) return switches.hk !== false
		return true
	})
}

/**
 * 读配置。文件不存在 = 首次运行，直接给默认值（**不在读的时候写盘**）。
 * 磁盘 / JSON 出问题一律回落默认值 + warning，绝不抛。
 */
function loadConfig(log = console) {
	const file = configPath()
	let raw
	try {
		raw = fs.readFileSync(file, "utf8")
	} catch (error) {
		if (error?.code !== "ENOENT") log?.warn?.("[dsh-stock-pet] 读配置失败，改用默认值:", error?.message ?? error)
		return { config: defaults(), warnings: [], file, existed: false }
	}
	let parsed
	try {
		parsed = JSON.parse(raw)
	} catch (error) {
		log?.warn?.("[dsh-stock-pet] 配置不是合法 JSON，改用默认值:", error?.message ?? error)
		return { config: defaults(), warnings: ["配置文件损坏，已改用默认值"], file, existed: true }
	}
	const result = sanitizeConfig(parsed)
	return { config: result.config, warnings: result.warnings, file, existed: true }
}

/**
 * 原子写配置：同目录临时文件 -> fsync -> rename（docs/01 §5 store、docs/03 §二 e）。
 * 半路断电最多留下一个 .tmp，不会把好的配置写坏。
 */
function saveConfig(config) {
	const dir = pluginDataDir()
	fs.mkdirSync(dir, { recursive: true })
	const file = configPath()
	const tmp = path.join(dir, "config.json." + process.pid + ".tmp")
	const text = JSON.stringify(config, null, "  ") + String.fromCharCode(10)
	const fd = fs.openSync(tmp, "w")
	try {
		fs.writeFileSync(fd, text, "utf8")
		fs.fsyncSync(fd)
	} finally {
		fs.closeSync(fd)
	}
	fs.renameSync(tmp, file)
	return { file, bytes: Buffer.byteLength(text) }
}

/** 深度合并「补丁式」配置：只覆盖传进来的键（设置页只提交改动过的那几个字段）。 */
function mergePatch(base, patch) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base
	const merged = { ...base }
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) continue
		const baseValue = base[key]
		if (value && typeof value === "object" && !Array.isArray(value) && baseValue && typeof baseValue === "object" && !Array.isArray(baseValue)) {
			merged[key] = mergePatch(baseValue, value)
		} else {
			merged[key] = value
		}
	}
	return merged
}

export {
	DEFAULT_CONFIG,
	DEFAULT_WATCHLIST,
	ENUMS,
	MAX_WATCHLIST,
	defaults,
	filterByMarket,
	loadConfig,
	mergePatch,
	sanitizeConfig,
	saveConfig,
	watchSymbols,
}
