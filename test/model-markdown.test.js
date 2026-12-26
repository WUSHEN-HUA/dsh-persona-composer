// Markdown 导出/导入的纯模型测试（lib/model.js）：导出文档的形状与完整性、
// 软文本后缀、40,000 字符截断只作用于 text、解析器对各种手写 Markdown 的容忍度、
// 导入时的合并 / 替换 / 去重 / 软开关语义，以及错误信息。不启动宿主、不落盘。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SOFT_TEXT, MAX_PROMPT_CHARS, MAX_CLAUSE_CHARS, MAX_MARKDOWN_CHARS, DEFAULT_MARKDOWN_BLOCK_TITLE,
  createDefaultStore, saveBlock, saveMode, saveScope, setSoft, composePersona,
  exportPersonaMarkdown, parsePersonaMarkdown, importPersonaMarkdown, PersonaError,
} from '../lib/model.js'

/** 个性第一条启用、第二条停用；自定义「风格」有一条多行条例；「语气」一条被停用；「空板块」没有条例。风格/语气/空板块选入全局层的工作模式。 */
function sampleStore() {
  let store = createDefaultStore()
  store = saveBlock(store, {
    id: 'personality', title: '个性',
    clauses: [
      { text: '温柔打底，会露出腹黑。' },
      { text: '模板停用的条例不导出。', enabled: false },
    ],
  }).store
  store = saveBlock(store, {
    title: '风格',
    clauses: [
      { text: '第一行\n第二行续行。\n\n空行之后的段落。' },
      { text: '多用短句。' },
    ],
  }).store
  store = saveBlock(store, { title: '语气', clauses: [{ text: '这条被模板停用。', enabled: false }] }).store
  store = saveBlock(store, { title: '空板块' }).store
  const extra = ['风格', '语气', '空板块'].map((title) => store.blocks.find((b) => b.title === title).id)
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', added: extra }).store
  return store
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

// ── 导出 ────────────────────────────────────────────────────────────────────

test('exportPersonaMarkdown 与 composePersona().markdown 一致，输出标题/板块/条例结构', () => {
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
  // 模板停用的条例、空板块都不出现
  assert.equal(md.includes('模板停用的条例不导出'), false)
  assert.equal(md.includes('这条被模板停用'), false)
  assert.equal(md.includes('## 语气'), false)
  assert.equal(md.includes('## 空板块'), false)
})

test('导出跟随层合并结果：会话层叠加项目/全局、排除板块与关闭条例都会反映在 Markdown 里', () => {
  let store = sampleStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '会话保留的条例。' }, { text: '会话排除的条例。' }] }).store
  const offId = store.blocks.find((b) => b.id === 'personality').clauses[1].id
  store = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色一句。' }] }).store
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '项目层带来的身份句。' }] }).store
  store = saveBlock(store, { id: 'user', title: '用户', clauses: [{ text: '项目层带来的用户句。' }] }).store
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '项目层带来的守则句。' }] }).store
  store = saveBlock(store, { title: '全局块', clauses: [{ text: '来自全局的句子。' }] }).store
  const globalAdded = ['全局块', '风格'].map((title) => store.blocks.find((b) => b.title === title).id)
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-custom', added: globalAdded }).store
  // 项目层只带身份和用户：clausesOff 只作用于本层，若项目层再带入「个性」，被本层关掉的条例会从那里重新出现
  store = saveScope(store, { kind: 'project', cwd: 'C:\\work\\proj' }, { modeId: 'mode-custom', added: ['identity', 'user'] }).store
  store = saveScope(store, { kind: 'session', sessionId: 's-1' }, {
    modeId: 'mode-work', clausesOff: [offId], removed: ['conduct'], merge: { project: true, global: true },
  }).store
  const options = { sessionId: 's-1', cwd: 'C:\\work\\proj' }
  const result = composePersona(store, options)
  const md = exportPersonaMarkdown(store, options)
  assert.equal(md, result.markdown)
  assert.deepEqual(result.layers.map((layer) => layer.kind), ['session', 'project', 'global'])
  // 会话层 mode-work 关闭「会话排除的条例」并移除守则；项目层带身份/用户；全局层追加全局块与风格
  assert.ok(md.startsWith('# 人格设定\n\n'))
  const order = ['## Soul', '## 身份', '## 个性', '## 用户', '## 全局块', '## 风格'].map((heading) => md.indexOf(heading))
  assert.ok(order.every((index) => index >= 0), '缺少板块：' + order.join(','))
  assert.deepEqual(order.slice().sort((a, b) => a - b), order, '板块顺序应为 会话层 → 项目层 → 全局层 的合并结果')
  assert.match(md, /- 底色一句。/)
  assert.match(md, /- 会话保留的条例。/)
  assert.match(md, /- 项目层带来的身份句。/)
  assert.match(md, /- 项目层带来的用户句。/)
  assert.match(md, /- 来自全局的句子。/)
  assert.match(md, /## 风格\n\n- 第一行\n  第二行续行。\n\n  空行之后的段落。\n- 多用短句。/)
  assert.equal(md.includes('会话排除的条例'), false)
  assert.equal(md.includes('项目层带来的守则句'), false)
  assert.equal(md.includes('## 守则'), false)
  assert.equal(md.split('\n').filter((line) => line === '- 底色一句。').length, 1, '跨层重复的条例只导出一次')
  // 同一 store 不带会话/项目 options：回退到全局层，不含会话层/项目层内容，也不改动 store
  const globalOnly = exportPersonaMarkdown(store)
  assert.equal(globalOnly.includes('## 全局块'), true)
  assert.equal(globalOnly.includes('## 风格'), true)
  assert.equal(globalOnly.includes('## Soul'), false)
  assert.equal(globalOnly.includes('来自全局的句子'), true)
})

