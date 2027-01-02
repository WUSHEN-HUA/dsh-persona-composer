// 浏览器半侧纯函数、Remote 契约及 __ModuleLoader__/设置页注册测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, zhT, React } from './helpers/client-harness.js'
import { createDefaultStore, saveBlock } from '../lib/model.js'
import { TYPERT } from '../lib/typert.host.js'

const { mod, id: moduleId, requested } = await loadClient()
const T = mod.__test
const t = zhT(mod)

function seededStore() {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '角色卡', description: '自定义的角色设定', clauses: [
    { text: '回答前先复述对方的请求。' },
    { text: '涉及金额时同时给出计算过程。' },
  ] }).store
  store = saveBlock(store, { title: '备忘', clauses: [{ text: '不确定时先说明不确定。' }] }).store
  return store
}

// ────────────────────────────────────────────────────────────────────────────
// 模块注册与纯函数
// ────────────────────────────────────────────────────────────────────────────

test('client.js 以 dsh-persona-composer 注册，只 require("react")', () => {
  assert.equal(moduleId, 'dsh-persona-composer')
  assert.deepEqual(requested, ['react'])
  assert.equal(mod.name, 'persona-composer')
  assert.deepEqual(mod.inject, ['slots', 'locale', 'remote'])
  assert.equal(typeof mod.apply, 'function')
})

test('字典 zh/en 键一一对应且无空值', () => {
  const zhKeys = Object.keys(T.DICT.zh).sort()
  const enKeys = Object.keys(T.DICT.en).sort()
  assert.ok(zhKeys.length >= 150, '字典过小：' + zhKeys.length)
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.equal(typeof T.DICT.zh[key], 'string', key)
    assert.ok(T.DICT.zh[key].length > 0, key)
    assert.equal(typeof T.DICT.en[key], 'string', key)
    assert.ok(T.DICT.en[key].length > 0, key)
    // 同一键的占位符集合必须一致，否则英文界面会丢参数。
    const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',')
    assert.equal(vars(T.DICT.en[key]), vars(T.DICT.zh[key]), key)
  }
  assert.equal(T.DICT.zh.title, '人格编排')
  assert.equal(T.DICT.en.title, 'Persona Composer')
})

test('源码里以字面量引用的词典键都存在（防止界面显示原始键名）', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const known = new Set(Object.keys(T.DICT.zh))
  const missing = new Set()
  // t('a.b') / props.t('a.b') / translate('a.b') 里的字面量键
  for (const m of source.matchAll(/\bt\(\s*'([a-zA-Z][\w]*(?:\.[\w]+)+)'/g)) {
    if (!known.has(m[1])) missing.add(m[1])
  }
  // 拼接键 'prefix.' + kind：把源码里出现过的 kind 展开后逐个校验
  for (const m of source.matchAll(/\bt\(\s*'([a-zA-Z][\w]*(?:\.[\w]+)*\.)'\s*\+/g)) {
    const prefix = m[1]
    for (const key of known) {
      if (!key.startsWith(prefix)) continue
      const suffix = key.slice(prefix.length)
      // 只校验源码中确实作为该前缀参数出现过的取值
      if (suffix && source.includes("'" + suffix + "'")) continue
    }
    // 前缀本身至少要有一个已注册键，否则整段是死代码
    if (![...known].some((key) => key.startsWith(prefix))) missing.add(prefix + '*')
  }
  // 作用域切换用 'scope.' + kind 动态拼接，四层取值必须都有键
  for (const kind of ['global', 'mode', 'project', 'session']) {
    if (!known.has('scope.' + kind)) missing.add('scope.' + kind)
  }
  assert.deepEqual([...missing], [], '源码引用了未注册的词典键：' + [...missing].join(', '))
})

test('makeT：locale 优先，退回内置字典，最后退回键名；并做占位符插值', () => {
  // locale 命中
  const en = T.makeT((key, vars) => (key === 'compose.saved' ? 'Saved via {who}. {missing}' : undefined))
  assert.equal(en('compose.saved', { who: 'Ada' }), 'Saved via Ada. {missing}')
  // 返回 key 本身视为缺失 → 退回内置 zh
  const fallback = T.makeT((key) => key)
  assert.equal(fallback('compose.saved', {}), T.DICT.zh['compose.saved'])
  // 未注册 translate → 内置 zh；未知键原样返回
  assert.equal(t('preview.count', { n: 3 }), '3 条')
  assert.equal(t('no.such.key'), 'no.such.key')
  // translate 抛错不崩，退回内置字典
  const thrower = T.makeT(() => { throw new Error('boom') })
  assert.equal(thrower('dirty'), '有未保存的改动')
  // 缺参数的占位符原样保留
  assert.equal(T.formatText('{a}+{b}+{c}', { a: 'x', b: null }), 'x+{b}+{c}')
  assert.equal(T.formatText('plain', undefined), 'plain')
})

test('messageOf 读取 Error/字符串，pathKey 归一化路径', () => {
  assert.equal(T.messageOf(new Error('炸了')), '炸了')
  assert.equal(T.messageOf('字符串错误'), '字符串错误')
  assert.equal(T.messageOf({}), '[object Object]')
  assert.equal(T.messageOf(null), '')
  assert.equal(T.pathKey('  C:\\Work\\Proj\\  '), 'c:/work/proj')
  assert.equal(T.pathKey('C:/work//proj/'), 'c:/work/proj')
  assert.equal(T.pathKey('C:\\'), 'c:/')
  assert.equal(T.pathKey('D:/'), 'd:/')
  assert.equal(T.pathKey(42), '')
})

test('sanitizeScopeDraft 与宿主规则一致：clausesOn 去重保序、丢弃非字符串', () => {
  const store = seededStore()
  const ids = store.blocks.map((b) => b.id)
  const soul = store.blocks.find((b) => b.id === 'soul')
  const card = store.blocks.find((b) => b.title === '角色卡')
  const memo = store.blocks.find((b) => b.title === '备忘')
  const clauseId = card.clauses[0].id
  const secondClauseId = card.clauses[1].id
  const memoClauseId = memo.clauses[0].id
  // 空草稿 = 全关：启用列表为空。
  assert.deepEqual(T.sanitizeScopeDraft(store, {}, 'session'),
    { modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } })
  const clean = T.sanitizeScopeDraft(store, {
    modeId: 'mode-work',
    added: [soul.id, memo.id, memo.id, 'ghost'],
    removed: [soul.id, 'ghost', soul.id],
    // clausesOn 只做字符串去重、保序（这里故意按「备忘 → 角色卡」的倒序给，结果保持给入顺序）；
    // 非字符串直接丢弃；空串仍是字符串，原样保留（存在性由宿主 saveScope 把关）。
    clausesOn: [memoClauseId, clauseId, memoClauseId, '', secondClauseId, 42, null],
    merge: { project: true, global: 'yes' },
    stray: '规范形之外的字段一律丢弃',
  }, 'session')
  assert.deepEqual(clean, {
    modeId: 'mode-work',
    added: [memo.id],
    removed: [soul.id],
    clausesOn: [memoClauseId, clauseId, '', secondClauseId],
    merge: { project: true, global: false },
  })
  // 旧字段 clausesOff 不再被当成启用列表：等于一条都没启用。
  assert.deepEqual(T.sanitizeScopeDraft(store, { clausesOff: [clauseId] }, 'session').clausesOn, [])
  // 不存在的模式 → null；此时没有「模式内板块」，removed 被裁光，added（合法板块）全部保留为可追加
  const noMode = T.sanitizeScopeDraft(store, { modeId: 'mode-deleted', added: [ids[0]], removed: [ids[0]] }, 'project')
  assert.deepEqual(noMode, { modeId: null, added: [ids[0]], removed: [], clausesOn: [], merge: { project: false, global: false } })
  // global 永远没有 merge
  const g = T.sanitizeScopeDraft(store, { modeId: 'mode-work', clausesOn: [clauseId], merge: { project: true, global: true } }, 'global')
  assert.deepEqual(g.merge, { project: false, global: false })
  assert.deepEqual(g.clausesOn, [clauseId])
  // 规范形：global 不含 merge 字段
  assert.deepEqual(Object.keys(T.canonicalScope('global', g)), ['modeId', 'added', 'removed', 'clausesOn'])
  assert.deepEqual(Object.keys(T.canonicalScope('project', g)), ['modeId', 'added', 'removed', 'clausesOn', 'merge'])
  // draftFromScope 拷副本，不共享数组
  const src = { modeId: 'mode-work', added: [], removed: [], clausesOn: [clauseId], merge: { project: true, global: true } }
  const draft = T.draftFromScope(src)
  draft.added.push('x')
  draft.clausesOn.push('y')
  assert.deepEqual(src.added, [])
  assert.deepEqual(src.clausesOn, [clauseId])
  assert.deepEqual(draft.merge, { project: true, global: true })
})

