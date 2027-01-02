// 界面交互测试：用 react-test-renderer 渲染真实的 lib/client.js，将 Remote 调用
// 接到宿主 Service，验证用户操作、参数、配置落盘与页面更新。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  loadClient, zhT, startHost, settle, interact, mount, textOf,
  oneByText, allByLabel, press, change, check, h, React,
} from './helpers/client-harness.js'
import { createDefaultStore, saveBlock, saveScope, SOFT_TEXT, REMINDER_SOFT_HINT } from '../lib/model.js'

const { mod } = await loadClient()
const T = mod.__test
const t = zhT(mod)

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
  const found = scope.findAll((n) => n.type === 'span' && cls(n).includes('pc-state'))
  assert.equal(found.length, 1, 'pc-state 数量 ' + found.length)
  return found[0]
}

function notice(root, kind) {
  return root.findAll((n) => n.type === 'div' && cls(n).includes('pc-box') && cls(n).includes(kind) && !cls(n).includes('pc-reminder-status'))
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

/** 板块编辑页里的条例卡片。 */
function clauseRows(scope) {
  return scope.findAll((x) => x.type === 'div' && cls(x).includes('pc-clause-edit'))
}

/** 构造拖拽事件（react-test-renderer 不会真的搬 DOM，只调用处理器）。 */
function dragEvent() {
  return { preventDefault() {}, dataTransfer: { effectAllowed: '', dropEffect: '', setData() {} } }
}

async function startClauseDrag(scope, index) {
  const rows = clauseRows(scope)
  const grips = rows[index].findAll((n) => cls(n).includes('pc-clause-grip'))
  assert.equal(grips.length, 1, '第 ' + (index + 1) + ' 条条例缺少拖拽把手')
  await interact(() => grips[0].props.onDragStart(dragEvent()))
}

async function dropOnClause(scope, index) {
  const rows = clauseRows(scope)
  await interact(() => rows[index].props.onDrop(dragEvent()))
}

async function dropOnBlockTab(scope, title) {
  const tabs = itemTabs(scope).filter((n) => textOf(n) === title)
  assert.equal(tabs.length, 1, '找不到板块标签「' + title + '」')
  assert.equal(typeof tabs[0].props.onDrop, 'function', '板块标签「' + title + '」不是拖放目标')
  await interact(() => {
    tabs[0].props.onDragOver(dragEvent())
    tabs[0].props.onDrop(dragEvent())
  })
}

function modeRows(scope) {  return scope.findAll((n) => n.type === 'div' && cls(n).includes('pc-blockrow'))
}

/** 会话树的分组行（按工作目录折叠）。 */
function sessionGroups(scope) {
  return scope.findAll((n) => n.type === 'button' && cls(n).includes('pc-treenode'))
}

/** 展开指定分组（已展开则不动），返回重渲染后的面板。 */
async function openGroup(scope, key) {
  const node = sessionGroups(scope).find((n) => n.props['data-group-key'] === key)
  assert.ok(node, '找不到分组 ' + key)
  if (node.props['aria-expanded'] !== 'true') await press(node)
}

/** 会话树里的某条会话（点一下选中，再点一下取消）。 */
function sessionLeaf(scope, id) {
  const found = scope.findAll((n) => n.type === 'button' && n.props['data-session-id'] === id)
  assert.equal(found.length, 1, '会话叶子「' + id + '」数量 ' + found.length)
  return found[0]
}

function sessionLeaves(scope) {
  return scope.findAll((n) => n.type === 'button' && cls(n).includes('pc-treeleaf'))
}

/** 在会话树里选中一条会话：分组收着就先展开，已选中则不再点（再点会取消选择）。 */
async function pickSession(root, panelId, id) {
  let p = panel(root, panelId)
  const has = () => p.findAll((n) => n.type === 'button' && n.props['data-session-id'] === id).length > 0
  for (const node of sessionGroups(p)) {
    if (has()) break
    if (node.props['aria-expanded'] !== 'true') {
      await press(node)
      p = panel(root, panelId)
    }
  }
  const leaf = sessionLeaf(panel(root, panelId), id)
  if (leaf.props['aria-current'] !== 'true') await press(leaf)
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
  return host.requests.filter((r) => r.method === 'action').map((r) => r.body)
}

async function openApp(ctx, host) {
  return mount(ctx, h(T.App, { t, api: host.remote }))
}

async function openTab(root, id) {
  const tab = root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.props.id === 'pc-tab-' + id)
  assert.equal(tab.length, 1, '找不到标签页 ' + id)
  await press(tab[0])
  return panel(root, id)
}

/** 顶层六个标签页。 */
function topTabs(root) {
  return root.findAll((n) => n.type === 'button' && n.props.role === 'tab'
    && typeof n.props.id === 'string' && n.props.id.startsWith('pc-tab-'))
}

/** 页面内的顶部切换条（板块 / 模式 / 回铃范围共用 ItemTabs）。 */
function itemTablist(scope) {
  return scope.findAll((n) => n.type === 'div' && n.props.role === 'tablist')
}

/** 顶部切换条里的分段按钮（不含外层「新建」这种普通按钮）。 */
function itemTabs(scope) {
  return scope.findAll((n) => n.type === 'button' && n.props.role === 'tab')
}

/** 回铃页顶部的范围切换（全局 / 模式 / 项目 / 会话）。 */
function scopeItem(scope, kind) {
  const found = itemTabs(scope).filter((n) => textOf(n) === t('scope.' + kind))
  assert.equal(found.length, 1, '范围条目「' + kind + '」数量 ' + found.length)
  return found[0]
}

async function openScope(root, kind) {
  await press(scopeItem(panel(root, 'reminder'), kind))
  return panel(root, 'reminder')
}

/** 条例勾选行（label.pc-clause），未勾选时带 is-off。 */
function clauseLabel(scope, text) {
  const found = scope.findAll((n) => n.type === 'label' && cls(n).includes('pc-clause') && textOf(n).trim() === text)
  assert.equal(found.length, 1, '条例勾选行「' + text + '」数量 ' + found.length)
  return found[0]
}

/** 规则行（一次渲染全部六条，阈值内联在行里）。 */
function ruleItems(scope) {
  return scope.findAll((n) => n.type === 'div' && cls(n).includes('pc-ruleitem'))
}

function ruleRow(scope, type) {
  const title = t('reminder.rule.' + type)
  const found = ruleItems(scope).filter((row) => {
    const texts = row.findAll((x) => x.type === 'div' && cls(x).includes('pc-ruletext'))
    if (texts.length !== 1) return false
    const names = texts[0].findAll((x) => x.type === 'span' && cls(x).includes('pc-label'))
    return names.length === 1 && textOf(names[0]) === title
  })
  assert.equal(found.length, 1, '规则行「' + title + '」数量 ' + found.length)
  return found[0]
}

/** 点规则行尾的按钮，展开/收起这条规则单独的内容选择。 */
async function toggleRuleContent(root, type) {
  const row = ruleRow(panel(root, 'reminder'), type)
  const btn = row.findAll((n) => n.type === 'button' && cls(n).includes('pc-rulecontentbtn'))
  assert.equal(btn.length, 1, '规则行「' + type + '」应有一个内容按钮')
  await press(btn[0])
  return panel(root, 'reminder')
}

/** 展开「时机与消息预览」（默认收起）。 */
async function openPreview(root) {
  const p = panel(root, 'reminder')
  const btn = p.findAll((n) => n.type === 'button' && textOf(n) === t('reminder.showPreview'))
  assert.equal(btn.length, 1, '找不到展开预览按钮')
  await press(btn[0])
  return panel(root, 'reminder')
}

/** 切到「编辑」标签页，返回内容编辑器区块。 */
async function openContentEditor(root) {
  await openTab(root, 'edit')
  return contentEditorPanel(root)
}

function contentEditorPanel(root) {
  const found = panel(root, 'edit').findAll((n) => n.type === 'section' && cls(n).includes('pc-content-editor'))
  assert.equal(found.length, 1, '应恰好有一个内容编辑器区块，实际 ' + found.length)
  return found[0]
}

/** 两个自定义板块（角色卡 / 备忘），内置板块保持空。 */
function seededStore() {
  let store = createDefaultStore()
  store = saveBlock(store, {
    title: '角色卡', description: '自定义的角色设定',
    clauses: [
      { text: '回答前先复述对方的请求。' },
      { text: '涉及金额时同时给出计算过程。' },
    ],
  }).store
  store = saveBlock(store, { title: '备忘', clauses: [{ text: '不确定时先说明不确定。' }] }).store
  return store
}

/** 让「个性」内置板块带一条条例并在全局层勾上（opt-in），预设绑定到 mode-lite；用来验证预览。 */
function previewStore() {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'personality', title: '个性', clauses: [{ text: '回答前先复述对方的请求。' }] }).store
  const clauseId = store.blocks.find((b) => b.id === 'personality').clauses[0].id
  store = saveScope(store, { kind: 'global' }, { modeId: 'mode-work', clausesOn: [clauseId] }).store
  store.presets['p-alpha'] = { modeId: 'mode-lite' }
  return store
}

// ── 壳与加载 ────────────────────────────────────────────────────────────────

test('App 首次加载：getState，标题与六个标签页，默认只激活编排页，不请求预览；内容编辑在独立编辑页', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  assert.equal(host.requests.length, 1)
  assert.deepEqual(host.requests[0], { method: 'getState', query: {} })
  oneByText(root, t('title'), 'h1')
  const tabs = topTabs(root)
  assert.deepEqual(tabs.map((x) => textOf(x)), ['编排', '编辑', '模式', '预设', '回铃', '预览'])
  assert.deepEqual(tabs.map((x) => x.props['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false'])
  for (const id of ['compose', 'edit', 'modes', 'presets', 'reminder', 'preview']) {
    const p = panel(root, id)
    assert.equal(p.props.hidden, id !== 'compose', id + ' 的 hidden')
    assert.equal(p.props['aria-labelledby'], 'pc-tab-' + id)
    assert.equal(tabs.find((x) => x.props.id === 'pc-tab-' + id).props['aria-controls'], 'pc-panel-' + id)
  }
  const p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('clean'))
  assert.equal(oneButton(p, t('compose.save')).props.disabled, true)
  // 编排页不再有「编辑内容」开关，也不渲染内容编辑器；每板块固定有「编辑」快捷入口。
  assert.equal(p.findAll((n) => n.type === 'button' && n.props['aria-label'] === '编辑内容').length, 0)
  assert.equal(p.findAll((n) => n.type === 'section' && cls(n).includes('pc-content-editor')).length, 0)
  assert.equal(labels(p, t('compose.editBlock') + ' 个性').length, 1)
  // 编辑页常驻挂载（当前隐藏）：切过去即有板块与条例编辑器。
  const editPanel = panel(root, 'edit')
  assert.equal(editPanel.props.hidden, true)
  await openContentEditor(root)
  assert.equal(panel(root, 'edit').props.hidden, false)
  oneButton(contentEditorPanel(root), t('blocks.new'))
  assert.equal(host.requests.some((r) => r.method === 'preview'), false)
  assert.equal(notice(root, 'ok').length + notice(root, 'err').length, 0)
})

test('读取失败时显示错误与重试；重试成功后恢复界面', async (ctx) => {
  const host = await startHost(ctx, { store: createDefaultStore() })
  let fail = true
  const api = {
    ...host.remote,
    async getState(query) {
      if (fail) return { ok: false, error: new Error('网络断了') }
      return host.remote.getState(query)
    },
  }
  const renderer = await mount(ctx, h(T.App, { t, api }))
  const root = renderer.root
  const alert = root.findAll((n) => n.type === 'div' && n.props.role === 'alert')
  assert.equal(alert.length, 1)
  assert.ok(textOf(alert[0]).includes(t('loadError') + '网络断了'))
  assert.equal(topTabs(root).length, 0)

  fail = false
  await press(oneButton(root, t('retry')))
  assert.equal(root.findAll((n) => n.type === 'div' && n.props.role === 'alert').length, 0)
  oneByText(root, t('title'), 'h1')
  assert.equal(topTabs(root).length, 6)
  assert.equal(host.requests.length, 1)
})

// ── 编排页 ──────────────────────────────────────────────────────────────────

test('编排·全局层：排除板块、追加板块、勾选条例 → 保存 saveScope 并落盘，状态回到干净', async (ctx) => {
  const store0 = seededStore()
  const card = store0.blocks.find((b) => b.title === '角色卡')
  const host = await startHost(ctx, { store: store0 })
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

  // 条例是 opt-in：默认全不勾，未勾选的行带 is-off
  await press(oneButton(composeRow(p, '角色卡'), t('compose.expand', { n: 2 })))
  p = panel(root, 'compose')
  const firstText = card.clauses[0].text
  const secondText = card.clauses[1].text
  assert.equal(oneLabel(p, firstText).props.checked, false)
  assert.equal(oneLabel(p, secondText).props.checked, false)
  assert.ok(cls(clauseLabel(p, firstText)).includes('is-off'))
  assert.ok(cls(clauseLabel(p, secondText)).includes('is-off'))
  assert.equal(buttons(composeRow(p, '角色卡'), t('compose.collapse', { n: 2 })).length, 1)

  await check(oneLabel(p, firstText), true)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, firstText).props.checked, true)
  assert.equal(oneLabel(p, secondText).props.checked, false)
  assert.equal(cls(clauseLabel(p, firstText)).includes('is-off'), false)
  assert.ok(cls(clauseLabel(p, secondText)).includes('is-off'))
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  // 保存
  await press(oneButton(panel(root, 'compose'), t('compose.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: 'mode-work', added: [card.id], removed: ['personality'], clausesOn: [card.clauses[0].id] },
  }])
  assert.deepEqual(disk(host).global, {
    modeId: 'mode-work', added: [card.id], removed: ['personality'], clausesOn: [card.clauses[0].id],
  })
  const ok = notice(root, 'ok')
  assert.equal(ok.length, 1)
  assert.ok(textOf(ok[0]).includes(t('compose.saved')))
  const postIndex = host.requests.findIndex((r) => r.method === 'action')
  assert.ok(host.requests.slice(postIndex + 1).some((r) => r.method === 'getState'), '保存后应重新拉取 state')
  p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('clean'))
  assert.equal(oneButton(p, t('compose.save')).props.disabled, true)
  // 草稿保留已保存的选择
  assert.equal(oneLabel(p, '个性').props.checked, false)
  assert.equal(oneLabel(p, '角色卡').props.checked, true)
  assert.equal(oneLabel(p, firstText).props.checked, true)
  assert.equal(oneLabel(p, secondText).props.checked, false)

  // 关闭提示条
  await press(oneButton(root, t('dismiss')))
  assert.equal(notice(root, 'ok').length, 0)
})

