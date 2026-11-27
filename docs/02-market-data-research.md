# 02 · 同类方案与行情 API 调研

调研方法说明：search 后端在调研时返回 402（余额不足），因此改为 GitHub API + 直接实测各行情端点 +
web_fetch 抓 README。**行情结论为本机 Node 24 fetch 实测**（2026-11-27，A/HK 收盘后），非文档抄写。

## 一、同类方案

最接近的先例是 Neopets 内建股市（虚拟宠物游戏里的股票交易系统，第三方看板 neostocks）。
GitHub 上同名想法只有 coolcaliente/stockmarketpet（1 star）与 zivkong/token-tamers。
**编辑器侧栏 × 宠物 × 模拟盘 三者组合没有成熟开源项目** —— 新意来自组合与表现层。

| 项目 | 核心做法 | 可借鉴 | 坑 |
|---|---|---|---|
| leek-fund（韭菜盒子，115,067 下载） | 状态栏一行 + 侧栏分组 + 持仓盈亏 + 涨跌提醒；Pro 卖自建行情中继 | 「隐蔽度」是真实需求；状态栏极简、侧栏承载信息密度 | 公司内网会拦证券 API，必须备中继/降级 |
| watch-stock / a-stock-watch / marketlens 等复刻 | 状态栏 ticker 循环轮播 | 一眼一只 | 轮播速度与刷新频率打架 |
| Raycast Stock Tracker | 公共 Yahoo Finance，零 key | 命令面板 + 列表行 | Yahoo 现已 403 |
| ai-hedge-fund | 多人格 + 风控 + PM；LLM 只在日终决策；hash-chain paper 账本；独立回测 | **分层**：LLM 出 intent，撮合记账走确定性代码 | 需付费数据源 key |
| TradingAgents（arXiv 2412.20138） | 多空辩论 -> 风险评审 -> PM memo | 决策结构化、可引用来源 | 分钟级、贵，不能进实时循环 |
| TradingAgents-astock | 7 analyst；T+1/涨跌停/手数写进撮合层 | **交易规则做硬约束，不靠 prompt** | 数据源多=维护面大 |
| PanWatch（2.5k star） | 自托管 A/港/美 监控 + 9 agent 出 memo | 监控与决策彻底分离 | 重，Docker |
| Agent Avatar（已支持 DSH） | Live2D 桌宠由 agent 真实运行时事件驱动 | 状态映射动画；不要自造心情状态机 | 事件->动作要防抖 |
| Shimeji-Desktop | action/behavior 用 XML 定义 | 动作表与情绪权重放数据文件 | XML 表达力有限 |
| Desktop Mate（Steam） | Live2D 官方授权，闭源，Mod 生态 | 角色资产与逻辑分离 | 闭源只可参照 |

设计结论：宠物状态别写 if 盈利 then 开心。做「事件流 -> 动作表 + 衰减情绪向量」，
撮合器只发事件，不管表演。

## 二、免费行情 API 实测对比

| API | key | 特殊头 | 三市场 | 单次批量 | 实时 | 历史日线 | 免费/限频 | 现状 |
|---|---|---|---|---|---|---|---|---|
| **东财 push2 / push2his** | 免 | **无** | ✅ secids=1.600519,105.AAPL,116.00700 | 100 只实测 OK | 实时 | ✅ 一次拉全（000001 自 1991） | 无公开限频，25 连发无 429 | **主源** |
| **腾讯 qt.gtimg.cn** | 免 | 无 | ✅ usAAPL / hk00700 | 100 只 98 条 | 实时 | ✅ fqkline（qfq） | 无公开限频 | **兜底** |
| **新浪 hq.sinajs.cn** | 免 | **必带 Referer** | ✅ 但美股要 gb_ 前缀 | 100 只 100 条 | 实时 | ✅ getKLineData | 防盗链 | **第三档** |
| Yahoo query1/2 | 免 | cookie+crumb+UA | ✅ | 1-多 | 实时 | ✅ | 非官方 | **403 不可用** |
| Stooq | 免 | — | ❌ | 1 | 延迟 | 曾有 | — | **404/403 失效** |
| Alpha Vantage | 必 | — | ❌ 无 A 股 | 1 | 延迟 | ✅ | 极小 | 不适配 |
| Finnhub | 必 | — | ❌ 免费无 A 股 | 1 | 实时(美) | 付费 | 60/分 | 不适配 |
| Twelve Data | 必 | — | ✅ 含 SSE/HKEX | 多 symbol 按 credit | 实时 | ✅ | 8 credits/分 | 额度不够 |
| akshare | 免 | — | ✅ | — | 实时 | ✅ | 无 | Python，Node 侧不可用 |

### 降级链

东财 -> 腾讯 -> 新浪 -> last-good 本地缓存（UI 标「数据陈旧 HH:mm」）。**永不空白**。

### 必踩的坑

- **CORS**：三个源都不返回 Access-Control-Allow-Origin，webview 直连必被拦 -> 必须 host 抓、IPC 喂侧栏
- **编码**：腾讯 GBK、新浪 GB18030 -> 不能 res.text()，要 arrayBuffer() + TextDecoder
- **字段顺序**：三市场完全不同（新浪 A 股 名称,今开,昨收,现价...；港股 英文名,中文名,今开...；美股 名称,现价,涨跌幅...）-> 每市场独立 parser，别抽公共的
- **前缀表**：sh/sz/bj/hk/us/gb_ 与 secid 市场号（0 深 / 1 沪 / 105 NASDAQ / 106 NYSE / 107 AMEX / 116 港股）要维护映射
- **时区**：三市场时段不重叠且涉及夏令时 -> 时间戳一律 UTC 存，按市场本地时区显示
- **反爬边界**：单次批量 50-100 只、3-5 秒轮询、按开闭市调频（休市 60s）、不做全市场扫描
- **停牌/涨跌停**：下单必须能返回「被拒」并让宠物演出失望
