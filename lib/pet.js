/**
 * 宠物表演联动（M4）：让 dsh-pet 的宠物真的把决策那句话说出来。
 *
 * 硬约束（ADR-001 / docs/03）：**不改 dsh-pet 源码**，只走它已暴露的 HTTP 路由。
 * 真机取证（2026-12-01）后确认的调用形状：
 *
 *   POST /dsh-pet-7340/broadcast?pet=<id>&surface=any   body: { text, duration, anim: boolean, speak: boolean }
 *   POST /dsh-pet-7340/anim?pet=<id>&surface=any        body: { name }   （名字必须在它自己的白名单里）
 *
 * 还有一条容易忽略的前提：**桌宠必须是显示状态**（display ≠ none）。dsh-pet 对隐藏中的宠物
 * 一律回 `pet-not-displayed` —— 那是它的正确行为，不是我们的错；遇到就安静退避 5 分钟再试。
 *
 * 三个现实问题，所以这一层写得很怂：
 *   1. **pet 是 query 参数**，不是请求体字段；错了会回 `pet-required`（踩过一次）。
 *   2. **pet id 不能写死**：本机是 `main`（名字「蓝毛小女仆」），文档里旧值 `whale-girl` 早已不存在；
 *      所以先看配置、再读 dsh-pet 自己的 main-config.jsonc，最后才回落到 `main`。
 *   3. **动画名白名单在 dsh-pet 内部**（从它自己的菜单推出来），插件拿不到；硬写死会 404 成「没反应」。
 *      做法：先按候选试 → 成功就记住 → 全失败就只说话，不再每轮打一串 404。
 *
 * 任何一步失败都只降级（返回 ok:false），绝不抛。
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PET_ROUTE } from "./capabilities.js"
import { dshHome } from "./paths.js"

/** 单次调用超时：宠物表演不许拖慢决策响应。 */
const PET_TIMEOUT_MS = 1500

/**
 * 庆祝类动画的候选名单，越像庆祝越靠前。
 * 只在**第一次**需要动画时按顺序试，第一个成功后记在内存里；全失败就再也不试。
 */
const ANIM_CANDIDATES = ["celebrate", "cheer", "happy", "excited", "jump", "idle"]

/** 最后兜底的宠物 id（本机实测就是 main）。 */
const FALLBACK_PET_ID = "main"

/** dsh-pet 的 surface 参数：any = 不挑 web / desktop，只要能显示就行。 */
const PET_SURFACE = "any"

/** 宠物隐藏时的退避时间：别每隔 30 秒就去撞一次 pet-not-displayed。 */
const HIDDEN_BACKOFF_MS = 5 * 60 * 1000

/** 右键菜单的 owner：注册与查询都用它（菜单是 owner 级整体覆盖语义）。 */
const MENU_OWNER = "dsh-stock-pet"

/**
 * 去掉 JSONC 的行注释与块注释（dsh-pet 的配置是 .jsonc）。
 * 必须按状态机扫，不能用正则：`"http://x//y"` 这种字符串里的 `//` 不能被当注释切掉
 * （第一版就是这么把 URL 剪断的，测试里留了这条用例）。
 */
function stripJsonComments(text) {
	const source = String(text)
	let out = ""
	let inString = false
	let inLine = false
	let inBlock = false
	for (let index = 0; index < source.length; index += 1) {
		const char = source[index]
		const next = source[index + 1]
		if (inLine) {
			if (char === "\n") {
				inLine = false
				out += char
			}
			continue
		}
		if (inBlock) {
			if (char === "*" && next === "/") {
				inBlock = false
				index += 1
			}
			continue
		}
		if (inString) {
			out += char
			if (char === "\\") {
				out += next ?? ""
				index += 1
			} else if (char === '"') {
				inString = false
			}
			continue
		}
		if (char === '"') {
			inString = true
			out += char
			continue
		}
		if (char === "/" && next === "/") {
			inLine = true
			index += 1
			continue
		}
		if (char === "/" && next === "*") {
			inBlock = true
			index += 1
			continue
		}
		out += char
	}
	return out
}

