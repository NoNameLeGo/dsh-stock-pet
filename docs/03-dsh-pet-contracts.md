# 03 · dsh-pet 接口与 DSH 插件契约（取证）

取证对象：
- dsh-pet：%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-pet（@0.4.9）
- DSH 安装态：<dsh-install>\resources\app.asar\dsh\node_modules\@deepseek-ai\<pkg>
  （注意：该 checkout **没有 AGENTS.md，也没有 packages/**，不是源码 checkout；
   ASAR 是 Electron 归档，需按 asar 头解析只读取证）

## 一、dsh-pet 事实

### 定位与清单

- 唯一一份包：profiles/desktop/node_modules/dsh-pet
- $DSH_HOME/dsh-pet 只是它的**数据目录**（logs.txt + main-config.jsonc）
- package.json：bundle.patch=./cordis.patch.yml，client={platform:"web", inject:["@deepseek-ai/dsh-client-connection"]}，compatibility.dshReleases 三条 compatible（package.json:48-60, 113-130）
- host 面 name="pet"，inject=[webServer, agentDefaultModel, credentials, llm, commands, connection]；
  apply 注册 /dsh-pet-7340 前缀路由 + /balance /pet /chat（lib/types/index.d.ts:2-6）

### 暴露的 service

- ctx.provide("petApi7340", ...)：host 版给 balance / voice / speech / memory 的 register + list（lib/index.js:2463-2480）
- client 版给 getState / menuEvents / pose / progress（lib/client.js:18600-18605）

### 渲染位置

- 官方浮层槽 shell.overlay：ctx.slots.inject('shell.overlay', ...) ->
  register({name:'shell.overlay', id:'baifan', order:1100})（lib/client.js:18611-18617）
- 不占 sidebar 槽；槽自带 z-index:20，明令不许传 document.body
  （lib/types/client/baifan/layer.d.ts:2,6；baifan.d.ts:10）

### 状态存放（三处）

1. 配置/素材根：$DSH_HOME/dsh-pet/（lib/index.js:2401,2441-2446）
2. 数值：$DSH_HOME/pet.json —— 含 petId / affinity / treats / display / **gameplay(现为空对象)**
3. 运行态：host 内存 PollStateStore，经 GET /state 输出，?since=&timeout= 长轮询；
   叶子为 sections.{config,balance,workStatus,notify,menu,focusSession,env} 与 pets.<id>.<leaf>
   （lib/types/shared/state.d.ts:16-23,42）

本机实测：pet.json 里 petId = whale-girl（即「大肥鱼」），main-config.jsonc 里 pets[0].name = 蓝毛小女仆。

### 可被外部驱动的接口

| 用途 | 端点 | 说明 |
|---|---|---|
| 让它说话 | POST /broadcast | {pet 必填, text, image\|url, duration, anim, speak}；写 pets.<id>.say（lib/types/broadcast.d.ts:19-31,61-71；分发 lib/index.js:5167） |
| 点播动画 | POST /anim | 白名单校验（lib/types/anim.d.ts:2；index.js:6114） |
| 位移/抛掷 | POST /position、/throw | lib/types/motion-cue.d.ts:2 |
| 清气泡 | POST /bubble/clear | index.js:5213 |

别的插件怎么调：host 侧可注册 provider 进 petApi7340；UI 侧只能走 HTTP（跨插件值 import 被纯度门禁止）。

## 二、DSH 插件契约

### a) 侧边栏 slot

SlotMap 用 module augmentation 声明（@deepseek-ai/dsh-client-ui-sidebar/src/client/contract/slots.ts:20-29）：

| slot | kind | 行 |
|---|---|---|
| sidebar.panellist | list | :47 |
| sidebar.settings | single | :70 |
| sidebar.footer.action | list | :75 |
| sidebar.workspaces | single | :58 |
| sidebar.toggle.badge | — | :31 |
| sidebar.brand.mark / .name | — | :37, :42 |
| sidebar.session.action | hoc | :86 |
| sidebar.right.pane.tab | keyed / session | client-ui-sidebar-right/.../slots.ts:59-62 |
| rightbar.session | single / session | :43-45 |
| shell.bottom | root single（横贯三栏下方） | client-ui-layout/README.md:36,38 |
| shell.overlay | 浮层（dsh-pet 在用） | — |

### a2) 槽位实证（2026-11-29，live client Slots Inspector 复核）

上表是从 asar 源码读的：**名字都对，但 kind 和占用状态只有真机能回答**。
装进 desktop profile 后用 `cordis_inspect_query`（client / Slots / listSubTree + `root`）
逐个查 occupants，三处结论：

| 槽 | 实际 kind | 现场占用 | 用法 |
|---|---|---|---|
| settings.section | list | 12 个入口（pet、status-rotator、catppuccin…） | 直接 register：一行导航 + 一张卡片 |
| shell.bottom | **single** | 已被 experimental-inspector 占住 | ⛔ 不能抢：single 槽注册即替换占用者，会顶掉宿主底部条 |
| sidebar.right.pane.tab | keyed（按 **tab 类型 id** 派发） | pet 的 dsh-pet-chat、dsh-context、terminal、files… | 只注册 key 没用，必须**先** `ctx.get("sidebarRightTabs").register({ id, kind, priority: "extension", title, guide })` |

于是 M1 的落点改成：

- ticker → `conversation.input.dock`（list / session，输入框上方的整条）；没有这个槽才退到
  `shell.overlay` + fixed 贴底；
- 右侧栏 → `sidebarRightTabs.register` + `pane.tab` **两步**（照 dsh-pet 形状抄）；
- 设置 → `settings.section` 原样可用。

另一个只有真机会暴露的坑：**`dsh.client` 写了 `inject: []` 又没写 `immediately: true` 的插件，
浏览器半侧根本不会被加载**。现场所有加载成功的客户端半侧，要么 inject 非空
（pet / dsh-context / catppuccin / meow / dsm-tools），要么 `immediately: true`（status-rotator）。
我们原来是 `inject: []` + 无 immediately → 宿主半侧全绿，三个槽位一个都没注册。

### a3) 客户端半侧真正加载不起来的两个坑（2026-11-29 打点实测）

前一条（`immediately`）并不是真因。加了客户端打点（`/dsh-stock-pet/__boot`，见下）之后，
轨迹把加载过程一行一行摊开：

    module.start   | baseURI=dsh-app://app/ loader=object     ← bundle 被加载
    factory.enter  | 开始求值 factory                          ← 工厂被调用
    factory.react  | function                                  ← require("react") 成功
    （没有 apply.enter）                                        ← apply 从未被调用

**根因：模块导出形状不全。** DSH 的客户端加载器靠 `isPlugin / inject / apply` 判定
「这个模块是不是 cordis 插件」；只导出 `apply + name` 的模块会被当成普通工具库直接丢掉。
对照现场能加载的插件：

| 插件 | 导出 |
|---|---|
| dsh-status-rotator | `exports.apply` / `exports.inject` / `exports.name` |
| dsh-guizang-design | `exports.isPlugin = true` / `exports.inject = ['slots','uiWorkspace']` / `exports.apply` |

所以本插件现在固定导出：

    exports.isPlugin = true
    exports.inject = ["slots"]      // 我们用到的客户端服务；sidebarRightTabs 走 ctx.get 不算硬依赖
    exports.apply = apply
    exports.name = PLUGIN

补上这两行之后：`apply.enter`（slots=get=effect=object）→ `apply.done` → ticker 立刻出现。

### a4) 第三个坑：客户端 bundle 会被**重复求值**（2026-12-01）

页面开着时重载插件，DSH 会把同一个 bundle 再 eval 一次。顶层只要有 `const` / `let`，第二次就
`SyntaxError: Identifier 'XXX' has already been declared`，客户端半侧静默停在旧版本。
所以 bundle 顶层一律 `var` + window 单例（`lib/client.js` 的 `dspTrace` 是现成写法），
`test/client-smoke.mjs` 用 vm 同上下文跑两遍守住这条。详见 docs/11 §五。

> 排障口子：`GET /dsh-stock-pet/__boot` 读客户端打点轨迹，
> `GET /dsh-stock-pet/__client` 读宿主 `clientModules` 表（含 clientPath / rev / 启动批次）。
> 两者都是内存态、只读、重启清空，不含用户数据。

### b) 设置面板

- settings.section（list / root）：client-ui-settings/src/client/contract/slots.ts:57
- settings.section.icon：:65；settings.plugins.tab：:74；launcher/trigger/header/action/close：:17-45
- 要编辑别人命名空间用 ctx.configForms.whileServed(namespaces, register)（README.zh.md:40；config-form.ts:33-41）
- 最小形态：host 导出 schemastery Config，设置页自动出表单

### c) 当前 provider/model

- host service：agentDefaultModel（dsh-agent-default-model/src/index.ts:16-20,48）
- currentSelection() -> { provider, model, reasoningEffort? }（:34-42,67-73）
- 注入方式：inject=['agentDefaultModel']（dsh-pet 的余额模块就是这么用的：
  dsh-pet/lib/types/balance/index.d.ts:7）
- 按会话：ctx.modelDirectories 的 ModelDirectory（client-ui-model-selection/README.md:78）；
  切模型 ctx.sessions.selectModel（.../src/client/directory.ts:99）

### d) 轮询 / 出网 / 生命周期

- webServer service：dsh-host-webserver/src/index.ts:30-33；WebRoute={kind:'exact'|'prefix', path, handler}（:48-58）
- 定时：ctx.timeout(cb,delay) / ctx.interval，返回 disposer（cordis-plugin-timer/README.md:14,27-34；
  src/index.ts:12-24）。**setTimeout/setInterval 已弃用**
- 惯例：资源归 fiber，ctx.effect(() => disposer, label)（真实用法 dsh-pet/lib/client.js:18596,18618）
- 出网：直接 fetch（dsh-pet/lib/index.js:2558 就是直连）

### e) 小额 JSON 持久化

- $DSH_HOME（默认 ~/.dsh，DSH_HOME 可覆盖；dsh-home-paths/src/index.ts:12,18,70-72）
- 官方首选 storage + storage-json 后端：Config.root 必填、故意不给 cwd 兜底
  （dsh-storage-json/src/index.ts:24,28-35），单文件/单记录单元（:65-71），收尾 unregister（:109-114）
- 手写则同目录临时文件 + fsync + 原子发布（dsh-atomic-write 在）

## 三、稳定契约 vs 偶然实现

**稳定契约**：manifest 的 dsh 三件套、inject/apply、SlotMap augmentation + slots.inject/register 返回 disposer、
上述 service 名、ctx.timeout/interval/effect、DSH_HOME 语义。

**偶然实现（别当契约，必须探测 + 降级）**：/dsh-pet-7340 路由串、petApi7340 键名、
pet.json 与 pets.<id>.<leaf> 布局、具体槽位归属。

另：slot kind/scope 完整枚举在 @deepseek-ai/dsh-client-ui-slots，本 asar 未随装，
只能观察到 single | list | keyed | hoc 与 root | session，无法给其类型行号。