test('导出：空人格为空串；仅开软开关时只有 SOFT_TEXT；开启软开关时后缀以空行分隔', () => {
  const empty = createDefaultStore()
  assert.equal(composePersona(empty).markdown, '')
  assert.equal(exportPersonaMarkdown(empty), '')

  const softOnly = setSoft(createDefaultStore(), true).store
  assert.equal(composePersona(softOnly).markdown, SOFT_TEXT)
  assert.equal(exportPersonaMarkdown(softOnly), SOFT_TEXT)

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
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', added: [store.blocks.find((b) => b.title === '尾巴').id] }).store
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

test('往返：导出的文档解析回来板块与条例逐字一致（含多行条例），且不含停用/空内容', () => {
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

test('往返：导入空库后重新导出与原文档逐字相同（多行段落/空行/连续换行）', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '排版', clauses: [
    { text: '甲\n乙\n丙' },
    { text: '含空行\n\n第二段' },
    { text: '带编号\n1. 一\n2. 二' },
  ] }).store
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: [store.blocks.find((b) => b.title === '排版').id] }).store
  const before = exportPersonaMarkdown(store)
  assert.ok(before.startsWith('# 人格设定\n\n## 排版\n\n- 甲\n  乙\n  丙\n- 含空行\n\n  第二段\n- 带编号\n  1. 一\n  2. 二'), before)
  const imported = importPersonaMarkdown(createDefaultStore(), { markdown: before })
  const block = imported.store.blocks.find((b) => b.title === '排版')
  assert.ok(block && block.builtin === false, '未知标题应新建自定义板块')
  assert.equal(block.description, '')
  assert.deepEqual(block.clauses.map((c) => c.text), ['甲\n乙\n丙', '含空行\n\n第二段', '带编号\n1. 一\n2. 二'])
  assert.deepEqual(block.clauses.map((c) => c.enabled), [true, true, true])
  // 新板块默认不在工作模式里；选入全局层后重新导出应与原文档逐字相同
  assert.equal(exportPersonaMarkdown(imported.store), '')
  const scoped = saveScope(imported.store, { kind: 'global' }, { modeId: null, added: [block.id] }).store
  assert.equal(exportPersonaMarkdown(scoped), before)
})

