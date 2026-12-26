// 界面交互测试：用 react-test-renderer 渲染真实的 lib/client.js，并把 window.fetch
// 桥接到真实宿主的 HTTP handler 上。每个用例断言的是「点了哪 → 发了什么请求 →
// 落盘的 store 变成什么 → 界面刷新成什么」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  loadClient, zhT, startHost, installFetch, settle, interact, mount, textOf,
  oneByText, allByLabel, press, change, check, h, React,
} from './helpers/client-harness.js'
import { createDefaultStore, saveBlock, saveScope, SOFT_TEXT } from '../lib/model.js'

const { mod } = await loadClient()
const T = mod.__test
const t = zhT(mod)
const API = '/api/persona-composer'

// ── 小工具 ──────────────────────────────────────────────────────────────────

function cls(node) {
  return typeof node.props.className === 'string' ? node.props.className.split(/\s+/) : []
}

/** 可见面板（每个 tab 一个，隐藏的也在树里，必须限定范围查）。 */
function panel(root, id) {
  const found = root.findAll((n) => n.type === 'div' && n.props.id === 'pc-panel-' + id)
  assert.equal(found.length, 1, '找不到面板 ' + id)
  return found[0]
}

function oneButton(scope, text) {
  return oneByText(scope, text, 'button')
}

function buttons(scope, text) {
  return scope.findAll((n) => n.type === 'button' && textOf(n) === text)
}

function labels(scope, label) {
  return scope.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === label)
}

function oneLabel(scope, label) {
  const found = labels(scope, label)
  assert.equal(found.length, 1, '期望恰好一个 aria-label 为「' + label + '」的元素，实际 ' + found.length + ' 个')
  return found[0]
}

function stateNode(scope) {
  const found = scope.findAll((n) => n.type === 'span' && n.props.role === 'status' && cls(n).includes('pc-state'))
  assert.equal(found.length, 1)
  return found[0]
}

function notice(root, kind) {
  return root.findAll((n) => n.type === 'div' && cls(n).includes('pc-box') && cls(n).includes(kind))
}

/** 编排页里标题为 title 的板块行（div.pc-block）。 */
function composeRow(scope, title) {
  const rows = scope.findAll((n) => n.type === 'div' && cls(n).includes('pc-block'))
  const found = rows.filter((row) => {
    const titles = row.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))
    return titles.length === 1 && textOf(titles[0]) === title
  })
  assert.equal(found.length, 1, '板块行「' + title + '」数量 ' + found.length)
  return found[0]
}

/** 带文字说明的 label.pc-check 里的 checkbox（合并开关等）。 */
function checkboxByText(scope, text) {
  const found = scope.findAll((n) => n.type === 'label' && cls(n).includes('pc-check') && textOf(n).trim() === text)
  assert.equal(found.length, 1, '复选框「' + text + '」数量 ' + found.length)
  const inputs = found[0].findAll((n) => n.type === 'input' && n.props.type === 'checkbox')
  assert.equal(inputs.length, 1)
  return inputs[0]
}

function modeRows(scope) {
  return scope.findAll((n) => n.type === 'div' && cls(n).includes('pc-blockrow'))
}

function modeRow(scope, title) {
  const found = modeRows(scope).filter((row) => {
    const titles = row.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))
    return titles.length === 1 && textOf(titles[0]) === title
  })
  assert.equal(found.length, 1, '模式页板块行「' + title + '」数量 ' + found.length)
  return found[0]
}

function includedRows(scope) {
  return modeRows(scope).filter((row) => row.findAll((b) => b.type === 'button' && textOf(b) === t('modes.remove')).length > 0)
}

function includedTitles(scope) {
  return includedRows(scope).map((row) => textOf(row.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))[0]))
}

function disk(host) {
  return JSON.parse(readFileSync(host.statePath, 'utf8'))
}

function posts(host) {
  return host.requests.filter((r) => r.method === 'POST').map((r) => r.body)
}

async function openApp(ctx, host) {
  installFetch(ctx, host.fetch)
  return mount(ctx, h(T.App, { t }))
}

async function openTab(root, id) {
  const tab = root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.props.id === 'pc-tab-' + id)
  assert.equal(tab.length, 1, '找不到标签页 ' + id)
  await press(tab[0])
  return panel(root, id)
}

/** 两个自定义板块（角色卡 / 备忘），内置板块保持空。 */
function seededStore() {
  let store = createDefaultStore()
  store = saveBlock(store, {
    title: '角色卡', description: '自定义的角色设定',
    clauses: [
      { text: '回答前先复述对方的请求。' },
      { text: '涉及金额时同时给出计算过程。', enabled: false },
    ],
  }).store
  store = saveBlock(store, { title: '备忘', clauses: [{ text: '不确定时先说明不确定。' }] }).store
  return store
}

/** 让「个性」内置板块带一条条例，并从预设绑定到 mode-lite；用来验证预览。 */
function previewStore() {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '回答前先复述对方的请求。' }] }).store
  store.presets['p-alpha'] = { modeId: 'mode-lite' }
  return store
}

// ── 壳与加载 ────────────────────────────────────────────────────────────────

test('App 首次加载：GET /state，标题与六个标签页，默认只激活编排页，不请求预览', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  assert.equal(host.requests.length, 1)
  assert.deepEqual({ method: host.requests[0].method, url: host.requests[0].url }, { method: 'GET', url: API + '/state' })
  oneByText(root, t('title'), 'h1')
  const tabs = root.findAll((n) => n.type === 'button' && n.props.role === 'tab')
  assert.deepEqual(tabs.map((x) => textOf(x)), ['编排', '板块', '模式', '预设', '回铃', '预览'])
  assert.deepEqual(tabs.map((x) => x.props['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false'])
  for (const id of ['compose', 'blocks', 'modes', 'presets', 'reminder', 'preview']) {
    const p = panel(root, id)
    assert.equal(p.props.hidden, id !== 'compose', id + ' 的 hidden')
    assert.equal(p.props['aria-labelledby'], 'pc-tab-' + id)
    assert.equal(tabs.find((x) => x.props.id === 'pc-tab-' + id).props['aria-controls'], 'pc-panel-' + id)
  }
  const p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('clean'))
  assert.equal(oneButton(p, t('compose.save')).props.disabled, true)
  assert.equal(host.requests.some((r) => r.url.includes('/preview')), false)
  assert.equal(notice(root, 'ok').length + notice(root, 'err').length, 0)
})

test('读取失败时显示错误与重试；重试成功后恢复界面', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  let fail = true
  installFetch(ctx, (url, init) => {
    if (fail) return Promise.reject(new Error('网络断了'))
    return host.fetch(url, init)
  })
  const renderer = await mount(ctx, h(T.App, { t }))
  const root = renderer.root
  const alert = root.findAll((n) => n.type === 'div' && n.props.role === 'alert')
  assert.equal(alert.length, 1)
  assert.ok(textOf(alert[0]).includes(t('loadError') + '网络断了'))
  assert.equal(root.findAll((n) => n.type === 'button' && n.props.role === 'tab').length, 0)

  fail = false
  await press(oneButton(root, t('retry')))
  assert.equal(root.findAll((n) => n.type === 'div' && n.props.role === 'alert').length, 0)
  oneByText(root, t('title'), 'h1')
  assert.equal(root.findAll((n) => n.type === 'button' && n.props.role === 'tab').length, 6)
  assert.equal(host.requests.length, 1)
})

// ── 编排页 ──────────────────────────────────────────────────────────────────

