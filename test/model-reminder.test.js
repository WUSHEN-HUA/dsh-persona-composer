// 任务途中回铃（执守摘要）的纯模型测试（lib/model.js）：默认配置与迁移、
// setReminder 的校验与合并、extractConductSummary 的抽取/分层/去重/截断/预算，
// 以及 renderReminderMessage 的定框与确定性。不启动宿主、不落盘。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_REMINDER, REMINDER_REASONS, REMINDER_PREFIX, REMINDER_TAIL, REMINDER_SOFT_HINT,
  MAX_REMINDER_CHARS, PersonaError,
  createDefaultStore, normalizeStore, normalizeReminder, setReminder, setSoft, saveBlock, saveScope, savePreset,
  composePersona, extractConductSummary, renderReminderMessage,
} from '../lib/model.js'

function withConduct(clauses, extra = {}) {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses }).store
  if (extra.identity) store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: extra.identity }] }).store
  if (extra.user) store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: extra.user }] }).store
  return store
}

// ── 默认值与 setReminder ────────────────────────────────────────────────────

test('DEFAULT_REMINDER 开箱即用且不可改；新库与迁移库都带上它', () => {
  assert.deepEqual({ ...DEFAULT_REMINDER }, { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false })
  assert.ok(Object.isFrozen(DEFAULT_REMINDER))
  assert.deepEqual(REMINDER_REASONS, ['every', 'pressure', 'repeat', 'error'])

  const fresh = createDefaultStore()
  assert.deepEqual(fresh.reminder, { ...DEFAULT_REMINDER })
  assert.notEqual(fresh.reminder, DEFAULT_REMINDER)

  // 旧快照没有 reminder 字段：归一化补默认，其余数据不受影响。
  const legacy = normalizeStore({ version: 1, blocks: [], soft: true })
  assert.deepEqual(legacy.reminder, { ...DEFAULT_REMINDER })
  assert.equal(legacy.soft, true)
})

test('normalizeReminder 对缺失/脏值回退默认，合法值原样保留', () => {
  assert.deepEqual(normalizeReminder(null), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder('nope'), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ enabled: 'yes', every: '8', pressure: '0.6', onRepeat: 1, onError: 0, softHint: 'yes' }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 4, pressure: 0.3 - 0.01 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 13, pressure: 0.91 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ every: 8.5 }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ pressure: NaN, every: Infinity }), { ...DEFAULT_REMINDER })
  assert.deepEqual(normalizeReminder({ enabled: false, every: 5, pressure: 0.3, onRepeat: false, onError: false }), { enabled: false, every: 5, pressure: 0.3, onRepeat: false, onError: false, softHint: false })
  assert.deepEqual(normalizeReminder({ every: 12, pressure: 0.9 }), { enabled: true, every: 12, pressure: 0.9, onRepeat: true, onError: true, softHint: false })
  assert.deepEqual(normalizeReminder({ softHint: true }), { ...DEFAULT_REMINDER, softHint: true })
  assert.deepEqual(normalizeReminder({ softHint: false }), { ...DEFAULT_REMINDER, softHint: false })
  // 归一化会把小数压力收成两位小数。
  assert.equal(normalizeReminder({ pressure: 0.555 }).pressure, 0.56)
})

test('setReminder 合并补丁、不改原 store，并返回归一化后的设置', () => {
  const store = withConduct([{ text: '边界一。' }])
  const { store: next, reminder } = setReminder(store, { every: 10, enabled: false })
  assert.deepEqual(reminder, { enabled: false, every: 10, pressure: 0.6, onRepeat: true, onError: true, softHint: false })
  assert.deepEqual(next.reminder, reminder)
  assert.deepEqual(store.reminder, { ...DEFAULT_REMINDER }, '原 store 不应被改动')

  const again = setReminder(next, { pressure: 0.45, onRepeat: false, onError: false, enabled: true, softHint: true })
  assert.deepEqual(again.reminder, { enabled: true, every: 10, pressure: 0.45, onRepeat: false, onError: false, softHint: true })

  // 通过 normalizeStore 再走一遍不丢设置。
  assert.deepEqual(normalizeStore(JSON.parse(JSON.stringify(again.store))).reminder, again.reminder)
  // 空补丁是合法的：保持当前值。
  assert.deepEqual(setReminder(again.store, {}).reminder, again.reminder)
})