test('blockDraftOf / canonicalBlockDraft 只保留 {id,text}，modeDraftOf 用 clausesOn', () => {
  const block = {
    id: 'b-1',
    title: '角色卡',
    description: '说明',
    builtin: false,
    clauses: [{ id: 'c-1', text: '条例一', enabled: true }, { id: 'c-2', text: '条例二', enabled: false }],
  }
  // 条例不再有 enabled：草稿只带 id 与 text。
  assert.deepEqual(T.blockDraftOf(block), {
    title: '角色卡',
    description: '说明',
    clauses: [{ id: 'c-1', text: '条例一' }, { id: 'c-2', text: '条例二' }],
  })
  assert.deepEqual(Object.keys(T.blockDraftOf(block).clauses[0]), ['id', 'text'])
  assert.deepEqual(T.blockDraftOf(null), { title: '', description: '', clauses: [] })
  // 规范形把脏值收成字符串，未知字段（含条例上的 enabled）一律丢弃。
  assert.deepEqual(T.canonicalBlockDraft({
    title: '角色卡',
    description: 7,
    clauses: [{ id: 'c-1', text: '条例一', enabled: true }, null],
    extra: 1,
  }), {
    title: '角色卡',
    description: '',
    clauses: [{ id: 'c-1', text: '条例一' }, { id: '', text: '' }],
  })
  // 模式草稿：空模式默认启用列表为空（空 = 全关），结构里没有 clausesOff。
  assert.deepEqual(T.modeDraftOf(null), { name: '', description: '', blocks: [], clausesOn: [] })
  const mode = { id: 'mode-x', name: '调研', description: '', blocks: ['soul', 'conduct'], clausesOn: ['c-1'], builtin: false }
  assert.deepEqual(T.modeDraftOf(mode), { name: '调研', description: '', blocks: ['soul', 'conduct'], clausesOn: ['c-1'] })
  const canonical = T.canonicalModeDraft(Object.assign({ clausesOff: ['c-2'] }, mode))
  assert.deepEqual(canonical, { name: '调研', description: '', blocks: ['soul', 'conduct'], clausesOn: ['c-1'] })
  canonical.blocks.push('memo')
  canonical.clausesOn.push('c-9')
  assert.deepEqual(mode.blocks, ['soul', 'conduct'])
  assert.deepEqual(mode.clausesOn, ['c-1'])
})