test('编排·全局层：排除板块、追加板块、关闭条例 → 保存 saveScope 并落盘，状态回到干净', async (ctx) => {
  const store0 = seededStore()
  const card = store0.blocks.find((b) => b.title === '角色卡')
  const host = startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  let p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, 'mode-work')

  // 排除模式内的「个性」
  await check(oneLabel(panel(root, 'compose'), '个性'), false)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, '个性').props.checked, false)
  oneByText(composeRow(p, '个性'), t('compose.excludedBadge'), 'span')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(textOf(stateNode(p)), t('dirty'))
  assert.equal(oneButton(p, t('compose.save')).props.disabled, false)

  // 追加自定义板块「角色卡」
  await check(oneLabel(p, '角色卡'), true)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, '角色卡').props.checked, true)
  oneByText(composeRow(p, '角色卡'), t('compose.addedBadge'), 'span')

  // 展开它的两条条例：第二条在模板里停用，不可勾选；第一条可以在本层关掉
  await press(oneButton(composeRow(p, '角色卡'), t('compose.expand', { n: 2 })))
  p = panel(root, 'compose')
  const first = oneLabel(p, card.clauses[0].text)
  const second = oneLabel(p, card.clauses[1].text)
  assert.equal(first.props.checked, true)
  assert.equal(first.props.disabled, false)
  assert.equal(second.props.checked, false)
  assert.equal(second.props.disabled, true)
  oneByText(composeRow(p, '角色卡'), t('compose.templateOff'), 'span')
  assert.equal(buttons(composeRow(p, '角色卡'), t('compose.collapse', { n: 2 })).length, 1)

  await check(oneLabel(p, card.clauses[0].text), false)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, card.clauses[0].text).props.checked, false)
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  // 保存
  await press(oneButton(panel(root, 'compose'), t('compose.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', added: [card.id], removed: ['personality'], clausesOff: [card.clauses[0].id] },
  }])
  assert.deepEqual(disk(host).global, {
    modeId: 'mode-work', added: [card.id], removed: ['personality'], clausesOff: [card.clauses[0].id],
  })
  const ok = notice(root, 'ok')
  assert.equal(ok.length, 1)
  assert.ok(textOf(ok[0]).includes(t('compose.saved')))
  const postIndex = host.requests.findIndex((r) => r.method === 'POST')
  assert.ok(host.requests.slice(postIndex + 1).some((r) => r.method === 'GET' && r.url === API + '/state'), '保存后应重新拉取 state')
  p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('clean'))
  assert.equal(oneButton(p, t('compose.save')).props.disabled, true)
  // 草稿保留已保存的选择
  assert.equal(oneLabel(p, '个性').props.checked, false)
  assert.equal(oneLabel(p, '角色卡').props.checked, true)

  // 关闭提示条
  await press(oneButton(root, t('dismiss')))
  assert.equal(notice(root, 'ok').length, 0)
})

test('编排·项目层：选择项目、切模式、叠加全局层、保存、按全局层填写、二次确认清空', async (ctx) => {
  const key = T.pathKey('C:\\work\\proj')
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  await press(oneButton(panel(root, 'compose'), t('scope.project')))
  let p = panel(root, 'compose')
  oneByText(p, t('compose.projectNeeded'), 'p')
  assert.equal(labels(p, t('compose.mode')).length, 0)

  await change(oneLabel(p, t('scope.project')), key)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, '__none__')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneButton(p, t('compose.save')).props.disabled, true)

  await change(oneLabel(p, t('compose.mode')), 'mode-lite')
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, 'mode-lite')
  // 项目层没有「叠加项目层」，只有「叠加全局层」
  assert.equal(labels(p, t('compose.mergeProject')).length, 0)
  assert.equal(checkboxByText(p, t('compose.mergeGlobal')).props.checked, false)
  await check(checkboxByText(p, t('compose.mergeGlobal')), true)
  p = panel(root, 'compose')
  assert.equal(checkboxByText(p, t('compose.mergeGlobal')).props.checked, true)
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  await press(oneButton(p, t('compose.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveScope',
    target: { kind: 'project', key, cwd: 'C:\\work\\proj' },
    scope: { modeId: 'mode-lite', added: [], removed: [], clausesOff: [], merge: { project: false, global: true } },
  }])
  assert.deepEqual(disk(host).projects[key], {
    cwd: 'C:\\work\\proj', modeId: 'mode-lite', added: [], removed: [], clausesOff: [], merge: { project: false, global: true },
  })
  assert.equal(notice(root, 'ok').length, 1)
  p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')

  // 按全局层填写：只改草稿，模式跟全局一致（mode-work），合并开关保持不动，且变为未保存
  await press(oneButton(p, t('compose.fillGlobal')))
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, 'mode-work')
  assert.equal(checkboxByText(p, t('compose.mergeGlobal')).props.checked, true)
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(posts(host).length, 1, '按全局层填写不应发请求')

  // 清空此层：第一次点只是亮出确认，点取消不生效
  await press(oneButton(p, t('compose.clear')))
  p = panel(root, 'compose')
  assert.equal(buttons(p, t('compose.clear')).length, 1)
  await press(oneButton(p, t('cancel')))
  p = panel(root, 'compose')
  assert.equal(buttons(p, t('confirmDelete')).length, 0)
  assert.equal(posts(host).length, 1)

  await press(oneButton(p, t('compose.clear')))
  await press(oneButton(panel(root, 'compose'), t('compose.clear')))
  assert.deepEqual(posts(host)[1], {
    action: 'clearScope',
    target: { kind: 'project', key, cwd: 'C:\\work\\proj' },
  })
  assert.equal(Object.hasOwn(disk(host).projects, key), false)
  p = panel(root, 'compose')
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('compose.cleared')))
  // store 刷新后草稿重置为空层
  assert.equal(oneLabel(p, t('compose.mode')).props.value, '__none__')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
})

test('编排·项目层：手动输入目录，空目录只提示不发请求，载入后可以保存', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  await press(oneButton(panel(root, 'compose'), t('scope.project')))
  let p = panel(root, 'compose')
  await change(oneLabel(p, t('scope.project')), '__custom__')
  p = panel(root, 'compose')
  const input = oneLabel(p, t('compose.custom'))
  assert.equal(input.props.value, '')
  await press(oneButton(p, t('compose.loadCwd')))
  // 空目录：错误提示，仍没有编辑器，也没有 POST
  assert.equal(posts(host).length, 0)
  assert.equal(notice(root, 'err').length, 1)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('compose.projectNeeded')))
  p = panel(root, 'compose')
  assert.equal(labels(p, t('compose.mode')).length, 0)

  const raw = 'D:\\MyWork\\App'
  await change(oneLabel(p, t('compose.custom')), raw)
  p = panel(root, 'compose')
  await press(oneButton(p, t('compose.loadCwd')))
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, '__none__')
  await change(oneLabel(p, t('compose.mode')), 'mode-lite')
  p = panel(root, 'compose')
  await press(oneButton(p, t('compose.save')))
  const expectedKey = T.pathKey(raw)
  assert.equal(expectedKey, 'd:/mywork/app')
  assert.deepEqual(posts(host), [{
    action: 'saveScope',
    target: { kind: 'project', key: expectedKey, cwd: raw },
    scope: { modeId: 'mode-lite', added: [], removed: [], clausesOff: [], merge: { project: false, global: false } },
  }])
  assert.equal(disk(host).projects[expectedKey].cwd, raw)
  assert.equal(notice(root, 'ok').length, 1)
  assert.equal(notice(root, 'err').length, 0)
})

test('编排·会话层：选择存活会话、同时叠加项目层与全局层并保存', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  await press(oneButton(panel(root, 'compose'), t('scope.session')))
  let p = panel(root, 'compose')
  await change(oneLabel(p, t('compose.session')), 's-live')
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, '__none__')
  assert.equal(checkboxByText(p, t('compose.mergeProject')).props.checked, false)
  assert.equal(checkboxByText(p, t('compose.mergeGlobal')).props.checked, false)

  await change(oneLabel(p, t('compose.mode')), 'mode-roleplay')
  p = panel(root, 'compose')
  await check(checkboxByText(p, t('compose.mergeProject')), true)
  p = panel(root, 'compose')
  await check(checkboxByText(p, t('compose.mergeGlobal')), true)
  p = panel(root, 'compose')
  assert.equal(checkboxByText(p, t('compose.mergeProject')).props.checked, true)
  assert.equal(checkboxByText(p, t('compose.mergeGlobal')).props.checked, true)
  await press(oneButton(p, t('compose.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveScope',
    target: { kind: 'session', sessionId: 's-live' },
    scope: { modeId: 'mode-roleplay', added: [], removed: [], clausesOff: [], merge: { project: true, global: true } },
  }])
  assert.deepEqual(disk(host).sessions['s-live'], {
    modeId: 'mode-roleplay', added: [], removed: [], clausesOff: [], merge: { project: true, global: true },
  })
  assert.equal(notice(root, 'ok').length, 1)
  assert.equal(stateNode(panel(root, 'compose')).props.className, 'pc-state clean')
})

