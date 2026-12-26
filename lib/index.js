/**
 * dsh-persona-composer — host half.
 *
 * Responsibilities:
 *   1. Register a dynamic system-prompt context (`persona-composer:persona`) whose
 *      text is recomputed on every assembly for the session, workspace and agent
 *      preset that are about to run. The composed text is stable for unchanged
 *      inputs, so DSH only appends a new runtime-context message when something
 *      actually changed.
 *   2. Persist the persona store (blocks, clauses, modes, preset pins, global /
 *      project / session scopes, soft switch) in `<DSH_HOME>/persona-composer/store.json`.
 *   3. Expose a same-origin JSON API under `/api/persona-composer` for the client
 *      half, and keep session scopes in sync with the workspace archive set.
 *
 * Only node: built-ins and the pure ./model.js module are imported here.
 */
import { mkdirSync, promises as fsp, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'

import {
  MAX_STORE_BYTES,
  PersonaError,
  SOFT_TEXT,
  STORE_VERSION,
  clearScope,
  composePersona,
  createDefaultStore,
  deleteBlock,
  deleteMode,
  exportPersonaMarkdown,
  extractConductSummary,
  importPersonaMarkdown,
  isObject,
  normalizePathKey,
  normalizeReminder,
  normalizeStore,
  pruneArchivedSessions,
  removeSessionScope,
  renderReminderMessage,
  resetBuiltinMode,
  resolveScopeTarget,
  saveBlock,
  saveMode,
  savePreset,
  saveScope,
  setReminder,
  setSoft,
} from './model.js'

export const name = 'persona-composer'

/** systemPrompt is required for injection, webServer for the settings API. */
export const inject = ['systemPrompt', 'webServer']

export const API_PREFIX = '/api/persona-composer'
export const CONTEXT_NAME = 'persona-composer:persona'
/** Placed after host facts (<= 220) and before tool / memory blocks. */
export const CONTEXT_ORDER = 260
/** Source kind stamped on every task-midway reminder this host injects. */
export const REMINDER_SOURCE_KIND = 'persona-reminder'
const MAX_BODY_BYTES = MAX_STORE_BYTES + 64 * 1024
const REMINDER_REASON_LABELS = Object.freeze({
  every: '工具间隔',
  pressure: '上下文压力',
  repeat: '重复调用',
  error: '工具报错',
})
const COMPACTION_EVENT_TYPES = new Set(['compaction/summary', 'compaction/prune', 'compaction/end'])

function isObjectValue(value) {
  return isObject(value)
}

/** Stable JSON value: object keys sorted at every depth so equal arguments match. */
function canonicalJsonValue(value) {
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonicalJsonValue(item)))
  if (isObjectValue(value)) {
    const sorted = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      sorted[key] = canonicalJsonValue(value[key])
    }
    return sorted
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  return value
}

function canonicalToolKey(name, args) {
  let serialized
  try {
    serialized = JSON.stringify(canonicalJsonValue(args))
  } catch {
    serialized = String(args)
  }
  return String(name || '') + '\u0000' + (serialized === undefined ? 'null' : serialized)
}

function dshHome() {
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return fromEnv || path.join(homedir(), '.dsh')
}

function serializeStore(store) {
  return JSON.stringify(store, null, 2) + '\n'
}

function logWarn(message, error) {
  const detail = error instanceof Error ? error.message : error === undefined ? '' : String(error)
  console.warn('[persona-composer] ' + message + (detail ? '：' + detail : ''))
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, body) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    'cache-control': 'no-store',
  })
  res.end(bytes)
}

function isLoopbackName(value) {
  const name = String(value || '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')
  return name === 'localhost' || name === '127.0.0.1' || name === '::1'
}

/**
 * A DNS-rebinding page keeps the attacker domain in the browser's Host header
 * even after it resolves to 127.0.0.1. Only accept loopback Host headers so
 * `Origin.host === Host` cannot be satisfied by two attacker-controlled values.
 */
function isLoopbackHostHeader(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw || /\s/.test(raw)) return false
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end === -1) return false
    const name = raw.slice(1, end)
    const rest = raw.slice(end + 1)
    if (rest && !/^:\d{1,5}$/.test(rest)) return false
    if (rest && Number(rest.slice(1)) > 65535) return false
    return name === '::1'
  }
  const match = raw.match(/^([^:]+)(?::(\d{1,5}))?$/)
  if (!match) return false
  if (match[2] !== undefined && Number(match[2]) > 65535) return false
  return isLoopbackName(match[1])
}

