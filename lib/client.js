/**
 * dsh-stock-pet —— 浏览器半侧（M1 行情）
 *
 * 三处入口（槽位是 2026-11-29 用 live Slots Inspector 取证后定的，见 docs/03 §a2）：
 *   1. conversation.input.dock 输入框上方那条 ticker（每只轮播 3 秒）
 *   2. sidebarRightTabs.register 建 tab 类型 + sidebar.right.pane.tab 渲面板
 *   3. settings.section        设置卡片（自选股 / 市场开关 / 轮询 / 免责声明）
 *
 * ADR-009 的兜底仍在这里：面板里有一块「宠物区」，按宿主返回的 renderMode 二选一 ——
 *   pet   → dsh-pet 在线，表演交给大肥鱼，我们只写一行状态（不双画）
 *   inline→ 探测不到 dsh-pet，自己画一条 🐟 + 气泡
 *
 * 打包形态：window.__ModuleLoader__.load({ id, factory })，
 * factory(require) 返回 { name, apply }。
 *
 * ⚠️ 纯娱乐模拟盘 · 不构成投资建议（docs/01 §0、ADR-008）。
 */

/**
 * 诊断钩子：把加载过程打到宿主的 /dsh-stock-pet/__boot（宿主侧内存环形缓冲，重启清空）。
 * 只用来回答「模块明明在 web 插件表里，页面上为什么一点注册都没有」。
 * 只发 stage + 一小段文本，不含任何用户数据。
 *
 * ⚠️ 这段必须**能被重复求值**：DSH 的客户端 HMR 在插件重载时会把同一个 bundle 再交给页面
 * eval 一次。原来是顶层 `const dspTrace = ...`，第二次求值直接
 * `SyntaxError: Identifier 'dspTrace' has already been declared`，整个客户端半侧停在旧版本上
 * （2026-12-01 真机撞到，见 docs/11 §四）。改成 var + window 单例：
 * 重复求值复用同一个实例，事件钩子只挂一次。
 */
var dspTrace =
	(typeof window !== "undefined" && window.__dshStockPetTrace) ||
	(() => {
		const url = "/dsh-stock-pet/__boot"
		let budget = 12 // 打点总量上限，避免全局 error 钩子长期往宿主灌噪音
		return (stage, detail) => {
			if (budget <= 0) return
			budget -= 1
			try {
				fetch(url, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ stage: String(stage), detail: String(detail ?? "").slice(0, 700) }),
					keepalive: true,
				}).catch(() => {})
			} catch {
				// 打点不许把插件带崩
			}
		}
	})()

if (typeof window !== "undefined") window.__dshStockPetTrace = dspTrace

dspTrace(
	"module.start",
	"baseURI=" + (typeof document === "undefined" ? "-" : document.baseURI) + " loader=" + (typeof window === "undefined" ? "no-window" : typeof window.__ModuleLoader__),
)

try {
	if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !window.__dshStockPetHooked) {
		window.__dshStockPetHooked = true
		window.addEventListener("error", (event) => {
			dspTrace("window.error", (event?.message ?? "") + " @" + (event?.filename ?? "") + ":" + (event?.lineno ?? ""))
		})
		window.addEventListener("unhandledrejection", (event) => {
			const reason = event?.reason
			dspTrace("unhandledrejection", String(reason?.stack ?? reason))
		})
	}
} catch (error) {
	dspTrace("hook.failed", error?.message)
}