test('编排·孤儿会话：列出失效会话配置并移除，归档数量有提示', async (ctx) => {
  const store = createDefaultStore()
  store.sessions['s-ghost'] = { modeId: 'mode-lite', added: [], removed: [], clausesOff: [], merge: { project: false, global: false } }
  const host = startHost(ctx, { store, archived: ['s-arch'] })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = panel(root, 'compose')
  oneByText(p, t('compose.orphanTitle'), 'h3')
  assert.equal(p.findAll((n) => n.type === 'code' && textOf(n) === 's-ghost').length, 1)
  oneByText(p, t('compose.archivedCount', { n: 1 }), 'p')

  await press(oneButton(p, t('compose.remove')))
  assert.deepEqual(posts(host), [{ action: 'removeSession', sessionId: 's-ghost' }])
  assert.equal(Object.hasOwn(disk(host).sessions, 's-ghost'), false)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('compose.orphanRemoved')))
  p = panel(root, 'compose')
  assert.equal(p.findAll((n) => n.type === 'section' && cls(n).includes('pc-orphans')).length, 0)
})

// ── 板块页 ──────────────────────────────────────────────────────────────────

test('板块页：新建、校验空标题/空条例、编辑条例、启停、排序、保存、删除', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'blocks')
  let p = panel(root, 'blocks')
  oneByText(p, t('blocks.pick'), 'p')

  await press(oneButton(p, t('blocks.new')))
  p = panel(root, 'blocks')
  oneByText(p, t('blocks.newTitle'), 'h3')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  // 空标题：前端直接拦截，不发请求
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.equal(notice(root, 'err').length, 1)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.titleRequired')))

  await change(oneLabel(p, t('blocks.name')), '测试板块')
  await change(oneLabel(p, t('blocks.desc')), '测试说明')
  p = panel(root, 'blocks')
  assert.equal(oneLabel(p, t('blocks.name')).props.value, '测试板块')
  assert.equal(oneLabel(p, t('blocks.desc')).props.value, '测试说明')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  // 添加两条空条例 → 保存被空条例拦截
  await press(oneButton(p, t('blocks.addClause')))
  p = panel(root, 'blocks')
  await press(oneButton(p, t('blocks.addClause')))
  p = panel(root, 'blocks')
  assert.equal(labels(p, t('blocks.clauses', { n: 1 })).length, 1)
  assert.equal(labels(p, t('blocks.clauses', { n: 2 })).length, 1)
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.emptyClause')))

  await change(oneLabel(p, t('blocks.clauses', { n: 1 })), '甲条例')
  await change(oneLabel(p, t('blocks.clauses', { n: 2 })), '乙条例')
  p = panel(root, 'blocks')
  const clauseRows = (scope) => scope.findAll((x) => x.type === 'div' && cls(x).includes('pc-clause-edit'))
  const checkboxes = (row) => row.findAll((x) => x.type === 'input' && x.props.type === 'checkbox')
  // 第二条取消「模板启用」
  await check(checkboxes(clauseRows(p)[1])[0], false)
  p = panel(root, 'blocks')
  assert.equal(checkboxes(clauseRows(p)[1])[0].props.checked, false)
  assert.ok(cls(clauseRows(p)[1]).includes('is-off'))

  // 排序：第二条上移 → 顺序互换；再把第一条下移 → 还原
  await press(allByLabel(p, t('blocks.upClause'))[1])
  p = panel(root, 'blocks')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 1 })).props.value, '乙条例')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 2 })).props.value, '甲条例')
  // 禁用状态跟着条例走：排在第一的是被停用的「乙条例」
  assert.equal(checkboxes(clauseRows(p)[0])[0].props.checked, false)
  await press(allByLabel(p, t('blocks.downClause'))[0])
  p = panel(root, 'blocks')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 1 })).props.value, '甲条例')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 2 })).props.value, '乙条例')
  assert.ok(cls(clauseRows(p)[1]).includes('is-off'))

  // 保存新板块
  await press(oneButton(p, t('blocks.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveBlock',
    input: {
      title: '测试板块', description: '测试说明',
      clauses: [{ text: '甲条例', enabled: true }, { text: '乙条例', enabled: false }],
    },
  }])
  const saved = disk(host).blocks.find((b) => b.title === '测试板块')
  assert.ok(saved && /^blk-/.test(saved.id))
  assert.equal(saved.builtin, false)
  assert.equal(saved.description, '测试说明')
  assert.deepEqual(saved.clauses.map((c) => ({ text: c.text, enabled: c.enabled })), [
    { text: '甲条例', enabled: true }, { text: '乙条例', enabled: false },
  ])
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('blocks.saved')))
  p = panel(root, 'blocks')
  oneByText(p, '测试板块', 'h3')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n) === '测试板块').length, 1)
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneButton(p, t('blocks.save')).props.disabled, true)

  // 自定义板块：两段式确认后删除
  await press(oneButton(p, t('blocks.delete')))
  p = panel(root, 'blocks')
  assert.equal(oneButton(p, t('confirmDelete')).props.className, 'pc-btn danger')
  await press(oneButton(p, t('cancel')))
  p = panel(root, 'blocks')
  assert.equal(buttons(p, t('confirmDelete')).length, 0)
  await press(oneButton(p, t('blocks.delete')))
  await press(oneButton(panel(root, 'blocks'), t('confirmDelete')))
  assert.deepEqual(posts(host)[1], { action: 'deleteBlock', id: saved.id })
  assert.equal(disk(host).blocks.some((b) => b.id === saved.id), false)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('blocks.deleted')))
  p = panel(root, 'blocks')
  oneByText(p, t('blocks.pick'), 'p')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n) === '测试板块').length, 0)

  // 内置板块可以选中编辑，但没有删除按钮
  const soul = p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n).startsWith('Soul'))
  assert.equal(soul.length, 1)
  await press(soul[0])
  p = panel(root, 'blocks')
  assert.equal(oneLabel(p, t('blocks.name')).props.value, 'Soul')
  assert.equal(buttons(p, t('blocks.delete')).length, 0)
})

test('板块页：删除空条例后可以正常保存', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'blocks')
  let p = panel(root, 'blocks')
  await press(oneButton(p, t('blocks.new')))
  p = panel(root, 'blocks')
  await change(oneLabel(p, t('blocks.name')), '空壳板块')
  p = panel(root, 'blocks')
  await press(oneButton(p, t('blocks.addClause')))
  p = panel(root, 'blocks')
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.emptyClause')))
  p = panel(root, 'blocks')
  await press(oneButton(p, t('blocks.removeClause')))
  p = panel(root, 'blocks')
  assert.equal(labels(p, t('blocks.clauses', { n: 1 })).length, 0)
  await press(oneButton(p, t('blocks.save')))
  assert.deepEqual(posts(host), [{ action: 'saveBlock', input: { title: '空壳板块', description: '', clauses: [] } }])
  const saved = disk(host).blocks.find((b) => b.title === '空壳板块')
  assert.ok(saved)
  assert.deepEqual(saved.clauses, [])
  assert.equal(notice(root, 'ok').length, 1)
})

// ── 模式页 ──────────────────────────────────────────────────────────────────

