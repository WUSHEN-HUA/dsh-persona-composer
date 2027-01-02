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
 *   3. Serve the settings panel through DSH's shared Remote connection and keep
 *      session scopes in sync with the workspace archive set.
 */
import { mkdirSync, promises as fsp, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { REMOTE_NAMESPACE } from './typert.host.js'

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
  extractConductSummary,
  importPersonaMarkdown,
  isObject,
  moveClauses,
  normalizePathKey,
  normalizeStore,
  previewReminder,
  pruneArchivedSessions,
  removeSessionScope,
  renderReminderMessage,
  resetBuiltinMode,
  resolveReminder,
  resolveReminderRules,
  resolveScopeTarget,
  saveBlock,
  saveMode,
  savePreset,
  saveReminderScope,
  saveScope,
  setReminder,
  setSoft,
} from './model.js'

export const name = 'persona-composer'

/** The Host Gateway owns the shared transport and does not belong to this plugin. */
export const inject = ['systemPrompt']
export const CONTEXT_NAME = 'persona-composer:persona'
/** Placed after host facts (<= 220) and before tool / memory blocks. */
export const CONTEXT_ORDER = 260
/** Source kind stamped on every task-midway reminder this host injects. */
export const REMINDER_SOURCE_KIND = 'persona-reminder'
const MAX_ACTION_BYTES = MAX_STORE_BYTES + 64 * 1024
/** Newest sessions offered in the picker; the full count is reported separately. */
const MAX_SESSION_ROWS = 500
const REMINDER_REASON_LABELS = Object.freeze({
  every: '工具间隔',
  pressure: '上下文压力',
  repeat: '重复调用',
  error: '工具报错',
  loops: '多轮思考',
  mixed: '混合规则',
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

/**
 * `workspace/session-deleted` carries SessionDeletionRequest { sessionIds: SessionId[] }.
 * Official dispatch (dsh-v0.4.0-rc.2, packages/workspace/workspace/src/index.ts,
 * announceDeletion): `ctx.parallel('workspace/session-deleted', { sessionIds: gone })`.
 * `gone` is only the subset confirmed removed from persistence and the registry,
 * so surviving members must keep their scope. A deletion dispatches no
 * `workspace/session-archived`, which makes this the only cleanup entry point.
 */
function extractDeletedIds(args) {
  const ids = []
  for (const arg of args) {
    if (!isObject(arg) || !Array.isArray(arg.sessionIds)) continue
    for (const id of arg.sessionIds) {
      if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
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

  /** The live (in-memory) session object for an id, or undefined. */
  liveSessionOf(sessionId) {
    const sessions = this.safeGet('sessions')
    if (!sessions || typeof sessions.get !== 'function') return undefined
    try {
      return sessions.get(sessionId)
    } catch {
      return undefined
    }
  }

  /**
   * Header of a live session, or of a persisted one from the workspace
   * registry's header index. `sessions.list()` only holds sessions that were
   * entered into the store, so a persisted-but-not-open conversation is
   * invisible there — the registry index is what the DSH sidebar reads too.
   */
  sessionHeaderOf(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    const live = this.liveSessionOf(sessionId)
    if (live) return headerOf(live)
    try {
      const registry = this.safeGet('workspaceRegistry')
      const headers = registry ? registry.headers : undefined
      const header = headers && typeof headers.get === 'function' ? headers.get(sessionId) : undefined
      return isObjectValue(header) ? header : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Display title of a session. The durable header carries no title field —
   * titles live in the `title` projection, so read the live snapshot first and
   * fall back to the cached projection for persisted sessions.
   */
  sessionTitleOf(session, header) {
    if (session) {
      try {
        const titles = this.safeGet('sessionTitle')
        const snapshot = titles && typeof titles.get === 'function' ? titles.get(session) : undefined
        if (snapshot && typeof snapshot.title === 'string' && snapshot.title) return snapshot.title
      } catch {
        /* fall through to the cached projection */
      }
    }
    if (header) {
      try {
        const projections = this.safeGet('sessionProjections')
        if (projections && typeof projections.getProjectionsFromCache === 'function') {
          const snapshot = projections.getProjectionsFromCache(header, ['title'])
          const value = snapshot && snapshot.values ? snapshot.values.title : undefined
          if (typeof value === 'string' && value) return value
        }
      } catch {
        /* an unreadable projection just means "no title" */
      }
    }
    return ''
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

  /**
   * Every configurable session: live ones plus persisted ones the DSH sidebar
   * shows, minus archived conversations and subagents. The official
   * `sessionController.list()` is preferred because it already carries titles
   * and activity order; without it we fall back to the live store alone.
   *
   * Sessions that never started a turn (`blank`) are counted but not offered:
   * they are created-then-abandoned shells with no prompt to attach a persona
   * scope to, and they drown the real conversations in the picker.
   */
  async listConfigurableSessions() {
    const archivedSet = new Set(this.archivedIds())
    const rows = []
    const seen = new Set()
    const push = (id, header, session, title, updatedAt, raw) => {
      if (typeof id !== 'string' || !id || seen.has(id) || archivedSet.has(id)) return
      const resolved = header || (session ? headerOf(session) : undefined)
      if (resolved && isSubagentHeader(resolved)) return
      seen.add(id)
      rows.push({
        id,
        title: title || this.sessionTitleOf(session, resolved),
        cwd: resolved && typeof resolved.cwd === 'string' ? resolved.cwd : '',
        presetId: session ? this.presetOfSession(session) : (resolved && typeof resolved.agentPreset === 'string' && resolved.agentPreset ? resolved.agentPreset : null),
        live: Boolean(session),
        // Live sessions always have a started turn; only persisted rows can be blank.
        blank: session ? false : Boolean(raw && raw.blank === true),
        updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt)
          ? updatedAt
          : (resolved && typeof resolved.createdAt === 'number' ? resolved.createdAt : 0),
      })
    }

    const controller = this.safeGet('sessionController')
    if (controller && typeof controller.list === 'function') {
      try {
        const result = await controller.list()
        const items = result && Array.isArray(result.items) ? result.items : []
        for (const item of items) {
          if (!isObjectValue(item)) continue
          const id = typeof item.sessionId === 'string' ? item.sessionId : ''
          const session = this.liveSessionOf(id)
          const header = this.sessionHeaderOf(id) || (isObjectValue(item) ? {
            id,
            cwd: item.cwd,
            origin: item.origin,
            parentSession: item.parentSessionId,
          } : undefined)
          const projected = item.projections && isObjectValue(item.projections.values) ? item.projections.values.title : undefined
          push(id, header, session, typeof projected === 'string' ? projected : '', item.updatedAt, { blank: item.blank })
        }
      } catch (error) {
        logWarn('读取会话列表失败，回退到存活会话', error)
      }
    }

    if (!rows.length) {
      for (const session of this.liveSessions() ?? []) {
        const header = headerOf(session)
        push(sessionIdOf(session), header, session, '', header && typeof header.updatedAt === 'number' ? header.updatedAt : undefined)
      }
    }

    rows.sort((left, right) => (right.updatedAt - left.updatedAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    const used = rows.filter((row) => row.blank !== true)
    return {
      rows,
      total: used.length,
      blankTotal: rows.length - used.length,
      truncated: used.length > MAX_SESSION_ROWS,
      sessions: used.slice(0, MAX_SESSION_ROWS),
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

  /** True when the host exposes any session source we can verify existence against. */
  hasSessionSource() {
    const sessions = this.safeGet('sessions')
    if (sessions && typeof sessions.get === 'function') return true
    try {
      const registry = this.safeGet('workspaceRegistry')
      return Boolean(registry && registry.headers && typeof registry.headers.get === 'function')
    } catch {
      return false
    }
  }

  assertConfigurableSession(sessionId) {
    if (this.archivedIds().includes(sessionId)) {
      throw new PersonaError('已归档的会话不能单独配置人格。', 409)
    }
    const header = this.sessionHeaderOf(sessionId)
    if (!header) {
      // Without any session source the host cannot tell a dead session from a
      // live one; refusing here would break hosts that expose neither.
      if (!this.hasSessionSource()) return
      throw new PersonaError('只能给仍然存在的会话单独配置；这个会话不存在或已经删除。', 404)
    }
    if (isSubagentHeader(header)) {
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
        this.dropSessions([id], '归档后清理会话人格配置时写入失败')
      })
      // Permanently deleted sessions must lose their private scope too.
      // The registry dispatches this in parallel and does not await listeners,
      // but it logs a rejection; hand the promise back so a cleanup failure is
      // visible to the Host instead of being swallowed here.
      this.ctx.on('workspace/session-deleted', (...args) => {
        const ids = extractDeletedIds(args)
        if (!ids.length) return
        return this.dropSessions(ids, '删除后清理会话人格配置时写入失败')
      })
    }
  }

  /**
   * Drop private session scopes. Every publish happens inside the mutation
   * queue, including the memory-only fallback after a failed write, so a
   * concurrent mutation can never be overwritten by a stale snapshot.
   */
  dropSessions(ids, warnLabel) {
    return Promise.resolve()
      .then(() => this.enqueue(async () => {
        const result = pruneArchivedSessions(this.store, ids)
        if (!result.removed.length || result.store === this.store) return
        await this.writeStore(result.store)
        this.store = result.store
      }))
      .catch((error) => {
        logWarn(warnLabel || '清理会话人格配置时写入失败', error)
        // Persisting failed: still drop the scope from memory, but only from
        // inside the queue. Disk keeps it until the next successful write or
        // the startup pruneSync sweep.
        return this.enqueue(async () => {
          const result = pruneArchivedSessions(this.store, ids)
          if (!result.removed.length || result.store === this.store) return
          this.store = result.store
        }).catch(() => {})
      })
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

  async resolveQuery({ sessionId = '', cwd = '', presetId = '' } = {}) {
    if (sessionId) {
      const session = this.liveSessionOf(sessionId)
      const header = this.sessionHeaderOf(sessionId)
      if (header && !cwd && typeof header.cwd === 'string') cwd = header.cwd
      if (!presetId) {
        if (session) presetId = this.presetOfSession(session) ?? ''
        else if (header && typeof header.agentPreset === 'string') presetId = header.agentPreset
      }
    }
    return { sessionId, cwd, presetId }
  }

  async preview(query) {
    const { sessionId, cwd, presetId } = await this.resolveQuery(query)
    return composePersona(this.store, { sessionId, cwd, presetId })
  }

  async state(query) {
    const archived = this.archivedIds()
    const archivedSet = new Set(archived)
    const listed = await this.listConfigurableSessions()
    const live = listed.sessions
    const presets = await this.listPresets()
    const projects = new Map()
    const addProject = (cwd) => {
      if (typeof cwd !== 'string' || !cwd.trim()) return
      const key = normalizePathKey(cwd)
      if (key && !projects.has(key)) projects.set(key, { key, cwd: cwd.trim() })
    }
    for (const scope of Object.values(this.store.projects)) addProject(scope.cwd)
    for (const session of listed.rows) addProject(session.cwd)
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
    const knownIds = new Set(listed.rows.map((session) => session.id))
    const orphanSessionIds = Object.keys(this.store.sessions).filter((id) => !knownIds.has(id) && !archivedSet.has(id))
    const { sessionId, cwd, presetId } = await this.resolveQuery(query)
    const wantsPreview = Boolean(sessionId || cwd || presetId)
    const preview = wantsPreview ? composePersona(this.store, { sessionId, cwd, presetId }) : null
    return {
      store: this.store,
      meta: {
        sessions: live,
        sessionsTotal: listed.total,
        sessionsBlank: listed.blankTotal,
        sessionsTruncated: listed.truncated,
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

  reminderContext(session) {
    const header = headerOf(session)
    return {
      sessionId: sessionIdOf(session),
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      presetId: this.presetOfSession(session) || '',
    }
  }

  /** Resolved reminder configuration for a live session (global -> mode -> project -> session). */
  reminderResolved(session) {
    return resolveReminder(this.store, this.reminderContext(session))
  }

  reminderState(agent, session) {
    let state = this.agentStates.get(agent)
    if (!state) {
      state = { count: 0, lastKey: null, repeat: 0, errorStreak: 0, rounds: 0, pressureTurn: undefined }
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
    state.rounds = 0
    if (resetPressure) state.pressureTurn = undefined
  }

  /** A reminder was actually emitted: restart the tool-interval, repeat and loops chains. */
  noteReminderSent(state) {
    state.count = 0
    state.lastKey = null
    state.repeat = 0
    state.rounds = 0
  }

  eligibleReminderSession(session) {
    if (!session || typeof session !== 'object') return null
    if (isSubagentHeader(headerOf(session))) return null
    return session
  }

  reminderDigest(session, config, content) {
    const resolved = config || this.reminderResolved(session).config
    return extractConductSummary(this.store, isObjectValue(content) ? { reminderConfig: resolved, content } : { reminderConfig: resolved })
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
   * sessions and disabled reminders are skipped without touching the counters.
   * Each trigger rule has its own content selection; rules with empty content
   * are skipped so a later matching rule may still fire.
   */
  observeToolCall(exec, result) {
    try {
      if (!isObjectValue(exec)) return null
      const agent = exec.agent
      if (!agent || exec.parent !== undefined) return null
      const session = this.eligibleReminderSession(agent.session)
      if (!session) return null
      const cfg = this.reminderResolved(session).config
      if (!cfg.enabled) return null
      const rules = resolveReminderRules(cfg)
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
      const candidates = []
      if (isError && rules.error.enabled && state.errorStreak === 1) candidates.push(['error', rules.error])
      if (rules.repeat.enabled && state.repeat >= 2) candidates.push(['repeat', rules.repeat])
      if (rules.every.enabled && state.count >= rules.every.every) candidates.push(['every', rules.every])
      for (const [reason, rule] of candidates) {
        const digest = this.reminderDigest(session, cfg, rule.content)
        if (!digest || !digest.hasRules || !digest.text) continue
        const message = this.buildReminderMessage(digest, reason)
        if (!message) continue
        this.noteReminderSent(state)
        return message
      }
      return null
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
      const cfg = this.reminderResolved(session).config
      const state = this.reminderState(agent, session)
      const claimed = Array.isArray(payload.messages) ? payload.messages : []
      const entered = Array.isArray(decision.messages) ? decision.messages : []
      const incoming = claimed.concat(entered)
      // Real user input (new turn or steering) restarts every counter. Our own
      // reminder messages carry kind 'persona-reminder' and never count here.
      const hasUserMessage = incoming.some((message) => message && message.source && message.source.kind === 'user')
      if (hasUserMessage) this.resetReminderCounters(state, true)
      if (!cfg.enabled) return decision
      const rules = resolveReminderRules(cfg)
      state.rounds += 1
      const alreadyOwn = incoming.some((message) => message && message.source && message.source.kind === REMINDER_SOURCE_KIND)
      if (alreadyOwn) return decision
      const turn = payload.turn
      const pressureAlready = turn !== undefined && state.pressureTurn === turn
      if (pressureAlready && !rules.mixed.enabled && !rules.loops.enabled) return decision
      let reading
      let readingLoaded = false
      const pressureReading = () => {
        if (!readingLoaded) {
          readingLoaded = true
          reading = this.contextPressureOf(session)
        }
        return reading
      }
      const conditions = rules.mixed.conditions || {}
      const mixedHasConditions = Object.values(conditions).some((flag) => flag === true)
      const mixedSatisfied = () => {
        if (!rules.mixed.enabled || !mixedHasConditions) return false
        if (conditions.every && !(state.count >= rules.mixed.every)) return false
        if (conditions.loops && !(state.rounds >= rules.mixed.rounds)) return false
        if (conditions.repeat && !(state.repeat >= 2)) return false
        if (conditions.error && !(state.errorStreak > 0)) return false
        if (conditions.pressure) {
          const current = pressureReading()
          if (!current) return false
          if (current.pressureTokens / current.contextWindow < rules.mixed.pressure) return false
        }
        return true
      }
      const pressureSatisfied = () => {
        if (!rules.pressure.enabled || pressureAlready) return false
        const current = pressureReading()
        if (!current) return false
        return current.pressureTokens / current.contextWindow >= rules.pressure.pressure
      }
      const candidates = []
      if (!pressureAlready && mixedSatisfied()) candidates.push(['mixed', rules.mixed])
      if (pressureSatisfied()) candidates.push(['pressure', rules.pressure])
      if (rules.loops.enabled && state.rounds >= rules.loops.rounds) candidates.push(['loops', rules.loops])
      for (const [reason, rule] of candidates) {
        const digest = this.reminderDigest(session, cfg, rule.content)
        if (!digest || !digest.hasRules || !digest.text) continue
        const reminder = this.buildReminderMessage(digest, reason)
        if (!reminder) continue
        if (reason === 'mixed' || reason === 'pressure') state.pressureTurn = turn
        this.noteReminderSent(state)
        return { ...decision, messages: entered.concat(reminder) }
      }
      return decision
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
   * state, keeping the rest of the scope (added/removed/clausesOn/merge).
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
      case 'moveClauses': {
        const input = isObjectValue(body.input) ? body.input : isObjectValue(body.move) ? body.move : body
        return this.mutate((store) => moveClauses(store, input))
      }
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
              : { modeId: body.modeId, added: body.added, removed: body.removed, clausesOn: body.clausesOn, merge: body.merge }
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
      case 'saveReminderScope': {
        const target = isObjectValue(body.target)
          ? body.target
          : { kind: body.kind, cwd: body.cwd ?? body.path, key: body.key, sessionId: body.sessionId ?? body.session, modeId: body.modeId ?? body.id }
        const kind = target && typeof target.kind === 'string' ? target.kind : ''
        if (kind === 'session') {
          if (typeof target.sessionId !== 'string' || !target.sessionId || target.sessionId.length > 200) throw new PersonaError('请选择一个存活会话。', 400)
          this.assertConfigurableSession(target.sessionId)
        }
        let input
        if (Object.hasOwn(body, 'input')) input = body.input
        else if (Object.hasOwn(body, 'reminder')) input = body.reminder
        else if (Object.hasOwn(body, 'value')) input = body.value
        else {
          input = {}
          const reserved = new Set(['action', 'target', 'kind', 'cwd', 'path', 'key', 'sessionId', 'session', 'modeId', 'id'])
          for (const [key, value] of Object.entries(body)) if (!reserved.has(key)) input[key] = value
        }
        return this.mutate((store) => saveReminderScope(store, target, input))
      }
      case 'previewReminder': {
        const options = {}
        const sessionId = body.session ?? body.sessionId
        if (typeof sessionId === 'string' && sessionId) options.sessionId = sessionId
        const cwd = body.cwd ?? body.path
        if (typeof cwd === 'string' && cwd) options.cwd = cwd
        const presetId = body.preset ?? body.presetId
        if (typeof presetId === 'string' && presetId) options.presetId = presetId
        if (typeof body.modeId === 'string' && body.modeId) options.modeId = body.modeId
        if (isObjectValue(body.target)) options.target = body.target
        if (isObjectValue(body.draft)) options.draft = body.draft
        if (options.sessionId) {
          const session = this.liveSessionOf(options.sessionId)
          const header = this.sessionHeaderOf(options.sessionId)
          if (header && !options.cwd && typeof header.cwd === 'string') options.cwd = header.cwd
          if (!options.presetId) {
            if (session) options.presetId = this.presetOfSession(session) || ''
            else if (header && typeof header.agentPreset === 'string') options.presetId = header.agentPreset
          }
        }
        return previewReminder(this.store, options)
      }
      case 'removeSession': {
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : body.id
        return this.mutate((store) => removeSessionScope(store, sessionId))
      }
      case 'importMarkdown': {
        // Accepts the raw Markdown as `markdown` or `text`; `pick` lists the exact
        // clauses to append and `dryRun: true` only reports. Import never enables
        // anything, never deletes existing clauses and never touches the soft switch.
        const markdown = typeof body.markdown === 'string' ? body.markdown : typeof body.text === 'string' ? body.text : ''
        const input = {
          markdown,
          pick: body.pick,
          targets: body.targets,
        }
        if (body.dryRun === true) {
          const result = importPersonaMarkdown(this.store, Object.assign({}, input, { dryRun: true }))
          return { store: this.store, report: result.report, dryRun: true }
        }
        return this.mutate((store) => importPersonaMarkdown(store, input))
      }
      default:
        throw new PersonaError('不支持的操作：' + type, 400)
    }
  }

}

/** The store contains private persona text, session and workspace metadata. */
async function ownerCall(ctx, operation) {
  if (ctx.invocation?.peer?.principal?.kind !== 'owner') {
    throw new RemoteError('persona-composer/owner-required', '只能由 DSH 所有者访问人格编排。', { status: 403 })
  }
  try {
    // Keep the previous JSON response semantics (omitted optional fields, no
    // shared references to the store), including for in-process Remote calls.
    return JSON.parse(JSON.stringify(await operation()))
  } catch (error) {
    const status = error instanceof PersonaError ? error.status : 500
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      throw new RemoteError('persona-composer/invalid-operation', error.message, { status })
    }
    logWarn('处理 Remote 调用失败', error)
    throw new RemoteError('persona-composer/operation-failed', '人格编排操作失败。', { status: 500 })
  }
}

class PersonaRemote extends TypertRemoteService {
  constructor(ctx, host) {
    super(ctx, REMOTE_NAMESPACE)
    this.host = host
  }

  getState(query) { return ownerCall(this.ctx, () => this.host.state(query)) }
  preview(query) { return ownerCall(this.ctx, () => this.host.preview(query)) }
  action(body) {
    return ownerCall(this.ctx, () => {
      if (!isObjectValue(body)) throw new PersonaError('操作参数必须为 JSON 对象。', 400)
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_ACTION_BYTES) {
        throw new PersonaError('操作参数过大。', 413)
      }
      return this.host.action(body)
    })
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

  new PersonaRemote(ctx, host)
}