test('previewQuery / previewOptions / targetAvailable / presetRows / sourceLabel', () => {
  const store = createDefaultStore()
  store.projects[T.pathKey('D:\\OnlyStored\\Proj')] = { cwd: 'D:\\OnlyStored\\Proj', modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }
  const meta = {
    sessions: [
      { id: 's-1', title: '会话一', cwd: 'C:\\a b', presetId: null },
      { id: 's-2', title: '', cwd: '', presetId: null },
      { id: 's-3', title: '带预设', cwd: 'C:\\proj', presetId: 'p-1' },
    ],
    projects: [{ key: T.pathKey('C:\\a b'), cwd: 'C:\\a b' }],
    presets: [{ id: 'p-1', name: '默认', description: '' }],
  }
  assert.deepEqual(T.previewQuery('', store, meta), {})
  assert.deepEqual(T.previewQuery('session:s 1', store, meta), { sessionId: 's 1' })
  // Remote 查询保留原始字符串，省略未提供的字段。
  assert.deepEqual(T.previewQuery('session:s-1', store, meta), { sessionId: 's-1', cwd: 'C:\\a b' })
  assert.deepEqual(T.previewQuery('session:s-2', store, meta), { sessionId: 's-2' })
  assert.deepEqual(T.previewQuery('session:s-3', store, meta), { sessionId: 's-3', cwd: 'C:\\proj', presetId: 'p-1' })
  assert.deepEqual(T.previewQuery('preset:p/1', store, meta), { presetId: 'p/1' })
  assert.deepEqual(T.previewQuery('project:' + T.pathKey('C:\\a b'), store, meta), { cwd: 'C:\\a b' })
  assert.deepEqual(T.previewQuery('project:' + T.pathKey('D:\\OnlyStored\\Proj'), store, meta), { cwd: 'D:\\OnlyStored\\Proj' })
  assert.deepEqual(T.previewQuery('project:unknown-key', store, meta), { cwd: 'unknown-key' })
  assert.deepEqual(T.previewQuery('bogus', store, meta), {})

  const options = T.previewOptions(store, meta)
  assert.deepEqual(options.sessions.map((o) => o.value), ['session:s-1', 'session:s-2', 'session:s-3'])
  assert.equal(options.sessions[0].label, '会话一')
  assert.equal(options.sessions[1].label, 's-2')
  assert.ok(options.projects.some((o) => o.label === 'D:\\OnlyStored\\Proj'), 'store 里已保存的项目也要出现在候选里')
  assert.deepEqual(options.presets, [{ value: 'preset:p-1', label: '默认 (p-1)' }])
  // store.presets 里 meta 没列出的预设也要有，名字退回 id
  store.presets['p-gone-meta'] = { modeId: 'mode-lite' }
  const more = T.previewOptions(store, meta)
  assert.deepEqual(more.presets.find((o) => o.value === 'preset:p-gone-meta'), { value: 'preset:p-gone-meta', label: 'p-gone-meta' })

  assert.equal(T.targetAvailable('', options), true)
  assert.equal(T.targetAvailable('session:s-1', options), true)
  assert.equal(T.targetAvailable('session:nope', options), false)
  assert.equal(T.targetAvailable('preset:p-1', options), true)
  assert.equal(T.targetAvailable('preset:nope', options), false)

  const rows = T.presetRows({ presets: { 'p-2': { modeId: 'mode-lite' }, 'p-1': { modeId: 'mode-work' } } }, { presets: [{ id: 'p-1', name: 'Alpha', description: '说明' }] })
  assert.deepEqual(rows, [
    { id: 'p-1', name: 'Alpha', description: '说明' },
    { id: 'p-2', name: 'p-2', description: '' },
  ])

  assert.equal(T.sourceLabel(t, 'global'), '全局层')
  assert.equal(T.sourceLabel(t, 'project'), '项目层')
  assert.equal(T.sourceLabel(t, 'session'), '会话层')
  assert.equal(T.sourceLabel(t, 'preset'), '预设绑定')
  assert.equal(T.sourceLabel(t, 'mode'), '模式层')
  assert.equal(T.sourceLabel(t, 'weird'), '无')
})

test('RemoteResult：解包 value，保留原错误与业务详情，拒绝无效封套', () => {
  assert.deepEqual(T.unwrapRemote({ ok: true, value: { x: 1 } }), { x: 1 })
  const error = Object.assign(new Error('参数不对。'), { code: 'persona-composer/invalid-operation', details: { status: 400 } })
  assert.throws(() => T.unwrapRemote({ ok: false, error }), (err) => err === error)
  assert.throws(() => T.unwrapRemote(null), /Invalid Persona Composer Remote response/)
  assert.throws(() => T.unwrapRemote({ ok: false }), /Invalid Persona Composer Remote response/)
})

test('浏览器 Remote 描述符与宿主一致，仅开放三个普通调用', () => {
  assert.equal(T.remoteContribution.package, TYPERT.package)
  const wireProjection = JSON.parse(JSON.stringify(TYPERT.invocations))
  assert.deepEqual(JSON.parse(JSON.stringify(T.remoteContribution.descriptors)), wireProjection)
  assert.deepEqual(wireProjection.map(({ method, mode }) => [method, mode]), [
    ['getState', undefined], ['preview', undefined], ['action', undefined],
  ])
  const [state, preview, action] = T.remoteContribution.descriptors
  for (const descriptor of T.remoteContribution.descriptors) {
    assert.equal(typeof descriptor.parameters[0].codec.create().parse, 'function')
    assert.equal(typeof descriptor.result.create().parse, 'function')
  }
  assert.throws(() => state.parameters[0].codec.create().parse({ cwd: 1 }), TypeError)
  assert.throws(() => action.parameters[0].codec.create().parse([]), TypeError)
  assert.deepEqual(state.result.decode({ store: {}, meta: {} }), { store: {}, meta: {} })
  assert.throws(() => preview.result.decode({ text: '' }), TypeError)
})

