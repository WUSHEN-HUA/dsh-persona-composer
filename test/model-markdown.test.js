// Markdown 导出/导入的纯模型测试（lib/model.js）：导出文档的形状与完整性、
// 软文本后缀、40,000 字符截断只作用于 text、解析器对各种手写 Markdown 的容忍度、
// 按勾选（pick）追加导入的语义与报告形状、默认全关，以及错误信息。不启动宿主、不落盘。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SOFT_TEXT, MAX_PROMPT_CHARS, MAX_CLAUSE_CHARS, MAX_MARKDOWN_CHARS, DEFAULT_MARKDOWN_BLOCK_TITLE, MAX_CLAUSES_PER_BLOCK,
  createDefaultStore, normalizeStore, saveBlock, saveMode, saveScope, setSoft, composePersona,
  exportPersonaMarkdown, parsePersonaMarkdown, importPersonaMarkdown, moveClauses, PersonaError,
} from '../lib/model.js'

function blockOf(store, title) {
  return store.blocks.find((block) => block.title === title)
}

/** 「个性」两条只勾第一条；自定义「风格」两条多行条例全勾；「语气」有一条但不勾；「空板块」没有条例。风格/语气/空板块选入全局层的工作模式。 */
function sampleStore() {
  let store = createDefaultStore()
  store = saveBlock(store, {
    id: 'personality', title: '个性',
    clauses: [
      { text: '温柔打底，会露出腹黑。' },
      { text: '第二条没有勾选。' },
    ],
  }).store
  store = saveBlock(store, {
    title: '风格',
    clauses: [
      { text: '第一行\n第二行续行。\n\n空行之后的段落。' },
      { text: '多用短句。' },
    ],
  }).store
  store = saveBlock(store, { title: '语气', clauses: [{ text: '语气里的条例。' }] }).store
  store = saveBlock(store, { title: '空板块' }).store
  const extra = ['风格', '语气', '空板块'].map((title) => blockOf(store, title).id)
  const clausesOn = [blockOf(store, '个性').clauses[0].id, ...blockOf(store, '风格').clauses.map((clause) => clause.id)]
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', added: extra, clausesOn }).store
  return store
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

// ── 导出 ────────────────────────────────────────────────────────────────────

test('exportPersonaMarkdown 与 composePersona().markdown 一致，只导出勾选的条例（未勾条例与空板块不出现）', () => {
  const store = sampleStore()
  const result = composePersona(store)
  const md = exportPersonaMarkdown(store)
  assert.equal(md, result.markdown)
  assert.equal(md, [
    '# 人格设定',
    '',
    '## 个性',
    '',
    '- 温柔打底，会露出腹黑。',
    '',
    '## 风格',
    '',
    '- 第一行',
    '  第二行续行。',
    '',
    '  空行之后的段落。',
    '- 多用短句。',
  ].join('\n'))
  // 未勾选的条例、只有条例被关掉的板块、空板块都不出现
  assert.equal(md.includes('第二条没有勾选'), false)
  assert.equal(md.includes('语气里的条例'), false)
  assert.equal(md.includes('## 语气'), false)
  assert.equal(md.includes('## 空板块'), false)
  assert.equal(result.stats.clauses, 3)
})

test('导出跟随层合并结果：会话层叠加项目/全局，未勾选条例与排除板块都会反映在 Markdown 里', () => {
  let store = sampleStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '会话保留的条例。' }, { text: '会话排除的条例。' }] }).store
  const [keptId, uncheckedId] = store.blocks.find((block) => block.id === 'personality').clauses.map((clause) => clause.id)
  store = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] }).store
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '项目层带来的身份句。' }] }).store
  store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: '项目层带来的用户句。' }] }).store
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '项目层带来的守则句。' }] }).store
  store = saveBlock(store, { title: '全局块', clauses: [{ text: '来自全局的句子。' }] }).store
  const globalAdded = ['全局块', '风格'].map((title) => blockOf(store, title).id)
  store = saveScope(store, { kind: 'global' }, {
    modeId: 'mode-custom',
    added: globalAdded,
    clausesOn: [blockOf(store, '全局块').clauses[0].id, ...blockOf(store, '风格').clauses.map((clause) => clause.id)],
  }).store
  // 项目层带身份、用户与 Soul：Soul 与会话层重复，用来验证跨层去重
  store = saveScope(store, { kind: 'project', cwd: 'C:\\work\\proj' }, {
    modeId: 'mode-custom',
    added: ['identity', 'user', 'soul'],
    clausesOn: [blockOf(store, '身份').clauses[0].id, blockOf(store, '用户').clauses[0].id, blockOf(store, 'Soul').clauses[0].id],
  }).store
  // 会话层套工作模式（移除守则），只勾 Soul 与「会话保留的条例」，并叠加项目/全局层
  store = saveScope(store, { kind: 'session', sessionId: 's-1' }, {
    modeId: 'mode-work',
    removed: ['conduct'],
    merge: { project: true, global: true },
    clausesOn: [blockOf(store, 'Soul').clauses[0].id, keptId],
  }).store
  const options = { sessionId: 's-1', cwd: 'C:\\work\\proj' }
  const result = composePersona(store, options)
  const md = exportPersonaMarkdown(store, options)
  assert.equal(md, result.markdown)
  assert.deepEqual(result.layers.map((layer) => layer.kind), ['session', 'project', 'global'])
  assert.match(md, /- 底色一句。/)
  assert.match(md, /- 会话保留的条例。/)
  assert.match(md, /- 项目层带来的身份句。/)
  assert.match(md, /- 项目层带来的用户句。/)
  assert.match(md, /- 来自全局的句子。/)
  assert.match(md, /## 风格\n\n- 第一行\n  第二行续行。\n\n  空行之后的段落。\n- 多用短句。/)
  assert.equal(md.includes('会话排除的条例'), false)
  assert.equal(md.includes('项目层带来的守则句'), false)
  assert.equal(md.includes('## 守则'), false)
  // 层次合并顺序与每层贡献的条例数
  assert.deepEqual(result.blocks.map((block) => [block.title, block.clauses, block.sources]), [
    ['Soul', 1, ['session', 'project']],
    ['个性', 1, ['session']],
    ['身份', 1, ['project']],
    ['用户', 1, ['project']],
    ['全局块', 1, ['global']],
    ['风格', 2, ['global']],
  ])
  assert.equal(md.split('\n').filter((line) => line === '- 底色一句。').length, 1, '跨层重复的条例只导出一次')
  // 同一 store 不带会话/项目 options：回退到全局层，不含会话层/项目层内容，也不改动 store
  const globalOnly = exportPersonaMarkdown(store)
  assert.equal(globalOnly.includes('## 全局块'), true)
  assert.equal(globalOnly.includes('## 风格'), true)
  assert.equal(globalOnly.includes('## Soul'), false)
  assert.equal(globalOnly.includes('来自全局的句子'), true)
})

