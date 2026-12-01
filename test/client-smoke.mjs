/**
 * 客户端半侧冒烟测试：不需要浏览器，用假 window.__ModuleLoader__ 截获 bundle，
 * 再用假 React + 假 ctx 断言槽位注册、组件可渲染、纯函数行为。
 * 跑法：node test/client-smoke.mjs
 */
import assert from "node:assert/strict"
import fs from "node:fs"

const loaded = []
globalThis.window = {
	__ModuleLoader__: {
		load(definition) {
			loaded.push(definition)
		},
	},
}

await import("../lib/client.js")

assert.equal(loaded.length, 1, "bundle 只应调用一次 __ModuleLoader__.load")
assert.equal(loaded[0].id, "dsh-stock-pet", "bundle id 必须等于包名")
assert.equal(typeof loaded[0].factory, "function", "factory 应为函数")

/** 假 React：只需要 createElement / useState / useEffect。 */
const reactStub = {
	createElement(type, props, ...children) {
		return { type, props: props ?? {}, children }
	},
	useState(initial) {
		const value = typeof initial === "function" ? initial() : initial
		return [value, () => {}]
	},
	useEffect() {},
	useCallback: (fn) => fn,
	useMemo: (fn) => fn(),
	useRef(value) {
		return { current: value ?? null }
	},
}

const mod = loaded[0].factory((id) => {
	if (id === "react") return reactStub
	throw new Error("unexpected require: " + id)
})

assert.equal(typeof mod.apply, "function", "客户端入口应导出 apply")
assert.equal(mod.name, "dsh-stock-pet")
// 加载器靠这三样判定「是不是插件」：没有 inject（哪怕是空数组）会被当普通库丢掉
assert.equal(mod.isPlugin, true, "必须显式 isPlugin = true")
assert.ok(Array.isArray(mod.inject), "必须导出 inject 数组，否则 apply 永远不会被调用")
assert.ok(mod.inject.includes("slots"), "inject 至少要声明 slots")

const registrations = []
const registeredTabs = []
const ctx = {
	slots: {
		inject(slotName, factory) {
			const result = factory()
			// 生成器形态（cordis 约定）要跑到第一次 yield，注册才真的发生
			if (result && typeof result.next === "function") result.next()
			return () => {}
		},
		register(options, component) {
			registrations.push({ options, component })
			return () => {}
		},
	},
	// 右侧栏 tab 必须先注册「类型」，否则 body 没有宿主
	get(service) {
		if (service !== "sidebarRightTabs") return undefined
		return {
			register(options) {
				registeredTabs.push(options)
				return () => {}
			},
		}
	},
	effect: (fn) => fn(),
}

mod.apply(ctx)

assert.equal(registeredTabs.length, 1, "右侧栏 tab 类型应注册一次，实得 " + String(registeredTabs.length))
assert.equal(registeredTabs[0].id, registeredTabs[0].kind, "tab 类型 id 与 kind 用同一个键，pane.tab 才对得上")

assert.ok(registrations.length >= 3, "M1 至少注册 ticker + 侧栏 tab + 设置卡片三处，实得 " + String(registrations.length))

const names = registrations.map((registration) => registration.options.name)
for (const expected of ["shell.overlay", "sidebar.right.pane.tab", "settings.section"]) {
	assert.ok(names.includes(expected), "缺少 " + expected + " 注册: " + names.join(","))
}
// shell.bottom 是 single 槽且已被 experimental-inspector 占住，绝不能再往那儿挤
assert.ok(!names.includes("shell.bottom"), "不该再注册 shell.bottom（single 槽，会被宿主占用）")

// 槽位注册顺序要有先后关系可言（ticker 更靠前），且每个槽位都有唯一 id/key
for (const registration of registrations) {
	assert.equal(typeof registration.component, "function", registration.options.name + " 的渲染函数应为函数")
	const tree = registration.component({})
	assert.ok(tree && (typeof tree === "object" || typeof tree === "function"), registration.options.name + " 应能渲染出节点")
	assert.ok(registration.options.id || registration.options.key, registration.options.name + " 应带 id 或 key，避免槽位撞车")
}

