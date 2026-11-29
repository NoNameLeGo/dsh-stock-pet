#!/usr/bin/env node
/**
 * 把本插件接进一个 DSH profile（默认 desktop）—— 装 / 看计划 / 回滚。
 *
 * 为什么需要脚本而不是手改：profile 的 package.json 有三处要同时动
 * （dependencies / dsh.profile.bundles / node_modules 里的实体），漏一处就是
 * 「装上了但没加载」或「加载了但找不到包」。这三处都在 $DSH_HOME 下，不在本仓库里。
 *
 * 用法（在仓库根目录跑）：
 *   node scripts/install-profile.mjs              # 只看计划，不改任何文件（默认）
 *   node scripts/install-profile.mjs --apply      # 真装（先备份 package.json）
 *   node scripts/install-profile.mjs --rollback   # 撤回（删依赖 + 删 bundle + 删链接）
 *
 * 环境变量：
 *   DSH_HOME     默认 ~/.dsh
 *   DSH_PROFILE  默认 desktop
 *
 * ⚠️ 装完必须**重启 DSH** 才会加载插件。重启会断开当前会话页面（历史消息保留）。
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
	console.log("计划（不会改任何文件）：")
	console.log("  1. dependencies 增加 " + PLUGIN + ": " + DEP_SPEC + "  → " + (hasDep ? "已存在" : "待添加"))
	console.log("  2. dsh.profile.bundles 增加 " + PLUGIN + "             → " + (hasBundle ? "已存在" : "待添加"))
	console.log("  3. node_modules/" + PLUGIN + " 建 junction 指向仓库  → " + (hasLink ? "已存在" : "待创建"))
	console.log("  4. package.json 先备份成 package.json.bak-" + PLUGIN + "-<时间戳>")
	console.log("")
	console.log("执行：node scripts/install-profile.mjs --apply")
	console.log("注意：装完必须重启 DSH 才会加载（重启会断开当前会话页面，历史消息保留）。")
	process.exit(0)
}

if (mode === "apply") {
	if (hasDep && hasBundle && hasLink) {
		console.log("已经装好了，无需重复操作。重启 DSH 即可生效。")
		process.exit(0)
	}
	const saved = backup(profilePkgPath)
	console.log("已备份 package.json →", path.basename(saved))
	profilePkg.dependencies[PLUGIN] = DEP_SPEC
	if (!hasBundle) profilePkg.dsh.profile.bundles.push(PLUGIN)
	fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + String.fromCharCode(10), "utf8")
	console.log("✓ 已写入 dependencies 与 dsh.profile.bundles")
	if (!hasLink) {
		makeLink()
		console.log("✓ 已建 junction：", linkPath)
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
	console.log("下一步：重启 DSH，然后按 docs/07-install-desktop.md 的四条信号验收。")
	console.log("回滚：node scripts/install-profile.mjs --rollback")
	process.exit(0)
}

if (mode === "copy") {
	// 为什么还有这一档：2026-11-29 实测发现 —— profile 里**所有客户端半侧能加载的插件都是实体目录**，
	// 只有 link:/junction 的两个（本插件 + 已失效的 eac-design-world）浏览器半侧一个槽位都没注册。
	// 怀疑 DSH 把客户端模块当静态资源发给页面时只认 profile 内的真实路径，junction 解析到
	// 仓库外就被拒。这一档把包**复制**成实体目录来验证这个假设。
	const items = Array.from(new Set(["package.json", ...(Array.isArray(PKG.files) && PKG.files.length ? PKG.files : ["lib", "cordis.patch.yml", "README.md"])]))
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
	console.log("改完代码要同步：node scripts/install-profile.mjs --sync")
	console.log("重新重启 DSH 后按 docs/07 §三 验收。")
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