test('模式页：新建、空名拦截、重名报宿主错误、添加并排序板块、保存、删除、恢复内置默认', async (ctx) => {
  const store0 = seededStore()
  const card = store0.blocks.find((b) => b.title === '角色卡')
  // 先改坏内置「工作模式」的板块，后面验证「恢复默认板块」
  store0.modes = store0.modes.map((m) => (m.id === 'mode-work' ? { ...m, blocks: ['soul'] } : m))
  const host = startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'modes')
  let p = panel(root, 'modes')

  await press(oneButton(p, t('modes.new')))
  p = panel(root, 'modes')
  oneByText(p, t('modes.newTitle'), 'h3')
  oneByText(p, t('modes.includedEmpty'), 'p')
  // 空名称：前端拦截
  await press(oneButton(p, t('modes.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('modes.nameRequired')))

  // 重名：由宿主拒绝，界面显示 alert
  await change(oneLabel(p, t('modes.name')), '工作模式')
  p = panel(root, 'modes')
  await press(oneButton(p, t('modes.save')))
  assert.equal(posts(host).length, 1)
  assert.equal(posts(host)[0].action, 'saveMode')
  assert.equal(disk(host).modes.length, 4)
  const alert = notice(root, 'err')
  assert.equal(alert.length, 1)
  assert.ok(textOf(alert[0]).includes('已有同名的注入模式，换一个名字吧。'))

  // 改成合法名称并添加两个板块
  await change(oneLabel(p, t('modes.name')), '测试模式')
  p = panel(root, 'modes')
  await change(oneLabel(p, t('modes.desc')), '说明文字')
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, 'Soul'), t('modes.add')))
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '角色卡'), t('modes.add')))
  p = panel(root, 'modes')
  assert.deepEqual(includedTitles(p), ['Soul', '角色卡'])
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  // 把 Soul 下移 → 角色卡在前
  await press(includedRows(p)[0].findAll((b) => b.type === 'button' && b.props['aria-label'] === t('modes.down'))[0])
  p = panel(root, 'modes')
  assert.deepEqual(includedTitles(p), ['角色卡', 'Soul'])
  // 上移第一行被禁用、下移最后一行被禁用
  const rows2 = includedRows(p)
  assert.equal(rows2[0].findAll((b) => b.type === 'button' && b.props['aria-label'] === t('modes.up'))[0].props.disabled, true)
  assert.equal(rows2[1].findAll((b) => b.type === 'button' && b.props['aria-label'] === t('modes.down'))[0].props.disabled, true)

  await press(oneButton(p, t('modes.save')))
  assert.equal(posts(host)[1].action, 'saveMode')
  assert.deepEqual(posts(host)[1].input, { name: '测试模式', description: '说明文字', blocks: [card.id, 'soul'] })
  const created = disk(host).modes.find((m) => m.name === '测试模式')
  assert.ok(created)
  assert.equal(created.builtin, false)
  assert.deepEqual(created.blocks, [card.id, 'soul'])
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('modes.saved')))
  p = panel(root, 'modes')
  oneByText(p, '测试模式', 'h3')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n) === '测试模式').length, 1)
  assert.equal(stateNode(p).props.className, 'pc-state clean')

  // 删除自定义模式：两段式确认
  await press(oneButton(p, t('modes.delete')))
  p = panel(root, 'modes')
  assert.equal(oneButton(p, t('confirmDelete')).props.className, 'pc-btn danger')
  await press(oneButton(p, t('confirmDelete')))
  assert.deepEqual(posts(host)[2], { action: 'deleteMode', id: created.id })
  assert.equal(disk(host).modes.some((m) => m.id === created.id), false)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('modes.deleted')))
  p = panel(root, 'modes')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n) === '测试模式').length, 0)
  assert.equal(labels(p, t('modes.name')).length, 0)

  // 内置模式：恢复默认板块
  const work = p.findAll((n) => n.type === 'button' && n.props.role === 'listitem' && textOf(n) === '工作模式内置')
  assert.equal(work.length, 1)
  await press(work[0])
  p = panel(root, 'modes')
  assert.deepEqual(includedTitles(p), ['Soul'])
  await press(oneButton(p, t('modes.reset')))
  assert.deepEqual(posts(host)[3], { action: 'resetBuiltinMode', id: 'mode-work' })
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').blocks, ['soul', 'identity', 'personality', 'user', 'conduct'])
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('modes.resetDone')))
  p = panel(root, 'modes')
  assert.deepEqual(includedTitles(p), ['Soul', '身份', '个性', '用户', '守则'])
  // 内置模式没有「删除模式」按钮
  assert.equal(buttons(p, t('modes.delete')).length, 0)
})

// ── 预设页 ──────────────────────────────────────────────────────────────────

test('预设页：绑定预设到模式立即保存，改回「跟随全局层」清掉绑定', async (ctx) => {
  const host = startHost(ctx, {
    store: seededStore(),
    presets: [{ id: 'p-alpha', name: 'Alpha', description: '测试预设' }, { id: 'p-beta', name: 'Beta' }],
  })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  const p = await openTab(root, 'presets')
  oneByText(p, 'Alpha', 'div')
  oneByText(p, 'p-alpha', 'code')
  oneByText(p, '测试预设', 'p')
  oneByText(p, 'Beta', 'div')
  assert.equal(p.findAll((n) => cls(n).includes('pc-state')).length, 0)

  const alphaLabel = 'Alpha — ' + t('presets.columnMode')
  let select = oneLabel(panel(root, 'presets'), alphaLabel)
  assert.equal(select.props.value, '')
  const optionValues = select.findAll((n) => n.type === 'option').map((o) => o.props.value)
  assert.deepEqual(optionValues, ['', 'mode-work', 'mode-lite', 'mode-roleplay', 'mode-custom'])
  assert.equal(oneLabel(panel(root, 'presets'), 'Beta — ' + t('presets.columnMode')).props.value, '')

  await change(oneLabel(p, alphaLabel), 'mode-lite')
  assert.deepEqual(posts(host), [{ action: 'savePreset', presetId: 'p-alpha', modeId: 'mode-lite' }])
  assert.deepEqual(disk(host).presets['p-alpha'], { modeId: 'mode-lite' })
  assert.equal(disk(host).presets['p-beta'], undefined)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('presets.saved')))
  assert.equal(oneLabel(panel(root, 'presets'), alphaLabel).props.value, 'mode-lite')
  // 另一个预设不受影响
  assert.equal(oneLabel(panel(root, 'presets'), 'Beta — ' + t('presets.columnMode')).props.value, '')

  await change(oneLabel(panel(root, 'presets'), alphaLabel), '')
  assert.deepEqual(posts(host)[1], { action: 'savePreset', presetId: 'p-alpha', modeId: null })
  assert.equal(Object.hasOwn(disk(host).presets, 'p-alpha'), false)
  assert.equal(oneLabel(panel(root, 'presets'), alphaLabel).props.value, '')
  assert.equal(notice(root, 'ok').length, 1)
})

// ── 回铃页 ──────────────────────────────────────────────────────────────────

