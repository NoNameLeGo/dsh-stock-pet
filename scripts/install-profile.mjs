#!/usr/bin/env node
/**
 * 把本插件接进一个 DSH profile（默认 desktop）—— 装 / 看计划 / 回滚。
 *
 * 为什么需要脚本而不是手改：profile 的 package.json 有三处要同时动
 * （dependencies / dsh.profile.bundles / node_modules 里的实体），漏一处就是
 * 「装上了但没加载」或「加载了但找不到包」。这三处都在 $DSH_HOME 下，不在本仓库里。
 *
 * 用法（在仓库根目录跑）：
 *   node scripts/install-profile.mjs              # 只看现状与计划，不改任何文件（默认）
 *   node scripts/install-profile.mjs --apply      # 真装：dependency + bundle + junction
 *   node scripts/install-profile.mjs --copy       # 兜底：materialize 成实体副本（要手动 --sync）
 *   node scripts/install-profile.mjs --rollback   # 撤回（删依赖 + 删 bundle + 删链接）
 *
 * 环境变量：
 *   DSH_HOME     默认 ~/.dsh
 *   DSH_PROFILE  默认 desktop
 *
 * 2026-12-01 修正：**junction（--apply）宿主半侧与客户端半侧都能正常加载**，
 * 不必再 materialize。当年「junction 导致客户端半侧不加载」是误判，真因是模块导出形状
 * （docs/03 §a3）。所以现在推荐 --apply：改完代码连 --sync 都不用跑，见 docs/11-dev-loop.md。
 *
 * ⚠️ 装完/改完代码要**重载插件**才生效：不用重启 DSH，用插件开关（docs/11）。
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
const PLUGIN = PKG.name
const DEP_SPEC = "link:" + ROOT.split(path.sep).join("/")

const args = new Set(process.argv.slice(2))
const mode = args.has("--apply") ? "apply" : args.has("--rollback") ? "rollback" : args.has("--copy") || args.has("--sync") ? "copy" : "plan"

const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh")
const profileName = process.env.DSH_PROFILE || "desktop"
const profileDir = path.join(dshHome, "profiles", profileName)
const profilePkgPath = path.join(profileDir, "package.json")
const linkPath = path.join(profileDir, "node_modules", PLUGIN)

function fail(message) {
	console.error("✗ " + message)
	process.exit(1)
}

if (!fs.existsSync(profilePkgPath)) fail("profile 不存在：" + profilePkgPath + "（用 DSH_PROFILE 指定别的 profile）")

const profilePkg = JSON.parse(fs.readFileSync(profilePkgPath, "utf8"))
profilePkg.dependencies ??= {}
profilePkg.dsh ??= {}
profilePkg.dsh.profile ??= {}
profilePkg.dsh.profile.bundles ??= []

const hasDep = Object.prototype.hasOwnProperty.call(profilePkg.dependencies, PLUGIN)
const hasBundle = profilePkg.dsh.profile.bundles.includes(PLUGIN)
const hasLink = fs.existsSync(linkPath)

/** 要装进 profile 的文件白名单（与 package.json 的 files 字段一致）。 */
const FILES = Array.from(new Set(["package.json", ...(Array.isArray(PKG.files) && PKG.files.length ? PKG.files : ["lib", "cordis.patch.yml", "README.md"])]))

/** node_modules 里是 junction（与仓库实时同源）还是实体副本（改完要 --sync）。 */
function installKind() {
	if (!hasLink) return "missing"
	return fs.lstatSync(linkPath).isSymbolicLink() ? "link" : "copy"
}

/** 目录下这些白名单文件的 sha1 指纹表，用来判断实体副本是否落后于仓库。 */
function fingerprint(root) {
	const map = new Map()
	const walk = (abs, rel) => {
		const stat = fs.lstatSync(abs)
		if (stat.isDirectory()) {
			for (const name of fs.readdirSync(abs)) walk(path.join(abs, name), rel + "/" + name)
			return
		}
		const bytes = fs.readFileSync(abs)
		map.set(rel, bytes.length + ":" + quickHash(bytes))
	}
	for (const item of FILES) {
		const abs = path.join(root, item)
		if (fs.existsSync(abs)) walk(abs, item)
	}
	return map
}

