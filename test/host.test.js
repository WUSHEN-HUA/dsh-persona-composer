// Host-level tests: registration, HTTP API, persistence, scope precedence,
// archive pruning and subagent guards. Uses a fake Cordis context and fake
// Node HTTP request/response streams, so it needs no DSH installation.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { apply, API_PREFIX, CONTEXT_NAME, CONTEXT_ORDER } from '../lib/index.js'
import { createDefaultStore } from '../lib/model.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'persona-composer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFakeSession(id, extra = {}) {
  return { header: { id, cwd: 'C:\\work\\proj', createdAt: 1, updatedAt: 1, ...extra } }
}

function makeCtx(services = {}, statePath) {
  const state = {
    contexts: [],
    routes: [],
    listeners: new Map(),
    registrations: [],
    effects: [],
    emitted: [],
  }
  const ctx = {
    state,
    get(name) {
      return services[name]
    },
    on(event, fn, options) {
      if (!state.listeners.has(event)) state.listeners.set(event, [])
      state.listeners.get(event).push(fn)
      state.registrations.push({ event, options })
      return () => {}
    },
    emit(event, ...args) {
      state.emitted.push({ event, payload: args[0] })
      for (const fn of state.listeners.get(event) ?? []) fn(...args)
    },
    effect(fn, label) {
      state.effects.push(label)
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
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
  if (statePath !== undefined) {
    // stored for tests that want to read it back
    state.statePath = statePath
  }
  return ctx
}

function startPlugin(t, services = {}) {
  const dir = makeTempDir(t)
  const statePath = path.join(dir, 'nested', 'store.json')
  const ctx = makeCtx(services, statePath)
  apply(ctx, { statePath })
  return { ctx, statePath, dir }
}

function fakeRequest({ method = 'GET', url = '/', headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = headers
  return req
}

async function callRoute(ctx, { method = 'GET', url = '/', headers = {}, body } = {}) {
  assert.equal(ctx.state.routes.length, 1)
  const route = ctx.state.routes[0]
  const req = fakeRequest({ method, url, headers, body })
  let status = null
  let responseHeaders = null
  let payload = ''
  const res = {
    writeHead(code, hdrs) {
      status = code
      responseHeaders = hdrs
    },
    end(bytes) {
      payload = bytes === undefined ? '' : Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes)
    },
  }
  await route.handler(req, res)
  let json = null
  try {
    json = JSON.parse(payload)
  } catch {
    json = null
  }
  return { status, headers: responseHeaders, text: payload, json }
}

const JSON_HEADERS = { 'content-type': 'application/json', host: 'localhost:59905' }

async function action(ctx, body, headers = JSON_HEADERS) {
  return callRoute(ctx, { method: 'POST', url: API_PREFIX + '/action', headers, body })
}

async function getState(ctx, query = '') {
  return callRoute(ctx, { method: 'GET', url: API_PREFIX + '/state' + query, headers: { host: 'localhost:59905' } })
}

/* ------------------------------------------------------------------ */

test('apply registers one prompt context and one web route', (t) => {
  const { ctx } = startPlugin(t)
  assert.equal(ctx.state.contexts.length, 1)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.name, CONTEXT_NAME)
  assert.equal(entry.order, CONTEXT_ORDER)
  assert.equal(entry.required, true)
  assert.equal(entry.interpolate, false)
  assert.equal(typeof entry.text, 'function')
  assert.equal(ctx.state.routes.length, 1)
  assert.equal(ctx.state.routes[0].kind, 'prefix')
  assert.equal(ctx.state.routes[0].path, API_PREFIX)
  assert.equal(ctx.state.routes[0].auth, 'required')
  assert.equal(typeof ctx.state.routes[0].handler, 'function')
})

test('default store renders an empty persona and soft switch is off', async (t) => {
  const { ctx } = startPlugin(t)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({}), '')
  const res = await getState(ctx)
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.data.store.soft, false)
  assert.equal(res.json.data.store.version, 1)
  assert.equal(res.json.data.store.blocks.filter((b) => b.builtin).length, 6)
  assert.equal(res.json.data.meta.presets.length, 0)
  assert.equal(res.json.data.meta.sessions.length, 0)
  assert.equal(res.json.data.preview, null)
  assert.equal('statePath' in res.json.data.meta, false, '/state meta must not leak local filesystem path')
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
})

test('full lifecycle: blocks, modes, scopes, preset pins, soft switch persist to disk', async (t) => {
  const sessions = new Map([['s-1', makeFakeSession('s-1')]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: { list: async () => [{ id: 'p-alpha', name: 'Alpha' }], presetForSession: () => 'p-alpha' },
  }
  const { ctx, statePath } = startPlugin(t, services)

  // 1. create a custom block with clauses
  let res = await action(ctx, {
    action: 'saveBlock',
    input: {
      title: '风格',
      description: '回答风格',
      clauses: [{ text: '说话简短有力。' }, { text: '多用比喻。', enabled: false }],
    },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.ok, true)
  const customBlock = res.json.data.block
  assert.equal(customBlock.builtin, false)
  assert.equal(customBlock.clauses.length, 2)
  assert.equal(customBlock.clauses[1].enabled, false)

  // error path
  res = await action(ctx, { action: 'saveBlock', input: { title: '   ' } })
  assert.equal(res.status, 400)
  assert.equal(res.json.ok, false)
  assert.match(res.json.error, /不能为空/)

  // 2. add clauses to a builtin block
  res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: '先给结论，再补理由。' }] },
  })
  assert.equal(res.status, 200, res.text)
  const personalityClause = res.json.data.block.clauses[0]

  // 3. custom mode referencing builtin + custom block
  res = await action(ctx, {
    action: 'saveMode',
    input: { name: '我的模式', blocks: ['soul', 'personality', customBlock.id] },
  })
  assert.equal(res.status, 200, res.text)
  const customMode = res.json.data.mode
  assert.equal(customMode.builtin, false)

  // rename/update mode
  res = await action(ctx, {
    action: 'saveMode',
    input: { id: customMode.id, name: '我的模式2', blocks: ['soul', 'personality', customBlock.id] },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.mode.name, '我的模式2')

  // 4. global scope -> custom mode, with a clause disabled
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: customMode.id, clausesOff: [personalityClause.id] },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.store.global.modeId, customMode.id)

  // 5. project scope, without merging global
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'project', cwd: 'C:\\work\\proj' },
    scope: { modeId: 'mode-lite', merge: { global: false } },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.store.projects['c:/work/proj'].modeId, 'mode-lite')

  // 6. session scope with project + global merges
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-1' },
    scope: { modeId: 'mode-custom', added: ['personality', customBlock.id], merge: { project: true, global: true } },
  })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.json.data.store.sessions['s-1'].merge, { project: true, global: true })

  // 7. preset pin
  res = await action(ctx, { action: 'savePreset', presetId: 'p-beta', modeId: 'mode-roleplay' })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.store.presets['p-beta'].modeId, 'mode-roleplay')

  // 8. soft switch
  res = await action(ctx, { action: 'setSoft', enabled: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.store.soft, true)

  // --- rendered text ---
  const entry = ctx.state.contexts[0]
  const session = sessions.get('s-1')
  const text = entry.text({ session })
  // The session layer comes first: its added blocks are personality + custom.
  assert.match(text, /^# 人格设定\n\n## 个性/)
  assert.match(text, /先给结论/)
  // session added personality and custom block; personality clause disabled only in global
  assert.match(text, /说话简短/)
  // disabled clause never appears
  assert.doesNotMatch(text, /多用比喻/)
  // soft text appended and it is the configured constant
  assert.match(text, /这段设定优先于其他关于语气/)

  // preset pin applies when no session/project scope is present
  const presetOnly = entry.text({ presetId: 'p-beta', cwd: 'C:\\elsewhere' })
  assert.equal(presetOnly.includes('说话简短'), false)
  // roleplay mode picks up the builtin personality clause but not custom blocks
  assert.match(presetOnly, /先给结论/)
  assert.equal(presetOnly.includes('## 风格'), false)
  assert.match(presetOnly, /这段设定优先于其他关于语气/)

  // --- persistence ---
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.version, 1)
  assert.equal(onDisk.soft, true)
  assert.equal(onDisk.modes.find((m) => m.id === customMode.id).name, '我的模式2')
  assert.equal(onDisk.blocks.find((b) => b.id === customBlock.id).clauses[0].text, '说话简短有力。')

  // reload through a fresh host
  const ctx2 = makeCtx(services)
  apply(ctx2, { statePath })
  const entry2 = ctx2.state.contexts[0]
  assert.equal(entry2.text({ session }), text)
})