// 槽位服务整个不存在时，apply 也必须安静降级（不抛）
{
	const bare = { slots: undefined, effect: (fn) => fn() }
	let threw = false
	const warn = console.warn
	console.warn = () => {}
	try {
		mod.apply(bare)
	} catch {
		threw = true
	}
	console.warn = warn
	assert.equal(threw, false, "槽位缺失时 apply 不允许抛异常")
}

// ---------- ADR-009：气泡与情绪映射（纯函数，兜底渲染共用） ----------
assert.equal(typeof mod.pickBubble, "function", "客户端应导出 pickBubble 供测试与兜底渲染共用")
assert.equal(typeof mod.pickMood, "function", "客户端应导出 pickMood")
assert.equal(mod.pickBubble("filled"), mod.BUBBLES.filled, "已知事件应取对应文案")
assert.equal(mod.pickBubble("no-such-event"), mod.BUBBLES.idle, "未知事件必须退回 idle，不能返回 undefined")
assert.ok(typeof mod.pickBubble("missing") === "string" && mod.pickBubble("missing").length > 0, "无宠物时应有一句顶班文案")
for (const key of Object.keys(mod.BUBBLES)) {
	assert.equal(typeof mod.BUBBLES[key], "string", "气泡文案 " + key + " 必须是字符串")
	assert.equal(typeof mod.pickMood(key), "string", "情绪 " + key + " 必须有映射")
}
assert.equal(mod.pickMood("loss"), "sad", "亏损应映射 sad")
assert.equal(mod.pickMood("high"), "celebrate", "新高应映射 celebrate")
assert.equal(mod.pickMood("no-such-event"), "idle", "未知事件情绪退回 idle")

// ---------- M1：行情展示纯函数 ----------
assert.equal(mod.formatPrice(null), "—", "没价格要显示破折号，不能显示 0")
assert.equal(mod.formatPrice(undefined), "—")
assert.equal(mod.formatPrice(150.49, 2), "150.49")
assert.equal(mod.formatPrice(352, 3), "352.000", "港股三位小数")
assert.equal(mod.formatPrice("12.3", 2), "12.30", "字符串数字也要能格式化")

assert.equal(mod.formatPct(0.8), "+0.80%", "涨要带 +")
assert.equal(mod.formatPct(-1.77), "-1.77%")
assert.equal(mod.formatPct(0), "0.00%", "零涨跌不带 +")
assert.equal(mod.formatPct(null), "—")

assert.equal(mod.formatChange(1.19), "+1.19")
assert.equal(mod.formatChange(-0.22), "-0.22")
assert.equal(mod.formatChange(null), "—")

assert.equal(mod.toneOf(1, "cn"), "up", "A 股红涨")
assert.equal(mod.toneOf(-1, "cn"), "down")
assert.equal(mod.toneOf(1, "us"), "down", "美股绿涨")
assert.equal(mod.toneOf(-1, "us"), "up")
assert.equal(mod.toneOf(0, "cn"), "flat", "零涨跌用中性色")
assert.equal(mod.toneOf(null, "cn"), "flat")

assert.equal(mod.freshnessOf(null), "missing")
assert.equal(mod.freshnessOf({ price: null }), "missing")
assert.equal(mod.freshnessOf({ price: 10 }), "live")
assert.equal(mod.freshnessOf({ price: 10, stale: true }), "stale")

assert.deepEqual(mod.parseSymbolsText("us:NVDA, sh:600519\nhk:00700"), ["us:NVDA", "sh:600519", "hk:00700"], "逗号/换行都该切")
assert.deepEqual(mod.parseSymbolsText("a  b\tc、d"), ["a", "b", "c", "d"], "空格/制表/顿号都该切")
assert.deepEqual(mod.parseSymbolsText(""), [])
assert.deepEqual(mod.parseSymbolsText(null), [])

assert.ok(mod.staleLabel(65_000).includes("1min"), "超过一分钟要按分钟说")
assert.ok(mod.staleLabel(5_000).includes("5s"))

