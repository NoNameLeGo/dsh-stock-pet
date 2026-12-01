/**
 * 决策编排（M3 / M3.5）：不管意图是「预设策略算的」还是「模型说的」，
 * 都走同一条路：intent 列表 → 确定性护栏 → 一份「可以照着下」的计划。
 *
 * 分工刻意划死：
 *   strategies.js    只负责「想买什么」（规则）
 *   llm-decision.js  只负责「让模型说想买什么」（提示词 + JSON 解析）
 *   intent.js        只负责「能不能买、买多少」（护栏，纯数学）
 *   decision.js      把上面三者串成计划（**仍然不下单、不记账**）
 *   index.js         唯一碰账本的地方：按计划逐单撮合、写哈希账本
 *
 * 这样换成模型决策时，护栏与账本一行都不用动（ADR-003）。
 */

import { applyGuardrails } from "./intent.js"
import { runStrategy } from "./strategies.js"

/**
 * 把一批原始 intent 过一遍护栏，产出一份计划。
 *
 * @param {object} input
 * @param {any[]} input.intents 原始意图（预设策略或模型产出）
 * @param {string} input.comment 给玩家看的一句话
 * @param {string} input.view 市场看法
 * @param {string} input.source "preset" | "llm"
 * @param {string} input.strategyId 策略 id（模型路径固定 "llm"）
 * @param {string} input.strategyLabel 显示名
 * @param {object} input.config 插件配置
 * @param {string[]} input.watchlist 自选股
 * @param {any} input.quotes 行情
 * @param {object} input.account state.account
 * @param {object} input.fx 汇率表
 * @param {string} input.base 本位币
 * @param {number} input.nav 当前净值
 */
function planFromIntents(input) {
	const args = input && typeof input === "object" ? input : {}
	const raw = Array.isArray(args.intents) ? args.intents : []
	const guarded = applyGuardrails({
		intents: raw,
		config: args.config,
		watchlist: args.watchlist,
		quotes: args.quotes,
		account: args.account,
		fx: args.fx,
		base: args.base,
		nav: args.nav,
	})
	return {
		source: args.source === "llm" ? "llm" : "preset",
		strategyId: typeof args.strategyId === "string" ? args.strategyId : "",
		strategyLabel: typeof args.strategyLabel === "string" ? args.strategyLabel : "",
		comment: typeof args.comment === "string" ? args.comment : "",
		view: typeof args.view === "string" ? args.view : "",
		intents: guarded.intents,
		dropped: guarded.dropped,
		generated: raw.length,
	}
}

/**
 * 跑一个预设策略，产出计划。
 *
 * @param {object} input
 * @param {string} input.strategyId 策略 id（认不出回落 idle）
 * @param {object} input.config 插件配置
 * @param {string[]} input.watchlist 自选股
 * @param {any} input.quotes 行情（数组或 {symbol: quote}）
 * @param {object} input.account state.account
 * @param {object} input.fx 汇率表
 * @param {string} input.base 本位币
 * @param {number} input.nav 当前净值（本位币）
 * @param {object} [input.ledger] state.ledger（分批止盈靠它数「这只已经卸过几档」）
 * @param {any[]} [input.riskIntents] 止盈止损等风控意图（排在策略之前）
 */
function planDecision(input) {
	const args = input && typeof input === "object" ? input : {}
	const strategy = runStrategy(args.strategyId, {
		quotes: args.quotes,
		watchlist: args.watchlist,
		account: args.account,
		config: args.config,
		fx: args.fx,
		base: args.base,
		// 卖出型策略要的两样：nav 算目标仓位，ledger 数已卸几档（都是只读数据，strategies.js 仍是纯函数）
		nav: args.nav,
		ledger: args.ledger,
	})
	return planFromIntents({
		// 风控先于策略：先卖触发止盈止损的，再谈这轮要买什么（同一批护栏、同一条记账路径）
		intents: Array.isArray(args.riskIntents) ? args.riskIntents.concat(strategy.intents) : strategy.intents,
		comment: strategy.comment,
		view: strategy.view,
		source: "preset",
		strategyId: strategy.strategyId,
		strategyLabel: strategy.strategyLabel,
		config: args.config,
		watchlist: args.watchlist,
		quotes: args.quotes,
		account: args.account,
		fx: args.fx,
		base: args.base,
		nav: args.nav,
	})
}

export { planDecision, planFromIntents }