window.__ModuleLoader__.load({
	id: "dsh-stock-pet",
	factory: (require) => {
		const module = { exports: {} }
		const exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" })

		dspTrace("factory.enter", "开始求值 factory")
		let react
		try {
			react = require("react")
			dspTrace("factory.react", typeof react?.createElement)
		} catch (error) {
			dspTrace("factory.react.failed", String(error?.stack ?? error))
			throw error
		}
		const h = react.createElement

		const PLUGIN = "dsh-stock-pet"
		/** 右侧栏 tab 的类型 id：既用于 sidebarRightTabs.register 的 id/kind，也用作 pane.tab 的 key。 */
		const TAB_ID = "dsh-stock-pet"
		const TAB_KIND = "dsh-stock-pet"
		/** 行情条可选的显示形态（与 config.tickerPlacement 一并校验，见 lib/config.js 的 ENUMS）。 */
		const PLACEMENTS = [
			{ id: "bottom", label: "界面最底端（状态栏下面）" },
			{ id: "top", label: "界面最顶端" },
			{ id: "panel", label: "右侧窄栏（挤压主界面 · 可收起）" },
			{ id: "side", label: "右侧浮层（盖在界面上）" },
			{ id: "off", label: "不显示" },
		]
		/** 右侧把手宽度：展开/收起两种状态下都占这一条，主界面让出来给它。 */
		const HANDLE_PX = 20
		/**
		 * 窄栏从窗口顶端往下这么多开始 —— 上面那条是宿主的标题栏（应用／编辑菜单 +
		 * 最小化/最大化/关闭），面板从 y=0 起会正好压住那三个按钮，收起按钮也会被挡着点不到。
		 */
		const PANEL_TOP_PX = 48
		/** 底/顶形态占的高度（px）：body 补同样多的内边距，状态栏才会让开而不是被盖住。 */
		const TICKER_STRIP_PX = 24
		const PING_URL = "/dsh-stock-pet/ping"
		const CAPS_URL = "/dsh-stock-pet/capabilities"
		const SNAPSHOT_URL = "/dsh-stock-pet/snapshot"
		const CONFIG_URL = "/dsh-stock-pet/config"
		const ORDER_URL = "/dsh-stock-pet/order"
		const HISTORY_URL = "/dsh-stock-pet/history"
		const CASH_URL = "/dsh-stock-pet/cash"
		const RESET_URL = "/dsh-stock-pet/reset"
		const DECIDE_URL = "/dsh-stock-pet/decide"
		const LLM_URL = "/dsh-stock-pet/llm"
		const LLM_TEST_URL = "/dsh-stock-pet/llm/test"
		// M5：历史日线缩略图 / 回测（两个零 token 的只读接口）
		const HOT_URL = "/dsh-stock-pet/hot"
		const LOOKUP_URL = "/dsh-stock-pet/lookup"
		const KLINE_URL = "/dsh-stock-pet/kline"
		const BACKTEST_URL = "/dsh-stock-pet/backtest"
		/** 触发方式兜底（宿主 lib/trigger.js 是唯一事实源；这里只在宿主没响应时让下拉不空着）。 */
		const TRIGGER_FALLBACK = [
			{ id: "manual", label: "手动", describe: "只有你点的时候才决策。" },
			{ id: "interval", label: "定时", describe: "每 N 分钟跑一轮（只在开市时）。" },
			{ id: "session-open-close", label: "开收盘", describe: "某市场开盘或收盘时跑一轮。" },
			{ id: "volatility", label: "波动", describe: "自选出现 ±X% 的急涨急跌才跑。" },
		]
		/**
		 * 决策方式兜底（正常从 /llm 的 modes 字段拿，宿主 lib/llm.js 是唯一事实源）。
		 * 默认 off —— 装完一个都不启用，等用户自己选（docs/13）。
		 */
		const LLM_MODE_FALLBACK = [
			{ id: "off", label: "不启用", describe: "只用预设策略，零 token。装完默认就是这一档。" },
			{ id: "session", label: "复用会话模型", describe: "跟随你在 DSH 里选的模型，走 DSH 的 llm 服务，不另存 key。" },
			{ id: "provider", label: "选 DSH 模型分组", describe: "从「设置 → 模型」那几组里挑一个（含你自己加的自定义接口）。" },
			{ id: "custom", label: "自定义接口", describe: "填 baseURL / model / key，直连 OpenAI 兼容端点。" },
		]
		/**
		 * 策略表兜底：正常从 /snapshot 的 strategies 字段拿（宿主 strategies.js 是唯一事实源），
		 * 这里只在宿主没响应时让下拉不至于空着。id 必须与 lib/strategies.js 一致。
		 */
		const STRATEGY_FALLBACK = [
			{ id: "dca", label: "定投", describe: "给还没持仓的自选各买一笔固定金额" },
			{ id: "momentum", label: "动量", describe: "追当日涨幅最大的两只" },
			{ id: "reversion", label: "均值回归", describe: "捡当日跌超 2% 的前两只" },
			{ id: "allin", label: "梭哈", describe: "把现金压在涨幅第一的那只" },
			{ id: "rebalance", label: "再平衡", describe: "卖超配补低配，把每只拉回目标仓位" },
			{ id: "tiered", label: "分批止盈", describe: "浮盈每涨一档卸一层货" },
			{ id: "idle", label: "躺平", describe: "这轮不交易，只看一眼行情" },
		]
		const DISCLAIMER = "模拟盘 · 不构成投资建议"
		const FETCH_TIMEOUT_MS = 5000
		const TICKER_ROTATE_MS = 3000

		/**
		 * 事件 → 气泡文本。M0 的静态表，M3 起由决策/成交流水驱动，
		 * 与 docs/01 §10 的「事件→动作表」共用同一批 key。
		 */
		const BUBBLES = {
			idle: "还没开市，我先趴会儿…",
			thinking: "让我看看盘…",
			filled: "成交了，我记好了 📒",
			rejected: "这单被拒了…气",
			loss: "又绿了，丢人",
			high: "净值新高！",
			closed: "收盘了，睡着了",
			missing: "大肥鱼不在家，我先顶班",
		}

		/** 事件 → 情绪（决定 emoji 的动作）；M4 换 SVG 时直接复用。 */
		const MOODS = { filled: "idle", rejected: "sad", loss: "sad", high: "celebrate", thinking: "idle", closed: "idle", idle: "idle", missing: "idle" }

		/** 取气泡文本；未知事件退回 idle，永不返回 undefined。 */
		function pickBubble(event) {
			return Object.prototype.hasOwnProperty.call(BUBBLES, event) ? BUBBLES[event] : BUBBLES.idle
		}

		/** 取情绪；未知事件退回 idle。 */
		function pickMood(event) {
			return Object.prototype.hasOwnProperty.call(MOODS, event) ? MOODS[event] : "idle"
		}

		// ---------------------------------------------------------------- 纯函数
		// 这几只纯函数导出给 test/client-smoke.mjs 直接断言，不依赖 React。

		/** 价格格式化：按市场小数位；null 显示破折号（绝不显示 0）。 */
		function formatPrice(value, digits) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const places = Number.isInteger(digits) ? digits : 2
			return Number(value).toFixed(places)
		}

		/** 涨跌幅格式化：总是带符号，两位小数。 */
		function formatPct(value) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const rounded = Number(value).toFixed(2)
			return (Number(value) > 0 ? "+" : "") + rounded + "%"
		}

		/** 涨跌额格式化：带符号。 */
		function formatChange(value) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			return (Number(value) > 0 ? "+" : "") + Number(value).toFixed(2)
		}

		/**
		 * 涨跌颜色。A 股/港股「红涨绿跌」，美股「绿涨红跌」，由 colorScheme 决定；
		 * 零涨跌用中性色，避免 0.00% 也被染成红色让人误会。
		 */
		function toneOf(changePct, colorScheme) {
			const value = Number(changePct)
			if (!Number.isFinite(value) || value === 0) return "flat"
			const up = value > 0
			const cnStyle = (colorScheme ?? "cn") === "cn"
			if (cnStyle) return up ? "up" : "down"
			return up ? "down" : "up"
		}

		/** 行情新鲜度：live（本次抓的）/ stale（缓存或陈旧）/ missing（压根没数据）。 */
		function freshnessOf(quote) {
			if (!quote || quote.price === null || quote.price === undefined) return "missing"
			return quote.stale ? "stale" : "live"
		}

		/**
		 * 自选股输入框文本 -> 代码数组。
		 * 支持逗号 / 分号 / 换行 / 空格 / 顿号混合分隔；服务端还会再归一化一次（双保险）。
		 */
		function parseSymbolsText(text) {
			if (typeof text !== "string") return []
			return text
				.split(/[,;\s、，；]+/)
				.map((piece) => piece.trim())
				.filter(Boolean)
		}

		/** 陈旧数据的人话说明：多少秒/分钟前。 */
		function staleLabel(delayMs) {
			const seconds = Math.max(0, Math.round(Number(delayMs ?? 0) / 1000))
			if (seconds < 60) return "数据陈旧 " + seconds + "s"
			return "数据陈旧 " + Math.round(seconds / 60) + "min"
		}


		/**
		 * 一串数值 -> SVG polyline 的 points（viewBox 坐标系，保留两位小数）。
		 *
		 * 零依赖画曲线的唯一必要件：不引图表库（硬约束：不加 npm 依赖），也不碰 canvas
		 * （webview 的 DPR 处理是另一堆坑）。少于两个点就返回空串，让渲染层走
		 * 「还没有点」的文案，而不是画一条假的直线。
		 */
		function sparkPoints(values, width = 180, height = 44, pad = 3) {
			// 先剔 null / undefined 再转数：Number(null) 是 0，直接转会在曲线底部凭空插一个 0 点
			const list = (Array.isArray(values) ? values : [])
				.filter((value) => value !== null && value !== undefined && value !== "")
				.map((value) => Number(value))
				.filter((value) => Number.isFinite(value))
			if (list.length < 2) return ""
			const min = Math.min(...list)
			const max = Math.max(...list)
			const span = max - min || 1
			const innerW = Math.max(1, width - pad * 2)
			const innerH = Math.max(1, height - pad * 2)
			return list
				.map((value, index) => {
					const x = pad + (innerW * index) / (list.length - 1)
					const y = pad + innerH - ((value - min) / span) * innerH
					return Math.round(x * 100) / 100 + "," + Math.round(y * 100) / 100
				})
				.join(" ")
		}

		/**
		 * K 线缩略图的几何：每根 bar 一根竖棍（低到高）+ 一个实体块（开收之间）。
		 *
		 * 涨跌只留 up 标记，颜色交给 CSS（跟随主题与 A 股 / 美股配色）；
		 * 坐标全部在 viewBox 里算好，渲染层只管画。
		 */
		function klineGeometry(bars, width = 180, height = 44, pad = 2) {
			const list = (Array.isArray(bars) ? bars : []).filter(
				(bar) => bar && Number(bar.high) > 0 && Number(bar.low) > 0 && Number(bar.close) > 0,
			)
			if (!list.length) return []
			const high = Math.max(...list.map((bar) => Number(bar.high)))
			const low = Math.min(...list.map((bar) => Number(bar.low)))
			const span = high - low || 1
			const innerW = Math.max(1, width - pad * 2)
			const innerH = Math.max(1, height - pad * 2)
			const slot = innerW / list.length
			const bodyW = Math.max(1, Math.min(4, slot * 0.62))
			const yOf = (value) => Math.round((pad + innerH - ((Number(value) - low) / span) * innerH) * 100) / 100
			return list.map((bar, index) => {
				const open = yOf(bar.open ?? bar.close)
				const close = yOf(bar.close)
				return {
					x: Math.round((pad + slot * index + slot / 2) * 100) / 100,
					bodyW,
					top: Math.min(open, close),
					bodyH: Math.max(0.8, Math.abs(close - open)),
					wickTop: yOf(bar.high),
					wickBottom: yOf(bar.low),
					up: Number(bar.close) >= Number(bar.open),
				}
			})
		}
		/**
		 * 只留「布局/动态值」的内联样式；颜色、材质、hover、focus 全部走 CSS 类
		 * （内联写不了伪类，见下面的 CSS_TEXT）。材质配色一律从宿主主题 token 推导，
		 * 所以跟着当前主题走 —— 包括 catppuccin 那四套配色。
		 */
		const css = {
			wrap: { display: "flex", flexDirection: "column", gap: "8px" },
			row: { display: "flex", alignItems: "center", gap: "6px" },
			spread: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
			field: { display: "flex", flexDirection: "column", gap: "4px" },
			small: { fontSize: "11px", opacity: 0.7 },
			sidePanel: { position: "fixed", top: "56px", right: "0", bottom: "96px", zIndex: 26, overflowY: "auto", overscrollBehavior: "contain" },
			railHandle: { position: "fixed", transform: "translateY(-50%)", zIndex: 28, pointerEvents: "auto" },
			up: { color: "var(--dsw-alias-danger, #d64545)" },
			down: { color: "var(--dsw-alias-success, #2f9e63)" },
			flat: { opacity: 0.72 },
		}
		/** 动作 keyframes 只注入一次；document 不存在（测试环境）时安静跳过。 */
		const CSS_ID = "dsh-stock-pet-style"
		const CSS_TEXT = `
@keyframes dsp-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
.dsp-pet{display:inline-block;font-size:16px;line-height:1;animation:dsp-bob 3.2s ease-in-out infinite}
.dsp-pet[data-mood="sad"]{animation:none;transform:translateY(2px);filter:grayscale(.5);opacity:.78}
.dsp-pet[data-mood="celebrate"]{animation-duration:.9s}

/* ===== 材质：一套玻璃配方，挂在 body 上让所有后代都能继承 =====
   填充 = 主题 layer-1 半透明；描边 = label-primary 15%；顶边白色高光；
   一层柔和投影 + backdrop blur。全部从 --dsw-alias-* 推导，跟随主题。 */
body{
  --dsp-fill:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 58%,transparent);
  --dsp-fill-raised:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 78%,transparent);
  --dsp-rim:color-mix(in srgb,var(--dsw-alias-label-primary) 15%,transparent);
  --dsp-rim-soft:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);
  --dsp-edge:inset 0 1px 0 rgba(255,255,255,.22);
  --dsp-drop:0 10px 30px color-mix(in srgb,var(--dsw-alias-bg-mask-2,#000) 34%,transparent);
  --dsp-blur:blur(14px) saturate(140%);
  --dsp-accent:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#7c96ff));
}

/* ===== 顶/底行情条 ===== */
.dsp-strip{position:fixed;left:0;right:0;z-index:40;height:24px;display:flex;align-items:center;
  font-size:11.5px;letter-spacing:.012em;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 74%,transparent);
  backdrop-filter:blur(16px) saturate(150%);box-shadow:inset 0 1px 0 rgba(255,255,255,.16)}
.dsp-strip-top{top:0;border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dsp-strip-bottom{bottom:0;border-top:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dsp-ticker{display:flex;align-items:center;gap:10px;width:100%;padding:0 14px;
  white-space:nowrap;overflow:hidden;font-variant-numeric:tabular-nums}
.dsp-ticker-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;max-width:9em}
.dsp-ticker-idx{font-size:10.5px;opacity:.55;font-variant-numeric:tabular-nums}

/* ===== 设置卡片 ===== */
.dsp-card{border:1px solid var(--dsp-rim);border-radius:14px;box-shadow:var(--dsp-edge),var(--dsp-drop)}

/* ===== 面板外壳（浮层 / 窄栏） =====
   字号必须在面板根上钉死：宿主的正文是 15–16px，行情行一旦继承它，
   216px 窄栏里「名称 + 价格 + 涨跌幅」就撑出横向滚动条（2026-12-01 实测截图，见 docs/20）。
   同时 overflow-x 兜一道底 —— 宁可省略号，也不要横向滚动条。 */
.dsp-dock,.dsp-float{font-size:12px;line-height:1.45;overflow-x:hidden}
.dsp-float{background:var(--dsp-fill);border:1px solid var(--dsp-rim);border-radius:14px 0 0 14px;
  box-shadow:var(--dsp-edge),var(--dsp-drop);backdrop-filter:var(--dsp-blur)}
.dsp-dock{background:var(--dsp-fill);border-left:1px solid var(--dsp-rim);
  box-shadow:inset 1px 0 0 rgba(255,255,255,.14);backdrop-filter:var(--dsp-blur)}
.dsp-phead{position:sticky;top:0;z-index:27;display:flex;align-items:center;justify-content:space-between;
  gap:6px;padding:8px 8px 7px 12px;
  border-bottom:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 84%,transparent);
  backdrop-filter:blur(12px) saturate(140%)}
.dsp-phead-title{font-size:12px;font-weight:650;letter-spacing:.02em;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
/* 面板自带表头（只有 side 浮层用；panel 窄栏用 .dsp-phead）。
   180px 的浮层里「标题 + 免责药丸 + M5 模拟盘」排不下 —— 允许折行，药丸可省略。 */
.dsp-panelhead{flex-wrap:wrap;row-gap:2px;min-width:0}
.dsp-panelhead-main{flex:0 1 auto;min-width:0}
.dsp-panelhead .dsp-pill{min-width:0;overflow:hidden;text-overflow:ellipsis}
[data-size="xs"] .dsp-panelhead-tag{display:none}

/* 表头右侧的收起按钮：把手不再浮在面板外面「飘着」（那是 2026-12-01 用户指的顶端那块） */
.dsp-phead-btn{flex:0 0 auto;width:20px;height:20px;padding:0;display:flex;align-items:center;
  justify-content:center;border:1px solid var(--dsp-rim);border-radius:7px;background:transparent;
  color:inherit;cursor:pointer;font-size:12px;line-height:1;transition:background 120ms ease,border-color 120ms ease}
.dsp-phead-btn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);
  border-color:color-mix(in srgb,var(--dsp-accent) 40%,var(--dsp-rim))}
.dsp-phead-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsp-accent) 65%,transparent);outline-offset:1px}

/* ===== 右侧把手（只在收起态出现：展开态用表头右侧那颗按钮） =====
   position:fixed 是必须的 —— 少了它把手就是个流内按钮，会把面板整体往下顶 66px，
   顶端于是出现「一块空白 + 一个空框」（2026-12-01 用户截图，见 docs/20 §二）。 */
.dsp-handle{position:fixed;transform:translateY(-50%);
  width:22px;height:64px;padding:0;display:flex;align-items:center;justify-content:center;
  border:1px solid var(--dsp-rim);border-right:0;border-radius:10px 0 0 10px;
  background:var(--dsp-fill-raised);color:inherit;cursor:grab;font-size:13px;line-height:1;
  user-select:none;touch-action:none;backdrop-filter:blur(12px) saturate(140%);
  box-shadow:var(--dsp-edge),-3px 0 12px color-mix(in srgb,var(--dsw-alias-bg-mask-2,#000) 28%,transparent);
  transition:background 150ms ease,border-color 150ms ease,width 150ms ease}
.dsp-handle:hover{background:color-mix(in srgb,var(--dsp-accent) 18%,var(--dsp-fill-raised));
  border-color:color-mix(in srgb,var(--dsp-accent) 45%,var(--dsp-rim));width:24px}
.dsp-handle:active{cursor:grabbing}
.dsp-handle:focus-visible{outline:2px solid color-mix(in srgb,var(--dsp-accent) 70%,transparent);outline-offset:1px}

/* ===== 行情行 =====
   行内四列（名称 / 价格 / 涨跌幅 / 涨跌额）用「名称可伸缩 + 数值不缩」：
   名称 min-width:0 配省略号，数值列 flex:0 0 auto —— 这样窄栏里被截的永远是名字，
   数字一个都不许截（2026-12-01 之前反过来：名字定宽 84px，数字被切在面板右沿）。 */
.dsp-qrow{display:flex;align-items:baseline;gap:6px;padding:4px 6px;border-radius:9px;min-width:0;
  font-size:11.5px;font-variant-numeric:tabular-nums;transition:background 120ms ease}
.dsp-qrow:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dsp-dot{flex:0 0 auto;font-size:8px;opacity:.5;transition:color 150ms ease}
.dsp-dot[data-fresh="live"]{color:var(--dsw-alias-success,#2f9e63);opacity:.9}
.dsp-dot[data-fresh="stale"]{color:var(--dsw-alias-warning,#d1a022);opacity:.85}
.dsp-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.92}
.dsp-price{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600}
.dsp-pct{flex:0 0 auto;min-width:50px;text-align:right;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600}
.dsp-chg{flex:0 0 auto;min-width:50px;text-align:right;font-size:10.5px;opacity:.6;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dsp-up{color:var(--dsw-alias-danger,#d64545)}
.dsp-down{color:var(--dsw-alias-success,#2f9e63)}
.dsp-flat{opacity:.72}
.dsp-acct{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;padding:8px 10px;border-radius:10px;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 45%,transparent)}
.dsp-acct-cell{display:flex;flex-direction:column;gap:1px;min-width:0}
.dsp-acct-k{font-size:10px;opacity:.6}
.dsp-acct-v{font-size:12px;font-weight:650;font-variant-numeric:tabular-nums;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsp-qty{flex:0 0 auto;min-width:22px;text-align:right;font-size:10.5px;opacity:.72;
  font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}

/* ===== 说明文字 ===== */
.dsp-mkt,.dsp-src{font-size:10.5px;line-height:1.6;opacity:.62}
.dsp-src{padding-top:2px}
.dsp-muted{font-size:11px;opacity:.62}

/* ===== 药丸 / 气泡 ===== */
.dsp-pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:10.5px;opacity:.8;
  border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 16%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);white-space:nowrap}
.dsp-bubble{flex:1 1 auto;padding:6px 10px;border-radius:12px;font-size:11.5px;line-height:1.55;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 62%,transparent);
  box-shadow:var(--dsp-edge)}
.dsp-petrow{display:flex;align-items:flex-start;gap:9px;padding:8px 0}

/* ===== 决策（M3）：一句话看法 + 本轮采纳/拒单 ===== */
.dsp-decide{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border-radius:12px;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 55%,transparent);
  box-shadow:var(--dsp-edge)}
.dsp-decide-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.dsp-btn{white-space:nowrap}
.dsp-decide-say{font-size:11.5px;line-height:1.55;font-weight:620}
.dsp-decide-view{font-size:10.5px;opacity:.62;line-height:1.5}
.dsp-decide-line{display:flex;align-items:baseline;gap:6px;font-size:10.5px;line-height:1.5;opacity:.85;
  font-variant-numeric:tabular-nums}
.dsp-decide-ok{color:var(--dsw-alias-danger,#d64545)}
.dsp-decide-no{color:var(--dsw-alias-warning,#d1a022)}

/* ===== 设置卡片的分组与小开关行 ===== */
.dsp-sectitle{display:flex;align-items:baseline;gap:8px;padding-top:10px;margin-top:2px;
  border-top:1px solid var(--dsp-rim-soft);font-size:11px;font-weight:650;letter-spacing:.05em}
.dsp-trigrow{display:flex;align-items:center;gap:8px;padding:3px 4px;border-radius:8px;cursor:pointer;
  transition:background 120ms ease}
.dsp-trigrow:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent)}
.dsp-trigrow[data-on="true"]{background:color-mix(in srgb,var(--dsp-accent) 8%,transparent)}
.dsp-trigrow[data-on="true"] .dsp-triglabel{font-weight:650}
.dsp-trigrow[data-on="false"] .dsp-trigdesc{opacity:.45}
.dsp-triglabel{flex:0 0 auto;font-size:11.5px}
.dsp-trigdesc{flex:1 1 auto;min-width:0;font-size:10.5px;opacity:.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ===== 控件 ===== */
.dsp-btn{padding:4px 12px;border-radius:9px;font-size:12px;cursor:pointer;color:inherit;
  border:1px solid var(--dsp-rim);
  background:var(--dsp-fill-raised);
  box-shadow:var(--dsp-edge);
  transition:transform 120ms ease,background 120ms ease,border-color 120ms ease}
.dsp-btn:hover:enabled{transform:translateY(-1px);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,var(--dsp-fill-raised));
  border-color:color-mix(in srgb,var(--dsp-accent) 40%,var(--dsp-rim))}
.dsp-btn:active:enabled{transform:translateY(0)}
.dsp-btn:disabled{opacity:.55;cursor:default}
.dsp-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsp-accent) 65%,transparent);outline-offset:1px}
.dsp-input{padding:4px 8px;border-radius:8px;color:inherit;font:inherit;font-size:12px;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 45%,transparent);
  transition:border-color 120ms ease,box-shadow 120ms ease}
.dsp-input:focus{outline:none;border-color:color-mix(in srgb,var(--dsp-accent) 60%,var(--dsp-rim));
  box-shadow:0 0 0 3px color-mix(in srgb,var(--dsp-accent) 18%,transparent)}
.dsp-textarea{width:100%;min-height:64px;padding:7px 9px;border-radius:10px;color:inherit;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.6;
  box-sizing:border-box;resize:vertical;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 45%,transparent);
  transition:border-color 120ms ease,box-shadow 120ms ease}
.dsp-textarea:focus{outline:none;border-color:color-mix(in srgb,var(--dsp-accent) 60%,var(--dsp-rim));
  box-shadow:0 0 0 3px color-mix(in srgb,var(--dsp-accent) 18%,transparent)}
.dsp-label{font-size:10.5px;letter-spacing:.02em;opacity:.62}
.dsp-hint{font-size:10.5px;opacity:.52;line-height:1.55}
.dsp-radio{display:flex;align-items:center;gap:5px;padding:3px 9px 3px 7px;border-radius:999px;cursor:pointer;
  border:1px solid transparent;transition:background 120ms ease,border-color 120ms ease}
.dsp-radio:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dsp-radio[data-on="true"]{border-color:color-mix(in srgb,var(--dsp-accent) 55%,transparent);
  background:color-mix(in srgb,var(--dsp-accent) 14%,transparent)}
.dsp-check{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:11px}

/* ===== 滚动条 ===== */
.dsp-scroll{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent) transparent}
.dsp-scroll::-webkit-scrollbar{width:8px}
.dsp-scroll::-webkit-scrollbar-track{background:transparent}
.dsp-scroll::-webkit-scrollbar-thumb{border-radius:999px;
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 20%,transparent)}
.dsp-scroll::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 34%,transparent)}


/* ===== M5 曲线 / K 线（手写 SVG，零图表库） ===== */
.dsp-chart{display:block;width:100%;height:44px;overflow:visible}
.dsp-chart-curve{fill:none;stroke:var(--dsp-accent);stroke-width:1.4;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.dsp-chart-base{stroke:color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);stroke-width:1;stroke-dasharray:3 3;vector-effect:non-scaling-stroke}
.dsp-metrics{display:grid;grid-template-columns:1fr 1fr;gap:5px 10px}
.dsp-metric{display:flex;flex-direction:column;gap:0;min-width:0}
.dsp-metric-k{font-size:10px;opacity:.6;white-space:nowrap}
.dsp-metric-v{font-size:12px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsp-kstrip{display:flex;flex-direction:column;gap:4px}
.dsp-krow{display:flex;align-items:center;gap:8px}
.dsp-krow-name{flex:0 0 78px;font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}
.dsp-krow-chart{flex:1 1 auto;min-width:0;line-height:0}
.dsp-krow-pct{flex:0 0 62px;text-align:right;font-size:10.5px;font-variant-numeric:tabular-nums}
.dsp-candle-up{color:var(--dsw-alias-danger,#d64545)}
.dsp-candle-down{color:var(--dsw-alias-success,#2f9e63)}
.dsp-bt{display:flex;flex-direction:column;gap:7px;padding:9px 10px;border-radius:12px;
  background:var(--dsp-fill-raised);border:1px solid var(--dsp-rim-soft)}
.dsp-bt-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsp-bt-head .dsp-input{padding:2px 6px;font-size:11px}
.dsp-bt-badge{font-size:10px;padding:0 6px;border-radius:999px;border:1px solid var(--dsp-rim-soft);opacity:.72}

/* ===== 设置页：分组卡片（照 dsh-pet 的分组习惯：一组一张卡 + 标签在控件上方） ===== */
.dsp-setwrap{display:flex;flex-direction:column;gap:10px;padding:4px 2px 0;max-width:780px}
.dsp-setcard{background:var(--dsp-fill);border:1px solid var(--dsp-rim-soft);border-radius:12px;padding:10px 12px 12px}
.dsp-setcard-head{display:flex;align-items:center;gap:6px;min-height:18px;margin-bottom:8px}
.dsp-setcard-title{font-size:12px;font-weight:650;letter-spacing:.01em}
.dsp-setcard-sub{font-size:10.5px;opacity:.5}
.dsp-setgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px}
.dsp-setfield{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsp-setfield--wide{grid-column:1/-1}
.dsp-setlabel{display:flex;align-items:center;gap:5px;font-size:11px;opacity:.85}
.dsp-help{display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;border-radius:50%;
  border:1px solid var(--dsp-rim);font-size:8px;line-height:1;opacity:.55;cursor:help;flex:0 0 auto}
.dsp-setfield .dsp-input,.dsp-setfield .dsp-textarea{width:100%;box-sizing:border-box}
.dsp-setfield .dsp-textarea{min-height:56px}
.dsp-savebar{position:sticky;bottom:0;z-index:3;display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  padding:9px 2px 10px;background:linear-gradient(to top,var(--dsw-alias-bg-layer-1) 58%,transparent)}
@media (max-width:520px){.dsp-setgrid{grid-template-columns:1fr}}

/* ===== 面板宽度分档（data-size 由 usePanelSize 实测写上去） =====
   xs < 210 · sm < 300（窄栏）· md < 360 · lg。字越窄越小一档，
   行内永远是「名字伸缩 + 数字不缩」，所以任何宽度都不会横向溢出。 */
.dsp-wrap{box-sizing:border-box;width:100%;min-width:0;padding:12px 12px 14px}
.dsp-cash-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:6px;align-items:center}
.dsp-cash-row .dsp-input{width:100%;min-width:0}
/* 行情行成组：行距 2px（外层 flex 的 8px 会把这六行撑得很散） */
.dsp-quotes{display:flex;flex-direction:column;gap:2px;min-width:0}

/* ===== 热门榜（M6）：一行 = 名称 + 价格 + 涨跌幅 + ＋ =====
   跟行情行同一套规矩：名字伸缩、数字不缩 —— 216px 里「＋」也得点得到 */
/* ===== 标的搜索（M6.5）：一条输入框 + 结果行（结果行复用 .dsp-look） ===== */
.dsp-search{display:flex;flex-direction:column;gap:3px;min-width:0}
.dsp-search-row{display:flex;align-items:center;gap:6px;min-width:0}
.dsp-search-row .dsp-input{flex:1 1 auto;min-width:0;font-size:11px;padding:3px 7px;border-radius:8px}

.dsp-hot{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsp-hot-head{display:flex;align-items:center;gap:4px;min-width:0;padding:0 2px}
.dsp-hot-head .dsp-label{flex:0 0 auto}
.dsp-hot-fold{flex:0 0 auto;display:inline-flex;align-items:center;gap:3px;padding:0;border:0;background:transparent;
  color:inherit;cursor:pointer;font:inherit}
.dsp-hot-fold:hover{opacity:.8}
.dsp-hot-fold-icon{font-size:9px;opacity:.55}
.dsp-hot-tabs{display:inline-flex;gap:2px;margin-left:auto;flex:0 0 auto}
.dsp-hot-tab{padding:0 6px;height:18px;border-radius:999px;border:1px solid transparent;background:transparent;
  color:inherit;font-size:10px;line-height:1;cursor:pointer;opacity:.62;transition:background 120ms ease,opacity 120ms ease}
.dsp-hot-tab:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);opacity:.9}
.dsp-hot-tab[data-on="true"]{border-color:color-mix(in srgb,var(--dsp-accent) 50%,transparent);
  background:color-mix(in srgb,var(--dsp-accent) 12%,transparent);opacity:1}
.dsp-hot-row{display:flex;align-items:baseline;gap:5px;padding:3px 4px;border-radius:8px;min-width:0;
  font-size:11px;font-variant-numeric:tabular-nums;transition:background 120ms ease}
.dsp-hot-row:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent)}
.dsp-hot-row .dsp-name{font-size:11px}
.dsp-hot-row .dsp-price{font-size:11px}
.dsp-hot-row .dsp-pct{font-size:11px;min-width:44px}
.dsp-hot-add{flex:0 0 auto;width:16px;height:16px;padding:0;display:flex;align-items:center;justify-content:center;
  border:1px solid var(--dsp-rim);border-radius:5px;background:transparent;color:inherit;font-size:11px;
  line-height:1;cursor:pointer;opacity:.8;transition:background 120ms ease,border-color 120ms ease,opacity 120ms ease}
.dsp-hot-add:hover:enabled{background:color-mix(in srgb,var(--dsp-accent) 18%,transparent);
  border-color:color-mix(in srgb,var(--dsp-accent) 45%,var(--dsp-rim));opacity:1}
.dsp-hot-add:disabled{opacity:.45;cursor:default}
.dsp-hot-done{flex:0 0 auto;width:16px;text-align:center;font-size:10px;opacity:.5}
/* 「查一下 XXX」回来的那条行情：跟行情行同一套（名字伸缩、数字不缩） */
/* 216px 里还要塞下「＋」，所以数字用 10.5px —— 名字（Anthropic 这种 9 个字母）才不会被截成 "Anhr…" */
.dsp-look{display:flex;align-items:baseline;gap:4px;padding:3px 5px;border-radius:8px;min-width:0;
  font-size:10.5px;font-variant-numeric:tabular-nums;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 55%,transparent);
  border:1px solid var(--dsp-rim-soft)}
.dsp-look .dsp-name{font-size:11px}
.dsp-look .dsp-price,.dsp-look .dsp-pct{font-size:10.5px}
.dsp-look .dsp-pct{min-width:40px}

[data-size="xs"]{font-size:11.5px}
[data-size="sm"] .dsp-qrow,[data-size="xs"] .dsp-qrow{font-size:11px;gap:5px}
[data-size="sm"] .dsp-name,[data-size="xs"] .dsp-name{font-size:11px}
[data-size="xs"] .dsp-acct-v{font-size:11px}
/* 窄栏两列时「盈亏」那格是「−¥34.05 · −0.02%」，一行放不下 —— 允许折行，
   宁可占两行也别把百分比吃掉（省略号截掉的是唯一一个带符号的指标） */
[data-narrow="true"] .dsp-acct-v{font-size:11.5px;white-space:normal;overflow:visible;text-overflow:clip;line-height:1.35}
[data-size="xs"] .dsp-acct{grid-template-columns:1fr}
[data-size="xs"] .dsp-pct{min-width:46px}

/* ===== 窄面板（< 300px）：两列摊成一列、按钮独占一行 =====
   216px 的右侧窄栏里，「标题 + 按钮」同行、两列账户格、行情行三市场并排
   全都会把字挤断行（M5 实测截图）。这里统一兜底。 */
[data-narrow="true"]{padding-left:10px;padding-right:10px}
[data-narrow="true"] .dsp-decide-head{row-gap:4px}
[data-narrow="true"] .dsp-decide-head .dsp-btn{flex:1 1 100%;justify-content:center}
[data-narrow="true"] .dsp-qrow .dsp-chg{display:none}
[data-narrow="true"] .dsp-hint,[data-narrow="true"] .dsp-mkt,[data-narrow="true"] .dsp-src{font-size:10px}
[data-narrow="true"] .dsp-setgrid{grid-template-columns:1fr}
[data-narrow="true"] .dsp-setwrap{max-width:none}
@media (prefers-reduced-motion:reduce){
  .dsp-pet,.dsp-btn,.dsp-handle,.dsp-qrow{animation:none;transition:none}
}`

		function injectCss() {
			try {
				if (typeof document === "undefined" || !document.head) return
				if (document.getElementById(CSS_ID)) return
				const style = document.createElement("style")
				style.id = CSS_ID
				style.textContent = CSS_TEXT
				document.head.appendChild(style)
			} catch (error) {
				console.warn("[dsh-stock-pet] 注入样式失败（不影响功能）:", error)
			}
		}

		// ---------------------------------------------------------------- 数据钩子

		/** 带超时 + JSON 解析的一次 GET。失败抛，由调用方决定怎么降级。 */
		function fetchJson(url, init) {
			const controller = typeof AbortController === "function" ? new AbortController() : null
			const timer = setTimeout(() => {
				controller?.abort?.()
			}, FETCH_TIMEOUT_MS)
			return fetch(url, { ...(init ?? {}), signal: controller?.signal })
				.then((res) => {
					if (!res.ok) throw new Error("HTTP " + res.status)
					return res.json()
				})
				.finally(() => clearTimeout(timer))
		}

		/**
		 * 共享快照轮询。
		 *
		 * 行情条现在有 4 个可能的落点（dock / 顶端 / 底端 / 右侧面板），再加上设置卡片，
		 * 各自独立轮询就是 5 倍请求同一个接口。所以只留一条循环、多个订阅者；
		 * 行情条与面板都从 store 读，切换显示形态不会重开轮询。
		 *
		 * 失败保留上一次成功的数据（只标 error），网络抖一下不会让面板闪成空白
		 * （docs/01 §6 网络失败只降级）。
		 */
		const snapshotStore = (() => {
			const listeners = new Set()
			let state = { status: "loading" }
			let period = 5000
			let timer = null
			let running = false
			const emit = () => {
				for (const listener of listeners) {
					try {
						listener(state)
					} catch {
						// 单个订阅者出错不许拖垮别人
					}
				}
			}
			const tick = () => {
				timer = null
				fetchJson(SNAPSHOT_URL)
					.then((body) => {
						state = { status: "ok", body, at: Date.now(), error: null }
					})
					.catch((error) => {
						const message = String(error?.message ?? error)
						state = state.status === "ok" ? { ...state, error: message } : { status: "error", message }
					})
					.finally(() => {
						emit()
						if (running) timer = setTimeout(tick, period)
					})
			}
			return {
				get: () => state,
				/** 立刻拉一次（下单 / 出入金后不想等下一个轮询周期）。 */
				poke() {
					if (timer) {
						clearTimeout(timer)
						timer = null
					}
					tick()
				},
				setPeriod(seconds) {
					const next = Math.max(2000, Math.round((Number(seconds) || 5) * 1000))
					if (next === period) return
					period = next
					if (!running) return
					if (timer) clearTimeout(timer)
					timer = setTimeout(tick, period)
				},
				subscribe(listener) {
					listeners.add(listener)
					listener(state)
					if (!running) {
						running = true
						tick()
					}
					return () => {
						listeners.delete(listener)
						if (listeners.size === 0) {
							running = false
							if (timer) clearTimeout(timer)
							timer = null
						}
					}
				},
			}
		})()

		/** 快照钩子：多个入口共用同一条轮询。 */
		function useSnapshot() {
			const [state, setState] = react.useState(snapshotStore.get())
			react.useEffect(() => snapshotStore.subscribe(setState), [])
			const configured = state.body?.config?.pollIntervalSec
			react.useEffect(() => {
				if (configured) snapshotStore.setPeriod(configured)
			}, [configured])
			return state
		}

		/** 单次 GET（不轮询），给宠物能力探测与 ping 用。 */
		function useJson(url) {
			const [state, setState] = react.useState({ status: "loading" })
			react.useEffect(() => {
				let alive = true
				fetchJson(url)
					.then((body) => {
						if (alive) setState({ status: "ok", body })
					})
					.catch((error) => {
						if (alive) setState({ status: "error", message: String(error?.message ?? error) })
					})
				return () => {
					alive = false
				}
			}, [url])
			return state
		}

		/**
		 * 面板宽度分档：量出来是多少，就按哪档排版。
		 *
		 * 为什么要量而不是读配置：同一个 StockPanel 有四个落点 —— 216/260 的右侧窄栏、
		 * 280 起的浮层面板、宿主自己的 sidebar.right.pane.tab（宽度由宿主定）、以及用户手拖过的宽度。
		 * 布局按固定宽度写死，就一定有一种落点会被挤爆（M5 的 216px 窄栏就是，
		 * 「🐟 大肥鱼决策 · 定投」和「让它动一手」同行时按钮被挤成两行）。
		 *
		 * 2026-12-01 补：光有「窄/不窄」两档不够 —— 216px 里行情行仍然被撑出横向滚动条，
		 * 因为字号是继承宿主的（15–16px）。现在 CSS 把字号钉在面板根上，再按四档微调。
		 */
		function panelTier(widthPx) {
			const value = Number(widthPx) || 0
			if (value <= 0) return "lg"
			if (value < 210) return "xs"
			if (value < 300) return "sm"
			if (value < 360) return "md"
			return "lg"
		}

		function usePanelSize(ref, fallbackNarrow = false) {
			const [width, setWidth] = react.useState(0)
			react.useEffect(() => {
				const node = ref && ref.current
				if (!node || typeof ResizeObserver !== "function" || typeof node.getBoundingClientRect !== "function") return undefined
				// 量到 0 说明这一帧被摘下来了（重渲染/切形态），别把上一档宽度顶掉
				const measure = () => {
					const next = node.getBoundingClientRect().width || 0
					if (next > 0) setWidth(next)
				}
				measure()
				const observer = new ResizeObserver(measure)
				observer.observe(node)
				return () => observer.disconnect()
			}, [])
			const narrow = width > 0 ? width < 300 : fallbackNarrow
			return { width, narrow, tier: panelTier(width) }
		}

		// ---------------------------------------------------------------- 组件

		/** 免责声明药丸：showDisclaimer 关掉就不渲染（包与文档里的定位说明不跟着变）。 */
		function DisclaimerPill(props) {
			if (props.config && props.config.showDisclaimer === false) return null
			return h("span", { className: "dsp-pill" }, DISCLAIMER)
		}

		/** 一条行情：名称 + 价格 + 涨跌幅；缺失/陈旧分别用「—」和灰点表示。 */
		function QuoteRow(props) {
			const quote = props.quote
			const colorScheme = props.colorScheme
			const tone = toneOf(quote?.changePct, colorScheme)
			const freshness = freshnessOf(quote)
			const dot = freshness === "live" ? "●" : freshness === "stale" ? "◐" : "○"
			return h(
				"div",
				{ className: "dsp-qrow", title: quote?.symbol ?? "" },
				h("span", { className: "dsp-dot", "data-fresh": freshness }, dot),
				h("span", { className: "dsp-name" }, (quote?.name || quote?.code || "—").slice(0, 10)),
				h("span", { className: "dsp-price dsp-" + tone }, formatPrice(quote?.price, quote?.digits)),
				h("span", { className: "dsp-pct dsp-" + tone }, formatPct(quote?.changePct)),
				h("span", { className: "dsp-chg" }, formatChange(quote?.change)),
			)
		}

		/** 降级链状态一行：东财 ✓ 12ms · 腾讯 ○ · 新浪 ○。 */
		function SourcesLine(props) {
			const sources = props.quotes?.sources
			if (!Array.isArray(sources) || !sources.length) {
				return h("div", { className: "dsp-src" }, props.quotes?.stale ? staleLabel(props.quotes?.delayMs) + "（无源可请求）" : "等待行情…")
			}
			const text = sources.map((source) => source.label + (source.ok ? " ✓ " + source.ms + "ms/" + source.count : " ○ " + (source.error ?? "失败"))).join(" · ")
			return h("div", { className: "dsp-src" }, text)
		}

		/**
		 * 宠物区（ADR-009）：
		 *   renderMode === "pet"    → 不画鱼，只说明表演交给了 dsh-pet
		 *   renderMode === "inline" → 自己画 🐟 + 气泡
		 *   探测中 / 探测失败        → 一行说明，绝不因为探测失败而不渲染
		 */
		function PetArea(props) {
			const caps = props.caps
			const event = props.event ?? "idle"
			const account = props.account
			const mode = caps.status === "ok" ? caps.body?.renderMode : undefined
			// 点一下鱼就报账户（dsh-pet 的桌面宠物「点击」在它渲染端本地完成、宿主收不到，
			// 所以「点鱼看账户」这件事只能在我们的面板里做 —— 见 docs/15 §一.6）
			const [tip, setTip] = react.useState("")
			react.useEffect(() => {
				if (!tip) return undefined
				const timer = setTimeout(() => setTip(""), 8000)
				return () => clearTimeout(timer)
			}, [tip])
			const summary = account
				? "现值 " +
					(Number(account.nav) / 10000).toFixed(1) +
					" 万 · " +
					(Number(account.pnlPct) >= 0 ? "+" : "") +
					Number(account.pnlPct ?? 0).toFixed(2) +
					"% · 持仓 " +
					(account.positions?.length ?? 0) +
					" 只"
				: "还没账本数据"
			const shownEvent = event === "idle" ? "missing" : event
			const petNode = h(
				"span",
				{
					className: "dsp-pet",
					"data-mood": pickMood(shownEvent),
					role: "button",
					title: "点我看账户",
					"aria-label": "模拟盘宠物（点我看账户）",
					style: { cursor: "pointer" },
					onClick: () => setTip(summary),
				},
				"🐟",
			)
			const bubbleText = tip || (mode === "pet" ? "点我看账户（表演交给大肥鱼）" : pickBubble(shownEvent))
			if (mode !== "pet" && mode !== "inline") return h("div", { className: "dsp-muted" }, "宠物通道探测中…")
			return h("div", { className: "dsp-petrow" }, petNode, h("span", { className: "dsp-bubble" }, bubbleText))
		}

		/** 三市场时段一行：美股 交易中 · 沪深 已收盘 · 港股 休市·周末。 */
		function MarketLine(props) {
			const markets = props.markets
			if (!markets) return h("div", { className: "dsp-mkt" }, "时段判定中…")
			const rows = [
				["us", "美股", markets.us],
				["cn", "沪深", markets.cn],
				["hk", "港股", markets.hk],
			]
			// 窄面板里三行拼一行会拐成两三次；这时只报「谁开着」，其余收进 title
			if (props.narrow) {
				const open = rows.filter((row) => row[2]?.open).map((row) => row[1])
				return h(
					"div",
					{ className: "dsp-mkt", title: rows.map((row) => row[1] + " " + (row[2]?.label ?? "—")).join(" · ") },
					open.length ? "开市中 · " + open.join(" / ") : "三市场都休市",
				)
			}
			const label = (entry, name) => name + " " + (entry?.open ? "● " : "○ ") + (entry?.label ?? "—")
			return h("div", { className: "dsp-mkt" }, [label(markets.us, "美股"), label(markets.cn, "沪深"), label(markets.hk, "港股")].join(" · "))
		}

		/** 底部 ticker：每 3 秒轮一只，一屏一只（docs/02「隐蔽度」需求）。 */
		function Ticker() {
			const snapshot = useSnapshot()
			const [index, setIndex] = react.useState(0)
			const quotes = snapshot.body?.quotes?.quotes ?? []
			react.useEffect(() => {
				const timer = setInterval(() => {
					setIndex((previous) => (quotes.length ? (previous + 1) % quotes.length : 0))
				}, TICKER_ROTATE_MS)
				return () => clearInterval(timer)
			}, [quotes.length])
			const config = snapshot.body?.config
			if (snapshot.status !== "ok") {
				return h("div", { className: "dsp-ticker" }, h("span", { className: "dsp-muted" }, snapshot.status === "error" ? "行情不可用（不影响会话）" : "行情加载中…"))
			}
			if (!quotes.length) return h("div", { className: "dsp-ticker" }, h("span", { className: "dsp-muted" }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"))
			const quote = quotes[index % quotes.length]
			const tone = toneOf(quote.changePct, config?.colorScheme)
			return h(
				"div",
				{ className: "dsp-ticker" },
				h("span", { className: "dsp-ticker-name" }, "🐟 " + (quote.name || quote.code)),
				h("span", { className: "dsp-price dsp-" + tone }, formatPrice(quote.price, quote.digits)),
				h("span", { className: "dsp-pct dsp-" + tone, style: { flex: "0 0 auto" } }, formatPct(quote.changePct)),
				h("span", { className: "dsp-ticker-idx" }, quote.stale ? staleLabel(snapshot.body?.quotes?.delayMs) : index + 1 + "/" + quotes.length),
				h(DisclaimerPill, { config }),
			)
		}

		/** 读当前显示形态；配置没回来之前先按最底端处理（默认形态）。 */
		function placementOf(snapshot) {
			const placement = snapshot?.body?.config?.tickerPlacement
			return typeof placement === "string" ? placement : "bottom"
		}

		/**
		 * 浮层宿主：底端 / 顶端 ticker 与右侧小面板都挂在这里。
		 * shell.overlay 是 root 级浮层（不占布局、跨会话常驻），所以位置要自己 fixed；
		 * 顶/底形态再给 body 补一条内边距，把 DSH 自带的状态栏（轮次 · tok/s · 缓存命中）让开。
		 */
		/**
		 * 底/顶形态要让 DSH 自带的状态栏（轮次 · tok/s · 缓存命中）让位 ——
		 * 否则行情条只会盖在它身上，而不是排在它下面。
		 *
		 * padBottom/padTop 只对「窗口根容器」缩一条：找到就写死像素高度并跟随 resize 重算，
		 * 切走形态时把内联样式清干净（不污染宿主布局）。
		 * 根容器按 #root → body 第一个元素 → body 的顺序找。
		 */
		/** 找窗口根容器：#root → body 第一个元素 → body。找不到就返回 null（不硬改布局）。 */
		function layoutRoot() {
			if (typeof document === "undefined" || !document.body) return null
			const root = document.getElementById("root") ?? document.body.firstElementChild ?? document.body
			return root && root.style ? root : null
		}

		/**
		 * 给浮层/窄栏腾地方 —— 我们无法改宿主布局，就把窗口根容器缩掉一条：
		 *   · 底/顶形态缩高度（状态栏 / 标题栏让位）
		 *   · panel 形态缩宽度（主界面变窄，右侧那一条留给窄栏）
		 * 全部跟随 resize 重算，切走形态时清空内联样式。
		 */
		function reserveSpace(placement, widthPx) {
			const root = layoutRoot()
			if (!root) return null
			const clear = () => {
				root.style.height = ""
				root.style.marginTop = ""
				root.style.width = ""
			}
			const vertical = placement === "bottom" || placement === "top"
			const horizontal = placement === "panel"
			if (!vertical && !horizontal) {
				clear()
				return null
			}
			const apply = () => {
				clear()
				if (vertical) {
					root.style.height = Math.max(240, window.innerHeight - TICKER_STRIP_PX) + "px"
					root.style.marginTop = placement === "top" ? TICKER_STRIP_PX + "px" : ""
				}
				if (horizontal) root.style.width = Math.max(320, window.innerWidth - widthPx) + "px"
			}
			apply()
			window.addEventListener("resize", apply)
			return {
				describe: () => root.tagName + "#" + (root.id || "-") + "." + String(root.className || "-").slice(0, 60),
				dispose() {
					window.removeEventListener("resize", apply)
					clear()
				},
			}
		}

		function OverlayHost() {
			const snapshot = useSnapshot()
			const placement = placementOf(snapshot)
			const config = snapshot.body?.config
			// panel 形态由 DockedPanel 自己管占位（它知道当前是展开还是收起），其余形态在这里定。
			react.useEffect(() => {
				if (placement === "panel") return undefined
				const handle = reserveSpace(placement, 0)
				if (handle) dspTrace("strip.layout", placement + " " + handle.describe() + " innerHeight=" + (typeof window === "undefined" ? "?" : window.innerHeight))
				return () => handle?.dispose()
			}, [placement])
			if (placement === "top") return h("div", { className: "dsp-strip dsp-strip-top dsp-surface" }, h(Ticker, {}))
			if (placement === "bottom") return h("div", { className: "dsp-strip dsp-strip-bottom dsp-surface" }, h(Ticker, {}))
			// 宠物右键菜单点了「说一句就下单」→ 宿主给一个新的时间戳 → 收起的面板自动展开
			const summonAt = Number(snapshot.body?.pendingPrompt?.at) || 0
			if (placement === "panel") return h(DockedPanel, { config, summonAt })
			if (placement === "side") return h(SideDock, { config, summonAt })
			return null
		}

		/**
		 * 右侧窄栏：**参与布局**的一列，不是浮层。
		 * 展开时把主界面缩掉 panelWidth（默认 216），自己占右侧那一条；
		 * 收起时只缩一条把手宽，主界面重新变宽。
		 */
		function clampPct(value) {
			const numeric = Number(value)
			if (!Number.isFinite(numeric)) return 50
			return Math.min(95, Math.max(5, numeric))
		}

		function DockedPanel({ config, summonAt }) {
			const pinned = config?.sidePanelPinned !== false
			const [open, setOpen] = react.useState(pinned)
			react.useEffect(() => setOpen(pinned), [pinned])
			// 菜单喊了一声：收起状态也要展开，否则用户以为菜单点了没反应
			react.useEffect(() => {
				if (summonAt) setOpen(true)
			}, [summonAt])
			const width = Math.min(320, Math.max(160, Number(config?.panelWidth) || 260))
			// 把手的垂直位置：拖动后写进 config.railY，重启也记得
			const [railY, setRailY] = react.useState(clampPct(config?.railY ?? 50))
			react.useEffect(() => setRailY(clampPct(config?.railY ?? 50)), [config?.railY])
			/**
			 * 顶端留白：宿主的 最小化/最大化/关闭 长在页面上，面板从 y=0 起会压住它们 ——
			 * 老版本为此硬留 48px。但 shell.overlay 在有的宿主版本里本身就在标题栏之下
			 * （fixed 相对的是浮层容器而不是视口），再留 48px 就成了一条谁也没用的死白
			 * （2026-12-01 用户截图里顶端那一块，见 docs/20 §二）。
			 * 所以量一次自己的 top：容器已经让开了就只留 6px。
			 */
			const shellRef = react.useRef(null)
			const [topInset, setTopInset] = react.useState(PANEL_TOP_PX)
			react.useEffect(() => {
				if (!open) return undefined
				const node = shellRef.current
				if (!node || typeof node.getBoundingClientRect !== "function") return undefined
				const measure = () => {
					const top = Math.max(0, node.getBoundingClientRect().top)
					setTopInset(Math.round(Math.max(6, PANEL_TOP_PX - top)))
				}
				measure()
				if (typeof window !== "undefined") window.addEventListener("resize", measure)
				return () => {
					if (typeof window !== "undefined") window.removeEventListener("resize", measure)
				}
			}, [open])
			// 收起时只留把手那一条；展开态把手搬进表头，所以不再额外占一条
			const occupied = open ? width : HANDLE_PX
			react.useEffect(() => {
				const handle = reserveSpace("panel", occupied)
				if (handle) dspTrace("panel.layout", handle.describe() + " 占 " + occupied + "px")
				return () => handle?.dispose()
			}, [occupied])

			/**
			 * 按住上下拖 = 改位置；轻点 = 收起/展开。
			 * 位移超过 3px 就判定为拖动，松手时不再切换。
			 */
			const beginDrag = (event) => {
				event.preventDefault?.()
				const startY = event.clientY
				const startPct = railY
				let moved = false
				const onMove = (moveEvent) => {
					const delta = moveEvent.clientY - startY
					if (Math.abs(delta) > 3) moved = true
					setRailY(clampPct(startPct + (delta / Math.max(1, window.innerHeight)) * 100))
				}
				const onUp = () => {
					window.removeEventListener("pointermove", onMove)
					window.removeEventListener("pointerup", onUp)
					if (!moved) {
						setOpen((value) => !value)
						return
					}
					setRailY((value) => {
						const rounded = Math.round(clampPct(value))
						fetchJson(CONFIG_URL, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ railY: rounded }),
						}).catch(() => {})
						return rounded
					})
				}
				window.addEventListener("pointermove", onMove)
				window.addEventListener("pointerup", onUp)
			}

			/**
			 * 收起态的把手：fixed 定位（CSS 里已给 position:fixed），不吃流内空间。
			 * 展开态不再画它 —— 收起按钮挪进了面板表头，否则它就是一个悬在面板左上方、
			 * 谁也不认识的空框（2026-12-01 用户截图，见 docs/20 §二）。
			 */
			const handleButton = h("button", {
				type: "button",
				key: "dsp-rail-handle",
				className: "dsp-handle",
				style: { ...css.railHandle, right: "0px", top: railY + "%" },
				title: "点一下展开 · 按住可上下拖动",
				onPointerDown: beginDrag,
			}, "🐟")

			if (!open) return handleButton
			return h(
				// 外层只负责占位宽度；顶部那条留空且不吃点击，
				// 宿主的 最小化/最大化/关闭 就永远不会被我们挡住（高度是量出来的，见 topInset）。
				"div",
				{
					ref: shellRef,
					style: {
						position: "fixed",
						top: "0",
						right: "0",
						bottom: "0",
						width: width + "px",
						zIndex: 26,
						display: "flex",
						flexDirection: "column",
						pointerEvents: "none",
					},
				},
				h("div", { style: { height: topInset + "px", flex: "0 0 auto" } }),
				h(
					"div",
					{
						className: "dsp-dock dsp-scroll dsp-surface",
						style: {
							flex: "1 1 auto",
							minHeight: "0",
							display: "flex",
							flexDirection: "column",
							overflowY: "auto",
							overscrollBehavior: "contain",
							pointerEvents: "auto",
						},
					},
					h(
						"div",
						{ className: "dsp-phead" },
						h("span", { className: "dsp-phead-title" }, "🐟 炒股"),
						h("button", {
							type: "button",
							key: "dsp-collapse",
							className: "dsp-phead-btn",
							title: "收起成右侧把手（收起后按住把手可上下拖动）",
							onClick: () => setOpen(false),
						}, "›"),
					),
					h(StockPanel, { hideHeader: true, narrow: width < 300 }),
				),
			)
		}

		/**
		 * 右侧小面板：可常驻、可收起成一条竖把手。
		 * 「常驻/收起」的默认值来自配置（sidePanelPinned），但用户在界面上点过之后以点过的为准。
		 */
		function SideDock({ config, summonAt }) {
			const pinned = config?.sidePanelPinned !== false
			const [open, setOpen] = react.useState(pinned)
			react.useEffect(() => setOpen(pinned), [pinned])
			// 菜单喊了一声：收起状态也要展开（和 DockedPanel 同一套行为）
			react.useEffect(() => {
				if (summonAt) setOpen(true)
			}, [summonAt])
			const width = Math.min(460, Math.max(180, Number(config?.sidePanelWidth) || 280))
			const narrow = width < 300
			if (!open) {
				return h(
					"div",
					{ style: { position: "fixed", top: "50%", right: "0", transform: "translateY(-50%)", zIndex: 26 } },
					h("button", { type: "button", className: "dsp-handle", style: { height: "48px" }, title: "展开「大肥鱼炒股」", onClick: () => setOpen(true) }, "🐟"),
				)
			}
			return h(
				"div",
				{ className: "dsp-float dsp-scroll dsp-surface", style: { ...css.sidePanel, width: width + "px" } },
				h("button", { type: "button", className: "dsp-btn", style: { position: "absolute", top: "8px", right: "10px", padding: "0 6px", zIndex: 27 }, title: "收起成把手", onClick: () => setOpen(false) }, "›"),
				h(StockPanel, { narrow }),
			)
		}

		/** 侧栏 tab 的 guide 卡片图标。 */
		function TabIcon() {
			return h("span", { style: { fontSize: "14px", lineHeight: 1 } }, "🐟")
		}

		// ---------------------------------------------------------------- 决策（M3）

		/**
		 * 决策卡（常驻）：一句话看法 + 一键让大肥鱼下单一手 + 本轮采纳 / 拒单 / 跳过。
		 *
		 * M3 只有预设策略（零 token）；LLM 那档要等 provider 与预算确认后再接（docs/12 §6）。
		 * 结果会写进 state.decisions，刷新页面还在（由 /snapshot 的 decision 字段带下来）。
		 */
		function DecisionCard({ decision, strategies, config, llm, trigger, pending, onDecided }) {
			const [busy, setBusy] = react.useState(false)
			const [error, setError] = react.useState("")
			const [latest, setLatest] = react.useState(null)
			// 玩家自己开口那一档（M4 收尾）：输入框里的原话
			const [text, setText] = react.useState("")
			const [openingAi, setOpeningAi] = react.useState(false)
			const inputRef = react.useRef(null)
			const shown = latest ?? decision ?? null
			const list = Array.isArray(strategies) && strategies.length ? strategies : STRATEGY_FALLBACK
			const current = list.find((entry) => entry.id === config?.strategy) ?? list[0]
			const short = (symbol) => String(symbol ?? "").replace(/^[a-z]+:/, "")
			// 决策方式（M3.5）：off=预设策略零 token；其余都是「会花 token」的那几档
			const mode = llm?.mode ?? config?.llmMode ?? "off"
			const modes = Array.isArray(llm?.modes) && llm.modes.length ? llm.modes : LLM_MODE_FALLBACK
			const modeLabel = (modes.find((entry) => entry.id === mode) ?? modes[0])?.label ?? "不启用"
			const advisory = llm?.advisory === true || config?.llmAdvisory === true
			const usage = llm?.usage ?? { calls: 0, tokens: 0 }
			const budget = Number(llm?.budget ?? config?.dailyCallBudget ?? 20)
			const exhausted = mode !== "off" && budget > 0 && usage.calls >= budget
			const target = mode === "off" ? "预设策略 · 零 token" : advisory ? "模型点评 + 策略下单" : "模型：" + modeLabel
			const run = () => {
				if (busy) return
				setBusy(true)
				setError("")
				postJson(DECIDE_URL, { strategy: current.id })
					.then((body) => {
						if (!body || body.ok !== true) {
							setError(String(body?.message ?? body?.error ?? body?.code ?? "决策失败"))
							return
						}
						setLatest(body.decision)
						if (typeof onDecided === "function") onDecided(body.decision)
					})
					.catch((failure) => setError(String(failure?.message ?? failure)))
					.finally(() => setBusy(false))
			}
			// 菜单点过来的：面板已被 OverlayHost 展开，这里负责把光标放进输入框
			const summonAt = Number(pending?.at) || 0
			react.useEffect(() => {
				if (!summonAt) return
				const node = inputRef.current
				if (node && typeof node.focus === "function") node.focus()
			}, [summonAt])
			/**
			 * 点了「开 AI 听我说」：切成「复用会话模型」（跟随 DSH 当前模型，不另存 key）。
			 * 用户主动点这一下 = 同意为这句话花一点点 token；不点就永远是零 token 那档。
			 */
			const enableAi = () => {
				if (openingAi) return
				setOpeningAi(true)
				setError("")
				postJson(CONFIG_URL, { llmMode: "session" })
					.then((body) => {
						if (!body || body.ok !== true) setError("开 AI 失败：" + String(body?.message ?? body?.error ?? "未知原因"))
					})
					.catch((failure) => setError(String(failure?.message ?? failure)))
					.finally(() => setOpeningAi(false))
			}
			/** 查行情结果上的「＋」：把它加进自选（与热门榜那颗按钮同一套写法）。 */
			const addLookup = (symbol) => {
				const held = (Array.isArray(config?.watchlist) ? config.watchlist : []).map((entry) => entry?.symbol).filter(Boolean)
				if (!symbol || held.includes(symbol)) return
				postJson(CONFIG_URL, { watchlist: [...held, symbol] })
					.then((body) => {
						if (!body?.ok) throw new Error(String(body?.error ?? body?.message ?? "保存失败"))
						snapshotStore.poke()
					})
					.catch((failure) => setError(String(failure?.message ?? failure)))
			}

			/**
			 * 把这句话交给它：POST /decide { text } → 模型翻译成 intent → 护栏 → 撮合 → 账本。
			 * 输入框空着就退回普通那一轮（等于右边那颗按钮）—— 「不写我就自己拿主意」。
			 */
			const say = () => {
				const words = String(text || "").trim()
				if (!words) {
					run()
					return
				}
				if (busy) return
				setBusy(true)
				setError("")
				postJson(DECIDE_URL, { text: words })
					.then((body) => {
						if (!body || body.ok !== true) {
							// ai-off / llm-failed / budget-exhausted 都走这里：把话说清楚，别装作下了单
							setError(String(body?.message ?? body?.code ?? "这句没听懂"))
							return
						}
						setLatest(body.decision)
						setText("")
						if (typeof onDecided === "function") onDecided(body.decision)
					})
					.catch((failure) => setError(String(failure?.message ?? failure)))
					.finally(() => setBusy(false))
			}
			const accepted = shown?.accepted ?? []
			const rejected = shown?.rejected ?? []
			const dropped = shown?.dropped ?? []
			const when = shown?.ts ? new Date(shown.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : ""
			return h(
				"div",
				{ className: "dsp-decide" },
				h(
					"div",
					{ className: "dsp-decide-head" },
					h("span", { className: "dsp-label" }, "🐟 大肥鱼决策 · " + (mode === "off" ? current?.label ?? "—" : target)),
					h(
						"button",
						{
							type: "button",
							className: "dsp-btn",
							disabled: busy || exhausted,
							onClick: run,
							title: exhausted ? "今天的 AI 额度用完了" : mode === "off" ? current?.describe ?? "" : "会调用模型，消耗少量 token",
						},
						busy ? "想一下…" : exhausted ? "额度用完" : mode === "off" ? "让它动一手" : "让它想一轮",
					),
				),
				// 玩家自己开口（M4 收尾 + M6.5）：**AI 关着也能用** ——
				// 「查一下 Anthropic」走确定性查行情（零 token、不动账本），
				// 「买一手 NVDA」才需要模型翻译成委托。
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: "6px" } },
					h("input", {
						ref: inputRef,
						className: "dsp-input",
						style: { flex: "1 1 auto", minWidth: "0", fontSize: "11.5px" },
						value: text,
						placeholder: summonAt
							? "它在等你说话：查哪只 / 买什么？"
							: mode === "off"
								? "查行情：Anthropic / 600519 / 腾讯"
								: "查行情或下单：Anthropic / 买一手 NVDA",
						onChange: (event) => setText(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Enter") say()
						},
					}),
					h(
						"button",
						{
							type: "button",
							className: "dsp-btn",
							disabled: busy,
							onClick: say,
							title: text.trim()
								? mode === "off"
									? "查行情不花 token；要它真下单得先开 AI"
									: "查行情不花 token；下单会让模型把这句话翻译成委托"
								: "没写就按当前方式跑一轮",
						},
						text.trim() ? "发" : "直接决定",
					),
				),
				summonAt && mode !== "off" ? h("div", { className: "dsp-hint" }, "🐟 它在等你说话（刚点了「说一句就下单」）") : null,
				shown
					? h("div", { className: "dsp-decide-say" }, "「" + (shown.comment || "……") + "」")
					: h("div", { className: "dsp-muted" }, "还没决策过。预设策略零 token，点右边试试。"),
				// AI 关着的时候也得有一条「在哪儿开」的路：以前只有从宠物右键菜单点进来
				// （pendingPrompt）才会出现按钮，没点过菜单的人在看板里是找不到入口的。
				mode === "off"
					? h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h(
								"span",
								{ className: "dsp-hint" },
								summonAt ? "也可以直接开：跟随你当前的会话模型，不另存 key。" : "AI 默认不启用（这一档零 token）。想让它自己看盘就开一个 —— 跟随当前会话模型，不另存 key：",
							),
							summonAt
								? null
								: h(
										"button",
										{
											type: "button",
											className: "dsp-btn",
											disabled: openingAi,
											onClick: enableAi,
											title: "切到「复用会话模型」：不另存 key，每次决策花一点点 token；想换别的在设置里挑",
										},
										openingAi ? "开一下…" : "开 AI",
									),
						)
					: null,
				trigger && trigger.id !== "manual"
					? h(
							"div",
							{ className: "dsp-hint" },
							"触发：" +
								(trigger.list?.find?.((entry) => entry.id === trigger.id)?.label ?? trigger.id) +
								" · " +
								(trigger.last?.firedAt ? "上次 " + new Date(trigger.last.firedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) + " · " : "") +
								(trigger.last?.reason ?? "等行情"),
						)
					: null,
				trigger && trigger.id !== "manual" && mode !== "off" && trigger.autoLlmAck !== true
					? h("div", { className: "dsp-hint" }, "自动触发还没授权调模型 —— 定时/波动只会跑预设策略（零 token）。")
					: null,
				shown?.command ? h("div", { className: "dsp-decide-view" }, "你说：" + shown.command) : null,
				// 查行情的结果：一行行情 + 「＋」把它加进自选（加了宠物才会考虑它）
				shown?.quote && shown?.strategyId === "quote-lookup"
					? h(
							"div",
							{ className: "dsp-look", title: String(shown.quote.symbol ?? "") },
							h("span", { className: "dsp-name" }, shown.quote.name || shown.quote.symbol),
							h("span", { className: "dsp-price dsp-" + toneOf(shown.quote.changePct, config?.colorScheme) }, formatPrice(shown.quote.price, shown.quote.digits)),
							h("span", { className: "dsp-pct dsp-" + toneOf(shown.quote.changePct, config?.colorScheme) }, formatPct(shown.quote.changePct)),
							shown.inWatchlist
								? h("span", { className: "dsp-hot-done", title: "已在自选" }, "✓")
								: h(
										"button",
										{
											type: "button",
											className: "dsp-hot-add",
											title: "加入自选（之后它会进入宠物的决策范围）",
											onClick: () => addLookup(shown.quote.symbol),
										},
										"＋",
									),
						)
					: null,
				shown?.view ? h("div", { className: "dsp-decide-view" }, shown.view) : null,
				accepted.length
					? h("div", { className: "dsp-decide-line dsp-decide-ok" }, "成交 " + accepted.length + " 笔 · " + accepted.slice(0, 2).map((row) => short(row.symbol) + "×" + row.qty).join(" "))
					: null,
				rejected.length
					? h(
							"div",
							{
								className: "dsp-decide-line dsp-decide-no",
								title: rejected.map((row) => short(row.symbol) + " · " + row.code + " · " + explainCode(row.code, row.message)).join("\n"),
							},
							"被拒 " + rejected.length + " · " + rejected.slice(0, 2).map((row) => short(row.symbol) + " " + explainCode(row.code, row.message)).join(" / ") + (rejected.length > 2 ? " …" : ""),
						)
					: null,
				dropped.length
					? h(
							"div",
							{
								className: "dsp-decide-line",
								title: dropped.map((row) => (row.symbol ? short(row.symbol) + " · " : "") + row.code + " · " + explainCode(row.code, row.detail)).join("\n"),
							},
							"跳过 " + dropped.length + " · " + dropped.slice(0, 2).map((row) => (row.symbol ? short(row.symbol) + " " : "") + explainCode(row.code, row.detail)).join(" / ") + (dropped.length > 2 ? " …" : ""),
						)
					: null,
				error ? h("div", { className: "dsp-decide-line dsp-decide-no" }, error) : null,
				when
					? h(
							"div",
							{ className: "dsp-hint" },
							when +
								(shown?.tokensUsed
									? " · " + (shown.model || "模型") + " · " + shown.tokensUsed + " tokens"
									: " · " + (shown.source === "llm" ? "模型点评" : "预设策略，零 token")) +
								(mode === "off" ? "" : " · 今日 " + usage.calls + "/" + (budget > 0 ? budget : "∞")),
						)
					: null,
			)
		}

		// ---------------------------------------------------------------- 回测 / 曲线（M5）

		/**
		 * 净值折线：账本里真实发生的净值点（成交 / 出入金时追加，docs/10 已知限制 6）。
		 * 点少于两个就说明「还没发生过任何值得记的事」，直接说清而不是画一条假线。
		 */
		function NetWorthCurve(props) {
			const points = (Array.isArray(props.curve) ? props.curve : [])
				.map((point) => Number(point?.nav))
				.filter((value) => Number.isFinite(value))
			if (points.length < 2) {
				return h("div", { className: "dsp-muted" }, "净值曲线：成交或出入金之后才会有点（现在 " + points.length + " 个）")
			}
			const first = points[0]
			const last = points[points.length - 1]
			const change = first > 0 ? ((last - first) / first) * 100 : 0
			const tone = toneOf(change, props.colorScheme)
			return h(
				"div",
				{ style: css.field },
				h(
					"div",
					{ style: css.spread },
					h("span", { className: "dsp-label" }, "净值曲线"),
					h("span", { className: "dsp-pct", style: css[tone] }, formatPct(change)),
				),
				h(
					"svg",
					{ className: "dsp-chart", viewBox: "0 0 180 44", preserveAspectRatio: "none" },
					h("line", { className: "dsp-chart-base", x1: 3, x2: 177, y1: 22, y2: 22 }),
					h("polyline", { className: "dsp-chart-curve", points: sparkPoints(points) }),
				),
				h("div", { className: "dsp-hint" }, points.length + " 个点 · 最新 " + formatMoney(last, props.base)),
			)
		}

		/**
		 * K 线缩略图（M5）：自选股各一根迷你蜡烛图，涨跌看最后收盘 vs 第一根收盘。
		 * 点「刷新」才重抓 —— 宿主侧有 10 分钟缓存，日线本来一天只变一次。
		 */
		function KlineStrip(props) {
			const [tick, setTick] = react.useState(0)
			const state = useJson(KLINE_URL + "?days=60&r=" + tick)
			const bars = state.body?.bars ?? {}
			const names = state.body?.names ?? {}
			const errors = state.body?.errors ?? []
			const symbols = Object.keys(bars)
			const short = (symbol) => String(names[symbol] || symbol).replace(/^[a-z]+:/, "")
			if (state.status === "loading" && !symbols.length) return h("div", { className: "dsp-muted" }, "K 线：抓历史日线…")
			if (state.status === "error") return h("div", { className: "dsp-muted" }, "K 线抓不到：" + String(state.message ?? ""))
			if (!symbols.length) return h("div", { className: "dsp-muted" }, "K 线：东财没给日线（" + errors.length + " 只失败）")
			return h(
				"div",
				{ style: css.field },
				h(
					"div",
					{ style: css.spread },
					h("span", { className: "dsp-label" }, "60 日 K 线"),
					h(
						"button",
						{ type: "button", className: "dsp-btn", onClick: () => setTick((value) => value + 1), title: "重新抓一次历史日线（宿主有 10 分钟缓存）" },
						"刷新",
					),
				),
				h(
					"div",
					{ className: "dsp-kstrip" },
					symbols.map((symbol) => {
						const list = bars[symbol] ?? []
						const geometry = klineGeometry(list, 180, 30)
						const firstClose = Number(list[0]?.close) || 0
						const lastClose = Number(list[list.length - 1]?.close) || 0
						const changePct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : null
						const tone = toneOf(changePct, props.colorScheme)
						return h(
							"div",
							{ className: "dsp-krow", key: symbol, title: symbol + " · " + list.length + " 根" },
							h("span", { className: "dsp-krow-name" }, short(symbol)),
							h(
								"span",
								{ className: "dsp-krow-chart" },
								h(
									"svg",
									{ className: "dsp-chart", style: { height: "30px" }, viewBox: "0 0 180 30", preserveAspectRatio: "none" },
									...geometry.map((bar, index) =>
										h(
											"g",
											{ key: index, className: bar.up ? "dsp-candle-up" : "dsp-candle-down" },
											h("line", { x1: bar.x, x2: bar.x, y1: bar.wickTop, y2: bar.wickBottom, stroke: "currentColor", strokeWidth: 0.8 }),
											h("rect", { x: bar.x - bar.bodyW / 2, y: bar.top, width: bar.bodyW, height: bar.bodyH, fill: "currentColor" }),
										),
									),
								),
							),
							h("span", { className: "dsp-krow-pct", style: css[tone] }, formatPct(changePct)),
						)
					}),
				),
				errors.length ? h("div", { className: "dsp-hint" }, "缺 " + errors.length + " 只的日线：" + errors.map((row) => row.symbol).join("、")) : null,
			)
		}

		/**
		 * 回测卡（M5）：选策略 + 天数 → 宿主用**同一个撮合器**喂历史日线 → 曲线 + 六个指标。
		 *
		 * 这里只画图，不重算任何东西 —— 「回测可信」的全部理由在宿主侧：
		 * 同一份 matchOrder / 同一本哈希账本 / 跑完自检链（docs/18）。
		 */
		function BacktestCard(props) {
			const list = Array.isArray(props.strategies) && props.strategies.length ? props.strategies : STRATEGY_FALLBACK
			const [strategyId, setStrategyId] = react.useState(props.config?.strategy ?? "dca")
			const [days, setDays] = react.useState(Number(props.config?.backtestDays) || 60)
			const [busy, setBusy] = react.useState(false)
			const [error, setError] = react.useState("")
			const [result, setResult] = react.useState(null)
			// 留档（state.json v2）：宿主重启后仍然能对比「同一策略隔周再跑一次」
			const [history, setHistory] = react.useState([])
			const loadArchive = () =>
				fetchJson(BACKTEST_URL)
					.then((body) => {
						if (body?.last?.result) setResult(body.last.result)
						if (Array.isArray(body?.history)) setHistory(body.history)
					})
					.catch(() => {})
			// 进来先取上一次的结果与留档：刷新页面不必再等一次抓日线
			react.useEffect(() => {
				loadArchive()
			}, [])
			const run = () => {
				if (busy) return
				setBusy(true)
				setError("")
				postJson(BACKTEST_URL, { strategyId, days })
					.then((body) => {
						if (!body || body.ok !== true) {
							setError(String(body?.message ?? body?.code ?? "回测失败"))
							return
						}
						setResult(body.result)
						// 跑完顺便刷新留档列表（宿主刚把它写进 state.json）
						void loadArchive()
					})
					.catch((failure) => setError(String(failure?.message ?? failure)))
					.finally(() => setBusy(false))
			}
			const metrics = result?.metrics ?? null
			const navs = (result?.curve ?? []).map((point) => point.nav)
			const cell = (key, label, value, tone) =>
				h(
					"div",
					{ className: "dsp-metric", key },
					h("span", { className: "dsp-metric-k" }, label),
					h("span", { className: "dsp-metric-v", style: tone ? css[tone] : undefined }, value),
				)
			const toneOfPct = (value) => (value === null || value === undefined ? "flat" : Number(value) > 0 ? "up" : Number(value) < 0 ? "down" : "flat")
			return h(
				"div",
				{ className: "dsp-bt" },
				h(
					"div",
					{ className: "dsp-bt-head" },
					h("span", { className: "dsp-label" }, "回测快进"),
					h(
						"select",
						{ className: "dsp-input", value: strategyId, onChange: (event) => setStrategyId(event.target.value) },
						...list.map((entry) => h("option", { key: entry.id, value: entry.id }, entry.label)),
					),
					h("input", {
						className: "dsp-input",
						type: "number",
						min: 2,
						max: 250,
						value: days,
						style: { width: "58px" },
						title: "回看多少个交易日（2–250）",
						onChange: (event) => setDays(event.target.value),
					}),
					h("span", { className: "dsp-hint" }, "日"),
					h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: run, title: "零 token：只跑预设策略，用独立账户与独立账本" }, busy ? "跑…" : "跑一遍"),
					metrics ? h("span", { className: "dsp-bt-badge" }, result.startDate + " → " + result.endDate) : null,
				),
				error ? h("div", { className: "dsp-hint", style: css.up }, error) : null,
				metrics
					? h(
							"div",
							{ className: "dsp-metrics" },
							cell("ret", "总收益", formatPct(metrics.totalReturnPct), toneOfPct(metrics.totalReturnPct)),
							cell("dd", "最大回撤", metrics.maxDrawdownPct === null ? "—" : "-" + Number(metrics.maxDrawdownPct).toFixed(2) + "%", "down"),
							cell("bench", "躺平基准", formatPct(metrics.benchmarkReturnPct), toneOfPct(metrics.benchmarkReturnPct)),
							cell("excess", "超额", formatPct(metrics.excessPct), toneOfPct(metrics.excessPct)),
							cell("sharpe", "夏普", metrics.sharpe === null ? "—" : String(metrics.sharpe)),
							cell("win", "胜率", metrics.winRatePct === null ? "—" : Number(metrics.winRatePct).toFixed(0) + "%"),
							cell("trades", "成交", String(metrics.trades) + " 笔"),
							cell("days", "交易日", String(result.days)),
						)
					: null,
				navs.length >= 2
					? h(
							"svg",
							{ className: "dsp-chart", viewBox: "0 0 180 44", preserveAspectRatio: "none" },
							h("polyline", { className: "dsp-chart-curve", points: sparkPoints(navs) }),
						)
					: null,
				history.length
					? h(
							"div",
							{ className: "dsp-hint", title: "留档在 state.json 里，宿主重启也不会丢" },
							"留档 " +
								history.length +
								" 次 · " +
								history
									.slice(-3)
									.reverse()
									.map((row) => (row.strategyLabel || row.strategyId) + " " + row.days + "天 " + formatPct(row.metrics?.totalReturnPct))
									.join(" · "),
						)
					: null,
				h(
					"div",
					{ className: "dsp-hint" },
					metrics
						? "同一撮合器 + 同一本哈希账本（链" + (result.ledger?.chainOk ? "绿" : "断") + "）· 零 token · 不碰真实模拟盘"
						: "用历史日线把预设策略快进一遍：零 token、独立账户，不碰真实模拟盘",
				),
			)
		}

		/** 右侧栏主面板：时段 + 自选股行情 + 降级链状态 + 宠物区（hideHeader 给窄栏自带标题行时用）。 */
		function StockPanel({ hideHeader, narrow: narrowProp } = {}) {
			const snapshot = useSnapshot()
			// 先按调用方给的宽度起步（避免首帧抖一下），挂载后改用实测宽度
			const rootRef = typeof react.useRef === "function" ? react.useRef(null) : null
			const size = usePanelSize(rootRef, narrowProp === true)
			const narrow = size.narrow
			const caps = useJson(CAPS_URL)
			const [petEvent, setPetEvent] = react.useState("idle")
			const config = snapshot.body?.config
			const envelope = snapshot.body?.quotes
			const quotes = envelope?.quotes ?? []
			const detail = config?.panelDetail ?? "A"
			const account = snapshot.body?.account
			const watchSymbols = (Array.isArray(config?.watchlist) ? config.watchlist : []).map((entry) => entry?.symbol).filter(Boolean)
			// 下单 / 出入金后既刷新快照，也让宠物摆一个动作（M4 换成真表演，现在只是气泡 + emoji）
			const pokeBooks = (event) => {
				snapshotStore.poke()
				setPetEvent(event)
			}
			// 表演不许赖着不走：6 秒后回 idle，否则气泡会一直停在「成交了」
			react.useEffect(() => {
				if (petEvent === "idle") return undefined
				const timer = setTimeout(() => setPetEvent("idle"), 6000)
				return () => clearTimeout(timer)
			}, [petEvent])
			const hasBooks = detail === "B" || detail === "C" || detail === "D" || detail === "E"
			return h(
				"div",
				{ ref: rootRef, className: "dsp-wrap", "data-narrow": narrow ? "true" : "false", "data-size": size.tier, style: css.wrap },
				hideHeader
					? null
					: h(
							"div",
							{ className: "dsp-panelhead", style: css.spread },
							h("div", { className: "dsp-panelhead-main", style: css.row }, h("span", { className: "dsp-phead-title" }, "🐟 大肥鱼炒股"), h(DisclaimerPill, { config })),
							h("span", { className: "dsp-hint dsp-panelhead-tag" }, "M5 模拟盘"),
						),
				h(MarketLine, { markets: snapshot.body?.markets, narrow }),
				// 决策卡常驻（M3 的主功能）：不像持仓/下单那样藏在密度 B 后面 ——
				// 用户打开面板第一眼就该看见「这轮它想干嘛」
				h(DecisionCard, {
					decision: snapshot.body?.decision,
					strategies: snapshot.body?.strategies,
					llm: snapshot.body?.llm,
					trigger: snapshot.body?.trigger,
					pending: snapshot.body?.pendingPrompt,
					config,
					onDecided: (decision) => {
						pokeBooks(decision && Array.isArray(decision.accepted) && decision.accepted.length ? "filled" : "idle")
					},
				}),
				h(AccountCard, { account, onDone: () => pokeBooks("filled") }),
				snapshot.status === "error" ? h("div", { className: "dsp-muted" }, "行情不可用：" + String(snapshot.message ?? "")) : null,
				quotes.length
					? h("div", { className: "dsp-quotes" }, ...quotes.map((quote) => h(QuoteRow, { key: quote.symbol, quote, colorScheme: config?.colorScheme })))
					: h("div", { className: "dsp-muted" }, "自选股是空的 —— 去 设置 → 模拟炒股 加两只"),
				// 搜索（M6.5）：想找具体某只票就直接搜 —— 结果行也能「＋加入自选」
				h(StockSearch, {
					config,
					watchSymbols,
					watchlistMax: snapshot.body?.limits?.watchlist,
					onAdded: () => snapshotStore.poke(),
				}),
				// 热门榜（M6）：发现候选 → 点「＋」进自选。放在自选行情后面、持仓前面
				config?.hotBoardEnabled === false
					? null
					: h(HotBoard, {
							config,
							watchSymbols,
							watchlistMax: snapshot.body?.limits?.watchlist,
							onAdded: () => snapshotStore.poke(),
						}),
				hasBooks ? h(PositionList, { positions: account?.positions }) : null,
				hasBooks ? h(OrderForm, { quotes, onEvent: (event) => pokeBooks(event === "rejected" ? "rejected" : "filled"), onDone: () => {} }) : null,
				hasBooks ? h(TradeList, { stamp: account?.updatedAt ?? 0 }) : null,
				h(SourcesLine, { quotes: envelope }),
				// M5 的三种密度：C 起给净值曲线，D 加 K 线缩略图，E 再接回测卡
				// （docs/10 说 C/D 一直是占位，等的就是这两样）
				detail === "C" || detail === "D" || detail === "E"
					? h(NetWorthCurve, { curve: snapshot.body?.curve, base: account?.base, colorScheme: config?.colorScheme })
					: null,
				detail === "D" || detail === "E" ? h(KlineStrip, { colorScheme: config?.colorScheme }) : null,
				detail === "E" ? h(BacktestCard, { strategies: snapshot.body?.strategies, config }) : null,
				detail === "C" || detail === "D" ? h("div", { className: "dsp-hint" }, "再把密度调到 E，就能让它在历史上快进一遍（回测）") : null,
				envelope?.rejected?.length ? h("div", { style: css.small }, "忽略了 " + envelope.rejected.length + " 个认不出的代码") : null,
				h(PetArea, { caps, account, event: petEvent !== "idle" ? petEvent : envelope?.stale ? "loss" : "idle" }),
				h("div", { className: "dsp-hint" }, "纯娱乐模拟盘：不接券商、不下真实委托、不碰真实资金。"),
			)
		}

		// ---------------------------------------------------------------- 账本（M2）

		/** 各币种符号。只影响显示，账本里存的永远是数字。 */
		const CCY_SYMBOLS = { CNY: "¥", USD: "$", HKD: "HK$" }

		/** 金额格式化：千分位 + 两位小数；null 显示破折号（绝不显示 0）。 */
		function formatMoney(value, ccy) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const num = Number(value)
			const sign = num < 0 ? "-" : ""
			const text = Math.abs(num)
				.toFixed(2)
				.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
			return sign + (CCY_SYMBOLS[ccy] ?? "") + text
		}

		/** 带符号金额（盈亏 / 已实现用）。 */
		function formatSignedMoney(value, ccy) {
			if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
			const num = Number(value)
			return (num > 0 ? "+" : "") + formatMoney(num, ccy)
		}

		/** 账本类 POST：JSON 进 JSON 出，超时与 fetchJson 一致。 */
		function postJson(url, payload) {
			return fetchJson(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload ?? {}) })
		}

		/** 账户四段（docs/01 §7）：本金 / 追加净额 / 现值 / 盈亏，外加现金、市值与 TWR。 */
		function AccountCard(props) {
			const account = props.account
			if (!account) return h("div", { className: "dsp-muted" }, "账本：等待中…（首次成交或入金后落盘）")
			const base = account.base ?? "CNY"
			return h(
				"div",
				{ style: css.field },
				h("div", { style: css.spread }, h("span", { className: "dsp-label" }, "模拟盘账户"), h("span", { className: "dsp-hint" }, base)),
				h(
					"div",
					{ className: "dsp-acct" },
					h(AccountCell, { label: "本金", value: formatMoney(account.initialCapital, base) }),
					h(AccountCell, { label: "追加净额", value: formatMoney(account.netDeposit, base) }),
					h(AccountCell, { label: "现值", value: formatMoney(account.nav, base) }),
					h(AccountCell, { label: "盈亏", value: formatSignedMoney(account.pnl, base) + " · " + formatPct(account.pnlPct), tone: toneOf(account.pnl, "cn") }),
				),
				h(
					"div",
					{ className: "dsp-src" },
					"现金 " + formatMoney(account.cash, base) + " · 持仓市值 " + formatMoney(account.marketValue, base) + (account.twr === null || account.twr === undefined ? "" : " · 时间加权 " + formatPct(account.twr)),
				),
				h(CashOps, { account, onDone: props.onDone }),
			)
		}

		/** 四段里的一格。 */
		function AccountCell(props) {
			return h("div", { className: "dsp-acct-cell" }, h("span", { className: "dsp-acct-k" }, props.label), h("span", { className: "dsp-acct-v dsp-" + (props.tone ?? "flat") }, props.value))
		}

		/** 出入金：随时加减资金，记 CashFlow 进账本，不算交易盈亏（docs/01 §7 第 1 条）。 */
		function CashOps(props) {
			const [amount, setAmount] = react.useState("10000")
			const [busy, setBusy] = react.useState(false)
			const [note, setNote] = react.useState(null)
			const send = (type) => {
				const value = Number(amount)
				if (!Number.isFinite(value) || value <= 0) {
					setNote("金额要大于 0")
					return
				}
				setBusy(true)
				postJson(CASH_URL, { type, amount: value })
					.then((body) => {
						setNote(body?.ok ? (type === "deposit" ? "已入金 " : "已出金 ") + formatMoney(value, props.account?.base) : String(body?.reject?.message ?? body?.error ?? "失败"))
						props.onDone?.(body)
					})
					.catch((error) => setNote(String(error?.message ?? error)))
					.finally(() => setBusy(false))
			}
			return h(
				"div",
				{ style: css.field },
				// 金额框吃剩余宽度、两个按钮各自 auto —— 216px 窄栏里三样正好一行；
				// 老写法（固定 84px + flexWrap）会把「出金」挤到第二行
				h(
					"div",
					{ className: "dsp-cash-row" },
					h("input", { className: "dsp-input", type: "number", min: 1, value: amount, onChange: (event) => setAmount(event.target.value), title: "出入金金额（本位币）" }),
					h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: () => send("deposit") }, "入金"),
					h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: () => send("withdraw") }, "出金"),
				),
				note ? h("span", { className: "dsp-hint" }, note) : null,
			)
		}

		/**
		 * 标的搜索（M6.5）：一条输入框 → `GET /lookup` → 名字/代码 → 行情 + 「＋」。
		 *
		 * 输入满 2 个字、停手 420ms 才发请求（别每敲一下都去打东财）；
		 * 结果行复用「查行情」那条 `.dsp-look`，所以直接复用同一套「＋加入自选」。
		 */
		function StockSearch(props) {
			const config = props.config
			const watchSymbols = props.watchSymbols ?? []
			const watchlistMax = Number(props.watchlistMax) || 20
			const [text, setText] = react.useState("")
			const [state, setState] = react.useState({ status: "idle", quotes: [], matches: [], error: null })
			const [busy, setBusy] = react.useState("")
			const query = text.trim()
			react.useEffect(() => {
				if (query.length < 2) {
					setState({ status: "idle", quotes: [], matches: [], error: null })
					return undefined
				}
				let alive = true
				setState((previous) => ({ ...previous, status: "loading" }))
				const timer = setTimeout(() => {
					fetchJson(LOOKUP_URL + "?q=" + encodeURIComponent(query) + "&limit=5")
						.then((body) => {
							if (!alive) return
							setState({
								status: "ok",
								quotes: Array.isArray(body?.quotes) ? body.quotes : [],
								matches: Array.isArray(body?.matches) ? body.matches : [],
								error: body?.error ? String(body.error) : null,
							})
						})
						.catch((error) => {
							if (!alive) return
							setState({ status: "error", quotes: [], matches: [], error: String(error?.message ?? error) })
						})
				}, 420)
				return () => {
					alive = false
					clearTimeout(timer)
				}
			}, [query])
			const full = watchSymbols.length >= watchlistMax
			const add = (symbol) => {
				if (!symbol || busy || watchSymbols.includes(symbol)) return
				setBusy(symbol)
				postJson(CONFIG_URL, { watchlist: [...watchSymbols, symbol] })
					.then((body) => {
						if (!body?.ok) throw new Error(String(body?.error ?? body?.message ?? "保存失败"))
						props.onAdded?.(symbol)
					})
					.catch((error) => setState((previous) => ({ ...previous, error: String(error?.message ?? error) })))
					.finally(() => setBusy(""))
			}
			const quoteOf = (symbol) => state.quotes.find((quote) => quote.symbol === symbol) ?? null
			const rows = state.matches.map((item) => {
				const quote = quoteOf(item.symbol)
				const tone = quote ? toneOf(quote.changePct, config?.colorScheme) : "flat"
				const added = watchSymbols.includes(item.symbol)
				return h(
					"div",
					{ key: item.symbol, className: "dsp-look", title: item.symbol + (item.typeName ? " · " + item.typeName : "") },
					h("span", { className: "dsp-name" }, item.name),
					h("span", { className: "dsp-price dsp-" + tone }, quote ? formatPrice(quote.price, quote.digits) : "—"),
					h("span", { className: "dsp-pct dsp-" + tone }, quote ? formatPct(quote.changePct) : "—"),
					added
						? h("span", { className: "dsp-hot-done", title: "已在自选" }, "✓")
						: full
							? h("span", { className: "dsp-hot-done", title: "自选满了（" + watchlistMax + " 只）—— 去设置里删一只" }, "满")
							: h(
									"button",
									{
										type: "button",
										className: "dsp-hot-add",
										disabled: busy === item.symbol,
										title: "加入自选（之后它会进入宠物的决策范围）",
										onClick: () => add(item.symbol),
									},
									busy === item.symbol ? "…" : "＋",
								),
				)
			})
			const hint =
				state.status === "idle"
					? null
					: rows.length
						? null
						: h(
								"div",
								{ className: "dsp-hint" },
								state.status === "loading" ? "搜着呢…" : state.status === "error" ? "搜索失败：" + state.error : "没搜到「" + query + "」",
							)
			return h(
				"div",
				{ className: "dsp-search" },
				h(
					"div",
					{ className: "dsp-search-row" },
					h("input", {
						className: "dsp-input",
						value: text,
						placeholder: "搜代码或名字，如 NVDA",
						title: "满 2 个字自动搜（不用按回车）；Esc 清空",
						onChange: (event) => setText(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Escape") setText("")
						},
					}),
				),
				hint,
				...rows,
			)
		}

		/**
		 * 热门榜（M6）：只干「发现候选」这一件事 —— 不参与估值，也不进账本。
		 *
		 * 一行 = 名称 + 价格 + 涨跌幅 + 「＋」；点「＋」把标的写进**自选**
		 * （自选就是宠物策略考虑的范围，所以文案是「加入自选」而不是「买入」）。
		 * 已在自选的显示 ✓；自选满了显示「满」，并说明去设置里删一只。
		 * 榜单本身 60 秒刷新一次 —— 它是「今天大家在炒什么」，不需要跟着 5 秒行情跳。
		 */
		function HotBoard(props) {
			const config = props.config
			const watchSymbols = props.watchSymbols ?? []
			const watchlistMax = Number(props.watchlistMax) || 20
			const count = Math.min(20, Math.max(3, Number(config?.hotBoardCount) || 8))
			const [market, setMarket] = react.useState(config?.hotBoardMarket ?? "cn")
			const [state, setState] = react.useState({ status: "loading", items: [], error: null })
			const [busy, setBusy] = react.useState("")
			// 榜单占高度（默认展开，看腻了可以折起来）—— 只影响这一段，不动配置
			const [folded, setFolded] = react.useState(false)
			// 设置里换了默认榜，以配置为准（用户在面板上点过 tab 之后以点过的为准）
			react.useEffect(() => {
				if (config?.hotBoardMarket) setMarket(config.hotBoardMarket)
			}, [config?.hotBoardMarket])
			react.useEffect(() => {
				let alive = true
				const load = () => {
					fetchJson(HOT_URL + "?market=" + encodeURIComponent(market) + "&limit=" + count)
						.then((body) => {
							if (!alive) return
							setState({ status: "ok", items: Array.isArray(body?.items) ? body.items : [], error: body?.error ? String(body.error) : null })
						})
						.catch((error) => {
							if (!alive) return
							setState((previous) => ({ status: "error", items: previous.items ?? [], error: String(error?.message ?? error) }))
						})
				}
				load()
				const timer = setInterval(load, 60000)
				return () => {
					alive = false
					clearInterval(timer)
				}
			}, [market, count])
			const full = watchSymbols.length >= watchlistMax
			const add = (item) => {
				if (busy) return
				setBusy(item.symbol)
				postJson(CONFIG_URL, { watchlist: [...watchSymbols, item.symbol] })
					.then((body) => {
						if (!body?.ok) throw new Error(String(body?.error ?? body?.message ?? "保存失败"))
						props.onAdded?.(item.symbol)
					})
					.catch((error) => setState((previous) => ({ ...previous, error: String(error?.message ?? error) })))
					.finally(() => setBusy(""))
			}
			const rows = state.items.map((item) => {
				const tone = toneOf(item.changePct, config?.colorScheme)
				const added = watchSymbols.includes(item.symbol)
				return h(
					"div",
					{
						key: item.symbol,
						className: "dsp-hot-row",
						title: item.symbol + (item.turnover ? " · 成交额 " + formatMoney(item.turnover, "") : ""),
					},
					h("span", { className: "dsp-name" }, item.name),
					h("span", { className: "dsp-price dsp-" + tone }, formatPrice(item.price, item.digits)),
					h("span", { className: "dsp-pct dsp-" + tone }, formatPct(item.changePct)),
					added
						? h("span", { className: "dsp-hot-done", title: "已在自选" }, "✓")
						: full
							? h("span", { className: "dsp-hot-done", title: "自选满了（" + watchlistMax + " 只）—— 去 设置 → 模拟炒股 删一只" }, "满")
							: h(
									"button",
									{
										type: "button",
										className: "dsp-hot-add",
										disabled: busy === item.symbol,
										title: "加入自选（之后它会进入宠物的决策范围）",
										onClick: () => add(item),
									},
									busy === item.symbol ? "…" : "＋",
								),
				)
			})
			return h(
				"div",
				{ className: "dsp-hot" },
				h(
					"div",
					{ className: "dsp-hot-head" },
					h(
						"button",
						{
							type: "button",
							className: "dsp-hot-fold",
							title: folded ? "展开热门榜" : "收起热门榜",
							onClick: () => setFolded((value) => !value),
						},
						h("span", { className: "dsp-label" }, "热门榜"),
						h("span", { className: "dsp-hot-fold-icon" }, folded ? "▸" : "▾"),
					),
					h(
						"span",
						{ className: "dsp-hot-tabs" },
						...HOT_MARKETS.map((entry) =>
							h(
								"button",
								{
									key: entry.id,
									type: "button",
									className: "dsp-hot-tab",
									"data-on": market === entry.id ? "true" : "false",
									title: entry.label + " · 按成交额排序",
									onClick: () => setMarket(entry.id),
								},
								entry.label,
							),
						),
					),
				),
				folded ? null : rows.length ? null : h("div", { className: "dsp-hint" }, state.status === "loading" ? "榜单加载中…" : "这张榜今天没数据"),
				folded ? null : rows,
				!folded && state.error ? h("div", { className: "dsp-hint" }, "榜单暂时取不到：" + state.error) : null,
			)
		}

		/** 持仓明细（密度 B）。行情缺失按成本价估值并标 ≈。 */
		function PositionList(props) {
			const positions = props.positions ?? []
			if (!positions.length) return h("div", { className: "dsp-muted" }, "还没有持仓 —— 下面下一单试试")
			return h(
				"div",
				{ style: css.field },
				h("span", { className: "dsp-label" }, "持仓"),
				...positions.map((row) =>
					h(
						"div",
						{ key: row.symbol, className: "dsp-qrow", title: row.symbol },
						h("span", { className: "dsp-name" }, String(row.symbol.split(":")[1] ?? row.symbol).slice(0, 10)),
						h("span", { className: "dsp-qty" }, String(row.qty)),
						h("span", { className: "dsp-price" }, formatPrice(row.price, row.digits ?? 2) + (row.stale ? "≈" : "")),
						h("span", { className: "dsp-pct dsp-" + toneOf(row.unrealizedPct, "cn") }, formatPct(row.unrealizedPct)),
						h("span", { className: "dsp-chg" }, formatSignedMoney(row.unrealized, row.currency)),
					),
				),
			)
		}

		/**
		 * 手动下单。M2 只有手动（M3 才让宠物自己下）。
		 * 拒单是正经结果：原因原样回显，不弹异常（docs/01 §8）。
		 */
		function OrderForm(props) {
			const quotes = props.quotes ?? []
			const [symbol, setSymbol] = react.useState("")
			const [qty, setQty] = react.useState("10")
			const [busy, setBusy] = react.useState(false)
			const [report, setReport] = react.useState(null)
			const current = symbol || quotes[0]?.symbol || ""
			if (!quotes.length) return h("div", { className: "dsp-muted" }, "没有可下单的标的 —— 先加自选股")
			const submit = (side) => {
				setBusy(true)
				setReport(null)
				postJson(ORDER_URL, { symbol: current, side, qty: Number(qty), reason: "手动下单" })
					.then((body) => {
						if (body?.ok) {
							const fill = body.fill ?? {}
							setReport({ ok: true, text: (side === "buy" ? "买入 " : "卖出 ") + fill.qty + " 股 @ " + formatPrice(fill.price, 2) + " · 费用 " + formatPrice(fill.fee?.total, 2) })
						} else {
							setReport({ ok: false, text: "被拒：" + String(body?.reject?.message ?? body?.error ?? "未知原因") })
						}
						props.onEvent?.(body?.event)
						props.onDone?.(body)
					})
					.catch((error) => setReport({ ok: false, text: String(error?.message ?? error) }))
					.finally(() => setBusy(false))
			}
			return h(
				"div",
				{ style: css.field },
				h("span", { className: "dsp-label" }, "手动下单（模拟盘）"),
				h(
					"div",
					{ style: { ...css.row, flexWrap: "wrap" } },
					h(
						"select",
						{ className: "dsp-input", value: current, style: { maxWidth: "128px" }, onChange: (event) => setSymbol(event.target.value) },
						...quotes.map((quote) => h("option", { key: quote.symbol, value: quote.symbol }, quote.name || quote.code || quote.symbol)),
					),
					h("input", { className: "dsp-input", style: { width: "62px" }, type: "number", min: 1, value: qty, onChange: (event) => setQty(event.target.value), title: "数量（A 股 100 股一手）" }),
					h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: () => submit("buy") }, "买"),
					h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: () => submit("sell") }, "卖"),
				),
				report ? h("div", { className: "dsp-hint" }, report.text) : null,
				h("div", { className: "dsp-hint" }, "纯模拟：不接券商、不下真实委托。撮合档位与本金在 设置 → 模拟炒股 里改。"),
			)
		}

		/** 成交流水（密度 B）。stamp 变化才重取，不掺进 5s 行情轮询。 */
		function TradeList(props) {
			const stamp = props.stamp ?? 0
			const state = useJson(HISTORY_URL + "?limit=8&_=" + stamp)
			const trades = state.body?.trades ?? []
			if (!trades.length) return h("div", { className: "dsp-muted" }, "还没有成交流水")
			return h(
				"div",
				{ style: css.field },
				h("span", { className: "dsp-label" }, "最近成交"),
				...trades.map((row) =>
					h(
						"div",
						{ key: row.id, className: "dsp-qrow", title: new Date(row.ts).toLocaleString() },
						h("span", { className: "dsp-name" }, (row.side === "buy" ? "买 " : "卖 ") + String(row.symbol?.split(":")[1] ?? row.symbol)),
						h("span", { className: "dsp-qty" }, String(row.qty)),
						h("span", { className: "dsp-price" }, formatPrice(row.price, 2)),
						h("span", { className: "dsp-chg" }, formatMoney(row.fee?.total ?? 0, row.currency)),
					),
				),
			)
		}

		/** 撮合档位（docs/01 §8 三档）。文案说清「严格度」而不是术语，用户才知道自己在选什么。 */
		const FILL_MODES = [
			{ id: "simple", label: "简单：只看钱够不够" },
			{ id: "semi", label: "半真实：含费用与滑点（默认）" },
			{ id: "real", label: "真实：再算 T+1 / 涨跌停 / 整手" },
		]
		const FILL_HINTS = {
			simple: "全额成交、零费用、零滑点，允许碎股 —— 适合只想看数字变",
			semi: "加佣金、印花税、过户费与滑点，A 股按 100 股一手校验",
			real: "再加 T+1 锁定、涨跌停、停牌与限价单校验，最接近真实规则",
		}

		/**
		 * 拒单/跳过码 → 一句人话（宿主 lib/intent.js 的 DROP_CODES 镜像）。
		 * 面板只看这个表做显示；判定永远以宿主为准（同码不同文案会以宿主的 message 优先）。
		 */
		const DROP_LABEL = {
			"bad-intent": "意图不完整",
			"not-watched": "不在自选里",
			"short-not-allowed": "持仓不够也不能卖空",
			duplicate: "重复下单",
			"too-many-orders": "单轮委托太多",
			"position-cap": "单只仓位到顶",
			"insufficient-cash": "现金不够",
			"too-small": "金额凑不齐一手",
			"no-quote": "没行情",
			"bad-order": "委托格式不对",
			"unknown-symbol": "认不出的代码",
			"limit-up": "涨停买不进",
			"limit-down": "跌停卖不出",
			"suspended": "停牌",
			"t-plus-one": "T+1 还没解锁",
			"odd-lot": "不是整手",
		}
		/** 把码翻成人话；宿主给了 message 就用宿主的（更具体，比如「一手 100 股，约 148106 CNY」）。 */
		function explainCode(code, message) {
			if (typeof message === "string" && message.trim()) return message.trim()
			return DROP_LABEL[code] ?? String(code ?? "未知原因")
		}

		/** 热门榜的三张榜（id 与宿主 /hot 的 market 参数一致）。 */
		const HOT_MARKETS = [
			{ id: "cn", label: "A股" },
			{ id: "hk", label: "港股" },
			{ id: "us", label: "美股" },
		]

		/** 面板密度。C 起是 M5 的三样：净值曲线 / K 线 / 回测。 */
		const PANEL_DETAILS = [
			{ id: "A", label: "A：行情 + 总资产" },
			{ id: "B", label: "B：+ 持仓 / 流水 / 下单" },
			{ id: "C", label: "C：+ 净值曲线" },
			{ id: "D", label: "D：+ 60 日 K 线" },
			{ id: "E", label: "E：+ 回测快进" },
		]

		/**
		 * 多币种口径（ADR-014）。只有这两档是真实现了的 —— 枚举里另外两个历史值
		 * （notional / usd）在 M5 收尾时删掉了，免得「填了 usd 却按 single 跑」这种看不懂的行为。
		 */
		const CURRENCY_MODES = [
			{ id: "single", label: "单池（自动换汇）" },
			{ id: "per-market", label: "各市场分开（不换汇）" },
		]
		const CURRENCY_HINTS = {
			single: "账户只有一池本位币：买外股时按下面那张汇率表自动换汇。默认，新手最不容易懵",
			"per-market": "各币种各用各的钱：人民币现金买不了美股，钱不够就老实拒单（更较真）",
		}

		/** 重置账本：清空成交与出入金，按当前本金重新开户。破坏性，必须二次确认。 */
		function ResetBook() {
			const [busy, setBusy] = react.useState(false)
			const [note, setNote] = react.useState(null)
			const run = () => {
				if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("重置模拟盘账本？成交、出入金、持仓会全部清空，不可撤销。")) return
				setBusy(true)
				postJson(RESET_URL, { confirm: true })
					.then((body) => {
						setNote(body?.ok ? "已重置" : String(body?.error ?? "重置失败"))
						snapshotStore.poke()
					})
					.catch((error) => setNote(String(error?.message ?? error)))
					.finally(() => setBusy(false))
			}
			return h(
				"div",
				{ style: { ...css.row, flexWrap: "wrap", paddingTop: "4px" } },
				h("button", { type: "button", className: "dsp-btn", disabled: busy, onClick: run }, "重置账本"),
				h("span", { className: "dsp-hint" }, note ?? "清空全部成交与出入金，回到本金"),
			)
		}

		/**
		 * 设置里的「AI 决策方式」区块（M3.5）。
		 *
		 * 默认 off —— 装完一个都不启用，选哪一档完全由用户决定：
		 *   复用会话模型 / 选 DSH 模型分组 / 自定义接口（后两种才需要填东西）。
		 * 前两种不存 key（请求走 DSH 的 llm 服务），自定义接口才需要 key，优先读环境变量。
		 */
		function LlmSection({ current, update }) {
			const info = useJson(LLM_URL)
			const body = info.body
			const modes = Array.isArray(body?.modes) && body.modes.length ? body.modes : LLM_MODE_FALLBACK
			const mode = current.llmMode ?? "off"
			const [testing, setTesting] = react.useState(false)
			const [testResult, setTestResult] = react.useState(null)
			const providers = body?.options?.providers ?? []
			const selected = providers.find((entry) => entry.id === current.llmProvider) ?? null
			const models = selected?.models ?? []
			const usage = body?.usage ?? { calls: 0, tokens: 0 }
			const budget = Number(body?.budget ?? current.dailyCallBudget ?? 20)
			const session = body?.session
			/**
			 * 这一档还缺什么。以前只有「第一次真调用」才会失败（code: mode-off / 401 / 404），
			 * 用户得自己猜哪儿没填 —— 现在选完就在设置卡里说清楚。
			 */
			const missing = []
			if (mode === "provider") {
				if (!current.llmProvider) missing.push("provider")
				if (!current.llmModel) missing.push("模型")
			}
			if (mode === "custom") {
				if (!current.llmBaseUrl) missing.push("baseURL")
				if (!current.llmModel) missing.push("模型")
				// 面板里刚输的 key 还没保存，所以「输入框有值」也算已填；存过的话 server 会说 hasApiKey
				if (!current.llmApiKey && body?.hasApiKey !== true) missing.push("key（或环境变量 " + (body?.apiKeyEnv ?? "DSP_LLM_KEY") + "）")
			}
			const test = () => {
				if (testing) return
				setTesting(true)
				setTestResult(null)
				postJson(LLM_TEST_URL, { mode })
					.then((result) => setTestResult(result))
					.catch((failure) => setTestResult({ ok: false, message: String(failure?.message ?? failure) }))
					.finally(() => setTesting(false))
			}
			return h(
				"div",
				{ style: css.field },
				h("span", { className: "dsp-label" }, "AI 决策方式（可选；默认不启用，会花 token）"),
				h(
					"div",
					{ style: { ...css.row, flexWrap: "wrap" } },
					...modes.map((entry) =>
						h(
							"label",
							{ key: entry.id, className: "dsp-radio", "data-on": mode === entry.id ? "true" : "false", title: entry.describe ?? "" },
							h("input", { type: "radio", name: "dsp-llm-mode", checked: mode === entry.id, onChange: () => update({ llmMode: entry.id }) }),
							h("span", { style: css.small }, entry.label),
						),
					),
				),
				h("span", { className: "dsp-hint" }, (modes.find((entry) => entry.id === mode) ?? modes[0])?.describe ?? ""),
				// 选了要配置的档却没填全：现在就说明白，别等第一次真调用才 401
				missing.length
					? h("span", { className: "dsp-hint", style: { color: "var(--dsw-alias-warning,#d1a022)" } }, "还差：" + missing.join(" / ") + " —— 填完再点「试一次」")
					: null,

				// 复用会话模型：把当前会话模型亮出来，只读
				mode === "session"
					? h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h("span", { className: "dsp-label" }, "当前会话模型"),
							h("span", { style: css.small }, session ? session.provider + " / " + session.model : "读不到（DSH 没装默认模型服务？）"),
						)
					: null,

				// 选 DSH 模型分组：provider 列表就是「设置 → 模型」里那几组
				mode === "provider"
					? h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h(
								"select",
								{
									className: "dsp-input",
									style: { maxWidth: "160px" },
									value: current.llmProvider ?? "",
									onChange: (event) => update({ llmProvider: event.target.value, llmModel: "" }),
								},
								h("option", { value: "" }, providers.length ? "选 provider…" : "读不到 provider 列表"),
								...providers.map((entry) => h("option", { key: entry.id, value: entry.id }, entry.name)),
							),
							models.length
								? h(
										"select",
										{ className: "dsp-input", style: { maxWidth: "160px" }, value: current.llmModel ?? "", onChange: (event) => update({ llmModel: event.target.value }) },
										h("option", { value: "" }, "选模型…"),
										...models.map((entry) => h("option", { key: entry.id, value: entry.id }, entry.name)),
									)
								: h("input", {
										className: "dsp-input",
										style: { width: "140px" },
										placeholder: "模型 id（这个组没提供列表）",
										value: current.llmModel ?? "",
										onChange: (event) => update({ llmModel: event.target.value }),
									}),
						)
					: null,

				// 自定义接口：baseURL / model / key
				mode === "custom"
					? h(
							"div",
							{ style: css.field },
							h("input", {
								className: "dsp-input",
								placeholder: "baseURL，例如 https://api.example.com/v1",
								value: current.llmBaseUrl ?? "",
								onChange: (event) => update({ llmBaseUrl: event.target.value }),
							}),
							h("input", {
								className: "dsp-input",
								placeholder: "model，例如 gpt-4o-mini / deepseek-chat",
								value: current.llmModel ?? "",
								onChange: (event) => update({ llmModel: event.target.value }),
							}),
							h("input", {
								className: "dsp-input",
								type: "password",
								placeholder: "API key（留空则读环境变量 " + (body?.apiKeyEnv ?? "DSP_LLM_KEY") + "）",
								value: current.llmApiKey ?? "",
								onChange: (event) => update({ llmApiKey: event.target.value }),
							}),
							h("span", { className: "dsp-hint" }, "key 存在本机 config.json；更稳的做法是设环境变量 " + (body?.apiKeyEnv ?? "DSP_LLM_KEY") + "，这里留空。"),
						)
					: null,

				mode === "off"
					? null
					: h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h(
								"label",
								{ className: "dsp-check" },
								h("input", { type: "checkbox", checked: current.llmAdvisory === true, onChange: (event) => update({ llmAdvisory: event.target.checked }) }),
								h("span", { style: css.small }, "只让它说，不让它下单（订单仍来自预设策略）"),
							),
							h("span", { className: "dsp-label" }, "每日上限"),
							h("input", {
								className: "dsp-input",
								style: { width: "64px" },
								type: "number",
								min: 0,
								value: current.dailyCallBudget ?? 20,
								onChange: (event) => update({ dailyCallBudget: event.target.value }),
							}),
							h("span", { className: "dsp-hint" }, "0 = 不限；今日 " + usage.calls + " 次 / " + usage.tokens + " tokens"),
							h("span", { className: "dsp-label" }, "温度"),
							h("input", {
								className: "dsp-input",
								style: { width: "56px" },
								type: "number",
								min: 0,
								max: 2,
								step: 0.1,
								value: current.llmTemperature ?? 0.4,
								onChange: (event) => update({ llmTemperature: event.target.value }),
							}),
							h("span", { className: "dsp-label" }, "最大 tokens"),
							h("input", {
								className: "dsp-input",
								style: { width: "64px" },
								type: "number",
								min: 100,
								max: 4000,
								step: 50,
								value: current.llmMaxTokens ?? 600,
								onChange: (event) => update({ llmMaxTokens: event.target.value }),
							}),
						),

				mode === "off"
					? null
					: h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h("button", { type: "button", className: "dsp-btn", disabled: testing, onClick: test }, testing ? "试…" : "试一次（少量 token）"),
							testResult
								? h(
										"span",
										{ style: { ...css.small, color: testResult.ok ? undefined : "var(--dsw-alias-warning,#d1a022)" } },
										testResult.ok
											? "✔ " + (testResult.provider || "custom") + " / " + testResult.model + " · " + (testResult.usage?.total ?? 0) + " tokens · " + testResult.ms + "ms"
											: "✘ " + (testResult.message ?? testResult.code ?? "失败"),
									)
								: null,
						),
				h("span", { className: "dsp-hint" }, "这一档改了要保存；「只让它说」最安全 —— 看法由模型给，下单仍走预设策略。"),
			)
		}

		/** 设置卡片：自选股 + 市场开关 + 轮询 + 免责声明。保存走 POST /config 补丁。 */
		/**
		 * 设置页的一块（照 dsh-pet 的分组习惯）：一组一张卡，卡头是标题 + 一句小字。
		 * 以前整个设置页是一根长列表 + 三条分隔线，几十个控件连成一片，找东西全靠滚。
		 */
		function Group({ title, sub, right, children }) {
			return h(
				"div",
				{ className: "dsp-setcard" },
				h(
					"div",
					{ className: "dsp-setcard-head" },
					h("span", { className: "dsp-setcard-title" }, title),
					sub ? h("span", { className: "dsp-setcard-sub" }, sub) : null,
					h("span", { style: { flex: "1 1 auto" } }),
					right ?? null,
				),
				h("div", { className: "dsp-setgrid" }, children),
			)
		}

		/** 一个字段：标签一行、控件一行（控件吃满格子宽度）。说明走问号的气泡，不占版面。 */
		function Field({ label, help, wide, children }) {
			return h(
				"div",
				{ className: "dsp-setfield" + (wide ? " dsp-setfield--wide" : "") },
				h(
					"span",
					{ className: "dsp-setlabel" },
					label,
					help ? h("span", { className: "dsp-help", title: help }, "?") : null,
				),
				children,
			)
		}

		/** 一组 radio 胶囊（策略 / 档位 / 位置这类互斥枚举都用它）。 */
		function ChoiceRow({ name, value, items, onChange }) {
			return h(
				"div",
				{ style: { ...css.row, flexWrap: "wrap" } },
				...items.map((entry) =>
					h(
						"label",
						{ key: entry.id, className: "dsp-radio", "data-on": value === entry.id ? "true" : "false", title: entry.hint ?? entry.describe ?? "" },
						h("input", { type: "radio", name, checked: value === entry.id, onChange: () => onChange(entry.id) }),
						h("span", { style: css.small }, entry.label),
					),
				),
			)
		}

		function SettingsCard() {
			const snapshot = useSnapshot()
			const config = snapshot.body?.config
			const [draft, setDraft] = react.useState(null)
			const [saving, setSaving] = react.useState(false)
			const [result, setResult] = react.useState(null)
			const current = draft ?? {
				watchlistText: (config?.watchlist ?? []).map((entry) => entry.symbol).join(", "),
				us: config?.market?.us !== false,
				cn: config?.market?.cn !== false,
				hk: config?.market?.hk !== false,
				pollIntervalSec: config?.pollIntervalSec ?? 5,
				showDisclaimer: config?.showDisclaimer !== false,
				tickerPlacement: config?.tickerPlacement ?? "dock",
				sidePanelWidth: config?.sidePanelWidth ?? 280,
				panelWidth: config?.panelWidth ?? 260,
				sidePanelPinned: config?.sidePanelPinned !== false,
				fillMode: config?.fillMode ?? "semi",
				currencyMode: config?.currencyMode ?? "single",
				strategy: config?.strategy ?? "dca",
				dcaNotional: config?.dcaNotional ?? 5000,
				// AI 决策方式（M3.5）：默认 off；key 永不回填（只回「存过没有」）
				llmMode: config?.llmMode ?? "off",
				llmProvider: config?.llmProvider ?? "",
				llmModel: config?.llmModel ?? "",
				llmBaseUrl: config?.llmBaseUrl ?? "",
				llmApiKey: "",
				llmApiKeySet: config?.hasApiKey === true,
				llmAdvisory: config?.llmAdvisory === true,
				dailyCallBudget: config?.dailyCallBudget ?? 20,
				llmTemperature: config?.llmTemperature ?? 0.4,
				llmMaxTokens: config?.llmMaxTokens ?? 600,
				// 触发层（M4）
				takeProfitPct: config?.takeProfitPct ?? 0,
				stopLossPct: config?.stopLossPct ?? 0,
				// 卖出型策略（M4 收尾）
				targetPositionPct: config?.targetPositionPct ?? 15,
				rebalanceBandPct: config?.rebalanceBandPct ?? 3,
				tierStepPct: config?.tierStepPct ?? 10,
				tierSellPct: config?.tierSellPct ?? 34,
				petId: config?.petId ?? "",
				petSummarySec: config?.petSummarySec ?? 0,
				decisionTrigger: config?.decisionTrigger ?? "manual",
				decisionIntervalMin: config?.decisionIntervalMin ?? 30,
				volatilityThresholdPct: config?.volatilityThresholdPct ?? 5,
				autoLlmAck: config?.autoLlmAck === true,
				panelDetail: config?.panelDetail ?? "A",
				backtestDays: config?.backtestDays ?? 60,
				initialCash: config?.initialCash ?? 200000,
				fxUsd: config?.fx?.USD ?? 7.2,
				fxHkd: config?.fx?.HKD ?? 0.92,
			}
			const update = (patch) => setDraft({ ...current, ...patch })
			const save = () => {
				setSaving(true)
				const patch = {
					watchlist: parseSymbolsText(current.watchlistText),
					market: { us: current.us, cn: current.cn, hk: current.hk },
					pollIntervalSec: Number(current.pollIntervalSec) || 5,
					showDisclaimer: current.showDisclaimer,
					tickerPlacement: current.tickerPlacement,
					sidePanelWidth: Number(current.sidePanelWidth) || 280,
					panelWidth: Number(current.panelWidth) || 260,
					sidePanelPinned: current.sidePanelPinned,
					fillMode: current.fillMode,
					currencyMode: current.currencyMode,
					strategy: current.strategy,
					dcaNotional: Number(current.dcaNotional) || 5000,
					llmMode: current.llmMode,
					llmProvider: current.llmProvider,
					llmModel: current.llmModel,
					llmBaseUrl: current.llmBaseUrl,
					// 留空 = 不改已存的 key（只有显式输入才覆盖，避免「保存一次就清掉」）
					...(current.llmApiKey ? { llmApiKey: current.llmApiKey } : {}),
					llmAdvisory: current.llmAdvisory === true,
					dailyCallBudget: Number(current.dailyCallBudget) || 0,
					// 温度可以是 0（确定性输出），别用 || 兜底把它顶回 0.4
					llmTemperature: Number.isFinite(Number(current.llmTemperature)) ? Number(current.llmTemperature) : 0.4,
					llmMaxTokens: Number(current.llmMaxTokens) || 600,
					takeProfitPct: Number(current.takeProfitPct) || 0,
					stopLossPct: Number(current.stopLossPct) || 0,
					targetPositionPct: Number(current.targetPositionPct) || 15,
					rebalanceBandPct: Number(current.rebalanceBandPct) || 0,
					tierStepPct: Number(current.tierStepPct) || 0,
					tierSellPct: Number(current.tierSellPct) || 34,
					petId: current.petId,
					petSummarySec: Number(current.petSummarySec) || 0,
					decisionTrigger: current.decisionTrigger,
					decisionIntervalMin: Number(current.decisionIntervalMin) || 30,
					volatilityThresholdPct: Number(current.volatilityThresholdPct) || 5,
					autoLlmAck: current.autoLlmAck === true,
					panelDetail: current.panelDetail,
					backtestDays: Number(current.backtestDays) || 60,
					initialCash: Number(current.initialCash) || 200000,
					fx: { USD: Number(current.fxUsd) || 7.2, HKD: Number(current.fxHkd) || 0.92 },
				}
				fetchJson(CONFIG_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) })
					.then((body) => {
						setResult({ ok: true, warnings: body?.warnings ?? [], config: body?.config })
						setDraft(null)
					})
					.catch((error) => setResult({ ok: false, message: String(error?.message ?? error) }))
					.finally(() => setSaving(false))
			}
			const strategies = snapshot.body?.strategies ?? STRATEGY_FALLBACK
			const triggers = snapshot.body?.trigger?.list ?? TRIGGER_FALLBACK
			const sideShown = current.tickerPlacement === "side" || current.tickerPlacement === "panel"
			const strategyMeta = strategies.find((entry) => entry.id === current.strategy) ?? null
			/**
			 * 这一卡的策略到底在不在下单：AI 决策方式开着、且没勾「只让它说」时，每轮委托由模型出，
			 * 预设策略完全不参与（lib/index.js 的 runDecision 那个 if 分岔）。以前只有决策卡标题会变，
			 * 策略卡看不出区别，用户改完以为生效了 —— 这里把口径直接写在卡上。
			 */
			const aiMode = String(current.llmMode ?? "off")
			const aiTakesOrders = aiMode !== "off" && current.llmAdvisory !== true
			const aiModeLabel = (LLM_MODE_FALLBACK.find((entry) => entry.id === aiMode) ?? { label: aiMode }).label
			const placementLabel = (PLACEMENTS.find((entry) => entry.id === current.tickerPlacement) ?? PLACEMENTS[0])?.label ?? ""
			const dirty = draft !== null
			return h(
				"div",
				{ className: "dsp-setwrap" },
				h("div", { style: css.spread }, h("span", { className: "dsp-phead-title" }, "🐟 模拟炒股"), h(DisclaimerPill, { config })),
				h("div", { className: "dsp-hint" }, "三市场行情 + 宠物模拟盘。纯娱乐：不接券商、不下真实委托、不碰真实资金。"),

				h(
					Group,
					{ title: "自选与行情", sub: "看什么、多久刷一次" },
					h(
						Field,
						{ label: "自选股", wide: true, help: "逗号 / 空格 / 换行分隔，最多 20 只；也可以直接写 600519 或 NVDA" },
						h("textarea", {
							className: "dsp-textarea",
							value: current.watchlistText,
							placeholder: "us:NVDA, sh:600519, hk:00700",
							onChange: (event) => update({ watchlistText: event.target.value }),
						}),
					),
					h(
						Field,
						{ label: "市场", wide: true, help: "关掉某个市场，自选里该市场的票就不再请求也不再显示" },
						h(
							"div",
							{ style: { ...css.row, flexWrap: "wrap" } },
							h("label", { className: "dsp-check" }, h("input", { type: "checkbox", checked: current.us, onChange: (event) => update({ us: event.target.checked }) }), h("span", { style: css.small }, "美股")),
							h("label", { className: "dsp-check" }, h("input", { type: "checkbox", checked: current.cn, onChange: (event) => update({ cn: event.target.checked }) }), h("span", { style: css.small }, "A 股")),
							h("label", { className: "dsp-check" }, h("input", { type: "checkbox", checked: current.hk, onChange: (event) => update({ hk: event.target.checked }) }), h("span", { style: css.small }, "港股")),
						),
					),
					h(
						Field,
						{ label: "轮询间隔（秒）", help: "休市时宿主自动降到 60 秒一次，不会一直打行情源" },
						h("input", { className: "dsp-input", type: "number", min: 2, max: 300, value: current.pollIntervalSec, onChange: (event) => update({ pollIntervalSec: event.target.value }) }),
					),
					h(
						Field,
						{ label: "免责声明" },
						h(
							"label",
							{ className: "dsp-check" },
							h("input", { type: "checkbox", checked: current.showDisclaimer, onChange: (event) => update({ showDisclaimer: event.target.checked }) }),
							h("span", { style: css.small }, "显示「模拟盘 · 不构成投资建议」"),
						),
					),
				),

				h(
					Group,
					{ title: "面板与显示", sub: "行情条放哪儿、面板多厚" },
					h(
						Field,
						{ label: "行情条位置", wide: true, help: "最底端会排在「轮次 · tok/s · 缓存命中」那条状态栏下面；右侧面板可以收起成一条竖把手" },
						h(ChoiceRow, { name: "dsp-ticker-placement", value: current.tickerPlacement, items: PLACEMENTS, onChange: (id) => update({ tickerPlacement: id }) }),
					),
					sideShown
						? h(
								Field,
								{ label: current.tickerPlacement === "panel" ? "窄栏宽度（px）" : "浮层面板宽度（px）", help: current.tickerPlacement === "panel" ? "160–320" : "180–460" },
								h("input", {
									className: "dsp-input",
									type: "number",
									min: current.tickerPlacement === "panel" ? 160 : 180,
									max: current.tickerPlacement === "panel" ? 320 : 460,
									value: current.tickerPlacement === "panel" ? current.panelWidth : current.sidePanelWidth,
									onChange: (event) => update(current.tickerPlacement === "panel" ? { panelWidth: event.target.value } : { sidePanelWidth: event.target.value }),
								}),
							)
						: null,
					sideShown
						? h(
								Field,
								{ label: "默认展开" },
								h(
									"label",
									{ className: "dsp-check" },
									h("input", { type: "checkbox", checked: current.sidePanelPinned, onChange: (event) => update({ sidePanelPinned: event.target.checked }) }),
									h("span", { style: css.small }, "常驻展开（取消则默认收起）"),
								),
							)
						: null,
					h(
						Field,
						{ label: "面板密度", wide: true, help: "C 起是 M5 的三样：净值曲线 / 60 日 K 线 / 回测快进" },
						h(ChoiceRow, { name: "dsp-panel-detail", value: current.panelDetail, items: PANEL_DETAILS, onChange: (id) => update({ panelDetail: id }) }),
					),
					h("span", { className: "dsp-hint dsp-setfield--wide" }, "当前：" + placementLabel + " · 密度 " + current.panelDetail),
				),

				h(
					Group,
					{ title: "热门榜", sub: "面板里那张「今天成交额最高」的榜，点「＋」就加进自选" },
					h(
						Field,
						{ label: "显示热门榜" },
						h(
							"label",
							{ className: "dsp-check" },
							h("input", { type: "checkbox", checked: current.hotBoardEnabled !== false, onChange: (event) => update({ hotBoardEnabled: event.target.checked }) }),
							h("span", { style: css.small }, "只影响展示，不影响决策"),
						),
					),
					h(
						Field,
						{ label: "默认榜" },
						h(ChoiceRow, { name: "dsp-hot-market", value: current.hotBoardMarket, items: HOT_MARKETS, onChange: (id) => update({ hotBoardMarket: id }) }),
					),
					h(
						Field,
						{ label: "显示条数", help: "3–20；榜单按成交额从高到低，只影响面板显示几条" },
						h("input", {
							className: "dsp-input",
							type: "number",
							min: 3,
							max: 20,
							value: current.hotBoardCount,
							onChange: (event) => update({ hotBoardCount: event.target.value }),
						}),
					),
				),

				h(
					Group,
					{ title: "模拟盘账户", sub: "本金、汇率与撮合严格度" },
					h(
						Field,
						{ label: "本金（重置后生效）", help: "默认 20 万（ADR-005）。改这里不会动现有持仓，重置才按新本金重新开户" },
						h("input", { className: "dsp-input", type: "number", min: 0, step: 10000, value: current.initialCash, onChange: (event) => update({ initialCash: event.target.value }) }),
					),
					// 已有账本的人真正要的是「补钱」而不是「改本金」：initialCash 只在开户与 /reset 时写（docs/09 §65），
					// 不把出路写在这儿，用户只会以为「只能重置」，或者改完发现没生效（2026-12-02 真撞到）。
					h("span", { className: "dsp-hint dsp-setfield--wide" }, "改这一格只影响「重置后」的新账户；已经在跑的话，加钱 / 抽钱用右侧面板「模拟盘账户」里的「入金 / 出金」—— 记一条出入金进账本，成交与净值历史都留着。想从新本金干干净净重来才用「重置账本」。"),
					h(
						Field,
						{ label: "汇率 1 USD = ¥", help: "M2 起不接汇率源，静态表可手改" },
						h("input", { className: "dsp-input", type: "number", min: 0.01, step: 0.01, value: current.fxUsd, onChange: (event) => update({ fxUsd: event.target.value }) }),
					),
					h(
						Field,
						{ label: "汇率 1 HKD = ¥", help: "只影响折算与显示，不回溯历史记录" },
						h("input", { className: "dsp-input", type: "number", min: 0.01, step: 0.01, value: current.fxHkd, onChange: (event) => update({ fxHkd: event.target.value }) }),
					),
					h(
						Field,
						{ label: "多币种口径", help: CURRENCY_HINTS[current.currencyMode] ?? "" },
						h(ChoiceRow, { name: "dsp-currency-mode", value: current.currencyMode, items: CURRENCY_MODES, onChange: (id) => update({ currencyMode: id }) }),
					),
					h(
						Field,
						{ label: "撮合档位", wide: true, help: FILL_HINTS[current.fillMode] ?? "" },
						h(ChoiceRow, { name: "dsp-fill-mode", value: current.fillMode, items: FILL_MODES, onChange: (id) => update({ fillMode: id }) }),
					),
				),

				// 风控单独一张卡：它不是策略，而是先于策略与模型的一道闸（docs/15 §二）
				h(
					Group,
					{ title: "风控", sub: "先于策略与模型 · 0 = 不启用" },
					h(
						Field,
						{ label: "止盈 +%", help: "相对持仓均价；触发就清仓（不做分批减仓）" },
						h("input", { className: "dsp-input", type: "number", min: 0, max: 1000, step: 1, value: current.takeProfitPct, onChange: (event) => update({ takeProfitPct: event.target.value }) }),
					),
					h(
						Field,
						{ label: "止损 -%", help: "相对持仓均价；触发就清仓" },
						h("input", { className: "dsp-input", type: "number", min: 0, max: 100, step: 1, value: current.stopLossPct, onChange: (event) => update({ stopLossPct: event.target.value }) }),
					),
					h("span", { className: "dsp-hint dsp-setfield--wide" }, "账本会把这类成交记成 take-profit / stop-loss，与策略下单分得开。"),
				),

				h(
					Group,
					{ title: "决策策略", sub: aiTakesOrders ? "零 token，规则算的 · AI 在拿主意，这一卡不参与下单" : "零 token，规则算的" },
					h(
						Field,
						{ label: "预设策略", wide: true, help: strategyMeta?.describe ?? "" },
						h(ChoiceRow, {
							name: "dsp-strategy",
							value: current.strategy,
							items: strategies.map((entry) => ({ id: entry.id, label: entry.label, hint: entry.describe })),
							onChange: (id) => update({ strategy: id }),
						}),
					),
					h(
						Field,
						{ label: "定投每只金额（¥）", help: "只有「定投」用；买不起一手时护栏会明确报 too-small" },
						h("input", { className: "dsp-input", type: "number", min: 100, step: 500, value: current.dcaNotional, onChange: (event) => update({ dcaNotional: event.target.value }) }),
					),
					h(
						Field,
						{ label: "再平衡目标仓位（%）", help: "只有「再平衡」用：每只拉到净值的这个百分比" },
						h("input", { className: "dsp-input", type: "number", min: 1, max: 100, step: 1, value: current.targetPositionPct, onChange: (event) => update({ targetPositionPct: event.target.value }) }),
					),
					h(
						Field,
						{ label: "再平衡死区（±%）", help: "偏离超出死区才动手，省手续费" },
						h("input", { className: "dsp-input", type: "number", min: 0, max: 50, step: 1, value: current.rebalanceBandPct, onChange: (event) => update({ rebalanceBandPct: event.target.value }) }),
					),
					h(
						Field,
						{ label: "分批止盈每档（+%）", help: "只有「分批止盈」用：浮盈每涨一档卸一层" },
						h("input", { className: "dsp-input", type: "number", min: 0, max: 1000, step: 1, value: current.tierStepPct, onChange: (event) => update({ tierStepPct: event.target.value }) }),
					),
					h(
						Field,
						{ label: "分批止盈每档卖（%）", help: "一轮最多补一档，不会一口气清仓" },
						h("input", { className: "dsp-input", type: "number", min: 1, max: 100, step: 1, value: current.tierSellPct, onChange: (event) => update({ tierSellPct: event.target.value }) }),
					),
					aiTakesOrders ? h("span", { className: "dsp-hint dsp-setfield--wide" }, "AI 决策方式是「" + aiModeLabel + "」：每轮委托由模型出，这一卡的策略不参与（回测仍按它跑）。想让它只点评、下单还归策略，去下面「AI 决策」勾上「只让它说，不让它下单」。") : null,
				),

				h(
					Group,
					{ title: "自动触发", sub: "什么时候自己跑一轮（一次只用一档）" },
					h(
						"div",
						{ className: "dsp-setfield dsp-setfield--wide" },
						...triggers.map((entry) => {
							const on = current.decisionTrigger === entry.id
							return h(
								"label",
								{ key: entry.id, className: "dsp-trigrow", "data-on": on ? "true" : "false", title: entry.describe ?? "" },
								h("input", { type: "radio", name: "dsp-decision-trigger", checked: on, onChange: () => update({ decisionTrigger: entry.id }) }),
								h("span", { className: "dsp-triglabel" }, entry.label),
								h("span", { className: "dsp-trigdesc" }, entry.describe ?? ""),
								entry.id === "interval"
									? h(
											"span",
											{ style: { ...css.row, flex: "0 0 auto" } },
											h("input", {
												className: "dsp-input",
												style: { width: "56px" },
												type: "number",
												min: 1,
												max: 1440,
												disabled: !on,
												value: current.decisionIntervalMin,
												onChange: (event) => update({ decisionIntervalMin: event.target.value }),
											}),
											h("span", { className: "dsp-hint" }, "分钟"),
										)
									: null,
								entry.id === "volatility"
									? h(
											"span",
											{ style: { ...css.row, flex: "0 0 auto" } },
											h("span", { className: "dsp-hint" }, "±"),
											h("input", {
												className: "dsp-input",
												style: { width: "56px" },
												type: "number",
												min: 0.5,
												max: 50,
												step: 0.5,
												disabled: !on,
												value: current.volatilityThresholdPct,
												onChange: (event) => update({ volatilityThresholdPct: event.target.value }),
											}),
											h("span", { className: "dsp-hint" }, "%"),
										)
									: null,
							)
						}),
					),
					h(
						"div",
						{ className: "dsp-setfield dsp-setfield--wide" },
						h(
							"label",
							{ className: "dsp-check", style: { opacity: current.decisionTrigger === "manual" || current.llmMode === "off" ? 0.5 : 1 } },
							h("input", {
								type: "checkbox",
								checked: current.autoLlmAck === true,
								disabled: current.decisionTrigger === "manual" || current.llmMode === "off",
								onChange: (event) => update({ autoLlmAck: event.target.checked }),
							}),
							h("span", { style: css.small }, "自动触发时允许调模型（不勾就只跑预设策略，零 token）"),
						),
					),
					h("span", { className: "dsp-hint dsp-setfield--wide" }, "硬线：三市场全休市不跑；两次自动触发至少隔 1 分钟；波动自带 10 分钟冷却。"),
				),

				h(
					Group,
					{ title: "AI 决策", sub: "默认不启用 · 会花 token" },
					h("div", { className: "dsp-setfield dsp-setfield--wide" }, h(LlmSection, { current, update })),
				),

				h(
					Group,
					{ title: "宠物与回测", sub: "谁说话、历史快进看多久" },
					h(
						Field,
						{ label: "宠物 id", help: "留空 = 自动探测（读 dsh-pet 的 main-config.jsonc）；决策完让它说一句" },
						h("input", { className: "dsp-input", value: current.petId, placeholder: "自动探测", onChange: (event) => update({ petId: event.target.value }) }),
					),
					h(
						Field,
						{ label: "账户播报（秒）", help: "0 = 关。>0 时每隔这么久把「现值 / 收益率 / 持仓」挂到宠物气泡上；刚决策过会避让 20 秒" },
						h("input", { className: "dsp-input", type: "number", min: 0, max: 3600, value: current.petSummarySec, onChange: (event) => update({ petSummarySec: event.target.value }) }),
					),
					h(
						Field,
						{ label: "回测默认天数", help: "2–250 个交易日；面板上的回测卡也能临时改，这里只是默认值" },
						h("input", { className: "dsp-input", type: "number", min: 2, max: 250, value: current.backtestDays, onChange: (event) => update({ backtestDays: event.target.value }) }),
					),
					h(
						Field,
						{ label: "配置文件" },
						h("span", { className: "dsp-hint" }, "$DSH_HOME/dsh-stock-pet/config.json（只写这一个目录）"),
					),
				),

				h(Group, { title: "重置账本", sub: "不可撤销" }, h("div", { className: "dsp-setfield dsp-setfield--wide" }, h(ResetBook, {}))),

				h(
					"div",
					{ className: "dsp-savebar" },
					h("button", { className: "dsp-btn", disabled: saving, onClick: save }, saving ? "保存中…" : "保存"),
					dirty ? h("span", { className: "dsp-hint" }, "有未保存的改动") : null,
					result?.ok ? h("span", { className: "dsp-hint" }, "已保存" + (result.warnings?.length ? " · " + result.warnings.join(" · ") : "")) : null,
					result && !result.ok ? h("span", { className: "dsp-hint", style: css.up }, "保存失败：" + String(result.message ?? "")) : null,
					h("span", { style: { flex: "1 1 auto" } }),
					snapshot.status === "ok" ? null : h("span", { className: "dsp-hint" }, "宿主未响应，先保存也行"),
				),
			)
		}

		/**
		 * 槽位挂载。每一处都单独 try/catch：某版 DSH 没有这个槽、或槽被别人占着，
		 * 就只丢这一个入口，不能让另外两个陪葬。
		 *
		 * 三处去向是 2026-11-29 用 live client Slots Inspector 取证后定的（docs/03 §槽位实证）：
		 *   · shell.bottom 是 single 槽且已被 experimental-inspector 占住 → 不抢，改挂 dock；
		 *   · sidebar.right.pane.tab 只在「已有该 tab 类型」时才渲染 → 必须先注册类型；
		 *   · settings.section 是 list 槽，原样可用。
		 */
		function registerSlots(ctx) {
			registerSideTab(ctx)
			registerTicker(ctx)
			registerSettings(ctx)
		}

		/** 右侧栏：先注册 tab 类型，再注册 body。两步缺一不可，少了哪步界面都是空的。 */
		function registerSideTab(ctx) {
			try {
				const tabs = ctx.get?.("sidebarRightTabs")
				if (tabs === undefined || typeof tabs.register !== "function") {
					console.warn("[dsh-stock-pet] 没有 sidebarRightTabs 服务，右侧栏面板降级为不存在")
					return
				}
				const dispose = tabs.register({
					id: TAB_ID,
					kind: TAB_KIND,
					priority: "extension",
					title: () => "大肥鱼炒股",
					guide: [
						{
							id: TAB_KIND,
							order: 400,
							title: () => "大肥鱼炒股",
							description: () => "三市场行情 · 自选股 · 模拟盘（不构成投资建议）",
							icon: TabIcon,
						},
					],
				})
				ctx.effect?.(() => () => dispose?.(), "dsh-stock-pet: sidebar tab type")
				ctx.slots.inject("sidebar.right.pane.tab", function* () {
					yield ctx.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID, order: 120 }, () => h(StockPanel, {}))
				})
			} catch (error) {
				console.warn("[dsh-stock-pet] 右侧栏 tab 注册失败（降级为无侧栏页）:", error)
			}
		}

		/**
		 * 行情条/面板的挂载点：只挂 shell.overlay 一处（root 级浮层，跨会话常驻），
		 * 由组件按 config.tickerPlacement 自门控选底端 / 顶端 / 右侧面板。
		 * 换形态立刻生效，不用重挂槽位。
		 */
		function registerTicker(ctx) {
			try {
				ctx.slots.inject("shell.overlay", () =>
					ctx.slots.register({ name: "shell.overlay", id: PLUGIN, order: 30 }, () => h(OverlayHost, {})),
				)
			} catch (error) {
				console.warn("[dsh-stock-pet] shell.overlay 不可用（顶部/底部/侧栏都上不去）:", error)
			}
		}

		/** 设置页：list 槽，一行导航 + 一张卡片。 */
		function registerSettings(ctx) {
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: PLUGIN, order: 40, label: () => "模拟炒股" }, () => h(SettingsCard, {})))
			} catch (error) {
				console.warn("[dsh-stock-pet] settings.section 注册失败（降级为无设置页）:", error)
			}
		}

		/** cordis 客户端入口。 */
		function apply(ctx) {
			dspTrace("apply.enter", "slots=" + typeof ctx?.slots + " get=" + typeof ctx?.get + " effect=" + typeof ctx?.effect)
			injectCss()
			try {
				registerSlots(ctx)
				dspTrace("apply.done", "三处注册流程已走完")
			} catch (error) {
				dspTrace("apply.failed", String(error?.stack ?? error))
			}
		}

		exports.isPlugin = true
		/**
		 * cordis 客户端插件的服务依赖。**必须导出，哪怕只用到一个**：
		 * 加载器靠「isPlugin / inject / apply」判定这个模块是不是插件，
		 * 只有 apply + name 的模块会被当成普通库直接丢掉 —— 本轮就是踩在这上面
		 * （factory 跑完、apply 从没被调用，界面上一点动静都没有）。
		 * 我们只用 ctx.slots；sidebarRightTabs 走 ctx.get，不写进 inject（缺了也能降级）。
		 */
		exports.inject = ["slots"]
		exports.apply = apply
		exports.name = PLUGIN
		// 纯函数导出，给 test/client-smoke.mjs 直接断言
		exports.pickBubble = pickBubble
		exports.pickMood = pickMood
		exports.BUBBLES = BUBBLES
		exports.MOODS = MOODS
		exports.formatMoney = formatMoney
		exports.formatSignedMoney = formatSignedMoney
		exports.formatPrice = formatPrice
		exports.formatPct = formatPct
		exports.formatChange = formatChange
		exports.toneOf = toneOf
		exports.freshnessOf = freshnessOf
		exports.parseSymbolsText = parseSymbolsText
		exports.staleLabel = staleLabel
		exports.sparkPoints = sparkPoints
		// 面板是宽度自适应的（< 300px 走窄布局），导出给测试直接断言两种宽度下的产物
		exports.StockPanel = StockPanel
		exports.MarketLine = MarketLine
		// M6：热门榜（面板里那张「成交额榜」，点＋加入自选）也导出给测试验结构
		exports.HotBoard = HotBoard
		exports.StockSearch = StockSearch
		// M6.5：决策卡也导出 —— 测试要验「查行情」回来的那条行情行与「＋」
		exports.DecisionCard = DecisionCard
		exports.klineGeometry = klineGeometry
		dspTrace("factory.done", "exports=" + Object.keys(exports).join(","))
		return module.exports
	},
})
