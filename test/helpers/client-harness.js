// 浏览器半侧的测试底座（不是测试文件，不被 *.test.js 匹配）：
//   - 用 Node 里已安装的 react / react-test-renderer 跑真实的 client.js；
//   - 把 window.fetch 桥接到真实宿主 PersonaHost 的 HTTP handler 上，
//     所以界面发出的每个请求都会经过真实的校验、落盘和 store 更新。
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { apply as applyHost } from '../../lib/index.js'

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(path.join(pluginDir, 'package.json'))

export const React = require('react')
export const TestRenderer = require('react-test-renderer')
export const { act } = TestRenderer
export const h = React.createElement
export const HOST = 'localhost:59905'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let cached = null

/** 让 client.js 走一遍真实的 __ModuleLoader__ 注册，再执行 factory('react' → React)。 */
export async function loadClient() {
  if (cached) return cached
  let registered = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(def) { registered = def } } }
  try {
    await import(pathToFileURL(path.join(pluginDir, 'lib', 'client.js')).href)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  if (!registered) throw new Error('client.js 没有向 __ModuleLoader__ 注册自己')
  if (registered.id !== 'dsh-persona-composer') throw new Error('意外的模块 id：' + registered.id)
  if (typeof registered.factory !== 'function') throw new Error('factory 不是函数')
  const requested = []
  const mod = registered.factory((id) => {
    requested.push(id)
    if (id === 'react') return React
    throw new Error('client.js 只应 require("react")，却请求了 ' + id)
  })
  cached = { mod, id: registered.id, requested }
  return cached
}

function makeCtx(services) {
  const state = { routes: [], effects: [], contexts: [], listeners: new Map() }
  return {
    state,
    get(name) { return services[name] },
    on(event, fn) {
      if (!state.listeners.has(event)) state.listeners.set(event, [])
      state.listeners.get(event).push(fn)
      return () => {}
    },
    emit(event, payload) {
      for (const fn of state.listeners.get(event) ?? []) fn(payload)
    },
    effect(fn, label) {
      state.effects.push(label)
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    systemPrompt: {
      context(entry) {
        state.contexts.push(entry)
        return () => {
          const index = state.contexts.indexOf(entry)
          if (index >= 0) state.contexts.splice(index, 1)
        }
      },
    },
    webServer: {
      register(route) {
        state.routes.push(route)
        return () => {}
      },
    },
  }
}

/**
 * 起一个真实宿主（真实临时 statePath），返回一个 fetch 实现。
 * requests 记录浏览器半侧发出的每一次请求，方便断言「界面到底提交了什么」。
 */
export function startHost(t, options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'persona-composer-client-'))
  const statePath = path.join(dir, 'store.json')
  if (options.store) writeFileSync(statePath, typeof options.store === 'string' ? options.store : JSON.stringify(options.store))
  const sessions = new Map()
  sessions.set('s-live', { header: { id: 's-live', title: '在聊的会话', cwd: 'C:\\work\\proj', agentPreset: 'p-alpha' } })
  for (const extra of options.extraSessions ?? []) sessions.set(extra.header.id, extra)
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: {
      list: async () => options.presets ?? [{ id: 'p-alpha', name: 'Alpha', description: '测试预设' }],
      presetForSession: (session) => (session && session.header && session.header.agentPreset) || null,
    },
    workspaceRegistry: { archivedSessionIds: options.archived ?? [], list: async () => [] },
  }
  const ctx = makeCtx(services)
  applyHost(ctx, { statePath })
  if (ctx.state.routes.length !== 1) throw new Error('宿主应只注册一条 /api/persona-composer 路由')
  const route = ctx.state.routes[0]
  const requests = []

  async function dispatch(url, init = {}) {
    const target = new URL(url, 'http://' + HOST)
    const method = String(init.method || 'GET').toUpperCase()
    const body = init.body === undefined || init.body === null ? undefined : String(init.body)
    requests.push({
      method,
      url: target.pathname + target.search,
      path: target.pathname,
      body: body === undefined ? undefined : JSON.parse(body),
    })
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body, 'utf8')])
    req.method = method
    req.url = target.pathname + target.search
    req.headers = { host: target.host, ...(init.headers || {}) }
    let status = 0
    let payload = ''
    const res = {
      writeHead(code) { status = code },
      end(bytes) {
        payload = bytes === undefined ? '' : Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes)
      },
    }
    await route.handler(req, res)
    return { ok: status >= 200 && status < 300, status, text: async () => payload }
  }

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, statePath, requests, fetch: (url, init) => dispatch(url, init), ctx, sessions, services }
}

