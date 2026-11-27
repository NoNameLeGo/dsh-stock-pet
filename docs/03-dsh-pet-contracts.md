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
