/**
 * 路径解析（M1）
 *
 * 硬约束（AGENTS.md 硬约束 4、docs/05 运行边界 3）：
 *   - 任何路径不写死，一律走 DSH_HOME 语义
 *   - 只写 $DSH_HOME/dsh-stock-pet/
 *
 * 不 import @deepseek-ai/dsh-home-paths：那是宿主包，插件装进 profile 后不一定解析得到；
 * DSH_HOME 的语义本身就是「环境变量优先、否则 ~/.dsh」（docs/03 §二 e）。
 */

import os from "node:os"
import path from "node:path"

/** DSH 数据根目录。 */
function dshHome() {
	const fromEnv = process.env.DSH_HOME
	if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim()
	return path.join(os.homedir(), ".dsh")
}

/** 本插件专属数据目录。除它以外哪儿都不写。 */
function pluginDataDir() {
	return path.join(dshHome(), "dsh-stock-pet")
}

/** 配置文件路径（M1 的配置只有它一份）。 */
function configPath() {
	return path.join(pluginDataDir(), "config.json")
}

/** 账本 + 账户状态路径（M2 起）。与 config.json 分开：配置是用户改的，账本是程序写的。 */
function statePath() {
	return path.join(pluginDataDir(), "state.json")
}

export { configPath, dshHome, pluginDataDir, statePath }