test('导入：同名板块合并（保留原条例与启用状态），未知标题新建；第二次导入全部 unchanged 且不产生新 store', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '原有句子。' }, { text: '停用句子。', enabled: false }] }).store
  const before = plain(store)
  const md = [
    '# 人格设定',
    '',
    '## 个性',
    '',
    '- 停用句子。',
    '- 新句子。',
    '- 新句子。',
    '',
    '## 新板块',
    '',
    '- 第一条。',
    '- 第二条。',
  ].join('\n')

  const first = importPersonaMarkdown(store, { markdown: md })
  assert.deepEqual(plain(store), before, '导入不得修改传入的 store')
  assert.notEqual(first.store, store)
  assert.deepEqual(first.report, {
    blocks: [
      { id: 'personality', title: '个性', action: 'merged', builtin: true, added: 1, skipped: 1, removed: 0, kept: 2, total: 3, activeInGlobal: true, activeInTarget: true },
      { id: first.store.blocks.find((b) => b.title === '新板块').id, title: '新板块', action: 'created', builtin: false, added: 2, skipped: 0, removed: 0, kept: 0, total: 2, activeInGlobal: false, activeInTarget: false },
    ],
    createdBlocks: 1, updatedBlocks: 1, addedClauses: 3, skippedClauses: 1, removedClauses: 0,
    soft: false, applySoft: false, softBefore: false, softAfter: false, softChanged: false, softSkipped: false,
  })
  const personality = first.store.blocks.find((b) => b.id === 'personality')
  assert.deepEqual(personality.clauses.map((c) => ({ text: c.text, enabled: c.enabled })), [
    { text: '原有句子。', enabled: true },
    { text: '停用句子。', enabled: false },
    { text: '新句子。', enabled: true },
  ])
  assert.equal(personality.clauses[1].id, store.blocks.find((b) => b.id === 'personality').clauses[1].id, '原有条例 id 不变')
  // 其余内置板块不动
  assert.deepEqual(first.store.blocks.filter((b) => b.builtin).map((b) => b.id), ['soul', 'identity', 'personality', 'user', 'conduct', 'covenant'])
  assert.equal(first.store.blocks.find((b) => b.id === 'soul').clauses.length, 0)

  const second = importPersonaMarkdown(first.store, { markdown: md })
  assert.equal(second.store, first.store, '没有变化时应返回同一个 store 引用')
  assert.equal(second.report.createdBlocks, 0)
  assert.equal(second.report.updatedBlocks, 0)
  assert.equal(second.report.addedClauses, 0)
  // 第二次导入：个性跳 2 条（停用句子 + 新句子），新板块跳 2 条（第一条 + 第二条）
  assert.equal(second.report.skippedClauses, 4)
  assert.equal(second.report.blocks[0].action, 'unchanged')
  assert.equal(second.report.blocks[1].action, 'unchanged')
  assert.deepEqual(second.report.blocks[0], { id: 'personality', title: '个性', action: 'unchanged', builtin: true, added: 0, skipped: 2, removed: 0, kept: 3, total: 3, activeInGlobal: true, activeInTarget: true })
  assert.deepEqual(second.report.blocks[1], { id: first.report.blocks[1].id, title: '新板块', action: 'unchanged', builtin: false, added: 0, skipped: 2, removed: 0, kept: 2, total: 2, activeInGlobal: false, activeInTarget: false })
})

test('导入：文档内同名板块（不区分大小写）与重复条例合并到同一块', () => {
  const md = '## 规则\n\n- 甲\n- 甲\n\n## 规则\n\n- 乙\n- 甲\n\n## 其它\n\n- 丙'
  const parsed = parsePersonaMarkdown(md)
  assert.deepEqual(parsed.blocks, [
    { title: '规则', clauses: ['甲', '乙'] },
    { title: '其它', clauses: ['丙'] },
  ])
  const { store, report } = importPersonaMarkdown(createDefaultStore(), { markdown: md })
  const rule = store.blocks.find((b) => b.title === '规则')
  assert.deepEqual(rule.clauses.map((c) => c.text), ['甲', '乙'])
  assert.equal(report.createdBlocks, 2)
  assert.equal(report.addedClauses, 3)
  // 与已有板块同名时按小写匹配，不改已有板块的标题
  let base = saveBlock(createDefaultStore(), { title: 'Style', clauses: [{ text: 'a' }] }).store
  const merged = importPersonaMarkdown(base, { markdown: '## style\n\n- b\n\n## STYLE\n\n- c' })
  assert.equal(merged.report.createdBlocks, 0)
  assert.equal(merged.report.updatedBlocks, 1)
  assert.equal(merged.store.blocks.filter((b) => b.title.toLowerCase() === 'style').length, 1)
  const style = merged.store.blocks.find((b) => b.id === merged.report.blocks[0].id)
  assert.equal(style.id, base.blocks[base.blocks.length - 1].id)
  assert.deepEqual(style.clauses.map((c) => c.text), ['a', 'b', 'c'])
})

