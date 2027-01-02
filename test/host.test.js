// Host-level tests: the real Cordis service and Remote result contract,
// persistence, scope precedence, archive pruning and subagent guards.
// The session/prompt/event services are fixtures; no DSH profile is needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

import { apply, inject, CONTEXT_NAME, CONTEXT_ORDER } from '../lib/index.js'
import { createDefaultStore, SOFT_TEXT } from '../lib/model.js'
import { REMOTE_NAMESPACE } from '../lib/typert.host.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'persona-composer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFakeSession(id, extra = {}) {
  return { header: { id, cwd: 'C:\\work\\proj', createdAt: 1, updatedAt: 1, ...extra } }
}

async function makeCtx(t, services, statePath) {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const state = {
    contexts: [],
    listeners: new Map(),
    registrations: [],
    emitted: [],
    statePath,
  }
  const hooks = {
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
  }
  await root.plugin((ctx) => {
    for (const [name, service] of Object.entries(services)) ctx.provide(name, service)
    ctx.provide('systemPrompt', {
      context(entry) {
        state.contexts.push(entry)
        return () => {
          const index = state.contexts.indexOf(entry)
          if (index >= 0) state.contexts.splice(index, 1)
        }
      },
    })
  })
  const fiber = root.plugin({ inject, apply: (ctx, config) => apply(ctx.extend(hooks), config) }, { statePath })
  await fiber
  const owner = root.extend({ invocation: { peer: { principal: { kind: 'owner' } } } })
  return { root, state, fiber, emit: hooks.emit, remote: owner.get(REMOTE_NAMESPACE) }
}

async function startPlugin(t, services = {}) {
  const dir = makeTempDir(t)
  const statePath = path.join(dir, 'nested', 'store.json')
  const ctx = await makeCtx(t, services, statePath)
  return { ctx, statePath, dir }
}

async function callRemote(api, method, input) {
  // The Gateway adds the RemoteResult envelope. Status below is a test
  // shorthand for the business error detail, not an HTTP response code.
  try {
    return { ok: true, value: await api[method](input), status: 200 }
  } catch (error) {
    if (!(error instanceof RemoteError)) throw error
    return { ok: false, error, status: error.details?.status, text: error.message }
  }
}

const action = (ctx, body) => callRemote(ctx.remote, 'action', body)
const getState = (ctx, query) => callRemote(ctx.remote, 'getState', query)
const getPreview = (ctx, query) => callRemote(ctx.remote, 'preview', query)

test('apply registers one prompt context and an unloadable Remote service, without WebServer', async (t) => {
  const { ctx } = await startPlugin(t)
  assert.equal(ctx.state.contexts.length, 1)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.name, CONTEXT_NAME)
  assert.equal(entry.order, CONTEXT_ORDER)
  assert.equal(entry.required, true)
  assert.equal(entry.interpolate, false)
  assert.equal(typeof entry.text, 'function')
  assert.deepEqual(inject, ['systemPrompt'])
  for (const method of ['getState', 'preview', 'action']) {
    assert.equal(typeof ctx.remote[method], 'function')
  }
  await ctx.fiber.dispose()
  assert.equal(ctx.root.get(REMOTE_NAMESPACE), undefined)
  assert.equal(ctx.state.contexts.length, 0)
})

test('默认存储：空人格、clausesOn 全关、软开关与回铃都关闭', async (t) => {
  const { ctx } = await startPlugin(t)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({}), '', '默认没有任何生效条例，人格为空')
  const res = await getState(ctx)
  assert.equal(res.status, 200)
  assert.equal(res.ok, true)
  assert.equal(res.value.store.soft, false)
  assert.equal(res.value.store.version, 2, '存储版本为 2')
  assert.equal(res.value.meta.version, 2)
  assert.equal(res.value.store.blocks.filter((b) => b.builtin).length, 6)
  assert.equal(res.value.store.blocks.every((block) => block.clauses.length === 0), true, '内置板块默认没有条例')
  // 默认全关：全局与四个内置模式都是空启用列表，板块成员关系保持默认。
  assert.deepEqual(res.value.store.global, { modeId: 'mode-work', added: [], removed: [], clausesOn: [] })
  assert.deepEqual(res.value.store.modes.map((mode) => [mode.id, mode.blocks, mode.clausesOn]), [
    ['mode-work', ['soul', 'identity', 'personality', 'user', 'conduct'], []],
    ['mode-lite', ['soul', 'identity', 'personality', 'user'], []],
    ['mode-roleplay', ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'], []],
    ['mode-custom', [], []],
  ])
  // 回铃默认：关闭、内容为空、两个「主动触发」开关也都是 false。
  assert.deepEqual(res.value.store.reminder, {
    enabled: false,
    every: 8,
    pressure: 0.6,
    onRepeat: false,
    onError: false,
    softHint: false,
    content: { blocks: [], clausesOn: [] },
  }, '回铃默认关闭且没有默认内容')
  assert.equal(res.value.meta.presets.length, 0)
  assert.equal(res.value.meta.sessions.length, 0)
  assert.equal(res.value.preview, null)
  assert.equal('statePath' in res.value.meta, false, 'getState meta must not leak local filesystem path')
})

test('完整生命周期：板块、模式、作用域、预设与软开关都落盘为 version 2', async (t) => {
  const sessions = new Map([['s-1', makeFakeSession('s-1')]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: { list: async () => [{ id: 'p-alpha', name: 'Alpha' }], presetForSession: () => 'p-alpha' },
  }
  const { ctx, statePath } = await startPlugin(t, services)

  // 1. 新建板块：条例没有 enabled 字段，传了也会被忽略且不丢条例
  let res = await action(ctx, {
    action: 'saveBlock',
    input: {
      title: '风格',
      description: '回答风格',
      clauses: [{ text: '说话简短有力。' }, { text: '多用比喻。', enabled: false }],
    },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.ok, true)
  const customBlock = res.value.block
  assert.equal(customBlock.builtin, false)
  assert.equal(customBlock.clauses.length, 2, 'enabled:false 不会让条例被丢弃')
  assert.equal('enabled' in customBlock.clauses[0], false, '条例不含 enabled 字段')
  assert.equal('enabled' in customBlock.clauses[1], false, 'enabled:false 被忽略')
  // 新增条例不会自动入选任何启用列表：默认仍然全关
  assert.deepEqual(res.value.store.global.clausesOn, [])
  assert.deepEqual(res.value.store.modes.map((mode) => mode.clausesOn), [[], [], [], []])

  // error path
  res = await action(ctx, { action: 'saveBlock', input: { title: '   ' } })
  assert.equal(res.status, 400)
  assert.equal(res.ok, false)
  assert.match(res.error.message, /不能为空/)

  // 2. add clauses to a builtin block
  res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: '先给结论，再补理由。' }] },
  })
  assert.equal(res.status, 200, res.text)
  const personalityClause = res.value.block.clauses[0]

  // 3. custom mode referencing builtin + custom block
  res = await action(ctx, {
    action: 'saveMode',
    input: { name: '我的模式', blocks: ['soul', 'personality', customBlock.id] },
  })
  assert.equal(res.status, 200, res.text)
  const customMode = res.value.mode
  assert.equal(customMode.builtin, false)
  assert.deepEqual(customMode.clausesOn, [], '新建模式默认没有启用条例')

  // rename/update mode
  res = await action(ctx, {
    action: 'saveMode',
    input: { id: customMode.id, name: '我的模式2', blocks: ['soul', 'personality', customBlock.id] },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.mode.name, '我的模式2')

  // 4. 全局层：自定义模式 + 只启用「先给结论」这一条
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: customMode.id, clausesOn: [personalityClause.id] },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.global.modeId, customMode.id)
  assert.deepEqual(res.value.store.global.clausesOn, [personalityClause.id])

  // 5. project scope, without merging global
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'project', cwd: 'C:\\work\\proj' },
    scope: { modeId: 'mode-lite', merge: { global: false } },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.projects['c:/work/proj'].modeId, 'mode-lite')

  // 6. 会话层：启用自定义板块的第一条，并 merge 项目层与全局层
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-1' },
    scope: {
      modeId: 'mode-custom',
      added: ['personality', customBlock.id],
      clausesOn: [customBlock.clauses[0].id],
      merge: { project: true, global: true },
    },
  })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.store.sessions['s-1'].merge, { project: true, global: true })
  assert.deepEqual(res.value.store.sessions['s-1'].clausesOn, [customBlock.clauses[0].id])

  // 7. preset pin
  res = await action(ctx, { action: 'savePreset', presetId: 'p-beta', modeId: 'mode-roleplay' })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.presets['p-beta'].modeId, 'mode-roleplay')

  // 8. soft switch
  res = await action(ctx, { action: 'setSoft', enabled: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.soft, true)

  // --- rendered text ---
  const entry = ctx.state.contexts[0]
  const session = sessions.get('s-1')
  const text = entry.text({ session })
  // 会话层先出（风格第一条），再 merge 进全局层启用的个性条例；
  // 「多用比喻。」没进任何 clausesOn，因此不会注入。
  assert.equal(
    text,
    '# 人格设定\n\n## 风格\n\n- 说话简短有力。\n\n## 个性\n\n- 先给结论，再补理由。\n\n' + SOFT_TEXT,
  )

  // 预设只是兜底：全局已有生效条例时全局赢，预设不注入
  const presetOnly = entry.text({ presetId: 'p-beta', cwd: 'C:\\elsewhere' })
  assert.equal(presetOnly, '# 人格设定\n\n## 个性\n\n- 先给结论，再补理由。\n\n' + SOFT_TEXT)
  assert.equal(presetOnly.includes('说话简短'), false)
  assert.equal(presetOnly.includes('## 风格'), false)

  // --- persistence ---
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.version, 2, '落盘版本为 2')
  assert.equal(onDisk.soft, true)
  assert.deepEqual(onDisk.global.clausesOn, [personalityClause.id])
  assert.deepEqual(onDisk.sessions['s-1'].clausesOn, [customBlock.clauses[0].id])
  assert.deepEqual(onDisk.modes.find((m) => m.id === customMode.id).clausesOn, [])
  assert.equal(onDisk.modes.find((m) => m.id === customMode.id).name, '我的模式2')
  assert.equal(onDisk.blocks.find((b) => b.id === customBlock.id).clauses[0].text, '说话简短有力。')
  assert.equal('enabled' in onDisk.blocks.find((b) => b.id === customBlock.id).clauses[1], false)

  // reload through a fresh host
  const ctx2 = await makeCtx(t, services, statePath)
  const entry2 = ctx2.state.contexts[0]
  assert.equal(entry2.text({ session }), text)
})

