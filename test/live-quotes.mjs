/**
 * 真机联调（可选，会出网）：用真降级链抓一批三市场行情，打印结果。
 *
 * 打的是白名单里的三家：东财 push2 / 腾讯 qt.gtimg.cn / 新浪 hq.sinajs.cn（docs/05 运行边界 1）。
 * 跑法：node test/live-quotes.mjs [us:NVDA,sh:600519,...]
 */
import { DEFAULT_SOURCES, createFeedChain } from "../lib/feeds/chain.js"
import { marketSnapshot } from "../lib/session.js"
import { normalizeList } from "../lib/symbols.js"

const DEFAULT = [
	"us:NVDA",
	"us:AAPL",
	"us:TSLA",
	"us:MSFT",
	"us:META",
	"sh:600519",
	"sh:601318",
	"sh:600036",
	"sz:000001",
	"sz:300750",
	"sz:002594",
	"hk:00700",
	"hk:09988",
	"hk:03690",
	"hk:01810",
	"hk:00941",
	"sh:510300",
	"sz:159915",
	"us:AMD",
	"us:COIN",
]

const input = process.argv[2] ? process.argv[2].split(",") : DEFAULT
const { symbols, rejected } = normalizeList(input)
if (rejected.length) console.warn("被拒绝的代码:", rejected)

// DSP_ONLY_SOURCE=tencent|sina 可以单独验证兜底源（正常情况不会走到它们）
const only = process.env.DSP_ONLY_SOURCE
const sources = only ? DEFAULT_SOURCES.filter((source) => source.id === only) : DEFAULT_SOURCES
if (only && !sources.length) throw new Error("未知源: " + only + "（可选 eastmoney / tencent / sina）")
const chain = createFeedChain({ sources })
const startedAt = Date.now()
const result = await chain.getQuotes(symbols, { ttlMs: 0 })
const elapsed = Date.now() - startedAt

const markets = marketSnapshot()
console.log("时段:", ["us", "cn", "hk"].map((key) => key + "=" + markets[key].label).join(" · "))
console.log("耗时:", elapsed + "ms", "| 抓取:", result.quotes.filter((quote) => !quote.stale).length + "/" + result.quotes.length, "| 陈旧:", result.stale)
console.log("源:", result.sources.map((source) => source.label + (source.ok ? " ok " + source.ms + "ms/" + source.count : " FAIL " + source.error)).join(" · "))
console.log("")
for (const quote of result.quotes) {
	const pad = (text, width) => String(text).padEnd(width)
	console.log(
		pad(quote.symbol, 10),
		pad(quote.name || "—", 10),
		pad(quote.price === null ? "—" : quote.price.toFixed(quote.digits ?? 2), 12),
		pad(quote.changePct === null ? "—" : quote.changePct.toFixed(2) + "%", 9),
		pad(quote.currency, 5),
		pad(quote.source, 10),
		quote.stale ? "STALE(" + quote.staleReason + ")" : "live",
	)
}
console.log("")
console.log("缺失:", result.missing.length ? result.missing.join(",") : "无")
console.log("自检:", JSON.stringify(chain.inspect()))
// 有缺失就非 0 退出，接 CI 也不至于绿灯骗人
process.exitCode = result.missing.length ? 1 : 0