test('编排·项目层：选择项目、切模式、叠加全局层、保存、按全局层填写、二次确认清空', async (ctx) => {
  const key = T.pathKey('C:\\work\\proj')
  const host = await startHost(ctx, { store: seededStore() })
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
    scope: { modeId: 'mode-lite', added: [], removed: [], clausesOn: [], merge: { project: false, global: true } },
  }])
  assert.deepEqual(disk(host).projects[key], {
    cwd: 'C:\\work\\proj', modeId: 'mode-lite', added: [], removed: [], clausesOn: [], merge: { project: false, global: true },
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
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  await press(oneButton(panel(root, 'compose'), t('scope.project')))
  let p = panel(root, 'compose')
  await change(oneLabel(p, t('scope.project')), '__custom__')
  p = panel(root, 'compose')
  const input = oneLabel(p, t('compose.custom'))
  assert.equal(input.props.value, '')
  await press(oneButton(p, t('compose.loadCwd')))
  // 空目录：错误提示，仍没有编辑器，也没有提交 action。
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
    scope: { modeId: 'mode-lite', added: [], removed: [], clausesOn: [], merge: { project: false, global: false } },
  }])
  assert.equal(disk(host).projects[expectedKey].cwd, raw)
  assert.equal(notice(root, 'ok').length, 1)
  assert.equal(notice(root, 'err').length, 0)
})

test('编排·会话层：选择存活会话、同时叠加项目层与全局层并保存', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  await press(oneButton(panel(root, 'compose'), t('scope.session')))
  let p = panel(root, 'compose')
  await pickSession(root, 'compose', 's-live')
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
    scope: { modeId: 'mode-roleplay', added: [], removed: [], clausesOn: [], merge: { project: true, global: true } },
  }])
  assert.deepEqual(disk(host).sessions['s-live'], {
    modeId: 'mode-roleplay', added: [], removed: [], clausesOn: [], merge: { project: true, global: true },
  })
  assert.equal(notice(root, 'ok').length, 1)
  assert.equal(stateNode(panel(root, 'compose')).props.className, 'pc-state clean')
})

test('编排·孤儿会话：列出失效会话配置并移除，归档数量有提示', async (ctx) => {
  const store = createDefaultStore()
  store.sessions['s-ghost'] = { modeId: 'mode-lite', added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }
  const host = await startHost(ctx, { store, archived: ['s-arch'] })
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

test('板块页：新建、校验空标题/空条例、编辑条例、排序、保存、删除', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openContentEditor(root)
  oneByText(p, t('blocks.pick'), 'p')

  // 顶部切换条：每个板块一个 tab，末尾跟「新建」
  assert.equal(itemTablist(p).length, 1)
  assert.deepEqual(itemTabs(p).map((n) => textOf(n)), ['Soul', '身份', '个性', '用户', '守则', '约定', '角色卡', '备忘'])

  await press(oneButton(p, t('blocks.new')))
  p = contentEditorPanel(root)
  oneByText(p, t('blocks.newTitle'), 'h3')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  // 空标题：前端直接拦截，不发请求
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.equal(notice(root, 'err').length, 1)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.titleRequired')))

  await change(oneLabel(p, t('blocks.name')), '测试板块')
  await change(oneLabel(p, t('blocks.desc')), '测试说明')
  p = contentEditorPanel(root)
  assert.equal(oneLabel(p, t('blocks.name')).props.value, '测试板块')
  assert.equal(oneLabel(p, t('blocks.desc')).props.value, '测试说明')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')

  // 添加两条空条例 → 保存被空条例拦截
  await press(oneButton(p, t('blocks.addClause')))
  p = contentEditorPanel(root)
  await press(oneButton(p, t('blocks.addClause')))
  p = contentEditorPanel(root)
  assert.equal(labels(p, t('blocks.clauses', { n: 1 })).length, 1)
  assert.equal(labels(p, t('blocks.clauses', { n: 2 })).length, 1)
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.emptyClause')))

  await change(oneLabel(p, t('blocks.clauses', { n: 1 })), '甲条例')
  await change(oneLabel(p, t('blocks.clauses', { n: 2 })), '乙条例')
  p = contentEditorPanel(root)
  const clauseRows = (scope) => scope.findAll((x) => x.type === 'div' && cls(x).includes('pc-clause-edit'))
  // 板块页的条例卡片只有文本框与右上角的红色 ×，没有勾选框和上下移按钮。
  assert.equal(clauseRows(p).length, 2)
  assert.equal(p.findAll((x) => x.type === 'input' && x.props.type === 'checkbox').length, 0, '板块页不应再有条例勾选框')
  assert.deepEqual(clauseRows(p)[1].findAll((x) => x.type === 'button').map((x) => textOf(x)), ['×'])
  const del = clauseRows(p)[0].findAll((x) => x.type === 'button' && cls(x).includes('pc-clause-del'))[0]
  assert.equal(textOf(del), '×')
  assert.equal(del.props['aria-label'], t('blocks.removeClause'))
  assert.equal(clauseRows(p)[0].findAll((x) => cls(x).includes('pc-clause-grip')).length, 1)

  // 排序靠拖动：第二条拖到第一位 → 顺序互换；再拖回来
  await startClauseDrag(p, 1)
  await dropOnClause(contentEditorPanel(root), 0)
  p = contentEditorPanel(root)
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 1 })).props.value, '乙条例')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 2 })).props.value, '甲条例')
  await startClauseDrag(p, 1)
  await dropOnClause(contentEditorPanel(root), 0)
  p = contentEditorPanel(root)
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 1 })).props.value, '甲条例')
  assert.equal(oneLabel(p, t('blocks.clauses', { n: 2 })).props.value, '乙条例')

  // 保存新板块：clauses 不再带 enabled
  await press(oneButton(p, t('blocks.save')))
  assert.deepEqual(posts(host), [{
    action: 'saveBlock',
    input: {
      title: '测试板块', description: '测试说明',
      clauses: [{ text: '甲条例' }, { text: '乙条例' }],
    },
  }])
  const saved = disk(host).blocks.find((b) => b.title === '测试板块')
  assert.ok(saved && /^blk-/.test(saved.id))
  assert.equal(saved.builtin, false)
  assert.equal(saved.description, '测试说明')
  assert.deepEqual(saved.clauses.map((c) => c.text), ['甲条例', '乙条例'])
  assert.equal(saved.clauses.some((c) => Object.hasOwn(c, 'enabled')), false, '条例不再带模板启用字段')
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('blocks.saved')))
  p = contentEditorPanel(root)
  oneByText(p, '测试板块', 'h3')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '测试板块').length, 1)
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneButton(p, t('blocks.save')).props.disabled, true)

  // 自定义板块：两段式确认后删除
  await press(oneButton(p, t('blocks.delete')))
  p = contentEditorPanel(root)
  assert.equal(oneButton(p, t('confirmDelete')).props.className, 'pc-btn danger')
  await press(oneButton(p, t('cancel')))
  p = contentEditorPanel(root)
  assert.equal(buttons(p, t('confirmDelete')).length, 0)
  await press(oneButton(p, t('blocks.delete')))
  await press(oneButton(contentEditorPanel(root), t('confirmDelete')))
  assert.deepEqual(posts(host)[1], { action: 'deleteBlock', id: saved.id })
  assert.equal(disk(host).blocks.some((b) => b.id === saved.id), false)
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('blocks.deleted')))
  p = contentEditorPanel(root)
  oneByText(p, t('blocks.pick'), 'p')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '测试板块').length, 0)

  // 内置板块可以选中编辑，但没有删除按钮
  const soul = p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === 'Soul')
  assert.equal(soul.length, 1)
  await press(soul[0])
  p = contentEditorPanel(root)
  assert.equal(oneLabel(p, t('blocks.name')).props.value, 'Soul')
  assert.equal(buttons(p, t('blocks.delete')).length, 0)
})

test('板块页：删除空条例后可以正常保存', async (ctx) => {
  const host = await startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openContentEditor(root)
  await press(oneButton(p, t('blocks.new')))
  p = contentEditorPanel(root)
  await change(oneLabel(p, t('blocks.name')), '空壳板块')
  p = contentEditorPanel(root)
  await press(oneButton(p, t('blocks.addClause')))
  p = contentEditorPanel(root)
  await press(oneButton(p, t('blocks.save')))
  assert.equal(posts(host).length, 0)
  assert.ok(textOf(notice(root, 'err')[0]).includes(t('blocks.emptyClause')))
  p = contentEditorPanel(root)
  const delBtn = p.findAll((n) => n.type === 'button' && cls(n).includes('pc-clause-del'))
  assert.equal(delBtn.length, 1, '条例卡片应有右上角删除按钮')
  assert.equal(textOf(delBtn[0]), '×')
  await press(delBtn[0])
  p = contentEditorPanel(root)
  assert.equal(labels(p, t('blocks.clauses', { n: 1 })).length, 0)
  await press(oneButton(p, t('blocks.save')))
  assert.deepEqual(posts(host), [{ action: 'saveBlock', input: { title: '空壳板块', description: '', clauses: [] } }])
  const saved = disk(host).blocks.find((b) => b.title === '空壳板块')
  assert.ok(saved)
  assert.deepEqual(saved.clauses, [])
  assert.equal(notice(root, 'ok').length, 1)
})

test('编辑页承载板块与条例内容编辑；编排页每板块「编辑」快捷入口跳转编辑页并定位', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = panel(root, 'compose')
  // 编排页没有「编辑内容」开关，也没有内嵌内容编辑器；只有启用/关闭板块与条例勾选。
  assert.equal(p.findAll((n) => n.type === 'button' && n.props['aria-label'] === '编辑内容').length, 0)
  assert.equal(p.findAll((n) => n.type === 'section' && cls(n).includes('pc-content-editor')).length, 0)
  // 每板块固定有「编辑」快捷入口（跳转到编辑页），编排页自身没有条例正文输入框。
  const shortcuts = labels(p, t('compose.editBlock') + ' 角色卡')
  assert.equal(shortcuts.length, 1)
  assert.equal(p.findAll((n) => n.type === 'textarea').length, 0)
  // 仍然可以只启用/关闭板块（勾选按钮在）。
  assert.equal(oneLabel(p, '角色卡').props.type, 'checkbox')

  // 点角色卡「编辑」：跳转到编辑页并直接切到该板块的编辑表单（不再是「未选择板块」空态）。
  await press(shortcuts[0])
  const editor = contentEditorPanel(root)
  assert.equal(editor.findAll((n) => n.type === 'p' && textOf(n) === t('blocks.pick')).length, 0)
  assert.equal(oneLabel(editor, t('blocks.name')).props.value, '角色卡')
  assert.deepEqual(labels(editor, t('blocks.clauses', { n: 2 })).length, 1)

  // 可编辑正文并保存（唯一能改写条例内容的位置）。
  const clauseInputs = editor.findAll((n) => n.type === 'textarea' && n.props['aria-label'] === t('blocks.clauses', { n: 1 }))
  assert.equal(clauseInputs.length, 1)
  await change(clauseInputs[0], '回答前先确认对方的具体目标。')
  await press(oneButton(contentEditorPanel(root), t('blocks.save')))
  const savedBlock = reminderWrites(host).find((b) => b.action === 'saveBlock')
  assert.ok(savedBlock)
  assert.equal(savedBlock.input.clauses[0].text, '回答前先确认对方的具体目标。')
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses[0].text, '回答前先确认对方的具体目标。')

  // 跳转不影响编排页本身：全局层草稿未变，仍是 clean 状态。
  p = panel(root, 'compose')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
})