test('preview 按 cwd 组合人格：条例必须进入 clausesOn 才生效', async (t) => {
  const { ctx } = await startPlugin(t)
  let saved = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句话。' }] } })
  assert.equal(saved.status, 200, saved.text)
  const clauseId = saved.value.block.clauses[0].id

  // 只保存条例、还没启用：预览为空（默认全关）
  const query = { cwd: 'C:\\work\\proj' }
  let res = await getPreview(ctx, query)
  assert.equal(res.status, 200)
  assert.equal(res.value.text, '')
  assert.equal(res.value.source, 'global')

  saved = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', clausesOn: [clauseId] },
  })
  assert.equal(saved.status, 200, saved.text)

  res = await getPreview(ctx, query)
  assert.equal(res.status, 200)
  assert.equal(res.ok, true)
  assert.equal(res.value.text, '# 人格设定\n\n## Soul\n\n- 底色一句话。')
  assert.equal(res.value.source, 'global')

  // getState with a scope includes the same preview.
  res = await getState(ctx, query)
  assert.equal(res.status, 200)
  assert.equal(res.value.preview.text, '# 人格设定\n\n## Soul\n\n- 底色一句话。')
  assert.equal(res.value.preview.source, 'global')
})

test('预设只是兜底：全局无生效条例时才走预设，全局有条例时预设不注入', async (t) => {
  const { ctx } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const soulClause = res.value.block.clauses[0].id
  res = await action(ctx, { action: 'saveBlock', input: { id: 'covenant', title: '约定', clauses: [{ text: '约定一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const covenantClause = res.value.block.clauses[0].id
  // 预设绑定角色扮演模式，并让该模式启用「约定」这一条
  res = await action(ctx, {
    action: 'saveMode',
    input: { id: 'mode-roleplay', name: '角色扮演模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'], clausesOn: [covenantClause] },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'savePreset', presetId: 'p-beta', modeId: 'mode-roleplay' })
  assert.equal(res.status, 200, res.text)

  // 全局默认全关：会话/项目/全局都没有生效条例，预设成为唯一来源
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({ presetId: 'p-beta', cwd: 'C:\\elsewhere' }), '# 人格设定\n\n## 约定\n\n- 约定一句。')
  let pv = await getPreview(ctx, { presetId: 'p-beta' })
  assert.equal(pv.status, 200)
  assert.equal(pv.value.source, 'preset')
  assert.equal(pv.value.text, '# 人格设定\n\n## 约定\n\n- 约定一句。')
  // 预设层排在最前（兜底但先出内容），全局层仍然被记录
  assert.deepEqual(pv.value.layers.map((layer) => layer.kind), ['preset', 'global'])

  // 全局一旦有生效条例，全局赢，预设不再注入
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work', clausesOn: [soulClause] } })
  assert.equal(res.status, 200, res.text)
  assert.equal(entry.text({ presetId: 'p-beta', cwd: 'C:\\elsewhere' }), '# 人格设定\n\n## Soul\n\n- 底色一句。')
  pv = await getPreview(ctx, { presetId: 'p-beta' })
  assert.equal(pv.value.source, 'global')
  assert.equal(pv.value.text, '# 人格设定\n\n## Soul\n\n- 底色一句。')
  assert.equal(pv.value.text.includes('约定一句。'), false)

  // 项目层存在但同样没有生效条例时，仍然回落到预设
  res = await action(ctx, { action: 'clearScope', target: { kind: 'global' } })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'saveScope', target: { kind: 'project', cwd: 'C:\\work\\proj' }, scope: { modeId: 'mode-lite' } })
  assert.equal(res.status, 200, res.text)
  assert.equal(entry.text({ presetId: 'p-beta', cwd: 'C:\\work\\proj' }), '# 人格设定\n\n## 约定\n\n- 约定一句。')
  pv = await getPreview(ctx, { presetId: 'p-beta', cwd: 'C:\\work\\proj' })
  assert.equal(pv.value.source, 'preset')
})

test('只带 clausesOn 的作用域不算空层：它遮蔽下层，而不是被忽略', async (t) => {
  const sessions = new Map([['s-c', makeFakeSession('s-c')]])
  const { ctx } = await startPlugin(t, { sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] } })
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const soulClause = res.value.block.clauses[0].id
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work', clausesOn: [soulClause] } })
  assert.equal(res.status, 200, res.text)
  // 会话层只带 clausesOn，没有 modeId / added / removed / merge
  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-c' }, scope: { clausesOn: [soulClause] } })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.store.sessions['s-c'], {
    modeId: null,
    added: [],
    removed: [],
    clausesOn: [soulClause],
    merge: { project: false, global: false },
  })
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({ session: sessions.get('s-c') }), '', '会话层非空但没有生效板块，也不 merge 全局')

  // 清空成真正的空层后，回落到全局
  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-c' }, scope: {} })
  assert.equal(res.status, 200, res.text)
  assert.equal(entry.text({ session: sessions.get('s-c') }), '# 人格设定\n\n## Soul\n\n- 底色一句。')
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
  const { ctx } = await startPlugin(t, services)

  let res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'child-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 400)
  assert.match(res.error.message, /子代理/)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'dead-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 404)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'arch-1' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 409)
  assert.match(res.error.message, /归档/)

  res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'parent-1' }, scope: { modeId: 'mode-lite' } })
  assert.equal(res.status, 200, res.text)

  // give the shared builtin block some text so the inherited scope renders
  res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const soulClauseId = res.value.block.clauses[0].id
  // 会话层启用这条条例（新的 clausesOn 语义：选了板块还要选条例）
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 'parent-1' },
    scope: { modeId: 'mode-lite', clausesOn: [soulClauseId] },
  })
  assert.equal(res.status, 200, res.text)

  // state lists only configurable live non-subagent, non-archived sessions
  res = await getState(ctx)
  const ids = res.value.meta.sessions.map((s) => s.id)
  assert.deepEqual(ids, ['parent-1'])
  assert.equal(res.value.meta.sessions[0].presetId, null)

  // subagent inherits the parent's private scope when rendered
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({ session: child }), entry.text({ session: parent }))
  assert.equal(entry.text({ session: child }), '# 人格设定\n\n## Soul\n\n- 底色一句。')
})

test('state lists persisted sessions from the official list, with titles and recency order', async (t) => {
  const live = makeFakeSession('s-live', { cwd: 'C:\\work\\proj' })
  const sessions = new Map([['s-live', live]])
  const headers = new Map([
    ['s-cold', { id: 's-cold', cwd: 'C:\\work\\other', createdAt: 10, agentPreset: 'p-cold' }],
    ['s-old', { id: 's-old', cwd: 'C:\\work\\old', createdAt: 5 }],
    ['s-arch', { id: 's-arch', cwd: 'C:\\work\\arch', createdAt: 20 }],
    ['s-sub', { id: 's-sub', cwd: 'C:\\work\\sub', createdAt: 30, origin: 'subagent' }],
    ['s-blank', { id: 's-blank', cwd: 'C:\\work\\blank', createdAt: 40 }],
  ])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    workspaceRegistry: { archivedSessionIds: ['s-arch'], headers, list: async () => [] },
    sessionController: {
      list: async () => ({
        items: [
          { sessionId: 's-blank', updatedAt: 400, cwd: 'C:\\work\\blank', blank: true },
          { sessionId: 's-sub', updatedAt: 300, cwd: 'C:\\work\\sub', origin: 'subagent' },
          { sessionId: 's-arch', updatedAt: 200, cwd: 'C:\\work\\arch' },
          { sessionId: 's-cold', updatedAt: 100, cwd: 'C:\\work\\other', projections: { values: { title: '冷会话标题' } } },
          { sessionId: 's-live', updatedAt: 50, cwd: 'C:\\work\\proj' },
          { sessionId: 's-old', updatedAt: 20, cwd: 'C:\\work\\old' },
        ],
      }),
    },
  }
  const { ctx } = await startPlugin(t, services)

  const res = await getState(ctx)
  assert.equal(res.status, 200, res.text)
  const rows = res.value.meta.sessions
  // archived, subagent and never-started (blank) rows are dropped; the rest keep the official recency order
  assert.deepEqual(rows.map((row) => row.id), ['s-cold', 's-live', 's-old'])
  assert.equal(rows[0].title, '冷会话标题')
  assert.equal(rows[0].live, false)
  assert.equal(rows[0].presetId, 'p-cold')
  assert.equal(rows[1].live, true)
  assert.equal(res.value.meta.sessionsTotal, 3)
  assert.equal(res.value.meta.sessionsBlank, 1, 'never-started sessions are counted, not offered')
  assert.equal(res.value.meta.sessionsTruncated, false)

  // a persisted session can be configured even though it is not in the live store
  const saved = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-cold' }, scope: { modeId: 'mode-lite' } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.value.store.sessions['s-cold'].modeId, 'mode-lite')
})

