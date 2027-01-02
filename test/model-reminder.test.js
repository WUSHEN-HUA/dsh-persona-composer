// 任务途中回铃（执守摘要）的纯模型测试（lib/model.js）：默认全关与迁移、
// setReminder / saveReminderScope 的校验与合并、resolveReminder / previewReminder
// 的分层解析、extractConductSummary 的内容选择/抽取/去重/截断/预算、
// 以及注入集合与回铃内容都由 clausesOn（启用列表）决定的语义。
// 不启动宿主、不落盘。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_REMINDER, REMINDER_FIELDS, REMINDER_REASONS, REMINDER_RULE_TYPES, REMINDER_PREFIX, REMINDER_TAIL, REMINDER_SOFT_HINT,
  MAX_REMINDER_CHARS, PersonaError,
  createDefaultStore, normalizeStore, normalizeReminder, setReminder, saveReminderScope, resolveReminder, resolveReminderRules, previewReminder,
  setSoft, saveBlock, saveMode, resetBuiltinMode, saveScope, clearScope, deleteBlock, savePreset,
  composePersona, extractConductSummary, renderReminderMessage, effectiveBlockIds, isEmptyScope,
} from '../lib/model.js'

function withConduct(clauses, extra = {}) {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses }).store
  if (extra.identity) store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: extra.identity }] }).store
  if (extra.user) store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: extra.user }] }).store
  return store
}

function withContent(store, blocks, clausesOn = []) {
  return setReminder(store, { content: { blocks, clausesOn } }).store
}

/** 按板块顺序收集条例 id，用于显式勾选。 */
function clausesOf(store, ...blockIds) {
  const ids = []
  for (const blockId of blockIds) {
    const block = store.blocks.find((item) => item.id === blockId)
    if (block) for (const clause of block.clauses) ids.push(clause.id)
  }
  return ids
}

function injectedLines(store, options) {
  return composePersona(store, options).text.split('\n').filter((line) => line.startsWith('- '))
}

// ── 默认值与 setReminder ────────────────────────────────────────────────────

test('DEFAULT_REMINDER 默认全关且内容为空；新库与旧快照迁移都带上它', () => {
  assert.deepEqual({ ...DEFAULT_REMINDER }, {
    enabled: false,
    every: 8,
    pressure: 0.6,
    onRepeat: false,
    onError: false,
    softHint: false,
    content: { blocks: [], clausesOn: [] },
  })
  assert.ok(Object.isFrozen(DEFAULT_REMINDER))
  assert.ok(Object.isFrozen(DEFAULT_REMINDER.content))
  assert.deepEqual(REMINDER_REASONS, ['every', 'pressure', 'repeat', 'error'])
  assert.deepEqual(REMINDER_FIELDS, ['enabled', 'every', 'pressure', 'onRepeat', 'onError', 'softHint', 'content'])

  const fresh = createDefaultStore()
  assert.deepEqual(fresh.reminder, { ...DEFAULT_REMINDER })
  assert.notEqual(fresh.reminder, DEFAULT_REMINDER)
  fresh.reminder.content.blocks.push('mutated')
  assert.deepEqual(DEFAULT_REMINDER.content.blocks, [], '默认内容必须隔离')

  // 旧快照没有 reminder 字段：归一化补默认，其余数据不受影响。
  const legacy = normalizeStore({ version: 1, blocks: [], soft: true })
  assert.deepEqual(legacy.reminder, { ...DEFAULT_REMINDER })
  assert.equal(legacy.soft, true)

  // 旧快照已有 reminder（v1 的内容是 blocks + clausesOff）：开关保留，内容按 v1 的关掉列表迁移成启用列表。
  const old = normalizeStore({
    version: 1,
    blocks: [],
    reminder: { enabled: true, every: 10, pressure: 0.5, onRepeat: false, onError: false, softHint: true, content: { blocks: ['conduct'], clausesOff: [] } },
  })
  assert.deepEqual(old.reminder, {
    enabled: true,
    every: 10,
    pressure: 0.5,
    onRepeat: false,
    onError: false,
    softHint: true,
    content: { blocks: ['conduct'], clausesOn: [] },
  })
})

test('回铃默认全关：六类规则 enabled 全为 false，默认内容不选任何板块', () => {
  for (const input of [null, undefined, {}, normalizeReminder(null)]) {
    const rules = resolveReminderRules(input)
    assert.deepEqual(Object.keys(rules), ['every', 'pressure', 'loops', 'repeat', 'error', 'mixed'])
    for (const type of REMINDER_RULE_TYPES) assert.equal(rules[type].enabled, false, type)
    assert.deepEqual(rules.every.content, { blocks: [], clausesOn: [] })
    assert.deepEqual(rules.mixed.content, { blocks: [], clausesOn: [] })
  }
  // 阈值仍保留默认值，但默认不启用。
  const rules = resolveReminderRules(normalizeReminder(null))
  assert.equal(rules.every.every, 8)
  assert.equal(rules.pressure.pressure, 0.6)
  assert.equal(rules.loops.rounds, 3)
  assert.deepEqual(rules.mixed.conditions, { every: false, pressure: false, loops: false, repeat: false, error: false })
  // 默认内容为空：摘要自然为空。
  const summary = extractConductSummary(createDefaultStore())
  assert.equal(summary.hasRules, false)
  assert.equal(summary.text, '')
})

test('normalizeReminder 对缺失/脏值回退默认，内容 id 去重并过滤非法引用', () => {
  assert.deepEqual(normalizeReminder(null), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder('nope'), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ enabled: 'yes', every: '8', pressure: '0.6', onRepeat: 1, onError: 0, softHint: 'yes' }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 0, pressure: 0.3 - 0.01 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 201, pressure: 0.91 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 8.5 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ pressure: NaN, every: Infinity }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ enabled: true, every: 5, pressure: 0.3, onRepeat: false, onError: false }), {
    enabled: true, every: 5, pressure: 0.3, onRepeat: false, onError: false, softHint: false,
    content: { blocks: [], clausesOn: [] },
  })
  assert.deepEqual(normalizeReminder({ every: 12, pressure: 0.9 }), {
    enabled: false, every: 12, pressure: 0.9, onRepeat: false, onError: false, softHint: false,
    content: { blocks: [], clausesOn: [] },
  })
  assert.deepEqual(normalizeReminder({ softHint: true }), { ...DEFAULT_REMINDER, softHint: true })
  // 归一化会把小数压力收成两位小数。
  assert.equal(normalizeReminder({ pressure: 0.555 }).pressure, 0.56)
  // 内容 shape：去重、丢弃非法 id；缺失 content 回落空内容，显式空数组保持为空。
  assert.deepEqual(normalizeReminder({ content: { blocks: ['identity', 'identity', 'bad id!', 42], clausesOn: ['cl_1', 'cl_1', 'bad id!'] } }).content, {
    blocks: ['identity'],
    clausesOn: ['cl_1'],
  })
  assert.deepEqual(normalizeReminder({ content: { blocks: [] } }).content, { blocks: [], clausesOn: [] })
  assert.deepEqual(normalizeReminder({}).content, { blocks: [], clausesOn: [] })
})

test('normalizeStore 会裁掉指向已不存在板块/条例的回铃内容引用', () => {
  const store = normalizeStore({
    version: 2,
    blocks: [],
    reminder: { enabled: true, content: { blocks: ['conduct', 'ghost'], clausesOn: ['ghost-clause'] } },
    modes: [],
  })
  assert.deepEqual(store.reminder.content, { blocks: ['conduct'], clausesOn: [] })
})

test('setReminder 合并补丁（含 content 整体替换）、不改原 store，并返回归一化后的设置', () => {
  const store = withConduct([{ text: '边界一。' }])
  const { store: next, reminder } = setReminder(store, { every: 10, enabled: false })
  assert.deepEqual(reminder, {
    enabled: false, every: 10, pressure: 0.6, onRepeat: false, onError: false, softHint: false,
    content: { blocks: [], clausesOn: [] },
  })
  assert.deepEqual(next.reminder, reminder)
  assert.deepEqual(store.reminder, { ...DEFAULT_REMINDER }, '原 store 不应被改动')

  const clauseId = next.blocks.find((block) => block.id === 'conduct').clauses[0].id
  const again = setReminder(next, {
    pressure: 0.45, onRepeat: true, onError: true, enabled: true, softHint: true,
    content: { blocks: ['conduct', 'identity'], clausesOn: [clauseId] },
  })
  assert.deepEqual(again.reminder, {
    enabled: true, every: 10, pressure: 0.45, onRepeat: true, onError: true, softHint: true,
    content: { blocks: ['conduct', 'identity'], clausesOn: [clauseId] },
  })

  // 只给 content.blocks 时 clausesOn 清空（content 整体替换）。
  const replaced = setReminder(again.store, { content: { blocks: ['identity'] } })
  assert.deepEqual(replaced.reminder.content, { blocks: ['identity'], clausesOn: [] })

  // 通过 normalizeStore 再走一遍不丢设置。
  assert.deepEqual(normalizeStore(JSON.parse(JSON.stringify(again.store))).reminder, again.reminder)
  // 空补丁是合法的：保持当前值。
  assert.deepEqual(setReminder(again.store, {}).reminder, again.reminder)
})