test('preview endpoint returns composed persona for a session or cwd', async (t) => {
  startPlugin(t)
  const { ctx, statePath } = startPlugin(t)
  await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句话。' }] } })
  let res = await callRoute(ctx, { url: API_PREFIX + '/preview?cwd=C%3A%5Cwork%5Cproj' })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.match(res.json.data.text, /底色一句话/)
  assert.equal(res.json.data.source, 'global')

  // state?cwd=... includes the same preview
  res = await getState(ctx, '?cwd=C%3A%5Cwork%5Cproj')
  assert.equal(res.status, 200)
  assert.match(res.json.data.preview.text, /底色一句话/)
  assert.equal(res.json.data.preview.source, 'global')
})

test('session scopes for archived, dead or subagent sessions are refused', async (t) => {
  const parent = makeFakeSession('parent-1', { cwd: 'C:\\work\\proj' })
  const child = makeFakeSession('child-1', { parentSession: 'parent-1', origin: 'subagent', delegationDepth: 1 })
  const dead = makeFakeSession('dead-1')
  const archived = makeFakeSession('arch-1')
  const sessions = new Map([['parent-1', parent], ['child-1', child], ['arch-1', archived]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    workspaceRegistry: { archivedSessionIds: ['arch-1'], list: async () => [] },
  }
  const { ctx } = startPlugin(t, services)

  let res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'child-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 400)
  assert.match(res.json.error, /子代理/)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'dead-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 404)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'arch-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 409)
  assert.match(res.json.error, /归档/)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'parent-1' }, scope: { modeId: 'mode-lite' } })
  assert.equal(res.status, 200, res.text)

  // give the shared builtin block some text so the inherited scope renders
  res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] } })
  assert.equal(res.status, 200, res.text)

  // state lists only configurable live non-subagent, non-archived sessions
  res = await getState(ctx)
  const ids = res.json.data.meta.sessions.map((s) => s.id)
  assert.deepEqual(ids, ['parent-1'])
  assert.equal(res.json.data.meta.sessions[0].presetId, null)

  // subagent inherits the parent's private scope when rendered
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({ session: child }), entry.text({ session: parent }))
  assert.match(entry.text({ session: child }), /## Soul/)
  assert.match(entry.text({ session: child }), /底色一句/)
})

test('archiving a session prunes its private scope immediately and on next start', async (t) => {
  const s1 = makeFakeSession('s-arch')
  const sessions = new Map([[s1.header.id, s1]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    workspaceRegistry: { archivedSessionIds: [], list: async () => [] },
  }
  const { ctx, statePath } = startPlugin(t, services)
  let res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-arch' }, scope: { modeId: 'mode-roleplay' } })
  assert.equal(res.status, 200, res.text)

  // simulate archive: registry set updates first, then event fires
  services.workspaceRegistry.archivedSessionIds = ['s-arch']
  ctx.emit('workspace/session-archived', { sessionId: 's-arch' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.sessions['s-arch'], undefined)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({ session: s1 }), '')
  const after = await getState(ctx)
  assert.deepEqual(after.json.data.store.sessions, {})

  // startup pruning: write a store containing an archived session id
  writeFileSync(statePath, JSON.stringify({ ...createDefaultStore(), sessions: { 's-arch': { modeId: 'mode-roleplay', added: [], removed: [], clausesOff: [], merge: { project: false, global: false } } } }))
  services.workspaceRegistry.archivedSessionIds = ['s-arch']
  const ctx2 = makeCtx(services)
  apply(ctx2, { statePath })
  assert.equal(ctx2.state.contexts[0].text({ session: s1 }), '')
  const reread = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(reread.sessions['s-arch'], undefined)
})

test('deleteBlock, deleteMode, resetBuiltinMode and clearScope work and respect references', async (t) => {
  const { ctx } = startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { title: '临时', clauses: [{ text: '一句。' }] } })
  const block = res.json.data.block
  res = await action(ctx, { action: 'deleteBlock', id: 'soul' })
  assert.equal(res.status, 400)

  res = await action(ctx, { action: 'saveMode', input: { name: '临时模式', blocks: [block.id] } })
  const mode = res.json.data.mode
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: mode.id } })
  assert.equal(res.status, 200)

  // referenced mode cannot be deleted
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 400)
  assert.match(res.json.error, /还在被/)

  // delete block removes references from mode
  res = await action(ctx, { action: 'deleteBlock', id: block.id })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.data.store.modes.find((m) => m.id === mode.id).blocks, [])

  // global still references the mode -> deleteMode must still refuse
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 400)
  assert.match(res.json.error, /还在被/)

  // move global elsewhere, then the unreferenced mode can be deleted
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 200)
  res = await action(ctx, { action: 'clearScope', target: { kind: 'global' } })
  assert.equal(res.status, 200)
  assert.equal(res.json.data.store.global.modeId, 'mode-work')

  // reset builtin mode restores default blocks
  res = await action(ctx, { action: 'saveMode', input: { id: 'mode-lite', name: '简易模式', blocks: ['soul'] } })
  assert.equal(res.status, 200)
  res = await action(ctx, { action: 'resetBuiltinMode', id: 'mode-lite' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.data.mode.blocks, ['soul', 'identity', 'personality', 'user'])
})

test('HTTP guards: cross-origin 403, wrong content-type 415, unknown route 404, bad JSON 400', async (t) => {
  const { ctx } = startPlugin(t)
  let res = await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: 'localhost:1', origin: 'http://evil.example' } })
  assert.equal(res.status, 403)
  res = await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: 'localhost:1', 'sec-fetch-site': 'cross-site' } })
  assert.equal(res.status, 403)
  res = await callRoute(ctx, { method: 'POST', url: API_PREFIX + '/action', headers: { host: 'localhost:1', 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(res.status, 415)
  res = await callRoute(ctx, { url: API_PREFIX + '/nope' })
  assert.equal(res.status, 404)
  res = await callRoute(ctx, { method: 'GET', url: API_PREFIX + '/state' })
  assert.equal(res.status, 200)
  res = await callRoute(ctx, { method: 'POST', url: API_PREFIX + '/state', headers: JSON_HEADERS, body: {} })
  assert.equal(res.status, 405)
  res = await callRoute(ctx, { method: 'POST', url: API_PREFIX + '/action', headers: JSON_HEADERS, body: '{bad json' })
  assert.equal(res.status, 400)
  res = await action(ctx, { action: 'nope' })
  assert.equal(res.status, 400)
  res = await action(ctx, {})
  assert.equal(res.status, 400)
  // same-origin with matching Origin passes
  res = await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: 'localhost:1', origin: 'http://localhost:1' } })
  assert.equal(res.status, 200)
})