test('回铃页：默认设置与实时预览，无效阈值阻止提交并提示，撤销改动回到已保存值', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  assert.equal(oneLabel(p, t('reminder.enabled')).props.role, 'switch')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'true')
  for (const label of [t('reminder.onRepeat'), t('reminder.onError')]) {
    assert.equal(oneLabel(p, label).props.role, 'switch')
    assert.equal(oneLabel(p, label).props['aria-checked'], 'true')
  }
  assert.equal(oneLabel(p, t('reminder.softHint')).props.role, 'switch')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false', '软提示开关默认关闭')
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '60')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('reminder.clean'))
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, true)
  assert.equal(oneButton(p, t('reminder.discard')).props.disabled, true)
  assert.equal(oneButton(p, t('reminder.defaults')).props.disabled, false)

  // 实时预览：四个条件都按当前草稿展开
  let text = textOf(p)
  assert.ok(text.includes(t('reminder.previewEvery', { every: 8 })))
  assert.ok(text.includes(t('reminder.previewPressure', { pressure: 60 })))
  assert.ok(text.includes(t('reminder.previewRepeatOn')))
  assert.ok(text.includes(t('reminder.previewErrorOn')))
  assert.ok(text.includes(t('reminder.previewSoftHintOff')))
  assert.ok(text.includes(t('reminder.previewNote')))
  assert.equal(text.includes(t('reminder.previewOff')), false)
  assert.equal(labels(p, t('reminder.every'))[0].props['aria-invalid'], undefined)
  assert.equal(labels(p, t('reminder.pressure'))[0].props['aria-invalid'], undefined)

  // 间隔越界（13）：不发请求、不清空草稿，错误提示与预览校验同时出现
  await change(oneLabel(p, t('reminder.every')), '13')
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(textOf(stateNode(p)), t('reminder.unsaved'))
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, false)
  assert.equal(oneButton(p, t('reminder.discard')).props.disabled, false)
  assert.equal(oneLabel(p, t('reminder.every')).props['aria-invalid'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewInvalid')))
  assert.equal(textOf(p).includes(t('reminder.previewEvery', { every: 13 })), false)
  assert.ok(textOf(p).includes(t('reminder.previewPressure', { pressure: 60 })))
  await press(oneButton(p, t('reminder.save')))
  assert.equal(posts(host).length, 0)
  assert.equal(host.requests.length, 1, '无效输入不应产生任何请求')
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('reminder.everyInvalid')))
  assert.equal(oneLabel(panel(root, 'reminder'), t('reminder.every')).props.value, '13')

  // 间隔改回合法值，压力越界（29）：仍然阻止提交
  await change(oneLabel(panel(root, 'reminder'), t('reminder.every')), '6')
  await change(oneLabel(panel(root, 'reminder'), t('reminder.pressure')), '29')
  p = panel(root, 'reminder')
  assert.notEqual(oneLabel(p, t('reminder.every')).props['aria-invalid'], 'true')
  assert.equal(oneLabel(p, t('reminder.pressure')).props['aria-invalid'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewEvery', { every: 6 })))
  assert.equal(textOf(p).includes(t('reminder.previewPressure', { pressure: 29 })), false)
  await press(oneButton(p, t('reminder.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('reminder.pressureInvalid')))

  // 撤销：草稿回到已保存默认值，预览恢复，不产生请求
  await press(oneButton(p, t('reminder.discard')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '60')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(p).includes(t('reminder.previewInvalid')), false)
  assert.ok(textOf(p).includes(t('reminder.previewEvery', { every: 8 })))
  assert.equal(posts(host).length, 0)
  assert.equal(host.requests.length, 1)
})

test('回铃页：改阈值与条件后保存 setReminder 落盘；总开关关闭保留阈值且预览改为静默', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  await change(oneLabel(p, t('reminder.every')), '5')
  await change(oneLabel(panel(root, 'reminder'), t('reminder.pressure')), '90')
  await press(oneLabel(panel(root, 'reminder'), t('reminder.onRepeat')))
  await press(oneLabel(panel(root, 'reminder'), t('reminder.onError')))
  p = panel(root, 'reminder')
  let text = textOf(p)
  assert.ok(text.includes(t('reminder.previewEvery', { every: 5 })))
  assert.ok(text.includes(t('reminder.previewPressure', { pressure: 90 })))
  assert.ok(text.includes(t('reminder.previewRepeatOff')))
  assert.ok(text.includes(t('reminder.previewErrorOff')))
  assert.equal(posts(host).length, 0, '改动草稿不自动提交')

  await press(oneButton(p, t('reminder.save')))
  assert.deepEqual(posts(host), [{
    action: 'setReminder',
    input: { enabled: true, every: 5, pressure: 0.9, onRepeat: false, onError: false, softHint: false },
  }])
  assert.deepEqual(disk(host).reminder, { enabled: true, every: 5, pressure: 0.9, onRepeat: false, onError: false, softHint: false })
  assert.equal(host.requests.at(-1).method, 'GET')
  assert.equal(host.requests.at(-1).url, API + '/state')
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('reminder.saved')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, true)
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '5')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '90')
  assert.equal(oneLabel(p, t('reminder.onRepeat')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.onError')).props['aria-checked'], 'false')

  // 关闭总开关：预览只剩静默说明，阈值与两个条件原样保留
  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.ok(textOf(p).includes(t('reminder.previewOff')))
  assert.equal(textOf(p).includes(t('reminder.previewEvery', { every: 5 })), false)
  assert.equal(textOf(p).includes(t('reminder.previewPressure', { pressure: 90 })), false)
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '5')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '90')
  assert.equal(oneLabel(p, t('reminder.onRepeat')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.onError')).props['aria-checked'], 'false')

  await press(oneButton(p, t('reminder.save')))
  assert.deepEqual(posts(host)[1], {
    action: 'setReminder',
    input: { enabled: false, every: 5, pressure: 0.9, onRepeat: false, onError: false, softHint: false },
  })
  assert.deepEqual(disk(host).reminder, { enabled: false, every: 5, pressure: 0.9, onRepeat: false, onError: false, softHint: false })
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.ok(textOf(p).includes(t('reminder.previewOff')))
})

test('回铃页：读取已保存设置，恢复默认值只改草稿不落盘，撤销回到已保存值', async (ctx) => {
  const store0 = createDefaultStore()
  store0.reminder = { enabled: false, every: 10, pressure: 0.75, onRepeat: false, onError: true }
  const host = startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '10')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '75')
  assert.equal(oneLabel(p, t('reminder.onRepeat')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.onError')).props['aria-checked'], 'true')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false', '旧配置没有 softHint 字段时按默认关闭处理')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.ok(textOf(p).includes(t('reminder.previewOff')))

  // 恢复默认值：只改草稿，不发请求
  await press(oneButton(p, t('reminder.defaults')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'true')
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '60')
  assert.equal(oneLabel(p, t('reminder.onRepeat')).props['aria-checked'], 'true')
  assert.equal(oneLabel(p, t('reminder.onError')).props['aria-checked'], 'true')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false', '恢复默认值把 softHint 草稿复位为关闭')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOff')))
  let text = textOf(p)
  assert.ok(text.includes(t('reminder.previewEvery', { every: 8 })))
  assert.ok(text.includes(t('reminder.previewPressure', { pressure: 60 })))
  assert.ok(text.includes(t('reminder.previewRepeatOn')))
  assert.ok(text.includes(t('reminder.previewErrorOn')))
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, false)
  assert.equal(posts(host).length, 0)
  assert.deepEqual(disk(host).reminder, { enabled: false, every: 10, pressure: 0.75, onRepeat: false, onError: true })

  // 撤销：回到磁盘上的已保存设置
  await press(oneButton(p, t('reminder.discard')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.every')).props.value, '10')
  assert.equal(oneLabel(p, t('reminder.pressure')).props.value, '75')
  assert.equal(oneLabel(p, t('reminder.onRepeat')).props['aria-checked'], 'false')
  assert.ok(textOf(p).includes(t('reminder.previewOff')))
  assert.equal(posts(host).length, 0)
})