/** 安装一个全局 fetch，测试结束后恢复。 */
export function installFetch(t, impl) {
  const previous = globalThis.fetch
  globalThis.fetch = impl
  t.after(() => { globalThis.fetch = previous })
}

export async function settle(ms = 30) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
}

/** 在 act 里执行一段交互并等异步刷新（POST → GET /state → 预览…）落定。 */
export async function interact(fn, ms = 30) {
  await act(async () => {
    await fn()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

export async function mount(t, element) {
  let renderer
  await act(async () => { renderer = TestRenderer.create(element) })
  await settle()
  t.after(() => { act(() => { renderer.unmount() }) })
  return renderer
}

export function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.children) return node.children.map(textOf).join('')
  return ''
}

/** 所有宿主元素里，文本完全等于 text 的那些。 */
export function allByText(root, text, type) {
  return root.findAll((node) => typeof node.type === 'string' && (type === undefined || node.type === type) && textOf(node) === text)
}

export function oneByText(root, text, type) {
  const found = allByText(root, text, type)
  if (found.length !== 1) {
    throw new Error('期望恰好一个' + (type || '元素') + '文本为「' + text + '」，实际 ' + found.length + ' 个：' + found.map((n) => n.type + '.' + n.props.className).join(', '))
  }
  return found[0]
}

export function clickableByText(root, text) {
  const buttons = allByText(root, text, 'button')
  if (buttons.length !== 1) {
    throw new Error('期望恰好一个按钮文本为「' + text + '」，实际 ' + buttons.length + ' 个')
  }
  return buttons[0]
}

export function byLabel(root, label) {
  const found = root.findAll((node) => typeof node.type === 'string' && node.props['aria-label'] === label)
  if (found.length !== 1) {
    throw new Error('期望恰好一个 aria-label 为「' + label + '」的元素，实际 ' + found.length + ' 个')
  }
  return found[0]
}

export function allByLabel(root, label) {
  return root.findAll((node) => typeof node.type === 'string' && node.props['aria-label'] === label)
}

export function byClass(root, className) {
  return root.findAll((node) => typeof node.type === 'string' && typeof node.props.className === 'string' && node.props.className.split(/\s+/).indexOf(className) !== -1)
}

export async function press(node) {
  if (!node || typeof node.props.onClick !== 'function') throw new Error('这个元素没有 onClick：' + (node && node.type))
  await interact(() => node.props.onClick({ preventDefault() {} }))
}

export async function change(node, value) {
  if (!node || typeof node.props.onChange !== 'function') throw new Error('这个元素没有 onChange：' + (node && node.type))
  await interact(() => node.props.onChange({ target: { value } }))
}

export async function check(node, checked) {
  if (!node || typeof node.props.onChange !== 'function') throw new Error('这个元素没有 onChange：' + (node && node.type))
  await interact(() => node.props.onChange({ target: { checked } }))
}

export function findAllButtons(root, text) {
  return allByText(root, text, 'button')
}

/** 等测试里某次真实 POST 落盘：直接读 statePath。 */
export function readStore(fs, statePath) {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'))
}

export function makeT(mod, translate) {
  return mod.__test.makeT(translate)
}

export function zhT(mod) {
  return mod.__test.makeT((key) => mod.__test.DICT.zh[key])
}