test('setReminder / saveReminderScope 对非法输入抛 PersonaError(400)', () => {
  const store = createDefaultStore()
  const bad = [
    null, 'x', [], 5,
    { every: 0 }, { every: 201 }, { every: 8.5 }, { every: '8' }, { every: NaN }, { every: Infinity },
    { pressure: 0.29 }, { pressure: 0.91 }, { pressure: '0.6' }, { pressure: NaN },
    { enabled: 'true' }, { enabled: 1 }, { onRepeat: 0 }, { onError: 'no' }, { softHint: 'true' }, { softHint: 1 }, { softHint: null },
    { every: 0, enabled: 'x' },
    { bogus: true },
    { content: 'nope' },
    { content: { blocks: 'conduct' } },
    { content: { clausesOn: 'cl_1' } },
    { content: { blocks: ['ghost'] } },
    { content: { blocks: ['conduct'], clausesOn: ['ghost-clause'] } },
  ]
  for (const input of bad) {
    assert.throws(() => setReminder(store, input), (error) => error instanceof PersonaError && error.status === 400, '应拒绝：' + JSON.stringify(input))
  }
  assert.throws(() => saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { bogus: true }), PersonaError)
  assert.throws(() => saveReminderScope(store, { kind: 'mode', modeId: 'mode-ghost' }, { enabled: false }), (error) => error instanceof PersonaError && error.status === 404)
  assert.throws(() => saveReminderScope(store, { kind: 'project' }, { enabled: false }), PersonaError)
  assert.throws(() => saveReminderScope(store, { kind: 'session' }, { enabled: false }), PersonaError)
  assert.throws(() => saveReminderScope(store, { kind: 'bogus' }, { enabled: false }), PersonaError)
  assert.deepEqual(store.reminder, { ...DEFAULT_REMINDER }, '失败的调用不应改动 store')
})

// ── 回铃作用域：稀疏覆盖、层优先级与独立预览 ────────────────────────────────

test('saveReminderScope 稀疏覆盖：全局完整、模式/项目/会话只存提供的字段，null 清除回上层', () => {
  const base = withConduct([{ text: '全局守则。' }])
  let store = setReminder(base, { enabled: true, every: 6 }).store

  // 模式层只存提供的字段（稀疏）。
  const modeSet = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { enabled: false })
  store = modeSet.store
  assert.deepEqual(store.modes.find((mode) => mode.id === 'mode-work').reminder, { enabled: false })
  assert.equal(modeSet.reminder.enabled, false)

  // 项目层可以只存 content，并且人格 scope 仍为空。
  const projectSet = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Work\\Repo' }, {
    content: { blocks: ['identity'] },
  })
  store = projectSet.store
  const projectKey = 'c:/work/repo'
  assert.deepEqual(store.projects[projectKey].reminder, { content: { blocks: ['identity'], clausesOn: [] } })
  assert.equal(isEmptyScope(store.projects[projectKey]), true, '只有回铃覆盖的项目条目，人格层仍为空')

  // 会话层存多个字段。
  const sessionSet = saveReminderScope(store, { kind: 'session', sessionId: 's-1' }, { enabled: true, every: 5, onError: false })
  store = sessionSet.store
  assert.deepEqual(store.sessions['s-1'].reminder, { enabled: true, every: 5, onError: false })
  assert.equal(isEmptyScope(store.sessions['s-1']), true)

  // 清掉模式层覆盖。
  const modeCleared = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, null)
  store = modeCleared.store
  assert.equal(store.modes.find((mode) => mode.id === 'mode-work').reminder, undefined)
  assert.equal(modeCleared.reminder, null)

  // 清掉项目层覆盖后，空人格且无回铃的条目被移除。
  store = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Work\\Repo' }, null).store
  assert.equal(store.projects[projectKey], undefined)
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-1' }, null).store
  assert.equal(store.sessions['s-1'], undefined)

  // 全局层始终保存完整配置。
  const global = saveReminderScope(store, { kind: 'global' }, { enabled: true, every: 9 })
  assert.deepEqual(global.reminder, {
    enabled: true, every: 9, pressure: 0.6, onRepeat: false, onError: false, softHint: false,
    content: { blocks: [], clausesOn: [] },
  })
})

test('resolveReminder 层优先级：全局 → 生效模式 → 项目 → 会话，字段级覆盖，content 整体替换', () => {
  const base = withConduct([{ text: '全局守则。' }])
  let store = setReminder(base, { enabled: true, every: 8, pressure: 0.6 }).store
  // 模式层改间隔。
  store = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { every: 5 }).store
  // 项目层改压力与内容（用项目自定义模式）。
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-work' }).store
  store = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Proj' }, {
    pressure: 0.9,
    content: { blocks: ['identity'] },
  }).store
  // 会话层关闭。
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-off' }, { enabled: false }).store

  // 全局上下文：全局 + 生效模式（全局选的是 mode-work）→ 间隔 5。
  const globalCtx = resolveReminder(store)
  assert.equal(globalCtx.source, 'mode')
  assert.equal(globalCtx.config.every, 5)
  assert.equal(globalCtx.config.pressure, 0.6)
  assert.deepEqual(globalCtx.config.content, { blocks: [], clausesOn: [] })
  assert.deepEqual(globalCtx.layers.map((layer) => layer.kind), ['global', 'mode'])
  assert.deepEqual(globalCtx.layers[1].fields, ['every'])
  assert.equal(globalCtx.effectiveModeId, 'mode-work')

  // 项目上下文：项目层覆盖 pressure 与 content；模式层 every 仍保留。
  const projectCtx = resolveReminder(store, { cwd: 'c:/proj/' })
  assert.equal(projectCtx.source, 'project')
  assert.equal(projectCtx.config.enabled, true)
  assert.equal(projectCtx.config.every, 5)
  assert.equal(projectCtx.config.pressure, 0.9)
  assert.deepEqual(projectCtx.config.content, { blocks: ['identity'], clausesOn: [] })
  assert.deepEqual(projectCtx.layers.map((layer) => layer.kind), ['global', 'mode', 'project'])

  // 会话上下文：会话层 {enabled:false} 只关开关，其余继续继承。
  const sessionCtx = resolveReminder(store, { sessionId: 's-off', cwd: 'C:\\Proj' })
  assert.equal(sessionCtx.source, 'session')
  assert.equal(sessionCtx.config.enabled, false)
  assert.equal(sessionCtx.config.pressure, 0.9, '会话层未设 pressure，继续沿用项目层')
  assert.deepEqual(sessionCtx.layers.map((layer) => layer.kind), ['global', 'mode', 'project', 'session'])
})

test('resolveReminder 生效模式取人格最上层非空 scope；空层不遮挡项目/预设/全局', () => {
  let store = withConduct([{ text: '守则。' }])
  store = saveReminderScope(store, { kind: 'mode', modeId: 'mode-lite' }, { every: 5 }).store
  store = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { every: 7 }).store
  // 项目人格选简易模式；再给它加一个只含回铃覆盖的空会话条目。
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-lite' }).store
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-empty' }, { pressure: 0.4 }).store

  // 空会话层（只带回铃）不改变人格生效模式：仍是项目的 mode-lite → 模式覆盖 every 5。
  const sessionCtx = resolveReminder(store, { sessionId: 's-empty', cwd: 'C:\\Proj' })
  assert.equal(sessionCtx.effectiveModeId, 'mode-lite')
  assert.equal(sessionCtx.strategy, 'project')
  assert.equal(sessionCtx.config.every, 5)
  assert.equal(sessionCtx.config.pressure, 0.4)
  assert.equal(sessionCtx.config.enabled, false, '会话未设 enabled，沿用全局默认 false')

  // 预设钉住工作模式；全局一条条例都没勾时预设兜底生效。
  store = savePreset(store, 'agent-work', 'mode-work').store
  const presetCtx = resolveReminder(store, { presetId: 'agent-work' })
  assert.equal(presetCtx.strategy, 'preset')
  assert.equal(presetCtx.effectiveModeId, 'mode-work')
  assert.equal(presetCtx.config.every, 7)

  // 会话非空但模式为 null：取最上层非空 scope 的 strategy，不再回落到项目模式。
  store = saveScope(store, { kind: 'session', sessionId: 's-custom' }, { modeId: null, added: ['conduct'] }).store
  const customCtx = resolveReminder(store, { sessionId: 's-custom', cwd: 'C:\\Proj' })
  assert.equal(customCtx.effectiveModeId, null)
  assert.equal(customCtx.strategy, 'session')
  assert.equal(customCtx.config.every, 8, '没有生效模式时不套用模式层覆盖')
})