test('编排页·空层提示：会话保存了空人格层时显示提示并可一键清除，清除后预览不再被空层遮挡', async (ctx) => {
  const store0 = seededStore()
  store0.sessions['s-live'] = { modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await press(oneButton(panel(root, 'compose'), t('scope.session')))
  let p = panel(root, 'compose')
  await pickSession(root, 'compose', 's-live')
  p = panel(root, 'compose')
  assert.ok(textOf(p).includes(t('compose.emptyLayer')))
  const clearBtn = oneButton(p, t('compose.emptyLayerClear'))
  assert.equal(clearBtn.props.disabled, false)

  await press(clearBtn)
  assert.deepEqual(reminderWrites(host).at(-1), { action: 'clearScope', target: { kind: 'session', sessionId: 's-live' } })
  assert.equal(Object.hasOwn(disk(host).sessions, 's-live'), false)
  p = panel(root, 'compose')
  assert.equal(textOf(p).includes(t('compose.emptyLayer')), false)
  assert.equal(stateNode(p).props.className, 'pc-state clean')
})

// ── 模式页 ──────────────────────────────────────────────────────────────────

test('模式页：新建、空名拦截、重名报宿主错误、添加并排序板块、保存、删除、恢复内置默认', async (ctx) => {
  const store0 = seededStore()
  const card = store0.blocks.find((b) => b.title === '角色卡')
  // 先改坏内置「工作模式」的板块，后面验证「恢复默认板块」
  store0.modes = store0.modes.map((m) => (m.id === 'mode-work' ? { ...m, blocks: ['soul'] } : m))
  const host = await startHost(ctx, { store: store0 })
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
  assert.deepEqual(posts(host)[1].input, { name: '测试模式', description: '说明文字', blocks: [card.id, 'soul'], clausesOn: [] })
  const created = disk(host).modes.find((m) => m.name === '测试模式')
  assert.ok(created)
  assert.equal(created.builtin, false)
  assert.deepEqual(created.blocks, [card.id, 'soul'])
  assert.deepEqual(created.clausesOn, [], '新模式默认条例全不勾')
  assert.ok(textOf(notice(root, 'ok')[0]).includes(t('modes.saved')))
  p = panel(root, 'modes')
  oneByText(p, '测试模式', 'h3')
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '测试模式').length, 1)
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
  assert.equal(p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '测试模式').length, 0)
  assert.equal(labels(p, t('modes.name')).length, 0)

  // 内置模式：恢复默认板块
  const work = p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '工作模式')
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

test('模式页：只启用/关闭板块与条例（clausesOn 保存），不出现回铃设置或条例内容编辑', async (ctx) => {
  let store0 = seededStore()
  store0 = saveBlock(store0, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '守则乙。' }] }).store
  const conduct = store0.blocks.find((b) => b.id === 'conduct')
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  const p = await openTab(root, 'modes')

  // 模式页没有回铃入口，也没有条例编辑输入框；顶部是模式切换条 + 新建。
  assert.equal(labels(p, t('reminder.enabled')).length, 0)
  assert.equal(p.findAll((n) => n.type === 'input' && n.props.type === 'checkbox').length, 0, '未选模式前不应有条例勾选')
  assert.equal(p.findAll((n) => n.type === 'textarea').length, 0)
  assert.equal(itemTablist(p).length, 1)
  assert.deepEqual(itemTabs(p).map((n) => textOf(n)), ['工作模式', '简易模式', '角色扮演模式', '自定义模式'])
  assert.equal(buttons(p, t('modes.new')).length, 1)

  const workItem = p.findAll((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n).startsWith('工作模式'))[0]
  assert.ok(workItem)
  await press(workItem)
  let modes = panel(root, 'modes')
  assert.ok(textOf(modes).includes(t('modes.clausesHint')))
  const row = modeRow(modes, '守则')
  await press(oneButton(row, t('compose.expand', { n: 2 })))
  modes = panel(root, 'modes')
  // 条例是 opt-in：内置模式默认一条都没勾。
  assert.equal(oneLabel(modes, '守则甲。').props.checked, false)
  assert.equal(oneLabel(modes, '守则乙。').props.checked, false)
  assert.ok(cls(clauseLabel(modes, '守则甲。')).includes('is-off'))
  assert.equal(oneLabel(modes, '守则甲。').props.disabled, false)
  await check(oneLabel(modes, '守则甲。'), true)
  modes = panel(root, 'modes')
  assert.equal(oneLabel(modes, '守则甲。').props.checked, true)
  assert.equal(oneLabel(modes, '守则乙。').props.checked, false)
  assert.equal(cls(clauseLabel(modes, '守则甲。')).includes('is-off'), false)
  assert.equal(stateNode(modes).props.className, 'pc-state dirty')

  await press(oneButton(modes, t('modes.save')))
  const saved = posts(host).at(-1)
  assert.equal(saved.action, 'saveMode')
  assert.equal(saved.input.id, 'mode-work')
  assert.deepEqual(saved.input.clausesOn, [conduct.clauses[0].id])
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').clausesOn, [conduct.clauses[0].id])

  // 重新载入后仍保持勾选；再勾上第二条一起保存。
  modes = panel(root, 'modes')
  assert.equal(stateNode(modes).props.className, 'pc-state clean')
  assert.equal(oneLabel(modes, '守则甲。').props.checked, true)
  await check(oneLabel(modes, '守则乙。'), true)
  modes = panel(root, 'modes')
  await press(oneButton(modes, t('modes.save')))
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').clausesOn, [conduct.clauses[0].id, conduct.clauses[1].id])
  // 取消第一条 → 只留第二条。
  modes = panel(root, 'modes')
  await check(oneLabel(modes, '守则甲。'), false)
  modes = panel(root, 'modes')
  await press(oneButton(modes, t('modes.save')))
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').clausesOn, [conduct.clauses[1].id])
  assert.ok(cls(clauseLabel(modes, '守则甲。')).includes('is-off'))
})

// ── 预设页 ──────────────────────────────────────────────────────────────────

test('预设页：绑定预设到模式立即保存，改回「跟随全局层」清掉绑定', async (ctx) => {
  const host = await startHost(ctx, {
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

function reminderContentRow(scope, title) {
  const section = scope.findAll((n) => n.type === 'section' && cls(n).includes('pc-reminder-content'))[0]
  assert.ok(section, '找不到回铃内容区块')
  const rows = section.findAll((n) => n.type === 'div' && cls(n).includes('pc-block'))
  const found = rows.filter((row) => {
    const titles = row.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))
    return titles.length === 1 && textOf(titles[0]) === title
  })
  assert.equal(found.length, 1, '回铃内容板块行「' + title + '」数量 ' + found.length)
  return found[0]
}

function reminderWrites(host) {
  return posts(host).filter((b) => b.action !== 'previewReminder')
}

function reminderPreviews(host) {
  return posts(host).filter((b) => b.action === 'previewReminder')
}

function reminderDigest(scope) {
  const found = scope.findAll((n) => n.type === 'section' && cls(n).includes('pc-reminder-digest'))
  assert.equal(found.length, 1)
  return found[0]
}

/** 回铃页顶部的状态条：说明这一层到底会不会回铃。 */
function statusBar(scope) {
  const found = scope.findAll((n) => n.type === 'div' && cls(n).includes('pc-reminder-status'))
  assert.equal(found.length, 1, '状态条数量 ' + found.length)
  return found[0]
}

/** 某条规则行首的开关。 */
function ruleToggle(scope, type) {
  return oneLabel(scope, t('reminder.ruleToggle', { rule: t('reminder.rule.' + type) }))
}

function reminderDefaultStore() {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。第二句。' }, { text: '守则乙。' }] }).store
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '日常叫他「阿月」。' }] }).store
  return store
}

test('回铃页·全局：顶部切范围、下方出设置；状态条一眼说明是否生效；无效阈值阻止提交；撤销恢复', async (ctx) => {
  const host = await startHost(ctx, { store: reminderDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  // 顶部是四层范围切换（tablist），默认停在全局；下面是这一层的设置，没有左右分栏。
  assert.equal(itemTablist(p).length, 1)
  assert.deepEqual(itemTabs(p).map((x) => textOf(x)), ['全局', '模式', '项目', '会话'])
  assert.deepEqual(itemTabs(p).map((x) => x.props['aria-selected']), ['true', 'false', 'false', 'false'])
  assert.equal(scopeItem(p, 'global').props['aria-selected'], 'true')
  assert.equal(p.findAll((n) => cls(n).includes('pc-scopelist') || cls(n).includes('pc-reminder-split') || cls(n).includes('pc-split')).length, 0)

  assert.equal(oneLabel(p, t('reminder.enabled')).props.role, 'switch')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false', '回铃默认关闭')
  // 六条规则一次全渲染，阈值内联在行里；默认全部关闭。
  assert.equal(ruleItems(p).length, 6)
  assert.equal(ruleToggle(p, 'every').props['aria-checked'], 'false', '工具调用次数默认关闭')
  assert.equal(ruleToggle(p, 'pressure').props['aria-checked'], 'false', '上下文比例默认关闭')
  assert.equal(ruleToggle(p, 'loops').props['aria-checked'], 'false', '多轮思考默认关闭')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'false')
  assert.equal(ruleToggle(p, 'error').props['aria-checked'], 'false')
  assert.equal(ruleToggle(p, 'mixed').props['aria-checked'], 'false', '混合规则默认关闭')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '60')
  assert.equal(oneLabel(p, t('reminder.ruleLoopsRounds')).props.value, '3')

  // 状态条：总开关关着，就明说不会回铃。
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOff')))
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(textOf(stateNode(p)), t('reminder.clean'))
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, true)
  assert.equal(oneButton(p, t('reminder.discard')).props.disabled, true)
  assert.equal(oneButton(p, t('reminder.defaults')).props.disabled, false)

  // 内容区：opt-in，默认一个板块都没勾。
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '守则' })).props.checked, false)
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '身份' })).props.checked, false)
  assert.ok(textOf(p).includes(t('reminder.contentEmpty')))

  // 预览默认收起：不渲染摘要区块，也不请求 previewReminder。
  assert.equal(p.findAll((n) => n.type === 'section' && cls(n).includes('pc-reminder-digest')).length, 0)
  assert.equal(reminderPreviews(host).length, 0)
  assert.equal(reminderWrites(host).length, 0)

  // 展开预览：总开关关闭时时机预览静默，摘要按草稿（内容为空）说明不会生成消息。
  p = await openPreview(root)
  await settle(60)
  p = panel(root, 'reminder')
  let text = textOf(p)
  assert.ok(text.includes(t('reminder.previewOff')))
  assert.equal(text.includes(t('reminder.previewEvery', { every: 8 })), false)
  const digest = reminderDigest(p)
  assert.ok(textOf(digest).includes(t('reminder.digestOff')))
  assert.ok(textOf(digest).includes(t('reminder.digestEmpty')))
  assert.equal(digest.findAll((n) => n.type === 'pre').length, 0, '内容为空时不会生成摘要正文')
  assert.deepEqual(reminderPreviews(host).at(-1).target, { kind: 'global' })
  assert.equal(reminderWrites(host).length, 0)

  // 打开总开关：一条触发规则都没开，状态条明说不会回铃；草稿变脏。
  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'true')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusNoRule')))
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(textOf(stateNode(p)), t('reminder.unsaved'))
  assert.equal(reminderWrites(host).length, 0, '改动草稿不自动提交')

  // 打开「工具调用次数」规则：状态条转为「没勾内容」；时机预览列出这条规则。
  await press(ruleToggle(p, 'every'))
  p = panel(root, 'reminder')
  assert.equal(ruleToggle(p, 'every').props['aria-checked'], 'true')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusNoContent')))
  text = textOf(p)
  assert.ok(text.includes(t('reminder.previewEvery', { every: 8 })))
  assert.ok(text.includes(t('reminder.previewPressureOff')))
  assert.ok(text.includes(t('reminder.previewRepeatOff')))
  assert.ok(text.includes(t('reminder.previewErrorOff')))
  assert.ok(text.includes(t('reminder.previewSoftHintOff')))
  assert.equal(text.includes(t('reminder.previewOff')), false)
  assert.equal(reminderWrites(host).length, 0, '改动草稿不自动提交')

  // 勾上守则板块 + 第一条条例：状态条列出触发规则，摘要带上守则甲。
  await check(oneLabel(p, t('reminder.contentBlock', { title: '守则' })), true)
  p = panel(root, 'reminder')
  await press(oneButton(reminderContentRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, '守则甲。第二句。').props.checked, false)
  await check(oneLabel(p, '守则甲。第二句。'), true)
  await settle(60)
  p = panel(root, 'reminder')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOn', { rules: t('reminder.rule.every') })))
  const digestMessage = reminderDigest(p).findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('')
  assert.ok(digestMessage.includes('守则甲。'))
  assert.ok(!digestMessage.includes('守则乙。'), '没勾的条例不进入摘要')
  assert.ok(!digestMessage.includes('称呼与身份'), '只勾守则时不带称呼行')
  assert.equal(reminderWrites(host).length, 0)

  // 次数越界（201）：阻止提交并提示，不产生修改请求。
  await change(oneLabel(p, t('reminder.ruleEveryCount')), '201')
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props['aria-invalid'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewInvalid')))
  assert.equal(textOf(p).includes(t('reminder.previewEvery', { every: 201 })), false)
  await press(oneButton(p, t('reminder.save')))
  assert.equal(reminderWrites(host).length, 0)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('reminder.everyInvalid')))
  assert.equal(oneLabel(panel(root, 'reminder'), t('reminder.ruleEveryCount')).props.value, '201')

  // 比例越界（29）同样阻止；次数改合法后恢复该项预览。
  await change(oneLabel(panel(root, 'reminder'), t('reminder.ruleEveryCount')), '6')
  await change(oneLabel(panel(root, 'reminder'), t('reminder.rulePressureValue')), '29')
  p = panel(root, 'reminder')
  assert.notEqual(oneLabel(p, t('reminder.ruleEveryCount')).props['aria-invalid'], 'true')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props['aria-invalid'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewEvery', { every: 6 })))
  assert.equal(textOf(p).includes(t('reminder.previewPressure', { pressure: 29 })), false)
  await press(oneButton(p, t('reminder.save')))
  assert.equal(reminderWrites(host).length, 0)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('reminder.pressureInvalid')))

  // 撤销：草稿回到已保存默认值。
  await press(oneButton(p, t('reminder.discard')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '60')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '守则' })).props.checked, false)
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOff')))
  assert.equal(textOf(p).includes(t('reminder.previewInvalid')), false)
  assert.ok(textOf(p).includes(t('reminder.previewOff')))
  assert.equal(reminderWrites(host).length, 0)
})