test('回铃页：软提示开关独立草稿、与全局软开关联动的实时预览、保存/撤销落盘且不改全局软开关', async (ctx) => {
  // 初始全局 soft = false
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false')

  // 打开软提示草稿：提示「本开关已打开但全局软开关关闭」，不自动保存
  await press(oneLabel(p, t('reminder.softHint')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'true')
  assert.equal(textOf(stateNode(p)), t('reminder.unsaved'))
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOnIdle')))
  assert.equal(textOf(p).includes(t('reminder.previewSoftHintOff')), false)
  assert.equal(posts(host).length, 0)

  // 撤销：草稿回到 false
  await press(oneButton(p, t('reminder.discard')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOff')))

  // 重新打开并保存：setReminder input 带 softHint:true，落盘且全局 soft 保持 false
  await press(oneLabel(p, t('reminder.softHint')))
  await press(oneButton(panel(root, 'reminder'), t('reminder.save')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'setReminder',
    input: { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: true },
  })
  assert.equal(disk(host).reminder.softHint, true)
  assert.equal(disk(host).soft, false, '回铃软提示开关绝不能打开全局软开关')
  assert.ok(textOf(panel(root, 'reminder')).includes(t('reminder.previewSoftHintOnIdle')))

  // 切到预览页把全局软开关打开，再切回回铃页：预览变为「每条回铃会附带」
  let pv = await openTab(root, 'preview')
  await press(oneLabel(pv, t('preview.soft')))
  await settle(40)
  assert.equal(disk(host).soft, true)
  p = await openTab(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOnActive')), textOf(p))

  // 再关掉软提示并保存：全局 soft 仍为 true，reminder.softHint 变 false
  await press(oneLabel(p, t('reminder.softHint')))
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOff')))
  await press(oneButton(p, t('reminder.save')))
  await settle(40)
  assert.equal(disk(host).reminder.softHint, false)
  assert.equal(disk(host).soft, true, '关闭回铃软提示也不影响全局软开关')
})

// ── 预览页 ──────────────────────────────────────────────────────────────────

test('预览页：切换标签才请求预览，展示来源/层/板块/统计/提示词，软破限开关即时保存并重算', async (ctx) => {
  const store0 = previewStore()
  const host = startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  assert.equal(host.requests.some((r) => r.url.includes('/preview')), false, '未进入预览页时不应请求 /preview')

  await press(root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.props.id === 'pc-tab-preview')[0])
  let p = panel(root, 'preview')
  const previewGets = () => host.requests.filter((r) => r.method === 'GET' && r.url.startsWith(API + '/preview'))
  assert.equal(previewGets().length, 1)
  assert.equal(previewGets()[0].url, API + '/preview')
  oneByText(p, '全局层', 'p')
  assert.equal(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer')).length, 1)
  const layerText = textOf(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer'))[0])
  assert.ok(layerText.includes(t('preview.main')))
  assert.ok(layerText.includes('工作模式'))
  assert.ok(layerText.includes('1 条'))
  const mergedRows = p.findAll((n) => n.type === 'div' && cls(n).includes('pc-mergedrow'))
  assert.equal(mergedRows.length, 1)
  assert.ok(textOf(mergedRows[0]).includes('个性'))
  assert.ok(textOf(mergedRows[0]).includes('来自：全局层'))
  const dts = p.findAll((n) => n.type === 'dt').map((n) => textOf(n))
  assert.deepEqual(dts, ['字符', '板块', '条例', '去重板块', '去重条例'])
  const dds = p.findAll((n) => n.type === 'dd').map((n) => textOf(n))
  const firstPrompt = textOf(p.findAll((n) => n.type === 'pre')[0])
  assert.ok(firstPrompt.startsWith('# 人格设定'))
  assert.ok(firstPrompt.includes('## 个性'))
  assert.ok(firstPrompt.includes('- 回答前先复述对方的请求。'))
  assert.equal(firstPrompt.includes(SOFT_TEXT), false)
  assert.deepEqual(dds, [String(firstPrompt.length), '1', '1', '0', '0'])

  // 软破限：初始关闭；点一下 → POST setSoft{enabled:true} → 落盘 → 预览重算追加 SOFT_TEXT
  let sw = oneLabel(p, t('preview.soft'))
  assert.equal(sw.props.role, 'switch')
  assert.equal(sw.props['aria-checked'], 'false')
  await press(sw)
  await settle(40)
  assert.deepEqual(posts(host), [{ action: 'setSoft', enabled: true }])
  assert.equal(disk(host).soft, true)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('preview.softSaved')))
  p = panel(root, 'preview')
  assert.equal(oneLabel(p, t('preview.soft')).props['aria-checked'], 'true')
  const softPrompt = textOf(p.findAll((n) => n.type === 'pre')[0])
  assert.ok(softPrompt.endsWith('\n\n' + SOFT_TEXT))
  assert.ok(softPrompt.includes('- 回答前先复述对方的请求。'))
  assert.ok(previewGets().length >= 2, '保存 soft 后应重新拉取预览')

  // 再关掉
  await press(oneLabel(p, t('preview.soft')))
  await settle(40)
  assert.deepEqual(posts(host)[1], { action: 'setSoft', enabled: false })
  assert.equal(disk(host).soft, false)
  p = panel(root, 'preview')
  assert.equal(oneLabel(p, t('preview.soft')).props['aria-checked'], 'false')
  assert.equal(textOf(p.findAll((n) => n.type === 'pre')[0]).includes(SOFT_TEXT), false)

  // 切换预览对象为会话：GET /preview?session=s-live；会话没有私有层，预设绑定 mode-lite 生效
  const target = oneLabel(p, t('preview.target'))
  assert.equal(target.props.value, '')
  await change(target, 'session:s-live')
  await settle(20)
  assert.equal(previewGets().at(-1).url, API + '/preview?session=s-live')
  p = panel(root, 'preview')
  oneByText(p, '预设绑定', 'p')
  assert.ok(textOf(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer'))[0]).includes('简易模式'))
  assert.equal(oneLabel(p, t('preview.target')).props.value, 'session:s-live')

  // 切换为预设
  await change(oneLabel(p, t('preview.target')), 'preset:p-alpha')
  await settle(20)
  assert.equal(previewGets().at(-1).url, API + '/preview?preset=p-alpha')
  p = panel(root, 'preview')
  oneByText(p, '预设绑定', 'p')

  // 切换为项目：按 cwd 查询
  const key = T.pathKey('C:\\work\\proj')
  await change(oneLabel(p, t('preview.target')), 'project:' + key)
  await settle(20)
  assert.equal(previewGets().at(-1).url, API + '/preview?cwd=' + encodeURIComponent('C:\\work\\proj'))
  p = panel(root, 'preview')
  oneByText(p, '全局层', 'p')

  // 刷新按钮：重新 GET
  const before = previewGets().length
  await press(oneButton(p, t('preview.refresh')))
  await settle(20)
  assert.equal(previewGets().length, before + 1)
})

test('预览页导出区：只读 textarea 展示完整 Markdown（不截断、含软文本），复制成功/失败、下载成功/失败与空文档禁用', async (ctx) => {
  const store0 = previewStore()
  const host = startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  const p = await openTab(root, 'preview')

  // 导出区紧跟在最终提示词之后，heading + 字符数
  const exportBox = () => panel(root, 'preview').findAll((n) => n.type === 'div' && cls(n).includes('pc-export'))[0]
  const box = exportBox()
  assert.ok(box, '应有导出区')
  const heading = box.findAll((n) => n.type === 'h3' && cls(n).includes('pc-h3'))
  assert.equal(textOf(heading[0]), t('preview.export'))
  const expected = '# 人格设定\n\n## 个性\n\n- 回答前先复述对方的请求。'
  let area = box.findAll((n) => n.type === 'textarea')[0]
  assert.equal(area.props.readOnly, true)
  assert.equal(area.props.value, expected)
  assert.equal(area.props['aria-label'], t('preview.export'))
  assert.ok(textOf(box).includes(t('preview.exportChars', { n: expected.length })), '应显示导出字符数')
  assert.equal(box.findAll((n) => typeof n.type === 'string' && cls(n).includes('pc-hint') && textOf(n) === t('preview.exportEmpty')).length, 0)
  // focus 时全选（不抛错）
  const selected = []
  area.props.onFocus({ target: { select() { selected.push(true) } } })
  assert.deepEqual(selected, [true])

  // 复制 Markdown：优先 navigator.clipboard，成功提示并保留提示词不变
  const previousClipboard = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const writes = []
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: (text) => { writes.push(text); return Promise.resolve() } } } })
  ctx.after(() => { if (previousClipboard) Object.defineProperty(globalThis, 'navigator', previousClipboard); else delete globalThis.navigator })
  const copyBtn = box.findAll((n) => n.type === 'button' && textOf(n) === t('preview.exportCopy'))[0]
  const downBtn = box.findAll((n) => n.type === 'button' && textOf(n) === t('preview.exportDownload'))[0]
  assert.ok(copyBtn && downBtn)
  assert.equal(copyBtn.props.disabled, false)
  assert.equal(downBtn.props.disabled, false)
  await press(copyBtn)
  assert.deepEqual(writes, [expected])
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('preview.exportCopied')))

  // 复制失败：clipboard 拒绝且无可用的 execCommand 回退 → err 提示
  globalThis.navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))
  const prevDocument = globalThis.document
  globalThis.document = { createElement() { throw new Error('no dom') } }
  ctx.after(() => { if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument })
  await press(exportBox().findAll((n) => n.type === 'button' && textOf(n) === t('preview.exportCopy'))[0])
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('preview.copyFail')))

  // 下载 .md：走 saveTextFile → 临时 <a download>，Blob 内容是完整 Markdown
  const created = []
  const revoked = []
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  URL.createObjectURL = (blob) => { created.push(blob); return 'blob:persona' }
  URL.revokeObjectURL = (u) => { revoked.push(u) }
  ctx.after(() => { URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke })
  const appended = []
  globalThis.document = {
    createElement(tag) {
      const el = { tag, attrs: {}, style: {}, setAttribute(k, v) { this.attrs[k] = v }, click() { el.clicked = true }, remove() { el.removed = true } }
      created.push(el)
      return el
    },
    body: { appendChild(el) { appended.push(el) } },
  }
  await press(exportBox().findAll((n) => n.type === 'button' && textOf(n) === t('preview.exportDownload'))[0])
  const anchor = created.find((x) => x.tag === 'a')
  assert.ok(anchor, '应创建临时 <a> 触发下载')
  assert.equal(anchor.href, 'blob:persona')
  assert.equal(anchor.download, 'persona.md')
  assert.equal(anchor.style.display, 'none')
  assert.equal(anchor.clicked, true)
  assert.equal(anchor.removed, true)
  assert.deepEqual(appended, [anchor])
  assert.equal(await created.find((x) => x instanceof Blob).text(), expected)
  assert.equal(created.find((x) => x instanceof Blob).type, 'text/markdown;charset=utf-8')
  await settle(10)
  assert.deepEqual(revoked, ['blob:persona'])
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('preview.exportDownloaded', { filename: 'persona.md' })))

  // 下载失败：没有 DOM 能力 → err 提示，不抛错
  URL.createObjectURL = undefined
  await press(exportBox().findAll((n) => n.type === 'button' && textOf(n) === t('preview.exportDownload'))[0])
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('preview.exportFail')))

  // 空文档：禁用两个按钮并显示 exportEmpty 提示
  const emptyHost = startHost(ctx, { store: createDefaultStore() })
  installFetch(ctx, emptyHost.fetch)
  const er = await mount(ctx, h(T.App, { t }))
  await openTab(er.root, 'preview')
  const ebox = panel(er.root, 'preview').findAll((n) => n.type === 'div' && cls(n).includes('pc-export'))[0]
  const earea = ebox.findAll((n) => n.type === 'textarea')[0]
  assert.equal(earea.props.value, '')
  assert.ok(textOf(ebox).includes(t('preview.exportEmpty')))
  for (const label of [t('preview.exportCopy'), t('preview.exportDownload')]) {
    assert.equal(ebox.findAll((n) => n.type === 'button' && textOf(n) === label)[0].props.disabled, true)
  }
})