test('导出：空人格即使开着软开关也是空串；有生效条例时才追加 SOFT_TEXT 后缀', () => {
  const empty = createDefaultStore()
  assert.equal(composePersona(empty).text, '')
  assert.equal(composePersona(empty).markdown, '')
  assert.equal(exportPersonaMarkdown(empty), '')

  // 软开关打开但没有任何生效条例：text / markdown / 导出都是空串，不留 SOFT_TEXT
  const softOnly = setSoft(createDefaultStore(), true).store
  assert.equal(softOnly.soft, true)
  assert.equal(composePersona(softOnly).text, '')
  assert.equal(composePersona(softOnly).markdown, '')
  assert.equal(exportPersonaMarkdown(softOnly), '')
  assert.equal(exportPersonaMarkdown(softOnly).includes(SOFT_TEXT), false)

  // 有条例时才追加软文本后缀
  const store = setSoft(sampleStore(), true).store
  const md = exportPersonaMarkdown(store)
  const base = exportPersonaMarkdown(sampleStore())
  assert.equal(md, base + '\n\n' + SOFT_TEXT)
  assert.equal(md.endsWith('\n\n' + SOFT_TEXT), true)
  assert.equal(composePersona(store).text, md, '未截断时 text 与 markdown 完全相同')
})

test('超过 40,000 字符：text 被截断并带提示，markdown 完整保留全部条例（含软文本）', () => {
  let store = createDefaultStore()
  const long = '甲'.repeat(12000)
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: long + '一' }, { text: long + '二' }, { text: long + '三' }, { text: long + '四' }] }).store
  store = saveBlock(store, { title: '尾巴', clauses: [{ text: '最后一节必须完整导出。' }] }).store
  store = saveScope(store, { kind: 'global' }, {
    modeId: 'mode-work',
    added: [blockOf(store, '尾巴').id],
    clausesOn: [...blockOf(store, '个性').clauses.map((clause) => clause.id), blockOf(store, '尾巴').clauses[0].id],
  }).store
  store = setSoft(store, true).store

  const result = composePersona(store)
  assert.equal(result.truncated, true)
  assert.ok(result.text.length <= MAX_PROMPT_CHARS, 'text 长度 ' + result.text.length)
  assert.ok(result.text.includes('（人格提示词超过 ' + MAX_PROMPT_CHARS + ' 字上限，已截断后续内容。）'))
  assert.equal(result.text.endsWith(SOFT_TEXT), true, '截断时软文本仍保留')
  assert.equal(result.text.includes('尾巴'), false)

  const md = result.markdown
  assert.equal(md, exportPersonaMarkdown(store))
  assert.ok(md.length > MAX_PROMPT_CHARS, 'markdown 不应被 40,000 截断：' + md.length)
  assert.equal(md.includes('已截断后续内容'), false)
  assert.equal(md.includes(long + '四'), true, '第四条超长条例必须完整保留')
  assert.ok(md.endsWith('## 尾巴\n\n- 最后一节必须完整导出。\n\n' + SOFT_TEXT))
  assert.equal(md.split('\n').filter((line) => line.startsWith('- 甲')).length, 4)
  // 统计里的 chars 仍是截断后的 text 字符数
  assert.equal(result.stats.chars, result.text.length)
})

// ── 往返：导出 → 解析 → 导入 ───────────────────────────────────────────────

test('往返：导出的文档解析回来板块与条例逐字一致（含多行条例），且不含未勾选/空内容', () => {
  const store = setSoft(sampleStore(), true).store
  const md = exportPersonaMarkdown(store)
  const parsed = parsePersonaMarkdown(md)
  assert.equal(parsed.title, '人格设定')
  assert.equal(parsed.soft, true)
  assert.deepEqual(parsed.blocks, [
    { title: '个性', clauses: ['温柔打底，会露出腹黑。'] },
    { title: '风格', clauses: ['第一行\n第二行续行。\n\n空行之后的段落。', '多用短句。'] },
  ])
})

test('往返：勾选导入空库后重新导出与原文档逐字相同（多行段落/空行/连续换行）', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '排版', clauses: [
    { text: '甲\n乙\n丙' },
    { text: '含空行\n\n第二段' },
    { text: '带编号\n1. 一\n2. 二' },
  ] }).store
  const local = blockOf(store, '排版')
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: [local.id], clausesOn: local.clauses.map((clause) => clause.id) }).store
  const before = exportPersonaMarkdown(store)
  assert.ok(before.startsWith('# 人格设定\n\n## 排版\n\n- 甲\n  乙\n  丙\n- 含空行\n\n  第二段\n- 带编号\n  1. 一\n  2. 二'), before)

  const imported = importPersonaMarkdown(createDefaultStore(), { markdown: before, pick: { 排版: [0, 1, 2] } })
  const block = blockOf(imported.store, '排版')
  assert.ok(block && block.builtin === false, '未知标题应新建自定义板块')
  assert.equal(block.description, '')
  assert.deepEqual(block.clauses.map((clause) => clause.text), ['甲\n乙\n丙', '含空行\n\n第二段', '带编号\n1. 一\n2. 二'])
  assert.deepEqual(block.clauses.map((clause) => Object.keys(clause)), [['id', 'text'], ['id', 'text'], ['id', 'text']], '条例只有 id 与 text')
  // 新板块默认全关：不进任何模式，也不在任何 clausesOn 里
  assert.equal(exportPersonaMarkdown(imported.store), '')
  const scoped = saveScope(imported.store, { kind: 'global' }, { modeId: null, added: [block.id], clausesOn: block.clauses.map((clause) => clause.id) }).store
  assert.equal(exportPersonaMarkdown(scoped), before)
})