// ---------- M2：账本展示纯函数 ----------
assert.equal(mod.formatMoney(1234567.891, "CNY"), "¥1,234,567.89", "千分位 + 两位小数")
assert.equal(mod.formatMoney(-1200, "USD"), "-$1,200.00", "负数符号在币种符号之前")
assert.equal(mod.formatMoney(0, "HKD"), "HK$0.00")
assert.equal(mod.formatMoney(null, "CNY"), "—", "没数据要显示破折号")
assert.equal(mod.formatMoney(12.345, "JPY"), "12.35", "认不出的币种只给数字")
assert.equal(mod.formatSignedMoney(88.5, "CNY"), "+¥88.50", "盈利带 +")
assert.equal(mod.formatSignedMoney(-3, "CNY"), "-¥3.00")
assert.equal(mod.formatSignedMoney(0, "CNY"), "¥0.00", "零不带 +")

// ---------- 回归：bundle 必须能被重复求值（客户端 HMR 会再 eval 一次）----------
// 2026-12-01 真机撞到：顶层 `const dspTrace` 在第二次求值时抛
// SyntaxError: Identifier 'dspTrace' has already been declared，整块客户端半侧停在旧版本。
// 这里用 vm 在同一个上下文里跑两遍，把「改回 const」这类退化挡住（docs/11 §四）。
{
	const source = fs.readFileSync(new URL("../lib/client.js", import.meta.url), "utf8")
	const vm = await import("node:vm")
	const loads = []
	const sandbox = {
		window: {
			__ModuleLoader__: { load(definition) { loads.push(definition) } },
			addEventListener() {},
		},
		fetch: () => Promise.resolve({ ok: true }),
		setTimeout,
		clearTimeout,
		console,
	}
	vm.createContext(sandbox)
	vm.runInContext(source, sandbox, { filename: "client.js#1" })
	vm.runInContext(source, sandbox, { filename: "client.js#2" })
	assert.equal(loads.length, 2, "重复求值要各调一次 load，且不能抛 SyntaxError")
	assert.equal(sandbox.window.__dshStockPetHooked, true, "事件钩子只挂一次（单例标记）")
}


// ---------- M5：手写 SVG 的几何（不引图表库，所以坐标必须自己算对） ----------
assert.equal(typeof mod.sparkPoints, "function", "客户端应导出 sparkPoints")
assert.equal(typeof mod.klineGeometry, "function", "客户端应导出 klineGeometry")

// 折线：点数要对得上，且全部落在 viewBox 里
{
	const points = mod.sparkPoints([100, 120, 90, 130], 180, 44, 3)
	const list = points.split(" ").map((pair) => pair.split(",").map(Number))
	assert.equal(list.length, 4, "四个数应该出四个点")
	for (const [x, y] of list) {
		assert.ok(x >= 3 && x <= 177, "x 要落在左右内边距之间，实得 " + x)
		assert.ok(y >= 3 && y <= 41, "y 要落在上下内边距之间，实得 " + y)
	}
	// 最高价在屏幕上必须是最上面（y 最小），最低价最下面
	const ys = list.map((pair) => pair[1])
	assert.equal(ys.indexOf(Math.min(...ys)), 3, "130 是最大值，应该画在最上方")
	assert.equal(ys.indexOf(Math.max(...ys)), 2, "90 是最小值，应该画在最下方")
	assert.equal(mod.sparkPoints([100]), "", "只有一个点画不出线，返回空串")
	assert.equal(mod.sparkPoints([]), "", "空数组返回空串")
	assert.equal(mod.sparkPoints(null), "", "非数组也不许炸")
	// 全是同一个值时不能除零（否则会出一个 NaN 坐标把整条线毁掉）
	const flat = mod.sparkPoints([5, 5, 5])
	assert.ok(flat.length > 0 && !flat.includes("NaN"), "等值序列不能出 NaN：" + flat)
	// 混进 null / NaN 的点要被丢掉，不能污染曲线
	assert.equal(mod.sparkPoints([1, null, Number.NaN, 3]).split(" ").length, 2, "坏值应被过滤")
}