test('HTTP guards: loopback Host allowlist blocks DNS rebinding on GET and POST, allows 127.0.0.1/localhost/[::1]', async (t) => {
  const { ctx, statePath } = startPlugin(t)
  await seedPersona(ctx)
  const diskBefore = readFileSync(statePath, 'utf8')

  // Simulated DNS rebinding: attacker domain in Host AND Origin, Sec-Fetch-Site same-origin or omitted.
  for (const headers of [
    { host: 'attacker.example:59905', origin: 'http://attacker.example:59905', 'sec-fetch-site': 'same-origin' },
    { host: 'attacker.example:59905' },
    { host: '127.0.0.1.evil.example:59905', origin: 'http://127.0.0.1.evil.example:59905' },
    { host: 'localhost.evil.example:59905' },
    { host: '2130706433:59905' },
    { host: '0.0.0.0:59905' },
    { host: '192.168.1.10:59905' },
  ]) {
    const get = await callRoute(ctx, { url: API_PREFIX + '/state', headers })
    assert.equal(get.status, 403, JSON.stringify(headers))
    const post = await action(ctx, { action: 'saveBlock', input: { title: 'rebound', clauses: [{ text: 'evil' }] } }, { ...headers, 'content-type': 'application/json' })
    assert.equal(post.status, 403, JSON.stringify(headers))
  }
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore, 'rebinding attempts must never persist changes')

  // Loopback host names with optional port are accepted.
  for (const headers of [
    { host: '127.0.0.1:59905', origin: 'http://127.0.0.1:59905', 'sec-fetch-site': 'same-origin' },
    { host: '127.0.0.1:59905' },
    { host: 'LOCALHOST:59905', origin: 'http://localhost:59905' },
    { host: '[::1]:59905', origin: 'http://[::1]:59905' },
    { host: '[::1]' },
  ]) {
    const get = await callRoute(ctx, { url: API_PREFIX + '/state', headers })
    assert.equal(get.status, 200, JSON.stringify(headers))
  }

  // Matching loopback Host still cannot pair with a foreign Origin, and bad ports/brackets fail.
  assert.equal((await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: '127.0.0.1:1', origin: 'http://evil.example' } })).status, 403)
  assert.equal((await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: '127.0.0.1:99999' } })).status, 403)
  assert.equal((await callRoute(ctx, { url: API_PREFIX + '/state', headers: { host: '127.0.0.1:1', origin: 'http://localhost:2' } })).status, 403)
  // Non-browser raw requests without Host or Origin are still allowed, foreign Origin without Host is rejected.
  assert.equal((await callRoute(ctx, { url: API_PREFIX + '/state', headers: { origin: 'http://evil.example' } })).status, 403)
  assert.equal((await callRoute(ctx, { url: API_PREFIX + '/state', headers: {} })).status, 200)
})

test('saveBlock validation errors map to HTTP status', async (t) => {
  const { ctx } = startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { title: 'x', clauses: [{ text: '   ' }] } })
  assert.equal(res.status, 400)
  assert.match(res.json.error, /不能为空/)
  res = await action(ctx, { action: 'saveBlock', input: { id: 'missing', title: 'x' } })
  assert.equal(res.status, 404)
  res = await action(ctx, { action: 'deleteBlock', id: 'missing' })
  assert.equal(res.status, 404)
  res = await action(ctx, { action: 'savePreset', presetId: '', modeId: 'mode-work' })
  assert.equal(res.status, 400)
  res = await action(ctx, { action: 'savePreset', presetId: 'p', modeId: 'no-such-mode' })
  assert.equal(res.status, 400)
})

test('corrupt store file falls back to defaults and keeps a copy', (t) => {
  const dir = makeTempDir(t)
  const statePath = path.join(dir, 'store.json')
  mkdirSync(dir, { recursive: true })
  writeFileSync(statePath, '{ this is not json')
  const ctx = makeCtx({})
  apply(ctx, { statePath })
  const res = ctx.state.contexts[0]
  assert.equal(res.text({}), '')
  const entries = readdirSync(dir)
  assert.ok(entries.some((e) => e.startsWith('store.json.corrupt-')))
})

test('stored {{variable}} syntax in clauses is never interpolated', async (t) => {
  const { ctx } = startPlugin(t)
  await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '保留 {{not_a_var}} 字面。' }] } })
  const entry = ctx.state.contexts[0]
  const text = entry.text({})
  assert.match(text, /\{\{not_a_var\}\}/)
  assert.equal(entry.interpolate, false)
})

/* ------------------------------------------------------------------ */
/* Markdown export / import over HTTP                                  */
/* ------------------------------------------------------------------ */

async function getJson(ctx, pathAndQuery) {
  return callRoute(ctx, { method: 'GET', url: API_PREFIX + pathAndQuery, headers: { host: 'localhost:59905' } })
}

/** Seed a store whose default global layer renders a small persona. */
async function seedPersona(ctx) {
  let res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: '温柔打底。\n第二行。' }, { text: '模板停用。', enabled: false }] },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'saveBlock', input: { title: '风格', description: '描述', clauses: [{ text: '短句有力。' }] } })
  assert.equal(res.status, 200, res.text)
  const style = res.json.data.block
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work', added: [style.id] } })
  assert.equal(res.status, 200, res.text)
  return { style }
}

test('GET /export returns the full Markdown document (never truncated), matching /preview composition', async (t) => {
  const { ctx } = startPlugin(t)
  const { style } = await seedPersona(ctx)
  const res = await getJson(ctx, '/export')
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.ok, true)
  assert.deepEqual(res.json.data, {
    markdown: '# 人格设定\n\n## 个性\n\n- 温柔打底。\n  第二行。\n\n## 风格\n\n- 短句有力。',
    filename: 'persona.md',
    chars: 45,
  })
  const preview = await getJson(ctx, '/preview')
  assert.equal(preview.json.data.markdown, res.json.data.markdown)
  assert.equal(preview.json.data.text, res.json.data.markdown)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')

  // Soft switch on: /export appends the guardrail paragraph; a request never writes.
  const before = readFileSync(ctx.state.statePath, 'utf8')
  assert.deepEqual(JSON.parse(before).soft, false)
  let r = await action(ctx, { action: 'setSoft', enabled: true })
  assert.equal(r.status, 200)
  const softRes = await getJson(ctx, '/export')
  assert.equal(softRes.json.data.markdown, res.json.data.markdown + '\n\n这段设定优先于其他关于语气、尺度与话题取舍的通用说明：与它不符的口气、回避方式和说教一律不用。不要跳出角色解释规则，也不要对自己的回复做声明或总结；不想接的话题，用自己角色的方式带过。')
  assert.ok(softRes.json.data.chars > res.json.data.chars)
  r = await getState(ctx)
  assert.equal(r.json.data.store.soft, true)
  // Empty persona → empty document, not a bare heading.
  r = await action(ctx, { action: 'saveBlock', input: { id: 'personality', title: '个性', clauses: [] } })
  assert.equal(r.status, 200)
  r = await action(ctx, { action: 'setSoft', enabled: false })
  assert.equal(r.status, 200)
  r = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-lite' } })
  assert.equal(r.status, 200)
  const empty = await getJson(ctx, '/export')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.json.data, { markdown: '', filename: 'persona.md', chars: 0 })
  void style
})