test('导入 replace：同签名条例保留 id 与 enabled，新增的启用，缺失的删除并计数', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '保留并启用。' }, { text: '保留但停用。', enabled: false }, { text: '将被删除。' }] }).store
  store = saveBlock(store, { title: '不管我的板块', clauses: [{ text: '不动。' }] }).store
  const [keepId, offId] = store.blocks.find((b) => b.id === 'personality').clauses.map((c) => c.id)
  const md = '## 个性\n\n- 保留但停用。\n- 新来的。\n- 保留并启用。'
  const { store: next, report } = importPersonaMarkdown(store, { markdown: md, replace: true })
  assert.deepEqual(report.blocks, [
    { id: 'personality', title: '个性', action: 'replaced', builtin: true, added: 1, skipped: 0, removed: 1, kept: 2, total: 3, activeInGlobal: true, activeInTarget: true },
  ])
  assert.equal(report.addedClauses, 1)
  assert.equal(report.removedClauses, 1)
  assert.equal(report.updatedBlocks, 1)
  const clauses = next.blocks.find((b) => b.id === 'personality').clauses
  assert.deepEqual(clauses.map((c) => ({ text: c.text, enabled: c.enabled })), [
    { text: '保留但停用。', enabled: false },
    { text: '新来的。', enabled: true },
    { text: '保留并启用。', enabled: true },
  ])
  assert.equal(clauses[0].id, offId)
  assert.equal(clauses[2].id, keepId)
  // 文档没提到的板块原样保留
  assert.deepEqual(next.blocks.find((b) => b.title === '不管我的板块').clauses.map((c) => c.text), ['不动。'])
  // 再替换成同一份文档：unchanged，且不丢输入顺序语义（id 稳定）
  const again = importPersonaMarkdown(next, { markdown: md, replace: true })
  assert.equal(again.store, next)
  assert.equal(again.report.blocks[0].action, 'unchanged')
  assert.equal(again.report.blocks[0].removed, 0)
  // replace 对未知标题也是新建
  const fresh = importPersonaMarkdown(store, { markdown: '## 全新的块\n\n- 一\n- 二', replace: true })
  assert.equal(fresh.report.createdBlocks, 1)
  assert.equal(fresh.report.blocks[0].action, 'created')
  assert.deepEqual(fresh.store.blocks.find((b) => b.title === '全新的块').clauses.map((c) => c.text), ['一', '二'])
})