test('导入：同名板块按勾选追加（保留原条例），未知标题新建；第二次导入全部 unchanged', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '原有句子。' }, { text: '第二条原有句子。' }] }).store
  const before = plain(store)
  const md = [
    '# 人格设定',
    '',
    '## 个性',
    '',
    '- 原有句子。',
    '- 新句子。',
    '- 没勾选的句子。',
    '',
    '## 新板块',
    '',
    '- 第一条。',
    '- 第二条。',
  ].join('\n')

  const first = importPersonaMarkdown(store, { markdown: md, pick: { 个性: [0, 1], 新板块: [0, 1] } })
  assert.deepEqual(plain(store), before, '导入不得修改传入的 store')
  assert.notEqual(first.store, store)
  const newBlockId = blockOf(first.store, '新板块').id
  assert.deepEqual(Object.keys(first.report).sort(), ['addedClauses', 'blocks', 'createdBlocks', 'skippedClauses', 'sources', 'updatedBlocks'])
  assert.deepEqual(first.report.blocks, [
    { id: 'personality', title: '个性', action: 'merged', builtin: true, added: 1, skipped: 1, kept: 2, total: 3 },
    { id: newBlockId, title: '新板块', action: 'created', builtin: false, added: 2, skipped: 0, kept: 0, total: 2 },
  ])
  assert.deepEqual(first.report.sources, [
    { title: '个性', clauses: 3, items: [{ index: 0, text: '原有句子。' }, { index: 1, text: '新句子。' }, { index: 2, text: '没勾选的句子。' }] },
    { title: '新板块', clauses: 2, items: [{ index: 0, text: '第一条。' }, { index: 1, text: '第二条。' }] },
  ])
  assert.equal(first.report.createdBlocks, 1)
  assert.equal(first.report.updatedBlocks, 1)
  assert.equal(first.report.addedClauses, 3)
  assert.equal(first.report.skippedClauses, 1)
  const personality = first.store.blocks.find((block) => block.id === 'personality')
  assert.deepEqual(personality.clauses.map((clause) => clause.text), ['原有句子。', '第二条原有句子。', '新句子。'])
  assert.equal(personality.clauses[0].id, store.blocks.find((block) => block.id === 'personality').clauses[0].id, '原有条例 id 不变')
  assert.deepEqual(personality.clauses.map((clause) => Object.keys(clause)), [['id', 'text'], ['id', 'text'], ['id', 'text']])
  // 其余内置板块不动
  assert.deepEqual(first.store.blocks.filter((block) => block.builtin).map((block) => block.id), ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'])
  assert.equal(first.store.blocks.find((block) => block.id === 'soul').clauses.length, 0)

  const second = importPersonaMarkdown(first.store, { markdown: md, pick: { 个性: [0, 1], 新板块: [0, 1] } })
  assert.equal(second.store, first.store, '没有变化时应返回同一个 store 引用')
  assert.equal(second.report.createdBlocks, 0)
  assert.equal(second.report.updatedBlocks, 0)
  assert.equal(second.report.addedClauses, 0)
  // 第二次导入：个性跳 2 条（原有句子 + 新句子），新板块跳 2 条（第一条 + 第二条）
  assert.equal(second.report.skippedClauses, 4)
  assert.deepEqual(second.report.blocks, [
    { id: 'personality', title: '个性', action: 'unchanged', builtin: true, added: 0, skipped: 2, kept: 3, total: 3 },
    { id: newBlockId, title: '新板块', action: 'unchanged', builtin: false, added: 0, skipped: 2, kept: 2, total: 2 },
  ])
})

test('导入：文档内同名板块（不区分大小写）与重复条例合并到同一块', () => {
  const md = '## 规则\n\n- 甲\n- 甲\n\n## 规则\n\n- 乙\n- 甲\n\n## 其它\n\n- 丙'
  const parsed = parsePersonaMarkdown(md)
  assert.deepEqual(parsed.blocks, [
    { title: '规则', clauses: ['甲', '乙'] },
    { title: '其它', clauses: ['丙'] },
  ])
  const { store, report } = importPersonaMarkdown(createDefaultStore(), { markdown: md, pick: { 规则: [0, 1], 其它: [0] } })
  assert.deepEqual(store.blocks.find((block) => block.title === '规则').clauses.map((clause) => clause.text), ['甲', '乙'])
  assert.equal(report.createdBlocks, 2)
  assert.equal(report.addedClauses, 3)
  // 与已有板块同名时按小写匹配，不改已有板块的标题
  let base = saveBlock(createDefaultStore(), { title: 'Style', clauses: [{ text: 'a' }] }).store
  const merged = importPersonaMarkdown(base, { markdown: '## style\n\n- b\n\n## STYLE\n\n- c', pick: { STYLE: [0, 1] } })
  assert.equal(merged.report.createdBlocks, 0)
  assert.equal(merged.report.updatedBlocks, 1)
  assert.equal(merged.store.blocks.filter((block) => block.title.toLowerCase() === 'style').length, 1)
  const style = merged.store.blocks.find((block) => block.id === merged.report.blocks[0].id)
  assert.equal(style.id, base.blocks[base.blocks.length - 1].id)
  assert.deepEqual(style.clauses.map((clause) => clause.text), ['a', 'b', 'c'])
})

