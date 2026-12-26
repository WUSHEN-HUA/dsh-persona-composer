// 浏览器半侧（lib/client.js）测试：纯函数、真实 __ModuleLoader__ 注册、以及用
// react-test-renderer 驱动整套界面。界面发出的请求经 helpers/client-harness.js
// 桥接到真实宿主 handler，因此断言的是「界面 → 宿主 → 落盘」的完整链路。
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, zhT, startHost, installFetch, settle, interact, mount, textOf, allByText, oneByText, clickableByText, byLabel, allByLabel, byClass, press, change, check, h, React, TestRenderer, readStore } from './helpers/client-harness.js'
import { createDefaultStore, saveBlock, saveMode, saveScope, savePreset, setSoft, composePersona, SOFT_TEXT, MAX_PROMPT_CHARS } from '../lib/model.js'

const { mod, id: moduleId, requested } = await loadClient()
const T = mod.__test
const t = zhT(mod)

/** 一个带条例的默认库：让预览、标签页都有内容可看。只存自定义板块「角色卡」，内置六块保持空白。 */
function seededStore() {
  let store = createDefaultStore()
  store = saveBlock(store, { title: '角色卡', description: '自定义的角色设定', clauses: [
    { text: '回答前先复述对方的请求。' },
    { text: '涉及金额时同时给出计算过程。', enabled: false },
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
  assert.deepEqual(mod.inject, ['slots', 'locale'])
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

test('sanitizeScopeDraft 与宿主规则一致：丢弃不存在或冲突的引用', () => {
  const store = seededStore()
  const ids = store.blocks.map((b) => b.id)
  const soul = store.blocks.find((b) => b.id === 'soul')
  const card = store.blocks.find((b) => b.title === '角色卡')
  const memo = store.blocks.find((b) => b.title === '备忘')
  const clauseId = card.clauses[0].id
  const clean = T.sanitizeScopeDraft(store, {
    modeId: 'mode-work',
    added: [soul.id, memo.id, memo.id, 'ghost'],
    removed: [soul.id, 'ghost', soul.id],
    clausesOff: [clauseId, clauseId, '', 42],
    merge: { project: true, global: 'yes' },
  }, 'session')
  assert.deepEqual(clean, {
    modeId: 'mode-work',
    added: [memo.id],
    removed: [soul.id],
    // clausesOff 只做字符串去重（不校验存在与否，存在性由宿主 saveScope 把关）。
    clausesOff: [clauseId, ''],
    merge: { project: true, global: false },
  })
  // 不存在的模式 → null；此时没有「模式内板块」，removed 被裁光，added（合法板块）全部保留为可追加
  const noMode = T.sanitizeScopeDraft(store, { modeId: 'mode-deleted', added: [ids[0]], removed: [ids[0]] }, 'project')
  assert.deepEqual(noMode, { modeId: null, added: [ids[0]], removed: [], clausesOff: [], merge: { project: false, global: false } })
  // global 永远没有 merge
  const g = T.sanitizeScopeDraft(store, { modeId: 'mode-work', merge: { project: true, global: true } }, 'global')
  assert.deepEqual(g.merge, { project: false, global: false })
  // 规范形：global 不含 merge 字段
  assert.deepEqual(Object.keys(T.canonicalScope('global', g)), ['modeId', 'added', 'removed', 'clausesOff'])
  assert.deepEqual(Object.keys(T.canonicalScope('project', g)), ['modeId', 'added', 'removed', 'clausesOff', 'merge'])
  // draftFromScope 拷副本，不共享数组
  const src = { modeId: 'mode-work', added: [], removed: [], clausesOff: [], merge: { project: true, global: true } }
  const draft = T.draftFromScope(src)
  draft.added.push('x')
  assert.deepEqual(src.added, [])
  assert.deepEqual(draft.merge, { project: true, global: true })
})

test('previewQuery / previewOptions / targetAvailable / presetRows / sourceLabel', () => {
  const store = createDefaultStore()
  store.projects[T.pathKey('D:\\OnlyStored\\Proj')] = { cwd: 'D:\\OnlyStored\\Proj', modeId: null, added: [], removed: [], clausesOff: [], merge: { project: false, global: false } }
  const meta = {
    sessions: [{ id: 's-1', title: '会话一', cwd: 'C:\\a b', presetId: null }, { id: 's-2', title: '', cwd: '', presetId: null }],
    projects: [{ key: T.pathKey('C:\\a b'), cwd: 'C:\\a b' }],
    presets: [{ id: 'p-1', name: '默认', description: '' }],
  }
  assert.equal(T.previewQuery('', store, meta), '')
  assert.equal(T.previewQuery('session:s 1', store, meta), 'session=s%201')
  assert.equal(T.previewQuery('preset:p/1', store, meta), 'preset=p%2F1')
  assert.equal(T.previewQuery('project:' + T.pathKey('C:\\a b'), store, meta), 'cwd=C%3A%5Ca%20b')
  assert.equal(T.previewQuery('project:' + T.pathKey('D:\\OnlyStored\\Proj'), store, meta), 'cwd=D%3A%5COnlyStored%5CProj')
  assert.equal(T.previewQuery('project:unknown-key', store, meta), 'cwd=unknown-key')
  assert.equal(T.previewQuery('bogus', store, meta), '')

  // previewQueryBody：转成 importMarkdown 的 session/preset/cwd 字段
  assert.deepEqual(T.previewQueryBody(''), {})
  assert.deepEqual(T.previewQueryBody(undefined), {})
  assert.deepEqual(T.previewQueryBody('session=s%201'), { session: 's 1' })
  assert.deepEqual(T.previewQueryBody('cwd=C%3A%5Ca%20b'), { cwd: 'C:\\a b' })
  assert.deepEqual(T.previewQueryBody('preset=p%2F1&cwd='), { preset: 'p/1' })

  const options = T.previewOptions(store, meta)
  assert.deepEqual(options.sessions.map((o) => o.value), ['session:s-1', 'session:s-2'])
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
  assert.equal(T.sourceLabel(t, 'weird'), '无')
})

test('readJson：解包 {ok,data}、HTTP 错误带 status、坏 JSON 与空响应', async () => {
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body })
  assert.deepEqual(await T.parsePreviewJson(res(200, '{"ok":true,"data":{"x":1}}')), { x: 1 })
  // 空响应/坏 JSON 返回 null；{"ok":true} 无 data 字段时解包为 undefined（都不抛错）；非 200 则按 HTTP 状态报错
  assert.equal(await T.parsePreviewJson(res(200, '')), null)
  assert.equal(await T.parsePreviewJson(res(200, '<html>')), null)
  assert.equal(await T.parsePreviewJson(res(200, '{"ok":true}')), undefined)
  assert.equal(await T.parsePreviewJson(res(200, 'null')), null)
  await assert.rejects(() => T.parsePreviewJson(res(400, '{"ok":false,"error":"参数不对。"}')), (error) => error.message === '参数不对。' && error.status === 400)
  await assert.rejects(() => T.parsePreviewJson(res(502, 'bad gateway')), (error) => error.message === 'HTTP 502' && error.status === 502)
  // 200 但 ok:false 也要抛
  await assert.rejects(() => T.parsePreviewJson(res(200, '{"ok":false,"error":"操作失败。"}')), /操作失败。/)
  await assert.rejects(() => T.parsePreviewJson(res(200, '{"ok":false}')), /HTTP 200/)
})

test('reminderSaved / reminderDraftOf / parseReminderDraft：默认回落、百分比换算与整数边界', () => {
  assert.deepEqual(T.REMINDER_DEFAULTS, { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false })
  assert.deepEqual(T.reminderSaved(undefined), T.REMINDER_DEFAULTS)
  assert.deepEqual(T.reminderSaved('bad'), T.REMINDER_DEFAULTS)
  // 越界/非整数的字段逐个回落默认值，合法字段原样保留
  assert.deepEqual(T.reminderSaved({ enabled: false, every: 4, pressure: 0.35, onRepeat: true, onError: false }),
    { enabled: false, every: 8, pressure: 0.35, onRepeat: true, onError: false, softHint: false })
  // softHint 默认关：只有显式 true 才为真，缺失或脏值一律回 false
  assert.equal(T.reminderSaved({ softHint: true }).softHint, true)
  assert.equal(T.reminderSaved({ softHint: 'true' }).softHint, false)
  assert.equal(T.reminderSaved({ softHint: 1 }).softHint, false)
  assert.equal(T.reminderSaved({ softHint: false }).softHint, false)
  assert.equal(T.reminderSaved({ every: 5.5 }).every, 8)
  assert.equal(T.reminderSaved({ every: 13 }).every, 8)
  assert.equal(T.reminderSaved({ pressure: 0.29 }).pressure, 0.6)
  assert.equal(T.reminderSaved({ pressure: 0.91 }).pressure, 0.6)
  assert.equal(T.reminderSaved({ pressure: 0.3 }).pressure, 0.3)
  assert.equal(T.reminderSaved({ pressure: 0.9 }).pressure, 0.9)
  // 草稿：阈值转成整数百分比字符串；0.35 这类两位小数不因浮点误差掉一格
  assert.deepEqual(T.reminderDraftOf({ enabled: false, every: 12, pressure: 0.35, onRepeat: false, onError: true, softHint: true }),
    { enabled: false, every: '12', pressure: '35', onRepeat: false, onError: true, softHint: true })
  assert.deepEqual(T.reminderDraftOf(undefined), { enabled: true, every: '8', pressure: '60', onRepeat: true, onError: true, softHint: false })
  // 解析成功：去掉首尾空白、前导零按整数处理，压力由百分比映射为小数
  const ok = T.parseReminderDraft({ enabled: true, every: ' 05 ', pressure: '90', onRepeat: false, onError: true, softHint: true })
  assert.deepEqual({ ok: ok.ok, invalid: ok.invalid, value: ok.value }, {
    ok: true, invalid: {},
    value: { enabled: true, every: 5, pressure: 0.9, onRepeat: false, onError: true, softHint: true },
  })
  assert.equal(ok.value.pressure * 100, 90)
  for (const bad of ['', ' ', '4', '13', '8.5', 'abc', '-5', '1e1', 'Infinity']) {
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
  // enabled/onRepeat/onError 缺失时默认开启；softHint 缺失时默认关闭（只认显式 true）
  assert.deepEqual(T.parseReminderDraft({}).value, { enabled: true, every: NaN, pressure: NaN, onRepeat: true, onError: true, softHint: false })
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
    const ctx = {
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
    mod.apply(ctx)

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

test('apply(ctx) 在没有 locale 服务时仍注册插槽，label 退回内置中文', () => {
  const created = []
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement(tag) { const el = { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v }, remove() {} }; created.push(el); return el },
    head: { appendChild() {} },
  }
  try {
    let registered = null
    const ctx = {
      effect(fn) { fn(); return () => {} },
      slots: { inject(name, fn) { fn() }, register(meta, factory) { registered = { meta, factory }; return () => {} } },
    }
    mod.apply(ctx)
    assert.equal(registered.meta.id, 'persona-composer')
    assert.equal(registered.meta.label(), '人格编排')
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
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

  // 报告计数：正常、缺字段、负值与非数字
  assert.deepEqual(T.importReportCounts({ createdBlocks: 2, updatedBlocks: 1, addedClauses: 5, skippedClauses: 3, removedClauses: 4 }),
    { created: 2, updated: 1, added: 5, skipped: 3, removed: 4 })
  assert.deepEqual(T.importReportCounts(undefined), { created: 0, updated: 0, added: 0, skipped: 0, removed: 0 })
  assert.deepEqual(T.importReportCounts({ createdBlocks: -1, updatedBlocks: 'x', addedClauses: NaN, skippedClauses: Infinity }),
    { created: 0, updated: 0, added: 0, skipped: 0, removed: 0 })
})