// ── 英文 locale ─────────────────────────────────────────────────────────────

test('英文翻译下渲染整套界面：标题、标签页与按钮都走英文词典', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const tEn = T.makeT((key) => T.DICT.en[key])
  installFetch(ctx, host.fetch)
  const renderer = await mount(ctx, h(T.App, { t: tEn }))
  const root = renderer.root
  oneByText(root, 'Persona Composer', 'h1')
  const tabs = root.findAll((n) => n.type === 'button' && n.props.role === 'tab')
  assert.deepEqual(tabs.map((x) => textOf(x)), ['Compose', 'Blocks', 'Modes', 'Presets', 'Reminders', 'Preview'])
  oneButton(panel(root, 'compose'), 'Save this layer')
  await press(tabs[1])
  oneButton(panel(root, 'blocks'), T.DICT.en['blocks.new'])
  oneByText(panel(root, 'blocks'), T.DICT.en['blocks.pick'], 'p')
  await press(root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.props.id === 'pc-tab-reminder')[0])
  const reminderPanel = panel(root, 'reminder')
  oneButton(reminderPanel, T.DICT.en['reminder.save'])
  const enabledSwitch = reminderPanel.findAll((n) => n.props && n.props['aria-label'] === T.DICT.en['reminder.enabled'])
  assert.equal(enabledSwitch.length, 1)
  assert.equal(enabledSwitch[0].props['aria-checked'], 'true')
  assert.ok(textOf(reminderPanel).includes(T.DICT.en['reminder.previewEvery'].replace('{every}', '8')))
  assert.ok(textOf(reminderPanel).includes(T.DICT.en['reminder.previewPressure'].replace('{pressure}', '60')))
})

// ── 预览页：导入 Markdown ────────────────────────────────────────────────────

function importBox(root) {
  return panel(root, 'preview').findAll((n) => n.type === 'section' && cls(n).includes('pc-import'))[0]
}
function previewRegion(root) {
  return importBox(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importpreview'))[0]
}
function resultRegion(root) {
  return importBox(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importreport') && !cls(n).includes('pc-importpreview'))[0]
}
function previewRegionCount(root) {
  return importBox(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importpreview')).length
}
function resultRegionCount(root) {
  return importBox(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importreport') && !cls(n).includes('pc-importpreview')).length
}
function importRowOf(region, title) {
  const rows = region.findAll((n) => n.type === 'div' && cls(n).includes('pc-importrow'))
  return rows.find((r) => textOf(r.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))[0]) === title)
}

test('预览页导入区：选 .md 文件读入、空内容拦截、先 dryRun 预览再确认导入合并落盘并展示报告', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'preview')
  oneByText(importBox(root), t('import.title'), 'h3')

  // 空内容：点预览只提示，不发请求；确认按钮始终禁用
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true)
  await press(oneButton(importBox(root), t('import.preview')))
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('import.empty')))
  assert.equal(posts(host).length, 0)

  // 文件选择控件：accept 含 .md，onChange 读入文件文本但不发请求
  const fileInput = importBox(root).findAll((n) => n.type === 'input' && n.props.type === 'file')[0]
  assert.equal(fileInput.props['aria-label'], t('import.pick'))
  assert.ok(fileInput.props.accept.includes('.md'))
  const md = '# 人格设定\n\n## 角色卡\n\n- 回答前先复述对方的请求。\n- 新的性格条例。\n\n## 风格\n\n- 用短句。\n'
  const fakeTarget = { files: [{ name: 'my-persona.md', text: async () => md }], value: 'C://fakepath//my-persona.md' }
  await interact(() => fileInput.props.onChange({ target: fakeTarget }))
  assert.equal(fakeTarget.value, '', '读入后应清空 input，便于重选同一文件')
  let area = importBox(root).findAll((n) => n.type === 'textarea')[0]
  assert.equal(area.props.value, md)
  assert.equal(area.props['aria-label'], t('import.input'))
  assert.ok(textOf(importBox(root)).includes(t('import.chars', { n: md.length })))
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes('my-persona.md'))
  assert.equal(posts(host).length, 0, '选文件本身不应发任何请求')

  // 改文本区：同步更新，仍未发请求
  const edited = md + '\n## 备注\n\n- 手改追加的一条。\n'
  await change(area, edited)
  assert.equal(importBox(root).findAll((n) => n.type === 'textarea')[0].props.value, edited)
  assert.equal(posts(host).length, 0)
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true, '未预览前不能确认导入')

  // 第一步：预览（dryRun）→ 只发 dryRun POST，不落盘，显示预览报告并放开确认按钮
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host), [{ action: 'importMarkdown', markdown: edited, replace: false, applySoft: false, dryRun: true }])
  const beforeConfirm = disk(host)
  assert.equal(beforeConfirm.blocks.find((b) => b.title === '角色卡').clauses.length, 2, 'dryRun 预览不得写入磁盘')
  assert.equal(beforeConfirm.blocks.some((b) => b.title === '风格'), false)

  const pv = previewRegion(root)
  assert.ok(pv, '点击预览后应出现预览区')
  assert.equal(pv.props.role, 'region')
  assert.equal(pv.props['aria-label'], t('import.previewTitle'))
  assert.ok(textOf(pv).includes(t('import.summary', { created: 2, updated: 1, added: 3, skipped: 1, removed: 0 })), textOf(pv))
  assert.equal(previewRegionCount(root), 1)
  assert.equal(resultRegionCount(root), 0)
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, false, '预览匹配当前输入后可确认')

  // 第二步：确认导入 → 真实落盘 → 结果报告替换预览区
  await press(oneButton(importBox(root), t('import.run')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: edited, replace: false, applySoft: false, dryRun: false })
  const saved = disk(host)
  const card = saved.blocks.find((b) => b.title === '角色卡')
  assert.equal(card.clauses.length, 3, '角色卡：原有 2 条 + 新增 1 条，重复的跳过')
  assert.ok(card.clauses.some((c) => c.text === '新的性格条例。' && c.enabled !== false))
  assert.ok(card.clauses.some((c) => c.text === '涉及金额时同时给出计算过程。' && c.enabled === false), '已有条例及其停用状态不被改动')
  assert.equal(card.clauses.filter((c) => c.text === '回答前先复述对方的请求。').length, 1)
  assert.equal(saved.blocks.find((b) => b.title === '风格').clauses[0].text, '用短句。')
  assert.equal(saved.blocks.find((b) => b.title === '备注').clauses[0].text, '手改追加的一条。')
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('import.saved')))

  assert.equal(previewRegionCount(root), 0, '落盘后预览区收起，只留结果报告')
  const report = resultRegion(root)
  assert.ok(report, '导入后应显示结果报告')
  const reportText = textOf(report)
  assert.ok(reportText.includes(t('import.summary', { created: 2, updated: 1, added: 3, skipped: 1, removed: 0 })), reportText)
  assert.equal(reportText.includes(t('import.unchangedNote')), false)
  assert.equal(reportText.includes(t('import.action.created') + ''), true)
  assert.ok(textOf(importRowOf(report, '角色卡')).includes(t('import.action.merged')))
  assert.ok(textOf(importRowOf(report, '角色卡')).includes(t('import.blockCounts', { added: 1, skipped: 1, removed: 0, total: 3 })))
  assert.ok(textOf(importRowOf(report, '风格')).includes(t('import.action.created')))
  assert.ok(textOf(importRowOf(report, '备注')).includes(t('import.action.created')))
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true, '结果展示后需重新预览才能再次导入')

  // 导入后预览重新拉取：未加入模式的自定义板块不会自动注入
  await settle(40)
  const previewGets = host.requests.filter((r) => r.method === 'GET' && r.url.startsWith(API + '/preview'))
  assert.ok(previewGets.length >= 2, '导入落盘后应重新请求预览')
  const prompt = textOf(panel(root, 'preview').findAll((n) => n.type === 'pre')[0])
  assert.equal(prompt.includes('## 风格'), false, '未启用模式外的板块不应出现在最终提示词里')

  // 同一份再导入：重新预览 + 确认 → 全部无变化，结果报告出现未改动说明
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.ok(textOf(previewRegion(root)).includes(t('import.summary', { created: 0, updated: 0, added: 0, skipped: 4, removed: 0 })))
  await press(oneButton(importBox(root), t('import.run')))
  await settle(40)
  const again = resultRegion(root)
  assert.ok(textOf(again).includes(t('import.summary', { created: 0, updated: 0, added: 0, skipped: 4, removed: 0 })), textOf(again))
  assert.ok(textOf(again).includes(t('import.unchangedNote')))
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 3)

  // 清空：文本区清空、预览区与报告消失、清空按钮禁用
  await press(oneButton(importBox(root), t('import.clear')))
  assert.equal(importBox(root).findAll((n) => n.type === 'textarea')[0].props.value, '')
  assert.equal(resultRegionCount(root), 0)
  assert.equal(previewRegionCount(root), 0)
  assert.equal(oneButton(importBox(root), t('import.clear')).props.disabled, true)
})