test('archiving a session prunes its private scope immediately and on next start', async (t) => {
  const s1 = makeFakeSession('s-arch')
  const sessions = new Map([[s1.header.id, s1]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    workspaceRegistry: { archivedSessionIds: [], list: async () => [] },
  }
  const { ctx, statePath } = await startPlugin(t, services)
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
  assert.deepEqual(after.value.store.sessions, {})

  // startup pruning: write a store containing an archived session id
  writeFileSync(statePath, JSON.stringify({ ...createDefaultStore(), sessions: { 's-arch': { modeId: 'mode-roleplay', added: [], removed: [], clausesOn: [], merge: { project: false, global: false } } } }))
  services.workspaceRegistry.archivedSessionIds = ['s-arch']
  const ctx2 = await makeCtx(t, services, statePath)
  assert.equal(ctx2.state.contexts[0].text({ session: s1 }), '')
  const reread = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(reread.sessions['s-arch'], undefined)
})

test('deleting sessions prunes their private scopes in batch and survives restart', async (t) => {
  const services = { workspaceRegistry: { archivedSessionIds: [], list: async () => [] } }
  const { ctx, statePath } = await startPlugin(t, services)
  for (const id of ['del-a', 'del-b', 'keep']) {
    const res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: id }, scope: { modeId: 'mode-roleplay' } })
    assert.equal(res.status, 200, res.text)
  }

  // 批量删除事件（含重复 id）：只清被删的，未删的必须留下
  ctx.emit('workspace/session-deleted', { sessionIds: ['del-a', 'del-b', 'del-a'] })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(Object.keys(onDisk.sessions), ['keep'], '被删会话的私有层应落盘清除')
  const after = await getState(ctx)
  assert.deepEqual(Object.keys(after.value.store.sessions), ['keep'])

  // 空/畸形载荷不得抛错，也不得误删
  ctx.emit('workspace/session-deleted', {})
  ctx.emit('workspace/session-deleted', { sessionIds: 'del-a' })
  ctx.emit('workspace/session-deleted', { sessionIds: [1, null] })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const stable = await getState(ctx)
  assert.deepEqual(Object.keys(stable.value.store.sessions), ['keep'])
})

test('session-deleted 监听把清理 promise 交回官方，空载荷不产生 promise', async (t) => {
  const services = { workspaceRegistry: { archivedSessionIds: [], list: async () => [] } }
  const { ctx, statePath } = await startPlugin(t, services)
  const res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 'del-p' }, scope: { modeId: 'mode-roleplay' } })
  assert.equal(res.status, 200, res.text)

  const listeners = ctx.state.listeners.get('workspace/session-deleted') ?? []
  assert.equal(listeners.length, 1, '删除监听必须注册且只注册一次')
  const onDeleted = listeners[0]

  // 官方 announceDeletion 在 gone 为空时根本不派发；畸形/空载荷也不该产生 promise
  assert.equal(onDeleted({}), undefined)
  assert.equal(onDeleted({ sessionIds: [] }), undefined)
  assert.equal(onDeleted({ sessionIds: [1, null] }), undefined)

  // 官方 ctx.parallel 不等待监听但会记录 rejection，所以必须交回 promise
  const pending = onDeleted({ sessionIds: ['del-p'] })
  assert.ok(pending && typeof pending.then === 'function', '监听必须交回 promise，Host 才能记录清理失败')
  await pending
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.sessions['del-p'], undefined, 'await 交回的 promise 后私有层必须已落盘清除')
})

test('归档清理落盘失败时：回退只在队列内发布，后续变更不丢', async (t) => {
  const services = { workspaceRegistry: { archivedSessionIds: [], list: async () => [] } }
  const { ctx, statePath } = await startPlugin(t, services)
  let res = await action(ctx, { action: 'saveScope', target: { kind: 'session', sessionId: 's-fail' }, scope: { modeId: 'mode-roleplay' } })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'saveBlock', input: { title: '并发板块', clauses: [{ text: '一句。' }] } })
  assert.equal(res.status, 200, res.text)

  // 制造一次真实落盘失败：把状态文件换成同名目录，写入/rename 必然失败
  rmSync(statePath)
  mkdirSync(statePath)
  services.workspaceRegistry.archivedSessionIds = ['s-fail']
  ctx.emit('workspace/session-archived', { sessionId: 's-fail' })
  await new Promise((resolve) => setTimeout(resolve, 50))

  // 失败回退仍须剪掉内存中的会话层，且不得把写队列毒死
  const mid = await getState(ctx)
  assert.equal(mid.value.store.sessions['s-fail'], undefined, '写入失败也要在队列内发布剪枝结果')

  // 恢复可写：后续变更必须成功，且剪枝结果不能把它冲掉
  rmSync(statePath, { recursive: true, force: true })
  res = await action(ctx, { action: 'saveBlock', input: { title: '恢复后板块', clauses: [{ text: '二句。' }] } })
  assert.equal(res.status, 200, res.text)
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.sessions['s-fail'], undefined, '剪枝结果不得被后续写入覆盖回去')
  assert.ok(onDisk.blocks.some((block) => block.title === '恢复后板块'), '失败之后的变更必须落盘')
  assert.ok(onDisk.blocks.some((block) => block.title === '并发板块'), '失败之前的变更不得丢失')
})

test('deleteBlock, deleteMode, resetBuiltinMode and clearScope work and respect references', async (t) => {
  const { ctx } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { title: '临时', clauses: [{ text: '一句。' }] } })
  const block = res.value.block
  res = await action(ctx, { action: 'deleteBlock', id: 'soul' })
  assert.equal(res.status, 400)

  res = await action(ctx, { action: 'saveMode', input: { name: '临时模式', blocks: [block.id] } })
  const mode = res.value.mode
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: mode.id } })
  assert.equal(res.status, 200)

  // referenced mode cannot be deleted
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 400)
  assert.match(res.error.message, /还在被/)

  // delete block removes references from mode
  res = await action(ctx, { action: 'deleteBlock', id: block.id })
  assert.equal(res.status, 200)
  assert.deepEqual(res.value.store.modes.find((m) => m.id === mode.id).blocks, [])

  // global still references the mode -> deleteMode must still refuse
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 400)
  assert.match(res.error.message, /还在被/)

  // move global elsewhere, then the unreferenced mode can be deleted
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work' } })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'deleteMode', id: mode.id })
  assert.equal(res.status, 200)
  res = await action(ctx, { action: 'clearScope', target: { kind: 'global' } })
  assert.equal(res.status, 200)
  assert.equal(res.value.store.global.modeId, 'mode-work')

  // reset builtin mode restores default blocks
  res = await action(ctx, { action: 'saveMode', input: { id: 'mode-lite', name: '简易模式', blocks: ['soul'] } })
  assert.equal(res.status, 200)
  res = await action(ctx, { action: 'resetBuiltinMode', id: 'mode-lite' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.value.mode.blocks, ['soul', 'identity', 'personality', 'user'])
})

test('Remote rejects absent, unknown and oversized actions without changing the store', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  await seedPersona(ctx)
  const before = readFileSync(statePath, 'utf8')
  for (const body of [undefined, [], {}, { action: 'nope' }]) {
    const res = await action(ctx, body)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'persona-composer/invalid-operation')
    assert.equal(res.error.details.status, 400)
  }
  const oversized = await action(ctx, { action: 'importMarkdown', markdown: '字'.repeat(750000) })
  assert.equal(oversized.ok, false)
  assert.equal(oversized.error.details.status, 413)
  assert.equal(readFileSync(statePath, 'utf8'), before)
})

test('Remote protects all three methods without an owner invocation, including before writes', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  await seedPersona(ctx)
  const diskBefore = readFileSync(statePath, 'utf8')
  const eventsBefore = ctx.state.emitted.length
  const guest = ctx.root.extend({ invocation: { peer: { principal: { kind: 'guest' } } } })
  for (const peerContext of [ctx.root, guest]) {
    const api = peerContext.get(REMOTE_NAMESPACE)
    for (const method of ['getState', 'preview', 'action']) {
      const input = method === 'action' ? { action: 'setSoft', enabled: true } : {}
      const res = await callRemote(api, method, input)
      assert.equal(res.ok, false, method)
      assert.equal(res.error.code, 'persona-composer/owner-required', method)
      assert.equal(res.error.details.status, 403, method)
    }
  }
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore)
  assert.equal(ctx.state.emitted.length, eventsBefore)
  assert.equal((await getState(ctx)).value.store.soft, false)
})

test('saveBlock validation errors retain their Remote error details', async (t) => {
  const { ctx } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { title: 'x', clauses: [{ text: '   ' }] } })
  assert.equal(res.status, 400)
  assert.match(res.error.message, /不能为空/)
  res = await action(ctx, { action: 'saveBlock', input: { id: 'missing', title: 'x' } })
  assert.equal(res.status, 404)
  res = await action(ctx, { action: 'deleteBlock', id: 'missing' })
  assert.equal(res.status, 404)
  res = await action(ctx, { action: 'savePreset', presetId: '', modeId: 'mode-work' })
  assert.equal(res.status, 400)
  res = await action(ctx, { action: 'savePreset', presetId: 'p', modeId: 'no-such-mode' })
  assert.equal(res.status, 400)
})

test('corrupt store file falls back to defaults and keeps a copy', async (t) => {
  const dir = makeTempDir(t)
  const statePath = path.join(dir, 'store.json')
  mkdirSync(dir, { recursive: true })
  writeFileSync(statePath, '{ this is not json')
  const ctx = await makeCtx(t, {}, statePath)
  const res = ctx.state.contexts[0]
  assert.equal(res.text({}), '')
  const entries = readdirSync(dir)
  assert.ok(entries.some((e) => e.startsWith('store.json.corrupt-')))
})