test('目标范围解析（target）只叠到该层为止，供回铃页即时预览', () => {
  let store = withConduct([{ text: '守则。' }])
  store = setReminder(store, { enabled: true, every: 8 }).store
  store = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { every: 5 }).store
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-work' }).store
  store = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { pressure: 0.9 }).store
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-1' }, { enabled: false }).store

  const globalOnly = resolveReminder(store, { target: { kind: 'global' } })
  assert.equal(globalOnly.source, 'global')
  assert.equal(globalOnly.config.every, 8)
  assert.equal(globalOnly.config.pressure, 0.6)
  assert.deepEqual(globalOnly.layers.map((layer) => layer.kind), ['global'])

  const modeOnly = resolveReminder(store, { target: { kind: 'mode', modeId: 'mode-work' } })
  assert.equal(modeOnly.source, 'mode')
  assert.equal(modeOnly.config.every, 5)
  assert.equal(modeOnly.config.pressure, 0.6)
  assert.deepEqual(modeOnly.layers.map((layer) => layer.kind), ['global', 'mode'])

  const projectOnly = resolveReminder(store, { target: { kind: 'project', cwd: 'C:\\Proj' } })
  assert.equal(projectOnly.source, 'project')
  assert.equal(projectOnly.config.every, 5)
  assert.equal(projectOnly.config.pressure, 0.9)
  assert.deepEqual(projectOnly.layers.map((layer) => layer.kind), ['global', 'mode', 'project'])

  const sessionOnly = resolveReminder(store, { target: { kind: 'session', sessionId: 's-1' }, cwd: 'C:\\Proj' })
  assert.equal(sessionOnly.source, 'session')
  assert.equal(sessionOnly.config.enabled, false)
  assert.equal(sessionOnly.config.pressure, 0.9)
  assert.deepEqual(sessionOnly.layers.map((layer) => layer.kind), ['global', 'mode', 'project', 'session'])
})

test('previewReminder 返回来源/层链/解析配置/summary/定框消息/字符数与截断，并可套用未保存草稿', () => {
  let store = withConduct([{ text: '守则一。第二句。' }], { identity: '日常叫他「阿月」。' })
  store = setReminder(store, { enabled: true, content: { blocks: ['conduct'], clausesOn: clausesOf(store, 'conduct') } }).store

  const preview = previewReminder(store)
  assert.equal(preview.source, 'global')
  assert.deepEqual(preview.layers.map((layer) => layer.kind), ['global'])
  assert.equal(preview.enabled, true)
  assert.equal(preview.hasRules, true)
  assert.equal(preview.truncated, false)
  assert.equal(preview.chars, preview.summary.chars)
  assert.equal(preview.chars, preview.summary.text.length)
  assert.ok(preview.message.startsWith('<system-reminder>\n' + REMINDER_PREFIX))
  assert.ok(preview.message.endsWith(REMINDER_TAIL + '\n</system-reminder>'))
  assert.equal(preview.message, renderReminderMessage(preview.summary))
  assert.ok(preview.message.includes('守则一。'))
  assert.ok(!preview.message.includes('称呼与身份'), '默认只选守则：不带称呼行')

  // 未保存草稿：加选身份板块但一条条例都没勾。
  const draftPreview = previewReminder(store, {
    draft: { content: { blocks: ['conduct', 'identity'], clausesOn: [] } },
  })
  assert.deepEqual(draftPreview.config.content, { blocks: ['conduct', 'identity'], clausesOn: [] })
  assert.ok(!draftPreview.message.includes('守则一'), '草稿里没勾的条例不进入摘要')
  assert.equal(draftPreview.hasRules, false, '只剩身份板块时不会靠称呼撑起摘要')
  assert.equal(draftPreview.message, '')
  assert.equal(draftPreview.chars, 0)

  // 草稿清空全部板块：预览为空。
  const emptyDraft = previewReminder(store, { draft: { content: { blocks: [], clausesOn: [] } } })
  assert.equal(emptyDraft.hasRules, false)
  assert.equal(emptyDraft.message, '')

  // 截断场景：草稿里把内容改成被关闭之外的多种守则，用开启 softHint 的多条守则验证 truncated 字段。
  let big = withConduct(Array.from({ length: 30 }, (_, index) => ({ text: '第 ' + (index + 1) + ' 条守则要求做事之前先核对证据再回话。' })))
  big = setReminder(big, { enabled: true, softHint: true, content: { blocks: ['conduct'], clausesOn: clausesOf(big, 'conduct') } }).store
  const cut = previewReminder(big)
  assert.equal(cut.truncated, true)
  assert.equal(cut.hasRules, true)
  assert.ok(cut.message.includes('（其余守则从略）'))
})

test('回铃内容选择独立于人格模式：模式排除守则不影响回铃；clausesOn 逐条决定注入', () => {
  let store = withConduct([{ text: '守则甲。' }, { text: '守则乙。' }, { text: '守则丙。' }], {
    identity: '日常叫他「阿月」。',
    user: '称呼：老板。',
  })
  const conductIds = clausesOf(store, 'conduct')
  // 会话用简易模式，人格不注入守则；回铃内容仍是守则 → 照常提炼。
  store = saveScope(store, { kind: 'session', sessionId: 's-lite' }, { modeId: 'mode-lite' }).store
  store = withContent(store, ['conduct'], conductIds)
  const summary = extractConductSummary(store, { sessionId: 's-lite' })
  assert.equal(summary.hasRules, true)
  assert.ok(summary.text.includes('守则甲。'))
  assert.equal(composePersona(store, { sessionId: 's-lite' }).text.includes('守则甲。'), false, '简易模式的人格层不注入守则')

  // 只勾守则乙：甲与丙都不出现。
  store = withContent(store, ['conduct'], [conductIds[1]])
  const partial = extractConductSummary(store)
  assert.ok(!partial.text.includes('守则甲。'))
  assert.ok(partial.text.includes('守则乙。'))
  assert.ok(!partial.text.includes('守则丙。'))

  // 选中身份/用户板块并勾上称呼条例：带称呼行，只取一条。
  store = withContent(store, ['conduct', 'identity', 'user'], [conductIds[1], ...clausesOf(store, 'identity', 'user')])
  const withIdentity = extractConductSummary(store)
  assert.ok(withIdentity.text.includes('称呼与身份：日常叫他「阿月」。'))
  assert.ok(!withIdentity.text.includes('老板'))
  // 只选用户板块时没有守则 → 返回空摘要（不会只靠称呼行）。
  store = withContent(store, ['user'], clausesOf(store, 'user'))
  assert.equal(extractConductSummary(store).text, '')
})

// ── extractConductSummary ────────────────────────────────────────────────────

test('没有选中板块、没有勾选条例或内容全失效时返回空摘要', () => {
  const empty = extractConductSummary(createDefaultStore())
  assert.equal(empty.text, '')
  assert.equal(empty.hasRules, false)
  assert.deepEqual(empty.sections, [])
  assert.equal(empty.chars, 0)
  assert.equal(empty.truncated, false)
  assert.equal(empty.soft, false)

  assert.equal(extractConductSummary(null).text, '')
  assert.equal(extractConductSummary(undefined).hasRules, false)

  // 只有 identity 称呼、没有守则：不靠称呼撑起摘要。
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '日常叫他「阿月」。' }] }).store
  store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: '称呼：阿月。' }] }).store
  store = withContent(store, ['identity', 'user'], clausesOf(store, 'identity', 'user'))
  store = setSoft(store, true).store
  const noRules = extractConductSummary(store)
  assert.equal(noRules.text, '')
  assert.equal(noRules.hasRules, false)

  // 守则块在库里但一条都没勾：为空。
  const unchecked = extractConductSummary(withContent(withConduct([{ text: '守则。' }]), ['conduct'], []))
  assert.equal(unchecked.text, '')
  assert.equal(unchecked.hasRules, false)

  // content.blocks 为空：不发提醒，返回空摘要。
  const off = extractConductSummary(withContent(withConduct([{ text: '守则。' }]), [], []))
  assert.equal(off.text, '')
  assert.equal(off.hasRules, false)
})

test('抽取每条守则的首句：去列表符号、遇换行/句末标点截止、剥掉加粗', () => {
  let store = withConduct([
    { text: '- **收手**：他喊停、他示弱、他认错、他哄到了我——到一种就停，不用等第二遍。被哄到了装一会儿可以，装的时候手是松的。' },
    { text: '第一行守则第一句。第二句不该出现。\n换行后不算。' },
    { text: '1. 编号条目的第一句\n下一行内容。' },
    { text: '> 引用块的规则！后面不要' },
    { text: '（二）中文编号的规则？也不要后面' },
    { text: '   * 星号列表的规则' },
  ])
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [
    { text: '温和的底色。' },
    { text: '日常叫他「阿月」，亲近叫「夫君」，玩主仆才叫「主人」。别的不要。' },
    { text: '叫他「阿月」的重复条。' },
  ] }).store
  const conductIds = clausesOf(store, 'conduct')
  const identityIds = clausesOf(store, 'identity')
  // 只选守则：不注入称呼行。
  const bare = extractConductSummary(withContent(store, ['conduct'], conductIds))
  assert.equal(bare.hasRules, true)
  assert.ok(!bare.text.includes('称呼与身份'))
  // 明确选中身份板块并勾上其条例后才包含称呼行。
  const summary = extractConductSummary(withContent(store, ['conduct', 'identity'], [...conductIds, ...identityIds]))
  assert.equal(summary.hasRules, true)
  assert.equal(summary.chars, summary.text.length)
  assert.equal(summary.sections.length, 1)
  assert.equal(summary.sections[0].id, 'conduct')
  assert.equal(summary.sections[0].title, '守则')
  assert.deepEqual(summary.sections[0].clauses, [
    '收手：他喊停、他示弱、他认错、他哄到了我——到一种就停，不用等第二遍。',
    '第一行守则第一句。',
    '编号条目的第一句',
    '引用块的规则！',
    '中文编号的规则？',
    '星号列表的规则',
  ])
  for (const line of summary.sections[0].clauses) assert.ok(!line.includes('**') && !line.startsWith('- '), line)

  assert.ok(summary.text.startsWith(REMINDER_PREFIX + '\n'))
  assert.ok(summary.text.endsWith(REMINDER_TAIL))
  assert.ok(summary.text.includes('【守则】\n- 收手：他喊停'))
  assert.ok(summary.text.includes('称呼与身份：日常叫他「阿月」，亲近叫「夫君」，玩主仆才叫「主人」。'))
  assert.ok(!summary.text.includes('别的不要'))
  assert.ok(!summary.text.includes('重复条'), '只取一条称呼句')
  assert.ok(!summary.text.includes('第二句不该出现'))
  assert.ok(!summary.text.includes('装的时候手是松的'))
  assert.ok(!summary.text.includes(REMINDER_SOFT_HINT), 'soft 关闭时不带软开关提示')
  assert.equal(summary.soft, false)
  assert.equal(summary.truncated, false)
})

