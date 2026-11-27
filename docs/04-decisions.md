# 04 · 关键决策记录（ADR）

## ADR-001 不改 dsh-pet 源码，做零侵入兼容

- 状态：已定
- 背景：dsh-pet 已暴露 POST /broadcast、/anim、/position、/throw 与 petApi7340 provider 注册，
  足以驱动气泡、动画、余额位。
- 决策：新建独立插件，只通过上述接口驱动，并写能力探测 + 降级层。
- 后果：dsh-pet 升级不牵连本项目；代价是需要维护探测与降级，且部分能力（深度定制表情状态）受限于它。

## ADR-002 行情一律在 host 侧抓取

- 背景：东财/腾讯/新浪均不返回 Access-Control-Allow-Origin。
- 决策：host 侧 fetch + webServer 路由 / IPC 喂给 client。
- 后果：避免 webview CORS；顺带让缓存、限频、降级都在一处。

## ADR-003 LLM 只产出 intent JSON

- 背景：ai-hedge-fund 与 TradingAgents-astock 的共同教训。
- 决策：LLM 输出严格 schema 的结构化订单意图 + 一句 comment；撮合、费用、账本全是确定性代码。
- 后果：可回测、可重放、可测试；LLM 乱说话不会直接变成错误账目。

## ADR-004 宠物表演用「事件 -> 动作表」，不用心情状态机

- 背景：if 盈利 then 开心 会随价格抖动抽风；Agent Avatar 的做法是运行时事件驱动。
- 决策：撮合器只发事件（tick / order_filled / order_rejected / nav_high / resting），
  PetBridge 维护一张事件->{气泡模板, 动画} 表，带节流。
- 后果：表演与业务解耦；代价是要维护动画名映射与白名单探测。

## ADR-005 默认初始资金：人民币 1,000,000

- 背景：需要三市场同时可下单。A 股一手茅台约 15 万人民币、港股一手腾讯约 4-5 万港币；
  10 万本金买不动 A 股高价股，港股也只剩一手空间；资金过大又失去娱乐感。
- 决策：默认 initialCash = 1,000,000 CNY，设置项可改；首版即支持随时入金/出金。
- 后果：三市场都能分散建仓；绝对金额的戏剧性也够（亏 13% 就是 13 万）。
- 配套硬规则：
  1. 出入金记 CashFlow 进账本，不计入交易盈亏
  2. 收益率必须剔除出入金（TWR 或 modified Dietz），累计盈亏 = NAV - 累计净入金
  3. 面板显示：本金 / 追加净额 / 现值 / 盈亏(金额 + %)

## ADR-006 行情源：东财主、腾讯备、新浪三

- 背景：本机实测（见 docs/02）。Yahoo 403、Stooq 404 已不可用；Alpha Vantage/Finnhub 免费档无 A 股；
  Twelve Data 额度不够；akshare 是 Python。
- 决策：东财 push2/push2his 为主（零 key 零特殊头、三市场一请求、JSON、历史最全），
  腾讯兜底，新浪第三档，最后 last-good 缓存。
- 后果：日常只依赖一家，失效时自动降级；三市场 parser 各写一份。

## ADR-007 模型从 DSH 已配置的 provider 列表里选

- 背景：用户要求「优先插件内配置，用免费的娱乐一下最好」，且不希望重复管 key。
- 决策：插件设置里的 provider/model 下拉来自 DSH 已配置列表（走 credentials / llm service），
  优先推荐免费 provider；另可切「复用当前会话模型」= agentDefaultModel.currentSelection()。
- 后果：用户不必另填 key；切会话模型时强制弹一次 token 消耗/可能计费确认，并设每日调用上限。