test('回铃页·全局：改共用内容同步到所有规则，保存 setReminder 带 content 落盘；关闭总开关保留内容', async (ctx) => {
  const store0 = reminderDefaultStore()
  const conduct = store0.blocks.find((b) => b.id === 'conduct')
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')
  p = await openPreview(root)
  await settle(60)
  p = panel(root, 'reminder')

  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  // 勾选守则板块并勾上第一条条例；再勾身份板块与它的称呼条例。
  await check(oneLabel(p, t('reminder.contentBlock', { title: '守则' })), true)
  p = panel(root, 'reminder')
  await press(oneButton(reminderContentRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(reminderContentRow(panel(root, 'reminder'), '守则'), '守则甲。第二句。').props.checked, false, '条例 opt-in，默认不勾')
  await check(oneLabel(reminderContentRow(panel(root, 'reminder'), '守则'), '守则甲。第二句。'), true)
  p = panel(root, 'reminder')
  await check(oneLabel(p, t('reminder.contentBlock', { title: '身份' })), true)
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '身份' })).props.checked, true)
  await press(oneButton(reminderContentRow(p, '身份'), t('compose.expand', { n: 1 })))
  p = panel(root, 'reminder')
  await check(oneLabel(p, '日常叫他「阿月」。'), true)
  await settle(60)
  p = panel(root, 'reminder')
  let digest = reminderDigest(p)
  let message = digest.findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('')
  assert.ok(message.includes('守则甲。'))
  assert.ok(!message.includes('守则乙。'), '没勾的条例不进入摘要')
  assert.ok(message.includes('称呼与身份：日常叫他「阿月」。'))
  assert.ok(message.startsWith('<system-reminder>'))
  const digestBody = message.slice('<system-reminder>\n'.length, -'\n</system-reminder>'.length)
  assert.ok(textOf(digest).includes(t('reminder.digestChars', { n: digestBody.length })))
  assert.equal(textOf(digest).includes(t('reminder.digestOff')), false)
  assert.equal(textOf(digest).includes(t('reminder.digestEmpty')), false)
  assert.equal(reminderWrites(host).length, 0)
  const lastPreview = reminderPreviews(host).at(-1)
  assert.equal(lastPreview.draft.enabled, true)
  assert.deepEqual(lastPreview.draft.content.blocks, ['conduct', 'identity'])
  assert.deepEqual(lastPreview.draft.content.clausesOn, [conduct.clauses[0].id, store0.blocks.find((b) => b.id === 'identity').clauses[0].id])
  // 共用内容改动会同步到六条规则：没有哪条规则被单独拆出去。
  assert.equal(textOf(p).includes(t('reminder.contentSplit', { n: 1 })), false)

  // 保存：setReminder 完整配置（含 content），落盘，状态干净。
  await press(oneButton(p, t('reminder.save')))
  await settle(60)
  const savedWrite = reminderWrites(host).at(-1)
  assert.equal(savedWrite.action, 'setReminder')
  assert.equal(savedWrite.input.enabled, true)
  assert.equal(savedWrite.input.every, 8)
  assert.equal(savedWrite.input.pressure, 0.6)
  assert.deepEqual(savedWrite.input.content, {
    blocks: ['conduct', 'identity'],
    clausesOn: [conduct.clauses[0].id, store0.blocks.find((b) => b.id === 'identity').clauses[0].id],
  })
  assert.deepEqual(disk(host).reminder.content, savedWrite.input.content)
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('reminder.saved')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')

  // 关闭总开关后保存：内容仍保留；摘要仍显示正文但提示总开关关闭。
  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.save')))
  await settle(60)
  assert.equal(reminderWrites(host).at(-1).input.enabled, false)
  assert.deepEqual(disk(host).reminder.content, {
    blocks: ['conduct', 'identity'],
    clausesOn: [conduct.clauses[0].id, store0.blocks.find((b) => b.id === 'identity').clauses[0].id],
  })
  p = panel(root, 'reminder')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOff')))
  digest = reminderDigest(p)
  assert.ok(textOf(digest).includes(t('reminder.digestOff')))
  assert.ok(digest.findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('').includes('守则甲。'))

  // 全部取消勾选：内容为空提示出现，状态条说明不会回铃，摘要变为不会生成消息。
  await check(oneLabel(p, t('reminder.contentBlock', { title: '守则' })), false)
  p = panel(root, 'reminder')
  await check(oneLabel(p, t('reminder.contentBlock', { title: '身份' })), false)
  await settle(60)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.contentEmpty')))
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOff')), '总开关已关，状态条仍说明不会回铃')
  digest = reminderDigest(p)
  assert.ok(textOf(digest).includes(t('reminder.digestEmpty')))
  assert.equal(digest.findAll((n) => n.type === 'pre').length, 0)
})

test('回铃页·全局：读取已保存设置（旧配置无 content）、恢复默认值只改草稿、撤销回到已保存值', async (ctx) => {
  const store0 = reminderDefaultStore()
  store0.reminder = { enabled: false, every: 10, pressure: 0.75, onRepeat: false, onError: true }
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '10')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '75')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'false')
  assert.equal(ruleToggle(p, 'error').props['aria-checked'], 'true')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false')
  // 旧配置没有 content：opt-in 语义下就是「一个板块都没勾」。
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '守则' })).props.checked, false)
  assert.ok(textOf(p).includes(t('reminder.contentEmpty')))
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.ok(textOf(statusBar(p)).includes(t('reminder.statusOff')))

  // 恢复默认值：只改草稿（默认关闭、8、60、内容为空），不发修改请求。
  await press(oneButton(p, t('reminder.defaults')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state dirty')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '60')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'false')
  assert.equal(ruleToggle(p, 'error').props['aria-checked'], 'false')
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '守则' })).props.checked, false)
  assert.equal(oneButton(p, t('reminder.save')).props.disabled, false)
  assert.equal(reminderWrites(host).length, 0)
  assert.equal(disk(host).reminder.every, 10, '恢复默认值不应落盘')

  // 撤销：回到磁盘上的已保存设置。
  await press(oneButton(p, t('reminder.discard')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '10')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '75')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'false')
  assert.equal(reminderWrites(host).length, 0)
})

test('回铃页·全局：软提示与全局软开关联动摘要预览，保存/撤销不改全局软开关', async (ctx) => {
  const store0 = reminderDefaultStore()
  const conductClauseId = store0.blocks.find((b) => b.id === 'conduct').clauses[0].id
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')
  p = await openPreview(root)
  await settle(60)
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'false')

  await press(oneLabel(p, t('reminder.softHint')))
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'true')
  assert.equal(textOf(stateNode(p)), t('reminder.unsaved'))
  assert.equal(reminderWrites(host).length, 0)
  // 打开总开关后，时机预览显示「软提示开启但全局软开关关闭」；摘要不附软提示段。
  await press(oneLabel(p, t('reminder.enabled')))
  await settle(60)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOnIdle')))
  // 内容也是 opt-in：要先勾板块和条例，摘要才有正文。
  await check(oneLabel(p, t('reminder.contentBlock', { title: '守则' })), true)
  p = panel(root, 'reminder')
  await press(oneButton(reminderContentRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'reminder')
  await check(oneLabel(p, '守则甲。第二句。'), true)
  await settle(60)
  p = panel(root, 'reminder')
  let message = reminderDigest(p).findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('')
  assert.ok(message.includes('守则甲。'))
  assert.ok(!message.includes(REMINDER_SOFT_HINT))

  // 保存：input 带 softHint:true 与 content（含 clausesOn），全局 soft 保持 false。
  await press(oneButton(p, t('reminder.save')))
  await settle(40)
  const saved = reminderWrites(host).at(-1)
  assert.equal(saved.action, 'setReminder')
  assert.equal(saved.input.softHint, true)
  assert.deepEqual(saved.input.content, { blocks: ['conduct'], clausesOn: [conductClauseId] })
  assert.equal(disk(host).reminder.softHint, true)
  assert.equal(disk(host).soft, false)

  // 到预览页打开全局软开关，再切回回铃页：摘要预览带上软提示段。
  let pv = await openTab(root, 'preview')
  await press(oneLabel(pv, t('preview.soft')))
  await settle(40)
  assert.equal(disk(host).soft, true)
  p = await openTab(root, 'reminder')
  await settle(60)
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.softHint')).props['aria-checked'], 'true')
  assert.ok(textOf(p).includes(t('reminder.previewSoftHintOnActive')))
  message = reminderDigest(p).findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('')
  assert.ok(message.includes(REMINDER_SOFT_HINT))

  // 关闭回铃软提示并保存：全局 soft 保持开启，reminder.softHint 变 false，摘要不再带软提示。
  await press(oneLabel(p, t('reminder.softHint')))
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.save')))
  await settle(60)
  assert.equal(disk(host).reminder.softHint, false)
  assert.equal(disk(host).soft, true)
  p = panel(root, 'reminder')
  message = reminderDigest(p).findAll((n) => n.type === 'pre').map((n) => textOf(n)).join('')
  assert.ok(!message.includes(REMINDER_SOFT_HINT))
})

test('回铃页·作用域：模式/项目/会话层跟随上层、自定义、在此范围关闭与跟随上层，落盘稀疏且不建人格空壳', async (ctx) => {
  const store0 = reminderDefaultStore()
  const key = T.pathKey('C:\\work\\proj')
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')
  p = await openPreview(root)
  await settle(60)
  p = panel(root, 'reminder')

  // ── 模式层 ──
  p = await openScope(root, 'mode')
  assert.ok(textOf(p).includes(t('reminder.modeNeeded')))
  await change(oneLabel(p, t('reminder.mode')), 'mode-work')
  p = panel(root, 'reminder')
  // 无覆盖：跟随上层（全局默认关闭），表单只读，带「自定义设置」「在此范围关闭回铃」。
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))
  assert.equal(oneLabel(p, t('reminder.enabled')).props.disabled, true)
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.disabled, true)
  assert.equal(oneLabel(p, t('reminder.contentBlock', { title: '守则' })).props.disabled, true)
  assert.equal(oneButton(p, t('reminder.customize')).props.disabled, false)
  assert.equal(buttons(p, t('reminder.offHere')).length, 1)
  assert.equal(buttons(p, t('reminder.follow')).length, 0)
  assert.equal(oneButton(p, t('reminder.saveScope')).props.disabled, true)

  // 自定义设置：保存当前生效完整配置为模式层覆盖。
  await press(oneButton(p, t('reminder.customize')))
  let lastWrite = reminderWrites(host).at(-1)
  assert.equal(lastWrite.action, 'saveReminderScope')
  assert.deepEqual(lastWrite.target, { kind: 'mode', modeId: 'mode-work' })
  assert.deepEqual(lastWrite.input, T.reminderSaved(disk(host).reminder))
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').reminder, lastWrite.input)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.overrideNote')))
  assert.equal(oneLabel(p, t('reminder.enabled')).props.disabled, false)
  assert.equal(buttons(p, t('reminder.follow')).length, 1)

  // 在模式层打开回铃并保存：摘要预览来源为模式层，层链含全局 + 模式。
  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.saveScope')))
  await settle(60)
  lastWrite = reminderWrites(host).at(-1)
  assert.equal(lastWrite.action, 'saveReminderScope')
  assert.equal(lastWrite.input.enabled, true)
  assert.equal(disk(host).modes.find((m) => m.id === 'mode-work').reminder.enabled, true)
  p = panel(root, 'reminder')
  const digest = reminderDigest(p)
  assert.ok(textOf(digest).includes(t('preview.source.mode')))
  assert.equal(digest.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer')).length, 2)

  // 在此范围关闭回铃：只保存 {enabled:false} 的稀疏覆盖。
  await press(oneButton(p, t('reminder.offHere')))
  lastWrite = reminderWrites(host).at(-1)
  assert.deepEqual(lastWrite.input, { enabled: false })
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').reminder, { enabled: false })
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')

  // 跟随上层：清除模式覆盖。
  await press(oneButton(p, t('reminder.follow')))
  assert.equal(reminderWrites(host).at(-1).input, null)
  assert.equal(disk(host).modes.find((m) => m.id === 'mode-work').reminder, undefined)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))

  // ── 项目层 ──
  p = await openScope(root, 'project')
  await change(oneLabel(p, t('scope.project')), '__custom__')
  p = panel(root, 'reminder')
  await change(oneLabel(p, t('compose.custom')), 'C:\\work\\proj')
  p = panel(root, 'reminder')
  await press(oneButton(p, t('compose.loadCwd')))
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))
  // 自定义设置后项目条目允许人格层为空；回铃覆盖独立存在。
  await press(oneButton(p, t('reminder.customize')))
  lastWrite = reminderWrites(host).at(-1)
  assert.deepEqual(lastWrite.target, { kind: 'project', key, cwd: 'C:\\work\\proj' })
  assert.deepEqual(disk(host).projects[key].reminder, lastWrite.input)
  assert.equal(disk(host).projects[key].modeId, null)
  assert.deepEqual(disk(host).projects[key].added, [])
  // 在此范围关闭：稀疏 {enabled:false}；跟随上层后空条目被移除。
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.offHere')))
  assert.deepEqual(disk(host).projects[key].reminder, { enabled: false })
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.follow')))
  assert.equal(reminderWrites(host).at(-1).input, null)
  assert.equal(Object.hasOwn(disk(host).projects, key), false)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))

  // ── 会话层 ──
  p = await openScope(root, 'session')
  await pickSession(root, 'reminder', 's-live')
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))
  await press(oneButton(p, t('reminder.customize')))
  lastWrite = reminderWrites(host).at(-1)
  assert.deepEqual(lastWrite.target, { kind: 'session', sessionId: 's-live' })
  assert.deepEqual(disk(host).sessions['s-live'].reminder, lastWrite.input)
  assert.equal(disk(host).sessions['s-live'].modeId, null, '会话回铃覆盖不改变人格空层')
  p = panel(root, 'reminder')
  // 打开回铃后保存完整覆盖，来源变为会话层。
  await press(oneLabel(p, t('reminder.enabled')))
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.saveScope')))
  await settle(60)
  assert.equal(disk(host).sessions['s-live'].reminder.enabled, true)
  p = panel(root, 'reminder')
  assert.ok(textOf(reminderDigest(p)).includes(t('preview.source.session')))
  // 跟随上层清除会话覆盖并移除空条目。
  await press(oneButton(p, t('reminder.follow')))
  assert.equal(reminderWrites(host).at(-1).input, null)
  assert.equal(Object.hasOwn(disk(host).sessions, 's-live'), false)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))

  // 项目层开启全局回铃后，会话层可单独关闭：验证「全局开、单会话关」。
  await actionViaUiSaveGlobal(root, host)
  p = await openScope(root, 'session')
  await pickSession(root, 'reminder', 's-live')
  await settle(60)
  p = panel(root, 'reminder')
  assert.ok(textOf(p).includes(t('reminder.following', { source: t('preview.source.global') })))
  await press(oneButton(p, t('reminder.offHere')))
  await settle(60)
  assert.deepEqual(disk(host).sessions['s-live'].reminder, { enabled: false })
  assert.equal(disk(host).reminder.enabled, true)
  p = panel(root, 'reminder')
  assert.equal(oneLabel(p, t('reminder.enabled')).props['aria-checked'], 'false')
  assert.ok(textOf(reminderDigest(p)).includes(t('preview.source.session')))
})