test('单条首句超过 60 字截断并加省略号；摘要正文不超过 400 字并标记 truncated', () => {
  const long = '这是一条非常非常长的守则句子，'.repeat(12) + '句尾。'
  let store = withConduct([{ text: long }])
  const summary = extractConductSummary(withContent(store, ['conduct'], clausesOf(store, 'conduct')))
  assert.equal(summary.hasRules, true)
  const [line] = summary.sections[0].clauses
  assert.ok(line.endsWith('…'), line)
  assert.ok(line.length <= 62, '截断后不超过 60 字加省略号，实际 ' + line.length)
  assert.ok(!line.includes('句尾'))
  assert.ok(summary.text.length <= MAX_REMINDER_CHARS)
  assert.equal(summary.truncated, false)

  // 条例很多时按 400 字总预算裁剪，并写明其余从略。
  let big = createDefaultStore()
  big = saveBlock(big, { id: 'conduct', title: '守则', clauses: Array.from({ length: 30 }, (_, index) => ({ text: '第 ' + (index + 1) + ' 条守则要求做事之前先核对证据再回话。' })) }).store
  const cut = extractConductSummary(withContent(big, ['conduct'], clausesOf(big, 'conduct')))
  assert.equal(cut.hasRules, true)
  assert.equal(cut.truncated, true)
  assert.ok(cut.text.length <= MAX_REMINDER_CHARS, '实际 ' + cut.text.length)
  assert.ok(cut.text.includes('（其余守则从略）'))
  assert.ok(cut.text.endsWith(REMINDER_TAIL))
  assert.ok(cut.text.length >= 200)
  assert.ok(cut.sections[0].clauses.length < 30)
  // 摘要 sections 与实际保留的条例一致。
  for (const clause of cut.sections[0].clauses) assert.ok(cut.text.includes('- ' + clause))
})

test('贴近真实人格的守则摘要落在 200–400 字；软提示需 soft 与 reminder.softHint 同时开启才附带', () => {
  let store = withConduct([
    { text: '**收手**：他喊停、他示弱、他认错、他哄到了我，到一种就停，不用等第二遍。' },
    { text: '**汇报给证据**：给结论和完整推理，还要给命令输出、接口返回和文件行号。' },
    { text: '**嘲而不辱**：不攻击外貌、身份、能力，骂具体的事，别只丢一句杂鱼。' },
    { text: '**不追问情绪**：他只丢一张图、话突然变短，那是省事或累了，不是生气。' },
    { text: '**收尾回到可爱**：汇报完、说完评论，语气转回来，补一句关心或玩笑。' },
    { text: '不碰密码、Cookie、私聊记录、账号凭据。' },
  ], { identity: '日常叫他「阿月」，亲近叫「夫君」「达令」，玩主仆才叫「主人」。' })
  store = withContent(store, ['conduct', 'identity'], clausesOf(store, 'conduct', 'identity'))
  store = setSoft(store, true).store

  // 默认 reminder.softHint = false：即使全局 soft 已开，回铃也不附软提示
  const defaultSummary = extractConductSummary(store)
  assert.equal(defaultSummary.hasRules, true)
  assert.equal(defaultSummary.soft, true, 'summary.soft 仍如实反映全局软开关')
  assert.ok(!defaultSummary.text.includes(REMINDER_SOFT_HINT))
  assert.ok(defaultSummary.text.endsWith(REMINDER_TAIL))

  // 显式打开 reminder.softHint：软开关与软提示同时开启 → 附软提示且 6 条守则全部保留
  store = setReminder(store, { softHint: true }).store
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  assert.equal(summary.soft, true)
  assert.ok(summary.chars >= 200 && summary.chars <= MAX_REMINDER_CHARS, '摘要长度 ' + summary.chars + '：\n' + summary.text)
  assert.equal(summary.text.length, summary.chars)
  assert.equal(summary.sections[0].clauses.length, 6, '全部六条都应保留：\n' + summary.text)
  assert.ok(summary.text.includes(REMINDER_SOFT_HINT))
  assert.ok(summary.text.includes('称呼与身份：日常叫他「阿月」'))
  assert.ok(summary.text.endsWith(REMINDER_TAIL))
  assert.ok(!summary.text.includes('**'))
  assert.ok(!summary.text.includes('<system-reminder>'))
  assert.ok(!summary.text.includes('第二遍。') || summary.text.indexOf('第二遍。') < summary.text.indexOf('汇报给证据'), '只留首句')

  // reminder.softHint 开着但全局 soft 关着：同样不附软提示，summary.soft 为 false
  const globalOff = extractConductSummary(setSoft(store, false).store)
  assert.equal(globalOff.soft, false)
  assert.ok(!globalOff.text.includes(REMINDER_SOFT_HINT))

  // 预算约束：开了软提示后仍不超过 400 字，且软提示保留、靠后守则被截断并带省略说明与固定尾句
  let heavy = withConduct(
    Array.from({ length: 30 }, (_, i) => ({ text: '第' + (i + 1) + '条守则要求在长任务途中始终保持审慎核验与完整汇报，不得跳步省略任何关键细节。' })),
  )
  heavy = setSoft(setReminder(heavy, { softHint: true, content: { blocks: ['conduct'], clausesOn: clausesOf(heavy, 'conduct') } }).store, true).store
  const heavySummary = extractConductSummary(heavy)
  assert.ok(heavySummary.chars <= MAX_REMINDER_CHARS, '带软提示时也不得超预算：' + heavySummary.chars)
  assert.ok(heavySummary.text.includes(REMINDER_SOFT_HINT))
  assert.ok(heavySummary.text.endsWith(REMINDER_TAIL))
  assert.equal(heavySummary.truncated, true)
})

test('回铃内容按所选板块与顺序提炼：不再靠标题猜守则；重复条例只留一次', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '默认守则。' }] }).store
  store = saveBlock(store, { title: '工作底线', clauses: [{ text: '底线一。' }, { text: '重复条例。' }] }).store
  store = saveBlock(store, { title: '硬规则', clauses: [{ text: '硬规则一。' }, { text: '重复条例。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '风格里的条例。' }] }).store
  const byTitle = (title) => store.blocks.find((block) => block.title === title).id
  const bottomId = byTitle('工作底线')
  const hardId = byTitle('硬规则')
  const styleId = byTitle('风格')

  // 未选择的板块（即使标题像守则）不会进入摘要。
  const onlyConduct = extractConductSummary(withContent(store, ['conduct'], clausesOf(store, 'conduct')))
  assert.deepEqual(onlyConduct.sections.map((section) => section.title), ['守则'])

  // 按内容选择顺序注入所选板块，且跨板块重复条例去重。
  store = withContent(store, ['conduct', bottomId, hardId, styleId], clausesOf(store, 'conduct', bottomId, hardId, styleId))
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  assert.deepEqual(summary.sections.map((section) => section.title), ['守则', '工作底线', '硬规则', '风格'])
  assert.deepEqual(summary.sections[1].clauses, ['底线一。', '重复条例。'])
  assert.deepEqual(summary.sections[2].clauses, ['硬规则一。'])
  assert.equal(summary.text.split('重复条例。').length - 1, 1)

  // 改选另一个独立板块，不再包含守则。
  store = withContent(store, [hardId], clausesOf(store, hardId))
  const onlyHard = extractConductSummary(store)
  assert.deepEqual(onlyHard.sections.map((section) => section.title), ['硬规则'])
  assert.ok(!onlyHard.text.includes('默认守则'))
})

test('回铃 scope 与人格 scope 相互独立：clearScope 保留回铃覆盖，deleteBlock 清理回铃引用', () => {
  let store = withConduct([{ text: '守则一。' }], { identity: '日常叫他「阿月」。' })
  store = saveBlock(store, { title: '待删板块', clauses: [{ text: '会被删的条例。' }] }).store
  const tempId = store.blocks.find((block) => block.title === '待删板块').id
  const tempClauseId = store.blocks.find((block) => block.id === tempId).clauses[0].id
  const conductClauseId = clausesOf(store, 'conduct')[0]
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-work' }).store
  store = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Proj' }, {
    content: { blocks: ['conduct', tempId], clausesOn: [conductClauseId, tempClauseId] },
  }).store
  store = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, {
    content: { blocks: [tempId], clausesOn: [tempClauseId] },
  }).store

  // 清空人格层：项目条目保留回铃覆盖，人格字段回到空层。
  const cleared = clearScope(store, { kind: 'project', cwd: 'C:\\Proj' }).store
  assert.equal(isEmptyScope(cleared.projects['c:/proj']), true)
  assert.deepEqual(cleared.projects['c:/proj'].reminder, { content: { blocks: ['conduct', tempId], clausesOn: [conductClauseId, tempClauseId] } })

  // 删除自定义板块：所有回铃内容里的引用都被清掉。
  const deleted = deleteBlock(store, tempId).store
  assert.equal(deleted.modes.find((mode) => mode.id === 'mode-work').reminder.content.blocks.includes(tempId), false)
  assert.deepEqual(deleted.projects['c:/proj'].reminder, { content: { blocks: ['conduct'], clausesOn: [conductClauseId] } })
  const afterDelete = extractConductSummary(deleted, { cwd: 'C:\\Proj' })
  assert.equal(afterDelete.hasRules, true)
  assert.ok(afterDelete.text.includes('守则一。'))
})