test('旧版 v1 store（clausesOff / enabled:false）启动后迁移为 version 2，注入结果与旧版一致', async (t) => {
  const dir = makeTempDir(t)
  const statePath = path.join(dir, 'store.json')
  mkdirSync(dir, { recursive: true })
  const v1 = {
    version: 1,
    blocks: [
      { id: 'soul', title: 'Soul', clauses: [{ id: 'cl-soul', text: '底色丙。' }] },
      {
        id: 'personality',
        title: '个性',
        clauses: [
          { id: 'cl-a', text: '甲。' },
          { id: 'cl-b', text: '乙。', enabled: false },
          { id: 'cl-c', text: '丙。' },
        ],
      },
    ],
    modes: [{ id: 'mode-work', name: '工作模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct'], clausesOff: ['cl-c'] }],
    presets: {},
    global: { modeId: 'mode-work', added: [], removed: ['user'], clausesOff: ['cl-c'] },
    projects: {},
    sessions: {},
    soft: false,
  }
  writeFileSync(statePath, JSON.stringify(v1))
  const ctx = await makeCtx(t, {}, statePath)
  const entry = ctx.state.contexts[0]
  // 旧版语义：enabled:false 与 clausesOff 里的条例都不注入，其余照旧。
  assert.equal(entry.text({}), '# 人格设定\n\n## Soul\n\n- 底色丙。\n\n## 个性\n\n- 甲。')

  let res = await getState(ctx)
  assert.equal(res.status, 200)
  assert.equal(res.value.store.version, 2, '迁移后版本为 2')
  assert.equal(res.value.meta.version, 2)
  // 启用列表由「板块全部条例 − clausesOff − enabled:false」反推出来
  assert.deepEqual(res.value.store.global.clausesOn, ['cl-soul', 'cl-a'])
  assert.deepEqual(res.value.store.modes.find((mode) => mode.id === 'mode-work').clausesOn, ['cl-soul', 'cl-a'])
  // 条例文本一条不少，且不再带 enabled 字段
  const personality = res.value.store.blocks.find((block) => block.id === 'personality')
  assert.deepEqual(personality.clauses.map((clause) => [clause.id, clause.text]), [['cl-a', '甲。'], ['cl-b', '乙。'], ['cl-c', '丙。']])
  assert.equal('enabled' in personality.clauses[1], false)

  // 下一次写入即把迁移结果落盘为 version 2
  res = await action(ctx, { action: 'setSoft', enabled: false })
  assert.equal(res.status, 200, res.text)
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(onDisk.version, 2)
  assert.deepEqual(onDisk.global.clausesOn, ['cl-soul', 'cl-a'])
  assert.deepEqual(onDisk.modes.find((mode) => mode.id === 'mode-work').clausesOn, ['cl-soul', 'cl-a'])
})

test('条例里的 {{variable}} 永远不被插值', async (t) => {
  const { ctx } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '保留 {{not_a_var}} 字面。' }] } })
  assert.equal(res.status, 200, res.text)
  const clauseId = res.value.block.clauses[0].id
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', clausesOn: [clauseId] },
  })
  assert.equal(res.status, 200, res.text)
  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({}), '# 人格设定\n\n## Soul\n\n- 保留 {{not_a_var}} 字面。')
  assert.equal(entry.interpolate, false)
})

/* ------------------------------------------------------------------ */
/* Markdown export / import over the Remote service                   */
/* ------------------------------------------------------------------ */

/** Seed a store whose default global layer renders a small persona. */
async function seedPersona(ctx) {
  let res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: '温柔打底。\n第二行。' }, { text: '模板停用。' }] },
  })
  assert.equal(res.status, 200, res.text)
  const personality = res.value.block
  res = await action(ctx, { action: 'saveBlock', input: { title: '风格', description: '描述', clauses: [{ text: '短句有力。' }] } })
  assert.equal(res.status, 200, res.text)
  const style = res.value.block
  // 新的启用语义：板块与条例都要显式入选；「模板停用。」留在库里但不注入。
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', added: [style.id], clausesOn: [personality.clauses[0].id, style.clauses[0].id] },
  })
  assert.equal(res.status, 200, res.text)
  return { style, personality, enabledClauses: [personality.clauses[0].id, style.clauses[0].id] }
}

test('软破限只追加在非空人格上：没有生效条例时 context 与 preview 都是空串', async (t) => {
  const { ctx } = await startPlugin(t)
  let res = await action(ctx, { action: 'setSoft', enabled: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.soft, true)

  const entry = ctx.state.contexts[0]
  assert.equal(entry.text({}), '', '没有任何生效条例时，soft=true 也不注入')
  let pv = await getPreview(ctx)
  assert.equal(pv.value.text, '')
  assert.equal(pv.value.markdown, '')
  assert.equal(pv.value.soft, true, '软开关本身仍是开的')
  assert.equal(pv.value.stats.baseChars, 0)

  // 一旦有生效条例，软文本才追加
  res = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const clauseId = res.value.block.clauses[0].id
  res = await action(ctx, { action: 'saveScope', target: { kind: 'global' }, scope: { modeId: 'mode-work', clausesOn: [clauseId] } })
  assert.equal(res.status, 200, res.text)
  assert.equal(entry.text({}), '# 人格设定\n\n## Soul\n\n- 底色一句。\n\n' + SOFT_TEXT)
  pv = await getPreview(ctx)
  assert.equal(pv.value.markdown, '# 人格设定\n\n## Soul\n\n- 底色一句。\n\n' + SOFT_TEXT)
})

test('preview is a pure read and does not truncate Markdown documents', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  const { style } = await seedPersona(ctx)
  const before = readFileSync(statePath, 'utf8')
  for (let i = 0; i < 3; i++) {
    const res = await getPreview(ctx)
    assert.equal(res.status, 200)
  }
  assert.equal(readFileSync(statePath, 'utf8'), before, 'preview must not rewrite the store file')

  // A document larger than the 40,000-char prompt cap is returned whole in markdown.
  const long = '字'.repeat(15000)
  let r = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'personality', title: '个性', clauses: [{ text: long + '一' }, { text: long + '二' }, { text: long + '三' }, { text: long + '四' }] },
  })
  assert.equal(r.status, 200, r.text)
  const longIds = r.value.block.clauses.map((clause) => clause.id)
  // saveBlock 不会改动启用列表，旧条例 id 已随覆盖消失：重新把 4 条长条例与风格条例加入全局启用列表。
  r = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', added: [style.id], clausesOn: [...longIds, style.clauses[0].id] },
  })
  assert.equal(r.status, 200, r.text)
  const pv = await getPreview(ctx)
  assert.equal(pv.status, 200)
  assert.ok(pv.value.markdown.length > 60000, 'markdown=' + pv.value.markdown.length)
  assert.equal(pv.value.markdown.includes(long + '四'), true)
  assert.equal(pv.value.markdown.includes('已截断后续内容'), false)
  assert.equal(pv.value.truncated, true)
  assert.ok(pv.value.text.length <= 40000)
})

test('preview 解析会话查询及其项目/预设上下文', async (t) => {
  const sessions = new Map([['s-1', makeFakeSession('s-1')]])
  const services = {
    sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] },
    agentPresets: { list: async () => [{ id: 'p-alpha', name: 'Alpha' }], presetForSession: () => 'p-alpha' },
  }
  const { ctx } = await startPlugin(t, services)
  let saved = await action(ctx, { action: 'saveBlock', input: { id: 'soul', title: 'Soul', clauses: [{ text: '全局底色。' }] } })
  assert.equal(saved.status, 200, saved.text)
  const soulClause = saved.value.block.clauses[0].id
  saved = await action(ctx, { action: 'saveBlock', input: { id: 'personality', title: '个性', clauses: [{ text: '全局个性。' }] } })
  assert.equal(saved.status, 200, saved.text)
  const personalityClause = saved.value.block.clauses[0].id
  // 全局层启用两条，会话层只启用个性这条并 merge 全局层。
  saved = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', clausesOn: [soulClause, personalityClause] },
  })
  assert.equal(saved.status, 200, saved.text)
  let res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-1' },
    scope: {
      modeId: 'mode-lite',
      added: ['personality'],
      removed: ['user'],
      clausesOn: [personalityClause],
      merge: { global: true },
    },
  })
  assert.equal(res.status, 200, res.text)
  res = await getPreview(ctx, { sessionId: 's-1' })
  assert.equal(res.status, 200, res.text)
  // 会话层先出个性；全局层的同一条按文本去重，只剩 Soul。
  assert.equal(res.value.markdown, '# 人格设定\n\n## 个性\n\n- 全局个性。\n\n## Soul\n\n- 全局底色。')

  // 预设只是兜底：全局仍有条例时预设不生效。
  res = await action(ctx, { action: 'savePreset', presetId: 'p-alpha', modeId: 'mode-roleplay' })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'saveBlock', input: { id: 'covenant', title: '约定', clauses: [{ text: '约定一句。' }] } })
  assert.equal(res.status, 200, res.text)
  const covenantClause = res.value.block.clauses[0].id
  res = await action(ctx, {
    action: 'saveMode',
    input: { id: 'mode-roleplay', name: '角色扮演模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'], clausesOn: [covenantClause] },
  })
  assert.equal(res.status, 200, res.text)
  res = await getPreview(ctx, { presetId: 'p-alpha' })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.markdown, '# 人格设定\n\n## Soul\n\n- 全局底色。\n\n## 个性\n\n- 全局个性。')

  // 清空全局后预设成为唯一来源，约定被注入。
  res = await action(ctx, { action: 'clearScope', target: { kind: 'global' } })
  assert.equal(res.status, 200, res.text)
  res = await getPreview(ctx, { presetId: 'p-alpha' })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.source, 'preset')
  assert.equal(res.value.markdown, '# 人格设定\n\n## 约定\n\n- 约定一句。')
})