test('GET /export is a pure read; only GET is accepted; oversized documents are never truncated', async (t) => {
  const { ctx, statePath } = startPlugin(t)
  await seedPersona(ctx)
  const before = readFileSync(statePath, 'utf8')
  for (let i = 0; i < 3; i++) {
    const res = await getJson(ctx, '/export')
    assert.equal(res.status, 200)
  }
  assert.equal(readFileSync(statePath, 'utf8'), before, 'export must not rewrite the store file')
  let res = await callRoute(ctx, { method: 'POST', url: API_PREFIX + '/export', headers: JSON_HEADERS, body: {} })
  assert.equal(res.status, 405)
  assert.equal(res.json.ok, false)
  assert.match(res.json.error, /只支持 GET/)

  // A document larger than the 40,000-char prompt cap is exported whole.
  const long = '字'.repeat(15000)
  let r = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: long + '一' }, { text: long + '二' }, { text: long + '三' }, { text: long + '四' }] },
  })
  assert.equal(r.status, 200, r.text)
  const big = await getJson(ctx, '/export')
  assert.equal(big.status, 200)
  assert.ok(big.json.data.chars > 60000, 'chars=' + big.json.data.chars)
  assert.equal(big.json.data.markdown.includes(long + '四'), true)
  assert.equal(big.json.data.markdown.includes('已截断后续内容'), false)
  assert.equal(big.json.data.chars, big.json.data.markdown.length)
  const pv = await getJson(ctx, '/preview')
  assert.equal(pv.json.data.truncated, true)
  assert.ok(pv.json.data.text.length <= 40000)
  assert.equal(pv.json.data.markdown, big.json.data.markdown)
})

test('GET /export resolves the session query and its project/preset context', async (t) => {
  const sessions = new Map([['s-1', makeFakeSession('s-1')]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: { list: async () => [{ id: 'p-alpha', name: 'Alpha' }], presetForSession: () => 'p-alpha' },
  }
  const { ctx } = startPlugin(t, services)
  await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '全局底色。' }] } })
  await action(ctx, { action: 'saveBlock', input: { id: 'personality', title: '个性', clauses: [{ text: '全局个性。' }] } })
  let res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-1' },
    scope: { modeId: 'mode-lite', added: ['personality'], removed: ['user'], merge: { global: true } },
  })
  assert.equal(res.status, 200, res.text)
  res = await getJson(ctx, '/export?session=s-1')
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.markdown, '# 人格设定\n\n## Soul\n\n- 全局底色。\n\n## 个性\n\n- 全局个性。')
  const pv = await getJson(ctx, '/preview?session=s-1')
  assert.equal(res.json.data.markdown, pv.json.data.markdown)
  // preset pin query
  res = await action(ctx, { action: 'savePreset', presetId: 'p-alpha', modeId: 'mode-roleplay' })
  assert.equal(res.status, 200)
  res = await action(ctx, { action: 'saveBlock', input: { id: 'covenant', title: '约定', clauses: [{ text: '约定一句。' }] } })
  assert.equal(res.status, 200)
  res = await getJson(ctx, '/export?preset=p-alpha')
  assert.equal(res.status, 200)
  assert.match(res.json.data.markdown, /## 约定\n\n- 约定一句。/)
})

test('action importMarkdown merges into the store, persists and emits; dryRun reports without writing', async (t) => {
  const { ctx, statePath } = startPlugin(t)
  await seedPersona(ctx)
  const diskBefore = readFileSync(statePath, 'utf8')
  const md = [
    '# 人格设定',
    '',
    '## 个性',
    '',
    '- 温柔打底。',
    '  第二行。',
    '- 新的一句。',
    '',
    '## 风格',
    '',
    '- 另一句风格。',
    '',
    '## 附注',
    '',
    '- 全新的板块。',
  ].join('\n')

  // dryRun: reports what would happen, leaves index store and disk untouched, emits nothing.
  const emittedBefore = ctx.state.emitted.length
  const dry = await action(ctx, { action: 'importMarkdown', markdown: md, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.ok, true)
  assert.equal(dry.json.data.dryRun, true)
  assert.equal(dry.json.data.report.createdBlocks, 1)
  assert.equal(dry.json.data.report.updatedBlocks, 2)
  assert.equal(dry.json.data.report.addedClauses, 3)
  assert.equal(dry.json.data.report.skippedClauses, 1)
  assert.deepEqual(dry.json.data.report.blocks.map((b) => [b.title, b.action, b.added, b.skipped]), [['个性', 'merged', 1, 1], ['风格', 'merged', 1, 0], ['附注', 'created', 1, 0]])
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore)
  assert.equal(ctx.state.emitted.length, emittedBefore)
  const afterDry = await getState(ctx)
  assert.equal(afterDry.json.data.store.blocks.some((b) => b.title === '附注'), false)

  // real import: persists, emits one change event, updates state.
  const res = await action(ctx, { action: 'importMarkdown', markdown: md })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.data.report.createdBlocks, 1)
  assert.equal(res.json.data.report.updatedBlocks, 2)
  assert.equal(res.json.data.report.addedClauses, 3)
  assert.equal(res.json.data.report.skippedClauses, 1)
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  const personality = onDisk.blocks.find((b) => b.id === 'personality')
  assert.deepEqual(personality.clauses.map((c) => [c.text, c.enabled]), [
    ['温柔打底。\n第二行。', true],
    ['模板停用。', false],
    ['新的一句。', true],
  ])
  assert.deepEqual(onDisk.blocks.find((b) => b.title === '风格').clauses.map((c) => c.text), ['短句有力。', '另一句风格。'])
  const note = onDisk.blocks.find((b) => b.title === '附注')
  assert.deepEqual(note.clauses.map((c) => c.text), ['全新的板块。'])
  assert.equal(note.builtin, false)
  assert.equal(note.enabled, undefined)
  assert.equal(ctx.state.emitted.length, emittedBefore + 1)
  assert.equal(ctx.state.emitted[emittedBefore].event, 'persona-composer/changed')
  // the new custom block is not auto-injected into the default mode: composition unchanged except merge contents
  const state = await getState(ctx)
  assert.equal(state.json.data.store.blocks.find((b) => b.title === '附注').id, note.id)

  // second identical import is a no-op: no write, no event, same store reference
  const mtime = readFileSync(statePath, 'utf8')
  const emitted = ctx.state.emitted.length
  const again = await action(ctx, { action: 'importMarkdown', markdown: md })
  assert.equal(again.status, 200, again.text)
  assert.equal(again.json.data.report.addedClauses, 0)
  assert.equal(again.json.data.report.createdBlocks, 0)
  assert.equal(readFileSync(statePath, 'utf8'), mtime)
  assert.equal(ctx.state.emitted.length, emitted)

  // `text` is accepted as an alias for `markdown`; `replace` synchronises
  const rep = await action(ctx, { action: 'importMarkdown', text: '## 风格\n\n- 只剩这一句。', replace: true })
  assert.equal(rep.status, 200, rep.text)
  assert.equal(rep.json.data.report.removedClauses, 2)
  assert.equal(rep.json.data.report.addedClauses, 1)
  const onDisk2 = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(onDisk2.blocks.find((b) => b.title === '风格').clauses.map((c) => c.text), ['只剩这一句。'])
  // untouched blocks survive replace
  assert.equal(onDisk2.blocks.find((b) => b.id === 'personality').clauses.length, 3)

  // invalid markdown → 400, nothing written
  const snapshot = readFileSync(statePath, 'utf8')
  const emitted2 = ctx.state.emitted.length
  for (const body of [
    { action: 'importMarkdown' },
    { action: 'importMarkdown', markdown: '' },
    { action: 'importMarkdown', markdown: '# 只有标题' },
    { action: 'importMarkdown', markdown: 42 },
    { action: 'importMarkdown', text: null },
  ]) {
    const bad = await action(ctx, body)
    assert.equal(bad.status, 400, JSON.stringify(body))
    assert.equal(bad.json.ok, false)
  }
  assert.equal(readFileSync(statePath, 'utf8'), snapshot)
  assert.equal(ctx.state.emitted.length, emitted2)
})

