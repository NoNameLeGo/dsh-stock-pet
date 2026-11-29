#!/usr/bin/env node
/**
 * 美化：面板改用「玻璃」材质（参照 dsh-catppuccin 的 glass 配方）。
 *
 * 配方照抄思路（不是抄代码）：扁平半透明填充 + 一圈实心发丝描边 +
 * 顶部白色高光内阴影 + 一层柔和投影 + backdrop blur，全部由宿主主题 token
 * 用 color-mix() 推导，所以跟随当前主题（含 catppuccin 四套配色）。
 *
 * 做法：样式从内联 style 迁到注入的 class（内联没法写 hover / focus / 滚动条），
 * 动态值（宽度、位置、涨跌色）仍留在内联。
 */
import fs from "node:fs"

const FILE = "lib/client.js"
let source = fs.readFileSync(FILE, "utf8")
const before = source

function rep(label, from, to) {
	const at = source.indexOf(from)
	if (at < 0) throw new Error("找不到锚点：" + label)
	if (source.indexOf(from, at + 1) >= 0) throw new Error("锚点不唯一：" + label)
	source = source.slice(0, at) + to + source.slice(at + from.length)
	console.log("✓ " + label)
}

if (source.includes("dsp-surface")) {
	console.log("· 已经美化过，跳过")
	process.exit(0)
}

// ---------------------------------------------------------------- 1. css 对象
const OLD_CSS_START = `		/** M1 配色：一律吃宿主主题变量，兜底值只保证可读。 */
		const css = {`
const atCss = source.indexOf(OLD_CSS_START)
if (atCss < 0) throw new Error("找不到 css 对象")
const cssEnd = source.indexOf("\n\t\t}\n", atCss)
if (cssEnd < 0) throw new Error("找不到 css 对象结尾")

const NEW_CSS = `		/**
		 * 只留「布局/动态值」的内联样式；颜色、材质、hover、focus 全部走 CSS 类
		 * （内联写不了伪类，见下面的 CSS_TEXT）。材质配色一律从宿主主题 token 推导，
		 * 所以跟着当前主题走 —— 包括 catppuccin 那四套配色。
		 */
		const css = {
			wrap: { display: "flex", flexDirection: "column", gap: "8px", padding: "12px 12px 14px" },
			row: { display: "flex", alignItems: "center", gap: "6px" },
			spread: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
			field: { display: "flex", flexDirection: "column", gap: "4px" },
			small: { fontSize: "11px", opacity: 0.7 },
			sidePanel: { position: "fixed", top: "56px", right: "0", bottom: "96px", zIndex: 26, overflowY: "auto", overscrollBehavior: "contain" },
			railHandle: { position: "fixed", transform: "translateY(-50%)", zIndex: 28, pointerEvents: "auto" },
			up: { color: "var(--dsw-alias-danger, #d64545)" },
			down: { color: "var(--dsw-alias-success, #2f9e63)" },
			flat: { opacity: 0.72 },
		}`
source = source.slice(0, atCss) + NEW_CSS + source.slice(cssEnd + "\n\t\t}\n".length)
console.log("✓ css 对象瘦身（只留布局/动态值）")

// ---------------------------------------------------------------- 2. CSS_TEXT
const oldTextStart = source.indexOf("		const CSS_TEXT =")
const oldTextEnd = source.indexOf("\n\n\t\tfunction injectCss()", oldTextStart)
if (oldTextStart < 0 || oldTextEnd < 0) throw new Error("找不到 CSS_TEXT")