test('importMarkdown：只写被勾选的条例，不删除不改写、不动 soft 与任何 clausesOn', async (t) => {
  const sessions = new Map([['s-1', makeFakeSession('s-1')]])
  const services = { sessions: { get: (id) => sessions.get(id), list: () => [...sessions.values()] } }
  const { ctx, statePath } = await startPlugin(t, services)
  const { style, personality } = await seedPersona(ctx)

  // 另外堆好项目层、会话层、模式层的启用列表与软开关，稍后逐项对比
  let res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'project', cwd: 'C:\\work\\proj' },
    scope: { modeId: 'mode-lite', clausesOn: [personality.clauses[0].id] },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, {
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-1' },
    scope: { modeId: 'mode-work', clausesOn: [style.clauses[0].id] },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, {
    action: 'saveMode',
    input: { id: 'mode-lite', name: '简易模式', blocks: ['soul', 'identity', 'personality', 'user'], clausesOn: [personality.clauses[0].id] },
  })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'setSoft', enabled: true })
  assert.equal(res.status, 200, res.text)

  const before = (await getState(ctx)).value.store
  const textBefore = ctx.state.contexts[0].text({})
  const scopeSnapshot = {
    soft: before.soft,
    global: before.global.clausesOn,
    project: before.projects['c:/work/proj'].clausesOn,
    session: before.sessions['s-1'].clausesOn,
    modes: before.modes.map((mode) => [mode.id, mode.clausesOn]),
  }
  assert.deepEqual(scopeSnapshot, {
    soft: true,
    global: [personality.clauses[0].id, style.clauses[0].id],
    project: [personality.clauses[0].id],
    session: [style.clauses[0].id],
    modes: [['mode-work', []], ['mode-lite', [personality.clauses[0].id]], ['mode-roleplay', []], ['mode-custom', []]],
  }, '准备阶段：四层启用列表互不相同')

  const md = [
    '## 个性',
    '',
    '- 新的一句。',
    '- 另一新句。',
    '- 温柔打底。',
    '  第二行。',
    '',
    '## 风格',
    '',
    '- 另一句风格。',
    '',
    '## 附注',
    '',
    '- 全新的板块。',
  ].join('\n')

  // 只勾选个性板块的前两条
  res = await action(ctx, { action: 'importMarkdown', text: md, pick: { 个性: [0, 1] } })
  assert.equal(res.status, 200, res.text)
  const report = res.value.report
  assert.deepEqual(Object.keys(report).sort(), ['addedClauses', 'blocks', 'createdBlocks', 'skippedClauses', 'sources', 'updatedBlocks'])
  assert.equal(report.addedClauses, 2, '勾 2 条只进 2 条')
  assert.equal(report.createdBlocks, 0, '未勾选的板块不会新建')
  assert.equal(report.updatedBlocks, 1)
  assert.equal(report.skippedClauses, 0)
  assert.deepEqual(report.blocks, [{ id: 'personality', title: '个性', action: 'merged', builtin: true, added: 2, skipped: 0, kept: 2, total: 4 }])

  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  const stored = onDisk.blocks.find((block) => block.id === 'personality')
  assert.deepEqual(stored.clauses.slice(0, 2).map((clause) => [clause.id, clause.text]), [
    [personality.clauses[0].id, '温柔打底。\n第二行。'],
    [personality.clauses[1].id, '模板停用。'],
  ], '已有条例一条不少、id 与文本都没被改写')
  assert.deepEqual(stored.clauses.slice(2).map((clause) => clause.text), ['新的一句。', '另一新句。'])
  assert.equal(stored.clauses.length, 4)
  assert.equal('enabled' in stored.clauses[0], false)
  assert.deepEqual(onDisk.blocks.find((block) => block.title === '风格').clauses.map((clause) => clause.text), ['短句有力。'], '未勾选的风格板块不写')
  assert.equal(onDisk.blocks.some((block) => block.title === '附注'), false, '未勾选的附注板块不建')
  // soft 与四层 clausesOn 完全不变
  assert.equal(onDisk.soft, true)
  assert.deepEqual(onDisk.global.clausesOn, scopeSnapshot.global)
  assert.deepEqual(onDisk.projects['c:/work/proj'].clausesOn, scopeSnapshot.project)
  assert.deepEqual(onDisk.sessions['s-1'].clausesOn, scopeSnapshot.session)
  assert.deepEqual(onDisk.modes.map((mode) => [mode.id, mode.clausesOn]), scopeSnapshot.modes)
  // 新条例没有被自动启用：注入文本与导入前逐字一致
  assert.equal(ctx.state.contexts[0].text({}), textBefore)
  assert.equal(textBefore, '# 人格设定\n\n## 个性\n\n- 温柔打底。\n  第二行。\n\n## 风格\n\n- 短句有力。\n\n' + SOFT_TEXT)

  // 同一份再导入一次：全部按重复跳过，不写盘、不 emit
  const afterFirst = readFileSync(statePath, 'utf8')
  const emitted = ctx.state.emitted.length
  res = await action(ctx, { action: 'importMarkdown', text: md, pick: { 个性: [0, 1] } })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.report.addedClauses, 0)
  assert.equal(res.value.report.skippedClauses, 2)
  assert.equal(res.value.report.updatedBlocks, 0)
  assert.equal(res.value.report.blocks[0].action, 'unchanged')
  assert.equal(readFileSync(statePath, 'utf8'), afterFirst)
  assert.equal(ctx.state.emitted.length, emitted)

  // 空 pick 且不是 dryRun → 400（提示含「勾选」），不落盘、不 emit
  for (const body of [
    { action: 'importMarkdown', markdown: md },
    { action: 'importMarkdown', markdown: md, pick: {} },
    { action: 'importMarkdown', markdown: md, pick: { 个性: [] } },
  ]) {
    const bad = await action(ctx, body)
    assert.equal(bad.status, 400, JSON.stringify(body))
    assert.equal(bad.ok, false)
    assert.match(bad.error.message, /勾选/)
  }
  assert.equal(readFileSync(statePath, 'utf8'), afterFirst)
  assert.equal(ctx.state.emitted.length, emitted)
})

test('importMarkdown：并发导入基于队列中的最新 store，两个新增条例都保留', async (t) => {
  const { ctx } = await startPlugin(t)
  const { personality } = await seedPersona(ctx)
  const [a, b] = await Promise.all([
    action(ctx, { action: 'importMarkdown', markdown: '## 个性\n\n- 并发新增甲。', pick: { 个性: [0] } }),
    action(ctx, { action: 'importMarkdown', markdown: '## 个性\n\n- 并发新增乙。', pick: { 个性: [0] } }),
  ])
  assert.equal(a.status, 200, a.text)
  assert.equal(b.status, 200, b.text)
  const state = (await getState(ctx)).value.store
  const clauses = state.blocks.find((block) => block.id === personality.id).clauses.map((clause) => clause.text)
  assert.ok(clauses.includes('并发新增甲。'))
  assert.ok(clauses.includes('并发新增乙。'))
})

test('importMarkdown：dryRun 未勾选时只解析文档并返回 sources，不落盘不 emit', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  await seedPersona(ctx)
  const diskBefore = readFileSync(statePath, 'utf8')
  const emittedBefore = ctx.state.emitted.length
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

  const dry = await action(ctx, { action: 'importMarkdown', markdown: md, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.ok, true)
  assert.equal(dry.value.dryRun, true)
  const report = dry.value.report
  // 报告只有新字段，soft* / replace / removedClauses / activeIn* 都已不存在
  assert.deepEqual(Object.keys(report).sort(), ['addedClauses', 'blocks', 'createdBlocks', 'skippedClauses', 'sources', 'updatedBlocks'])
  assert.deepEqual(report.blocks, [])
  assert.deepEqual(report.sources, [
    { title: '个性', clauses: 2, items: [{ index: 0, text: '温柔打底。\n第二行。' }, { index: 1, text: '新的一句。' }] },
    { title: '风格', clauses: 1, items: [{ index: 0, text: '另一句风格。' }] },
    { title: '附注', clauses: 1, items: [{ index: 0, text: '全新的板块。' }] },
  ])
  assert.equal(report.createdBlocks, 0)
  assert.equal(report.updatedBlocks, 0)
  assert.equal(report.addedClauses, 0)
  assert.equal(report.skippedClauses, 0)
  // 未勾选就不写库：磁盘、事件、状态都不变
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore)
  assert.equal(ctx.state.emitted.length, emittedBefore)
  const after = await getState(ctx)
  assert.equal(after.value.store.blocks.some((block) => block.title === '附注'), false)
  assert.deepEqual(after.value.store.blocks.find((block) => block.id === 'personality').clauses.map((clause) => clause.text), ['温柔打底。\n第二行。', '模板停用。'])

  // `text` 是 markdown 的别名；session/preset/cwd 参数被忽略，报告与纯 dryRun 完全一致
  const alias = await action(ctx, { action: 'importMarkdown', text: md, dryRun: true, session: 's-1', preset: 'p-x', cwd: 'C:\\work\\proj' })
  assert.equal(alias.status, 200, alias.text)
  assert.deepEqual(alias.value.report, report)
  assert.equal(readFileSync(statePath, 'utf8'), diskBefore)
  assert.equal(ctx.state.emitted.length, emittedBefore)
})

/* ------------------------------------------------------------------ */
/* Task-midway reminder (执守回铃)                                     */
/* ------------------------------------------------------------------ */