test('导入按勾选追加：只进勾选的条例，不删除、不改软开关 / clausesOn / 模式', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [
    { text: '已有守则一。' },
    { text: '已有守则二。' },
    { text: '已有守则三。' },
  ] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '原有风格。' }] }).store
  const [firstConduct, secondConduct] = store.blocks.find((block) => block.id === 'conduct').clauses.map((clause) => clause.id)
  store = saveMode(store, { id: 'mode-work', name: '工作模式', blocks: ['soul', 'identity', 'personality', 'user', 'conduct'], clausesOn: [firstConduct] }).store
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: [secondConduct] }).store
  store = setSoft(store, true).store
  const snapshot = plain(store)

  const md = [
    '## 守则', '', '- 新守则甲。', '- 已有守则一。', '- 新守则乙。', '- 新守则丙。', '',
    '## 风格', '', '- 新风格一。', '- 新风格二。', '',
    '## 新板块', '', '- 新板块的条例。',
  ].join('\n')

  // 勾 2 条：只有「新守则甲」「新守则丙」进库
  const res = importPersonaMarkdown(store, { markdown: md, pick: { 守则: [0, 3] } })
  const conduct = res.store.blocks.find((block) => block.id === 'conduct')
  assert.deepEqual(conduct.clauses.map((clause) => clause.text), ['已有守则一。', '已有守则二。', '已有守则三。', '新守则甲。', '新守则丙。'])
  assert.equal(res.report.addedClauses, 2)
  assert.equal(res.report.blocks.length, 1)
  assert.deepEqual(res.report.blocks[0], { id: 'conduct', title: '守则', action: 'merged', builtin: true, added: 2, skipped: 0, kept: 3, total: 5 })
  assert.deepEqual(res.report.sources.map((source) => [source.title, source.clauses]), [['守则', 4], ['风格', 2], ['新板块', 1]])
  // 未勾选的板块一律跳过：不新建、不追加
  assert.deepEqual(res.store.blocks.find((block) => block.title === '风格').clauses.map((clause) => clause.text), ['原有风格。'])
  assert.equal(res.store.blocks.some((block) => block.title === '新板块'), false)
  // 软开关、clausesOn、模式都保持原样
  assert.equal(res.store.soft, true)
  assert.deepEqual(res.store.global, snapshot.global)
  assert.deepEqual(res.store.modes, snapshot.modes)
  assert.deepEqual(res.store.projects, snapshot.projects)

  // 勾选新建板块 + 另一板块的一条：新板块不加入任何模式、不进任何 clausesOn
  const created = importPersonaMarkdown(store, { markdown: md, pick: { 新板块: [0], 风格: [1] } })
  const newBlock = blockOf(created.store, '新板块')
  assert.ok(newBlock && newBlock.builtin === false)
  assert.deepEqual(newBlock.clauses.map((clause) => clause.text), ['新板块的条例。'])
  assert.deepEqual(created.store.blocks.find((block) => block.title === '风格').clauses.map((clause) => clause.text), ['原有风格。', '新风格二。'])
  assert.equal(created.report.createdBlocks, 1)
  assert.equal(created.report.updatedBlocks, 1)
  for (const mode of created.store.modes) assert.equal(mode.blocks.includes(newBlock.id), false, mode.id)
  const scopes = [created.store.global, ...Object.values(created.store.projects), ...Object.values(created.store.sessions)]
  for (const scope of scopes) {
    assert.equal(scope.added.includes(newBlock.id), false)
    const newClauseIds = newBlock.clauses.map((clause) => clause.id)
    assert.equal(scope.clausesOn.some((id) => newClauseIds.includes(id)), false)
  }
  assert.deepEqual(created.store.global, snapshot.global)
  assert.equal(created.store.soft, true)
})

test('导入 pick 校验：空 pick 报 400（文案含「勾选」），dryRun 只返回可勾选清单', () => {
  const store = createDefaultStore()
  const md = '## 个性\n\n- 一句。\n- 两句。'
  const rejected = (input) => {
    assert.throws(() => importPersonaMarkdown(store, input), (error) => {
      assert.ok(error instanceof PersonaError)
      assert.equal(error.status, 400)
      assert.match(error.message, /勾选/)
      return true
    })
  }
  rejected({ markdown: md })
  rejected({ markdown: md, pick: {} })
  rejected({ markdown: md, pick: { 个性: [] } })

  // dryRun：只解析文档、给出可勾选清单，不改库
  const dry = importPersonaMarkdown(store, { markdown: md, dryRun: true })
  assert.equal(dry.store, store)
  assert.deepEqual(dry.report.blocks, [])
  assert.deepEqual(dry.report.sources, [{ title: '个性', clauses: 2, items: [{ index: 0, text: '一句。' }, { index: 1, text: '两句。' }] }])
  assert.equal(dry.report.addedClauses, 0)
  assert.deepEqual(dry.store.blocks, store.blocks)
  assert.equal(dry.store, store)

  // 非法 pick：未知板块 / 负数序号 / 非数组 / 非对象
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick: { 不存在: [0] } }), (error) => error instanceof PersonaError && error.status === 400 && /在文档里不存在/.test(error.message))
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick: { 个性: [-1] } }), /不存在的条例序号/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick: { 个性: '0' } }), /条例列表格式不正确/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick: [] }), /导入选择格式不正确/)
  assert.equal(store.blocks.find((block) => block.id === 'personality').clauses.length, 0, '失败的调用不得改动 store')
})

// 规格要求「越界序号」按非法 pick 处理（PersonaError(400)）。当前 lib 的界检查取的是
// report source 的条数（数字没有 length），所以越界序号会被放行、静默变成空选，本用例因此失败。
test('导入 pick 的越界序号必须抛 PersonaError(400)，不能悄悄变成空选', () => {
  const store = createDefaultStore()
  const md = '## 个性\n\n- 一句。\n- 两句。'
  assert.throws(
    () => importPersonaMarkdown(store, { markdown: md, pick: { 个性: [2] } }),
    (error) => error instanceof PersonaError && error.status === 400 && /不存在的条例序号/.test(error.message),
  )
  assert.equal(store.blocks.find((block) => block.id === 'personality').clauses.length, 0, '报错不得改动 store')
})

test('导入从不改软开关；文档末尾的 SOFT_TEXT 被识别为软文本而不是条例', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色。' }] }).store

  // 带 SOFT_TEXT 后缀：识别为软文本、不进条例；导入也不会打开软开关
  const withSuffix = parsePersonaMarkdown('## 个性\n\n- 一句。\n\n' + SOFT_TEXT + '\n')
  assert.equal(withSuffix.soft, true)
  assert.deepEqual(withSuffix.blocks, [{ title: '个性', clauses: ['一句。'] }])

  const res = importPersonaMarkdown(store, { markdown: '## 个性\n\n- 一句。\n\n' + SOFT_TEXT + '\n', pick: { 个性: [0] } })
  assert.equal(res.store.soft, false)
  assert.deepEqual(res.store.blocks.find((block) => block.id === 'personality').clauses.map((clause) => clause.text), ['一句。'])
  assert.equal(JSON.stringify(res.store.blocks).includes('这段设定优先于'), false, '软文本绝不进入板块')
  assert.equal('soft' in res.report, false, '报告里不再有软开关字段')

  // 库内 soft 已开时，导入也不会把它关掉
  const softOn = setSoft(store, true).store
  const keep = importPersonaMarkdown(softOn, { markdown: '## 个性\n\n- 另一句。', pick: { 个性: [0] } })
  assert.equal(keep.store.soft, true)

  // 纯软文本文档：能解析，但没有可导入条例
  assert.deepEqual(parsePersonaMarkdown(SOFT_TEXT), { title: '', soft: true, blocks: [] })
  const dry = importPersonaMarkdown(softOn, { markdown: SOFT_TEXT, dryRun: true })
  assert.deepEqual(dry.report.sources, [])
  assert.throws(() => importPersonaMarkdown(softOn, { markdown: SOFT_TEXT, pick: { 个性: [0] } }), /在文档里不存在/)

  // 软文本不在文档末尾时只是一个普通段落，不算软开关，也不丢内容
  const mid = parsePersonaMarkdown('## 个性\n\n- 前一句\n\n' + SOFT_TEXT + '\n\n- 后一句')
  assert.equal(mid.soft, false)
  assert.deepEqual(mid.blocks[0].clauses, ['前一句', SOFT_TEXT, '后一句'])
  // 手写成列表项的 SOFT_TEXT 不算文档后缀，原样导入为条例
  const round = importPersonaMarkdown(softOn, { markdown: '# 标题\n\n## 附注\n\n- ' + SOFT_TEXT + '\n- 另一条。', pick: { 附注: [0, 1] } })
  assert.deepEqual(round.store.blocks.find((block) => block.title === '附注').clauses.map((clause) => clause.text), [SOFT_TEXT, '另一条。'])
  assert.equal(round.store.soft, true)
})