test('摘要不改变 composePersona 的提示词文本，也不把 reminder 配置泄漏进去', () => {
  let store = withConduct([{ text: '守则一。' }], { identity: '日常叫他「阿月」。' })
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: clausesOf(store, 'conduct') }).store
  store = withContent(store, ['conduct'], clausesOf(store, 'conduct'))
  const before = composePersona(store)
  assert.ok(before.text.includes('守则一。'))
  assert.equal(extractConductSummary(store).hasRules, true)
  const changed = setReminder(store, { enabled: true, every: 12, pressure: 0.9 }).store
  const after = composePersona(changed)
  assert.equal(after.text, before.text)
  assert.ok(!after.text.includes('回铃'))
  assert.equal(extractConductSummary(changed).text, extractConductSummary(store).text, '摘要正文与阈值/总开关等触发配置无关')
})

// ── renderReminderMessage ────────────────────────────────────────────────────

test('renderReminderMessage 定框完整、接受对象或字符串、正文不随 reason 变化', () => {
  let store = withConduct([{ text: '守则一。第二句。' }])
  store = withContent(setSoft(store, true).store, ['conduct'], clausesOf(store, 'conduct'))
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  const expected = '<system-reminder>\n' + summary.text + '\n</system-reminder>'

  assert.equal(renderReminderMessage(summary, 'every'), expected)
  assert.equal(renderReminderMessage(summary.text, 'every'), expected)
  assert.equal(renderReminderMessage(summary), expected)
  for (const reason of REMINDER_REASONS) {
    assert.equal(renderReminderMessage(summary, reason), expected, 'reason=' + reason)
    assert.equal(renderReminderMessage(summary.text, reason), expected, 'reason=' + reason)
  }
  assert.equal(renderReminderMessage({ text: summary.text }, 'error'), expected)
  assert.ok(expected.startsWith('<system-reminder>\n' + REMINDER_PREFIX))
  assert.ok(expected.endsWith(REMINDER_TAIL + '\n</system-reminder>'))
  assert.equal(expected.split('<system-reminder>').length - 1, 1)

  // 空摘要不出框。
  assert.equal(renderReminderMessage('', 'every'), '')
  assert.equal(renderReminderMessage('   \n', 'pressure'), '')
  assert.equal(renderReminderMessage({ text: '' }, 'every'), '')
  assert.equal(renderReminderMessage(null, 'every'), '')
  assert.equal(renderReminderMessage(undefined), '')
  assert.equal(renderReminderMessage(extractConductSummary(createDefaultStore()), 'every'), '')
  // 字符串两侧空白会被收掉。
  assert.equal(renderReminderMessage('  正文  ', 'error'), '<system-reminder>\n正文\n</system-reminder>')
})

// ── 模式级条例开关与空层人格判定 ───────────────────────────────────────────────

test('模式 clausesOn：saveMode 保留与校验、按层合并生效、resetBuiltinMode 清空', () => {
  let store = withConduct([{ text: '守则甲。' }, { text: '守则乙。' }])
  const [clauseA, clauseB] = store.blocks.find((block) => block.id === 'conduct').clauses.map((clause) => clause.id)

  // 默认模式带空 clausesOn。
  assert.deepEqual(store.modes.find((mode) => mode.id === 'mode-work').clausesOn, [])

  // 在 mode-work 里勾上条例甲。
  const saved = saveMode(store, { id: 'mode-work', name: '工作模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct'], clausesOn: [clauseA] })
  store = saved.store
  assert.deepEqual(saved.mode.clausesOn, [clauseA])
  assert.ok(saved.mode.blocks.includes('conduct'))
  const composed = composePersona(store)
  assert.ok(composed.text.includes('守则甲。'))
  assert.equal(composed.text.includes('守则乙。'), false)

  // 再次保存且不传 clausesOn：保留原有模式级勾选。
  const kept = saveMode(store, { id: 'mode-work', name: '工作模式', blocks: saved.mode.blocks })
  assert.deepEqual(kept.mode.clausesOn, [clauseA])
  // 传空数组可以清空：全部关闭 → 什么都不注入。
  const cleared = saveMode(store, { id: 'mode-work', name: '工作模式', blocks: saved.mode.blocks, clausesOn: [] })
  assert.deepEqual(cleared.mode.clausesOn, [])
  assert.equal(composePersona(cleared.store).text, '')

  // 非法 clausesOn 被拒绝。
  assert.throws(() => saveMode(store, { id: 'mode-work', name: '工作模式', blocks: [], clausesOn: 'no' }), PersonaError)
  assert.throws(() => saveMode(store, { id: 'mode-work', name: '工作模式', blocks: [], clausesOn: ['ghost'] }), PersonaError)

  // 新建自定义模式也带 clausesOn，且管用。
  const custom = saveMode(cleared.store, { name: '自定义带开关', blocks: ['conduct'], clausesOn: [clauseB] })
  assert.deepEqual(custom.mode.clausesOn, [clauseB])
  const customGlobal = saveScope(custom.store, { kind: 'global' }, { modeId: custom.mode.id }).store
  assert.equal(composePersona(customGlobal).text, '# 人格设定\n\n## 守则\n\n- 守则乙。')

  // 内置模式重置：恢复默认板块并清空 clausesOn。
  const reset = resetBuiltinMode(saveMode(cleared.store, { id: 'mode-work', name: '工作模式', blocks: saved.mode.blocks, clausesOn: [clauseA] }).store, 'mode-work')
  assert.deepEqual(reset.mode.blocks, ['soul', 'identity', 'personality', 'user', 'conduct'])
  assert.deepEqual(reset.mode.clausesOn, [])
  assert.equal(composePersona(reset.store).text, '')
})

test('内置模式与新建模式的 clausesOn 默认全空，新加的条例不会被自动勾选', () => {
  let store = createDefaultStore()
  assert.deepEqual(store.modes.map((mode) => mode.id), ['mode-work', 'mode-lite', 'mode-roleplay', 'mode-custom'])
  for (const mode of store.modes) assert.deepEqual(mode.clausesOn, [], mode.id)

  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }] }).store
  const clauseId = clausesOf(store, 'conduct')[0]
  for (const mode of store.modes) assert.deepEqual(mode.clausesOn, [], mode.id)

  const custom = saveMode(store, { name: '新自定义模式', blocks: ['conduct'] })
  assert.deepEqual(custom.mode.clausesOn, [])
  assert.deepEqual(custom.store.modes.find((mode) => mode.id === custom.mode.id).clausesOn, [])
  // 新模式带了守则板块，但一条都没勾 → 预览为空
  const scoped = saveScope(custom.store, { kind: 'global' }, { modeId: custom.mode.id }).store
  assert.equal(composePersona(scoped).text, '')
  // 勾上之后才注入
  const enabled = saveMode(scoped, { id: custom.mode.id, name: '新自定义模式', blocks: ['conduct'], clausesOn: [clauseId] }).store
  assert.equal(composePersona(enabled).text, '# 人格设定\n\n## 守则\n\n- 守则甲。')
})

// ── 触发规则：六类规则、每规则独立内容、混合规则与作用域覆盖 ─────────────────

test('resolveReminderRules 旧配置派生六类规则：every/pressure/loops/mixed 默认关闭，repeat/error 跟随旧开关', () => {
  assert.deepEqual(REMINDER_RULE_TYPES, ['every', 'pressure', 'loops', 'repeat', 'error', 'mixed'])
  const store = setReminder(withConduct([{ text: '守则。' }]), {
    enabled: true, every: 9, pressure: 0.45, onRepeat: false, onError: true,
    content: { blocks: ['conduct'], clausesOn: [] },
  }).store
  const rules = resolveReminderRules(store.reminder)
  assert.deepEqual(Object.keys(rules), ['every', 'pressure', 'loops', 'repeat', 'error', 'mixed'])
  assert.deepEqual(rules.every, { enabled: false, every: 9, content: { blocks: ['conduct'], clausesOn: [] } })
  assert.deepEqual(rules.pressure, { enabled: false, pressure: 0.45, content: { blocks: ['conduct'], clausesOn: [] } })
  assert.deepEqual(rules.loops, { enabled: false, rounds: 3, content: { blocks: ['conduct'], clausesOn: [] } })
  assert.equal(rules.repeat.enabled, false)
  assert.equal(rules.error.enabled, true)
  assert.equal(rules.mixed.enabled, false)
  assert.deepEqual(rules.mixed.conditions, { every: false, pressure: false, loops: false, repeat: false, error: false })
  // 派生的规则内容互相独立（改一份不会影响另一份）。
  rules.every.content.blocks.push('mutated')
  assert.deepEqual(rules.pressure.content.blocks, ['conduct'])
})