/** 本包根目录（lib/ 的上一级）；dsh-pet 就装在同一个 node_modules 里。 */
function packageRoot() {
	try {
		return path.dirname(path.dirname(fileURLToPath(import.meta.url)))
	} catch {
		return ""
	}
}

/**
 * 纯函数：从 dsh-pet 的**素材配置**里挑出可点播的动画名。
 * 顺序讲究：点击回应（clicks）最像「有反应」，其中带「开心 / 笑 / 跃 / 元气」的排最前，
 * 然后才是待机 / 转向 / 移动。真实名字是本机宠物自带的（中文），所以必须读配置，不能猜。
 */
function animCandidatesFrom(config) {
	const animations = config && typeof config === "object" ? config.animations ?? {} : {}
	const pick = (value) => (Array.isArray(value) ? value : []).filter((name) => typeof name === "string" && name.trim())
	const clicks = pick(animations.clicks)
	const happy = clicks.filter((name) => /开心|笑|跃|元气|兴奋/.test(name))
	const list = [...happy, ...clicks, ...pick(animations.idle), ...pick(animations.turn)]
	const actions = animations?.moves?.actions
	if (Array.isArray(actions)) for (const action of actions) if (typeof action?.name === "string") list.push(action.name)
	return Array.from(new Set(list)).slice(0, 8)
}

/**
 * 读 dsh-pet 包内的 assets/config.jsonc，拿它自己的动画名。
 * 路径是「同一个 node_modules 下的兄弟包」，读不到就返回空数组（退回到英文候选去试）。
 */
let discoveredAnimCache = null

function discoverAnimNames() {
	if (discoveredAnimCache) return discoveredAnimCache
	const tried = []
	const root = packageRoot()
	if (root) tried.push(path.join(root, "..", "dsh-pet", "assets", "config.jsonc"))
	// 开发态：本包是 junction 到仓库的，兄弟包不在仓库旁边 —— 退到 $DSH_HOME/profiles/*/node_modules 里找
	try {
		const profiles = path.join(dshHome(), "profiles")
		if (fs.existsSync(profiles)) {
			for (const name of fs.readdirSync(profiles)) tried.push(path.join(profiles, name, "node_modules", "dsh-pet", "assets", "config.jsonc"))
		}
	} catch {
		/* 读不到目录就只试第一条 */
	}
	for (const file of tried) {
		try {
			if (!fs.existsSync(file)) continue
			const names = animCandidatesFrom(JSON.parse(stripJsonComments(fs.readFileSync(file, "utf8"))))
			if (names.length) {
				discoveredAnimCache = names
				return names
			}
		} catch {
			/* 换下一个候选路径 */
		}
	}
	discoveredAnimCache = []
	return []
}

/**
 * 从 dsh-pet 自己的配置里读出 pet id（只读，不改）。
 * 读不到就返回空串，交给下一级兜底。
 */
function discoverPetId() {
	try {
		const file = path.join(dshHome(), "dsh-pet", "main-config.jsonc")
		if (!fs.existsSync(file)) return ""
		const parsed = JSON.parse(stripJsonComments(fs.readFileSync(file, "utf8")))
		const pets = Array.isArray(parsed?.pets) ? parsed.pets : []
		const first = pets.find((row) => row && typeof row.id === "string" && row.id.trim())
		return first ? first.id.trim() : ""
	} catch {
		return ""
	}
}

/**
 * @param {object} input
 * @param {any} input.ctx cordis 上下文（只用 webServer.getOrigin 拼本机地址）
 * @param {string} [input.petId] 指定宠物 id；空 = 自动探测
 * @param {(text: string) => void} [input.log]
 */