test('reminderSaved / reminderDraftOf / parseReminderDraft：默认回落、内容归一化、百分比换算与整数边界', () => {
  const defaultContent = { blocks: [], clausesOn: [] }
  assert.deepEqual(T.REMINDER_DEFAULTS, {
    enabled: false, every: 8, pressure: 0.6, onRepeat: false, onError: false, softHint: false,
    content: defaultContent,
  })
  assert.deepEqual(T.reminderSaved(undefined), T.REMINDER_DEFAULTS)
  assert.deepEqual(T.reminderSaved('bad'), T.REMINDER_DEFAULTS)
  // 默认守则（reminderDefaultContent）每次现造：空启用列表 = 全关，且不是共享常量。
  assert.deepEqual(T.reminderSaved(undefined).content, { blocks: [], clausesOn: [] })
  const freshContent = T.reminderSaved(undefined).content
  freshContent.blocks.push('conduct')
  assert.deepEqual(T.reminderSaved(undefined).content, { blocks: [], clausesOn: [] })
  // 内容归一化：字符串去重保序，非字符串丢弃；旧字段 clausesOff 不再生效。
  assert.deepEqual(T.reminderContentOf(undefined), { blocks: [], clausesOn: [] })
  assert.deepEqual(T.reminderContentOf({ blocks: ['conduct', 'conduct', 42, null], clausesOn: ['cl-a', 'cl-a', 7] }),
    { blocks: ['conduct'], clausesOn: ['cl-a'] })
  assert.deepEqual(T.reminderContentOf({ blocks: ['conduct'], clausesOff: ['cl-a'] }), { blocks: ['conduct'], clausesOn: [] })
  // 越界/非整数的字段逐个回落默认值，合法字段原样保留
  assert.deepEqual(T.reminderSaved({ enabled: true, every: 0, pressure: 0.35, onRepeat: true, onError: false }),
    { enabled: true, every: 8, pressure: 0.35, onRepeat: true, onError: false, softHint: false, content: defaultContent })
  // 旧数据没有 content：回落默认守则；显式 content 会归一化数组。
  assert.deepEqual(T.reminderSaved({ enabled: true }).content, defaultContent)
  assert.deepEqual(T.reminderSaved({ content: { blocks: ['identity', 'identity', 42], clausesOn: ['cl-a', 'cl-a'] } }).content, {
    blocks: ['identity'],
    clausesOn: ['cl-a'],
  })
  assert.deepEqual(T.reminderSaved({ content: { blocks: [] } }).content, { blocks: [], clausesOn: [] })
  // onRepeat/onError 默认关：缺失或脏值一律回 false，只有显式 true 才为真
  assert.equal(T.reminderSaved({}).onRepeat, false)
  assert.equal(T.reminderSaved({}).onError, false)
  assert.equal(T.reminderSaved({ onRepeat: true, onError: true }).onRepeat, true)
  assert.equal(T.reminderSaved({ onRepeat: 'true' }).onRepeat, false)
  assert.equal(T.reminderSaved({ onError: 1 }).onError, false)
  // softHint 默认关：只有显式 true 才为真，缺失或脏值一律回 false
  assert.equal(T.reminderSaved({ softHint: true }).softHint, true)
  assert.equal(T.reminderSaved({ softHint: 'true' }).softHint, false)
  assert.equal(T.reminderSaved({ softHint: 1 }).softHint, false)
  assert.equal(T.reminderSaved({ softHint: false }).softHint, false)
  assert.equal(T.reminderSaved({ every: 5.5 }).every, 8)
  assert.equal(T.reminderSaved({ every: 201 }).every, 8)
  assert.equal(T.reminderSaved({ pressure: 0.29 }).pressure, 0.6)
  assert.equal(T.reminderSaved({ pressure: 0.91 }).pressure, 0.6)
  assert.equal(T.reminderSaved({ pressure: 0.3 }).pressure, 0.3)
  assert.equal(T.reminderSaved({ pressure: 0.9 }).pressure, 0.9)
  // 草稿：阈值转成整数百分比字符串；0.35 这类两位小数不因浮点误差掉一格
  assert.deepEqual(T.reminderDraftOf({ enabled: false, every: 12, pressure: 0.35, onRepeat: false, onError: true, softHint: true }),
    { enabled: false, every: '12', pressure: '35', onRepeat: false, onError: true, softHint: true, content: defaultContent })
  assert.deepEqual(T.reminderDraftOf({ enabled: true, content: { blocks: ['conduct', 'user'], clausesOn: ['cl-1'] } }), {
    enabled: true, every: '8', pressure: '60', onRepeat: false, onError: false, softHint: false,
    content: { blocks: ['conduct', 'user'], clausesOn: ['cl-1'] },
  })
  assert.deepEqual(T.reminderDraftOf(undefined), {
    enabled: false, every: '8', pressure: '60', onRepeat: false, onError: false, softHint: false,
    content: defaultContent,
  })
  // 解析成功：去掉首尾空白、前导零按整数处理，压力由百分比映射为小数，内容随草稿带上
  const ok = T.parseReminderDraft({
    enabled: true, every: ' 05 ', pressure: '90', onRepeat: false, onError: true, softHint: true,
    content: { blocks: ['conduct', 'identity'], clausesOn: ['cl-1', 'cl-1'] },
  })
  assert.deepEqual({ ok: ok.ok, invalid: ok.invalid, value: ok.value }, {
    ok: true, invalid: {},
    value: {
      enabled: true, every: 5, pressure: 0.9, onRepeat: false, onError: true, softHint: true,
      content: { blocks: ['conduct', 'identity'], clausesOn: ['cl-1'] },
    },
  })
  assert.equal(ok.value.pressure * 100, 90)
  for (const bad of ['', ' ', '0', '201', '8.5', 'abc', '-5', '1e1', 'Infinity']) {
    const parsed = T.parseReminderDraft({ every: bad, pressure: '60' })
    assert.equal(parsed.ok, false, 'every=' + JSON.stringify(bad))
    assert.deepEqual(parsed.invalid, { every: true }, 'every=' + JSON.stringify(bad))
  }
  for (const bad of ['', ' ', '29', '91', '60.5', '1e2', '-30']) {
    const parsed = T.parseReminderDraft({ every: '8', pressure: bad })
    assert.equal(parsed.ok, false, 'pressure=' + JSON.stringify(bad))
    assert.deepEqual(parsed.invalid, { pressure: true }, 'pressure=' + JSON.stringify(bad))
  }
  assert.deepEqual(T.parseReminderDraft({ enabled: false, every: 'x', pressure: 'y', onRepeat: false, onError: false }).invalid, { every: true, pressure: true })
  // enabled 缺失时默认关闭；softHint 缺失默认关闭；content 缺失为默认（不选板块、不勾条例）。
  // 回铃默认全关：onRepeat/onError 缺键也按关闭解析，只有显式 true 才算开。
  const empty = T.parseReminderDraft({})
  assert.deepEqual(empty.value, {
    enabled: false, every: NaN, pressure: NaN, onRepeat: false, onError: false, softHint: false,
    content: defaultContent,
  })
  // 草稿脏键比较包含 content 的启用列表
  assert.equal(T.reminderDraftKey(T.reminderDraftOf({ enabled: true })), T.reminderDraftKey(T.reminderDraftOf({ enabled: true })))
  assert.notEqual(
    T.reminderDraftKey(T.reminderDraftOf({ content: { blocks: ['conduct'], clausesOn: [] } })),
    T.reminderDraftKey(T.reminderDraftOf({ content: { blocks: ['identity'], clausesOn: [] } })),
  )
  assert.notEqual(
    T.reminderDraftKey(T.reminderDraftOf({ content: { blocks: ['conduct'], clausesOn: ['cl-1'] } })),
    T.reminderDraftKey(T.reminderDraftOf({ content: { blocks: ['conduct'], clausesOn: [] } })),
  )
})