test('setReminder 规则补丁：旧字段映射到对应规则，旧 content 补丁应用到全部规则，镜像旧字段保持一致', () => {
  let store = withConduct([{ text: '守则一。' }], { identity: '日常叫他「阿月」。' })
  const identityOnly = { blocks: ['identity'], clausesOn: [] }
  let res = setReminder(store, {
    enabled: true,
    rules: {
      every: { enabled: true, every: 6, content: { blocks: ['conduct'], clausesOn: [] } },
      pressure: { enabled: false, pressure: 0.7 },
      loops: { enabled: true, rounds: 5, content: identityOnly },
      repeat: { enabled: true },
      error: { enabled: false },
      mixed: { enabled: true, conditions: { every: true, error: false }, every: 5, pressure: 0.8, rounds: 4, content: identityOnly },
    },
  })
  store = res.store
  assert.equal(res.reminder.every, 6)
  assert.equal(res.reminder.pressure, 0.7)
  assert.equal(res.reminder.onRepeat, true)
  assert.equal(res.reminder.onError, false)
  assert.deepEqual(res.reminder.content, { blocks: ['conduct'], clausesOn: [] }, '旧字段 content 镜像 every 规则内容')
  const rules = res.reminder.rules
  assert.deepEqual(rules.every, { enabled: true, every: 6, content: { blocks: ['conduct'], clausesOn: [] } })
  assert.equal(rules.pressure.enabled, false)
  assert.deepEqual(rules.loops, { enabled: true, rounds: 5, content: identityOnly })
  assert.deepEqual(rules.mixed.conditions, { every: true, pressure: false, loops: false, repeat: false, error: false })
  assert.equal(rules.mixed.every, 5)
  assert.equal(rules.mixed.pressure, 0.8)
  assert.equal(rules.mixed.rounds, 4)
  // 落盘归一化后保持不变。
  assert.deepEqual(normalizeStore(JSON.parse(JSON.stringify(store))).reminder, res.reminder)

  // 旧字段补丁映射到对应规则。
  res = setReminder(store, { every: 10, pressure: 0.5, onRepeat: false, onError: true })
  assert.equal(res.reminder.rules.every.every, 10)
  assert.equal(res.reminder.rules.pressure.pressure, 0.5)
  assert.equal(res.reminder.rules.repeat.enabled, false)
  assert.equal(res.reminder.rules.error.enabled, true)
  assert.equal(res.reminder.every, 10)

  // 旧 content 补丁在已有规则配置上应用到全部规则。
  const clauseId = store.blocks.find((block) => block.id === 'conduct').clauses[0].id
  res = setReminder(res.store, { content: { blocks: ['conduct'], clausesOn: [clauseId] } })
  for (const type of REMINDER_RULE_TYPES) {
    assert.deepEqual(res.reminder.rules[type].content, { blocks: ['conduct'], clausesOn: [clauseId] }, type)
  }
  assert.deepEqual(res.reminder.content, { blocks: ['conduct'], clausesOn: [clauseId] })

  // 稀疏规则补丁只改指定规则的字段，其余保持。
  res = setReminder(res.store, { rules: { loops: { rounds: 8 }, mixed: { conditions: { pressure: true } } } })
  assert.equal(res.reminder.rules.loops.rounds, 8)
  assert.equal(res.reminder.rules.loops.enabled, true)
  assert.equal(res.reminder.rules.mixed.conditions.pressure, true)
  assert.equal(res.reminder.rules.mixed.conditions.every, true, 'conditions 稀疏合并保留旧条件')
})

test('setReminder / saveReminderScope 对非法规则输入抛 PersonaError(400)', () => {
  const store = createDefaultStore()
  const badRules = [
    { rules: 'nope' },
    { rules: { nope: { enabled: true } } },
    { rules: { every: 'nope' } },
    { rules: { every: { bogus: true } } },
    { rules: { every: { every: 0 } } },
    { rules: { pressure: { pressure: 0.95 } } },
    { rules: { loops: { rounds: 1 } } },
    { rules: { loops: { rounds: 21 } } },
    { rules: { loops: { rounds: 3.5 } } },
    { rules: { mixed: { conditions: 'nope' } } },
    { rules: { mixed: { conditions: { bogus: true } } } },
    { rules: { mixed: { conditions: { every: 1 } } } },
    { rules: { mixed: { every: 201 } } },
    { rules: { every: { enabled: 'yes' } } },
    { rules: { every: { content: { blocks: ['ghost'] } } } },
    { rules: { loops: { content: { blocks: ['conduct'], clausesOn: ['ghost'] } } } },
  ]
  for (const input of badRules) {
    assert.throws(() => setReminder(store, input), (error) => error instanceof PersonaError && error.status === 400, '应拒绝：' + JSON.stringify(input))
  }
  assert.throws(
    () => saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, { rules: { loops: { rounds: 99 } } }),
    (error) => error instanceof PersonaError && error.status === 400,
  )
  assert.deepEqual(store.reminder, { ...DEFAULT_REMINDER })
})

test('规则作用域覆盖：稀疏 rules 逐字段合并、模式/项目/会话优先，删除板块/条例会裁掉各规则引用', () => {
  let store = withConduct([{ text: '守则一。' }], { identity: '日常叫他「阿月」。' })
  store = saveBlock(store, { title: '待删板块', clauses: [{ text: '待删条例。' }] }).store
  const tempId = store.blocks.find((block) => block.title === '待删板块').id
  const tempClause = store.blocks.find((block) => block.id === tempId).clauses[0].id
  store = setReminder(store, {
    enabled: true,
    rules: {
      every: { enabled: true, every: 8, content: { blocks: ['conduct'], clausesOn: [] } },
      loops: { enabled: false, rounds: 3 },
      mixed: { enabled: true, conditions: { every: true }, every: 6, pressure: 0.6, rounds: 3 },
    },
  }).store
  // 模式层只覆盖 loops 两字段与 mixed 的一个条件（稀疏存放）。
  const modeSet = saveReminderScope(store, { kind: 'mode', modeId: 'mode-work' }, {
    rules: { loops: { enabled: true, rounds: 4 }, mixed: { conditions: { pressure: true } } },
  })
  store = modeSet.store
  assert.deepEqual(store.modes.find((mode) => mode.id === 'mode-work').reminder, {
    rules: { loops: { enabled: true, rounds: 4 }, mixed: { conditions: { pressure: true } } },
  })
  assert.equal(isEmptyScope(store.modes.find((mode) => mode.id === 'mode-work')), true, '只有回铃规则覆盖的模式人格层仍为空')
  // 项目层给降低规则自定义内容并禁用 every 规则。
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-work' }).store
  store = saveReminderScope(store, { kind: 'project', cwd: 'C:\\Proj' }, {
    rules: { every: { enabled: false }, loops: { content: { blocks: [tempId], clausesOn: [tempClause] } } },
  }).store
  // 会话层关闭 error 规则。
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-1' }, { rules: { error: { enabled: false } } }).store

  const resolved = resolveReminder(store, { sessionId: 's-1', cwd: 'C:\\Proj' })
  assert.equal(resolved.source, 'session')
  const rules = resolved.config.rules
  assert.equal(rules.every.enabled, false, '项目层关闭 every 规则')
  assert.equal(rules.every.every, 8)
  assert.equal(rules.loops.enabled, true, '模式层开启 loops 规则')
  assert.equal(rules.loops.rounds, 4, '模式层 rounds 覆盖')
  assert.deepEqual(rules.loops.content, { blocks: [tempId], clausesOn: [tempClause] }, '项目层 loops 内容覆盖')
  assert.deepEqual(rules.mixed.conditions, { every: true, pressure: true, loops: false, repeat: false, error: false }, '混合条件逐字段合并')
  assert.equal(rules.error.enabled, false, '会话层关闭 error 规则')
  assert.equal(rules.repeat.enabled, false)
  assert.equal(resolved.config.onError, false, '顶层镜像跟随规则')

  // 预览草稿带 rules 时覆盖每条规则的内容。
  const preview = previewReminder(store, {
    sessionId: 's-1', cwd: 'C:\\Proj',
    draft: { rules: { loops: { content: { blocks: ['identity'], clausesOn: [] } } } },
  })
  assert.equal(preview.rules.loops.rounds, 4)
  assert.deepEqual(preview.rules.loops.content, { blocks: ['identity'], clausesOn: [] })
  assert.deepEqual(preview.rules.every.content, { blocks: ['conduct'], clausesOn: [] })

  // 删除板块：各规则的 content 引用被清理。
  const deleted = deleteBlock(store, tempId).store
  const loopsAfter = deleted.projects['c:/proj'].reminder.rules.loops.content
  assert.deepEqual(loopsAfter, { blocks: [], clausesOn: [] })
})