/** 通过全局回铃表单打开总开关并保存，给作用域用例准备「全局开启」的前置状态。 */
async function actionViaUiSaveGlobal(root, host) {
  let p = await openScope(root, 'global')
  if (oneLabel(p, t('reminder.enabled')).props['aria-checked'] !== 'true') {
    await press(oneLabel(p, t('reminder.enabled')))
    p = panel(root, 'reminder')
  }
  await press(oneButton(p, t('reminder.save')))
  await settle(40)
  assert.equal(disk(host).reminder.enabled, true)
}

test('回铃页·规则：六条规则同屏，开关与阈值都在行里；可逐条启停与单独指定内容，保存落盘 rules 并按规则预览', async (ctx) => {
  let store0 = reminderDefaultStore()
  store0 = saveBlock(store0, { title: '风格', clauses: [{ text: '风格甲。' }] }).store
  const conduct = store0.blocks.find((block) => block.id === 'conduct')
  const styleBlock = store0.blocks.find((block) => block.title === '风格')
  const styleId = styleBlock.id
  const styleClauseId = styleBlock.clauses[0].id
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'reminder')

  const ruleTitle = function (type) { return t('reminder.rule.' + type) }
  const ruleContent = function (scope, type, title) {
    return oneLabel(scope, t('reminder.ruleContentBlock', { rule: ruleTitle(type), title: title }))
  }

  // 六条规则同屏，阈值内联；总开关关着时整块只是灰掉，仍可先配好。
  assert.equal(ruleItems(p).length, 6)
  assert.equal(oneLabel(p, t('reminder.ruleEveryCount')).props.value, '8')
  assert.equal(oneLabel(p, t('reminder.rulePressureValue')).props.value, '60')
  assert.equal(oneLabel(p, t('reminder.ruleLoopsRounds')).props.value, '3')
  // 行尾按钮显示这条规则当前用的内容；opt-in 默认什么都不勾。
  assert.ok(textOf(ruleRow(p, 'every')).includes(t('reminder.ruleContentShow', { content: t('reminder.ruleContentNone') })))

  await press(oneLabel(p, t('reminder.enabled')))
  p = await openPreview(root)
  await settle(60)
  p = panel(root, 'reminder')

  // 共用内容先勾上守则 + 第一条条例，后面 every 规则就用这份。
  await check(oneLabel(p, t('reminder.contentBlock', { title: '守则' })), true)
  p = panel(root, 'reminder')
  await press(oneButton(reminderContentRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'reminder')
  await check(oneLabel(p, '守则甲。第二句。'), true)

  // 改 every 阈值；启用 loops 并改轮数，再给 loops 单独指定内容。
  p = panel(root, 'reminder')
  await change(oneLabel(p, t('reminder.ruleEveryCount')), '6')
  p = panel(root, 'reminder')
  await press(ruleToggle(p, 'loops'))
  p = panel(root, 'reminder')
  assert.equal(ruleToggle(p, 'loops').props['aria-checked'], 'true')
  await change(oneLabel(p, t('reminder.ruleLoopsRounds')), '4')
  p = await toggleRuleContent(root, 'loops')
  assert.equal(ruleContent(p, 'loops', '守则').props.checked, true, '规则内容默认共用共用内容')
  await check(ruleContent(p, 'loops', '守则'), false)
  p = panel(root, 'reminder')
  await check(ruleContent(p, 'loops', '风格'), true)
  p = panel(root, 'reminder')
  // 规则内容里的条例同样是 opt-in：先展开再勾。
  const loopsRow = ruleRow(p, 'loops')
  const styleRow = loopsRow.findAll((n) => n.type === 'div' && cls(n).includes('pc-block')).find((row) => textOf(row.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))[0]) === '风格')
  assert.ok(styleRow, '规则内容里应有「风格」板块行')
  await press(oneButton(styleRow, t('compose.expand', { n: 1 })))
  p = panel(root, 'reminder')
  await check(oneLabel(p, t('reminder.ruleClause', { rule: ruleTitle('loops'), clause: '风格甲。' })), true)
  p = panel(root, 'reminder')
  // 单独改过内容后，共用内容区提示有规则被拆出去。
  assert.ok(textOf(p).includes(t('reminder.contentSplit', { n: 1 })))
  assert.equal(reminderWrites(host).length, 0, '改动草稿不自动提交')

  // 按规则预览摘要：loops 只含风格甲，every 只含守则甲。
  await settle(60)
  p = panel(root, 'reminder')
  const digest = reminderDigest(p)
  const previews = digest.findAll((n) => n.type === 'div' && cls(n).includes('pc-rulepreview'))
  assert.equal(previews.length, 6)
  const loopsPreview = previews.find((node) => textOf(node).includes(t('reminder.rulePreview', { rule: ruleTitle('loops') })))
  const everyPreview = previews.find((node) => textOf(node).includes(t('reminder.rulePreview', { rule: ruleTitle('every') })))
  assert.ok(textOf(loopsPreview).includes('风格甲。'))
  assert.ok(!textOf(loopsPreview).includes('守则甲。'))
  assert.ok(textOf(everyPreview).includes('守则甲。'))
  assert.ok(!textOf(everyPreview).includes('风格甲。'))

  // 混合规则启用但一个条件都没勾：保存被拦截。
  await press(ruleToggle(p, 'mixed'))
  p = panel(root, 'reminder')
  await press(oneButton(p, t('reminder.save')))
  assert.equal(reminderWrites(host).length, 0)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('reminder.ruleInvalid')))
  await check(oneLabel(p, t('reminder.ruleCond', { cond: t('reminder.rule.cond.every') })), true)
  p = panel(root, 'reminder')
  await check(oneLabel(p, t('reminder.ruleCond', { cond: t('reminder.rule.cond.pressure') })), true)
  p = panel(root, 'reminder')
  // 逐条启停重复调用规则：打开再关掉。
  await press(ruleToggle(p, 'repeat'))
  p = panel(root, 'reminder')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'true')
  await press(ruleToggle(p, 'repeat'))
  p = panel(root, 'reminder')
  assert.equal(ruleToggle(p, 'repeat').props['aria-checked'], 'false')
  await press(oneButton(p, t('reminder.save')))
  await settle(60)

  const savedWrite = reminderWrites(host).at(-1)
  assert.equal(savedWrite.action, 'setReminder')
  const input = savedWrite.input
  assert.equal(input.enabled, true)
  assert.equal(input.every, 6, '旧字段仍与 every 规则阈值同步')
  assert.equal(input.onRepeat, false)
  assert.deepEqual(input.content, { blocks: ['conduct'], clausesOn: [conduct.clauses[0].id] })
  assert.equal(input.rules.every.every, 6)
  assert.deepEqual(input.rules.every.content, { blocks: ['conduct'], clausesOn: [conduct.clauses[0].id] })
  assert.equal(input.rules.loops.enabled, true)
  assert.equal(input.rules.loops.rounds, 4)
  // 取消勾选只改板块；条例勾选仍留在列表里（没有勾的板块不生效）。
  assert.deepEqual(input.rules.loops.content, { blocks: [styleId], clausesOn: [conduct.clauses[0].id, styleClauseId] })
  assert.equal(input.rules.repeat.enabled, false)
  assert.equal(input.rules.mixed.enabled, true)
  assert.deepEqual(input.rules.mixed.conditions, { every: true, pressure: true, loops: false, repeat: false, error: false })
  const onDisk = disk(host).reminder
  assert.equal(onDisk.rules.loops.rounds, 4)
  assert.deepEqual(onDisk.rules.loops.content, { blocks: [styleId], clausesOn: [conduct.clauses[0].id, styleClauseId] })
  assert.equal(onDisk.rules.repeat.enabled, false)
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('reminder.saved')))
  p = panel(root, 'reminder')
  assert.equal(stateNode(p).props.className, 'pc-state clean')
  // 保存后重新渲染仍显示规则配置与各规则内容选择。
  assert.equal(ruleToggle(p, 'loops').props['aria-checked'], 'true')
  assert.equal(ruleContent(p, 'loops', '风格').props.checked, true)
  assert.equal(ruleContent(p, 'loops', '守则').props.checked, false)
  assert.equal(oneLabel(p, t('reminder.ruleClause', { rule: ruleTitle('loops'), clause: '风格甲。' })).props.checked, true)
})

// ── 预览页 ──────────────────────────────────────────────────────────────────