test('setReminder 对非法输入抛 PersonaError(400)', () => {
  const store = createDefaultStore()
  const bad = [
    null, 'x', [], 5,
    { every: 4 }, { every: 13 }, { every: 8.5 }, { every: '8' }, { every: NaN }, { every: Infinity },
    { pressure: 0.29 }, { pressure: 0.91 }, { pressure: '0.6' }, { pressure: NaN },
    { enabled: 'true' }, { enabled: 1 }, { onRepeat: 0 }, { onError: 'no' }, { softHint: 'true' }, { softHint: 1 }, { softHint: null },
    { every: 4, enabled: 'x' },
    { bogus: true },
  ]
  for (const input of bad) {
    assert.throws(() => setReminder(store, input), (error) => error instanceof PersonaError && error.status === 400, '应拒绝：' + JSON.stringify(input))
  }
  assert.deepEqual(store.reminder, { ...DEFAULT_REMINDER }, '失败的调用不应改动 store')
})

// ── extractConductSummary ────────────────────────────────────────────────────

test('没有守则块或没有生效设定时返回空摘要', () => {
  const empty = extractConductSummary(createDefaultStore())
  assert.equal(empty.text, '')
  assert.equal(empty.hasRules, false)
  assert.deepEqual(empty.sections, [])
  assert.equal(empty.chars, 0)

  assert.equal(extractConductSummary(null).text, '')
  assert.equal(extractConductSummary(undefined).hasRules, false)

  // 只有 identity 称呼、没有守则：不靠称呼撑起摘要。
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '日常叫他「阿月」。' }] }).store
  store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: '称呼：阿月。' }] }).store
  store = setSoft(store, true).store
  const noRules = extractConductSummary(store)
  assert.equal(noRules.text, '')
  assert.equal(noRules.hasRules, false)

  // 守则块在库里但所有条例都停用或被 scope 关掉：同样为空。
  let disabled = withConduct([{ text: '停用的守则。', enabled: false }, { text: '被 scope 关掉的守则。' }])
  const offId = disabled.blocks.find((block) => block.id === 'conduct').clauses[1].id
  disabled = saveScope(disabled, { kind: 'global' }, { modeId: 'mode-work', clausesOff: [offId] }).store
  assert.equal(extractConductSummary(disabled).text, '')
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
  const summary = extractConductSummary(store)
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
})

test('单条首句超过 60 字截断并加省略号；摘要正文不超过 400 字', () => {
  const long = '这是一条非常非常长的守则句子，'.repeat(12) + '句尾。'
  let store = withConduct([{ text: long }])
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  const [line] = summary.sections[0].clauses
  assert.ok(line.endsWith('…'), line)
  assert.ok(line.length <= 62, '截断后不超过 60 字加省略号，实际 ' + line.length)
  assert.ok(!line.includes('句尾'))
  assert.ok(summary.text.length <= MAX_REMINDER_CHARS)

  // 条例很多时按 400 字总预算裁剪，并写明其余从略。
  let big = createDefaultStore()
  big = saveBlock(big, { id: 'conduct', title: '守则', clauses: Array.from({ length: 30 }, (_, index) => ({ text: '第 ' + (index + 1) + ' 条守则要求做事之前先核对证据再回话。' })) }).store
  const cut = extractConductSummary(big)
  assert.equal(cut.hasRules, true)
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
  const heavy = setSoft(setReminder(withConduct(
    Array.from({ length: 30 }, (_, i) => ({ text: '第' + (i + 1) + '条守则要求在长任务途中始终保持审慎核验与完整汇报，不得跳步省略任何关键细节。' }))
  ), { softHint: true }).store, true).store
  const heavySummary = extractConductSummary(heavy)
  assert.ok(heavySummary.chars <= MAX_REMINDER_CHARS, '带软提示时也不得超预算：' + heavySummary.chars)
  assert.ok(heavySummary.text.includes(REMINDER_SOFT_HINT))
  assert.ok(heavySummary.text.endsWith(REMINDER_TAIL))
})

test('只取最终生效且去重后的块：标题含守则/边界/底线/硬规则/原则的自定义块也纳入', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '工作底线', clauses: [{ text: '底线一。' }] }).store
  store = saveBlock(store, { title: '硬规则', clauses: [{ text: '硬规则一。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '风格里的条例不算守则。' }] }).store
  const ids = store.blocks.filter((block) => ['工作底线', '硬规则', '风格'].includes(block.title)).map((block) => block.id)
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-custom', added: ids }).store
  const summary = extractConductSummary(store)
  assert.equal(summary.hasRules, true)
  assert.deepEqual(summary.sections.map((section) => section.title), ['工作底线', '硬规则'])
  assert.ok(summary.text.includes('【工作底线】\n- 底线一。'))
  assert.ok(summary.text.includes('【硬规则】\n- 硬规则一。'))
  assert.ok(!summary.text.includes('风格里的条例'))

  // 合并层里重复的守则条例只留一次。
  let merged = withConduct([{ text: '守则甲。' }, { text: '重复的守则乙。' }])
  merged = saveBlock(merged, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '重复的守则乙。' }] }).store
  merged = saveScope(merged, { kind: 'global' }, { modeId: 'mode-work' }).store
  let custom = saveBlock(merged, { title: '补充守则', clauses: [{ text: '重复的守则乙。' }, { text: '补充的守则丙。' }] }).store
  const customId = custom.blocks.find((block) => block.title === '补充守则').id
  custom = saveScope(custom, { kind: 'global' }, { modeId: 'mode-work', added: [customId] }).store
  const deduped = extractConductSummary(custom)
  assert.equal(deduped.sections.length, 2)
  assert.deepEqual(deduped.sections[0].clauses, ['守则甲。', '重复的守则乙。'])
  assert.deepEqual(deduped.sections[1].clauses, ['补充的守则丙。'])
  assert.equal(deduped.text.split('重复的守则乙。').length - 1, 1)
})