async function pluginWithConduct(t, services = {}, reminder = { enabled: true }) {
  const started = await startPlugin(t, services)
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
  const conductClauses = res.value.block.clauses.map((clause) => clause.id)
  res = await action(ctx, {
    action: 'saveBlock',
    input: { id: 'identity', title: '身份', clauses: [{ text: '日常叫他「阿月」。' }] },
  })
  assert.equal(res.status, 200, res.text)
  const identityClauses = res.value.block.clauses.map((clause) => clause.id)
  // 新的内容语义：板块与条例都要选，这里默认把两条守则和身份称呼都选上。
  const content = { blocks: ['conduct', 'identity'], clausesOn: [...conductClauses, ...identityClauses] }
  if (Object.keys(reminder).length) {
    res = await action(ctx, { action: 'setReminder', input: { content, ...reminder } })
    assert.equal(res.status, 200, res.text)
  }
  return { ...started, conductClauses, identityClauses, content }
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

test('回铃设置：默认关闭且内容为空，setReminder 校验、合并并落盘', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  let res = await getState(ctx)
  assert.equal(res.status, 200)
  const defaultContent = { blocks: [], clausesOn: [] }
  const defaults = { enabled: false, every: 8, pressure: 0.6, onRepeat: false, onError: false, softHint: false, content: defaultContent }
  assert.deepEqual(res.value.meta.reminder, defaults)
  assert.deepEqual(res.value.store.reminder, defaults)

  res = await action(ctx, { action: 'setReminder', input: { every: 5, pressure: 0.75 } })
  assert.equal(res.status, 200, res.text)
  const expected = { enabled: false, every: 5, pressure: 0.75, onRepeat: false, onError: false, softHint: false, content: defaultContent }
  assert.deepEqual(res.value.reminder, expected)
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).reminder, expected)
  res = await getState(ctx)
  assert.deepEqual(res.value.meta.reminder, expected)
  assert.deepEqual(res.value.store.reminder, expected)

  // A flat body works too and a partial patch keeps the other fields.
  res = await action(ctx, { action: 'setReminder', enabled: true, onRepeat: false, onError: false })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.reminder, { enabled: true, every: 5, pressure: 0.75, onRepeat: false, onError: false, softHint: false, content: defaultContent })
  res = await action(ctx, { action: 'setReminder', softHint: true })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.reminder.softHint, true)
  res = await action(ctx, { action: 'setReminder', input: { softHint: false } })
  assert.equal(res.value.reminder.softHint, false)
  // Two-decimal rounding keeps the stored threshold tidy.
  res = await action(ctx, { action: 'setReminder', input: { pressure: 0.333 } })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.reminder.pressure, 0.33)
  // content 可随全局设置保存，整体替换（clausesOn 是启用列表）。
  res = await action(ctx, { action: 'setReminder', input: { content: { blocks: ['identity'], clausesOn: [] } } })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.reminder.content, { blocks: ['identity'], clausesOn: [] })
  res = await action(ctx, { action: 'setReminder', input: { content: { blocks: ['conduct'], clausesOn: [] } } })
  assert.equal(res.status, 200, res.text)

  const snapshot = readFileSync(statePath, 'utf8')
  for (const body of [
    { action: 'setReminder', input: { every: 0 } },
    { action: 'setReminder', input: { every: 201 } },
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
    assert.equal(bad.ok, false)
  }
  assert.equal(readFileSync(statePath, 'utf8'), snapshot)
})

test('reminder listeners: post-execute and session/event are registered, pre-step is prepended', async (t) => {
  const { ctx } = await startPlugin(t)
  for (const event of ['tools/post-execute', 'agent/pre-step', 'session/event']) {
    assert.equal(ctx.state.listeners.get(event)?.length, 1, event)
  }
  const prep = ctx.state.registrations.filter((registration) => registration.event === 'agent/pre-step')
  assert.equal(prep.length, 1)
  assert.equal(prep[0].options?.prepend, true)
})

test('回铃默认关闭：有守则但没显式开启时，间隔、报错、重复与压力都不回铃', async (t) => {
  const { ctx } = await pluginWithConduct(t, { tokenMeter: { contextPressure() { return { pressureTokens: 950, contextWindow: 1000 } } } }, {})
  const state = await getState(ctx)
  assert.equal(state.value.store.reminder.enabled, false)
  assert.deepEqual(state.value.store.reminder.content, { blocks: [], clausesOn: [] })

  const agent = makeAgent('s-default')
  for (let i = 1; i <= 12; i++) {
    const quiet = await postTool(ctx, toolExec(agent, 'read_file', { path: 'd-' + i }))
    assert.equal(quiet.additionalContexts, undefined, '默认配置第 ' + i + ' 次调用不回铃')
  }
  const err = await postTool(ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(err.additionalContexts, undefined, '默认不因工具报错回铃')
  const repeated = await postTool(ctx, toolExec(agent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(repeated.additionalContexts, undefined, '默认不因重复调用回铃')
  const user = { id: 'u-default', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  const decision = await preStep(ctx, { agent, messages: [user], turn: 1, step: 0, signal: new AbortController().signal })
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-default'], '默认不注入压力提醒')
})

test('回铃：every 规则每 N 次直接工具调用注入一条只追加的 user 提示', async (t) => {
  // 默认规则全关，必须显式启用 every 规则才会回铃。
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, every: 5, rules: { every: { enabled: true } } })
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
  const { ctx } = await pluginWithConduct(t, services, { enabled: true, every: 5, rules: { every: { enabled: true } } })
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

test('回铃：工具报错在连续失败期间只提醒一次', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, rules: { error: { enabled: true } } })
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

test('回铃：连续相同调用会提醒，参数键顺序不影响', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, rules: { repeat: { enabled: true } } })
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
  const { ctx } = await pluginWithConduct(t, { tokenMeter: meter }, { enabled: true, rules: { pressure: { enabled: true } } })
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

test('回铃：真实用户输入重置计数，我们自己的提醒不重置', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, every: 5, rules: { every: { enabled: true } } })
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

test('回铃：压缩 summary/prune/end 重置计数，无关事件不重置', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, every: 5, rules: { every: { enabled: true }, error: { enabled: true } } })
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

test('回铃：没有守则内容或 enabled=false 都静默；soft 提示需要全局软开关与 reminder.softHint 同时开启', async (t) => {
  // Fresh store: its conduct block has no clauses, so nothing is ever injected,
  // even with the reminder explicitly on and a full token meter reporting pressure.
  const fresh = await startPlugin(t, { tokenMeter: { contextPressure() { return { pressureTokens: 900, contextWindow: 1000 } } } })
  const freshSet = await action(fresh.ctx, { action: 'setReminder', input: { enabled: true, rules: { every: { enabled: true }, pressure: { enabled: true } } } })
  assert.equal(freshSet.status, 200, freshSet.text)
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
  // 规则默认关闭，这里显式启用 every 与 pressure。
  let res = await action(second.ctx, {
    action: 'setReminder',
    input: { enabled: true, every: 5, rules: { every: { enabled: true }, pressure: { enabled: true } } },
  })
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
  assert.equal(res.value.reminder.softHint, true)
  assert.equal(res.value.store.soft, true, 'reminder.softHint 不改动全局软开关')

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

test('回铃作用域：全局 -> 模式 -> 项目 -> 会话逐层覆盖，按存活会话在运行时解析', async (t) => {
  const { ctx, statePath } = await pluginWithConduct(t, {}, { enabled: true, every: 8, rules: { every: { enabled: true } } })
  // 模式层改间隔为 5。
  let res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'mode', modeId: 'mode-work' }, input: { every: 5 } })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.reminder, { every: 5 })
  // 项目层关闭回铃（只存一个字段，人格层保持为空）。
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'project', cwd: 'C:\\work\\proj' }, input: { enabled: false } })
  assert.equal(res.status, 200, res.text)
  const projectKey = 'c:/work/proj'
  assert.deepEqual(res.value.store.projects[projectKey].reminder, { enabled: false })
  assert.equal(res.value.store.projects[projectKey].modeId, null)
  // 会话层显式打开回铃：会话 > 项目，其它字段仍继承。
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'session', sessionId: 's-on' }, input: { enabled: true } })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.store.sessions['s-on'].reminder, { enabled: true })
  // 落盘保持稀疏。
  const disk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(disk.projects[projectKey].reminder, { enabled: false })
  assert.deepEqual(disk.sessions['s-on'].reminder, { enabled: true })
  assert.deepEqual(disk.modes.find((mode) => mode.id === 'mode-work').reminder, { every: 5 })

  // 项目路径的普通会话：被项目层关掉，5 次工具调用也不回铃。
  const agentProject = makeAgent('s-plain', { cwd: 'C:\\work\\proj' })
  for (let i = 1; i <= 6; i++) {
    const quiet = await postTool(ctx, toolExec(agentProject, 'read_file', { path: 'p-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'project off call ' + i)
  }
  // 同一项目下会话层显式开启：到模式层间隔 5 时回铃。
  const agentOn = makeAgent('s-on', { cwd: 'C:\\work\\proj' })
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agentOn, 'read_file', { path: 'on-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'session on call ' + i)
  }
  const reminded = await postTool(ctx, toolExec(agentOn, 'read_file', { path: 'on-5' }))
  assert.equal(reminded.additionalContexts.length, 1)
  assert.ok(reminded.additionalContexts[0].content[0].text.includes('先给结论，再解释原因。'))
  // 其它目录的会话按全局 + 模式间隔 5 回铃。
  const agentOther = makeAgent('s-other', { cwd: 'C:\\other' })
  for (let i = 1; i <= 4; i++) {
    const quiet = await postTool(ctx, toolExec(agentOther, 'read_file', { path: 'o-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'other call ' + i)
  }
  const otherReminded = await postTool(ctx, toolExec(agentOther, 'read_file', { path: 'o-5' }))
  assert.equal(otherReminded.additionalContexts.length, 1)

  // 跟随上层：清除会话覆盖后回到项目层关闭。
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'session', sessionId: 's-on' }, input: null })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.store.sessions['s-on'], undefined)
  const quietAfterClear = await postTool(ctx, toolExec(makeAgent('s-on', { cwd: 'C:\\work\\proj' }), 'read_file', { path: 'on-6' }))
  assert.equal(quietAfterClear.additionalContexts, undefined)
  // 清除模式覆盖回到全局间隔 8：新的会话前 7 次静默。
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'mode', modeId: 'mode-work' }, input: null })
  assert.equal(res.status, 200, res.text)
  const agentAfter = makeAgent('s-after', { cwd: 'C:\\other' })
  for (let i = 1; i <= 7; i++) {
    const quiet = await postTool(ctx, toolExec(agentAfter, 'read_file', { path: 'a-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'after clear call ' + i)
  }
  const eighth = await postTool(ctx, toolExec(agentAfter, 'read_file', { path: 'a-8' }))
  assert.equal(eighth.additionalContexts.length, 1)
})

test('reminder previewReminder and saveReminderScope actions: read-only preview, validation and permission checks', async (t) => {
  const services = {
    sessions: {
      get(id) {
        if (id === 'sub-session') return makeFakeSession(id, { origin: 'subagent' })
        return undefined
      },
    },
  }
  const { ctx, statePath, conductClauses } = await pluginWithConduct(t, services, { enabled: true, every: 6 })
  const before = readFileSync(statePath, 'utf8')

  // 只读预览：返回来源/层链/解析配置/summary/定框消息/字符数/是否有规则/截断。
  let res = await action(ctx, { action: 'previewReminder', target: { kind: 'global' } })
  assert.equal(res.status, 200, res.text)
  const preview = res.value
  assert.equal(preview.source, 'global')
  assert.deepEqual(preview.layers.map((layer) => layer.kind), ['global'])
  assert.equal(preview.enabled, true)
  assert.equal(preview.hasRules, true)
  assert.equal(preview.truncated, false)
  assert.equal(preview.chars, preview.summary.chars)
  assert.ok(preview.message.startsWith('<system-reminder>\n'))
  assert.ok(preview.message.includes('先给结论，再解释原因。'))
  assert.ok(preview.message.includes('称呼与身份：日常叫他「阿月」。'))
  assert.equal(readFileSync(statePath, 'utf8'), before, 'previewReminder 不得写入磁盘')

  // 未保存草稿：只留守则、关闭称呼板块；内容清空则无消息。
  res = await action(ctx, {
    action: 'previewReminder',
    target: { kind: 'global' },
    draft: { content: { blocks: ['conduct'], clausesOn: conductClauses }, enabled: false },
  })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.value.config.content, { blocks: ['conduct'], clausesOn: conductClauses })
  assert.equal(res.value.enabled, false)
  assert.ok(!res.value.message.includes('称呼与身份'))
  res = await action(ctx, {
    action: 'previewReminder',
    target: { kind: 'global' },
    draft: { content: { blocks: [], clausesOn: [] } },
  })
  assert.equal(res.value.hasRules, false)
  assert.equal(res.value.message, '')
  assert.equal(readFileSync(statePath, 'utf8'), before)

  // 会话目标：僵尸/子代理会话沿用与人格相同的权限规则，拒绝保存。
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'session', sessionId: 'missing-session' }, input: { enabled: false } })
  assert.equal(res.status, 404, res.text)
  assert.equal(res.ok, false)
  res = await action(ctx, { action: 'saveReminderScope', target: { kind: 'session', sessionId: 'sub-session' }, input: { enabled: false } })
  assert.equal(res.status, 400, res.text)
  assert.equal(res.ok, false)

  // 非法目标/字段返回 400 且不落盘。
  for (const body of [
    { action: 'saveReminderScope', target: { kind: 'mode', modeId: 'ghost' }, input: { enabled: false } },
    { action: 'saveReminderScope', target: { kind: 'project' }, input: { enabled: false } },
    { action: 'saveReminderScope', target: { kind: 'mode', modeId: 'mode-work' }, input: { bogus: true } },
    { action: 'saveReminderScope', target: { kind: 'mode', modeId: 'mode-work' }, input: { content: { blocks: ['ghost'] } } },
  ]) {
    const bad = await action(ctx, body)
    assert.ok(bad.status >= 400, JSON.stringify(body) + ' -> ' + bad.status)
    assert.equal(bad.ok, false)
  }
  assert.equal(readFileSync(statePath, 'utf8'), before)
})