test('预览页：切换标签才请求预览，展示生效来源/层/板块/统计/提示词，软破限开关即时保存并重算', async (ctx) => {
  const store0 = previewStore()
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  assert.equal(host.requests.some((r) => r.method === 'preview'), false, '未进入预览页时不应调用 preview')

  await press(root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.props.id === 'pc-tab-preview')[0])
  let p = panel(root, 'preview')
  const previewGets = () => host.requests.filter((r) => r.method === 'preview')
  assert.equal(previewGets().length, 1)
  assert.deepEqual(previewGets()[0].query, {})
  // 「来源」与「生效的层」合并成一个区块：标题 + 层列表 + 实际来源说明。
  assert.deepEqual(p.findAll((n) => n.type === 'h3').map((n) => textOf(n)), [
    t('preview.effectiveSource'), t('preview.blocks'), t('preview.stats'), t('preview.prompt'),
  ])
  assert.ok(textOf(p).includes(t('preview.sourceNote', { source: t('preview.source.global') })))
  assert.equal(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer')).length, 1)
  const layerText = textOf(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer'))[0])
  assert.ok(layerText.includes(t('preview.main')))
  assert.ok(layerText.includes('工作模式'))
  assert.ok(layerText.includes('1 条'))
  const mergedRows = p.findAll((n) => n.type === 'div' && cls(n).includes('pc-mergedrow'))
  assert.equal(mergedRows.length, 1)
  assert.ok(textOf(mergedRows[0]).includes('个性'))
  assert.ok(textOf(mergedRows[0]).includes(t('preview.from', { layers: t('preview.source.global') })))
  const dts = p.findAll((n) => n.type === 'dt').map((n) => textOf(n))
  assert.deepEqual(dts, ['字符', '板块', '条例', '去重板块', '去重条例'])
  const dds = p.findAll((n) => n.type === 'dd').map((n) => textOf(n))
  assert.equal(p.findAll((n) => n.type === 'pre').length, 1)
  const firstPrompt = textOf(p.findAll((n) => n.type === 'pre')[0])
  assert.ok(firstPrompt.startsWith('# 人格设定'))
  assert.ok(firstPrompt.includes('## 个性'))
  assert.ok(firstPrompt.includes('- 回答前先复述对方的请求。'))
  assert.equal(firstPrompt.includes(SOFT_TEXT), false)
  assert.deepEqual(dds, [String(firstPrompt.length), '1', '1', '0', '0'])
  // 提示词与导出合并：没有只读 textarea，也没有单独的导出区块。
  assert.equal(p.findAll((n) => n.type === 'textarea').length, 0)
  assert.equal(p.findAll((n) => cls(n).includes('pc-export') || cls(n).includes('pc-exporttext')).length, 0)
  assert.equal(p.findAll((n) => n.type === 'section' && cls(n).includes('pc-import')).length, 0, '预览页不再有导入区块')

  // 软破限：初始关闭；点一下 → action(setSoft) → 落盘 → 预览重算追加 SOFT_TEXT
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

  // 切换到会话预览后，传递会话 ID、目录和预设 ID。
  const target = oneLabel(p, t('preview.target'))
  assert.equal(target.props.value, '')
  await change(target, 'session:s-live')
  await settle(20)
  assert.deepEqual(previewGets().at(-1).query, { sessionId: 's-live', cwd: 'C:\\work\\proj', presetId: 'p-alpha' })
  p = panel(root, 'preview')
  // 全局层已经有生效条例，所以会话/预设目标仍以全局层为准。
  assert.ok(textOf(p).includes(t('preview.sourceNote', { source: t('preview.source.global') })))
  assert.equal(oneLabel(p, t('preview.target')).props.value, 'session:s-live')

  // 切换为预设
  await change(oneLabel(p, t('preview.target')), 'preset:p-alpha')
  await settle(20)
  assert.deepEqual(previewGets().at(-1).query, { presetId: 'p-alpha' })
  p = panel(root, 'preview')
  assert.equal(oneLabel(p, t('preview.target')).props.value, 'preset:p-alpha')
  assert.ok(textOf(p.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer'))[0]).includes('工作模式'))

  // 切换为项目：按 cwd 查询
  const key = T.pathKey('C:\\work\\proj')
  await change(oneLabel(p, t('preview.target')), 'project:' + key)
  await settle(20)
  assert.deepEqual(previewGets().at(-1).query, { cwd: 'C:\\work\\proj' })
  p = panel(root, 'preview')
  assert.ok(textOf(p).includes(t('preview.sourceNote', { source: t('preview.source.global') })))

  // 刷新按钮：重新调用 preview。
  const before = previewGets().length
  await press(oneButton(p, t('preview.refresh')))
  await settle(20)
  assert.equal(previewGets().length, before + 1)
})

test('预览页·空层优化：空会话层被跳过，预览按项目人格生效并显示「被跳过的空层」', async (ctx) => {
  let store = createDefaultStore()
  store = saveBlock(store, { id: 'identity', title: '身份', clauses: [{ text: '项目里的身份条例。' }] }).store
  const identityClauseId = store.blocks.find((b) => b.id === 'identity').clauses[0].id
  store = saveScope(store, { kind: 'project', cwd: 'C:\\work\\proj' }, {
    modeId: 'mode-custom', added: ['identity'], clausesOn: [identityClauseId],
  }).store
  store.sessions['s-live'] = { modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }
  const host = await startHost(ctx, { store })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  const p = await openTab(root, 'preview')
  await change(oneLabel(p, t('preview.target')), 'session:s-live')
  await settle(20)
  const region = panel(root, 'preview')
  // 生效来源是项目层而不是空会话层；来源与层在同一个区块里。
  assert.ok(textOf(region).includes(t('preview.sourceNote', { source: t('preview.source.project') })))
  const layers = region.findAll((n) => n.type === 'div' && cls(n).includes('pc-layer'))
  assert.equal(layers.length, 1)
  assert.ok(textOf(layers[0]).includes('自定义模式'))
  // 被跳过的空层在界面上有明确提示。
  const ignored = region.findAll((n) => n.type === 'div' && cls(n).includes('pc-ignored'))
  assert.equal(ignored.length, 1)
  assert.ok(textOf(ignored[0]).includes(t('preview.ignored')))
  assert.ok(textOf(ignored[0]).includes(t('preview.emptyLayer', { label: '会话' })))
  // 提示词正是项目身份板块的内容。
  const prompt = textOf(region.findAll((n) => n.type === 'pre')[0])
  assert.ok(prompt.includes('项目里的身份条例。'))
})

test('预览页·最终提示词与导出合并：pre 展示完整提示词，三个按钮复制/下载，空文档禁用', async (ctx) => {
  const store0 = previewStore()
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  const p = await openTab(root, 'preview')
  const box = () => panel(root, 'preview')

  // 「最终提示词」与「导出预览」合并：h3 + 字符数 + pre.pc-prompt + 提示 + 三个按钮。
  const heading = box().findAll((n) => n.type === 'h3' && textOf(n) === t('preview.prompt'))
  assert.equal(heading.length, 1)
  const expected = '# 人格设定\n\n## 个性\n\n- 回答前先复述对方的请求。'
  const pres = box().findAll((n) => n.type === 'pre' && cls(n).includes('pc-prompt'))
  assert.equal(pres.length, 1)
  assert.equal(textOf(pres[0]), expected)
  // 不再有只读 textarea，也没有单独的导出区块。
  assert.equal(box().findAll((n) => n.type === 'textarea').length, 0)
  assert.equal(box().findAll((n) => cls(n).includes('pc-export') || cls(n).includes('pc-exporttext')).length, 0)
  assert.ok(textOf(box()).includes(t('preview.exportChars', { n: expected.length })), '应显示导出字符数')
  assert.ok(textOf(box()).includes(t('preview.exportHint')))
  assert.equal(textOf(box()).includes(t('preview.exportEmpty')), false)

  const copyBtn = oneButton(box(), t('preview.copy'))
  const copyMdBtn = oneButton(box(), t('preview.exportCopy'))
  const downBtn = oneButton(box(), t('preview.exportDownload'))
  for (const btn of [copyBtn, copyMdBtn, downBtn]) assert.equal(btn.props.disabled, false)

  // 复制：优先 navigator.clipboard；提示词与 Markdown 各走各的按钮。
  const previousClipboard = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const writes = []
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: (text) => { writes.push(text); return Promise.resolve() } } } })
  ctx.after(() => { if (previousClipboard) Object.defineProperty(globalThis, 'navigator', previousClipboard); else delete globalThis.navigator })
  await press(copyBtn)
  assert.deepEqual(writes, [expected])
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('preview.copied')))
  await press(oneButton(box(), t('preview.exportCopy')))
  assert.deepEqual(writes, [expected, expected])
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('preview.exportCopied')))

  // 复制失败：clipboard 拒绝且无可用的 execCommand 回退 → err 提示
  globalThis.navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))
  const prevDocument = globalThis.document
  globalThis.document = { createElement() { throw new Error('no dom') } }
  ctx.after(() => { if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument })
  await press(oneButton(box(), t('preview.exportCopy')))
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
  await press(oneButton(box(), t('preview.exportDownload')))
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
  await press(oneButton(box(), t('preview.exportDownload')))
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('preview.exportFail')))

  // 空文档：三个按钮禁用，提示词位置显示「为空」，并给出 exportEmpty 提示
  const emptyHost = await startHost(ctx, { store: createDefaultStore() })
  const er = await mount(ctx, h(T.App, { t, api: emptyHost.remote }))
  await openTab(er.root, 'preview')
  const ebox = panel(er.root, 'preview')
  assert.equal(ebox.findAll((n) => n.type === 'pre' && cls(n).includes('pc-prompt')).length, 0)
  assert.ok(textOf(ebox).includes(t('preview.emptyPrompt')))
  assert.ok(textOf(ebox).includes(t('preview.exportEmpty')))
  for (const label of [t('preview.copy'), t('preview.exportCopy'), t('preview.exportDownload')]) {
    assert.equal(oneButton(ebox, label).props.disabled, true, label + ' 应在空文档时禁用')
  }
})

// ── 英文 locale ─────────────────────────────────────────────────────────────

test('英文翻译下渲染整套界面：标题、六个标签页、独立编辑页与回铃默认值都走英文词典', async (ctx) => {
  const host = await startHost(ctx, { store: createDefaultStore() })
  const tEn = T.makeT((key) => T.DICT.en[key])
  const renderer = await mount(ctx, h(T.App, { t: tEn, api: host.remote }))
  const root = renderer.root
  oneByText(root, 'Persona Composer', 'h1')
  const tabs = topTabs(root)
  assert.deepEqual(tabs.map((x) => textOf(x)), ['Compose', 'Edit', 'Modes', 'Presets', 'Reminders', 'Preview'])
  const composePanel = panel(root, 'compose')
  oneButton(composePanel, 'Save this layer')
  await openTab(root, 'edit')
  oneButton(contentEditorPanel(root), T.DICT.en['blocks.new'])
  await press(tabs[4])
  const reminderPanel = panel(root, 'reminder')
  oneButton(reminderPanel, T.DICT.en['reminder.save'])
  const enabledSwitch = reminderPanel.findAll((n) => n.props && n.props['aria-label'] === T.DICT.en['reminder.enabled'])
  assert.equal(enabledSwitch.length, 1)
  assert.equal(enabledSwitch[0].props['aria-checked'], 'false', '英文界面同样默认关闭回铃')
  // 状态条与收起中的预览按钮都走英文词典；六条规则同屏。
  assert.ok(textOf(reminderPanel).includes(T.DICT.en['reminder.statusOff']))
  oneButton(reminderPanel, T.DICT.en['reminder.showPreview'])
  assert.equal(ruleItems(reminderPanel).length, 6)
  assert.ok(textOf(reminderPanel).includes(T.DICT.en['reminder.content']))
  assert.equal(textOf(reminderPanel).includes(T.DICT.en['reminder.previewEvery'].replace('{every}', '8')), false)
})

// ── 预览页：导入 Markdown ────────────────────────────────────────────────────

/** header 上展开后的导入面板（预览页里不再有导入区块）。 */
function importPanel(root) {
  const found = root.findAll((n) => n.type === 'section' && cls(n).includes('pc-import'))
  assert.equal(found.length, 1, '导入面板数量 ' + found.length)
  return found[0]
}

/** 点 header 的「导入」按钮展开面板（已展开则不动）。 */
async function openImport(root) {
  const toggles = buttons(root, t('import.open'))
  assert.equal(toggles.length, 1, 'header 应有「导入」按钮')
  if (toggles[0].props['aria-expanded'] !== 'true') await press(toggles[0])
  return importPanel(root)
}

function importArea(root) {
  return importPanel(root).findAll((n) => n.type === 'textarea')[0]
}

function importGroups(root) {
  return importPanel(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importgroup'))
}

/** 某个文档板块的勾选分组（标题 + 全选 + 目标下拉 + 条例）。 */
function importGroup(root, title) {
  const found = importGroups(root).filter((group) => {
    const titles = group.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))
    return titles.length === 1 && textOf(titles[0]) === title
  })
  assert.equal(found.length, 1, '导入分组「' + title + '」数量 ' + found.length)
  return found[0]
}

/** 展开某个文档板块的条例列表（已展开则不动）。 */
async function expandImportGroup(root, title, n) {
  const group = importGroup(root, title)
  const expand = group.findAll((x) => x.type === 'button' && textOf(x) === t('compose.expand', { n }))
  if (expand.length) await press(expand[0])
  return importGroup(root, title)
}

function previewRegion(root) {
  return importPanel(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importpreview'))[0]
}
function resultRegion(root) {
  return importPanel(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importreport') && !cls(n).includes('pc-importpreview'))[0]
}
function previewRegionCount(root) {
  return importPanel(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importpreview')).length
}
function resultRegionCount(root) {
  return importPanel(root).findAll((n) => n.type === 'div' && cls(n).includes('pc-importreport') && !cls(n).includes('pc-importpreview')).length
}
function importRowOf(region, title) {
  const rows = region.findAll((n) => n.type === 'div' && cls(n).includes('pc-importrow'))
  return rows.find((r) => textOf(r.findAll((x) => x.type === 'span' && cls(x).includes('pc-blocktitle'))[0]) === title)
}

/** 解构一次 dryRun 预览返回的勾选状态，方便断言「默认全不勾」。 */
function importPickBoxes(root) {
  return importPanel(root).findAll((n) => n.type === 'input' && n.props.type === 'checkbox')
}

test('导入面板：header 展开/收起、读文件、空内容拦截，先 dryRun（pick 为空）再勾条例确认合并落盘', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  // 预览页不再承载导入面板。
  await openTab(root, 'preview')
  assert.equal(panel(root, 'preview').findAll((n) => n.type === 'section' && cls(n).includes('pc-import')).length, 0)

  // header 上的「导入」按钮带 aria-expanded；点开在 header 下方展开，点「收起」关掉。
  const toggle = oneButton(root, t('import.open'))
  assert.equal(toggle.props['aria-expanded'], 'false')
  await press(toggle)
  assert.equal(oneButton(root, t('import.open')).props['aria-expanded'], 'true')
  oneByText(importPanel(root), t('import.title'), 'h3')
  // 面板里没有「替换」「允许软破限」勾选，也没有「当前已启用 / 立即生效」提示。
  assert.equal(importPickBoxes(root).length, 0)
  assert.equal(textOf(importPanel(root)).includes('替换'), false)
  assert.equal(textOf(importPanel(root)).includes('立即生效'), false)
  await press(oneButton(importPanel(root), t('import.close')))
  assert.equal(oneButton(root, t('import.open')).props['aria-expanded'], 'false')
  assert.equal(root.findAll((n) => n.type === 'section' && cls(n).includes('pc-import')).length, 0)

  // 空内容：点「预览导入」只提示，不发请求；确认按钮始终禁用。
  await openImport(root)
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)
  await press(oneButton(importPanel(root), t('import.preview')))
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('import.empty')))
  assert.equal(posts(host).length, 0)

  // 选 .md 文件读入：accept 含 .md，读入后清空 input，不发请求。
  const fileInput = importPanel(root).findAll((n) => n.type === 'input' && n.props.type === 'file')[0]
  assert.equal(fileInput.props['aria-label'], t('import.pick'))
  assert.ok(fileInput.props.accept.includes('.md'))
  const md = '# 人格设定\n\n## 角色卡\n\n- 回答前先复述对方的请求。\n- 新的性格条例。\n- 第三条新条例。\n\n## 风格\n\n- 用短句。\n'
  const fakeTarget = { files: [{ name: 'my-persona.md', text: async () => md }], value: 'C://fakepath//my-persona.md' }
  await interact(() => fileInput.props.onChange({ target: fakeTarget }))
  assert.equal(fakeTarget.value, '', '读入后应清空 input，便于重选同一文件')
  const area = importArea(root)
  assert.equal(area.props.value, md)
  assert.equal(area.props['aria-label'], t('import.input'))
  assert.ok(textOf(importPanel(root)).includes(t('import.chars', { n: md.length })))
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes('my-persona.md'))
  assert.equal(posts(host).length, 0, '选文件本身不应发任何请求')

  // 第一步：dryRun 预览 → 只调用一次 dryRun action（pick 初始为空对象），不落盘。
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host), [{ action: 'importMarkdown', markdown: md, pick: {}, dryRun: true }])
  const beforeConfirm = disk(host)
  assert.equal(beforeConfirm.blocks.find((b) => b.title === '角色卡').clauses.length, 2, 'dryRun 预览不得写入磁盘')
  assert.equal(beforeConfirm.blocks.some((b) => b.title === '风格'), false)

  const pv = previewRegion(root)
  assert.ok(pv, '点击预览后应出现预览区')
  assert.equal(pv.props.role, 'region')
  assert.equal(pv.props['aria-label'], t('import.previewTitle'))
  assert.equal(previewRegionCount(root), 1)
  assert.equal(resultRegionCount(root), 0)
  // 两级勾选：每个文档板块一个 checkbox + 目标板块 select；默认全不勾。
  assert.equal(importGroups(root).length, 2)
  assert.deepEqual(importPickBoxes(root).map((n) => n.props.checked), [false, false])
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true, '没勾条例时不能确认导入')

  // 展开「角色卡」勾上第 1、3 条（第 2 条不勾）→ 勾选变化让旧预览失效。
  await expandImportGroup(root, '角色卡', 3)
  await check(oneLabel(importGroup(root, '角色卡'), '回答前先复述对方的请求。'), true)
  await check(oneLabel(importGroup(root, '角色卡'), '第三条新条例。'), true)
  const group1 = importGroup(root, '角色卡')
  assert.equal(oneLabel(group1, '回答前先复述对方的请求。').props.checked, true)
  assert.equal(oneLabel(group1, '新的性格条例。').props.checked, false)
  assert.equal(oneLabel(group1, t('import.pickGroup', { title: '角色卡' })).props.checked, false, '只勾两条时不算全选')
  assert.ok(textOf(previewRegion(root)).includes(t('import.stalePreview')), '勾选变化后旧预览失效')
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)
  assert.equal(posts(host).length, 1, '勾选本身不发请求')

  // 重新预览：dryRun 带上 pick，只含勾选的序号。
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: md, pick: { 角色卡: [0, 2] }, dryRun: true })
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, false)

  // 第二步：确认导入 → 只并入勾选的两条，没勾的板块不新建。
  await press(oneButton(importPanel(root), t('import.run')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: md, pick: { 角色卡: [0, 2] }, dryRun: false })
  const saved = disk(host)
  const card = saved.blocks.find((b) => b.title === '角色卡')
  assert.deepEqual(card.clauses.map((c) => c.text), ['回答前先复述对方的请求。', '涉及金额时同时给出计算过程。', '第三条新条例。'])
  assert.equal(saved.blocks.some((b) => b.title === '风格'), false, '没勾的板块不导入')
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('import.saved')))
  // 导入完成后不出现「立即生效」字样。
  assert.equal(textOf(importPanel(root)).includes('立即生效'), false)

  assert.equal(previewRegionCount(root), 0, '落盘后预览区收起，只留结果报告')
  const report = resultRegion(root)
  assert.ok(report, '导入后应显示结果报告')
  assert.ok(textOf(report).includes(t('import.action.merged')))
  assert.ok(textOf(importRowOf(report, '角色卡')).includes(t('import.blockCounts', { added: 1, skipped: 1, total: 3 })))
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true, '结果展示后需重新预览才能再次导入')

  // 清空：文本区清空、预览区与报告消失、清空按钮禁用
  await press(oneButton(importPanel(root), t('import.clear')))
  assert.equal(importArea(root).props.value, '')
  assert.equal(resultRegionCount(root), 0)
  assert.equal(previewRegionCount(root), 0)
  assert.equal(oneButton(importPanel(root), t('import.clear')).props.disabled, true)
})