function quickHash(bytes) {
	// 只用来比新旧，不做安全用途
	let hash = 5381
	for (let index = 0; index < bytes.length; index += 1) hash = ((hash * 33) ^ bytes[index]) >>> 0
	return hash.toString(16)
}

/** 实体副本与仓库的差异（只列前几个，够定位就行）。 */
function drift() {
	const want = fingerprint(ROOT)
	const have = fingerprint(linkPath)
	const changed = []
	for (const [rel, hash] of want) {
		if (!have.has(rel)) changed.push("缺 " + rel)
		else if (have.get(rel) !== hash) changed.push("旧 " + rel)
	}
	for (const rel of have.keys()) if (!want.has(rel)) changed.push("多 " + rel)
	return changed
}

function stamp() {
	const now = new Date()
	const pad = (value) => String(value).padStart(2, "0")
	return now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds())
}

function backup(file) {
	const target = file + ".bak-" + PLUGIN + "-" + stamp()
	fs.copyFileSync(file, target)
	return target
}

/** node_modules 里的实体：Windows 上用 junction（不需要管理员），其它平台用软链。 */
function makeLink() {
	fs.mkdirSync(path.dirname(linkPath), { recursive: true })
	fs.symlinkSync(ROOT, linkPath, process.platform === "win32" ? "junction" : "dir")
}

function removeLink() {
	try {
		fs.rmSync(linkPath, { recursive: false, force: true })
	} catch {
		fs.rmSync(linkPath, { recursive: true, force: true })
	}
}

console.log("profile :", profileDir)
console.log("插件目录:", ROOT)
console.log("依赖写法:", DEP_SPEC)
console.log("")

if (mode === "plan") {
	const kind = installKind()
	const label = kind === "missing" ? "没装" : kind === "link" ? "junction（与仓库实时同源）" : "实体副本（改完要 --sync）"
	console.log("当前装法：" + label)
	if (kind === "copy") {
		const changed = drift()
		console.log("副本新鲜度：" + (changed.length ? "落后仓库 " + changed.length + " 项 —— " + changed.slice(0, 5).join("、") + (changed.length > 5 ? " …" : "") : "与仓库一致"))
	}
	console.log("")
	console.log("计划（不会改任何文件）：")
	console.log("  1. dependencies 增加 " + PLUGIN + ": " + DEP_SPEC + "  → " + (hasDep ? "已存在" : "待添加"))
	console.log("  2. dsh.profile.bundles 增加 " + PLUGIN + "             → " + (hasBundle ? "已存在" : "待添加"))
	console.log("  3. node_modules/" + PLUGIN + " 建 junction 指向仓库  → " + (kind === "link" ? "已存在" : kind === "copy" ? "现在是副本，--apply 会换成 junction" : "待创建"))
	console.log("  4. package.json 先备份成 package.json.bak-" + PLUGIN + "-<时间戳>")
	console.log("")
	console.log("执行：node scripts/install-profile.mjs --apply")
	console.log("生效：不用重启 DSH —— 用插件开关热重载（docs/11-dev-loop.md）")
	process.exit(0)
}