test('回铃规则：逐条启用，规则自选的内容决定注入哪份摘要', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true, every: 5 })
  let res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '风格甲。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleBlock = res.value.block
  const styleId = styleBlock.id
  const styleClauseId = styleBlock.clauses[0].id
  res = await action(ctx, {
    action: 'setReminder',
    input: {
      rules: {
        every: { enabled: false },
        error: { enabled: true, content: { blocks: [styleId], clausesOn: [styleClauseId] } },
      },
    },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.value.reminder.rules.every.enabled, false)
  assert.deepEqual(res.value.reminder.rules.error.content, { blocks: [styleId], clausesOn: [styleClauseId] })

  // 报错触发 error 规则，摘要只含该规则自选的风格板块内容。
  const errAgent = makeAgent('s-rule-error')
  const err = await postTool(ctx, toolExec(errAgent, 'bash', { command: 'false' }), { isError: true })
  assert.equal(err.additionalContexts.length, 1)
  assert.equal(err.additionalContexts[0].source.summary, '任务途中回铃：工具报错')
  const errText = err.additionalContexts[0].content[0].text
  assert.ok(errText.includes('风格甲。'))
  assert.ok(!errText.includes('先给结论'))

  // every 规则已关闭：连续普通工具调用不再按次数回铃。
  const quietAgent = makeAgent('s-rule-every-off')
  for (let i = 1; i <= 7; i++) {
    const quiet = await postTool(ctx, toolExec(quietAgent, 'read_file', { path: 'q-' + i }))
    assert.equal(quiet.additionalContexts, undefined, 'call ' + i)
  }
})

test('回铃规则：loops 规则在 N 轮思考后提醒，用户输入或发送后重置', async (t) => {
  const { ctx } = await pluginWithConduct(t, {}, { enabled: true })
  let res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '风格甲。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleBlock = res.value.block
  const styleId = styleBlock.id
  const styleClauseId = styleBlock.clauses[0].id
  res = await action(ctx, {
    action: 'setReminder',
    input: {
      enabled: true,
      rules: {
        every: { enabled: false },
        pressure: { enabled: false },
        loops: { enabled: true, rounds: 3, content: { blocks: [styleId], clausesOn: [styleClauseId] } },
        repeat: { enabled: false },
        error: { enabled: false },
        mixed: { enabled: false },
      },
    },
  })
  assert.equal(res.status, 200, res.text)
  const agent = makeAgent('s-loops')
  const signal = new AbortController().signal
  const payload = { agent, messages: [], turn: 1, step: 0, signal }
  let decision = await preStep(ctx, payload)
  assert.equal(decision.messages.length, 0)
  decision = await preStep(ctx, { ...payload, step: 1 })
  assert.equal(decision.messages.length, 0)
  decision = await preStep(ctx, { ...payload, step: 2 })
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0].source.summary, '任务途中回铃：多轮思考')
  assert.ok(decision.messages[0].content[0].text.includes('风格甲。'))
  assert.ok(!decision.messages[0].content[0].text.includes('先给结论'))

  // 发送后重置：再经过两轮静默，第三轮再次回铃。
  decision = await preStep(ctx, { ...payload, turn: 2, step: 0 })
  assert.equal(decision.messages.length, 0)
  decision = await preStep(ctx, { ...payload, turn: 2, step: 1 })
  assert.equal(decision.messages.length, 0)
  decision = await preStep(ctx, { ...payload, turn: 2, step: 2 })
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0].source.summary, '任务途中回铃：多轮思考')

  // 真实用户消息重置思考步数：从下一次用户轮重新计三步。
  const userMessage = { id: 'u-loop', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }
  decision = await preStep(ctx, { agent, messages: [userMessage], turn: 3, step: 0, signal })
  assert.deepEqual(decision.messages.map((message) => message.id), ['u-loop'])
  decision = await preStep(ctx, { ...payload, turn: 3, step: 1 })
  assert.equal(decision.messages.length, 0)
  decision = await preStep(ctx, { ...payload, turn: 3, step: 2 })
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0].source.summary, '任务途中回铃：多轮思考')
})

test('回铃规则：混合规则需要勾选的条件全部满足才触发', async (t) => {
  const reading = { pressureTokens: 500, contextWindow: 1000 }
  const services = { tokenMeter: { contextPressure() { return { ...reading } } } }
  const { ctx } = await pluginWithConduct(t, services, { enabled: true })
  let res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '风格甲。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleBlock = res.value.block
  const styleId = styleBlock.id
  const styleClauseId = styleBlock.clauses[0].id
  res = await action(ctx, {
    action: 'setReminder',
    input: {
      enabled: true,
      rules: {
        every: { enabled: false },
        pressure: { enabled: false },
        loops: { enabled: false },
        repeat: { enabled: false },
        error: { enabled: false },
        mixed: {
          enabled: true,
          conditions: { every: true, pressure: true },
          every: 5,
          pressure: 0.5,
          rounds: 4,
          content: { blocks: [styleId], clausesOn: [styleClauseId] },
        },
      },
    },
  })
  assert.equal(res.status, 200, res.text)
  const agent = makeAgent('s-mixed')
  const signal = new AbortController().signal
  const payload = { agent, messages: [], turn: 1, step: 0, signal }
  await postTool(ctx, toolExec(agent, 'read_file', { path: 'm-1' }))
  let decision = await preStep(ctx, payload)
  assert.equal(decision.messages.length, 0, '次数不足 5 时不触发')
  await postTool(ctx, toolExec(agent, 'read_file', { path: 'm-2' }))
  await postTool(ctx, toolExec(agent, 'read_file', { path: 'm-3' }))
  await postTool(ctx, toolExec(agent, 'read_file', { path: 'm-4' }))
  await postTool(ctx, toolExec(agent, 'read_file', { path: 'm-5' }))
  // 次数已满足，但上下文比例 40% 未达 50%：混合条件不满足。
  reading.pressureTokens = 400
  decision = await preStep(ctx, { ...payload, step: 1 })
  assert.equal(decision.messages.length, 0)
  // 比例也达标后触发混合规则。
  reading.pressureTokens = 500
  decision = await preStep(ctx, { ...payload, step: 2 })
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0].source.summary, '任务途中回铃：混合规则')
  const text = decision.messages[0].content[0].text
  assert.ok(text.includes('风格甲。'))
  assert.ok(!text.includes('先给结论'))

  // 没有勾选任何条件的混合规则永远不会触发。
  res = await action(ctx, {
    action: 'setReminder',
    input: {
      rules: {
        mixed: { enabled: true, conditions: { every: false, pressure: false, loops: false, repeat: false, error: false }, every: 5 },
      },
    },
  })
  assert.equal(res.status, 200, res.text)
  const emptyAgent = makeAgent('s-mixed-empty')
  for (let i = 1; i <= 6; i++) await postTool(ctx, toolExec(emptyAgent, 'read_file', { path: 'e-' + i }))
  reading.pressureTokens = 900
  decision = await preStep(ctx, { agent: emptyAgent, messages: [], turn: 1, step: 0, signal })
  assert.equal(decision.messages.length, 0)
  reading.pressureTokens = 500
})