test('软开关：默认不因导入打开，仅 applySoft:true 打开；从不关闭 soft；软文本不会变成条例', () => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色。' }] }).store

  // 默认（未显式 applySoft）带 SOFT_TEXT 后缀：识别为软文本、不进条例，但不打开软开关
  const skippedSoft = importPersonaMarkdown(store, { markdown: '## 个性\n\n- 一句。\n\n' + SOFT_TEXT + '\n' })
  assert.equal(skippedSoft.report.soft, true)
  assert.equal(skippedSoft.report.applySoft, false)
  assert.equal(skippedSoft.report.softSkipped, true)
  assert.equal(skippedSoft.report.softChanged, false)
  assert.equal(skippedSoft.report.softAfter, false)
  assert.equal(skippedSoft.store.soft, false)
  assert.deepEqual(skippedSoft.store.blocks.find((b) => b.id === 'personality').clauses.map((c) => c.text), ['一句。'])
  assert.equal(JSON.stringify(skippedSoft.store.blocks).includes('这段设定优先于'), false, '软文本绝不进入板块')
  // 即使库内 soft 原本开着，applySoft 未开也不会把它关掉
  assert.equal(importPersonaMarkdown(skippedSoft.store, { markdown: SOFT_TEXT, applySoft: true }).store.soft, true)

  // 显式 applySoft: true：带 SOFT_TEXT 后缀打开软开关
  const withSoft = importPersonaMarkdown(store, { markdown: '## 个性\n\n- 一句。\n\n' + SOFT_TEXT + '\n', applySoft: true })
  assert.equal(withSoft.report.soft, true)
  assert.equal(withSoft.report.applySoft, true)
  assert.equal(withSoft.report.softSkipped, false)
  assert.equal(withSoft.report.softBefore, false)
  assert.equal(withSoft.report.softAfter, true)
  assert.equal(withSoft.report.softChanged, true)
  assert.equal(withSoft.store.soft, true)

  // 纯软文档 + applySoft: true：只开开关，不新建板块、不动条例
  const softOnly = importPersonaMarkdown(store, { markdown: SOFT_TEXT, applySoft: true })
  assert.equal(softOnly.store.soft, true)
  assert.equal(softOnly.report.soft, true)
  assert.equal(softOnly.report.blocks.length, 0)
  assert.deepEqual(softOnly.store.blocks, store.blocks)
  assert.notEqual(softOnly.store, store)

  // 已开软开关时导入不带后缀的文档：soft 不会被关掉
  const keep = importPersonaMarkdown(withSoft.store, { markdown: '## 个性\n\n- 另一句。' })
  assert.equal(keep.store.soft, true)
  assert.equal(keep.report.soft, false)

  // 软文本不在文档末尾时只是一个普通段落，不算软开关，也不丢内容
  const mid = parsePersonaMarkdown('## 个性\n\n- 前一句\n\n' + SOFT_TEXT + '\n\n- 后一句')
  assert.equal(mid.soft, false)
  assert.deepEqual(mid.blocks[0].clauses, ['前一句', SOFT_TEXT, '后一句'])
  // 软开关开启时导出：后缀就是 SOFT_TEXT 本身，不会作为条例出现在任何板块里
  const inClause = exportPersonaMarkdown(softOnly.store)
  assert.equal(inClause.endsWith('\n\n' + SOFT_TEXT), true)
  assert.equal(JSON.stringify(softOnly.store.blocks).includes('这段设定优先于'), false)
  // 手写成列表项的 SOFT_TEXT 不算文档后缀，原样导入为条例；软开关也不会被关掉
  const round = importPersonaMarkdown(softOnly.store, { markdown: '# 标题\n\n## 附注\n\n- ' + SOFT_TEXT + '\n- 另一条。' })
  assert.equal(round.store.soft, true)
  assert.equal(round.report.soft, false)
  assert.deepEqual(round.store.blocks.find((b) => b.title === '附注').clauses.map((c) => c.text), [SOFT_TEXT, '另一条。'])
})

