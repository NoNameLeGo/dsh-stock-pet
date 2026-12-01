/**
 * M4 · 宠物表演通道冒烟测试（假 fetch，不出网、不碰真宠物）
 *
 * 契约以 2026-12-01 真机取证为准（docs/03 §一）：
 *   POST /dsh-pet-7340/broadcast?pet=<id>   body { text, duration, anim: boolean, speak }
 *   POST /dsh-pet-7340/anim?pet=<id>        body { name }
 *
 * 验三件事：
 *   1. pet 走 **query**、body 是形状合契约的（踩过 pet 放 body 的坑）
 *   2. 动画名是**试着学**的：第一个成功就记住；全失败再也不试
 *   3. 任何失败都只降级：没 origin / 网络炸 / 4xx 返回 ok:false，不抛
 *
 * 跑法：node test/pet-smoke.mjs
 */
import assert from "node:assert/strict"

const { ANIM_CANDIDATES, FALLBACK_PET_ID, MENU_OWNER, animCandidatesFrom, createPetBridge, discoverAnimNames, discoverPetId, stripJsonComments } = await import("../lib/pet.js")

/** 真机上有 dsh-pet 的素材配置时，候选就是它自己的中文动画名；没有就退回英文候选。 */
const CANDIDATES = discoverAnimNames().length ? discoverAnimNames() : ANIM_CANDIDATES

const ctx = { webServer: { getOrigin: () => "http://127.0.0.1:1761/" } }

/** 造一个假 fetch：按 route 决定成败，并记录每次调用。 */
function makeFetch(handler) {
	const calls = []
	globalThis.fetch = async (url, init) => {
		const text = String(url)
		const parsed = new URL(text)
		const body = JSON.parse(init?.body ?? "{}")
		calls.push({ url: text, route: parsed.pathname.replace("/dsh-pet-7340", ""), pet: parsed.searchParams.get("pet"), body })
		const result = handler(parsed.pathname.replace("/dsh-pet-7340", ""), body, parsed)
		return {
			ok: result.ok !== false,
			status: result.status ?? (result.ok === false ? 400 : 200),
			async text() {
				return JSON.stringify(result.json ?? { ok: result.ok !== false })
			},
		}
	}
	return calls
}

console.log("0. 工具函数：JSONC 去注释 / 宠物 id 探测")
{
	const stripped = stripJsonComments('{\n  // 注释\n  "a": 1, // 尾巴\n  "b": "http://x//y"\n}')
	assert.equal(JSON.parse(stripped).a, 1)
	assert.equal(JSON.parse(stripped).b, "http://x//y", "字符串里的 // 不能被当注释切掉")
	assert.equal(typeof discoverPetId(), "string", "读不到配置也要回空串，不抛")
	assert.ok(FALLBACK_PET_ID.length > 0)

	// 素材配置里挑候选：点击回应优先，带「开心/笑/跃/元气」的排最前
	const picked = animCandidatesFrom({
		animations: { clicks: ["点击回应-傲娇生气", "点击回应-开心跃动"], idle: ["待机呼吸休闲"], turn: ["东张西望"], moves: { actions: [{ name: "螃蟹走路" }] } },
	})
	assert.deepEqual(picked, ["点击回应-开心跃动", "点击回应-傲娇生气", "待机呼吸休闲", "东张西望", "螃蟹走路"])
	assert.deepEqual(animCandidatesFrom({}), [], "没有素材配置就是空数组")
	assert.ok(Array.isArray(discoverAnimNames()))
}

console.log("1. 说话：pet 走 query，body 合契约")
{
	const calls = makeFetch(() => ({ ok: true }))
	const pet = createPetBridge({ ctx, petId: "main" })
	const result = await pet.say("又攒一点，慢慢铺底仓")
	assert.equal(result.ok, true)
	assert.equal(calls.length, 1)
	assert.equal(calls[0].route, "/broadcast")
	assert.equal(calls[0].pet, "main", "pet 必须是 query 参数（放 body 会被回 pet-required）")
	assert.equal(new URL(calls[0].url).searchParams.get("surface"), "any", "surface 必填，any = 不挑 web / desktop")
	assert.equal(calls[0].body.text, "又攒一点，慢慢铺底仓")
	assert.ok(calls[0].body.duration >= 2000, "气泡停留时间要够看")
	assert.equal(calls[0].body.anim, true, "默认联动 dsh-pet 自己的动画")
	assert.equal(calls[0].body.speak, undefined, "默认不出声")

	const quiet = await pet.say("安静说一句", { anim: false })
	assert.equal(quiet.ok, true)
	assert.equal(calls[1].body.anim, false)

	const empty = await pet.say("   ")
	assert.equal(empty.ok, false, "空话不发")
	assert.equal(calls.length, 2)
}

