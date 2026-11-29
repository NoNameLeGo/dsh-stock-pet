# 07 · 装进 profile 验收（M1）

> 用途：把 M1 的界面真的挂到 desktop profile 上看一眼。
> 装完**必须重启 DSH** —— 插件在启动时加载，热插拔没有捷径。
> 重启会断开当前会话页面，历史消息与文件都在，不影响。

## 一、为什么是这条路

profile 的 `package.json` 要同时对齐三处，漏一处就是「装上了没加载」或「加载了找不到包」：

1. `dependencies` 加 `"dsh-stock-pet": "link:<workspace>/dsh-stock-pet"` —— 让 profile 能解析到包
2. `dsh.profile.bundles` 加 `"dsh-stock-pet"` —— 让 DSH 把本包当 bundle 组成配置树
3. `node_modules/dsh-stock-pet` 建 junction 指向仓库 —— 免跑 pnpm 也能立刻解析

**刻意不跑 `pnpm install`**：本机 desktop profile 由 DSH 自带的插件管理器维护（`.plugin-manager/logs`），
它带供应链校验与 `minimumReleaseAge` 策略。手工并发跑 pnpm 有撞车风险。
零构建 + `link:` 依赖本身也不需要下载任何东西。

## 二、装法（三档，从轻到重）
    # 1) 只看计划，什么都不改
    node scripts/install-profile.mjs

    # 2) 真装（先备份 package.json → package.json.bak-dsh-stock-pet-<时间戳>）
    node scripts/install-profile.mjs --apply

    # 3) 撤回
    node scripts/install-profile.mjs --rollback

换 profile 就带环境变量：`DSH_PROFILE=some-profile DSH_HOME=...`。

    # 4) 把包materialize 成 profile 里的实体目录（改完代码要重跑这一档）
    node scripts/install-profile.mjs --copy     # 同 --sync

### 为什么还要 --copy（junction 不够）

2026-11-29 实测：`link:` + junction 的装法**宿主半侧完全正常**（6 条路由全通），
但浏览器半侧一个槽位都没注册。对比同一个 profile 里已经加载成功的那批插件
（dsh-pet / status-rotator / meow-cachebilling / dsh-context / dsh-market / dsh-mem）：
**它们全是 node_modules 里的实体目录**，而当时 node_modules 里仅有的两个
symlink 就是本插件和一个目标已被删除的 `eac-design-world`。

推测 DSH 把客户端模块当静态资源发给页面时只认 profile 内的真实路径，
junction 解析到 profile 之外的仓库目录会被拒。`--copy` 就是把这个假设做成一次实验：
不再建 junction，直接把 `files` 白名单（package.json / lib / cordis.patch.yml / README.md）
复制成实体目录。**代价**是改完代码必须 `--sync` 一次（不再自动跟随仓库）。

## 三、验收信号（M1）

重启后在 DSH 里依次看：

1. **宿主活着**：`curl http://127.0.0.1:<DSH Web 端口>/dsh-stock-pet/ping` 返回
   `{"ok":true,"stage":"M1-market",...,"feed":{"sources":["eastmoney","tencent","sina"],...}}`
   （端口就是 Web GUI 那个端口，本机现在 **7214**；早期草稿里的 `2673` 是错数，别再照抄）
2. **ticker 条**：**输入框上方**多出一条，每 3 秒轮一只自选股（价格 + 涨跌幅 + 灰/黑点表示新鲜度，
   右侧带「模拟盘 · 不构成投资建议」）。它不在三栏下方 —— `shell.bottom` 是 single 槽且被
   experimental-inspector 占着，改挂 `conversation.input.dock`（见 docs/03 §a2）
3. **右侧栏页**：右侧栏顶部 tab 条里出现「🐟 大肥鱼炒股」，点开是三市场时段一行
   （周末显示「休市·周末」）、6 只自选股价格与涨跌幅、底部一行降级链状态（形如「东财 ✓ 147ms/6」）
4. **设置 → 模拟炒股**：改自选股（例如加 `sz:300750`）、关掉港股开关、保存；
   保存后 ticker 与面板应在下一轮拉取后跟着变，且
   `%DSH_HOME%\dsh-stock-pet\config.json` 出现。