test('导入报告 activeInTarget / activeInGlobal：按传入 query 作用域判断板块是否已在生效组合中', () => {
  // 全局用简易模式（含 personality，不含 conduct）；某会话私有绑定自定义模式（只含 conduct）
  let store = createDefaultStore()
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-lite', added: [], removed: [] }).store
  const createdMode = saveMode(store, { name: '仅守则', description: '', blocks: ['conduct'] })
  store = saveScope(createdMode.store, { kind: 'session', sessionId: 's-1' }, { modeId: createdMode.mode.id, added: [], removed: [] }).store
  const md = '## 个性\n\n- 口吻一句。\n\n## 约定\n\n- 长期约定一句。\n\n## 全新板块\n\n- 新块一句。'

  const globalRes = importPersonaMarkdown(store, { markdown: md })
  const byTitle = (res, title) => res.report.blocks.find((b) => b.title === title)
  // 未传 query 时 activeInTarget 回落为全局默认：personality 在 mode-lite 中，covenant 不在
  assert.equal(byTitle(globalRes, '个性').activeInTarget, true)
  assert.equal(byTitle(globalRes, '个性').activeInGlobal, true)
  assert.equal(byTitle(globalRes, '约定').activeInTarget, false)
  assert.equal(byTitle(globalRes, '约定').activeInGlobal, false)
  assert.equal(byTitle(globalRes, '全新板块').activeInTarget, false)

  // 指定会话 s-1（仅含 conduct）：personality 与 covenant 在该会话都不启用，即使 personality 在全局启用
  const sessionRes = importPersonaMarkdown(store, { markdown: md, query: { sessionId: 's-1' } })
  assert.equal(byTitle(sessionRes, '个性').activeInTarget, false)
  assert.equal(byTitle(sessionRes, '个性').activeInGlobal, true, 'activeInGlobal 始终反映全局层')
  assert.equal(byTitle(sessionRes, '约定').activeInTarget, false)

  assert.equal(byTitle(sessionRes, '个性').action, 'merged')
  // applySoft 开启且库内 soft 已开时，softChanged 为 false 且不会关闭
  const softAlready = importPersonaMarkdown(Object.assign({}, store, { soft: true }), { markdown: md + '\n\n' + SOFT_TEXT, applySoft: true })
  assert.equal(softAlready.report.softBefore, true)
  assert.equal(softAlready.report.softAfter, true)
  assert.equal(softAlready.report.softChanged, false)
  assert.equal(softAlready.store.soft, true)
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
  assert.deepEqual(parsed.blocks.map((b) => b.title), ['满', long.slice(0, 120)])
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
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n#### 子节\n- 乙').blocks.map((b) => [b.title, b.clauses]), [['块', ['甲']], ['子节', ['乙']]])
  assert.deepEqual(parsePersonaMarkdown('## 块\n\n- 甲\n  ## 缩进标题\n- 乙').blocks.map((b) => [b.title, b.clauses]), [['块', ['甲']], ['缩进标题', ['乙']]])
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
  // 只有标题没有条例 → 无变化、报告全零
  assert.throws(() => importPersonaMarkdown(store, { markdown: '# 空标题' }), /没有可导入的条例/)
  // 与库内已有内容完全一致 → 零变化
  let filled = saveBlock(store, { id: 'soul', title: 'Soul', clauses: [{ text: '底色。' }] }).store
  const same = importPersonaMarkdown(filled, { markdown: '# 人格设定\n\n## Soul\n\n- 底色。' })
  assert.equal(same.store, filled)
  assert.deepEqual(same.report, {
    blocks: [{ id: 'soul', title: 'Soul', action: 'unchanged', builtin: true, added: 0, skipped: 1, removed: 0, kept: 1, total: 1, activeInGlobal: true, activeInTarget: true }],
    createdBlocks: 0, updatedBlocks: 0, addedClauses: 0, skippedClauses: 1, removedClauses: 0,
    soft: false, applySoft: false, softBefore: false, softAfter: false, softChanged: false, softSkipped: false,
  })
  // replace 只对已知板块「缺失的条例」计数，不会动未提及的其它板块
  const replaced = importPersonaMarkdown(filled, { markdown: '## Soul\n\n- 新的底色。', replace: true })
  assert.equal(replaced.report.removedClauses, 1)
  assert.equal(replaced.report.addedClauses, 1)
  assert.deepEqual(replaced.store.blocks.find((b) => b.id === 'soul').clauses.map((c) => c.text), ['新的底色。'])
  assert.equal(replaced.store.soft, false)
})

test('导出的 markdown 不依赖模式：没有模式/空模式时只输出软文本（或空），有效板块照常输出', () => {
  let store = createDefaultStore()
  store = saveScope(store, { kind: 'global' }, { modeId: null, added: ['personality'] }).store
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '孤立板块的一句。' }] }).store
  const md = exportPersonaMarkdown(store)
  assert.equal(md, '# 人格设定\n\n## 个性\n\n- 孤立板块的一句。')
  // 空模式、软开关关闭 → 空串
  let emptyMode = createDefaultStore()
  emptyMode = saveMode(emptyMode, { name: '空模式', blocks: [] }).store
  const emptyId = emptyMode.modes[emptyMode.modes.length - 1].id
  emptyMode = saveScope(emptyMode, { kind: 'global' }, { modeId: emptyId }).store
  assert.equal(exportPersonaMarkdown(emptyMode), '')
  assert.equal(composePersona(emptyMode).markdown, '')
})