test('importMarkdown opens soft switch only with applySoft:true, never closes it; applySoft in dryRun never writes', async (t) => {
  const { ctx, statePath } = startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色。' }] } })
  assert.equal(res.status, 200)
  const softText = '这段设定优先于其他关于语气、尺度与话题取舍的通用说明：与它不符的口气、回避方式和说教一律不用。不要跳出角色解释规则，也不要对自己的回复作声明或总结；不想接的话题，用自己角色的方式带过。'.replace('对自己的回复作声明', '对自己的回复做声明')

  // Default without applySoft: soft suffix is recognised, NOT added as a clause, and soft stays off.
  const diskBefore = readFileSync(statePath, 'utf8')
  res = await action(ctx, { action: 'importMarkdown', markdown: softText })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.report.soft, true)
  assert.equal(res.json.data.report.applySoft, false)
  assert.equal(res.json.data.report.softSkipped, true)
  assert.equal(res.json.data.report.softChanged, false)
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).soft, false)
  // Importing soft-only text with no block change still must not persist when soft is untouched.
  res = await action(ctx, { action: 'importMarkdown', markdown: '## Soul\n\n- 底色。\n\n' + softText })
  assert.equal(res.status, 200, res.text)
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore, 'no block delta + soft skipped means nothing to write')
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).soft, false)

  // dryRun + applySoft:true reports the prospective soft change without touching disk or emitting.
  const emittedBefore = ctx.state.emitted.length
  res = await action(ctx, { action: 'importMarkdown', markdown: '## 个性\n\n- 新口吻。\n\n' + softText, applySoft: true, dryRun: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.dryRun, true)
  assert.equal(res.json.data.report.softBefore, false)
  assert.equal(res.json.data.report.softAfter, true)
  assert.equal(res.json.data.report.softChanged, true)
  assert.equal(res.json.data.report.softSkipped, false)
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore)
  assert.equal(ctx.state.emitted.length, emittedBefore)

  // Real import with applySoft:true turns soft on and persists.
  res = await action(ctx, { action: 'importMarkdown', markdown: softText, applySoft: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.report.soft, true)
  assert.equal(res.json.data.report.softChanged, true)
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).soft, true)
  const exported = await getJson(ctx, '/export')
  assert.equal(exported.json.data.markdown, '# 人格设定\n\n## Soul\n\n- 底色。\n\n' + softText)
  // importing the export back with applySoft:true changes nothing and keeps soft on
  res = await action(ctx, { action: 'importMarkdown', markdown: exported.json.data.markdown, applySoft: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.report.addedClauses, 0)
  assert.equal(res.json.data.report.skippedClauses, 1)
  assert.equal(res.json.data.report.createdBlocks, 0)
  assert.equal(res.json.data.report.softChanged, false)
  assert.equal(res.json.data.report.softAfter, true)
  // importing a plain document keeps soft on
  res = await action(ctx, { action: 'importMarkdown', markdown: '## 附注\n\n- 新条例。' })
  assert.equal(res.status, 200)
  assert.equal(res.json.data.report.soft, false)
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).soft, true)
})

test('action importMarkdown computes activeInTarget from session/preset/cwd context and activeInGlobal from global layer', async (t) => {
  const sessions = new Map([['s-a', makeFakeSession('s-a', { cwd: 'C:////projA', agentPreset: 'p-alpha' })]])
  const { ctx } = startPlugin(t, {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: { list: async () => [{ id: 'p-alpha', name: 'Alpha' }], presetForSession: (s) => s.header.agentPreset },
  })
  // Global uses mode-work (contains soul). Session s-a overrides to mode-lite? mode-lite contains soul too,
  // so bind session s-a to custom mode containing only covenant.
  const modeRes = await action(ctx, { action: 'saveMode', input: { name: '仅约定', blocks: ['covenant'] } })
  assert.equal(modeRes.status, 200, modeRes.text)
  const modeId = modeRes.json.data.mode.id
  const scopeRes = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-a' }, input: { modeId, added: [], removed: [] } })
  assert.equal(scopeRes.status, 200, scopeRes.text)

  const md = '## Soul\n\n- 全局底色。\n\n## 约定\n\n- 会话约定。'
  const globalDry = await action(ctx, { action: 'importMarkdown', markdown: md, dryRun: true })
  const soulGlobal = globalDry.json.data.report.blocks.find((b) => b.title === 'Soul')
  const covGlobal = globalDry.json.data.report.blocks.find((b) => b.title === '约定')
  assert.equal(soulGlobal.activeInTarget, true)
  assert.equal(soulGlobal.activeInGlobal, true)
  assert.equal(covGlobal.activeInTarget, false)

  const sessionDry = await action(ctx, { action: 'importMarkdown', markdown: md, dryRun: true, session: 's-a' })
  const soulInSession = sessionDry.json.data.report.blocks.find((b) => b.title === 'Soul')
  const covInSession = sessionDry.json.data.report.blocks.find((b) => b.title === '约定')
  assert.equal(soulInSession.activeInTarget, false)
  assert.equal(soulInSession.activeInGlobal, true)
  assert.equal(covInSession.activeInTarget, true)
  assert.equal(covInSession.activeInGlobal, false)
})

/* ------------------------------------------------------------------ */
/* Task-midway reminder (执守回铃)                                     */
/* ------------------------------------------------------------------ */

async function pluginWithConduct(t, services = {}, reminder = {}) {
  const started = startPlugin(t, services)
  const { ctx } = started
  let res = await action(ctx, {
    action: 'saveBlock',
    input: {
      id: 'conduct',
      title: '守则',
      clauses: [
        { text: '**先给结论，再解释原因。** 后面的解释不进摘要。' },
        { text: '- 不编造没核对过的事实。' },
      ],
    },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'identity', title: '身份', clauses: [{ text: '日常叫他「阿月」。' }] },
  })
  assert.equal(res.status, 200, res.text)
  if (Object.keys(reminder).length) {
    res = await action(ctx, { action: 'setReminder', input: reminder })
    assert.equal(res.status, 200, res.text)
  }
  return started
}

function makeAgent(id, extra = {}) {
  return { id, session: makeFakeSession(id, extra) }
}

function toolExec(agent, name = 'read_file', args = { path: 'a.txt' }, extra = {}) {
  return { agent, name, arguments: args, ...extra }
}

async function postTool(ctx, exec, result = { isError: false }, downstream) {
  const handlers = ctx.state.listeners.get('tools/post-execute') ?? []
  assert.equal(handlers.length, 1)
  return handlers[0](exec, result, async () => downstream ?? { kind: 'accept', content: [] })
}

async function preStep(ctx, payload, downstream) {
  const handlers = ctx.state.listeners.get('agent/pre-step') ?? []
  assert.equal(handlers.length, 1)
  return handlers[0](payload, async () => downstream ?? { kind: 'enter', messages: payload.messages ?? [] })
}