test('预览页导入区：替换预览不先删数据，改动文本或勾选会使旧预览失效、禁止确认；读取失败只提示', async (ctx) => {
  const host = startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'preview')

  // 读取失败：提示错误，文本区与已选文件名保持原样，不发请求
  const fileInput = importBox(root).findAll((n) => n.type === 'input' && n.props.type === 'file')[0]
  await interact(() => fileInput.props.onChange({ target: { files: [{ name: 'broken.md', text: async () => { throw new Error('文件被占用') } }] } }))
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('import.readFail') + '文件被占用'))
  assert.equal(importBox(root).findAll((n) => n.type === 'textarea')[0].props.value, '')
  assert.equal(posts(host).length, 0)

  // 未选文件（files 为空）直接忽略
  await interact(() => fileInput.props.onChange({ target: { files: [] } }))
  assert.equal(posts(host).length, 0)

  // 粘贴文本进入替换模式；第 0 个勾选框是 replace，第 1 个是 applySoft（默认不勾）
  const md = '## 角色卡\n\n- 保留的新条例。\n- 涉及金额时同时给出计算过程。\n'
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], md)
  let checks = importBox(root).findAll((n) => n.type === 'input' && n.props.type === 'checkbox')
  assert.equal(checks.length, 2)
  assert.equal(checks[0].props.checked, false)
  assert.equal(checks[1].props.checked, false, '允许打开软开关默认不勾选')
  await check(checks[0], true)
  assert.equal(posts(host).length, 0, '粘贴与勾选都不应发请求')

  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host), [{ action: 'importMarkdown', markdown: md, replace: true, applySoft: false, dryRun: true }])
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 2, '替换预览也不得先删原条例')
  assert.ok(textOf(previewRegion(root)).includes(t('import.summary', { created: 0, updated: 1, added: 1, skipped: 0, removed: 1 })))
  assert.ok(textOf(previewRegion(root)).includes(t('import.action.replaced')))

  // 改动文本 → 旧预览失效：显示提示且确认按钮禁用，即使触发 onClick 也不会发写请求
  const editedAgain = md + '- 预览之后多加的一句。\n'
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], editedAgain)
  assert.ok(textOf(previewRegion(root)).includes(t('import.stalePreview')))
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true)
  await press(oneButton(importBox(root), t('import.run')))
  assert.equal(posts(host).length, 1, '失效预览不允许落盘')
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 2)

  // 勾选改动同样使预览失效
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], md)
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, false)
  await check(importBox(root).findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[0], false)
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true, '改动 replace 勾选后必须重新预览')

  // 重新预览（合并模式）再确认：不删东西，只合并
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  await press(oneButton(importBox(root), t('import.run')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: md, replace: false, applySoft: false, dryRun: false })
  const card = disk(host).blocks.find((b) => b.title === '角色卡')
  assert.equal(card.clauses.length, 3, '合并模式不删除已有条例，仅追加 1 条新条例')
  assert.ok(resultRegion(root) && textOf(resultRegion(root)).includes(t('import.action.merged')))
})

test('预览页导入区：同名并入当前已启用内置板块时预览给出立即生效警告；预览对象变化时按目标范围重算', async (ctx) => {
  let store = createDefaultStore()
  // 会话 s-live 绑定自定义空模式 mode-custom（不含任何板块）
  store = saveScope(store, { kind: 'session', sessionId: 's-live' }, { modeId: 'mode-custom', added: [], removed: [] }).store
  const host = startHost(ctx, { store })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'preview')

  const md = '## 个性\n\n- 新口吻。\n\n## 约定\n\n- 新约定。\n\n## 全新板块\n\n- 新内容。'
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], md)
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)

  // 默认预览对象是全局默认（mode-work 含「个性」，不含「约定」）
  let pv = previewRegion(root)
  assert.ok(textOf(pv).includes(t('import.activeWarn', { titles: '个性' })), textOf(pv))
  assert.equal(textOf(pv).includes(t('import.activeBadge')) && textOf(importRowOf(pv, '个性')).includes(t('import.activeBadge')), true)
  assert.equal(textOf(importRowOf(pv, '约定')).includes(t('import.activeBadge')), false)
  assert.equal(textOf(importRowOf(pv, '全新板块')).includes(t('import.activeBadge')), false)
  // 未确认前磁盘不动
  assert.equal(disk(host).blocks.find((b) => b.id === 'personality').clauses.length, 0)

  // 切换预览对象为会话 s-live（mode-custom 不含个性）：个性在该目标不启用，但在全局默认启用
  const targetSelect = oneLabel(panel(root, 'preview'), t('preview.target'))
  await change(targetSelect, 'session:s-live')
  await settle(40)
  // 切换预览对象后旧预览的 query 不再匹配 → 确认禁用
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true)
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.equal(posts(host).at(-1).session, 's-live')
  pv = previewRegion(root)
  assert.equal(textOf(pv).includes(t('import.activeWarn', { titles: '个性' })), false)
  assert.ok(textOf(pv).includes(t('import.activeGlobalWarn', { titles: '个性' })), textOf(pv))
  assert.equal(textOf(importRowOf(pv, '个性')).includes(t('import.activeBadge')), false)
})

test('预览页导入区：带软破限段落的文档默认不改软开关并明确提示；勾选允许后确认导入才开启', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'preview')
  const md = '# 人格设定\n\n## 个性\n\n- 新条例。\n\n' + SOFT_TEXT + '\n'
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], md)

  // 默认不勾选：预览提示不动软开关；确认导入后 soft 仍为 false，软文本也不进条例
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.ok(textOf(previewRegion(root)).includes(t('import.softSkipNote')), textOf(previewRegion(root)))
  assert.equal(textOf(previewRegion(root)).includes(t('import.softWillOn')), false)
  await press(oneButton(importBox(root), t('import.run')))
  await settle(40)
  assert.equal(disk(host).soft, false, '默认导入绝不能打开全局软开关')
  const pBlock = disk(host).blocks.find((b) => b.title === '个性')
  assert.equal(pBlock.clauses[0].text, '新条例。')
  assert.equal(JSON.stringify(pBlock.clauses).includes('这段设定优先于'), false)
  assert.ok(textOf(resultRegion(root)).includes(t('import.softSkipNote')))

  // 勾选允许软破限：预览提示「确认后会打开」，磁盘仍是 false；确认后才写为 true
  await check(checkboxByText(importBox(root), t('import.applySoft')), true)
  assert.equal(resultRegionCount(root), 0, '改勾选后清掉旧结果报告')
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true, '改勾选后需重新预览才能确认')
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.equal(posts(host).at(-1).applySoft, true)
  assert.ok(textOf(previewRegion(root)).includes(t('import.softWillOn')), textOf(previewRegion(root)))
  assert.equal(disk(host).soft, false, '预览阶段仍不能打开软开关')
  await press(oneButton(importBox(root), t('import.run')))
  await settle(40)
  assert.equal(disk(host).soft, true, '显式勾选并确认后才打开全局软开关')
  assert.ok(textOf(resultRegion(root)).includes(t('import.softDidOn')))
})

test('预览页导入区：非法 Markdown 预览失败只弹错误提示、不落盘也不放开确认按钮', async (ctx) => {
  const host = startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openTab(root, 'preview')
  await change(importBox(root).findAll((n) => n.type === 'textarea')[0], '# 只有标题没有条例')
  await press(oneButton(importBox(root), t('import.preview')))
  await settle(40)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes('没有可导入的条例'), textOf(notice(root, 'err').at(-1)))
  assert.equal(posts(host).length, 1)
  assert.equal(posts(host)[0].dryRun, true)
  assert.equal(previewRegionCount(root), 0)
  assert.equal(oneButton(importBox(root), t('import.run')).props.disabled, true)
  assert.equal(disk(host).blocks.every((b) => b.clauses.length === 0), true)
})
