/**
 * dsh-stock-pet —— 宿主半侧入口（M0 骨架）
 *
 * 现阶段的唯一职责：注册 /dsh-stock-pet/ping 探活路由，用来证明宿主半侧活着。
 * 行情抓取、撮合、账本、AI 决策都还没落地（见 docs/01 §13 里程碑）。
 *
 * ⚠️ 纯娱乐插件，无任何真实交易功能：不接券商 / 交易所 / 支付渠道，
 *    不发起真实委托，不碰真实资金（docs/01 §0、docs/04 ADR-008）。
 */

import fs from "node:fs"

/** 本插件全部 HTTP 路由的前缀。路由串属于本插件自有的稳定契约。 */
const ROUTE_PREFIX = "/dsh-stock-pet"

/** 稳定插件名（对应 cordis.patch.yml 的 insert id）。 */
const name = "dsh-stock-pet"

/** 只依赖 webServer 服务；M1 起再加 agentDefaultModel / credentials / llm。 */
const inject = ["webServer"]

/** 读包版本；失败不抛，降级成占位串（网络/磁盘异常不允许拖垮会话）。 */
function readVersion() {
	try {
		const file = new URL("../package.json", import.meta.url)
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
		return typeof parsed.version === "string" ? parsed.version : "0.0.0"
	} catch {
		return "0.0.0"
	}
}

/** 统一 JSON 响应，显式带 no-store，避免 webview 缓存探活结果。 */
function sendJson(res, status, body) {
	const text = JSON.stringify(body)
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(text),
	})
	res.end(text)
}

/**
 * 路由处理器。M0 只有一条探活路由，其余一律 404 JSON（不返回 HTML，方便 curl）。
 * @param {string} version 包版本
 */
function makeHandler(version) {
	return async function handle(req, res) {
		const path = String(req.url ?? "").split("?")[0]
		try {
			if (req.method === "GET" && path === ROUTE_PREFIX + "/ping") {
				sendJson(res, 200, {
					ok: true,
					plugin: name,
					version,
					ts: Date.now(),
					pid: process.pid,
					node: process.version,
					stage: "M0-skeleton",
					disclaimer: "纯娱乐模拟盘 · 无真实交易功能",
				})
				return
			}
			sendJson(res, 404, {
				ok: false,
				error: "not-found",
				method: req.method,
				path,
				hint: "M0 只提供 GET " + ROUTE_PREFIX + "/ping",
			})
		} catch (error) {
			// 兜底：连 500 都写不出去也不能抛，否则会污染宿主请求链
			try {
				sendJson(res, 500, { ok: false, error: "internal", message: String(error?.message ?? error) })
			} catch {
				/* 响应已断开，忽略 */
			}
		}
	}
}

/**
 * cordis 插件入口。路由 disposer 归 ctx.effect 管，插件卸载不留僵尸。
 * @param {import("cordis").Context} ctx
 */
function apply(ctx) {
	const version = readVersion()
	ctx.effect(() => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, handler: makeHandler(version) }), "dsh-stock-pet: http routes")
}

export { apply, inject, name }