const NEW_CSS_TEXT = `		const CSS_TEXT = \`
@keyframes dsp-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
.dsp-pet{display:inline-block;font-size:16px;line-height:1;animation:dsp-bob 3.2s ease-in-out infinite}
.dsp-pet[data-mood="sad"]{animation:none;transform:translateY(2px);filter:grayscale(.5);opacity:.78}
.dsp-pet[data-mood="celebrate"]{animation-duration:.9s}

/* ===== 材质：所有面板共用一套玻璃配方 =====
   填充 = 主题 layer-1 半透明；描边 = label-primary 15%；顶边白色高光；
   一层柔和投影 + backdrop blur。全部从 --dsw-alias-* 推导，跟随主题。 */
.dsp-surface{
  --dsp-fill:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 58%,transparent);
  --dsp-fill-raised:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 78%,transparent);
  --dsp-rim:color-mix(in srgb,var(--dsw-alias-label-primary) 15%,transparent);
  --dsp-rim-soft:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);
  --dsp-edge:inset 0 1px 0 rgba(255,255,255,.22);
  --dsp-drop:0 10px 30px color-mix(in srgb,var(--dsw-alias-bg-mask-2,#000) 34%,transparent);
  --dsp-blur:blur(14px) saturate(140%);
  --dsp-accent:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#7c96ff));
}

/* ===== 顶/底行情条 ===== */
.dsp-strip{position:fixed;left:0;right:0;z-index:40;height:24px;display:flex;align-items:center;
  font-size:11.5px;letter-spacing:.012em;
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 74%,transparent);
  backdrop-filter:blur(16px) saturate(150%);box-shadow:inset 0 1px 0 rgba(255,255,255,.16)}
.dsp-strip-top{top:0;border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dsp-strip-bottom{bottom:0;border-top:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dsp-ticker{display:flex;align-items:center;gap:10px;width:100%;padding:0 14px;
  white-space:nowrap;overflow:hidden;font-variant-numeric:tabular-nums}
.dsp-ticker-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;max-width:9em}
.dsp-ticker-idx{font-size:10.5px;opacity:.55;font-variant-numeric:tabular-nums}

/* ===== 面板外壳（浮层 / 窄栏） ===== */
.dsp-float{background:var(--dsp-fill);border:1px solid var(--dsp-rim);border-radius:14px 0 0 14px;
  box-shadow:var(--dsp-edge),var(--dsp-drop);backdrop-filter:var(--dsp-blur)}
.dsp-dock{background:var(--dsp-fill);border-left:1px solid var(--dsp-rim);
  box-shadow:inset 1px 0 0 rgba(255,255,255,.14);backdrop-filter:var(--dsp-blur)}
.dsp-phead{position:sticky;top:0;z-index:27;display:flex;align-items:center;justify-content:space-between;
  gap:6px;padding:10px 10px 7px 13px;
  border-bottom:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 84%,transparent);
  backdrop-filter:blur(12px) saturate(140%)}
.dsp-phead-title{font-size:12px;font-weight:650;letter-spacing:.02em}

/* ===== 右侧把手 ===== */
.dsp-handle{width:22px;height:64px;padding:0;display:flex;align-items:center;justify-content:center;
  border:1px solid var(--dsp-rim);border-right:0;border-radius:10px 0 0 10px;
  background:var(--dsp-fill-raised);color:inherit;cursor:grab;font-size:13px;line-height:1;
  user-select:none;touch-action:none;backdrop-filter:blur(12px) saturate(140%);
  box-shadow:var(--dsp-edge),-3px 0 12px color-mix(in srgb,var(--dsw-alias-bg-mask-2,#000) 28%,transparent);
  transition:background 150ms ease,border-color 150ms ease,width 150ms ease}
.dsp-handle:hover{background:color-mix(in srgb,var(--dsp-accent) 18%,var(--dsp-fill-raised));
  border-color:color-mix(in srgb,var(--dsp-accent) 45%,var(--dsp-rim));width:24px}
.dsp-handle:active{cursor:grabbing}
.dsp-handle:focus-visible{outline:2px solid color-mix(in srgb,var(--dsp-accent) 70%,transparent);outline-offset:1px}

/* ===== 行情行 ===== */
.dsp-qrow{display:flex;align-items:baseline;gap:8px;padding:5px 8px;border-radius:9px;
  font-variant-numeric:tabular-nums;transition:background 120ms ease}
.dsp-qrow:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dsp-dot{flex:0 0 auto;font-size:8px;opacity:.5;transition:color 150ms ease}
.dsp-dot[data-fresh="live"]{color:var(--dsw-alias-success,#2f9e63);opacity:.9}
.dsp-dot[data-fresh="stale"]{color:var(--dsw-alias-warning,#d1a022);opacity:.85}
.dsp-name{flex:0 0 84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.92}
.dsp-price{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600}
.dsp-pct{flex:1 1 auto;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600}
.dsp-chg{flex:0 0 auto;min-width:52px;text-align:right;font-size:10.5px;opacity:.6;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dsp-up{color:var(--dsw-alias-danger,#d64545)}
.dsp-down{color:var(--dsw-alias-success,#2f9e63)}
.dsp-flat{opacity:.72}

/* ===== 说明文字 ===== */
.dsp-mkt,.dsp-src{font-size:10.5px;line-height:1.6;opacity:.62}
.dsp-src{padding-top:2px}
.dsp-muted{font-size:11px;opacity:.62}

/* ===== 药丸 / 气泡 ===== */
.dsp-pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:10.5px;opacity:.8;
  border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 16%,transparent);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);white-space:nowrap}
.dsp-bubble{flex:1 1 auto;padding:6px 10px;border-radius:12px;font-size:11.5px;line-height:1.55;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 62%,transparent);
  box-shadow:var(--dsp-edge)}
.dsp-petrow{display:flex;align-items:flex-start;gap:9px;padding:8px 0}

/* ===== 控件 ===== */
.dsp-btn{padding:4px 12px;border-radius:9px;font-size:12px;cursor:pointer;color:inherit;
  border:1px solid var(--dsp-rim);
  background:var(--dsp-fill-raised);
  box-shadow:var(--dsp-edge);
  transition:transform 120ms ease,background 120ms ease,border-color 120ms ease}
.dsp-btn:hover:enabled{transform:translateY(-1px);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,var(--dsp-fill-raised));
  border-color:color-mix(in srgb,var(--dsp-accent) 40%,var(--dsp-rim))}
.dsp-btn:active:enabled{transform:translateY(0)}
.dsp-btn:disabled{opacity:.55;cursor:default}
.dsp-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsp-accent) 65%,transparent);outline-offset:1px}
.dsp-input{padding:4px 8px;border-radius:8px;color:inherit;font:inherit;font-size:12px;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 45%,transparent);
  transition:border-color 120ms ease,box-shadow 120ms ease}
.dsp-input:focus{outline:none;border-color:color-mix(in srgb,var(--dsp-accent) 60%,var(--dsp-rim));
  box-shadow:0 0 0 3px color-mix(in srgb,var(--dsp-accent) 18%,transparent)}
.dsp-textarea{width:100%;min-height:64px;padding:7px 9px;border-radius:10px;color:inherit;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.6;
  box-sizing:border-box;resize:vertical;
  border:1px solid var(--dsp-rim-soft);
  background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#202020) 45%,transparent);
  transition:border-color 120ms ease,box-shadow 120ms ease}
.dsp-textarea:focus{outline:none;border-color:color-mix(in srgb,var(--dsp-accent) 60%,var(--dsp-rim));
  box-shadow:0 0 0 3px color-mix(in srgb,var(--dsp-accent) 18%,transparent)}
.dsp-label{font-size:10.5px;letter-spacing:.02em;opacity:.62}
.dsp-hint{font-size:10.5px;opacity:.52;line-height:1.55}
.dsp-radio{display:flex;align-items:center;gap:5px;padding:3px 9px 3px 7px;border-radius:999px;cursor:pointer;
  border:1px solid transparent;transition:background 120ms ease,border-color 120ms ease}
.dsp-radio:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dsp-radio[data-on="true"]{border-color:color-mix(in srgb,var(--dsp-accent) 55%,transparent);
  background:color-mix(in srgb,var(--dsp-accent) 14%,transparent)}
.dsp-check{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:11px}

/* ===== 滚动条 ===== */
.dsp-scroll{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent) transparent}
.dsp-scroll::-webkit-scrollbar{width:8px}
.dsp-scroll::-webkit-scrollbar-track{background:transparent}
.dsp-scroll::-webkit-scrollbar-thumb{border-radius:999px;
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 20%,transparent)}
.dsp-scroll::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 34%,transparent)}

@media (prefers-reduced-motion:reduce){
  .dsp-pet,.dsp-btn,.dsp-handle,.dsp-qrow{animation:none;transition:none}
}\``
source = source.slice(0, oldTextStart) + NEW_CSS_TEXT + source.slice(oldTextEnd)
console.log("✓ CSS_TEXT 换成玻璃材质样式表")

fs.writeFileSync(FILE, source)
console.log("已写入 " + FILE + "（组件 className 迁移在下一步）")