### 已实测（2026-11-29，装进 desktop profile 后）

| 项 | 状态 | 证据 |
|---|---|---|
| 三处 profile 落点 | ✅ | `install-profile.mjs` 复查：依赖 / bundles / junction 全部「已存在」 |
| 宿主半侧全部路由 | ✅ | `/ping` → `stage=M1-market`、三家源；`/snapshot` → 6 只自选股全有价且 `source: eastmoney`；`/session` → 三市场 `phase=weekend`；`/capabilities` → `pet.present=true, mode=pet` |
| 配置落盘 | ✅ | `%DSH_HOME%\dsh-stock-pet\config.json` 已生成 |
| 客户端半侧加载 | ⏳ 待重启 | live Slots Inspector 手查：三个槽位都没有本插件 occupant → `dsh.client` 缺 `immediately: true`（已补，重启生效） |

### M1 验收时看不到的东西（不是 bug）

- 持仓 / 成本 / 盈亏 / 净值曲线 —— M2 才写
- 宠物真的说话或做动作 —— M4；现在只有面板内的 🐟 占位（dsh-pet 在线时连占位都不画，只写一行说明）
- 左侧栏图标入口 —— `sidebar.panellist` 契约未取证，M2 补

## 四、出问题怎么查

| 现象 | 先看哪里 |
|---|---|
| 面板 / ticker 没出现 | 先确认 `dsh.client` 里有 `immediately: true`（或非空 `inject`）—— 两样都没有，浏览器半侧**根本不会被加载**；再看前端 `console.warn` 里的「XXX 注册失败」，那是槽位名不对 |
| `/ping` 404 | 包没加载：确认 profile package.json 三处都改到了、junction 存在 |
| 面板在但没数据 | `curl /dsh-stock-pet/quotes` 看 `sources` 里哪家失败；周末/节假日价格本来就不动 |
| 装完 DSH 起不来 | 先 `node scripts/install-profile.mjs --rollback` + 重启，再回来查日志 |

## 五、回滚

`--rollback` 会删掉依赖行、bundle 行与 junction，然后重启即恢复原状。
运行期数据留在 `$DSH_HOME/dsh-stock-pet/config.json`（要不要删随你，它只影响自选股设置）。

## 六、本机实测记录（2026-11-29 15:44，desktop profile）

装之前先确认：DSH 主进程 pid 33468 于 15:43:42 启动（端口 9029），插件目录是后加的 ——
**cordis 会热加载 profile 的 package.json 变更**，改完不用重启就生效，这点与最初预期不同。

| 项 | 结果 |
|---|---|
| `GET /dsh-stock-pet/ping` | 200 · `stage:"M1-market"` · `feed.sources:["eastmoney","tencent","sina"]` |
| `GET /quotes` | 200 · 6 只自选全部 `source:"eastmoney"`，`ttlMs:60000`（周末） |
| 冷启动自检 | `feed.cached:0 → 6`、`usExchange:{NVDA:105,AAPL:105,...}` 说明交易所探测与缓存都生效 |
| `GET /session` | 三市场均 `phase:"weekend"`（当天周六，判定正确） |
| `GET /capabilities` | `pet.present:true` · `source:"service"` · `renderMode:"pet"`（dsh-pet 在线，面板不画兜底鱼） |
| `POST /config` | 200 · 归一化后回写 `%DSH_HOME%\\dsh-stock-pet\\config.json`（1196 字节，六个 symbol 带 alias 字段） |
| 三处 UI | 待人工确认（脚本验不到）：底部 ticker / 右侧栏「🐟 大肥鱼炒股」/ 设置卡片 |

> 装完第一次打开页面需要**刷新一次**（浏览器侧模块是页面加载时拉取的）。

### 后续迭代的代价

- 改 `lib/client.js` → 刷新页面即可
- 改 `lib/index.js` 等宿主侧代码 → 需要插件重载（改 profile package.json 会触发 cordis 热加载；
  实在不生效就重启 DSH）