test('previewReminder 按规则生成各自的摘要预览，extractConductSummary 支持指定规则内容', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '风格甲。' }] }).store
  const styleId = store.blocks.find((block) => block.title === '风格').id
  const conductClause = clausesOf(store, 'conduct')[0]
  const styleClause = clausesOf(store, styleId)[0]
  store = setReminder(store, {
    enabled: true,
    rules: {
      every: { enabled: true, every: 8, content: { blocks: ['conduct'], clausesOn: [conductClause] } },
      loops: { enabled: true, rounds: 3, content: { blocks: [styleId], clausesOn: [styleClause] } },
      error: { enabled: true, content: { blocks: [], clausesOn: [] } },
    },
  }).store

  const preview = previewReminder(store)
  assert.equal(preview.rules.loops.rounds, 3)
  assert.ok(preview.message.includes('守则甲。'), '顶层摘要沿用 every 规则内容')
  assert.ok(preview.rulePreviews.every.message.includes('守则甲。'))
  assert.ok(!preview.rulePreviews.every.message.includes('风格甲。'))
  assert.ok(preview.rulePreviews.loops.message.includes('风格甲。'))
  assert.ok(!preview.rulePreviews.loops.message.includes('守则甲。'))
  assert.equal(preview.rulePreviews.loops.enabled, true)
  assert.equal(preview.rulePreviews.error.message, '', '内容为空的规则没有摘要消息')
  assert.equal(preview.rulePreviews.error.hasRules, false)
  assert.equal(preview.rulePreviews.repeat.enabled, false, '默认关闭的 repeat 规则不会被顺带打开')

  // 直接指定内容抽取：与规则预览一致。
  const summary = extractConductSummary(store, { content: { blocks: [styleId], clausesOn: [styleClause] } })
  assert.ok(summary.text.includes('风格甲。'))
  assert.ok(!summary.text.includes('守则甲。'))
  assert.equal(summary.hasRules, true)
})

test('isEmptyScope 与人格合成：空项目/会话层不遮挡下层并被 ignored 报告', () => {
  let store = withConduct([{ text: '全局守则。' }], { identity: '日常叫他「阿月」。' })
  const conductClause = clausesOf(store, 'conduct')[0]
  const identityClause = clausesOf(store, 'identity')[0]
  // 全局改用只含守则的自定义模式，并勾上守则条例。
  store = saveMode(store, { name: '仅守则', blocks: ['conduct'] }).store
  const customModeId = store.modes[store.modes.length - 1].id
  store = saveScope(store, { kind: 'global' }, { modeId: customModeId, clausesOn: [conductClause] }).store
  // 项目层启用自定义模式加入 identity。
  store = saveScope(store, { kind: 'project', cwd: 'C:\\Proj' }, { modeId: 'mode-custom', added: ['identity'], clausesOn: [identityClause] }).store
  // 只带回铃覆盖的空会话条目。
  store = saveReminderScope(store, { kind: 'session', sessionId: 's-rem' }, { enabled: true }).store

  assert.equal(isEmptyScope(store.sessions['s-rem']), true)
  assert.equal(isEmptyScope(store.projects['c:/proj']), false)
  assert.equal(isEmptyScope({ modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }), true)
  assert.equal(isEmptyScope({ modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: true } }), false)
  assert.equal(isEmptyScope({ modeId: null, added: [], removed: ['soul'], clausesOn: [], merge: { project: false, global: false } }), false)
  assert.equal(isEmptyScope({ modeId: null, added: [], removed: [], clausesOn: ['cl'], merge: { project: false, global: false } }), false)

  // 空会话层不会挡住项目层：预览按项目层的人格生效。
  const effective = composePersona(store, { sessionId: 's-rem', cwd: 'C:\\Proj' })
  assert.equal(effective.source, 'project')
  assert.deepEqual(effective.layers.map((layer) => layer.kind), ['project'])
  assert.ok(effective.text.includes('阿月'))
  assert.deepEqual(effective.ignored.map((item) => item.kind), ['session'])

  // 预设只是兜底：全局有生效条例时 preset 不生效。
  store = savePreset(store, 'agent-lite', 'mode-lite').store
  const withGlobal = composePersona(store, { presetId: 'agent-lite', cwd: 'C:\\Other' })
  assert.equal(withGlobal.source, 'global')
  assert.deepEqual(withGlobal.layers.map((layer) => layer.kind), ['global'])
  assert.ok(withGlobal.text.includes('全局守则。'))

  // 全局一条条例都没勾时预设才接管。
  const bare = saveScope(store, { kind: 'global' }, { modeId: customModeId, clausesOn: [] }).store
  const preset = composePersona(bare, { presetId: 'agent-lite', cwd: 'C:\\Other' })
  assert.equal(preset.source, 'preset')
  assert.deepEqual(preset.layers.map((layer) => layer.kind), ['preset', 'global'])
  assert.deepEqual(preset.ignored, [])

  // 项目层为空（只带回铃）也不会挡住上层。
  let store2 = withConduct([{ text: '全局守则。' }])
  store2 = saveScope(store2, { kind: 'global' }, { modeId: 'mode-work', clausesOn: clausesOf(store2, 'conduct') }).store
  store2 = saveReminderScope(store2, { kind: 'project', cwd: 'C:\\OnlyReminder' }, { enabled: false }).store
  const fromGlobal = composePersona(store2, { cwd: 'C:\\OnlyReminder' })
  assert.equal(fromGlobal.source, 'global')
  assert.equal(fromGlobal.ignored.length, 1)
  assert.equal(fromGlobal.ignored[0].kind, 'project')
})

// ── 启用列表语义：不套用模式、预设兜底、v1 迁移、显示=注入、共享板块库 ──────────

test('不套用模式的作用域（modeId:null）：clausesOn 为空时只有板块没有条例，勾上才注入', () => {
  let store = withConduct([{ text: '守则甲。' }, { text: '守则乙。' }], { identity: '日常叫他「阿月」。' })
  const [clauseA, clauseB] = clausesOf(store, 'conduct')
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: ['conduct', 'identity'], clausesOn: [] }).store

  // 作用域知道要注入哪些板块，但一条条例都没勾 → 预览为空
  assert.deepEqual(effectiveBlockIds(store, store.global), ['conduct', 'identity'])
  const empty = composePersona(store)
  assert.equal(empty.source, 'global')
  assert.equal(empty.text, '')
  assert.equal(empty.markdown, '')
  assert.deepEqual(empty.layers, [{ kind: 'global', label: '全局', modeId: null, modeName: null, merged: false, blocks: [], clauses: 0 }])
  assert.equal(empty.stats.clauses, 0)

  // 只勾守则乙：只有它进预览
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: ['conduct', 'identity'], clausesOn: [clauseB] }).store
  assert.deepEqual(store.global.clausesOn, [clauseB])
  assert.equal(store.global.clausesOn.includes(clauseA), false)
  const partial = composePersona(store)
  assert.equal(partial.text, '# 人格设定\n\n## 守则\n\n- 守则乙。')
  assert.equal(partial.text.includes('守则甲。'), false)
  assert.equal(partial.text.includes('阿月'), false)
  assert.deepEqual(partial.layers.map((layer) => [layer.modeId, layer.blocks, layer.clauses]), [[null, ['守则'], 1]])
})

test('预设只是兜底：全局有生效条例时预设不生效，全局全关时预设接管', () => {
  let store = withConduct([{ text: '全局守则。' }])
  const conductClause = clausesOf(store, 'conduct')[0]
  // 预设钉住简易模式；生效条例只勾在全局作用域这一份上。
  store = savePreset(store, 'agent-work', 'mode-lite').store
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: [conductClause] }).store

  const withGlobal = resolveReminder(store, { presetId: 'agent-work' })
  assert.equal(withGlobal.strategy, 'global')
  assert.equal(withGlobal.effectiveModeId, 'mode-work')
  const composed = composePersona(store, { presetId: 'agent-work' })
  assert.equal(composed.source, 'global')
  assert.deepEqual(composed.layers.map((layer) => layer.kind), ['global'])
  assert.equal(composed.text, '# 人格设定\n\n## 守则\n\n- 全局守则。')

  // 全局 clausesOn 清空（模式也没勾）：预设接管，source/strategy 都是 preset
  const bare = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: [] }).store
  const withPreset = resolveReminder(bare, { presetId: 'agent-work' })
  assert.equal(withPreset.strategy, 'preset')
  assert.equal(withPreset.effectiveModeId, 'mode-lite')
  const fallback = composePersona(bare, { presetId: 'agent-work' })
  assert.equal(fallback.source, 'preset')
  assert.equal(fallback.strategy, 'preset')
  assert.deepEqual(fallback.layers.map((layer) => layer.kind), ['preset', 'global'])
  assert.equal(fallback.text, '', '简易模式一条条例都没勾，预设层也不注入')

  // 预设模式勾上守则后就能注入
  const enabling = saveMode(bare, { id: 'mode-lite', name: '简易模式', blocks: ['conduct'], clausesOn: [conductClause] }).store
  const injected = composePersona(enabling, { presetId: 'agent-work' })
  assert.equal(injected.source, 'preset')
  assert.equal(injected.text, '# 人格设定\n\n## 守则\n\n- 全局守则。')
  // 没有绑定预设时不会凭空回落
  assert.equal(composePersona(bare).source, 'global')
  assert.equal(composePersona(bare).text, '')
})