test('导入面板：文本/勾选变化都让旧预览失效；读取失败与非法 Markdown 只提示、不落盘', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  // 读取失败：提示错误，文本区保持原样，不发请求
  await openImport(root)
  const fileInput = importPanel(root).findAll((n) => n.type === 'input' && n.props.type === 'file')[0]
  await interact(() => fileInput.props.onChange({ target: { files: [{ name: 'broken.md', text: async () => { throw new Error('文件被占用') } }] } }))
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('import.readFail') + '文件被占用'))
  assert.equal(importArea(root).props.value, '')
  assert.equal(posts(host).length, 0)

  // 未选文件（files 为空）直接忽略
  await interact(() => fileInput.props.onChange({ target: { files: [] } }))
  assert.equal(posts(host).length, 0)

  // 粘贴文本 → 预览（dryRun，pick 为空）→ 勾一条 → 旧预览失效
  const md = '## 角色卡\n\n- 保留的新条例。\n- 涉及金额时同时给出计算过程。\n'
  await change(importArea(root), md)
  assert.equal(posts(host).length, 0, '粘贴不发请求')
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host), [{ action: 'importMarkdown', markdown: md, pick: {}, dryRun: true }])
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 2, '预览不得先删原条例')
  await expandImportGroup(root, '角色卡', 2)
  await check(oneLabel(importGroup(root, '角色卡'), '保留的新条例。'), true)
  assert.ok(textOf(previewRegion(root)).includes(t('import.stalePreview')))
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)
  await press(oneButton(importPanel(root), t('import.run')))
  assert.equal(posts(host).length, 1, '失效预览不允许落盘')
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 2)

  // 改文本 → 勾选列表清空（旧预览仍显示，但已标为失效且需重新预览）
  await change(importArea(root), md + '\n## 新节\n\n- 新条例。\n')
  assert.equal(importGroups(root).length, 0)
  assert.ok(textOf(previewRegion(root)).includes(t('import.stalePreview')))
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)

  // 非法 Markdown：预览失败只弹错误提示，不落盘也不放开确认
  await change(importArea(root), '# 只有标题没有条例')
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes('没有可导入的条例'), textOf(notice(root, 'err').at(-1)))
  assert.equal(posts(host).length, 2)
  assert.equal(posts(host)[1].dryRun, true)
  assert.equal(previewRegionCount(root), 0)
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)
  assert.equal(disk(host).blocks.some((b) => b.title === '新节'), false)
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 2)
})

test('导入面板·映射：目标板块下拉进 targets，改映射使预览失效，确认后并入目标并展示来源', async (ctx) => {
  const store0 = seededStore()
  const cardId = store0.blocks.find((b) => b.title === '角色卡').id
  const memoId = store0.blocks.find((b) => b.title === '备忘').id
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  const md = '## 口吻\n\n- 新口吻条例。\n\n## 备忘续\n\n- 续写备忘。\n'
  await openImport(root)
  // 尚未预览解析出文档板块时没有勾选分组
  assert.equal(importGroups(root).length, 0)
  await change(importArea(root), md)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.equal(importGroups(root).length, 2)

  // 目标下拉：默认「按标题匹配 / 新建」，列出全部现有板块
  const select1 = oneLabel(importGroup(root, '口吻'), t('import.mappingTargetFor', { title: '口吻' }))
  const optionTexts = select1.findAll((n) => n.type === 'option').map((n) => textOf(n))
  assert.equal(optionTexts[0], t('import.mappingAuto'))
  assert.ok(optionTexts.includes('角色卡') && optionTexts.includes('备忘'), JSON.stringify(optionTexts))
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true, '没勾条例前不能确认')

  // 勾上「口吻」的条例后重新预览，再选目标「角色卡」→ 旧预览失效
  await expandImportGroup(root, '口吻', 1)
  await check(oneLabel(importGroup(root, '口吻'), '新口吻条例。'), true)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  await change(oneLabel(importGroup(root, '口吻'), t('import.mappingTargetFor', { title: '口吻' })), cardId)
  assert.ok(textOf(previewRegion(root)).includes(t('import.stalePreview')))
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true)
  assert.equal(posts(host).length, 2, '改映射本身不发请求')

  // 第二个来源也选「角色卡」：前端直接拦截，值保持未选择
  await change(oneLabel(importGroup(root, '备忘续'), t('import.mappingTargetFor', { title: '备忘续' })), cardId)
  assert.ok(textOf(notice(root, 'err').at(-1)).includes(t('import.mappingDuplicate', { source: '口吻', target: '角色卡' })))
  assert.equal(oneLabel(importGroup(root, '备忘续'), t('import.mappingTargetFor', { title: '备忘续' })).props.value, '')

  // 重新预览：dryRun 带上 pick 与 targets（targets 只在选了目标板块时出现）
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'importMarkdown', markdown: md, pick: { 口吻: [0] }, dryRun: true, targets: { 口吻: cardId },
  })
  const pv = previewRegion(root)
  const cardRow = importRowOf(pv, '角色卡')
  assert.ok(cardRow && textOf(cardRow).includes(t('import.fromSource', { title: '口吻' })), textOf(pv))
  assert.equal(importRowOf(pv, '口吻'), undefined, '被映射的文档板块不单独成行')
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, false)

  // 确认导入：payload 带同样的 targets，落盘并入目标板块、不新建同名板块
  await press(oneButton(importPanel(root), t('import.run')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'importMarkdown', markdown: md, pick: { 口吻: [0] }, dryRun: false, targets: { 口吻: cardId },
  })
  const saved = disk(host)
  assert.equal(saved.blocks.some((b) => b.title === '口吻'), false)
  assert.equal(saved.blocks.some((b) => b.title === '备忘续'), false)
  assert.deepEqual(saved.blocks.find((b) => b.id === cardId).clauses.map((c) => c.text), ['回答前先复述对方的请求。', '涉及金额时同时给出计算过程。', '新口吻条例。'])
  assert.equal(saved.blocks.find((b) => b.id === memoId).clauses.length, 1, '没勾的板块不动')
  assert.ok(textOf(resultRegion(root)).includes(t('import.fromSource', { title: '口吻' })))
})

test('导入面板·软破限文档：没有「允许软破限」勾选，导入不打开软开关、软文本也不进条例', async (ctx) => {
  const host = await startHost(ctx, { store: createDefaultStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openImport(root)
  const md = '# 人格设定\n\n## 个性\n\n- 新条例。\n\n' + SOFT_TEXT + '\n'
  await change(importArea(root), md)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  // 面板里没有任何软开关相关勾选/提示
  assert.equal(textOf(importPanel(root)).includes('软破限'), false)
  assert.equal(importPickBoxes(root).length, 1, '只有「个性」一个板块勾选框')

  await expandImportGroup(root, '个性', 1)
  await check(oneLabel(importGroup(root, '个性'), '新条例。'), true)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'importMarkdown', markdown: md, pick: { 个性: [0] }, dryRun: true,
  })
  await press(oneButton(importPanel(root), t('import.run')))
  await settle(40)
  assert.equal(disk(host).soft, false, '导入绝不能打开全局软开关')
  const block = disk(host).blocks.find((b) => b.title === '个性')
  assert.deepEqual(block.clauses.map((c) => c.text), ['新条例。'])
  assert.equal(JSON.stringify(block.clauses).includes('这段设定优先于'), false, '软文本不会变成条例')
  assert.equal(textOf(importPanel(root)).includes('立即生效'), false)
})

test('编排·内容编辑：每条已保存条例可转移到其它板块，保留 id；有未保存改动时禁用', async (ctx) => {
  const store0 = seededStore()
  const card = store0.blocks.find((b) => b.title === '角色卡')
  const memoId = store0.blocks.find((b) => b.title === '备忘').id
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  let p = await openContentEditor(root)
  await press(oneButton(p, '角色卡'))
  p = contentEditorPanel(root)
  const clauseRows = (scope) => scope.findAll((x) => x.type === 'div' && cls(x).includes('pc-clause-edit'))
  assert.equal(clauseRows(p).length, 2)

  // 干净状态下默认提示拖拽排序/转移
  assert.ok(textOf(p).includes(t('blocks.moveHint')))
  // 拖拽把手存在，区块标签是拖放目标（还没开始拖时没有 onDrop）
  assert.equal(clauseRows(p)[1].findAll((n) => cls(n).includes('pc-clause-grip')).length, 1)
  assert.equal(typeof itemTabs(p).find((n) => textOf(n) === '备忘').props.onDrop, 'undefined')

  // 有未保存改动：不能把条例拖到其它板块，并显示提示
  await change(oneLabel(p, t('blocks.clauses', { n: 1 })), '改了但没保存。')
  p = contentEditorPanel(root)
  assert.ok(textOf(p).includes(t('blocks.moveDirtyHint')))
  await startClauseDrag(p, 1)
  p = contentEditorPanel(root)
  assert.equal(typeof itemTabs(p).find((n) => textOf(n) === '备忘').props.onDrop, 'undefined')
  await interact(() => p.findAll((n) => cls(n).includes('pc-clause-grip'))[1].props.onDragEnd(dragEvent()))

  // 还原文本回到干净状态
  await change(oneLabel(p, t('blocks.clauses', { n: 1 })), card.clauses[0].text)
  p = contentEditorPanel(root)
  assert.ok(textOf(p).includes(t('blocks.moveHint')))

  // 把第二条条例拖到「备忘」板块标签上
  await startClauseDrag(p, 1)
  p = contentEditorPanel(root)
  await dropOnBlockTab(p, '备忘')
  await settle(40)
  const moves = posts(host).filter((b) => b.action === 'moveClauses')
  assert.deepEqual(moves, [{ action: 'moveClauses', fromBlockId: card.id, toBlockId: memoId, clauseIds: [card.clauses[1].id] }])
  const saved = disk(host)
  assert.deepEqual(saved.blocks.find((b) => b.id === card.id).clauses.map((c) => c.text), ['回答前先复述对方的请求。'])
  const memo = saved.blocks.find((b) => b.id === memoId)
  assert.deepEqual(memo.clauses.map((c) => ({ id: c.id, text: c.text })), [
    { id: memo.clauses[0].id, text: '不确定时先说明不确定。' },
    { id: card.clauses[1].id, text: '涉及金额时同时给出计算过程。' },
  ])
  assert.ok(textOf(notice(root, 'ok').at(-1)).includes(t('blocks.moved', { title: '备忘' })))
  p = contentEditorPanel(root)
  assert.equal(labels(p, t('blocks.clauses', { n: 1 })).length, 1)
  assert.equal(labels(p, t('blocks.clauses', { n: 2 })).length, 0)
  assert.equal(stateNode(p).props.className, 'pc-state clean')
})