// ── 解析器的容忍度与边界 ─────────────────────────────────────────────────────

test('解析器：可选的一级标题、无标题段落、BOM/CRLF、编号/引用/围栏/注释/分割线与标题截断', () => {
  // 一级标题 + 内容：标题本身也是板块名
  assert.deepEqual(parsePersonaMarkdown('# 我的角色\n\n- 甲\n- 乙'), {
    title: '我的角色', soft: false, blocks: [{ title: '我的角色', clauses: ['甲', '乙'] }],
  })
  // 没有任何标题：全部归入默认板块名
  assert.deepEqual(parsePersonaMarkdown('- 甲\n- 乙'), {
    title: '', soft: false, blocks: [{ title: DEFAULT_MARKDOWN_BLOCK_TITLE, clauses: ['甲', '乙'] }],
  })
  assert.equal(DEFAULT_MARKDOWN_BLOCK_TITLE, '导入的人格')
  // BOM 与 CRLF
  assert.deepEqual(parsePersonaMarkdown('\uFEFF## 块A\r\n\r\n- 甲\r\n- 乙\r\n'), {
    title: '', soft: false, blocks: [{ title: '块A', clauses: ['甲', '乙'] }],
  })
  // 编号列表与不同标记都算条例；行首 `#` 在列表项里不是标题
  assert.deepEqual(parsePersonaMarkdown('1. 一\n2. 二\n10) 十\n* 星\n+ 加\n- # 井号开头').blocks[0].clauses, ['一', '二', '十', '星', '加', '# 井号开头'])
  // 空板块被跳过；标题只截到 120 字符
  const long = '长'.repeat(130)
  const parsed = parsePersonaMarkdown('## 空\n\n## 满\n\n- 有\n\n## ' + long + '\n\n- 长标题下的条例')
  assert.deepEqual(parsed.blocks.map((block) => block.title), ['满', long.slice(0, 120)])
  assert.deepEqual(parsed.blocks[0].clauses, ['有'])
  assert.equal(parsed.blocks[1].title.length, 120)
  // 围栏代码原样保留为一条条例；HTML 注释与分割线丢弃
  const fenced = parsePersonaMarkdown('## 代码\n\n```\ncode line\n  indented\n```\n\ntext after\n<!-- hidden -->\n***\n---\n- 留存')
  assert.deepEqual(fenced.blocks[0].clauses, ['code line\n  indented', 'text after', '留存'])
  // 行内围栏（带语言标记的 ```js）不作为代码围栏打开，仍按普通行处理；多行 HTML 注释整段丢弃
  const comment = parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 多行\n注释 -->\n- 乙')
  assert.deepEqual(comment.blocks[0].clauses, ['甲', '乙'])
  // 引用与缩进续行
  const quoted = parsePersonaMarkdown('## 块\n\n> 引用一\n> 续行\n\n- 列表\n  - 嵌套\n    续行\n\n  段二\n- 第二')
  assert.deepEqual(quoted.blocks[0].clauses, ['引用一\n续行', '列表\n- 嵌套\n  续行\n\n段二', '第二'])
  // 列表项后紧跟的标题（一级到六级、最多三个空格缩进）另起一节，不并入上一条
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n#### 子节\n- 乙').blocks.map((block) => [block.title, block.clauses]), [['块', ['甲']], ['子节', ['乙']]])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n  ## 缩进标题\n- 乙').blocks.map((block) => [block.title, block.clauses]), [['块', ['甲']], ['缩进标题', ['乙']]])
  // 列表项与段落边界：空行后的顶格段落另起一条；缩进段落仍归上一条；无空行顶格段落是惰性续行
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n\n乙\n\n- 丙').blocks[0].clauses, ['甲', '乙', '丙'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n\n  乙\n\n- 丙').blocks[0].clauses, ['甲\n\n乙', '丙'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n普通行\n- 乙').blocks[0].clauses, ['甲\n普通行', '乙'])
  // 制表符缩进不会变成新条例
  assert.deepEqual(parsePersonaMarkdown('-\t甲\n- 乙').blocks[0].clauses, ['甲', '乙'])
})

test('解析器错误：非文本、空文档、超长文档、无条例、单条超长都抛出 PersonaError(400) 与原话', () => {
  const cases = [
    [null, 'Markdown 内容必须是文本。'],
    [undefined, 'Markdown 内容必须是文本。'],
    [42, 'Markdown 内容必须是文本。'],
    [{ markdown: '- x' }, 'Markdown 内容必须是文本。'],
    ['', 'Markdown 内容为空。'],
    ['  \n\t ', 'Markdown 内容为空。'],
    ['\uFEFF  \r\n', 'Markdown 内容为空。'],
    ['x'.repeat(MAX_MARKDOWN_CHARS + 1), 'Markdown 文档过长（最多 ' + MAX_MARKDOWN_CHARS + ' 个字符）。'],
    ['# 只有标题', 'Markdown 里没有可导入的条例。'],
    ['# 标题\n\n<!-- 只有注释 -->\n\n---\n***', 'Markdown 里没有可导入的条例。'],
    ['- 保留条例\n\n<!-- 注释未闭合\n后续内容', 'Markdown 注释未闭合，无法导入。'],
    ['- ' + '字'.repeat(MAX_CLAUSE_CHARS + 1), '有条例超过 ' + MAX_CLAUSE_CHARS + ' 个字符，无法导入。'],
    // 多行继续把单条撑过上限
    ['- 开头\n  ' + '字'.repeat(MAX_CLAUSE_CHARS + 1), '有条例超过 ' + MAX_CLAUSE_CHARS + ' 个字符，无法导入。'],
  ]
  for (const [input, message] of cases) {
    assert.throws(() => parsePersonaMarkdown(input), (error) => {
      assert.ok(error instanceof PersonaError, String(input).slice(0, 20))
      assert.equal(error.name, 'PersonaError')
      assert.equal(error.status, 400)
      assert.equal(error.message, message)
      return true
    }, JSON.stringify(String(input).slice(0, 30)))
  }
  // 边界值可以解析：恰好 500,000 字符、恰好 20,000 字符的条例
  const atLimitDoc = '- 甲\n' + '<!-- ' + 'x'.repeat(MAX_MARKDOWN_CHARS - 13) + ' -->'
  assert.equal(atLimitDoc.length, MAX_MARKDOWN_CHARS)
  assert.deepEqual(parsePersonaMarkdown(atLimitDoc).blocks[0].clauses, ['甲'])
  assert.throws(() => parsePersonaMarkdown(atLimitDoc + '\n'), /文档过长/)
  assert.deepEqual(parsePersonaMarkdown('\uFEFF' + atLimitDoc).blocks[0].clauses, ['甲'])
  const atLimitClause = '字'.repeat(MAX_CLAUSE_CHARS)
  assert.deepEqual(parsePersonaMarkdown('- ' + atLimitClause).blocks[0].clauses, [atLimitClause])
})