test('客户端回铃作用域解析与宿主一致：稀疏覆盖、空层跳过与预览入参', () => {
  const base = createDefaultStore()
  // 全局层不写 onRepeat/onError：验证新默认值（都关）。
  base.reminder = { enabled: true, every: 8, pressure: 0.6, content: { blocks: ['conduct'], clausesOn: [] } }
  base.modes.find((mode) => mode.id === 'mode-work').reminder = { every: 5 }
  base.modes.find((mode) => mode.id === 'mode-lite').reminder = { enabled: false }
  base.projects['c:/proj'] = {
    cwd: 'C:\\Proj', modeId: 'mode-work', added: [], removed: [], clausesOn: [], merge: { project: false, global: false },
    reminder: { pressure: 0.9 },
  }
  base.sessions['s-1'] = {
    modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false },
    reminder: { content: { blocks: ['identity'], clausesOn: [] } },
  }
  const meta = { sessions: [{ id: 's-1', cwd: 'C:\\Proj', presetId: null }] }

  // global：只叠到全局，不受模式覆盖影响。
  const globalRes = T.reminderResolutionFor(base, { kind: 'global' }, meta)
  assert.equal(globalRes.source, 'global')
  assert.equal(globalRes.config.every, 8)
  assert.equal(globalRes.config.pressure, 0.6)
  assert.equal(globalRes.config.onRepeat, false, 'onRepeat 缺省为关')
  assert.equal(globalRes.config.onError, false, 'onError 缺省为关')
  assert.deepEqual(globalRes.config.content, { blocks: ['conduct'], clausesOn: [] })

  // mode：全局 + 指定模式覆盖。
  const modeRes = T.reminderResolutionFor(base, { kind: 'mode', modeId: 'mode-lite' }, meta)
  assert.equal(modeRes.source, 'mode')
  assert.equal(modeRes.config.enabled, false)
  assert.equal(modeRes.config.every, 8)

  // project：项目人格选 mode-work → 模式覆盖 every 5 + 项目覆盖 pressure 0.9。
  const projectRes = T.reminderResolutionFor(base, { kind: 'project', key: 'c:/proj', cwd: 'C:\\Proj' }, meta)
  assert.equal(projectRes.source, 'project')
  assert.equal(projectRes.config.every, 5)
  assert.equal(projectRes.config.pressure, 0.9)
  assert.equal(projectRes.config.enabled, true)

  // session：空人格会话层只带回铃覆盖；沿用项目模式并叠加项目/会话覆盖。
  const sessionRes = T.reminderResolutionFor(base, { kind: 'session', sessionId: 's-1' }, meta)
  assert.equal(sessionRes.source, 'session')
  assert.equal(sessionRes.config.every, 5)
  assert.equal(sessionRes.config.pressure, 0.9)
  assert.deepEqual(sessionRes.config.content, { blocks: ['identity'], clausesOn: [] })

  // 空层判定与宿主一致：clausesOn 非空即非空层（旧字段 clausesOff 不参与判定）。
  assert.equal(T.isEmptyScopeValue({ modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }), true)
  assert.equal(T.isEmptyScopeValue({ modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: true } }), false)
  assert.equal(T.isEmptyScopeValue({ modeId: null, added: [], removed: [], clausesOn: ['cl-1'], merge: { project: false, global: false } }), false)
  assert.equal(T.isEmptyScopeValue({ modeId: null, added: [], removed: [], clausesOff: ['cl-1'], merge: { project: false, global: false } }), true)

  // 预览请求体携带 target/session/cwd/preset 与草稿。
  const body = T.reminderPreviewBody({ kind: 'session', sessionId: 's-1' }, { enabled: true }, meta)
  assert.deepEqual(body.target, { kind: 'session', sessionId: 's-1' })
  assert.equal(body.session, 's-1')
  assert.equal(body.cwd, 'C:\\Proj')
  assert.deepEqual(body.draft, { enabled: true })
  const projectBody = T.reminderPreviewBody({ kind: 'project', key: 'c:/proj', cwd: 'C:\\Proj' }, { enabled: false }, meta)
  assert.deepEqual(projectBody.target, { kind: 'project', cwd: 'C:\\Proj', key: 'c:/proj' })
  assert.equal(projectBody.cwd, 'C:\\Proj')
  const modeBody = T.reminderPreviewBody({ kind: 'mode', modeId: 'mode-work' }, { enabled: true }, meta)
  assert.deepEqual(modeBody.target, { kind: 'mode', modeId: 'mode-work' })
  assert.equal(modeBody.modeId, 'mode-work')
  const globalBody = T.reminderPreviewBody({ kind: 'global' }, { enabled: true }, meta)
  assert.deepEqual(globalBody.target, { kind: 'global' })
})