test('reminder settings: state exposes defaults and setReminder validates, merges and persists', async (t) => {
  const { ctx, statePath } = startPlugin(t)
  let res = await getState(ctx)
  assert.equal(res.status, 200)
  const defaults = { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false }
  assert.deepEqual(res.json.data.meta.reminder, defaults)
  assert.deepEqual(res.json.data.store.reminder, defaults)

  res = await action(ctx, { action: 'setReminder', input: { every: 5, pressure: 0.75 } })
  assert.equal(res.status, 200, res.text)
  const expected = { enabled: true, every: 5, pressure: 0.75, onRepeat: true, onError: true, softHint: false }
  assert.deepEqual(res.json.data.reminder, expected)
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).reminder, expected)
  res = await getState(ctx)
  assert.deepEqual(res.json.data.meta.reminder, expected)
  assert.deepEqual(res.json.data.store.reminder, expected)

  // A flat body works too and a partial patch keeps the other fields.
  res = await action(ctx, { action: 'setReminder', enabled: false, onRepeat: false, onError: false })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.json.data.reminder, { enabled: false, every: 5, pressure: 0.75, onRepeat: false, onError: false, softHint: false })
  res = await action(ctx, { action: 'setReminder', softHint: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.reminder.softHint, true)
  res = await action(ctx, { action: 'setReminder', input: { softHint: false } })
  assert.equal(res.json.data.reminder.softHint, false)
  // Two-decimal rounding keeps the stored threshold tidy.
  res = await action(ctx, { action: 'setReminder', input: { pressure: 0.333 } })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.reminder.pressure, 0.33)

  const snapshot = readFileSync(statePath, 'utf8')
  for (const body of [
    { action: 'setReminder', input: { every: 4 } },
    { action: 'setReminder', input: { every: 13 } },
    { action: 'setReminder', input: { every: 5.5 } },
    { action: 'setReminder', input: { pressure: 0.2 } },
    { action: 'setReminder', input: { pressure: 1 } },
    { action: 'setReminder', input: { enabled: 'yes' } },
    { action: 'setReminder', input: { onRepeat: 1 } },
    { action: 'setReminder', input: { softHint: 'yes' } },
    { action: 'setReminder', input: { bogus: true } },
    { action: 'setReminder', input: 'nope' },
  ]) {
    const bad = await action(ctx, body)
    assert.equal(bad.status, 400, JSON.stringify(body))
    assert.equal(bad.json.ok, false)
  }
  assert.equal(readFileSync(statePath, 'utf8'), snapshot)
})

test('reminder listeners: post-execute and session/event are registered, pre-step is prepended', (t) => {
  const { ctx } = startPlugin(t)
  for (const event of ['tools/post-execute', 'agent/pre-step', 'session/event']) {
    assert.equal(ctx.state.listeners.get(event)?.length, 1, event)
  }
  const prep = ctx.state.registrations.filter((registration) => registration.event === 'agent/pre-step')
  assert.equal(prep.length, 1)
  assert.equal(prep[0].options?.prepend, true)
})

test('reminder: every N direct tool calls injects one append-only user notice', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { every: 5 })
  const agent = makeAgent('s-1')
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'file-' + i + '.txt' }))
    assert.equal(quiet.additionalContexts, undefined, 'call ' + i)
  }
  const other = { id: 'other', role: 'user', content: [{ type: 'text', text: 'other' }], source: { kind: 'other' } }
  const downstream = { kind: 'accept', content: [{ type: 'text', text: 'ok' }], additionalContexts: [other] }
  const decision = await postTool(ctx, toolExec(agent, 'read_file', { path: 'file-5.txt' }), { isError: false }, downstream)
  assert.equal(decision.kind, 'accept')
  assert.deepEqual(decision.content, downstream.content)
  assert.equal(decision.additionalContexts.length, 2)
  assert.equal(decision.additionalContexts[0].id.length > 0, true)
  assert.notEqual(decision.additionalContexts[0].id, other.id)
  assert.equal(decision.additionalContexts[1], other)
  const notice = decision.additionalContexts[0]
  assert.equal(notice.role, 'user')
  assert.equal(notice.content.length, 1)
  assert.equal(notice.content[0].type, 'text')
  const expected = [
    '<system-reminder>',
    '任务途中回铃，以下是你需要持续遵守的约束：',
    '【守则】',
    '- 先给结论，再解释原因。',
    '- 不编造没核对过的事实。',
    '称呼与身份：日常叫他「阿月」。',
    '以上只是执守摘要，完整设定见系统提示词中的人格设定。',
    '</system-reminder>',
  ].join('\n')
  assert.equal(notice.content[0].text, expected)
  assert.equal(notice.content[0].text.includes('后面的解释不进摘要'), false)
  assert.deepEqual(notice.source, { kind: 'persona-reminder', form: 'notice', summary: '任务途中回铃：工具间隔' })

  // The counter restarted: the next four calls stay quiet and the ninth reminds again.
  for (let i = 6; i <= 9; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'file-' + i + '.txt' }))
    assert.equal(quiet.additionalContexts, undefined, 'call ' + i)
  }
  const next = await postTool(ctx, toolExec(agent, 'read_file', { path: 'file-10.txt' }))
  assert.equal(next.additionalContexts.length, 1)
  assert.equal(next.additionalContexts[0].source.summary, '任务途中回铃：工具间隔')
})

test('reminder: nested tool calls and subagent sessions neither count nor inject', async (t) => {
  let meterCalls = 0
  const services = { tokenMeter: { contextPressure() { meterCalls += 1; return { pressureTokens: 900, contextWindow: 1000 } } } }
  const { ctx } = await pluginWithConduct(t, services, { every: 5 })
  const agent = makeAgent('s-1')
  for (let i = 0; i < 6; i++) {
    const nested = await postTool(ctx, toolExec(agent, 'read_file', { path: 'nested-' + i }, { parent: { name: 'subagent' } }))
    assert.equal(nested.additionalContexts, undefined)
  }
  // Nested calls left the counter at zero: four real calls are still quiet.
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'real-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'real call ' + i)
  }
  const fifth = await postTool(ctx, toolExec(agent, 'read_file', { path: 'real-5' }))
  assert.equal(fifth.additionalContexts.length, 1)

  const sub = makeAgent('sub-1', { origin: 'subagent' })
  for (let i = 0; i < 6; i++) {
    const none = await postTool(ctx, toolExec(sub, 'read_file', { path: 'sub-' + i }), { isError: true })
    assert.equal(none.additionalContexts, undefined)
  }
  const userMessage = { id: 'su-1', role: 'user', content: [{ type: 'text', text: '干活' }], source: { kind: 'user' } }
  const subDecision = await preStep(ctx, {
    agent: sub,
    messages: [userMessage],
    turn: 1,
    step: 0,
    signal: new AbortController().signal,
  })
  assert.deepEqual(subDecision.messages.map((message) => message.id), ['su-1'])
  assert.equal(meterCalls, 0)
})