test('importPersonaMarkdown 校验输入：缺 markdown/非字符串/空串都报 400；空操作的报告形状稳定', () => {
  const store = createDefaultStore()
  for (const bad of [{}, { markdown: 42 }, { text: '非 markdown 字段不被采用' }, null, undefined, 'just a string']) {
    assert.throws(() => importPersonaMarkdown(store, bad), (error) => error instanceof PersonaError && error.status === 400 && error.message === 'Markdown 内容必须是文本。')
  }
  assert.throws(() => importPersonaMarkdown(store, { markdown: '' }), /Markdown 内容为空。/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: '  \n ' }), /Markdown 内容为空。/)
  // 只有标题没有条例 → 无法解析
  assert.throws(() => importPersonaMarkdown(store, { markdown: '# 空标题' }), /没有可导入的条例/)
  // 与库内已有内容完全一致 → 零变化，同一个 store
  const filled = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色。' }] }).store
  const same = importPersonaMarkdown(filled, { markdown: '# 人格设定\n\n## Soul\n\n- 底色。', pick: { Soul: [0] } })
  assert.equal(same.store, filled)
  assert.deepEqual(same.report, {
    blocks: [{ id: 'soul', title: 'Soul', action: 'unchanged', builtin: true, added: 0, skipped: 1, kept: 1, total: 1 }],
    sources: [{ title: 'Soul', clauses: 1, items: [{ index: 0, text: '底色。' }] }],
    createdBlocks: 0, updatedBlocks: 0, addedClauses: 0, skippedClauses: 1,
  })
})

test('导出的 markdown 不依赖模式：没有模式时按作用域勾选输出，一条没勾就是空串', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '孤立板块的一句。' }] }).store
  const clauseId = store.blocks.find((block) => block.id === 'personality').clauses[0].id
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: ['personality'], clausesOn: [clauseId] }).store
  assert.equal(exportPersonaMarkdown(store), '# 人格设定\n\n## 个性\n\n- 孤立板块的一句。')

  // 不套用模式、板块在作用域里但一条条例都没勾 → 空串
  let bare = createDefaultStore()
  bare = saveBlock(bare, { id: 'personality', title: '个性', clauses: [{ text: '孤立板块的一句。' }] }).store
  bare = saveScope(bare, { kind: 'global' }, { modeId: null, added: ['personality'], clausesOn: [] }).store
  assert.equal(exportPersonaMarkdown(bare), '')
  assert.equal(composePersona(bare).stats.clauses, 0)

  // 空模式、没勾任何条例 → 空串
  let emptyMode = createDefaultStore()
  emptyMode = saveMode(emptyMode, { name: '空模式', blocks: [] }).store
  const emptyId = emptyMode.modes[emptyMode.modes.length - 1].id
  emptyMode = saveScope(emptyMode, { kind: 'global' }, { modeId: emptyId }).store
  assert.equal(exportPersonaMarkdown(emptyMode), '')
  assert.equal(composePersona(emptyMode).markdown, '')
})

test('默认全关：内置模式与新建作用域的 clausesOn 为空，新加的条例不会被任何地方自动勾选', () => {
  let store = createDefaultStore()
  assert.equal(store.version, 2)
  assert.deepEqual(store.global, { modeId: 'mode-work', added: [], removed: [], clausesOn: [] })
  assert.deepEqual(store.modes.map((mode) => mode.id), ['mode-work', 'mode-lite', 'mode-roleplay', 'mode-custom'])
  assert.deepEqual(store.modes.map((mode) => mode.blocks), [
    ['soul', 'identity', 'personality', 'user', 'conduct'],
    ['soul', 'identity', 'personality', 'user'],
    ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'],
    [],
  ])
  for (const mode of store.modes) assert.deepEqual(mode.clausesOn, [], mode.id)

  // 新加一条条例：不在任何 clausesOn 里，导出仍为空
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '新守则。' }] }).store
  const clauseId = store.blocks.find((block) => block.id === 'conduct').clauses[0].id
  assert.deepEqual(store.global.clausesOn, [])
  for (const mode of store.modes) assert.deepEqual(mode.clausesOn, [], mode.id)
  assert.equal(exportPersonaMarkdown(store), '')
  assert.equal(composePersona(store).stats.clauses, 0)

  // 新建作用域、新建模式的 clausesOn 默认都是空的
  const project = saveScope(store, { kind: 'project', cwd: 'C:\\P' }, { modeId: 'mode-work' })
  assert.deepEqual(project.scope.clausesOn, [])
  const session = saveScope(store, { kind: 'session', sessionId: 's-1' }, { modeId: null, added: ['conduct'] })
  assert.deepEqual(session.scope.clausesOn, [])
  const mode = saveMode(store, { name: '新模式', blocks: ['conduct'] })
  assert.deepEqual(mode.mode.clausesOn, [])
  assert.deepEqual(mode.store.modes.find((item) => item.id === mode.mode.id).clausesOn, [])

  // 只有显式勾选才会注入
  const enabled = saveScope(mode.store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: [clauseId] })
  assert.equal(exportPersonaMarkdown(enabled.store), '# 人格设定\n\n## 守则\n\n- 新守则。')
})

