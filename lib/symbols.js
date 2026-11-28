/**
 * 标的 ID 归一化（M1）
 *
 * 内部唯一形态（docs/01 §6）：
 *   us:NVDA / sh:600519 / sz:000001 / hk:00700
 * 外部输入则什么花样都有：用户在设置里手敲 "600519"、从别人那儿抄来 "NVDA.US"、
 * 或直接是 "hk00700"。这一层把全部形态收口成一个 id，别处不再自己拼字符串。
 *
 * 三家行情源的代码形态完全不同（东财 secid / 腾讯前缀 / 新浪前缀），
 * 映射也放这里，避免 parser 各自带一份前缀表（docs/02「必踩的坑·前缀表」）。
 */

/**
 * 市场元数据。secid 是东财的市场号（0 深 / 1 沪 / 105 NASDAQ / 106 NYSE / 107 AMEX / 116 港股）。
 * digits 是该市场的**默认显示小数位**，只在源没给出小数位时兜底：
 * 东财会带 f1（真实小数位，ETF / 低价股可能是 3 位），腾讯与新浪不带，就得靠这里的默认值。
 */
const MARKETS = {
	us: { id: "us", label: "美股", currency: "USD", timeZone: "America/New_York", secid: 105, digits: 2 },
	sh: { id: "sh", label: "沪市", currency: "CNY", timeZone: "Asia/Shanghai", secid: 1, digits: 2 },
	sz: { id: "sz", label: "深市", currency: "CNY", timeZone: "Asia/Shanghai", secid: 0, digits: 2 },
	hk: { id: "hk", label: "港股", currency: "HKD", timeZone: "Asia/Hong_Kong", secid: 116, digits: 3 },
}

/** 市场别名 -> 规范市场 id。 */
const MARKET_ALIASES = {
	us: "us", usa: "us", nasdaq: "us", nyse: "us", amex: "us", "美股": "us",
	sh: "sh", ss: "sh", sse: "sh", "沪": "sh", "上证": "sh",
	sz: "sz", szse: "sz", "深": "sz", "深证": "sz",
	hk: "hk", hkex: "hk", "港": "hk", "港股": "hk",
}

/** 6 位数字里属于上交所的前缀（6 主板 / 9 B股 / 5 基金）。 */
const SH_PREFIXES = ["6", "9", "5"]
/** 深交所前缀（0 主板 / 3 创业板 / 2 B股）。 */
const SZ_PREFIXES = ["0", "2", "3"]
/** 北交所前缀；本插件不支持，明确拒绝而不是猜成深市。 */
const BJ_PREFIXES = ["4", "8"]

export { MARKETS, MARKET_ALIASES }

/** 失败结果。所有解析函数共用这一形状，调用方永远不用 try/catch。 */
function fail(reason, detail) {
	return { ok: false, reason, detail: detail ?? null }
}

/** 市场 id 是否受支持。 */
function isMarket(value) {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(MARKETS, value)
}

/** 取市场元数据；未知市场返回 null（不抛）。 */
function marketMeta(market) {
	return isMarket(market) ? MARKETS[market] : null
}

/** 按市场把代码规整成标准写法，顺便做严格校验。 */
function normalizeCode(market, rawCode) {
	const code = String(rawCode ?? "").trim()
	if (!code) return fail("empty-code")
	if (market === "us") {
		// 美股代码：字母开头，允许数字（例：NVDA / BRK.B 之类带点的暂不收，避免和 "600519.SH" 混淆）
		const upper = code.toUpperCase()
		if (!/^[A-Z][A-Z0-9]{0,9}$/.test(upper)) return fail("bad-us-code", code)
		return { ok: true, code: upper }
	}
	if (market === "hk") {
		// 港股写法 700 / 0700 / 00700 都有人用，统一补到 5 位
		if (!/^\d{1,5}$/.test(code)) return fail("bad-hk-code", code)
		return { ok: true, code: code.padStart(5, "0") }
	}
	// sh / sz
	if (!/^\d{6}$/.test(code)) return fail("bad-a-code", code)
	return { ok: true, code }
}

/** 6 位 A 股代码推交易所。推不出来（或北交所）就明确失败。 */
function inferAMarket(code) {
	const head = code.slice(0, 1)
	if (SH_PREFIXES.includes(head)) return { ok: true, market: "sh" }
	if (SZ_PREFIXES.includes(head)) return { ok: true, market: "sz" }
	if (BJ_PREFIXES.includes(head)) return fail("unsupported-market", "bj:" + code)
	return fail("unknown-a-market", code)
}

/**
 * 把任意输入收口成 { ok, symbol, market, code }。
 * 认得的形态：
 *   us:NVDA · US:NVDA · NVDA.US · nvda · NVDA
 *   sh600519 · 600519.SH · 600519.ss · 600519（按前缀推交易所）
 *   hk00700 · 00700.HK · 00700（5 位数字）
 * @param {string} input
 */
