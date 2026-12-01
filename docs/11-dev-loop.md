# 11 · 开发回路：改代码 → 生效（不用重启 DSH）

> 2026-12-01 真机实测。结论先说：**热重载可行**。关→开一次插件开关约 2 秒，
> 宿主半侧立刻换上新代码，浏览器半侧刷一次页面就有；会话页面不断，账本不丢。
> 这篇替代 docs/07 里「装完必须重启 DSH」的旧说法。

## 一、三步回路

1. **改代码**：仓库 `lib/*.js` 就是产物，零构建，改完即成品。
   - 宿主半侧：`lib/index.js` + `lib/{matching,ledger,portfolio,store,fx,config,feeds,…}.js`
   - 浏览器半侧：`lib/client.js`
   - 前提：profile 里装的是 **junction**（`node scripts/install-profile.mjs` 会打印「当前装法」）。
     是实体副本的话先跑一次 `--apply` 换成 junction，之后永远不用再同步。
2. **重载插件**：把 `include:dsh-stock-pet` 关掉再打开。
   - 本会话里用 `plugin_manager`：`set_plugin(include:dsh-stock-pet, enabled=false)` → `enabled=true`。
   - 人肉：DSH 设置 → 插件里同一个开关；实在没有就重启 DSH（最钝但一定有效）。
3. **刷新页面**（只有改了 `lib/client.js` 才必要）：客户端 bundle 是页面加载时拉取的。

验一下真的换上了：

    curl -s http://127.0.0.1:<port>/dsh-stock-pet/ping    # stage 字段就是当前代码里的 STAGE

## 二、凭什么说它真的重载了（实测证据，2026-12-01）

| 观察 | 现象 |
|---|---|
| 关掉后 `GET /dsh-stock-pet/ping` | **404** —— 路由确实被拆掉了，不是假开关 |
| 打开后 `/ping` | `stage:"M2-ledger"`、`feed.cached:0` —— 新代码 + 全新实例（ESM 缓存没挡住重载） |
| `/dsh-stock-pet/__client` 的 entry rev | `e95f239e3c95` → `dc95a8af904f` —— 客户端 bundle 重载时重新读盘算哈希 |
| 探针实验 | 在仓库 `lib/client.js` 顶部插一行 `/* junction-probe */`，重载后取 `plugins/??dsh-stock-pet/client.js&rev=<新 rev>`，回来的版本**带探针** → junction 直通仓库，不存在「profile 内副本」这一层 |
| 重载后 `/portfolio` | `nav=249987.31`、`us:NVDA×10`、`state.json` 2325 字节 → 账本在磁盘，重载不丢 |

> ⚠️ `plugins/??<pkg>/client.js` 的 URL **必须带 `&rev=<当前 rev>`**，rev 不对就 404
> （不带 rev 也 404）。别拿「不带 rev 的 404」当客户端半侧挂了的证据 —— 2026-11-29 就差点这么误判。

## 三、装法：junction 就够，`--copy` 只是兜底

2026-11-29 的旧结论是「客户端半侧只认 profile 里的实体目录，junction 会被拒」，于是加了
`--copy` / `--sync` 这一档。**那个结论是误判**：当时客户端半侧不加载的真因是模块导出形状
（缺 `isPlugin` / `inject`，见 docs/03 §a3）。2026-12-01 用探针复测，junction 下：

- 宿主半侧 `/ping` 正常（`stage=M2-ledger`）
- `/__client` 里有 entry，`client.js` 取回 200 且内容与仓库一致

所以正路是 `node scripts/install-profile.mjs --apply`（建 junction，跟仓库同源，
改代码**不需要**再 `--sync`）。`--copy` 留着当对照：万一哪天客户端半侧又从 junction 里
加载不到，切回去能立刻分清是「路径问题」还是「代码问题」。

判断当前装法：

    node scripts/install-profile.mjs     # 「当前装法：junction（与仓库实时同源）」或「实体副本（改完要 --sync）」

## 四、不生效时的排查顺序

1. `/ping` 的 `stage` 还是旧的 → 没真的重载；或装的是实体副本（先看「当前装法」，`--apply` 换成 junction）
2. `/ping` 直接 404 → 插件被关着，或 `ROUTE_PREFIX` 改了
3. `/ping` 是新的、面板没变 → 页面没刷新（`lib/client.js` 的改动要刷新才进得来）
4. `/dsh-stock-pet/__boot` 看客户端打点轨迹：`module.start → factory.done → apply.enter → apply.done`
   哪一步断了，就是哪一步的问题（这张表救过 2026-11-29 那次排查）
5. `/dsh-stock-pet/__client` 看 entry 在不在、rev 是多少
6. 全不对 → 重启 DSH（重启断页面，历史消息与 `$DSH_HOME` 里的状态都在）

## 五、客户端半侧必须「可重复求值」（2026-12-01 撞到并修好）

页面开着的时候重载插件，DSH 会把**同一个 client bundle 再 eval 一次**。我们原来在文件顶层写
`const dspTrace = ...`，第二次求值直接

    Uncaught SyntaxError: Identifier 'dspTrace' has already been declared

整个客户端半侧停在旧版本上（面板不报错，就是不更新），`/__boot` 里只能看到这条 window.error。

修法（`lib/client.js`）：顶层改成 `var` + `window` 单例，重复求值复用同一实例、事件钩子只挂一次：

    var dspTrace = (window.__dshStockPetTrace) || (() => { ... })()
    if (window) window.__dshStockPetTrace = dspTrace
    // addEventListener 那段加 !window.__dshStockPetHooked 守卫

**教训**：客户端 bundle 里所有顶层声明都要能承受二次求值（`var` / 挂 window 单例 / 全部塞进 factory）。
`test/client-smoke.mjs` 末尾用 `vm` 在同一个上下文里跑两遍兜住这条，
改回 `const` 会立刻红。

## 六、热重载做不了什么（别指望）

- 只重跑**本插件**的 `apply`：路由、定时器、面板注册全部重来；其他插件不受影响。
- 内存态会清空：行情缓存（`feed.cached` 回 0）、`/__boot` 轨迹、`/__client` 快照。都是只读诊断口，无妨。
- 账本不动：`$DSH_HOME/dsh-stock-pet/state.json` 在磁盘上，重载与重启都读它。
- 改 `package.json` 的 `dsh.client` 字段、改 `cordis.patch.yml` 这类「配置树形状」的改动，
  重载不一定吃得到，老实重启。

## 七、真机验收脚本

    node test/live-m2.mjs          # 对着运行中的实例跑 M2 手动链路（16 项），会改账本
    node test/live-m2.mjs --clean  # 跑完重置回本金
    node test/live-m5.mjs          # M5：真日线 + 真回测（只读）
    node test/live-m6.mjs          # M6/M6.5：热门榜 + 搜索 + 说一句查行情（22 项，只读，不动账本）

第一次它就会先查 `stage`：如果还是 `M1-market`，说明 profile 里跑的是旧代码，回路没走通。