function sameOrigin(req) {
  const headers = req && req.headers ? req.headers : {}
  const site = String(headers['sec-fetch-site'] || '').toLowerCase()
  if (site === 'cross-site' || site === 'same-site') return false
  const host = typeof headers.host === 'string' ? headers.host.trim() : ''
  // Browsers always send Host. Missing Host only happens on non-browser
  // HTTP/1.0 / raw script clients, which still must pass Origin checks below.
  if (host && !isLoopbackHostHeader(host)) return false
  const origin = headers.origin
  if (!origin) return true
  try {
    const parsed = new URL(String(origin))
    if (!isLoopbackName(parsed.hostname)) return false
    if (host) return parsed.host.toLowerCase() === host.toLowerCase()
    return true
  } catch {
    return false
  }
}

function isJsonRequest(req) {
  const headers = req && req.headers ? req.headers : {}
  return String(headers['content-type'] || '').toLowerCase().trim().startsWith('application/json')
}

function readBody(req, maxBytes) {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    let size = 0
    const chunks = []
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      fn(value)
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      size += buf.length
      if (size > maxBytes) {
        finish(reject, new PersonaError('请求体过大。', 413))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (settled) return
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return finish(resolvePromise, {})
      try {
        const parsed = JSON.parse(text)
        if (!isObjectValue(parsed)) return finish(reject, new PersonaError('请求体必须是 JSON 对象。', 400))
        finish(resolvePromise, parsed)
      } catch {
        finish(reject, new PersonaError('请求体不是合法的 JSON。', 400))
      }
    })
    req.on('error', (error) => finish(reject, error instanceof Error ? error : new PersonaError('读取请求体失败。', 400)))
  })
}