// K 线：一根 bar 一组几何，涨跌标记与上下影线要对
{
	const bars = [
		{ date: "d1", open: 10, close: 12, high: 13, low: 9 },
		{ date: "d2", open: 12, close: 11, high: 12.5, low: 10.5 },
	]
	const geometry = mod.klineGeometry(bars, 180, 44, 2)
	assert.equal(geometry.length, 2)
	assert.equal(geometry[0].up, true, "收盘高于开盘 = 涨")
	assert.equal(geometry[1].up, false, "收盘低于开盘 = 跌")
	for (const bar of geometry) {
		assert.ok(bar.wickTop <= bar.top + 0.01, "上影线的顶不能低于实体顶")
		assert.ok(bar.wickBottom >= bar.top + bar.bodyH - 0.01, "下影线的底不能高于实体底")
		assert.ok(bar.bodyH >= 0.8, "实体再薄也要留 0.8 的可见高度")
		assert.ok(bar.x > 0 && bar.x < 180, "x 要落在画布内")
	}
	assert.deepEqual(mod.klineGeometry([]), [], "没有 bar 就是空数组")
	assert.deepEqual(mod.klineGeometry([{ close: 0, high: 0, low: 0 }]), [], "停牌（全是 0）的 bar 要丢掉")
}


// ---------- 设置页：分组卡片（照 dsh-pet 那套：一组一张卡 + 标签在控件上方） ----------
// 假 React 的 createElement 只存 type，不会执行函数组件，所以这里写个迷你渲染器：
// 递归调用函数组件、把 props.children 补上，直到只剩下宿主标签与文本。
function renderTree(node) {
	if (node === null || node === undefined || typeof node === "boolean") return null
	if (typeof node === "string" || typeof node === "number") return String(node)
	if (Array.isArray(node)) return node.map(renderTree)
	if (typeof node.type === "function") {
		const children = node.children ?? []
		const props = children.length
			? { ...node.props, children: children.length === 1 ? children[0] : children }
			: node.props ?? {}
		return renderTree(node.type(props))
	}
	return { tag: node.type, props: node.props ?? {}, children: (node.children ?? []).map(renderTree) }
}
function hasProp(tree, key, value) {
	if (tree === null || tree === undefined) return false
	if (Array.isArray(tree)) return tree.some((node) => hasProp(node, key, value))
	if (typeof tree === "string") return false
	if (tree.props?.[key] === value) return true
	return tree.children.some((node) => hasProp(node, key, value))
}

function collect(tree, test, out = []) {
	if (tree === null || tree === undefined) return out
	if (typeof tree === "string") {
		if (test.text && tree.includes(test.text)) out.push({ kind: "text", value: tree })
		return out
	}
	if (Array.isArray(tree)) {
		for (const node of tree) collect(node, test, out)
		return out
	}
	if (test.className && String(tree.props?.className ?? "").includes(test.className)) out.push({ kind: "class", value: tree.props.className })
	for (const child of tree.children) collect(child, test, out)
	return out
}

const settingsSection = registrations.find((row) => row.options.name === "settings.section")
assert.ok(settingsSection, "应当注册 settings.section")
const settingsTree = renderTree(settingsSection.component({}))
assert.ok(settingsTree, "设置页要能渲染出树")

for (const title of ["自选与行情", "面板与显示", "模拟盘账户", "风控", "决策策略", "自动触发", "AI 决策", "宠物与回测", "重置账本"]) {
	assert.equal(collect(settingsTree, { text: title }).length >= 1, true, "设置页应有分组「" + title + "」")
}
assert.equal(collect(settingsTree, { className: "dsp-setcard" }).length >= 9, true, "每组一张卡")
assert.equal(collect(settingsTree, { className: "dsp-savebar" }).length, 1, "保存条应当只有一个（跟随滚动）")
assert.equal(collect(settingsTree, { className: "dsp-help" }).length >= 10, true, "字段说明要走问号气泡，至少十几个")
// 老的长列表分隔线不该再出现（分组卡替换掉了它）
assert.equal(collect(settingsTree, { className: "dsp-sectitle" }).length, 0, "旧的 SectionTitle 分隔线应已移除")
// 密度五档、策略七档都要能选到（配置里有、界面上没有 = 白给）
assert.equal(collect(settingsTree, { text: "E：+ 回测快进" }).length, 1, "面板密度要到 E")
assert.equal(collect(settingsTree, { text: "分批止盈" }).length >= 1, true, "七个策略都要列出来")