test('saveBlock 忽略 enabled：条例只有 id 与 text，归一化后也不会出现 enabled', () => {
  const saved = saveBlock(createDefaultStore(), {
    title: '块',
    clauses: [{ text: '甲。', enabled: false }, { text: '乙。', enabled: true }],
  })
  assert.deepEqual(saved.block.clauses.map((clause) => Object.keys(clause)), [['id', 'text'], ['id', 'text']])
  assert.deepEqual(saved.block.clauses.map((clause) => clause.text), ['甲。', '乙。'])
  assert.equal(JSON.stringify(saved.block.clauses).includes('enabled'), false)
  const normalized = normalizeStore(JSON.parse(JSON.stringify(saved.store)))
  const stored = normalized.blocks.find((block) => block.id === saved.block.id)
  assert.deepEqual(stored.clauses.map((clause) => Object.keys(clause)), [['id', 'text'], ['id', 'text']])
  assert.equal(JSON.stringify(normalized.blocks).includes('enabled'), false)
})

test('导入 targets 映射：把勾选的文档板块并入指定现有板块，报告标注来源；未勾选的映射键被忽略', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '原有条例。' }, { text: '另一条原有条例。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '原本的风格。' }] }).store
  const styleId = store.blocks.find((block) => block.title === '风格').id
  const md = '## 口吻\n\n- 新口吻。\n- 原有条例。\n\n## 其它\n\n- 独立内容。'

  const res = importPersonaMarkdown(store, { markdown: md, pick: { 口吻: [0, 1], 其它: [0] }, targets: { 口吻: 'personality' } })
  assert.equal(res.report.createdBlocks, 1, '未映射的「其它」仍按标题新建')
  assert.equal(res.report.updatedBlocks, 1, '「口吻」并入已有「个性」，不新建')
  assert.deepEqual(res.report.sources.map((source) => [source.title, source.clauses]), [['口吻', 2], ['其它', 1]])
  const row = res.report.blocks.find((block) => block.id === 'personality')
  assert.deepEqual(row, { id: 'personality', title: '个性', action: 'merged', builtin: true, added: 1, skipped: 1, kept: 2, total: 3, mapped: true, sourceTitle: '口吻' })
  assert.equal(res.store.blocks.some((block) => block.title === '口吻'), false, '映射来源不单独生成板块')
  assert.deepEqual(res.store.blocks.find((block) => block.id === 'personality').clauses.map((clause) => clause.text), ['原有条例。', '另一条原有条例。', '新口吻。'])
  assert.deepEqual(res.store.blocks.find((block) => block.id === styleId).clauses.map((clause) => clause.text), ['原本的风格。'], '未被映射的现有板块不受影响')

  // 再次映射同一份文档：unchanged 行仍带 mapped/sourceTitle
  const again = importPersonaMarkdown(res.store, { markdown: '## 口吻\n\n- 新口吻。\n- 原有条例。', pick: { 口吻: [0, 1] }, targets: { 口吻: 'personality' } })
  assert.equal(again.report.blocks[0].action, 'unchanged')
  assert.equal(again.report.blocks[0].mapped, true)
  assert.equal(again.report.blocks[0].sourceTitle, '口吻')

  // 空映射值视为未映射，继续按标题新建
  const auto = importPersonaMarkdown(store, { markdown: '## 口吻\n\n- 自动新建。', pick: { 口吻: [0] }, targets: { 口吻: '' } })
  assert.equal(auto.report.blocks[0].action, 'created')
  assert.equal(auto.report.blocks[0].title, '口吻')

  // 未勾选的板块即使写了映射也一律忽略，不改写目标板块
  const untouched = importPersonaMarkdown(store, { markdown: md, pick: { 其它: [0] }, targets: { 口吻: styleId } })
  assert.deepEqual(untouched.store.blocks.find((block) => block.id === styleId).clauses.map((clause) => clause.text), ['原本的风格。'])
  assert.deepEqual(untouched.report.blocks.map((block) => block.title), ['其它'])
})

test('导入 targets 校验：格式、目标存在、同源重复与多源撞同一目标都报错', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '风格', clauses: [{ text: '一。' }] }).store
  const styleId = store.blocks.find((block) => block.title === '风格').id
  const md = '## 口吻\n\n- 甲。\n\n## 语气\n\n- 乙。'
  const pick = { 口吻: [0], 语气: [0] }

  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: [] }), (error) => error instanceof PersonaError && error.status === 400 && /板块映射格式不正确/.test(error.message))
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: { 口吻: 1 } }), /板块映射格式不正确/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: { 口吻: 'missing' } }), (error) => error.status === 404 && /映射的目标板块不存在/.test(error.message))
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: { '  ': styleId } }), /映射的来源板块标题不能为空/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: { 口吻: styleId, '口吻 ': 'personality' } }), /同一个文档板块不能同时映射到多个目标板块/)
  assert.throws(() => importPersonaMarkdown(store, { markdown: md, pick, targets: { 口吻: styleId, 语气: styleId } }), /多个 Markdown 板块不能导入同一个目标板块「风格」/)
  // 映射命中「风格」，另一节按标题自动匹配「风格」：同样视为撞车
  const clashMd = '## 口吻\n\n- 甲。\n\n## 风格\n\n- 乙。'
  assert.throws(() => importPersonaMarkdown(store, { markdown: clashMd, pick: { 口吻: [0], 风格: [0] }, targets: { 口吻: styleId } }), /多个 Markdown 板块不能导入同一个目标板块「风格」/)
  assert.equal(store.blocks.find((block) => block.id === styleId).clauses.length, 1, '报错不得改动传入 store')
})