function normalizeSymbol(input) {
	if (typeof input !== "string") return fail("not-a-string", typeof input)
	const raw = input.trim().replace(/\s+/g, "")
	if (!raw) return fail("empty")
	if (raw.length > 24) return fail("too-long", raw)

	// 1) 后缀写法：600519.SH / NVDA.US / 00700.HK
	const suffix = raw.match(/^([A-Za-z0-9]{1,12})[.:]([A-Za-z]{2,6})$/)
	if (suffix) {
		const market = MARKET_ALIASES[suffix[2].toLowerCase()]
		if (market) return finish(market, suffix[1])
		// 不认识的“后缀”（例如 BRK.B）继续往下走，不在这里武断失败
	}

	// 2) 前缀写法：us:NVDA / sh600519 / hk:00700
	const prefix = raw.match(/^([A-Za-z]{2,6}|[\u4e00-\u9fa5]{1,2})[:_\-]?([A-Za-z0-9]{1,12})$/)
	if (prefix) {
		const market = MARKET_ALIASES[prefix[1].toLowerCase()]
		if (market) return finish(market, prefix[2])
	}

	// 3) 裸数字：5 位当港股，6 位按前缀推 A 股交易所
	if (/^\d+$/.test(raw)) {
		if (raw.length === 5) return finish("hk", raw)
		if (raw.length === 4) return finish("hk", raw)
		if (raw.length === 6) {
			const inferred = inferAMarket(raw)
			if (!inferred.ok) return inferred
			return finish(inferred.market, raw)
		}
		return fail("bad-length", raw)
	}

	// 4) 裸字母：当美股
	if (/^[A-Za-z][A-Za-z0-9]{0,9}$/.test(raw)) return finish("us", raw)

	return fail("unrecognized", raw)
}

/** 校验 + 拼出规范 id。 */
function finish(market, code) {
	if (!isMarket(market)) return fail("unknown-market", market)
	const coded = normalizeCode(market, code)
	if (!coded.ok) return coded
	return { ok: true, symbol: market + ":" + coded.code, market, code: coded.code }
}

/** 宽容解析：已规范 id 直接拆，未规范的（"600519" / "nvda"）先归一化。非法返回 null。 */
function resolveSymbol(input) {
	const direct = parseSymbol(input)
	if (direct) return direct
	const normalized = normalizeSymbol(input)
	return normalized.ok ? { market: normalized.market, code: normalized.code } : null
}

/** 已规范 id -> { market, code }；非法返回 null。 */
function parseSymbol(symbol) {
	if (typeof symbol !== "string") return null
	const at = symbol.indexOf(":")
	if (at <= 0) return null
	const market = symbol.slice(0, at)
	const code = symbol.slice(at + 1)
	if (!isMarket(market) || !code) return null
	return { market, code }
}

/** 是否已规范的合法 id。 */
function isSymbol(value) {
	return typeof value === "string" && parseSymbol(value) !== null
}

/** 批量归一化 + 去重（保持输入顺序）。返回 { symbols, rejected }。 */
function normalizeList(list) {
	const symbols = []
	const rejected = []
	const seen = new Set()
	const items = Array.isArray(list) ? list : []
	for (const item of items) {
		const result = normalizeSymbol(item)
		if (!result.ok) {
			rejected.push({ input: item, reason: result.reason })
			continue
		}
		if (seen.has(result.symbol)) continue
		seen.add(result.symbol)
		symbols.push(result.symbol)
	}
	return { symbols, rejected }
}

/** 市场 id -> 币种；未知返回 null。 */
function currencyOf(symbol) {
	const parsed = resolveSymbol(symbol)
	return parsed ? MARKETS[parsed.market].currency : null
}

/** 市场 id -> 展示名。 */
function marketLabel(symbol) {
	const parsed = resolveSymbol(symbol)
	return parsed ? MARKETS[parsed.market].label : "未知"
}

/**
 * 东财 secid 候选列表。
 * 美股没有交易所信息时返回 105/106/107 三个候选 —— 实测（docs/02）错的市场号只会返回 null，
 * 不会返回别人的数据，所以一次请求带三个候选是安全的；命中后由调用方缓存交易所。
 * @param {string} symbol
 * @param {number|null} knownSecid 已知的美股市场号（105/106/107）
 * @returns {string[]} 形如 ["105.NVDA"]
 */
function eastmoneySecids(symbol, knownSecid) {
	const parsed = resolveSymbol(symbol)
	if (!parsed) return []
	const meta = MARKETS[parsed.market]
	if (parsed.market !== "us") return [meta.secid + "." + parsed.code]
	const exchange = knownSecid ?? meta.secid
	if (exchange === meta.secid && knownSecid == null) {
		return [105, 106, 107].map((id) => id + "." + parsed.code)
	}
	return [exchange + "." + parsed.code]
}

/** 东财 f13 市场号 -> 内部市场 id（美股统一归 us，只用来缓存交易所）。 */
function marketFromSecid(secid) {
	const value = Number(secid)
	if (value === 1) return "sh"
	if (value === 0) return "sz"
	if (value === 116) return "hk"
	if (value === 105 || value === 106 || value === 107) return "us"
	return null
}

/** 腾讯行情代码：usNVDA / sh600519 / sz000001 / hk00700。 */
function tencentCode(symbol) {
	const parsed = resolveSymbol(symbol)
	if (!parsed) return null
	if (parsed.market === "us") return "us" + parsed.code
	return parsed.market + parsed.code
}

/** 新浪行情代码：gb_nvda / sh600519 / sz000001 / rt_hk00700（三市场三种前缀，别抽公共的）。 */
function sinaCode(symbol) {
	const parsed = resolveSymbol(symbol)
	if (!parsed) return null
	if (parsed.market === "us") return "gb_" + parsed.code.toLowerCase()
	if (parsed.market === "hk") return "rt_hk" + parsed.code
	return parsed.market + parsed.code
}

export {
	currencyOf,
	eastmoneySecids,
	inferAMarket,
	isMarket,
	isSymbol,
	marketFromSecid,
	marketLabel,
	marketMeta,
	normalizeCode,
	normalizeList,
	normalizeSymbol,
	parseSymbol,
	resolveSymbol,
	sinaCode,
	tencentCode,
}
