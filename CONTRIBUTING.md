# CONTRIBUTING.md — dsh-stock-pet 贡献指南

谢谢你愿意给这条「大肥鱼炒股」添砖加瓦。开工前请先读两页：

- [README.md](README.md) 文首那条**产品定位**（纯娱乐 / 零真实交易）—— 它是不可裁剪的约束
- [AGENTS.md](AGENTS.md) 的「硬约束」与「运行边界」—— 违反了后面全白干

## 三条不能碰的线

1. **不接真实交易**：券商 / 交易所 / 支付渠道一律不碰，不存交易账号密码与交易类 key（ADR-008）
2. **不改 dsh-pet 源码**：只走它已暴露的 HTTP 路由与 `petApi7340`，并做能力探测 + 降级（ADR-001）
3. **LLM 只产出 intent JSON**：撮合、费用、记账必须全是确定性代码（ADR-003）

## 运行边界

- 出网只允许：东财 push2 / push2his、腾讯 `qt.gtimg.cn`、新浪 `hq.sinajs.cn`，以及用户自己配的 LLM provider
- 加任何 npm 依赖先讨论（当前 `dependencies` 为空，零构建是刻意选择）
- 只写 `$DSH_HOME/dsh-stock-pet/`；路径一律走 `lib/paths.js`

## 本地开发

```sh
node scripts/install-profile.mjs --apply   # 装进 profile（junction，与仓库同源）
npm test                                   # 15 段离线冒烟，全不出网
npm run preview -- --width 216             # 离线渲染面板，量横向溢出
```

改完**不用重启 DSH**：插件开关关→开就换上新代码，客户端半侧再刷新页面
（证据链与排查顺序见 [docs/11-dev-loop.md](docs/11-dev-loop.md)）。

## 提交

- 一类改动一个提交，中文 message 说清「改了什么 / 为什么」；别把几个里程碑混成一坨
- 动 UI 请顺带跑 `npm run preview`，看 216 / 260 / 320 三档横向溢出是不是 0
- 动撮合 / 账本 / 决策请补离线冒烟：这些模块全是纯函数，测试不需要 DSH

## 许可证

本项目以 **GPL-3.0-or-later** 发布（见 [LICENSE](LICENSE)）。你提交的 PR 视为同意以同一许可证授权；
不接受的话可以另开仓库，别把代码提进来。

## 真机脚本

`test/live-*.mjs` 会打你本机正在跑的 DSH（默认自动探端口）。其中 `live-m2` 会**改账本**，
用 `--clean` 复位，其余只读。

## 发布（维护者）

```sh
npm test                                   # 全绿再发
npm pack --dry-run                         # 确认只有 lib + patch + README + CHANGELOG + LICENSE
npm publish                                # 预发布用 npm publish --tag beta
```

发完在 `CHANGELOG.md` 里把 `[Unreleased]` 落到新版本号，并同步 `package.json` 的版本与
`dsh.compatibility` 里实测过的 DSH 版本。