// ────────────────────────────────────────────────────────────────────────────
// apply(ctx)：样式注入、locale 注册与清理、settings.section 插槽
// ────────────────────────────────────────────────────────────────────────────

test('apply(ctx) 注入样式和 locale，注册 settings.section=persona-composer，并在销毁时清理', async () => {
  const created = []
  const removed = []
  const appended = []
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement(tag) {
      const el = { tag, attrs: {}, textContent: '', style: {}, setAttribute(k, v) { this.attrs[k] = v }, remove() { removed.push(el) } }
      created.push(el)
      return el
    },
    head: { appendChild(el) { appended.push(el) } },
  }
  try {
    const cleanups = []
    const slotsRegistered = []
    let localeRegistered = null
    let localeUnregistered = false
    let remoteMounted = false
    const api = {}
    const ctx = {
      remote: { async $mount(contribution) {
        assert.equal(contribution, T.remoteContribution)
        remoteMounted = true
      } },
      get(key) {
        assert.equal(key, 'remote:personaComposer')
        assert.equal(remoteMounted, true)
        return api
      },
      effect(fn, label) {
        const dispose = fn()
        cleanups.push({ label, dispose })
        return () => {}
      },
      locale: {
        register(ns, dict) {
          localeRegistered = { ns, dict }
          return () => { localeUnregistered = true }
        },
        bind(ns) {
          assert.equal(ns, 'persona-composer')
          return (key) => (key === 'nav' ? '人格编排（locale）' : undefined)
        },
      },
      slots: {
        inject(name, fn) {
          assert.equal(name, 'settings.section')
          fn()
        },
        register(meta, factory) {
          slotsRegistered.push({ meta, factory })
          return () => {}
        },
      },
    }
    await mod.apply(ctx)

    // 样式
    assert.equal(created.length, 1)
    assert.equal(created[0].tag, 'style')
    assert.equal(created[0].attrs['data-plugin'], 'dsh-persona-composer')
    assert.equal(created[0].textContent, T.CSS)
    assert.equal(appended.length, 1)
    assert.ok(T.CSS.includes('.pc-root'), '样式应包含 .pc-root')
    // locale
    assert.equal(localeRegistered.ns, 'persona-composer')
    assert.equal(localeRegistered.dict.zh, T.DICT.zh)
    assert.equal(localeRegistered.dict.en, T.DICT.en)
    // 插槽
    assert.equal(slotsRegistered.length, 1)
    assert.deepEqual({ ...slotsRegistered[0].meta, label: slotsRegistered[0].meta.label() }, { name: 'settings.section', id: 'persona-composer', order: 47, label: '人格编排（locale）', locale: 'persona-composer' })
    // 工厂不立即渲染界面，只返回一个 React 元素（真正的刷新发生在进入设置页时）
    const element = slotsRegistered[0].factory()
    assert.ok(React.isValidElement(element))
    assert.equal(element.props.children.props.api, api)

    // 清理：样式移除、locale 注销；没有 locale.register 的宿主也不报错
    for (const item of cleanups) item.dispose()
    assert.deepEqual(removed, [created[0]])
    assert.equal(localeUnregistered, true)
    assert.equal(created[0].textContent, T.CSS)
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('apply(ctx) 在没有 locale 服务时仍注册插槽，label 退回内置中文', async () => {
  const created = []
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement(tag) { const el = { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v }, remove() {} }; created.push(el); return el },
    head: { appendChild() {} },
  }
  try {
    let registered = null
    const ctx = {
      remote: { async $mount() {} }, get: () => ({}),
      effect(fn) { fn(); return () => {} },
      slots: { inject(name, fn) { fn() }, register(meta, factory) { registered = { meta, factory }; return () => {} } },
    }
    await mod.apply(ctx)
    assert.equal(registered.meta.id, 'persona-composer')
    assert.equal(registered.meta.label(), '人格编排')
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('reminderSaved / reminderDraftOf / parseReminderDraft 支持六类触发规则与每规则内容', () => {
  const rules = {
    every: { enabled: false, every: 7, content: { blocks: ['conduct'], clausesOn: [] } },
    pressure: { enabled: true, pressure: 0.55, content: { blocks: [], clausesOn: [] } },
    loops: { enabled: true, rounds: 6, content: { blocks: ['identity'], clausesOn: [] } },
    repeat: { enabled: false },
    error: { enabled: true },
    mixed: { enabled: true, conditions: { every: true, loops: true }, every: 6, pressure: 0.6, rounds: 4, content: { blocks: ['conduct'], clausesOn: [] } },
  }
  const saved = T.reminderSaved({ enabled: true, rules })
  assert.equal(saved.enabled, true)
  assert.equal(saved.every, 7, '旧字段 every 镜像 every 规则阈值')
  assert.equal(saved.pressure, 0.55)
  assert.equal(saved.onRepeat, false)
  assert.equal(saved.onError, true)
  assert.deepEqual(saved.content, { blocks: ['conduct'], clausesOn: [] })
  assert.deepEqual(Object.keys(saved.rules), ['every', 'pressure', 'loops', 'repeat', 'error', 'mixed'])
  assert.equal(saved.rules.every.enabled, false)
  assert.equal(saved.rules.loops.rounds, 6)
  assert.deepEqual(saved.rules.loops.content, { blocks: ['identity'], clausesOn: [] })
  assert.deepEqual(saved.rules.mixed.conditions, { every: true, pressure: false, loops: true, repeat: false, error: false })
  // 规则没写内容的回落到全局守则（空启用列表）。
  assert.deepEqual(saved.rules.repeat.content, { blocks: [], clausesOn: [] })
  assert.deepEqual(saved.rules.error.content, { blocks: [], clausesOn: [] })
  // 旧格式输入不凭空多出 rules 键。
  assert.equal(Object.hasOwn(T.reminderSaved({ enabled: true }), 'rules'), false)

  const draft = T.reminderDraftOf({ enabled: true, rules })
  assert.equal(draft.every, '7')
  assert.equal(draft.pressure, '55')
  assert.equal(draft.rules.every.every, '7')
  assert.equal(draft.rules.pressure.pressure, '55')
  assert.equal(draft.rules.loops.rounds, '6')
  assert.equal(draft.rules.loops.enabled, true)

  const parsed = T.parseReminderDraft(draft)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value.rules, saved.rules)
  assert.equal(parsed.value.rules.pressure.pressure, 0.55)
  assert.equal(parsed.value.rules.mixed.pressure, 0.6)
  assert.equal(parsed.value.every, 7)
  assert.equal(parsed.value.onRepeat, false)
  assert.deepEqual(parsed.value.content, { blocks: ['conduct'], clausesOn: [] })

  // 轮数越界与非整数被拦截。
  const badRounds = JSON.parse(JSON.stringify(draft))
  badRounds.rules.loops.rounds = '1'
  const badRoundsParsed = T.parseReminderDraft(badRounds)
  assert.equal(badRoundsParsed.ok, false)
  assert.equal(badRoundsParsed.invalid.rules, true)
  // 混合规则启用但一个条件都没勾：拦截。
  const badMixed = JSON.parse(JSON.stringify(draft))
  badMixed.rules.mixed.conditions = { every: false, pressure: false, loops: false, repeat: false, error: false }
  const badMixedParsed = T.parseReminderDraft(badMixed)
  assert.equal(badMixedParsed.ok, false)
  assert.equal(badMixedParsed.invalid.mixedConditions, true)
  assert.equal(badMixedParsed.invalid.rules, true)
  // 草稿脏键能把规则改动区分为有改动。
  assert.notEqual(T.reminderDraftKey(draft), T.reminderDraftKey(badRounds))
})

test('客户端回铃 scope 解析支持规则稀疏覆盖', () => {
  const base = createDefaultStore()
  base.reminder = T.reminderSaved({
    enabled: true,
    rules: {
      every: { enabled: true, every: 8, content: { blocks: ['conduct'], clausesOn: [] } },
      pressure: { enabled: true, pressure: 0.6, content: { blocks: ['conduct'], clausesOn: [] } },
      loops: { enabled: false, rounds: 3, content: { blocks: ['conduct'], clausesOn: [] } },
      repeat: { enabled: true, content: { blocks: ['conduct'], clausesOn: [] } },
      error: { enabled: true, content: { blocks: ['conduct'], clausesOn: [] } },
      mixed: { enabled: false, conditions: { every: false, pressure: false, loops: false, repeat: false, error: false }, every: 8, pressure: 0.6, rounds: 3, content: { blocks: ['conduct'], clausesOn: [] } },
    },
  })
  base.modes.find((mode) => mode.id === 'mode-work').reminder = {
    rules: { loops: { enabled: true, rounds: 5 }, mixed: { conditions: { pressure: true } } },
  }
  const res = T.reminderResolutionFor(base, { kind: 'mode', modeId: 'mode-work' }, {})
  assert.equal(res.source, 'mode')
  assert.equal(res.config.rules.loops.enabled, true)
  assert.equal(res.config.rules.loops.rounds, 5)
  assert.equal(res.config.rules.every.every, 8, '未覆盖字段沿用上层')
  assert.deepEqual(res.config.rules.mixed.conditions, { every: false, pressure: true, loops: false, repeat: false, error: false })
  assert.equal(res.config.every, 8)
})

// ────────────────────────────────────────────────────────────────────────────
// saveTextFile：浏览器端 Markdown 下载（Blob + 临时 <a download>）
// ────────────────────────────────────────────────────────────────────────────

test('saveTextFile 用 Blob 创建 .md 下载并异步 revoke；缺少 DOM 或触发失败时返回 false', async (t) => {
  const priorDocument = globalThis.document
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  t.after(() => {
    if (priorDocument === undefined) delete globalThis.document
    else globalThis.document = priorDocument
    URL.createObjectURL = origCreate
    URL.revokeObjectURL = origRevoke
  })

  // 1) 正常路径
  const blobs = []
  const anchors = []
  const appended = []
  const revoked = []
  URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:md-1' }
  URL.revokeObjectURL = (url) => { revoked.push(url) }
  globalThis.document = {
    createElement(tag) {
      const el = { tag, style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v } }
      if (tag === 'a') { el.clicked = false; el.click = () => { el.clicked = true }; el.remove = () => { el.removed = true } }
      return el
    },
    body: { appendChild(el) { appended.push(el) } },
  }
  const text = '# 人格设定\n\n## 个性\n\n- 第一行\n  第二行'
  assert.equal(T.saveTextFile(text, 'persona.md'), true)
  assert.equal(blobs.length, 1)
  assert.ok(blobs[0] instanceof Blob)
  assert.equal(blobs[0].type, 'text/markdown;charset=utf-8')
  assert.equal(await blobs[0].text(), text)
  assert.equal(appended.length, 1)
  const a = appended[0]
  assert.equal(a.tag, 'a')
  assert.equal(a.href, 'blob:md-1')
  assert.equal(a.download, 'persona.md')
  assert.equal(a.style.display, 'none')
  assert.equal(a.attrs.href, undefined, 'href 应作为属性赋值而非 setAttribute')
  assert.equal(a.clicked, true)
  assert.equal(a.removed, true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(revoked, ['blob:md-1'])

  // 2) 空文本也照常导出（是否禁用按钮由界面决定）
  assert.equal(T.saveTextFile('', 'empty.md'), true)
  assert.equal(await blobs[1].text(), '')

  // 3) 没有 document / Blob / URL.createObjectURL 时返回 false，不抛错
  delete globalThis.document
  assert.equal(T.saveTextFile(text, 'persona.md'), false)
  globalThis.document = { createElement() { throw new Error('boom') }, body: { appendChild() {} } }
  assert.equal(T.saveTextFile(text, 'persona.md'), false)
  // 4) 附加到 body 抛错时也返回 false
  globalThis.document = {
    createElement() { return { style: {}, setAttribute() {}, click() {}, remove() {} } },
    body: { appendChild() { throw new Error('detached') } },
  }
  assert.equal(T.saveTextFile(text, 'persona.md'), false)
})

test('readMarkdownFile / importReportCounts：Blob.text 优先、FileReader 回退、失败拒绝；报告计数缺省归零', async (t) => {
  // 1) 现代 File.text()
  assert.equal(await T.readMarkdownFile({ name: 'a.md', text: async () => '## 个性\n\n- 条例一' }), '## 个性\n\n- 条例一')
  // 2) 没有 .text() 时走 FileReader
  const prior = globalThis.FileReader
  t.after(() => { if (prior === undefined) delete globalThis.FileReader; else globalThis.FileReader = prior })
  class FakeReader {
    readAsText(file) { Promise.resolve().then(() => { this.result = '来自 FileReader：' + file.name; this.onload() }) }
  }
  globalThis.FileReader = FakeReader
  assert.equal(await T.readMarkdownFile({ name: 'b.md' }), '来自 FileReader：b.md')
  class FailingReader {
    readAsText() { Promise.resolve().then(() => { this.error = new Error('blob 已失效'); this.onerror() }) }
  }
  globalThis.FileReader = FailingReader
  await assert.rejects(() => T.readMarkdownFile({ name: 'c.md' }), /blob 已失效/)
  // 3) 两者都没有、文件为空：拒绝而不是抛同步错
  delete globalThis.FileReader
  await assert.rejects(() => T.readMarkdownFile(null), /no file/)
  await assert.rejects(() => T.readMarkdownFile({ name: 'd.md' }), /not supported/)
  // .text() 返回非字符串时收成字符串
  assert.equal(await T.readMarkdownFile({ text: async () => 42 }), '42')

  // 报告计数：只统计新建/更新/新增/跳过四类，宿主多给的字段（如 removedClauses）不进结果
  assert.deepEqual(T.importReportCounts({ createdBlocks: 2, updatedBlocks: 1, addedClauses: 5, skippedClauses: 3, removedClauses: 4 }),
    { created: 2, updated: 1, added: 5, skipped: 3 })
  assert.deepEqual(T.importReportCounts(undefined), { created: 0, updated: 0, added: 0, skipped: 0 })
  assert.deepEqual(T.importReportCounts({ createdBlocks: -1, updatedBlocks: 'x', addedClauses: NaN, skippedClauses: Infinity }),
    { created: 0, updated: 0, added: 0, skipped: 0 })
})

test('会话标签：短码取 id 尾部随机段（DSH 的 id 前缀高度雷同），并带上最后活跃时间', () => {
  // 短码：取末尾 8 位，前缀雷同的两条会话因此可区分。
  assert.equal(T.sessionShortId('session-8a248f50-9e3d-4a52-ac00-38dd7b2ca5f0'), '7b2ca5f0')
  assert.equal(T.sessionShortId('mnemon-task-v1-281de683-5849-4b41-b292-a019b8eeae94'), 'b8eeae94')
  assert.notEqual(
    T.sessionShortId('session-8a248f50-9e3d-4a52-ac00-38dd7b2ca5f0'),
    T.sessionShortId('session-3695f579-724e-4f8f-a1ed-f8260c2d9670'),
  )
  // 短 id 原样返回。
  assert.equal(T.sessionShortId('s-live'), 's-live')
  assert.equal(T.sessionShortId(''), '')

  // 时间：毫秒时间戳 → 本地 MM-DD HH:mm；缺失或非法值不显示。
  const at = new Date(2026, 11, 28, 17, 3).getTime()
  assert.equal(T.sessionTimeLabel(at), '12-28 17:03')
  assert.equal(T.sessionTimeLabel(0), '')
  assert.equal(T.sessionTimeLabel(undefined), '')
  assert.equal(T.sessionTimeLabel(NaN), '')
  assert.equal(T.sessionTimeLabel('2026-12-28'), '')

  // 完整标签：标题 · 目录名 · #短码 · 时间；运行中的额外标注。
  const base = { id: 'session-8a248f50-9e3d-4a52-ac00-38dd7b2ca5f0', title: '狐侦探事务所', cwd: 'C:\\work\\fox-clinic', updatedAt: at }
  assert.equal(T.sessionOptionLabel(t, base), '狐侦探事务所 · fox-clinic · #7b2ca5f0 · 12-28 17:03')
  assert.ok(T.sessionOptionLabel(t, Object.assign({}, base, { live: true })).endsWith(' · ' + t('compose.sessionLive')))
  // 无标题：回落到「未命名会话」；目录与标题相同时不重复。
  assert.ok(T.sessionOptionLabel(t, { id: 's-1', cwd: 'C:\\work\\PJ' }).startsWith(t('compose.sessionUntitled') + ' · PJ · #s-1'))
  assert.equal(T.sessionOptionLabel(t, { id: 's-2', title: 'PJ', cwd: 'C:\\work\\PJ' }), 'PJ · #s-2')
})