test('previewReminder 按草稿规则返回规则与逐条预览', async (t) => {
  const { ctx, conductClauses } = await pluginWithConduct(t, {}, { enabled: true })
  let res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '风格甲。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleBlock = res.value.block
  const styleId = styleBlock.id
  const styleClauseId = styleBlock.clauses[0].id
  res = await action(ctx, {
    action: 'previewReminder',
    target: { kind: 'global' },
    draft: {
      enabled: true,
      rules: {
        every: { enabled: true, every: 8, content: { blocks: ['conduct'], clausesOn: conductClauses } },
        pressure: { enabled: false, pressure: 0.6, content: { blocks: [], clausesOn: [] } },
        loops: { enabled: true, rounds: 4, content: { blocks: [styleId], clausesOn: [styleClauseId] } },
        repeat: { enabled: true, content: { blocks: ['conduct'], clausesOn: conductClauses } },
        error: { enabled: true, content: { blocks: [], clausesOn: [] } },
        mixed: { enabled: false, conditions: { every: false, pressure: false, loops: false, repeat: false, error: false }, every: 8, pressure: 0.6, rounds: 3, content: { blocks: ['conduct'], clausesOn: conductClauses } },
      },
    },
  })
  assert.equal(res.status, 200, res.text)
  const preview = res.value
  assert.equal(preview.rules.loops.rounds, 4)
  assert.equal(preview.rules.pressure.enabled, false)
  assert.ok(preview.rulePreviews.every.message.includes('先给结论'))
  assert.ok(preview.rulePreviews.loops.message.includes('风格甲。'))
  assert.ok(!preview.rulePreviews.loops.message.includes('先给结论'))
  assert.equal(preview.rulePreviews.error.message, '')
  assert.equal(preview.rulePreviews.every.enabled, true)
  assert.equal(preview.rulePreviews.pressure.enabled, false)
})

test('importMarkdown：targets 只对已勾选的板块生效，映射并入现有板块；非法映射拒绝落盘', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'personality', title: '个性', clauses: [{ text: '原有条例。' }] } })
  assert.equal(res.status, 200, res.text)
  res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '风格一。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleId = res.value.block.id
  const md = '## 口吻\n\n- 并入的新口吻。\n\n## 附注\n\n- 新建附注。'

  const before = readFileSync(statePath, 'utf8')
  const emittedBefore = ctx.state.emitted.length

  // 没有 pick 时 targets 不会让人绕过勾选：仍然 400 且不落盘
  const noPick = await action(ctx, { action: 'importMarkdown', markdown: md, targets: { 口吻: styleId } })
  assert.equal(noPick.status, 400, noPick.text)
  assert.match(noPick.error.message, /勾选/)
  assert.equal(readFileSync(statePath, 'utf8'), before)

  // dryRun + 只勾选口吻：报告带映射标记，未勾选的附注不会被创建
  const dry = await action(ctx, { action: 'importMarkdown', markdown: md, pick: { 口吻: [0] }, targets: { 口吻: styleId }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.value.report.updatedBlocks, 1)
  assert.equal(dry.value.report.createdBlocks, 0)
  assert.equal(dry.value.report.addedClauses, 1)
  assert.deepEqual(dry.value.report.sources, [
    { title: '口吻', clauses: 1, items: [{ index: 0, text: '并入的新口吻。' }] },
    { title: '附注', clauses: 1, items: [{ index: 0, text: '新建附注。' }] },
  ])
  const styleRow = dry.value.report.blocks[0]
  assert.equal(styleRow.id, styleId)
  assert.equal(styleRow.title, '风格')
  assert.equal(styleRow.mapped, true)
  assert.equal(styleRow.sourceTitle, '口吻')
  assert.equal(readFileSync(statePath, 'utf8'), before, 'dryRun 不落盘')
  assert.equal(ctx.state.emitted.length, emittedBefore)

  // targets 只对已勾选板块生效：未勾选的附注映射到不存在的板块也被忽略。
  // 口吻没有映射，会按标题走新建；附注则完全不出现。
  const ignored = await action(ctx, { action: 'importMarkdown', markdown: md, pick: { 口吻: [0] }, targets: { 附注: 'ghost' }, dryRun: true })
  assert.equal(ignored.status, 200, ignored.text)
  assert.equal(ignored.value.report.createdBlocks, 1)
  const ignoredRow = ignored.value.report.blocks.find((row) => row.title === '口吻')
  assert.equal(ignoredRow.action, 'created')
  assert.equal(ignoredRow.mapped, undefined)
  assert.equal(ignored.value.report.blocks.some((row) => row.title === '附注'), false)

  // 真实导入：口吻并入风格；附注勾选后才会新建
  const real = await action(ctx, { action: 'importMarkdown', markdown: md, pick: { 口吻: [0], 附注: [0] }, targets: { 口吻: styleId } })
  assert.equal(real.status, 200, real.text)
  assert.equal(real.value.report.updatedBlocks, 1)
  assert.equal(real.value.report.createdBlocks, 1)
  assert.equal(ctx.state.emitted.length, emittedBefore)
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(onDisk.blocks.find((block) => block.id === styleId).clauses.map((clause) => clause.text), ['风格一。', '并入的新口吻。'])
  assert.equal(onDisk.blocks.some((block) => block.title === '口吻'), false)
  assert.deepEqual(onDisk.blocks.find((block) => block.title === '附注').clauses.map((clause) => clause.text), ['新建附注。'])

  // 非法映射：目标板块不存在 → 404，且不落盘
  const snapshot = readFileSync(statePath, 'utf8')
  const missing = await action(ctx, { action: 'importMarkdown', markdown: md, pick: { 口吻: [0] }, targets: { 口吻: 'ghost' } })
  assert.equal(missing.status, 404, missing.text)
  assert.equal(readFileSync(statePath, 'utf8'), snapshot)
})

test('action moveClauses 把条例移到另一板块并落盘；条例 id 与文本保留，校验错误不写盘', async (t) => {
  const { ctx, statePath } = await startPlugin(t)
  let res = await action(ctx, { action: 'saveBlock', input: { id: 'personality', title: '个性', clauses: [{ text: '甲。' }, { text: '乙。' }] } })
  assert.equal(res.status, 200, res.text)
  const ids = res.value.block.clauses.map((c) => c.id)
  res = await action(ctx, { action: 'saveBlock', input: { title: '风格', clauses: [{ text: '现有风格。' }] } })
  assert.equal(res.status, 200, res.text)
  const styleId = res.value.block.id
  const styleClauseId = res.value.block.clauses[0].id

  const moved = await action(ctx, { action: 'moveClauses', fromBlockId: 'personality', toBlockId: styleId, clauseIds: [ids[1]] })
  assert.equal(moved.status, 200, moved.text)
  assert.deepEqual(moved.value.moved, [ids[1]])
  assert.deepEqual(moved.value.from.clauses.map((c) => c.text), ['甲。'])
  assert.deepEqual(moved.value.to.clauses.map((c) => ({ id: c.id, text: c.text })), [
    { id: styleClauseId, text: '现有风格。' },
    { id: ids[1], text: '乙。' },
  ])
  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(onDisk.blocks.find((b) => b.id === styleId).clauses.map((c) => [c.id, c.text]), [
    [styleClauseId, '现有风格。'],
    [ids[1], '乙。'],
  ])

  // 也接受包在 input 里的参数；移回「个性」并保留顺序
  const back = await action(ctx, { action: 'moveClauses', input: { fromBlockId: styleId, toBlockId: 'personality', clauseIds: [ids[1]] } })
  assert.equal(back.status, 200, back.text)
  assert.deepEqual(back.value.to.clauses.map((c) => [c.id, c.text]), [[ids[0], '甲。'], [ids[1], '乙。']])

  // 错误：同板块 400、不存在 404、空选择 400；均不得改动磁盘
  const snapshot = readFileSync(statePath, 'utf8')
  const emitted = ctx.state.emitted.length
  for (const [body, status] of [
    [{ action: 'moveClauses', fromBlockId: 'personality', toBlockId: 'personality', clauseIds: [ids[0]] }, 400],
    [{ action: 'moveClauses', fromBlockId: 'ghost', toBlockId: styleId, clauseIds: [ids[0]] }, 404],
    [{ action: 'moveClauses', fromBlockId: 'personality', toBlockId: styleId, clauseIds: [] }, 400],
  ]) {
    const bad = await action(ctx, body)
    assert.equal(bad.status, status, bad.text)
    assert.equal(bad.ok, false)
  }
  assert.equal(readFileSync(statePath, 'utf8'), snapshot)
  assert.equal(ctx.state.emitted.length, emitted)
})