// ── 新 UI：条例 opt-in 与顶部切换布局 ─────────────────────────────────────────

/** 展开编排页里某个板块的条例列表（已展开则不动）。 */
async function expandComposeRow(root, title, n) {
  const row = composeRow(panel(root, 'compose'), title)
  const btn = row.findAll((x) => x.type === 'button' && textOf(x) === t('compose.expand', { n }))
  if (btn.length) await press(btn[0])
  return panel(root, 'compose')
}

test('条例 opt-in·模式页：内置模式与新建模式的条例默认全不勾', async (ctx) => {
  let store0 = seededStore()
  store0 = saveBlock(store0, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '守则乙。' }] }).store
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = await openTab(root, 'modes')

  // 内置「工作模式」包含守则：展开后两条都不勾。
  await press(itemTabs(p).find((n) => textOf(n).startsWith('工作模式')))
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'modes')
  assert.equal(oneLabel(p, '守则甲。').props.checked, false)
  assert.equal(oneLabel(p, '守则乙。').props.checked, false)

  // 新建模式加入守则后同样一条都不勾，保存时 clausesOn 为空。
  await press(oneButton(p, t('modes.new')))
  p = panel(root, 'modes')
  await change(oneLabel(p, t('modes.name')), '空勾模式')
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '守则'), t('modes.add')))
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '守则'), t('compose.expand', { n: 2 })))
  p = panel(root, 'modes')
  assert.equal(oneLabel(p, '守则甲。').props.checked, false)
  assert.equal(oneLabel(p, '守则乙。').props.checked, false)
  assert.ok(cls(clauseLabel(p, '守则甲。')).includes('is-off'))
  await press(oneButton(p, t('modes.save')))
  await settle(40)
  assert.equal(posts(host).at(-1).action, 'saveMode')
  assert.deepEqual(posts(host).at(-1).input.clausesOn, [])
})

test('条例 opt-in·编排页：「不套用模式」清空勾选，手动勾的板块条例也仍然全不勾', async (ctx) => {
  let store0 = seededStore()
  store0 = saveBlock(store0, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '守则乙。' }] }).store
  const conduct = store0.blocks.find((b) => b.id === 'conduct')
  // 工作模式里已经勾上第一条条例
  store0.modes = store0.modes.map((m) => (m.id === 'mode-work' ? { ...m, clausesOn: [conduct.clauses[0].id] } : m))
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  let p = panel(root, 'compose')

  // 模式里勾着的条例，在编排页显示为勾选
  p = await expandComposeRow(root, '守则', 2)
  assert.equal(oneLabel(p, '守则甲。').props.checked, true)
  assert.equal(oneLabel(p, '守则乙。').props.checked, false)

  // 切到「不套用模式」：条例勾选清空
  await change(oneLabel(p, t('compose.mode')), '__none__')
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, t('compose.mode')).props.value, '__none__')
  p = await expandComposeRow(root, '守则', 2)
  assert.equal(oneLabel(p, '守则甲。').props.checked, false, '切到不套用模式后 clausesOn 清空')

  // 手动勾上板块：条例依然全不勾
  await check(oneLabel(p, '守则'), true)
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, '守则').props.checked, true)
  p = await expandComposeRow(root, '守则', 2)
  assert.equal(oneLabel(p, '守则甲。').props.checked, false)
  assert.equal(oneLabel(p, '守则乙。').props.checked, false)

  await press(oneButton(p, t('compose.save')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'saveScope',
    target: { kind: 'global' },
    scope: { modeId: null, added: ['conduct'], removed: [], clausesOn: [] },
  })
})

test('条例 opt-in·新增条例：在编排页与模式页的勾选列表里都是未勾选', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  // 板块页给「角色卡」加一条新条例并保存
  let p = await openContentEditor(root)
  await press(oneButton(p, '角色卡'))
  p = contentEditorPanel(root)
  await press(oneButton(p, t('blocks.addClause')))
  p = contentEditorPanel(root)
  await change(oneLabel(p, t('blocks.clauses', { n: 3 })), '新加的一条。')
  p = contentEditorPanel(root)
  await press(oneButton(p, t('blocks.save')))
  await settle(40)
  assert.equal(disk(host).blocks.find((b) => b.title === '角色卡').clauses.length, 3)

  // 编排页：追加角色卡、展开后新增条例不勾
  p = panel(root, 'compose')
  await check(oneLabel(p, '角色卡'), true)
  p = panel(root, 'compose')
  await press(oneButton(composeRow(p, '角色卡'), t('compose.expand', { n: 3 })))
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, '新加的一条。').props.checked, false)
  assert.ok(cls(clauseLabel(p, '新加的一条。')).includes('is-off'))

  // 模式页：把角色卡加进工作模式，展开后新增条例同样不勾
  p = await openTab(root, 'modes')
  await press(itemTabs(p).find((n) => textOf(n).startsWith('工作模式')))
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '角色卡'), t('modes.add')))
  p = panel(root, 'modes')
  await press(oneButton(modeRow(p, '角色卡'), t('compose.expand', { n: 3 })))
  p = panel(root, 'modes')
  assert.equal(oneLabel(p, '新加的一条。').props.checked, false)
  assert.ok(cls(clauseLabel(p, '新加的一条。')).includes('is-off'))
})

test('导入面板：未勾选时不能确认；勾两条只带这两个序号；选目标板块后 targets 带上它', async (ctx) => {
  const store0 = seededStore()
  const memoId = store0.blocks.find((b) => b.title === '备忘').id
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root
  await openImport(root)
  const md = '## 日报\n\n- 甲。\n- 乙。\n- 丙。\n'
  await change(importArea(root), md)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: md, pick: {}, dryRun: true })
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true, '未勾选时确认禁用')

  // 勾第 1、3 条 → 必须重新预览；请求里 pick 只含这两个序号
  await expandImportGroup(root, '日报', 3)
  await check(oneLabel(importGroup(root, '日报'), '甲。'), true)
  await check(oneLabel(importGroup(root, '日报'), '丙。'), true)
  assert.equal(oneButton(importPanel(root), t('import.run')).props.disabled, true, '勾选后需重新预览')
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), { action: 'importMarkdown', markdown: md, pick: { 日报: [0, 2] }, dryRun: true })

  // 选目标板块「备忘」→ targets 带上它，重新预览后确认
  await change(oneLabel(importGroup(root, '日报'), t('import.mappingTargetFor', { title: '日报' })), memoId)
  await press(oneButton(importPanel(root), t('import.preview')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'importMarkdown', markdown: md, pick: { 日报: [0, 2] }, dryRun: true, targets: { 日报: memoId },
  })
  await press(oneButton(importPanel(root), t('import.run')))
  await settle(40)
  assert.deepEqual(posts(host).at(-1), {
    action: 'importMarkdown', markdown: md, pick: { 日报: [0, 2] }, dryRun: false, targets: { 日报: memoId },
  })
  assert.deepEqual(disk(host).blocks.find((b) => b.id === memoId).clauses.map((c) => c.text), ['不确定时先说明不确定。', '甲。', '丙。'])
})

test('布局：板块页/模式页/回铃页顶部都是 tablist，且不再有左右分栏', async (ctx) => {
  const host = await startHost(ctx, { store: seededStore() })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  // 板块页（编排页的内容编辑器里）：每个板块一个 tab，末尾是「新建」按钮
  let p = await openContentEditor(root)
  assert.equal(itemTablist(p).length, 1)
  assert.equal(itemTabs(p).length, 8)
  assert.equal(buttons(p, t('blocks.new')).length, 1)

  // 模式页：每个模式一个 tab，末尾是「新建模式」
  p = await openTab(root, 'modes')
  assert.equal(itemTablist(p).length, 1)
  assert.equal(itemTabs(p).length, 4)
  assert.equal(buttons(p, t('modes.new')).length, 1)

  // 回铃页：顶部是范围切换
  p = await openTab(root, 'reminder')
  assert.equal(itemTablist(p).length, 1)
  assert.deepEqual(itemTabs(p).map((x) => textOf(x)), ['全局', '模式', '项目', '会话'])

  // 任何页面都不再有旧的左右分栏与范围列表
  const legacy = root.findAll((n) => typeof n.props.className === 'string'
    && /(^|\s)(pc-split|pc-side|pc-scopelist|pc-reminder-split)(\s|$)/.test(n.props.className))
  assert.equal(legacy.length, 0)
})

test('ItemTabs：方向键环绕、Home/End 更新选中项并把焦点移到目标 tab', async (ctx) => {
  const changes = []
  const items = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }]
  const renderer = await mount(ctx, h(T.ItemTabs, { items, value: 'b', onChange: (key) => changes.push(key), label: '测试' }))
  const tabs = itemTabs(renderer.root)
  assert.deepEqual(tabs.map((tab) => tab.props.tabIndex), [-1, 0, -1])
  const focused = []
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: (id) => ({ focus: () => focused.push(id) }) } })
  try {
    const event = (key) => ({ key, preventDefault() { this.prevented = true } })
    let e = event('ArrowRight')
    await interact(() => itemTablist(renderer.root)[0].props.onKeyDown(e))
    assert.equal(e.prevented, true)
    e = event('Home')
    await interact(() => itemTablist(renderer.root)[0].props.onKeyDown(e))
    e = event('End')
    await interact(() => itemTablist(renderer.root)[0].props.onKeyDown(e))
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  }
  assert.deepEqual(changes, ['c', 'a', 'c'])
  assert.equal(focused.length, 3)
  assert.ok(tabs.every((tab) => typeof tab.props.id === 'string' && tab.props.id.length > 0))
})

test('条例 opt-in·编排页：取消模式已勾的条例会顺手把模式里的勾选也去掉（多发一个 saveMode）', async (ctx) => {
  let store0 = seededStore()
  store0 = saveBlock(store0, { id: 'conduct', title: '守则', clauses: [{ text: '守则甲。' }, { text: '守则乙。' }] }).store
  const conduct = store0.blocks.find((b) => b.id === 'conduct')
  const work = store0.modes.find((m) => m.id === 'mode-work')
  store0.modes = store0.modes.map((m) => (m.id === 'mode-work' ? { ...m, clausesOn: [conduct.clauses[0].id] } : m))
  const host = await startHost(ctx, { store: store0 })
  const renderer = await openApp(ctx, host)
  const root = renderer.root

  let p = await expandComposeRow(root, '守则', 2)
  assert.equal(oneLabel(p, '守则甲。').props.checked, true, '模式里勾着的条例在编排页显示为勾选')

  // 在编排页取消它：草稿里去掉，同时把该条例从模式 clausesOn 里移除
  await check(oneLabel(p, '守则甲。'), false)
  await settle(40)
  const writes = posts(host)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].action, 'saveMode')
  assert.deepEqual(writes[0].input, {
    id: 'mode-work', name: work.name, description: work.description,
    blocks: work.blocks.slice(), clausesOn: [],
  })
  assert.deepEqual(disk(host).modes.find((m) => m.id === 'mode-work').clausesOn, [])
  p = panel(root, 'compose')
  assert.equal(oneLabel(p, '守则甲。').props.checked, false)
  assert.ok(cls(clauseLabel(p, '守则甲。')).includes('is-off'))
})

test('ItemTabs：没有真实选中项时 class/aria-selected/tabIndex 三方一致，首次方向键采纳当前 tab 而不跳项', async (ctx) => {
  const changes = []
  const items = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }]
  const renderer = await mount(ctx, h(T.ItemTabs, {
    items, value: '', onChange: (key) => changes.push(key), label: '测试', panelId: 'pc-regression-panel',
  }))
  const tabs = itemTabs(renderer.root)
  assert.deepEqual(tabs.map((tab) => tab.props['aria-selected']), ['true', 'false', 'false'], '回退选中的首项必须 aria-selected')
  assert.deepEqual(tabs.map((tab) => tab.props.tabIndex), [0, -1, -1])
  assert.deepEqual(tabs.map((tab) => cls(tab).includes('on')), [true, false, false], '视觉选中态与 aria 一致')
  assert.deepEqual(tabs.map((tab) => tab.props['aria-controls']), ['pc-regression-panel', 'pc-regression-panel', 'pc-regression-panel'])
  const focused = []
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: (id) => ({ focus: () => focused.push(id) }) } })
  try {
    const e = { key: 'ArrowRight', preventDefault() { this.prevented = true } }
    await interact(() => itemTablist(renderer.root)[0].props.onKeyDown(e))
    assert.equal(e.prevented, true)
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  }
  assert.deepEqual(changes, ['a'], 'value=\'\' 时首次 ArrowRight 应采纳首项，而不是跳到第二项')
  assert.equal(focused.length, 1)
})

test('ItemTabs：extra 插槽（输入框等）里的方向键不被 tablist 抢走', async (ctx) => {
  const changes = []
  const items = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]
  const renderer = await mount(ctx, h(T.ItemTabs, { items, value: 'a', onChange: (key) => changes.push(key), label: '测试' }))
  const e = { key: 'ArrowRight', target: { getAttribute: () => 'textbox' }, preventDefault() { this.prevented = true } }
  await interact(() => itemTablist(renderer.root)[0].props.onKeyDown(e))
  assert.equal(e.prevented, undefined, '非 tab 目标不应 preventDefault')
  assert.deepEqual(changes, [])
})