if (mode === "apply") {
	if (hasDep && hasBundle && hasLink && installKind() === "link") {
		console.log("已经装好了（junction 同源），无需重复操作。改完代码按 docs/11 热重载即可。")
		process.exit(0)
	}
	const saved = backup(profilePkgPath)
	console.log("已备份 package.json →", path.basename(saved))
	profilePkg.dependencies[PLUGIN] = DEP_SPEC
	if (!hasBundle) profilePkg.dsh.profile.bundles.push(PLUGIN)
	fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + String.fromCharCode(10), "utf8")
	console.log("✓ 已写入 dependencies 与 dsh.profile.bundles")
	if (installKind() !== "link") {
		removeLink()
		makeLink()
		console.log("✓ 已建 junction（跟仓库同源，改代码不用再同步）：", linkPath)
	}
	// 自检：profile 侧能不能真的解析到我们的包
	let resolved = null
	try {
		resolved = JSON.parse(fs.readFileSync(path.join(linkPath, "package.json"), "utf8"))
	} catch (error) {
		fail("junction 建好了但读不到包：" + String(error?.message ?? error))
	}
	const patchFile = path.join(linkPath, resolved.dsh?.bundle?.patch ?? "")
	if (resolved.dsh?.bundle?.patch && !fs.existsSync(patchFile)) fail("bundle patch 文件不存在：" + patchFile)
	console.log("✓ 自检通过：", resolved.name + "@" + resolved.version, "· patch", resolved.dsh?.bundle?.patch)
	console.log("")
	console.log("下一步：重载插件（插件开关关→开），再刷新页面；按 docs/07-install-desktop.md 的四条信号验收。")
	console.log("回滚：node scripts/install-profile.mjs --rollback")
	process.exit(0)
}

if (mode === "copy") {
	// 为什么还留着这一档：2026-11-29 曾经以为「客户端半侧只认 profile 内的真实路径」，
	// 于是把包 materialize 成实体副本。2026-12-01 复测（junction + 改 client.js 探针）证明
	// 那个假设是错的 —— junction 两端都正常，真因是模块导出形状（docs/03 §a3）。
	// 保留这档只当兜底：万一哪天客户端半侧又从 junction 里加载不到，可以立刻切回来对照。
	const items = FILES
	if (!hasDep || !hasBundle) {
		const saved = backup(profilePkgPath)
		console.log("已备份 package.json →", path.basename(saved))
		profilePkg.dependencies[PLUGIN] = DEP_SPEC
		if (!hasBundle) profilePkg.dsh.profile.bundles.push(PLUGIN)
		fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + String.fromCharCode(10), "utf8")
		console.log("✓ 已补 dependencies 与 dsh.profile.bundles")
	}
	removeLink()
	fs.mkdirSync(linkPath, { recursive: true })
	const copied = []
	for (const item of items) {
		const from = path.join(ROOT, item)
		if (!fs.existsSync(from)) continue
		fs.cpSync(from, path.join(linkPath, item), { recursive: true })
		copied.push(item)
	}
	console.log("✓ 已materialize 成实体目录：", linkPath)
	console.log("  复制内容：", copied.join(" / "))
	const resolved = JSON.parse(fs.readFileSync(path.join(linkPath, "package.json"), "utf8"))
	const patchFile = path.join(linkPath, resolved.dsh?.bundle?.patch ?? "")
	if (resolved.dsh?.bundle?.patch && !fs.existsSync(patchFile)) fail("bundle patch 文件不存在：" + patchFile)
	console.log("✓ 自检通过：", resolved.name + "@" + resolved.version, "· dsh.client =", JSON.stringify(resolved.dsh?.client ?? null))
	console.log("")
	console.log("⚠️ 这是兜底档：副本不会跟仓库走，改完代码必须再跑 --sync，否则跑的是旧代码。")
	console.log("   正路是 --apply（junction）：2026-12-01 已实测两端都能加载，见 docs/11-dev-loop.md。")
	console.log("改完代码要同步：node scripts/install-profile.mjs --sync")
	console.log("生效：插件开关热重载 → 刷新页面 → 按 docs/07 §三 验收。")
	process.exit(0)
}

if (mode === "rollback") {
	const saved = backup(profilePkgPath)
	console.log("已备份 package.json →", path.basename(saved))
	delete profilePkg.dependencies[PLUGIN]
	profilePkg.dsh.profile.bundles = profilePkg.dsh.profile.bundles.filter((entry) => entry !== PLUGIN)
	fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + String.fromCharCode(10), "utf8")
	console.log("✓ 已移除 dependency 与 bundle 行")
	if (hasLink) {
		removeLink()
		console.log("✓ 已删除 node_modules/" + PLUGIN)
	}
	console.log("")
	console.log("重启 DSH 后插件就消失了。运行期数据仍留在 $DSH_HOME/" + PLUGIN + "/（要清就自己删这个目录）。")
	process.exit(0)
}