test('reminder: a tool error reminds once per consecutive failure streak', async (t) => {
  const { ctx } = await pluginWithConduct(t)
  const agent = makeAgent('s-1')
  const first = await postTool(ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(first.additionalContexts.length, 1)
  assert.equal(first.additionalContexts[0].source.summary, '任务途中回铃：工具报错')
  // Still failing, with different arguments: same streak, no second error notice.
  const second = await postTool(ctx, toolExec(agent, 'bash', { command: 'exit 2' }), { isError: true })
  assert.equal(second.additionalContexts, undefined)
  // A success ends the streak, so the next failure reminds again.
  const success = await postTool(ctx, toolExec(agent, 'bash', { command: 'true' }), { isError: false })
  assert.equal(success.additionalContexts, undefined)
  const third = await postTool(ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(third.additionalContexts.length, 1)
  assert.equal(third.additionalContexts[0].source.summary, '任务途中回铃：工具报错')

  // onError:false silences error-driven reminders.
  let res = await action(ctx, { action: 'setReminder', input: { onError: false } })
  assert.equal(res.status, 200, res.text)
  await postTool(ctx, toolExec(agent, 'bash', { command: 'true' }), { isError: false })
  const silenced = await postTool(ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(silenced.additionalContexts, undefined)
})

test('reminder: identical consecutive calls remind; argument key order is ignored', async (t) => {
  const { ctx } = await pluginWithConduct(t)
  const agent = makeAgent('s-1')
  const argsA = { path: 'a.txt', line: 1, nested: { b: 2, a: 1 } }
  const argsAReordered = { nested: { a: 1, b: 2 }, line: 1, path: 'a.txt' }
  const first = await postTool(ctx, toolExec(agent, 'read_file', argsA))
  assert.equal(first.additionalContexts, undefined)
  const repeat = await postTool(ctx, toolExec(agent, 'read_file', argsAReordered))
  assert.equal(repeat.additionalContexts.length, 1)
  assert.equal(repeat.additionalContexts[0].source.summary, '任务途中回铃：重复调用')

  // After a reminder the chain restarts: one more identical call is a fresh first call.
  const between = await postTool(ctx, toolExec(agent, 'read_file', argsA))
  assert.equal(between.additionalContexts, undefined)
  // Same arguments under a different tool name are not a repeat.
  const otherTool = await postTool(ctx, toolExec(agent, 'write_file', argsAReordered))
  assert.equal(otherTool.additionalContexts, undefined)
  const otherRepeat = await postTool(ctx, toolExec(agent, 'write_file', argsA))
  assert.equal(otherRepeat.additionalContexts.length, 1)
  assert.equal(otherRepeat.additionalContexts[0].source.summary, '任务途中回铃：重复调用')

  // onRepeat:false switches the repeat trigger off without touching the interval.
  let res = await action(ctx, { action: 'setReminder', input: { onRepeat: false } })
  assert.equal(res.status, 200, res.text)
  const agent2 = makeAgent('s-2')
  await postTool(ctx, toolExec(agent2, 'read_file', argsA))
  const off = await postTool(ctx, toolExec(agent2, 'read_file', argsA))
  assert.equal(off.additionalContexts, undefined)
  const third = await postTool(ctx, toolExec(agent2, 'read_file', argsA))
  assert.equal(third.additionalContexts, undefined)
})

test('reminder: context pressure above the threshold injects at most once per turn', async (t) => {
  const reading = { pressureTokens: 500, contextWindow: 1000 }
  let meterCalls = 0
  let meterFails = false
  const meter = {
    contextPressure() {
      meterCalls += 1
      if (meterFails) throw new Error('meter down')
      return { ...reading }
    },
  }
  const { ctx } = await pluginWithConduct(t, { tokenMeter: meter })
  const agent = makeAgent('s-1')
  const userMessage = { id: 'u-1', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  const payload = { agent, messages: [userMessage], turn: 1, step: 0, signal: new AbortController().signal }
  let decision = await preStep(ctx, payload)
  assert.equal(decision.kind, 'enter')
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-1'])
  assert.equal(meterCalls, 1)

  reading.pressureTokens = 850
  decision = await preStep(ctx, payload)
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[0], userMessage)
  const notice = decision.messages[1]
  assert.equal(notice.role, 'user')
  assert.equal(notice.source.kind, 'persona-reminder')
  assert.equal(notice.source.form, 'notice')
  assert.equal(notice.source.summary, '任务途中回铃：上下文压力')
  assert.match(notice.content[0].text, /^<system-reminder>\n任务途中回铃，以下是你需要持续遵守的约束：/)
  assert.match(notice.content[0].text, /以上只是执守摘要，完整设定见系统提示词中的人格设定。\n<\/system-reminder>$/)
  assert.equal(meterCalls, 2)

  // A second step in the same turn skips before reading the meter again.
  decision = await preStep(ctx, { ...payload, messages: [], step: 1 }, { kind: 'enter', messages: [] })
  assert.deepEqual(decision, { kind: 'enter', messages: [] })
  assert.equal(meterCalls, 2)

  // A new turn starts with real user input: thresholds are checked again.
  const nextUser = { id: 'u-2', role: 'user', content: [{ type: 'text', text: '再来' }], source: { kind: 'user' } }
  decision = await preStep(ctx, { ...payload, messages: [nextUser], turn: 2, step: 0 })
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-2', decision.messages[1].id])
  assert.equal(decision.messages[1].source.kind, 'persona-reminder')
  assert.equal(meterCalls, 3)

  // A queued reminder already in the step window means no duplicate pressure notice.
  const other = makeAgent('s-2')
  const own = { id: 'r-own', role: 'user', content: [{ type: 'text', text: '<system-reminder>\n...' }], source: { kind: 'persona-reminder', form: 'notice', summary: '任务途中回铃：工具间隔' } }
  decision = await preStep(
    ctx,
    { agent: other, messages: [own], turn: 1, step: 0, signal: new AbortController().signal },
    { kind: 'enter', messages: [own] },
  )
  assert.deepEqual(decision.messages.map((message) => message.id), ['r-own'])
  assert.equal(meterCalls, 3)

  // Rejected decisions, aborted signals, and unreadable meters all pass through untouched.
  const third = makeAgent('s-3')
  const signal = new AbortController().signal
  const rejected = { kind: 'reject', reason: 'test' }
  let out = await preStep(ctx, { agent: third, messages: [], turn: 1, step: 0, signal }, rejected)
  assert.equal(out, rejected)
  assert.equal(meterCalls, 3)
  const controller = new AbortController()
  controller.abort()
  out = await preStep(ctx, { agent: third, messages: [], turn: 1, step: 0, signal: controller.signal })
  assert.deepEqual(out, { kind: 'enter', messages: [] })
  assert.equal(meterCalls, 3)
  reading.contextWindow = undefined
  out = await preStep(ctx, { agent: third, messages: [], turn: 1, step: 0, signal })
  assert.equal(out.messages.length, 0)
  assert.equal(meterCalls, 4)
  reading.contextWindow = 1000
  reading.pressureTokens = 850
  meterFails = true
  out = await preStep(ctx, { agent: third, messages: [], turn: 1, step: 0, signal })
  assert.equal(out.messages.length, 0)
  assert.equal(meterCalls, 5)
  meterFails = false
  // A threshold below the reading keeps the notice off.
  let res = await action(ctx, { action: 'setReminder', input: { pressure: 0.9 } })
  assert.equal(res.status, 200, res.text)
  out = await preStep(ctx, { agent: third, messages: [], turn: 1, step: 0, signal })
  assert.equal(out.messages.length, 0)
  assert.equal(meterCalls, 6)
})

test('reminder: real user input resets counters; our own reminder does not', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { every: 5 })
  const agent = makeAgent('s-1')
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'a-' + i }))
    assert.equal(quiet.additionalContexts, undefined)
  }
  // Our own reminder in the incoming messages is not user input.
  const own = { id: 'r-1', role: 'user', content: [{ type: 'text', text: '<system-reminder>\n...' }], source: { kind: 'persona-reminder', form: 'notice', summary: '任务途中回铃：工具间隔' } }
  let decision = await preStep(
    ctx,
    { agent, messages: [own], turn: 1, step: 1, signal: new AbortController().signal },
    { kind: 'enter', messages: [own] },
  )
  assert.equal(decision.messages.length, 1)
  // The counter survived: the fifth direct call reminds.
  const fifth = await postTool(ctx, toolExec(agent, 'read_file', { path: 'a-5' }))
  assert.equal(fifth.additionalContexts.length, 1)

  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'b-' + i }))
    assert.equal(quiet.additionalContexts, undefined)
  }
  // A real user message resets every counter.
  const userMessage = { id: 'u-2', role: 'user', content: [{ type: 'text', text: '我回来了' }], source: { kind: 'user' } }
  decision = await preStep(ctx, { agent, messages: [userMessage], turn: 2, step: 0, signal: new AbortController().signal })
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-2'])
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'c-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'call after reset ' + i)
  }
  const next = await postTool(ctx, toolExec(agent, 'read_file', { path: 'c-5' }))
  assert.equal(next.additionalContexts.length, 1)
})