function createPetBridge({ ctx, petId = "", log } = {}) {
	const warn = (text) => {
		try {
			if (typeof log === "function") log(text)
			else ctx?.logger?.warn?.("[dsh-stock-pet] " + text)
		} catch {
			/* 日志失败不影响主流程 */
		}
	}

	let resolvedId = ""
	/** 宠物隐藏时的静默截止时间（撞到 pet-not-displayed 就退避一会儿）。 */
	let quietUntil = 0
	/** 最近一次调用结果：给 /decide 回报用，面板据此解释「宠物为什么没说话」。 */
	let last = null
	/** 解析宠物 id：显式配置 → dsh-pet 的 main-config.jsonc → main。结果缓存。 */
	function pet() {
		if (resolvedId) return resolvedId
		const explicit = typeof petId === "string" ? petId.trim() : ""
		resolvedId = explicit || discoverPetId() || FALLBACK_PET_ID
		return resolvedId
	}

	/** 本机 origin：dsh-pet 的 /dsh-pet-7340 路由挂在同一个 webServer 上。 */
	function origin() {
		try {
			const fromService = ctx?.webServer?.getOrigin?.()
			if (typeof fromService === "string" && fromService) return fromService.replace(/\/+$/, "")
		} catch {
			/* 某些宿主形态没有 getOrigin */
		}
		const port = ctx?.webServer?.port
		return typeof port === "number" && port > 0 ? "http://127.0.0.1:" + port : null
	}

	async function call(route, payload, method = "POST", query = null) {
		if (quietUntil > Date.now()) return { ok: false, code: "pet-not-displayed", message: "桌宠隐藏中，稍后再试" }
		const base = origin()
		if (!base || typeof fetch !== "function") return { ok: false, code: "no-origin" }
		// query === null 时默认带 pet + surface（动作端点要）；菜单端点是自己的 query（可能为空）
		const suffix = query === null ? "pet=" + encodeURIComponent(pet()) + "&surface=" + PET_SURFACE : query
		const url = base + PET_ROUTE + route + (suffix ? "?" + suffix : "")
		const timeout = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(PET_TIMEOUT_MS) : undefined
		try {
			const response = await fetch(url, {
				method,
				headers: { "content-type": "application/json" },
				body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(payload ?? {}),
				signal: timeout,
			})
			const text = await response.text().catch(() => "")
			let json = null
			try {
				json = JSON.parse(text)
			} catch {
				/* 非 JSON 就看状态码 */
			}
			if (!response.ok) return { ok: false, code: "http-" + response.status, body: json ?? text.slice(0, 200) }
			// 桌宠现在是隐藏状态：dsh-pet 的正确行为，退避一会儿别再撞
			last = { at: Date.now(), ok: json?.ok !== false, code: json?.reason ?? "", route }
			if (json?.reason === "pet-not-displayed") {
				quietUntil = Date.now() + HIDDEN_BACKOFF_MS
				return { ok: false, code: "pet-not-displayed", message: json.message ?? "", body: json }
			}
			return { ok: json?.ok !== false, code: json?.reason ?? "", body: json }
		} catch (error) {
			return { ok: false, code: "network", message: String(error?.message ?? error) }
		}
	}

	/** 已经试成功过的动画名；空串 = 还没试过，null = 试过全失败别再试。 */
	let learnedAnim = ""

	/** 挑一个能播的庆祝动画；全都播不了就返回空串（只说话）。 */
	async function pickAnim() {
		if (learnedAnim === null) return ""
		if (learnedAnim) return learnedAnim
		// 先用 dsh-pet 素材配置里的真名（本机是「点击回应-开心跃动」这种中文名），
		// 读不到才退回英文候选去碰运气
		const discovered = discoverAnimNames()
		const candidates = discovered.length ? discovered : ANIM_CANDIDATES
		for (const name of candidates) {
			const result = await call("/anim", { name })
			if (result.ok) {
				learnedAnim = name
				return name
			}
			// 宠物根本不在（404 / 没有这只）就别继续试了
			if (result.code === "unknown-pet" || String(result.code).startsWith("http-404")) {
				learnedAnim = null
				return ""
			}
		}
		learnedAnim = null
		warn("宠物动画全都点不动（白名单里没有候选名），以后只说话")
		return ""
	}

	/**
	 * 让宠物说一句话（气泡）。
	 * @param {string} text 要说的话（≤ 80 字，超了截断）
	 * @param {object} [options]
	 * @param {boolean} [options.anim] 要不要联动 dsh-pet 自己的动画（默认 true）
	 * @param {boolean} [options.speak] 要不要念出来（config.petVoice，默认 false）
	 * @param {number} [options.duration] 气泡停留毫秒
	 */
	async function say(text, options = {}) {
		const line = typeof text === "string" ? text.trim().slice(0, 80) : ""
		if (!line) return { ok: false, code: "empty" }
		const payload = {
			text: line,
			duration: Math.max(2000, Math.min(20000, Number(options.duration) || 6000)),
			anim: options.anim !== false,
		}
		if (options.speak === true) payload.speak = true
		return call("/broadcast", payload)
	}

	/** 点播一个动画（自己试过的名字优先）。失败就安静返回空串。 */
	async function animate() {
		const name = await pickAnim()
		if (!name) return { ok: false, code: "no-animation" }
		// pickAnim 已经试成功了，这里不用再打一次
		return { ok: true, name }
	}

	/** 清气泡（失败无所谓）。 */
	async function clear() {
		return call("/bubble/clear", {})
	}

	/**
	 * 按一轮决策的结果表演一遍：成交 → 点一个庆祝动画 + 说台词；没成交 → 只说台词。
	 * 台词为空就自己兜一句，免得宠物一言不发。
	 */
	async function announce(decision, options = {}) {
		const accepted = Array.isArray(decision?.accepted) ? decision.accepted.length : 0
		const rejected = Array.isArray(decision?.rejected) ? decision.rejected.length : 0
		const dropped = Array.isArray(decision?.dropped) ? decision.dropped.length : 0
		if (!accepted && !rejected && !dropped && !decision?.comment) return { ok: false, code: "nothing-to-say" }
		const line = decision?.comment || (accepted ? "成交了 " + accepted + " 笔" : "这轮没动")
		// 成交就先点个庆祝动画（/anim 是独立端点，broadcast 的 anim 只是它自己的联动开关）
		if (accepted > 0) await animate()
		return say(line, { anim: accepted > 0, speak: options.speak === true, duration: options.duration })
	}

	// ---------------------------------------------------------------- 右键菜单（M4 收尾）

	/**
	 * 把菜单项注册进宠物的右键菜单（整体覆盖语义：每次给完整列表）。
	 * 契约：POST /menu/item { owner, labels, target }，owner 固定用插件名。
	 */
	async function registerMenu(labels, target = "both") {
		const list = (Array.isArray(labels) ? labels : []).filter((label) => typeof label === "string" && label.trim()).slice(0, 20)
		if (!list.length) return { ok: false, code: "empty" }
		return call("/menu/item", { owner: MENU_OWNER, labels: list, target }, "POST", "")
	}

	/** 注销自己的全部菜单项（插件卸载时调；失败无所谓）。 */
	async function clearMenu() {
		return call("/menu/item", undefined, "DELETE", "owner=" + encodeURIComponent(MENU_OWNER))
	}

	/**
	 * 查一次「我的菜单项被点了没有」。返回 { label: petId }，**没有点的项不会出现在结果里**。
	 * 语义是「查询即清空」，所以这个函数只在一个地方调（index.js 的轮询），别并发。
	 */
	async function pollMenu(waitMs = 0) {
		const wait = Math.max(0, Math.min(10000, Number(waitMs) || 0))
		const result = await call("/menu/events", undefined, "GET", "owner=" + encodeURIComponent(MENU_OWNER) + "&wait=" + wait)
		if (!result.ok) return { ok: false, code: result.code, events: [] }
		const map = result.body?.events && typeof result.body.events === "object" ? result.body.events : {}
		const events = []
		for (const [label, petId] of Object.entries(map)) if (typeof petId === "string" && petId) events.push({ label, petId })
		return { ok: true, events }
	}

	return {
		announce,
		animate,
		clear,
		clearMenu,
		pollMenu,
		registerMenu,
		say,
		petId: pet,
		pickAnim,
		origin,
		status: () => ({ pet: pet(), hidden: quietUntil > Date.now(), last }),
		petFile: () => path.join(dshHome(), "dsh-pet", "main-config.jsonc"),
	}
}

export { ANIM_CANDIDATES, FALLBACK_PET_ID, MENU_OWNER, PET_SURFACE, PET_TIMEOUT_MS, animCandidatesFrom, createPetBridge, discoverAnimNames, discoverPetId, stripJsonComments }