function queryOf(req) {
  try {
    return new URL(String((req && req.url) || '/'), 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

/* ------------------------------------------------------------------ */
/* Session / preset helpers                                            */
/* ------------------------------------------------------------------ */

function headerOf(session) {
  return session && isObject(session.header) ? session.header : {}
}

/** Subagent sessions are never individually configurable. */
function isSubagentHeader(header) {
  if (!isObject(header)) return false
  if (header.origin === 'subagent') return true
  if (header.parentSession !== undefined && header.parentSession !== null) return true
  return Number(header.delegationDepth || 0) > 0
}

function sessionIdOf(session) {
  const header = headerOf(session)
  const id = header.id !== undefined ? header.id : session && session.id
  return typeof id === 'string' ? id : id !== undefined && id !== null ? String(id) : ''
}

function extractArchivedId(args) {
  for (const arg of args) {
    if (typeof arg === 'string' && arg) return arg
    if (Array.isArray(arg)) {
      const nested = extractArchivedId(arg)
      if (nested) return nested
      continue
    }
    if (isObject(arg)) {
      const candidate = arg.sessionId ?? arg.id ?? (isObject(arg.payload) ? arg.payload.sessionId : undefined)
      if (typeof candidate === 'string' && candidate) return candidate
    }
  }
  return ''
}

/* ------------------------------------------------------------------ */
/* Host                                                                */
/* ------------------------------------------------------------------ */

class PersonaHost {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = isObject(config) ? config : {}
    this.file = typeof this.config.statePath === 'string' && this.config.statePath.trim()
      ? path.resolve(this.config.statePath.trim())
      : path.join(dshHome(), 'persona-composer', 'store.json')
    this.queue = Promise.resolve()
    this.store = this.load()
    /** Per-agent reminder counters; WeakMap so ended agents are collectible. */
    this.agentStates = new WeakMap()
    /** Per-session set of agent counters, used to reset on compaction events. */
    this.sessionStates = new WeakMap()
  }

  /* ----- storage ----- */

  load() {
    let raw
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return createDefaultStore()
      logWarn('读取人格配置失败，本次使用默认配置', error)
      return createDefaultStore()
    }
    try {
      const parsed = JSON.parse(raw)
      if (!isObjectValue(parsed) || parsed.version !== STORE_VERSION) {
        // Unknown / future versions are still passed through normalization so
        // that every recognizable field survives.
        if (!isObjectValue(parsed)) throw new Error('根节点不是对象')
      }
      return normalizeStore(parsed)
    } catch (error) {
      logWarn('人格配置文件已损坏，已保留损坏副本并回退默认配置', error)
      try {
        renameSync(this.file, this.file + '.corrupt-' + Date.now())
      } catch {
        /* keep the original file; the in-memory store is still usable */
      }
      return createDefaultStore()
    }
  }

  /** Write a store snapshot without touching in-memory state. */
  writeSync(store) {
    const text = serializeStore(store)
    if (Buffer.byteLength(text, 'utf8') > MAX_STORE_BYTES) {
      throw new PersonaError('人格配置数据超过大小上限（' + MAX_STORE_BYTES + ' 字节），未能保存。', 413)
    }
    mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp-' + process.pid + '-' + Date.now()
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, this.file)
  }

  async writeStore(store) {
    const text = serializeStore(store)
    if (Buffer.byteLength(text, 'utf8') > MAX_STORE_BYTES) {
      throw new PersonaError('人格配置数据超过大小上限（' + MAX_STORE_BYTES + ' 字节），未能保存。', 413)
    }
    await fsp.mkdir(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6)
    await fsp.writeFile(tmp, text, 'utf8')
    await fsp.rename(tmp, this.file)
  }

  /** Serialize mutations: compute → persist → publish in memory. */
  enqueue(task) {
    const run = this.queue.then(task, task)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  mutate(compute) {
    return this.enqueue(async () => {
      const current = this.store
      const result = compute(current)
      if (!isObjectValue(result) || !isObjectValue(result.store)) {
        throw new PersonaError('内部错误：配置操作没有返回有效结果。', 500)
      }
      if (result.store !== current) {
        await this.writeStore(result.store)
        this.store = result.store
        try {
          if (typeof this.ctx.emit === 'function') this.ctx.emit('persona-composer/changed', { source: 'host' })
        } catch {
          /* observers must never break a save */
        }
      }
      return result
    })
  }

  /* ----- services ----- */

  safeGet(serviceName) {
    try {
      if (typeof this.ctx.get === 'function') return this.ctx.get(serviceName)
    } catch {
      /* service unavailable in this scope */
    }
    return undefined
  }

  archivedIds() {
    try {
      const registry = this.safeGet('workspaceRegistry')
      const ids = registry ? registry.archivedSessionIds : undefined
      return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
    } catch {
      return []
    }
  }

  liveSessions() {
    const sessions = this.safeGet('sessions')
    if (!sessions || typeof sessions.list !== 'function') return null
    try {
      const list = sessions.list()
      return Array.isArray(list) ? list : []
    } catch {
      return null
    }
  }

  /**
   * Session scope key for composition. Normal sessions use their own id;
   * subagents are not individually configurable and follow their live root
   * session's private scope (walking parentSession upward, bounded).
   */
  effectiveSessionId(session) {
    const sessions = this.safeGet('sessions')
    let current = session
    for (let depth = 0; depth < 16 && current; depth += 1) {
      const header = headerOf(current)
      if (!isSubagentHeader(header)) return sessionIdOf(current)
      const parentId = header.parentSession
      if (typeof parentId !== 'string' || !parentId) return ''
      if (!sessions || typeof sessions.get !== 'function') return ''
      let parent
      try {
        parent = sessions.get(parentId)
      } catch {
        parent = undefined
      }
      if (!parent) return ''
      current = parent
    }
    return ''
  }

  /** Recorded preset id of a session (projection first, header fallback). */
  presetOfSession(session) {
    const header = headerOf(session)
    try {
      const registry = this.safeGet('agentPresets')
      if (registry && typeof registry.presetForSession === 'function') {
        const id = registry.presetForSession(session)
        if (typeof id === 'string' && id) return id
      }
    } catch {
      /* projection may be unavailable for synthetic sessions */
    }
    if (typeof header.agentPreset === 'string' && header.agentPreset) return header.agentPreset
    return null
  }

  /** Preset an assembly is actually running under, for injection and previews. */
  presetOfContext(context) {
    const session = context && (context.session ?? (context.agent && context.agent.session))
    const agent = context && context.agent
    try {
      const registry = this.safeGet('agentPresets')
      if (registry && typeof registry.composedPreset === 'function' && agent && agent.ctx) {
        const id = registry.composedPreset(agent.ctx)
        if (typeof id === 'string' && id) return id
      }
    } catch {
      /* fall through */
    }
    if (session) {
      const fromSession = this.presetOfSession(session)
      if (fromSession) return fromSession
    }
    if (context && typeof context.presetId === 'string' && context.presetId) return context.presetId
    return null
  }

  describeSession(session) {
    const header = headerOf(session)
    return {
      id: sessionIdOf(session),
      title: typeof header.title === 'string' ? header.title : (typeof session.title === 'string' ? session.title : ''),
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      presetId: this.presetOfSession(session),
    }
  }

  async listPresets() {
    const rows = []
    const seen = new Set()
    try {
      const registry = this.safeGet('agentPresets')
      if (registry && typeof registry.list === 'function') {
        const listed = await registry.list()
        for (const item of Array.isArray(listed) ? listed : []) {
          const id = typeof item === 'string' ? item : item && item.id
          if (typeof id !== 'string' || !id || seen.has(id)) continue
          seen.add(id)
          const record = isObject(item) ? item : {}
          rows.push({
            id,
            name: typeof record.name === 'string' && record.name ? record.name : id,
            description: typeof record.description === 'string' ? record.description : '',
          })
        }
      }
    } catch (error) {
      logWarn('读取 Agent 预设列表失败', error)
    }
    for (const id of Object.keys(this.store.presets)) {
      if (seen.has(id)) continue
      seen.add(id)
      rows.push({ id, name: id, description: '' })
    }
    return rows
  }

  /* ----- composition (sync, must be fast and never throw) ----- */

  render(context) {
    try {
      const session = context && (context.session ?? (context.agent && context.agent.session))
      const header = headerOf(session)
      let cwd = context && typeof context.cwd === 'string' ? context.cwd : ''
      if (typeof header.cwd === 'string' && header.cwd) cwd = header.cwd
      const sessionId = session ? this.effectiveSessionId(session) : ''
      const presetId = this.presetOfContext(context) || ''
      const composed = composePersona(this.store, { sessionId, cwd, presetId })
      return composed.text
    } catch (error) {
      // A broken configuration must never take a model step down with it.
      logWarn('组合人格提示词失败，本次不注入', error)
      return ''
    }
  }

  /* ----- session scope guards ----- */

  assertConfigurableSession(sessionId) {
    if (this.archivedIds().includes(sessionId)) {
      throw new PersonaError('已归档的会话不能单独配置人格。', 409)
    }
    const sessions = this.safeGet('sessions')
    if (!sessions || typeof sessions.get !== 'function') return
    let session
    try {
      session = sessions.get(sessionId)
    } catch {
      session = undefined
    }
    if (!session) throw new PersonaError('只能给仍然存活的会话单独配置；这个会话不存在或已经结束。', 404)
    if (isSubagentHeader(headerOf(session))) {
      throw new PersonaError('子代理会话不能单独配置，请配置它所属的会话、项目或全局。', 400)
    }
  }

  /* ----- startup / archive sync ----- */

  init() {
    const archived = this.archivedIds()
    if (archived.length) this.pruneSync(archived)
    if (typeof this.ctx.on === 'function') {
      this.ctx.on('workspace/session-archived', (...args) => {
        const id = extractArchivedId(args)
        if (!id) return
        Promise.resolve()
          .then(() => this.enqueue(async () => {
            const result = pruneArchivedSessions(this.store, [id])
            if (!result.removed.length || result.store === this.store) return
            await this.writeStore(result.store)
            this.store = result.store
          }))
          .catch((error) => {
            // Persisting failed: still drop the private scope from memory so the
            // archived conversation cannot receive it.
            const result = pruneArchivedSessions(this.store, [id])
            if (result.removed.length) this.store = result.store
            logWarn('归档后清理会话人格配置时写入失败', error)
          })
      })
    }
  }

  pruneSync(archivedIds) {
    const result = pruneArchivedSessions(this.store, archivedIds)
    if (!result.removed.length || result.store === this.store) return
    this.store = result.store
    try {
      this.writeSync(result.store)
    } catch (error) {
      logWarn('启动时清理已归档会话的人格配置，写入失败', error)
    }
  }

  /* ----- state / preview ----- */

  async resolveQuery(query) {
    const sessionIdQuery = query.get('session') ?? query.get('sessionId') ?? ''
    const presetQuery = query.get('preset') ?? query.get('presetId') ?? ''
    let cwd = query.get('cwd') ?? query.get('path') ?? ''
    let presetId = presetQuery
    if (sessionIdQuery) {
      const sessions = this.safeGet('sessions')
      let session
      if (sessions && typeof sessions.get === 'function') {
        try {
          session = sessions.get(sessionIdQuery)
        } catch {
          session = undefined
        }
      }
      if (session) {
        const header = headerOf(session)
        if (!cwd && typeof header.cwd === 'string') cwd = header.cwd
        if (!presetId) presetId = this.presetOfSession(session) ?? ''
      }
    }
    return { sessionId: sessionIdQuery, cwd, presetId }
  }

  async preview(query) {
    const { sessionId, cwd, presetId } = await this.resolveQuery(query)
    return composePersona(this.store, { sessionId, cwd, presetId })
  }

  /** Pure read: the effective persona as a complete Markdown document, never persisted. */
  async exportMarkdown(query) {
    const { sessionId, cwd, presetId } = await this.resolveQuery(query)
    const markdown = exportPersonaMarkdown(this.store, { sessionId, cwd, presetId })
    return { markdown, filename: 'persona.md', chars: markdown.length }
  }

  async state(query) {
    const sessions = this.safeGet('sessions')
    const archived = this.archivedIds()
    const archivedSet = new Set(archived)
    const live = []
    if (sessions && typeof sessions.list === 'function') {
      try {
        for (const session of sessions.list() ?? []) {
          const header = headerOf(session)
          const id = sessionIdOf(session)
          if (!id || isSubagentHeader(header) || archivedSet.has(id)) continue
          live.push(this.describeSession(session))
        }
      } catch (error) {
        logWarn('读取存活会话列表失败', error)
      }
    }
    const presets = await this.listPresets()
    const projects = new Map()
    const addProject = (cwd) => {
      if (typeof cwd !== 'string' || !cwd.trim()) return
      const key = normalizePathKey(cwd)
      if (key && !projects.has(key)) projects.set(key, { key, cwd: cwd.trim() })
    }
    for (const scope of Object.values(this.store.projects)) addProject(scope.cwd)
    for (const session of live) addProject(session.cwd)
    try {
      const registry = this.safeGet('workspaceRegistry')
      if (registry && typeof registry.list === 'function') {
        for (const workspace of await registry.list() ?? []) {
          if (workspace && typeof workspace.path === 'string') addProject(workspace.path)
        }
      }
    } catch {
      /* optional enrichment */
    }
    const liveIds = new Set(live.map((session) => session.id))
    const orphanSessionIds = Object.keys(this.store.sessions).filter((id) => !liveIds.has(id) && !archivedSet.has(id))
    const { sessionId, cwd, presetId } = await this.resolveQuery(query)
    const wantsPreview = Boolean(sessionId || cwd || presetId)
    const preview = wantsPreview ? composePersona(this.store, { sessionId, cwd, presetId }) : null
    return {
      store: this.store,
      meta: {
        sessions: live,
        presets,
        projects: [...projects.values()],
        archivedSessionIds: archived,
        orphanSessionIds,
        softText: SOFT_TEXT,
        reminder: this.store.reminder,
        version: STORE_VERSION,
      },
      preview,
    }
  }

  /* ----- task-midway reminder (执守回铃) ----- */

  reminderConfig() {
    return normalizeReminder(this.store && this.store.reminder)
  }

  reminderState(agent, session) {
    let state = this.agentStates.get(agent)
    if (!state) {
      state = { count: 0, lastKey: null, repeat: 0, errorStreak: 0, pressureTurn: undefined }
      this.agentStates.set(agent, state)
    }
    if (session && typeof session === 'object') {
      let set = this.sessionStates.get(session)
      if (!set) {
        set = new Set()
        this.sessionStates.set(session, set)
      }
      set.add(state)
    }
    return state
  }

  resetReminderCounters(state, resetPressure) {
    state.count = 0
    state.lastKey = null
    state.repeat = 0
    state.errorStreak = 0
    if (resetPressure) state.pressureTurn = undefined
  }

  /** A reminder was actually emitted: restart the tool-interval and repeat chains. */
  noteReminderSent(state) {
    state.count = 0
    state.lastKey = null
    state.repeat = 0
  }

  eligibleReminderSession(session) {
    if (!session || typeof session !== 'object') return null
    if (isSubagentHeader(headerOf(session))) return null
    return session
  }

  reminderDigest(session) {
    const header = headerOf(session)
    return extractConductSummary(this.store, {
      sessionId: sessionIdOf(session),
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      presetId: this.presetOfSession(session) || '',
    })
  }

  buildReminderMessage(digest, reason) {
    if (!digest || !digest.hasRules || !digest.text) return null
    const frame = renderReminderMessage(digest, reason)
    if (!frame) return null
    const label = REMINDER_REASON_LABELS[reason] || '守则'
    return {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: frame }],
      source: { kind: REMINDER_SOURCE_KIND, form: 'notice', summary: '任务途中回铃：' + label },
    }
  }

  contextPressureOf(session) {
    const meter = this.safeGet('tokenMeter')
    if (!meter || typeof meter.contextPressure !== 'function') return null
    let reading
    try {
      reading = meter.contextPressure(session)
    } catch {
      return null
    }
    if (!isObjectValue(reading)) return null
    const tokens = reading.pressureTokens
    const window = reading.contextWindow
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return null
    if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) return null
    return { pressureTokens: tokens, contextWindow: window }
  }

  /**
   * Observe one model-direct tool result and decide whether it earns a
   * reminder. Nested executions (`exec.parent !== undefined`), subagent
   * sessions, disabled reminders and personas without conduct rules are
   * skipped without touching the counters.
   */
  observeToolCall(exec, result) {
    try {
      if (!isObjectValue(exec)) return null
      const agent = exec.agent
      if (!agent || exec.parent !== undefined) return null
      const cfg = this.reminderConfig()
      if (!cfg.enabled) return null
      const session = this.eligibleReminderSession(agent.session)
      if (!session) return null
      const digest = this.reminderDigest(session)
      if (!digest || !digest.hasRules || !digest.text) return null
      const state = this.reminderState(agent, session)
      state.count += 1
      const key = canonicalToolKey(exec.name, exec.arguments)
      if (key === state.lastKey) state.repeat += 1
      else {
        state.lastKey = key
        state.repeat = 1
      }
      const isError = Boolean(result && result.isError === true)
      if (isError) state.errorStreak += 1
      else state.errorStreak = 0
      let reason = null
      if (isError && cfg.onError && state.errorStreak === 1) reason = 'error'
      if (!reason && cfg.onRepeat && state.repeat >= 2) reason = 'repeat'
      if (!reason && state.count >= cfg.every) reason = 'every'
      if (!reason) return null
      const message = this.buildReminderMessage(digest, reason)
      if (!message) return null
      this.noteReminderSent(state)
      return message
    } catch (error) {
      logWarn('计算回铃摘要失败，本次跳过', error)
      return null
    }
  }

  async onPostToolExecute(exec, result, next) {
    const reminder = this.observeToolCall(exec, result)
    const downstream = await next()
    if (!reminder) return downstream
    const existing = isObjectValue(downstream) && Array.isArray(downstream.additionalContexts) ? downstream.additionalContexts : []
    return { ...downstream, additionalContexts: [reminder, ...existing] }
  }

  async onPreStep(payload, next) {
    const decision = await next()
    try {
      if (!isObjectValue(decision) || decision.kind !== 'enter') return decision
      const agent = payload && payload.agent
      const signal = payload && payload.signal
      if (!agent || (signal && signal.aborted)) return decision
      const session = this.eligibleReminderSession(agent.session)
      if (!session) return decision
      const cfg = this.reminderConfig()
      const state = this.reminderState(agent, session)
      const claimed = Array.isArray(payload.messages) ? payload.messages : []
      const entered = Array.isArray(decision.messages) ? decision.messages : []
      const incoming = claimed.concat(entered)
      // Real user input (new turn or steering) restarts every counter. Our own
      // reminder messages carry kind 'persona-reminder' and never count here.
      const hasUserMessage = incoming.some((message) => message && message.source && message.source.kind === 'user')
      if (hasUserMessage) this.resetReminderCounters(state, true)
      if (!cfg.enabled) return decision
      const alreadyOwn = incoming.some((message) => message && message.source && message.source.kind === REMINDER_SOURCE_KIND)
      if (alreadyOwn) return decision
      const turn = payload.turn
      if (turn !== undefined && state.pressureTurn === turn) return decision
      const reading = this.contextPressureOf(session)
      if (!reading) return decision
      if (reading.pressureTokens / reading.contextWindow < cfg.pressure) return decision
      const digest = this.reminderDigest(session)
      if (!digest || !digest.hasRules || !digest.text) return decision
      const reminder = this.buildReminderMessage(digest, 'pressure')
      if (!reminder) return decision
      state.pressureTurn = turn
      this.noteReminderSent(state)
      return { ...decision, messages: entered.concat(reminder) }
    } catch (error) {
      logWarn('检查上下文压力回铃失败，本次跳过', error)
      return decision
    }
  }

  onSessionEvent(session, event) {
    try {
      const type = event && event.type
      if (!COMPACTION_EVENT_TYPES.has(type)) return
      const states = session && typeof session === 'object' ? this.sessionStates.get(session) : undefined
      if (!states) return
      for (const state of states) this.resetReminderCounters(state, false)
    } catch (error) {
      logWarn('压缩后重置回铃计数失败', error)
    }
  }

  attach() {
    if (typeof this.ctx.on !== 'function') return
    this.ctx.on('tools/post-execute', (exec, result, next) => this.onPostToolExecute(exec, result, next))
    this.ctx.on('agent/pre-step', (payload, next) => this.onPreStep(payload, next), { prepend: true })
    this.ctx.on('session/event', (session, event) => this.onSessionEvent(session, event))
  }

  /* ----- actions ----- */

  /**
   * A delete can leave scopes or preset pins pointing at a mode that no longer
   * exists (the pure model keeps such ids until normalization). This host
   * repairs those dangling references to the documented "no mode selected"
   * state, keeping the rest of the scope (added/removed/clausesOff/merge).
   */
  repairDanglingModes(store) {
    const live = new Set(store.modes.map((mode) => mode.id))
    const dangling = (id) => typeof id === 'string' && id && !live.has(id)
    let changed = false
    const fixScope = (scope) => {
      if (!isObjectValue(scope)) return
      if (dangling(scope.modeId)) {
        scope.modeId = null
        scope.added = []
        scope.removed = []
        changed = true
      }
    }
    fixScope(store.global)
    for (const scope of Object.values(store.projects)) fixScope(scope)
    for (const scope of Object.values(store.sessions)) fixScope(scope)
    for (const [presetId, preset] of Object.entries(store.presets)) {
      if (isObjectValue(preset) && dangling(preset.modeId)) {
        delete store.presets[presetId]
        changed = true
      }
    }
    return changed
  }

  async action(body) {
    if (!isObjectValue(body)) throw new PersonaError('请求体必须是 JSON 对象。', 400)
    const type = typeof body.action === 'string' ? body.action.trim() : ''
    if (!type) throw new PersonaError('缺少 action。', 400)
    switch (type) {
      case 'saveBlock': {
        const input = isObjectValue(body.input) ? body.input : isObjectValue(body.block) ? body.block : isObjectValue(body.value) ? body.value : body
        return this.mutate((store) => saveBlock(store, input))
      }
      case 'deleteBlock':
        return this.mutate((store) => deleteBlock(store, body.id ?? body.blockId))
      case 'saveMode': {
        const input = isObjectValue(body.input) ? body.input : isObjectValue(body.mode) ? body.mode : isObjectValue(body.value) ? body.value : body
        return this.mutate((store) => saveMode(store, input))
      }
      case 'deleteMode':
        return this.mutate((store) => {
          const result = deleteMode(store, body.id ?? body.modeId)
          this.repairDanglingModes(result.store)
          return result
        })
      case 'resetBuiltinMode':
        return this.mutate((store) => resetBuiltinMode(store, body.id ?? body.modeId))
      case 'saveScope': {
        const target = isObjectValue(body.target)
          ? body.target
          : { kind: body.kind, cwd: body.cwd ?? body.path, key: body.key, sessionId: body.sessionId ?? body.session }
        const resolved = resolveScopeTarget(target)
        if (resolved.kind === 'session') this.assertConfigurableSession(resolved.sessionId)
        const scopeInput = isObjectValue(body.scope)
          ? body.scope
          : isObjectValue(body.value)
            ? body.value
            : isObjectValue(body.input)
              ? body.input
              : { modeId: body.modeId, added: body.added, removed: body.removed, clausesOff: body.clausesOff, merge: body.merge }
        return this.mutate((store) => saveScope(store, target, scopeInput))
      }
      case 'clearScope': {
        const target = isObjectValue(body.target)
          ? body.target
          : { kind: body.kind, cwd: body.cwd ?? body.path, key: body.key, sessionId: body.sessionId ?? body.session }
        return this.mutate((store) => clearScope(store, target))
      }
      case 'savePreset': {
        const presetId = body.presetId ?? body.preset ?? body.agentPreset ?? body.id
        const modeId = body.modeId !== undefined ? body.modeId : body.mode !== undefined ? body.mode : null
        return this.mutate((store) => savePreset(store, presetId, modeId))
      }
      case 'setSoft': {
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : body.value
        return this.mutate((store) => setSoft(store, enabled))
      }
      case 'setReminder': {
        // Accepts the patch as `input`, `reminder` or `value`; flat bodies
        // ({ action, enabled, every, ... }) are accepted too. Unknown keys are
        // rejected by the strict model validator.
        let input
        if (isObjectValue(body.input)) input = body.input
        else if (isObjectValue(body.reminder)) input = body.reminder
        else if (isObjectValue(body.value)) input = body.value
        else {
          input = {}
          for (const [key, value] of Object.entries(body)) if (key !== 'action') input[key] = value
        }
        return this.mutate((store) => setReminder(store, input))
      }
      case 'removeSession': {
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : body.id
        return this.mutate((store) => removeSessionScope(store, sessionId))
      }
      case 'importMarkdown': {
        // Accepts the raw Markdown as `markdown` or `text`; `replace: true` syncs
        // matching blocks instead of appending, `dryRun: true` only reports.
        // The global soft switch only opens with an explicit `applySoft: true`.
        // Optional session/preset/cwd fields mark blocks already active in that
        // scope so callers can warn before confirming the import.
        const markdown = typeof body.markdown === 'string' ? body.markdown : typeof body.text === 'string' ? body.text : ''
        const params = new URLSearchParams()
        for (const key of ['session', 'sessionId', 'preset', 'presetId', 'cwd', 'path']) {
          if (typeof body[key] === 'string' && body[key]) params.set(key, body[key])
        }
        const query = await this.resolveQuery(params)
        const result = importPersonaMarkdown(this.store, {
          markdown,
          replace: body.replace === true,
          applySoft: body.applySoft === true,
          query,
        })
        if (body.dryRun === true) return { store: this.store, report: result.report, dryRun: true }
        if (result.store === this.store) return { store: this.store, report: result.report }
        return this.enqueue(async () => {
          await this.writeStore(result.store)
          this.store = result.store
          try {
            if (typeof this.ctx.emit === 'function') this.ctx.emit('persona-composer/changed', { source: 'host' })
          } catch {
            /* observers must never break a save */
          }
          return { store: result.store, report: result.report }
        })
      }
      default:
        throw new PersonaError('不支持的操作：' + type, 400)
    }
  }

  /* ----- HTTP ----- */

  async handle(req, res) {
    try {
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '跨源请求已拒绝。' })
      const rawPath = String((req && req.url) || '/').split('?')[0]
      let route = rawPath
      if (route === API_PREFIX || route.startsWith(API_PREFIX + '/')) route = route.slice(API_PREFIX.length) || '/'
      if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1)
      const method = String((req && req.method) || 'GET').toUpperCase()

      if (route === '/state') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: '只支持 GET。' })
        const data = await this.state(queryOf(req))
        return sendJson(res, 200, { ok: true, data })
      }
      if (route === '/preview') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: '只支持 GET。' })
        const data = await this.preview(queryOf(req))
        return sendJson(res, 200, { ok: true, data })
      }
      if (route === '/export') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: '只支持 GET。' })
        const data = await this.exportMarkdown(queryOf(req))
        return sendJson(res, 200, { ok: true, data })
      }
      if (route === '/action') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: '只支持 POST。' })
        if (!isJsonRequest(req)) return sendJson(res, 415, { ok: false, error: '只接受 application/json 请求体。' })
        const body = await readBody(req, MAX_BODY_BYTES)
        const data = await this.action(body)
        return sendJson(res, 200, { ok: true, data })
      }
      return sendJson(res, 404, { ok: false, error: '接口不存在。' })
    } catch (error) {
      const status = error instanceof PersonaError && Number.isInteger(error.status) ? error.status : 500
      if (status >= 500 && !(error instanceof PersonaError)) logWarn('处理 API 请求失败', error)
      try {
        return sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
      } catch {
        try {
          res.end()
        } catch {
          /* socket already gone */
        }
      }
    }
  }
}