test('moveClauses：跨板块转移保留 id/文本/顺序，模式 clausesOn 继续指向原条例并生效；各类校验报错', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '甲。' }, { text: '乙。' }, { text: '丙。' }] }).store
  store = saveBlock(store, { title: '风格', clauses: [{ text: '现有。' }] }).store
  const styleId = store.blocks.find((block) => block.title === '风格').id
  const [idA, idB, idC] = store.blocks.find((block) => block.id === 'personality').clauses.map((clause) => clause.id)
  const created = saveMode(store, { name: '只勾乙', blocks: ['personality', styleId], clausesOn: [idB] })
  store = saveScope(created.store, { kind: 'global' }, { modeId: created.mode.id }).store
  const before = JSON.stringify(store)

  const res = moveClauses(store, { fromBlockId: 'personality', toBlockId: styleId, clauseIds: [idC, idB] })
  assert.equal(JSON.stringify(store), before, '不修改传入的 store')
  assert.deepEqual(res.moved, [idB, idC], '转移条例按来源板块顺序排列')
  const from = res.from
  const to = res.to
  assert.equal(from.id, 'personality')
  assert.deepEqual(from.clauses.map((clause) => ({ id: clause.id, text: clause.text })), [{ id: idA, text: '甲。' }])
  assert.deepEqual(to.clauses.map((clause) => ({ id: clause.id, text: clause.text })), [
    { id: to.clauses[0].id, text: '现有。' },
    { id: idB, text: '乙。' },
    { id: idC, text: '丙。' },
  ])
  for (const clause of to.clauses) assert.deepEqual(Object.keys(clause), ['id', 'text'])
  // 模式里的 clausesOn 仍指向原条例 id，条例跟着新板块继续注入
  const mode = res.store.modes.find((item) => item.id === created.mode.id)
  assert.deepEqual(mode.clausesOn, [idB])
  assert.equal(res.store.blocks.find((block) => block.id === styleId).clauses.some((clause) => clause.id === idB), true)
  assert.equal(composePersona(res.store).text, '# 人格设定\n\n## 风格\n\n- 乙。')

  const base = store
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: 'personality', clauseIds: [idA] }), /来源板块与目标板块不能相同/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'nope', toBlockId: styleId, clauseIds: [idA] }), (error) => error.status === 404 && /来源板块不存在/.test(error.message))
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: 'nope', clauseIds: [idA] }), (error) => error.status === 404 && /目标板块不存在/.test(error.message))
  assert.throws(() => moveClauses(base, { fromBlockId: '', toBlockId: styleId, clauseIds: [idA] }), /请选择来源板块/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: styleId, clauseIds: [] }), /请选择要转移的条例/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: styleId }), /请选择要转移的条例/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: styleId, clauseIds: 'x' }), /请选择要转移的条例/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: styleId, clauseIds: [1] }), /条例标识格式不正确/)
  assert.throws(() => moveClauses(base, { fromBlockId: 'personality', toBlockId: styleId, clauseIds: ['missing'] }), /要转移的条例不在来源板块里/)

  // 目标容量上限
  let full = createDefaultStore()
  const many = Array.from({ length: MAX_CLAUSES_PER_BLOCK }, (_, index) => ({ text: '条例 ' + index }))
  full = saveBlock(full, { title: '满板块', clauses: many }).store
  full = saveBlock(full, { id: 'personality', title: '个性', clauses: [{ text: '待转。' }] }).store
  const fullId = full.blocks.find((block) => block.title === '满板块').id
  const pendingId = full.blocks.find((block) => block.id === 'personality').clauses[0].id
  assert.throws(() => moveClauses(full, { fromBlockId: 'personality', toBlockId: fullId, clauseIds: [pendingId] }), /单个板块最多放/)
})

test('Markdown 注释：闭合行之后的内容不得被静默丢弃', () => {
  // 契约范围：行首、行内与多行注释。
  // 行首注释闭合后，同一行剩下的列表项必须照常成为条例。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 注释 -->- 乙').blocks[0].clauses, ['甲', '乙'])
  // 多行注释：闭合行尾部的列表项同样不能丢。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 多行\n注释 -->- 乙').blocks[0].clauses, ['甲', '乙'])
  // 闭合行尾部是普通正文时，按普通续行并入当前条例（与非注释路径一致）。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 多行\n注释 -->尾巴\n- 乙').blocks[0].clauses, ['甲\n尾巴', '乙'])
  // 整行注释仍然只是空行语义：不把当前条例打断成两条。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 整行 -->\n- 乙').blocks[0].clauses, ['甲', '乙'])
})

test('Markdown 注释：行内注释被拦截，两侧正文按原顺序拼接', () => {
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲<!-- 隐藏 -->尾巴').blocks[0].clauses, ['甲尾巴'])
  // 同一行多个注释、注释紧贴空白与行尾时都只去掉注释本身。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲<!--x-->乙<!--y-->丙').blocks[0].clauses, ['甲乙丙'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲 <!-- 注 -->').blocks[0].clauses, ['甲'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲<!-- 注 --><!-- 再注 -->乙').blocks[0].clauses, ['甲乙'])
  // 标题里的行内注释同样去掉后再识别标题。
  assert.deepEqual(parsePersonaMarkdown('## 标<!-- x -->题\n\n- 甲').blocks.map((block) => block.title), ['标题'])
  // 跨行行内注释：开注释前的正文保留，闭合行尾部正文并入当前条例。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲<!-- 多行\n隐藏 -->尾巴\n- 乙').blocks[0].clauses, ['甲\n尾巴', '乙'])
  // 行首带缩进的注释同样只去掉注释本身，闭合行尾部正文按原列位置解析。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n   <!-- 注 -->尾巴\n- 乙').blocks[0].clauses, ['甲\n尾巴', '乙'])
  // 正文含普通尖括号或半截注释标记时保持原样。
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲 <b>乙</b> 丙').blocks[0].clauses, ['甲 <b>乙</b> 丙'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲 <!- 不是注释 --> 乙').blocks[0].clauses, ['甲 <!- 不是注释 --> 乙'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲 a<b 且 c>d 乙').blocks[0].clauses, ['甲 a<b 且 c>d 乙'])
})

test('Markdown 注释：围栏代码与行内代码里的注释写法按字面保留', () => {
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n```\n<!-- 保留 -->\n```').blocks[0].clauses, ['<!-- 保留 -->'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n~~~\n<!-- 保留 -->\n~~~').blocks[0].clauses, ['<!-- 保留 -->'])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 写法 `<!-- 示例 -->` 结束').blocks[0].clauses, ['写法 `<!-- 示例 -->` 结束'])
  // 围栏外仍是注释，围栏内才按字面保留。
  assert.deepEqual(
    parsePersonaMarkdown('## 块\n\n- 甲<!-- 外部 -->乙\n\n```\n<!-- 内部 -->\n```').blocks[0].clauses,
    ['甲乙', '<!-- 内部 -->'],
  )
})

test('Markdown 注释：未闭合仍然显式报错而不是吞掉正文', () => {
  assert.throws(() => parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 未闭合'), /注释未闭合/)
  assert.throws(() => parsePersonaMarkdown('## 块\n\n- 甲\n<!-- 未闭合\n后续正文'), /注释未闭合/)
  // 行内开注释后直到文末都没有闭合，同样报错而不是把正文或注释当正文收下。
  assert.throws(() => parsePersonaMarkdown('## 块\n\n- 甲<!-- 未闭合'), /注释未闭合/)
  assert.throws(() => parsePersonaMarkdown('## 块\n\n- 甲<!-- 未闭合\n后续正文'), /注释未闭合/)
  assert.throws(() => parsePersonaMarkdown('## 块\n\n- 甲<!-- 闭合 -->乙<!-- 未闭合\n- 丙'), /注释未闭合/)
})
