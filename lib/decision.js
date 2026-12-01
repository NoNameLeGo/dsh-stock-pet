/**
 * 决策编排（M3）：策略 → intent → 确定性护栏 → 一份「可以照着下」的计划。
 *
 * 分工刻意划死：
 *   strategies.js  只负责「想买什么」（规则 / 以后的 LLM）
 *   intent.js      只负责「能不能买、买多少」（护栏，纯数学）
 *   decision.js    把两者串起来，产出一份 Decision 计划（**仍然不下单、不记账**）
 *   index.js       唯一碰账本的地方：按计划逐单撮合、写哈希账本
 *
 * 这样 LLM 接进来时只换 strategies 那一环，护栏与账本一行都不用动（ADR-003）。
 */

import { applyGuardrails } from "./intent.js"
import { runStrategy } from "./strategies.js"

/**
 * 生成一轮决策计划。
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
 * @returns {{strategyId: string, strategyLabel: string, comment: string, view: string, intents: object[], dropped: any[], generated: number}}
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
	})
	const guarded = applyGuardrails({
		intents: strategy.intents,
		config: args.config,
		watchlist: args.watchlist,
		quotes: args.quotes,
		account: args.account,
		fx: args.fx,
		base: args.base,
		nav: args.nav,
	})
	return {
		strategyId: strategy.strategyId,
		strategyLabel: strategy.strategyLabel,
		comment: strategy.comment,
		view: strategy.view,
		intents: guarded.intents,
		dropped: guarded.dropped,
		generated: strategy.intents.length,
	}
}

export { planDecision }