/**
 * Cordis entry point. Exported as a named function so Cordis treats `name`,
 * `inject` and `apply` as the plugin's static metadata (same shape as the
 * previously working dsh-agent-md host plugin).
 */
export function apply(ctx, config = {}) {
  const host = new PersonaHost(ctx, config)
  host.init()
  host.attach()

  const registerContext = () => ctx.systemPrompt.context({
    name: CONTEXT_NAME,
    order: CONTEXT_ORDER,
    // Some presets (e.g. the built-in `chat` preset) disable optional
    // runtime context via `includeRuntimeContext: false`, which suppresses
    // every entry that is not explicitly `required`.  The persona is the
    // whole point of this plugin, so keep it in those presets too.
    required: true,
    // User-authored clauses may contain `{{...}}`; never interpolate them.
    interpolate: false,
    text: (context) => host.render(context),
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      try {
        return registerContext()
      } catch (error) {
        if (error instanceof Error && error.message.includes('already registered')) {
          logWarn('人格提示词 context 已注册，跳过重复注册')
          return () => {}
        }
        throw error
      }
    }, 'dsh-persona-composer: persona context')
  } else {
    registerContext()
  }

  ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    // DSH >= 0.2.3 defaults omitted route auth to 'required'; declare it
    // explicitly so an auth provider (when installed) always guards the API.
    // Older webServer versions ignore unknown route fields.
    auth: 'required',
    handler: (req, res) => host.handle(req, res),
  })
}