// ---------- 面板宽度自适应（< 300px 走窄布局） ----------
// 216px 的右侧窄栏里，「🐟 大肥鱼决策 · 定投」和「让它动一手」同行会被挤成两行，
// 三个市场并排的行情行也会拐成两三行 —— 所以面板必须先量宽度再决定排版。
{
	const narrowTree = renderTree({ type: mod.StockPanel, props: { hideHeader: true, narrow: true }, children: [] })
	assert.equal(hasProp(narrowTree, "data-narrow", "true"), true, "窄面板要在根节点打 data-narrow")
	assert.equal(collect(narrowTree, { className: "dsp-decide" }).length >= 1, true, "窄面板也要有决策卡")

	const wideTree = renderTree({ type: mod.StockPanel, props: { hideHeader: true, narrow: false }, children: [] })
	assert.equal(hasProp(wideTree, "data-narrow", "false"), true, "宽面板不打窄标")

	const markets = { us: { open: true, label: "交易中" }, cn: { open: false, label: "已收盘" }, hk: { open: false, label: "已收盘" } }
	const narrowLine = renderTree({ type: mod.MarketLine, props: { markets, narrow: true }, children: [] })
	assert.equal(collect(narrowLine, { text: "开市中 · 美股" }).length, 1, "窄的时候只报谁开着")
	const wideLine = renderTree({ type: mod.MarketLine, props: { markets, narrow: false }, children: [] })
	assert.equal(collect(wideLine, { text: "沪深 ○ 已收盘" }).length, 1, "宽的时候三个市场都列出来")
	const closed = renderTree({ type: mod.MarketLine, props: { markets: { us: { open: false, label: "休市" }, cn: { open: false, label: "休市" }, hk: { open: false, label: "休市" } }, narrow: true }, children: [] })
	assert.equal(collect(closed, { text: "三市场都休市" }).length, 1, "全休市时也要说清")
}

// ---------- M6 热门榜：三张榜的 tab + 「＋」加入自选 ----------
// 行内容来自 /hot 的异步状态（假 React 的 useEffect 不跑），所以这里验结构：
// 标题、三个 tab、首帧的加载提示，以及「自选满了」时按钮要退化成「满」。
{
	const tree = renderTree({
		type: mod.HotBoard,
		props: { config: { hotBoardMarket: "cn", hotBoardCount: 8 }, watchSymbols: ["us:NVDA"], watchlistMax: 20 },
		children: [],
	})
	assert.ok(tree, "热门榜要能渲染出树")
	assert.equal(collect(tree, { text: "热门榜" }).length >= 1, true, "要有「热门榜」标题")
	const tabs = collect(tree, { className: "dsp-hot-tab" }).filter((row) => row.value === "dsp-hot-tab")
	assert.equal(tabs.length, 3, "A股 / 港股 / 美股 三个 tab（容器 dsp-hot-tabs 不算）")
	assert.equal(collect(tree, { text: "榜单加载中…" }).length, 1, "首帧要说「加载中」，不能留白")

	// 自选满了：不再给「＋」，而是给一个说明用的「满」
	const fullTree = renderTree({
		type: mod.HotBoard,
		props: { config: { hotBoardMarket: "us", hotBoardCount: 5 }, watchSymbols: new Array(20).fill("us:NVDA"), watchlistMax: 20 },
		children: [],
	})
	assert.ok(fullTree, "自选满了也要能渲染（按钮退化成「满」，不是崩）")
}