test('分层生效：会话层覆盖全局，模式去掉守则就没有摘要；合并层可把守则找回来', () => {
  const base = withConduct([{ text: '全局守则。' }])

  // 会话切到简易模式（无 conduct）：没有摘要，即使全局有守则。
  let lite = saveScope(base, { kind: 'session', sessionId: 's-lite' }, { modeId: 'mode-lite' }).store
  assert.equal(extractConductSummary(lite, { sessionId: 's-lite' }).text, '')
  assert.equal(extractConductSummary(lite, { sessionId: 's-other' }).hasRules, true, '没配会话层时回落到全局')
  assert.equal(extractConductSummary(lite).hasRules, true)

  // 会话用自定义模式并额外加入 conduct 块：有摘要。
  const custom = saveScope(base, { kind: 'session', sessionId: 's-custom' }, { modeId: 'mode-custom', added: ['conduct'] }).store
  const fromSession = extractConductSummary(custom, { sessionId: 's-custom' })
  assert.equal(fromSession.hasRules, true)
  assert.ok(fromSession.text.includes('全局守则。'))

  // 会话合入全局层：会话本身无守则，但全局的守则随合并生效。
  let mergedIn = withConduct([{ text: '全局守则。' }])
  mergedIn = saveScope(mergedIn, { kind: 'session', sessionId: 's-merge' }, { modeId: 'mode-custom', merge: { global: true } }).store
  const mergedSummary = extractConductSummary(mergedIn, { sessionId: 's-merge' })
  assert.equal(mergedSummary.hasRules, true)
  assert.ok(mergedSummary.text.includes('全局守则。'))

  // 会话显式移除 conduct：摘要为空。
  const removed = saveScope(base, { kind: 'session', sessionId: 's-off' }, { modeId: 'mode-work', removed: ['conduct'] }).store
  assert.equal(extractConductSummary(removed, { sessionId: 's-off' }).text, '')

  // 预设钉到简易模式：预设作用域内没有摘要；钉到工作模式则有。
  let pinned = savePreset(base, 'agent-lite', 'mode-lite').store
  assert.equal(extractConductSummary(pinned, { presetId: 'agent-lite' }).text, '')
  assert.equal(extractConductSummary(pinned, { presetId: 'agent-unknown' }).hasRules, true)
  const pinnedWork = savePreset(base, 'agent-work', 'mode-work').store
  assert.equal(extractConductSummary(pinnedWork, { presetId: 'agent-work' }).hasRules, true)

  // 项目层按 cwd 归一生效（Windows 路径不分大小写、斜杠归一）。
  let proj = withConduct([{ text: '全局守则。' }])
  proj = saveScope(proj, { kind: 'project', cwd: 'C:\\Work\\Repo' }, { modeId: 'mode-lite' }).store
  assert.equal(extractConductSummary(proj, { cwd: 'c:/work/repo/' }).text, '')
  assert.equal(extractConductSummary(proj, { cwd: 'C:\\Other' }).hasRules, true)
})

test('摘要不改变 composePersona 的提示词文本，也不把 reminder 配置泄漏进去', () => {
  const store = withConduct([{ text: '守则一。' }], { identity: '日常叫他「阿月」。' })
  const before = composePersona(store)
  const changed = setReminder(store, { enabled: true, every: 12, pressure: 0.9 }).store
  const after = composePersona(changed)
  assert.equal(after.text, before.text)
  assert.ok(!after.text.includes('回铃'))
  assert.equal(extractConductSummary(changed).text, extractConductSummary(store).text, '摘要正文与阈值/总开关等触发配置无关')
})

// ── renderReminderMessage ────────────────────────────────────────────────────

test('renderReminderMessage 定框完整、接受对象或字符串、正文不随 reason 变化', () => {
  const store = setSoft(withConduct([{ text: '守则一。第二句。' }], { identity: '日常叫他「阿月」。' }), true).store
  const summary = extractConductSummary(store)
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