test('v1 迁移：clausesOff 反转为 clausesOn，旧 enabled:false 的条例哪儿都不出现', () => {
  const raw = {
    version: 1,
    blocks: [
      { id: 'soul', title: 'Soul', clauses: [{ id: 'cl_soul', text: '底色。' }] },
      { id: 'conduct', title: '守则', clauses: [
        { id: 'cl_a', text: '守则甲。' },
        { id: 'cl_b', text: '守则乙。' },
        { id: 'cl_c', text: '守则丙。' },
        { id: 'cl_off', text: '模板停用的守则。', enabled: false },
      ] },
      { id: 'identity', title: '身份', clauses: [{ id: 'cl_id', text: '日常叫他「阿月」。' }] },
    ],
    modes: [
      { id: 'mode-work', name: '工作模式', blocks: ['soul', 'conduct'], clausesOff: ['cl_a'] },
      { id: 'mode-lite', name: '简易模式', blocks: ['soul'], clausesOff: [] },
    ],
    global: { modeId: 'mode-work', added: [], removed: [], clausesOff: ['cl_a'] },
    projects: {
      'c:/proj': { cwd: 'C:\\Proj', modeId: null, added: ['identity'], removed: [], clausesOff: [], merge: { project: false, global: true } },
    },
    sessions: {
      's-1': { modeId: null, added: ['conduct'], removed: [], clausesOff: ['cl_b'] },
    },
    reminder: { enabled: true, content: { blocks: ['conduct'], clausesOff: ['cl_a'] } },
  }
  const store = normalizeStore(raw)
  assert.equal(store.version, 2)
  // 模式：该模式板块的全部条例 − 旧 clausesOff − 模板停用的条例
  assert.deepEqual(store.modes.find((mode) => mode.id === 'mode-work').clausesOn, ['cl_soul', 'cl_b', 'cl_c'])
  assert.deepEqual(store.modes.find((mode) => mode.id === 'mode-lite').clausesOn, ['cl_soul'])
  // 全局：有效板块（与旧版同一公式）里减去关掉的条例
  assert.deepEqual(store.global.clausesOn, ['cl_soul', 'cl_b', 'cl_c'])
  // modeId:null 的旧作用域：有效板块 = added 里存在的板块
  assert.deepEqual(store.projects['c:/proj'].clausesOn, ['cl_id'])
  assert.deepEqual(store.sessions['s-1'].clausesOn, ['cl_a', 'cl_c'])
  // 回铃内容同样反转
  assert.deepEqual(store.reminder.content, { blocks: ['conduct'], clausesOn: ['cl_b', 'cl_c'] })

  // 注入结果与旧数据一致：甲被关掉、模板停用的条例哪儿都不出现
  const composed = composePersona(store)
  assert.equal(composed.source, 'global')
  assert.ok(composed.text.includes('底色。'))
  assert.ok(composed.text.includes('守则乙。'))
  assert.ok(composed.text.includes('守则丙。'))
  assert.equal(composed.text.includes('守则甲。'), false)
  assert.equal(composed.text.includes('模板停用的守则。'), false)
  for (const mode of store.modes) {
    assert.equal(mode.clausesOn.includes('cl_off'), false, mode.id)
    assert.equal(mode.clausesOn.includes('cl_a'), false, mode.id)
  }
  for (const scope of [store.global, ...Object.values(store.projects), ...Object.values(store.sessions)]) {
    assert.equal(scope.clausesOn.includes('cl_off'), false)
  }
  // 会话作用域（只关了乙）看到甲与丙
  const sessionComposed = composePersona(store, { sessionId: 's-1' })
  assert.equal(sessionComposed.source, 'session')
  assert.ok(sessionComposed.text.includes('守则甲。'))
  assert.equal(sessionComposed.text.includes('守则乙。'), false)
  assert.ok(sessionComposed.text.includes('守则丙。'))
  assert.equal(sessionComposed.text.includes('模板停用的守则。'), false)
  // 项目作用域（不套用模式 + 叠全局）
  const projectComposed = composePersona(store, { cwd: 'C:\\Proj' })
  assert.equal(projectComposed.source, 'project')
  assert.deepEqual(projectComposed.layers.map((layer) => layer.kind), ['project', 'global'])
  assert.ok(projectComposed.text.includes('阿月'))
  assert.ok(projectComposed.text.includes('守则乙。'))
  assert.equal(projectComposed.text.includes('守则甲。'), false)
  // 回铃摘要同样跳过被关掉/停用的条例
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  assert.ok(summary.text.includes('守则乙。'))
  assert.ok(summary.text.includes('守则丙。'))
  assert.equal(summary.text.includes('守则甲。'), false)
  assert.equal(summary.text.includes('模板停用的守则。'), false)
})

test('显示=注入：层合并后的条例集合等于 scope.clausesOn ∪ mode.clausesOn（限有效板块）', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '守则乙。' }, { text: '守则丙。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '风格甲。' }] }).store
  const [clauseA, clauseB, clauseC] = clausesOf(store, 'conduct')
  const styleId = store.blocks.find((block) => block.title === '风格').id
  const styleClause = clausesOf(store, styleId)[0]
  // 模式勾甲，作用域勾乙与风格；丙谁都没勾
  store = saveMode(store, { id: 'mode-work', name: '工作模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct'], clausesOn: [clauseA] }).store
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', added: [styleId], clausesOn: [clauseB, styleClause] }).store

  assert.deepEqual(injectedLines(store), ['- 守则甲。', '- 守则乙。', '- 风格甲。'])
  assert.equal(composePersona(store).stats.clauses, 3)
  assert.equal(composePersona(store).text.includes('守则丙。'), false)

  // 只留模式的勾选：作用域清空
  const modeOnly = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', added: [], clausesOn: [] }).store
  assert.deepEqual(injectedLines(modeOnly), ['- 守则甲。'])

  // 不套用模式：只有作用域那一份
  const scopeOnly = saveScope(store, { kind: 'global' }, { modeId: null, added: ['conduct'], clausesOn: [clauseC] }).store
  assert.deepEqual(injectedLines(scopeOnly), ['- 守则丙。'])
  assert.deepEqual(scopeOnly.global.clausesOn, [clauseC])
  assert.deepEqual(scopeOnly.modes.find((mode) => mode.id === 'mode-work').clausesOn, [clauseA])
})

test('各作用域可选条例一致：都读同一份 store.blocks，没有私有副本', () => {
  let store = withConduct([{ text: '守则甲。' }, { text: '守则乙。' }])
  const conductClauseIds = clausesOf(store, 'conduct')
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: ['conduct'], clausesOn: conductClauseIds }).store
  store = saveScope(store, { kind: 'project', cwd: 'C:\\P' }, { modeId: 'mode-work', clausesOn: [] }).store
  store = saveScope(store, { kind: 'session', sessionId: 's-1' }, { modeId: 'mode-custom', added: ['conduct'], clausesOn: [] }).store

  // 三个作用域的有效板块都指向同一份 store.blocks
  assert.deepEqual(effectiveBlockIds(store, store.global), ['conduct'])
  assert.deepEqual(effectiveBlockIds(store, store.projects['c:/p']), ['soul', 'identity', 'personality', 'user', 'conduct'])
  assert.deepEqual(effectiveBlockIds(store, store.sessions['s-1']), ['conduct'])
  // 作用域只持有板块/条例 id，条例文本只存在 store.blocks 里
  assert.deepEqual(Object.keys(store.global).sort(), ['added', 'clausesOn', 'modeId', 'removed'])
  assert.deepEqual(Object.keys(store.projects['c:/p']).sort(), ['added', 'clausesOn', 'cwd', 'merge', 'modeId', 'removed'])
  assert.deepEqual(Object.keys(store.sessions['s-1']).sort(), ['added', 'clausesOn', 'merge', 'modeId', 'removed'])
  for (const scope of [store.global, store.projects['c:/p'], store.sessions['s-1']]) {
    assert.equal(scope.clausesOn.filter((id) => !conductClauseIds.includes(id)).length, 0, '作用域里的条例 id 都来自 store.blocks')
  }
  assert.equal(JSON.stringify([store.global, store.projects, store.sessions]).includes('守则甲'), false)

  // 改一条条例的文本（保留 id）：所有作用域看到的都是新文本，没有各自的旧副本
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ id: conductClauseIds[0], text: '改写后的甲。' }, { id: conductClauseIds[1], text: '守则乙。' }] }).store
  assert.equal(composePersona(store).text, '# 人格设定\n\n## 守则\n\n- 改写后的甲。\n- 守则乙。')
  const sessionOn = saveScope(store, { kind: 'session', sessionId: 's-1' }, { modeId: 'mode-custom', added: ['conduct'], clausesOn: [conductClauseIds[0]] }).store
  assert.equal(composePersona(sessionOn, { sessionId: 's-1' }).text, '# 人格设定\n\n## 守则\n\n- 改写后的甲。')
  const projectOn = saveScope(store, { kind: 'project', cwd: 'C:\\P' }, { modeId: 'mode-custom', added: ['conduct'], clausesOn: [conductClauseIds[1]] }).store
  assert.equal(composePersona(projectOn, { cwd: 'C:\\P' }).text, '# 人格设定\n\n## 守则\n\n- 守则乙。')
})