console.log("2. 动画名是试出来的：失败就换下一个，成功后记住")
{
	const calls = makeFetch((route, body) => {
		if (route === "/anim") return body.name === CANDIDATES[1] ? { ok: true } : { ok: false, json: { ok: false, reason: "unknown-animation" } }
		return { ok: true }
	})
	const pet = createPetBridge({ ctx, petId: "main" })
	await pet.announce({ comment: "成交了！", accepted: [{ symbol: "us:NVDA" }] })
	const anims = calls.filter((row) => row.route === "/anim")
	assert.equal(anims.length, 2, "第一个失败 → 第二个成功")
	assert.equal(anims[0].body.name, CANDIDATES[0])
	assert.equal(anims[1].body.name, CANDIDATES[1])
	assert.equal(anims[0].pet, "main", "/anim 的 pet 也在 query 上")

	calls.length = 0
	await pet.announce({ comment: "又成交", accepted: [{ symbol: "us:AAPL" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length, 0, "第二次直接用学到的名字，不再试")
}

console.log("3. 动画全失败 → 只说话，不再每轮打一串 404")
{
	const calls = makeFetch((route) => (route === "/anim" ? { ok: false, json: { ok: false, reason: "unknown-animation" } } : { ok: true }))
	const pet = createPetBridge({ ctx, petId: "main" })
	const result = await pet.announce({ comment: "第一句", accepted: [{ symbol: "us:NVDA" }] })
	assert.equal(result.ok, true, "动画失败也要把话说出去")
	assert.equal(calls.filter((row) => row.route === "/anim").length, CANDIDATES.length, "候选要全试一遍")

	calls.length = 0
	await pet.announce({ comment: "第二句", accepted: [{ symbol: "us:NVDA" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length, 0, "记住全失败，不再试")
	assert.equal(calls.filter((row) => row.route === "/broadcast").length, 1)
}

console.log("4. 宠物根本不在 → 立刻放弃动画，不刷一轮 404")
{
	const calls = makeFetch((route) => (route === "/anim" ? { ok: false, status: 404, json: { ok: false, reason: "unknown-pet" } } : { ok: false, status: 404, json: { ok: false } }))
	const pet = createPetBridge({ ctx, petId: "nope" })
	await pet.announce({ comment: "喂", accepted: [{ symbol: "us:NVDA" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length, 1, "头一个 404 就收手")
	calls.length = 0
	await pet.announce({ comment: "喂", accepted: [{ symbol: "us:NVDA" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length, 0, "之后不再试动画")
}

console.log("5. 安静失败：没 origin / 网络炸 / 4xx")
{
	const noOrigin = createPetBridge({ ctx: {} })
	assert.equal((await noOrigin.say("喂")).code, "no-origin")

	const pet = createPetBridge({ ctx, petId: "main" })
	globalThis.fetch = async () => {
		throw new Error("ECONNREFUSED")
	}
	const failed = await pet.say("喂")
	assert.equal(failed.ok, false)
	assert.equal(failed.code, "network")

	globalThis.fetch = async () => ({ ok: false, status: 500, async text() { return "boom" } })
	const broken = await pet.say("喂")
	assert.equal(broken.ok, false)
	assert.equal(broken.code, "http-500")
}

console.log("6. announce：有成交才点动画，没成交只说话，什么都没发生就闭嘴")
{
	const calls = makeFetch(() => ({ ok: true }))
	const pet = createPetBridge({ ctx, petId: "main" })
	await pet.announce({ comment: "捡一点", accepted: [{ symbol: "us:NVDA" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length >= 1, true, "成交要点动画")
	assert.equal(calls.find((row) => row.route === "/broadcast").body.anim, true)

	calls.length = 0
	await pet.announce({ comment: "躺着", accepted: [], rejected: [{ code: "too-small" }] })
	assert.equal(calls.filter((row) => row.route === "/anim").length, 0, "没成交不点动画")
	assert.equal(calls[0].body.text, "躺着")
	assert.equal(calls[0].body.anim, false)

	calls.length = 0
	const quiet = await pet.announce({ accepted: [], rejected: [], dropped: [] })
	assert.equal(quiet.ok, false)
	assert.equal(calls.length, 0, "什么都不发生就一个字都不发")
}

console.log("7. 右键菜单：注册 / 查询 / 注销")
{
	const calls = makeFetch((route) => {
		if (route === "/menu/events") return { ok: true, json: { ok: true, events: { 看看炒股: "main", 让它决策: null } } }
		return { ok: true }
	})
	const pet = createPetBridge({ ctx, petId: "main" })
	await pet.registerMenu(["看看炒股", "让它决策"])
	const reg = calls[0]
	assert.equal(reg.route, "/menu/item")
	assert.equal(reg.body.owner, MENU_OWNER, "owner 用插件名，dsh-pet 按 owner 整体覆盖")
	assert.deepEqual(reg.body.labels, ["看看炒股", "让它决策"])
	assert.equal(reg.body.target, "both", "默认两端都显示")
	assert.equal(new URL(reg.url).searchParams.get("pet"), null, "菜单端点不带 pet 参数")

	const polled = await pet.pollMenu(0)
	assert.equal(polled.ok, true)
	assert.deepEqual(polled.events, [{ label: "看看炒股", petId: "main" }], "只回被点过的项（null 是没点）")
	assert.equal(calls[1].route, "/menu/events")
	assert.equal(new URL(calls[1].url).searchParams.get("owner"), MENU_OWNER)
	assert.equal(calls[1].url.includes("wait=0"), true)

	await pet.clearMenu()
	assert.equal(calls[2].route, "/menu/item")
	assert.equal(calls[2].url.includes("owner=" + MENU_OWNER), true)

	// 标签超长 / 控制字符：交给 dsh-pet 校验，我们这层只截到 20 项
	const long = await pet.registerMenu(Array.from({ length: 30 }, (_, i) => "项" + i))
	assert.equal(long.ok, true)
	assert.equal(calls[3].body.labels.length, 20, "最多 20 项")
}

console.log("pet-smoke OK：query 带 pet / body 合契约 / 动画试错学习 / 宠物不在就收手 / 三种安静失败 / 右键菜单注册查询注销")
