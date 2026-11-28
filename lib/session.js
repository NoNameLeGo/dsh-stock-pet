/**
 * 三市场交易时段判定（M1）
 *
 * 用途只有一个：决定轮询频率（盘中 3-5s / 休市 60s，docs/01 §5、docs/02「必踩的坑」）。
 * 不做节假日判定 —— 那需要在线日历，本插件不出网查日历；节假日只会被当成「开市」，
 * 表现是多打几次请求、拿到和上次一样的价格，无害。这一取舍写在 docs/06。
 *
 * 时区一律用 Intl 现算，不引第三方 tz 库（零依赖 + 不写死夏令时偏移）。
 */

import { MARKETS } from "./symbols.js"

/** 各市场的交易区间（市场本地分钟数）。days 里 0 = 周日。 */
const SCHEDULES = {
	// 美股：09:30-16:00 ET（夏令时交给 Intl）
	us: { timeZone: "America/New_York", days: [1, 2, 3, 4, 5], ranges: [[570, 960]] },
	// A 股：09:30-11:30、13:00-15:00（不细分集合竞价）
	sh: { timeZone: "Asia/Shanghai", days: [1, 2, 3, 4, 5], ranges: [[570, 690], [780, 900]] },
	sz: { timeZone: "Asia/Shanghai", days: [1, 2, 3, 4, 5], ranges: [[570, 690], [780, 900]] },
	// 港股：09:30-12:00、13:00-16:10
	hk: { timeZone: "Asia/Hong_Kong", days: [1, 2, 3, 4, 5], ranges: [[570, 720], [780, 970]] },
}

export { SCHEDULES }

/** 把毫秒时间戳换算成某个时区的 { weekday, minutes, date }。 */
function zonedClock(ts, timeZone) {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		weekday: "short",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	}).formatToParts(new Date(ts))
	const pick = (type) => parts.find((part) => part.type === type)?.value ?? ""
	const weekdayNames = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
	const weekday = weekdayNames[pick("weekday")]
	if (weekday === undefined) return null
	return {
		weekday,
		minutes: Number(pick("hour")) * 60 + Number(pick("minute")),
		date: pick("year") + "-" + pick("month") + "-" + pick("day"),
	}
}

/** 两位补零。 */
function pad2(value) {
	return String(value).padStart(2, "0")
}

/**
 * 单个市场的开闭市状态。
 * @param {"us"|"sh"|"sz"|"hk"} market
 * @param {number} [now] 毫秒时间戳
 */
function marketSession(market, now = Date.now()) {
	const plan = SCHEDULES[market]
	const meta = MARKETS[market]
	if (!plan || !meta) return { market, open: false, phase: "closed", label: "未知市场", timeZone: "", localTime: null }
	const clock = zonedClock(now, plan.timeZone)
	if (!clock) {
		// Intl 意外失败：保守判「开市」，宁可多刷几次也别让面板冻住
		return { market, open: true, phase: "open", label: "时段未知", timeZone: plan.timeZone, localTime: null }
	}
	const localTime = pad2(Math.floor(clock.minutes / 60)) + ":" + pad2(clock.minutes % 60)
	const base = { market, timeZone: plan.timeZone, localTime }
	if (!plan.days.includes(clock.weekday)) return { ...base, open: false, phase: "weekend", label: "休市·周末" }
	for (const [start, end] of plan.ranges) {
		if (clock.minutes >= start && clock.minutes < end) return { ...base, open: true, phase: "open", label: "交易中" }
	}
	const lastEnd = plan.ranges[plan.ranges.length - 1][1]
	if (clock.minutes < plan.ranges[0][0]) return { ...base, open: false, phase: "pre", label: "未开盘" }
	if (clock.minutes >= lastEnd) return { ...base, open: false, phase: "closed", label: "已收盘" }
	return { ...base, open: false, phase: "lunch", label: "午间休市" }
}

/** 三市场快照：us / cn（沪深合并）/ hk + anyOpen。 */
function marketSnapshot(now = Date.now()) {
	const us = marketSession("us", now)
	const sh = marketSession("sh", now)
	const hk = marketSession("hk", now)
	const cn = { ...sh, market: "cn", label: sh.open ? "交易中" : sh.label }
	return { us, cn, hk, anyOpen: us.open || sh.open || hk.open, ts: now }
}

export { marketSession, marketSnapshot, zonedClock }