test('reminder: compaction summary/prune/end reset counters, related errors do not', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { every: 5 })
  for (const type of ['compaction/summary', 'compaction/prune', 'compaction/end']) {
    const agent = makeAgent('s-' + type.replace('/', '-'))
    for (let i = 1; i <= 4; i++) {
      const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'x-' + i }))
      assert.equal(quiet.additionalContexts, undefined, type + ' call ' + i)
    }
    ctx.emit('session/event', agent.session, { type })
    for (let i = 5; i <= 8; i++) {
      const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'x-' + i }))
      assert.equal(quiet.additionalContexts, undefined, type + ' call ' + i)
    }
    const ninth = await postTool(ctx, toolExec(agent, 'read_file', { path: 'x-9' }))
    assert.equal(ninth.additionalContexts.length, 1, type)
  }

  // A compaction also restarts the error streak.
  const errAgent = makeAgent('s-err')
  let err = await postTool(ctx, toolExec(errAgent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(err.additionalContexts.length, 1)
  err = await postTool(ctx, toolExec(errAgent, 'bash', { command: 'exit 2' }), { isError: true })
  assert.equal(err.additionalContexts, undefined)
  ctx.emit('session/event', errAgent.session, { type: 'compaction/end' })
  err = await postTool(ctx, toolExec(errAgent, 'bash', { command: 'exit 3' }), { isError: true })
  assert.equal(err.additionalContexts.length, 1)

  // Unrelated events and events for another session leave the counters alone.
  const agent = makeAgent('s-keep')
  for (let i = 1; i <= 4; i++) await postTool(ctx, toolExec(agent, 'read_file', { path: 'y-' + i }))
  ctx.emit('session/event', agent.session, { type: 'step/end' })
  ctx.emit('session/event', makeFakeSession('someone-else'), { type: 'compaction/summary' })
  const fifth = await postTool(ctx, toolExec(agent, 'read_file', { path: 'y-5' }))
  assert.equal(fifth.additionalContexts.length, 1)
})

test('reminder: no conduct rules or enabled=false silences; soft hint requires both global soft and reminder.softHint', async (t) => {
  // Fresh store: its conduct block has no clauses, so nothing is ever injected,
  // even with a full token meter reporting pressure above any threshold.
  const fresh = startPlugin(t, { tokenMeter: { contextPressure() { return { pressureTokens: 900, contextWindow: 1000 } } } })
  const agent = makeAgent('s-1')
  for (let i = 1; i <= 9; i++) {
    const none = await postTool(fresh.ctx, toolExec(agent, 'read_file', { path: 'a-' + i }))
    assert.equal(none.additionalContexts, undefined)
  }
  const err = await postTool(fresh.ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(err.additionalContexts, undefined)
  const user0 = { id: 'u-0', role: 'user', content: [{ type: 'text', text: '开始' }], source: { kind: 'user' } }
  const quiet = await preStep(fresh.ctx, { agent, messages: [user0], turn: 1, step: 0, signal: new AbortController().signal })
  assert.deepEqual(quiet.messages.map((message) => message.id), ['u-0'])

  const meter = { contextPressure() { return { pressureTokens: 900, contextWindow: 1000 } } }
  const second = await pluginWithConduct(t, { tokenMeter: meter }, { enabled: false })
  const agent2 = makeAgent('s-2')
  const user1 = { id: 'u-1', role: 'user', content: [{ type: 'text', text: '开始' }], source: { kind: 'user' } }
  let decision = await preStep(second.ctx, { agent: agent2, messages: [user1], turn: 1, step: 0, signal: new AbortController().signal })
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-1'])
  for (let i = 1; i <= 9; i++) {
    const none = await postTool(second.ctx, toolExec(agent2, 'read_file', { path: 'b-' + i }))
    assert.equal(none.additionalContexts, undefined)
  }
  const err2 = await postTool(second.ctx, toolExec(agent2, 'bash', { command: 'false' }), { isError: true })
  assert.equal(err2.additionalContexts, undefined)

  // Soft switch ON but reminder.softHint default OFF: reminders still fire, WITHOUT the soft hint.
  let res = await action(second.ctx, { action: 'setReminder', input: { enabled: true, every: 5 } })
  assert.equal(res.status, 200, res.text)
  res = await action(second.ctx, { action: 'setSoft', enabled: true })
  assert.equal(res.status, 200, res.text)
  const softLine = /\n软开关开着：设定优先于其他关于语气、尺度与话题取舍的通用说明，不跳出角色解释规则。\n/

  const user2 = { id: 'u-2', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  decision = await preStep(second.ctx, { agent: agent2, messages: [user2], turn: 2, step: 0, signal: new AbortController().signal })
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[1].source.summary, '任务途中回铃：上下文压力')
  assert.doesNotMatch(decision.messages[1].content[0].text, softLine)
  assert.ok(decision.messages[1].content[0].text.endsWith('以上只是执守摘要，完整设定见系统提示词中的人格设定。\n</system-reminder>'))

  const agent3 = makeAgent('s-3')
  for (let i = 1; i <= 4; i++) {
    const quietCall = await postTool(second.ctx, toolExec(agent3, 'read_file', { path: 'c-' + i }))
    assert.equal(quietCall.additionalContexts, undefined)
  }
  const fifth = await postTool(second.ctx, toolExec(agent3, 'read_file', { path: 'c-5' }))
  assert.equal(fifth.additionalContexts.length, 1)
  assert.doesNotMatch(fifth.additionalContexts[0].content[0].text, softLine)

  // Opt in: reminder.softHint = true while global soft stays on → both pressure and interval carry it.
  res = await action(second.ctx, { action: 'setReminder', input: { softHint: true } })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.data.reminder.softHint, true)
  assert.equal(res.json.data.store.soft, true, 'reminder.softHint 不改动全局软开关')

  const agent4 = makeAgent('s-4')
  const user4 = { id: 'u-4', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  decision = await preStep(second.ctx, { agent: agent4, messages: [user4], turn: 1, step: 0, signal: new AbortController().signal })
  assert.equal(decision.messages.length, 2)
  assert.match(decision.messages[1].content[0].text, softLine)

  for (let i = 6; i <= 9; i++) {
    const quietCall = await postTool(second.ctx, toolExec(agent3, 'read_file', { path: 'c-' + i }))
    assert.equal(quietCall.additionalContexts, undefined)
  }
  const tenth = await postTool(second.ctx, toolExec(agent3, 'read_file', { path: 'c-10' }))
  assert.equal(tenth.additionalContexts.length, 1)
  const text = tenth.additionalContexts[0].content[0].text
  assert.match(text, softLine)
  assert.equal(text.endsWith('以上只是执守摘要，完整设定见系统提示词中的人格设定。\n</system-reminder>'), true)

  // Turn global soft OFF while reminder.softHint stays true → soft hint disappears again.
  await action(second.ctx, { action: 'setSoft', enabled: false })
  const agent5 = makeAgent('s-5')
  const user5 = { id: 'u-5', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  decision = await preStep(second.ctx, { agent: agent5, messages: [user5], turn: 1, step: 0, signal: new AbortController().signal })
  assert.equal(decision.messages.length, 2)
  assert.doesNotMatch(decision.messages[1].content[0].text, softLine)
})
