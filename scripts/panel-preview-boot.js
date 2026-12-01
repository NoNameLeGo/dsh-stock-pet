/**
 * 面板预览的「页内」半侧：用一个迷你 React + 假宿主把 lib/client.js 的浏览器半侧
 * 真的渲染出来（不是截图比对，是同一个 bundle、同一份 CSS）。
 *
 * 由 scripts/panel-preview.mjs 生成 HTML 时内联进去，不用也别单独跑。
 *
 * 约定：
 *   · window.__DSP_HARNESS = { mock }  —— 插件那几条相对路径的假响应（snapshot / capabilities / …）
 *   · window.__dspDef                  —— client.js 交给 loader 的定义（由 loader 打桩截获）
 *   · window.__dspReady / __dspMetrics —— 供 puppeteer 等待与取数
 */
;(function () {
	const H = window.__DSP_HARNESS || {}
	const mock = H.mock || {}

	// ---------------------------------------------------------------- fetch 打桩
	function jsonResponse(body) {
		return { ok: true, status: 200, json: () => Promise.resolve(body) }
	}
	window.fetch = function (input, init) {
		const url = String(typeof input === "string" ? input : (input && input.url) || "")
		const key = url.split("?")[0]
		if (init && String(init.method || "GET").toUpperCase() === "POST") return Promise.resolve(jsonResponse({ ok: true }))
		if (Object.prototype.hasOwnProperty.call(mock, key)) return Promise.resolve(jsonResponse(mock[key]))
		return Promise.resolve(jsonResponse({ ok: false, error: "no-mock:" + key }))
	}

	// ---------------------------------------------------------------- 迷你 React
	// 只用得着这三个钩子（bundle 里就用了这三个）；钩子槽按组件实例路径存。
	const UNITLESS = new Set([
		"opacity", "zIndex", "flex", "flexGrow", "flexShrink", "fontWeight", "lineHeight",
		"order", "zoom", "gridColumn", "gridRow", "gap", "columnGap", "rowGap",
	])
	const hookStore = new Map()
	let current = null
	let pendingEffects = []
	let scheduled = false
	let rootFactory = null

	function hooksFor(path) {
		let store = hookStore.get(path)
		if (!store) {
			store = { cells: [] }
			hookStore.set(path, store)
		}
		return store
	}

	const react = {
		createElement(type, props, ...children) {
			const next = props ? { ...props } : {}
			if (children.length) next.children = children.length === 1 ? children[0] : children
			return { type, props: next }
		},
		useState(initial) {
			const store = current.store
			const index = current.index++
			if (!(index in store.cells)) store.cells[index] = typeof initial === "function" ? initial() : initial
			const set = (value) => {
				const nextValue = typeof value === "function" ? value(store.cells[index]) : value
				if (Object.is(nextValue, store.cells[index])) return
				store.cells[index] = nextValue
				schedule()
			}
			return [store.cells[index], set]
		},
		useRef(initial) {
			const store = current.store
			const index = current.index++
			if (!(index in store.cells)) store.cells[index] = { current: initial ?? null }
			return store.cells[index]
		},
		useEffect(effect, deps) {
			const store = current.store
			const index = current.index++
			const previous = store.cells[index]
			const depsMatch =
				previous && deps && previous.deps && deps.length === previous.deps.length && deps.every((item, at) => Object.is(item, previous.deps[at]))
			if (depsMatch) return
			store.cells[index] = { deps }
			pendingEffects.push(effect)
		},
	}

	function schedule() {
		if (scheduled) return
		scheduled = true
		Promise.resolve().then(() => {
			scheduled = false
			render()
		})
	}

	// ---------------------------------------------------------------- 渲染
	function applyStyle(node, style) {
		for (const key of Object.keys(style)) {
			const value = style[key]
			if (value === undefined || value === null || value === "") continue
			try {
				node.style[key] = typeof value === "number" && !UNITLESS.has(key) ? value + "px" : String(value)
			} catch {
				// 不认识的样式键就跳过，别把预览带崩
			}
		}
	}

	function applyProps(node, props) {
		for (const key of Object.keys(props)) {
			const value = props[key]
			if (key === "children" || value === undefined || value === null) continue
			if (key === "className") node.setAttribute("class", String(value))
			else if (key === "style" && typeof value === "object") applyStyle(node, value)
			else if (key === "ref") {
				if (typeof value === "function") value(node)
				else if (typeof value === "object") value.current = node
			} else if (key === "value") node.value = String(value)
			else if (key === "checked") node.checked = Boolean(value)
			else if (typeof value === "function") node.addEventListener(key.replace(/^on/, "").toLowerCase(), value)
			else if (value === true) node.setAttribute(key, "")
			else if (value === false) continue
			else node.setAttribute(key, String(value))
		}
	}

	function renderNode(vnode, path, parent) {
		if (vnode === null || vnode === undefined || vnode === false || vnode === true) return
		if (Array.isArray(vnode)) {
			vnode.forEach((child, index) => renderNode(child, path + "." + index, parent))
			return
		}
		if (typeof vnode === "string" || typeof vnode === "number") {
			parent.appendChild(document.createTextNode(String(vnode)))
			return
		}
		const type = vnode.type
		const props = vnode.props || {}
		if (typeof type === "function") {
			const outer = current
			current = { store: hooksFor(path + "#"), index: 0 }
			let output
			try {
				output = type({ ...props })
			} finally {
				current = outer
			}
			renderNode(output, path + ">", parent)
			return
		}
		if (typeof type !== "string") return
		const node = document.createElement(type)
		applyProps(node, props)
		renderNode(props.children, path + ">", node)
		parent.appendChild(node)
	}

	function render() {
		const mount = document.getElementById("mount")
		if (!mount || !rootFactory) return
		mount.innerHTML = ""
		pendingEffects = []
		const vnode = rootFactory()
		renderNode(vnode, "0", mount)
		const effects = pendingEffects
		pendingEffects = []
		for (const effect of effects) {
			try {
				effect()
			} catch (error) {
				window.__dspEffectError = String((error && error.message) || error)
			}
		}
		window.__dspMetrics = collectMetrics()
		window.__dspReady = true
	}

	// ---------------------------------------------------------------- 量尺寸
	function box(node) {
		if (!node) return null
		const rect = node.getBoundingClientRect()
		return {
			x: Math.round(rect.left),
			y: Math.round(rect.top),
			w: Math.round(rect.width),
			h: Math.round(rect.height),
			scrollW: node.scrollWidth,
			clientW: node.clientWidth,
			overflowX: node.scrollWidth - node.clientWidth,
		}
	}

	function collectMetrics() {
		// tab 落点没有 .dsp-dock/.dsp-float（宿主给的是裸 StockPanel），退到 .dsp-wrap 量
		const dock = document.querySelector(".dsp-dock") || document.querySelector(".dsp-float") || document.querySelector(".dsp-wrap")
		const wrap = document.querySelector("[data-narrow]")
		const rows = Array.from(document.querySelectorAll(".dsp-qrow"))
		const handle = document.querySelector(".dsp-handle")
		const root = document.getElementById("root")
		const overlay = document.getElementById("overlaywrap")
		const overflowing = []
		if (dock) {
			const dockRect = dock.getBoundingClientRect()
			const inner = dockRect.right // 右沿不含边框：dock 只有左边框
			for (const node of Array.from(dock.querySelectorAll("*"))) {
				const rect = node.getBoundingClientRect()
				if (rect.width === 0) continue
				if (rect.right > inner + 0.5) {
					overflowing.push({
						cls: String(node.className || node.tagName).slice(0, 40),
						right: Math.round(rect.right * 10) / 10,
						over: Math.round((rect.right - inner) * 10) / 10,
						text: (node.textContent || "").slice(0, 24),
					})
				}
			}
		}
		return {
			viewport: { w: window.innerWidth, h: window.innerHeight },
			stage: { root: box(root), overlay: box(overlay) },
			dock: box(dock),
			wrap: wrap ? { size: wrap.getAttribute("data-size"), narrow: wrap.getAttribute("data-narrow"), box: box(wrap) } : null,
			handle: box(handle),
			header: box(document.querySelector(".dsp-phead")),
			rows: rows.slice(0, 8).map((row) => ({
				text: (row.textContent || "").slice(0, 20),
				overflowX: row.scrollWidth - row.clientWidth,
				w: Math.round(row.getBoundingClientRect().width * 10) / 10,
			})),
			overflowing: overflowing.slice(0, 12),
			errors: {
				boot: window.__dspBootError || null,
				effect: window.__dspEffectError || null,
			},
		}
	}

	// ---------------------------------------------------------------- 装插件
	window.__dspBoot = function () {
		const definition = window.__dspDef
		if (!definition) {
			window.__dspBootError = "client.js 没有交给 __ModuleLoader__"
			return
		}
		const require = (name) => {
			if (name === "react") return react
			throw new Error("未知模块：" + name)
		}
		const exports = definition.factory(require)
		const registrations = {}
		const ctx = {
			// 宿主真有这个服务；没有它 registerSideTab 会直接降级返回，pane.tab 就永远测不到
			get: (serviceName) => (serviceName === "sidebarRightTabs" ? { register: () => () => {} } : undefined),
			effect: (fn) => {
				try {
					if (typeof fn === "function") fn()
				} catch {
					// 预览里 effect 只是顺手跑一下
				}
			},
			slots: {
				inject: (_name, factory) => {
					try {
						const result = factory()
						if (result && typeof result.next === "function") result.next()
					} catch (error) {
						window.__dspBootError = String((error && error.message) || error)
					}
				},
				register: (info, component) => {
					const key = info && info.name
					if (!registrations[key]) registrations[key] = []
					registrations[key].push(component)
					return () => {}
				},
			},
		}
		exports.apply(ctx)
		// 落点选择：panel / side 走 shell.overlay（自带 fixed 定位）；
		// tab 走宿主自己的 sidebar.right.pane.tab（宽度由宿主给，没有 fixed 定位）
		const wantTab = H.placement === "tab"
		const list = registrations[wantTab ? "sidebar.right.pane.tab" : "shell.overlay"]
		if (!list || !list.length) {
			window.__dspBootError = (wantTab ? "sidebar.right.pane.tab" : "shell.overlay") + " 没注册上"
			return
		}
		rootFactory = list[0]
		render()
	}

	window.addEventListener("error", (event) => {
		window.__dspBootError = String((event && event.message) || "window.error")
	})
})()