// ---------- M6.5 「查一下 XXX」：回来的那条行情要能看见、能一键加自选 ----------
{
	const lookupDecision = {
		id: "qry-1",
		ts: Date.now(),
		strategyId: "quote-lookup",
		strategyLabel: "查行情",
		command: "查一下 Anthropic 最近的行情",
		comment: "Anthropic（us:ANT）106.450 +15.86%",
		view: "不在自选里 · 点「＋」把它加进自选后，宠物才会考虑它",
		accepted: [],
		rejected: [],
		dropped: [],
		tokens: 0,
		quote: { symbol: "us:ANT", name: "Anthropic", price: 106.45, changePct: 15.86, digits: 3 },
		inWatchlist: false,
	}
	const card = renderTree({
		type: mod.DecisionCard,
		props: { decision: lookupDecision, config: { llmMode: "off", strategy: "dca" }, llm: { mode: "off" }, trigger: { id: "manual" } },
		children: [],
	})
	assert.ok(card, "决策卡要能渲染")
	assert.equal(collect(card, { className: "dsp-look" }).length, 1, "查行情的结果要单独占一行")
	assert.equal(collect(card, { text: "你说：查一下 Anthropic 最近的行情" }).length, 1, "原话要显示出来")
	const addButtons = collect(card, { className: "dsp-hot-add" })
	assert.equal(addButtons.length, 1, "不在自选时给它一颗「＋」")
	// AI 关着也要有输入框 —— 查行情不花 token，不能连入口都没有
	const inputCard = renderTree({ type: mod.DecisionCard, props: { decision: null, config: { llmMode: "off" }, llm: { mode: "off" } }, children: [] })
	assert.equal(collect(inputCard, { className: "dsp-input" }).length >= 1, true, "AI 关着也要能输入（查行情不需要模型）")

	// 拒单要给人话，不是把 too-small 这种码甩给用户（用户 2026-12-01 问过「这个被拒是啥意思」）
	const rejectCard = renderTree({
		type: mod.DecisionCard,
		props: {
			decision: { accepted: [], rejected: [{ symbol: "us:TSLA", code: "too-small", message: "金额太小，连一手都凑不齐" }], dropped: [] },
			config: { llmMode: "off" },
			llm: { mode: "off" },
		},
		children: [],
	})
	assert.equal(collect(rejectCard, { text: "被拒 1 · TSLA 金额太小，连一手都凑不齐" }).length, 1, "拒单行要显示人话原因")
	const codeOnly = renderTree({
		type: mod.DecisionCard,
		props: { decision: { accepted: [], rejected: [{ symbol: "sh:600519", code: "too-small" }], dropped: [{ symbol: "hk:00700", code: "position-cap" }] }, config: { llmMode: "off" }, llm: { mode: "off" } },
		children: [],
	})
	assert.equal(collect(codeOnly, { text: "被拒 1 · 600519 金额凑不齐一手" }).length, 1, "宿主没给 message 也要有一句人话")
	assert.equal(collect(codeOnly, { text: "跳过 1 · 00700 单只仓位到顶" }).length, 1, "跳过也要翻译")
}

// ---------- M6.5 面板搜索框：输入 → /lookup → 「＋」 ----------
{
	const tree = renderTree({ type: mod.StockSearch, props: { config: { colorScheme: "cn" }, watchSymbols: ["us:NVDA"], watchlistMax: 40 }, children: [] })
	assert.ok(tree, "搜索框要能渲染")
	const boxes = collect(tree, { className: "dsp-search" }).filter((row) => row.value === "dsp-search")
	assert.equal(boxes.length, 1, "搜索框有自己的容器（dsp-search-row 不算）")
	const input = collect(tree, { className: "dsp-input" })
	assert.equal(input.length, 1, "要有一个输入框")
	assert.equal(collect(tree, { text: "搜代码或名字，如 NVDA" }).length, 0, "placeholder 是属性不是文本")
	// 首帧（还没输入）不该有「搜着呢…」或空结果提示
	assert.equal(collect(tree, { text: "搜着呢…" }).length, 0, "没输入就安静待着")
}

console.log("client-smoke OK：bundle 截获 / 3 槽位注册 / 槽位缺失安静降级 / 气泡情绪映射 / 行情格式化与切分 / 账本金额格式化 / M5 SVG 几何（折线 + K 线）/ 设置页分组渲染 / 面板窄宽自适应 / M6 热门榜结构 / M6.5 查行情结果渲染 + 面板搜索框 / 重复求值不再炸")
