/**
 * dsh-persona-composer —— 浏览器半侧（手写的 __ModuleLoader__ bundle，无构建步骤）。
 *
 * 在 DSH 设置页注册一栏「人格编排」，六个标签页：
 *   编排 / 板块 / 模式 / 预设 / 回铃 / 预览
 *
 * 所有读写只走本插件宿主注册的同源 JSON 接口 `/api/persona-composer/*`：
 *   GET  /state?session=&preset=&cwd=   读取 store 与元数据
 *   GET  /preview?...                  按已保存配置计算最终提示词
 *   GET  /export?...                   同一份生效组合的完整 Markdown 文档（只读）
 *   POST /action  { action, ... }      所有修改动作
 * 校验规则一条都不在这里重写——宿主会给出可读的错误文案，这里只负责展示。
 * 唯一的例外是提交前的空值提示（标题为空、条例为空），提前拦住免得白跑一趟。
 *
 * 本地草稿：每个编辑区保存自己的 baseline（已保存内容的序列化串），
 * draft 与 baseline 不同即「有未保存的改动」。只有该区域对应的已保存数据
 * 真正变化时才重置草稿，别的标签页保存不会把正在编辑的内容冲掉。
 *
 * @module client.js
 */

window.__ModuleLoader__.load({
  id: 'dsh-persona-composer',
  factory: function (require) {
    const module = { exports: {} }
    const exports = module.exports

    const React = require('react')
    const h = React.createElement
    const Component = React.Component
    const useCallback = React.useCallback
    const useEffect = React.useEffect
    const useMemo = React.useMemo
    const useRef = React.useRef
    const useState = React.useState

    const NS = 'persona-composer'
    const API = '/api/persona-composer'
    const NO_MODE = '__none__'
    const CUSTOM = '__custom__'
    const NEW = '__new__'
    const MAX_PROMPT_CHARS = 40000

    // ── 文案字典（随 ctx.locale.register 注册到 Client locale 服务）──────────────

    const DICT = {
      zh: {
        nav: '人格编排',
        title: '人格编排',
        subtitle: '把人格拆成板块与条例，按全局、项目、会话三层编排；保存后从下一次模型步骤起生效，无需重启。',
        loading: '读取中…',
        reload: '重新载入',
        retry: '重试',
        dismiss: '关闭提示',
        cancel: '取消',
        confirmDelete: '确认删除',
        tabsLabel: '人格编排标签页',
        'tab.compose': '编排',
        'tab.blocks': '板块',
        'tab.modes': '模式',
        'tab.presets': '预设',
        'tab.preview': '预览',
        dirty: '有未保存的改动',
        clean: '与已保存的设置一致',
        busy: '处理中…',
        saved: '已保存，下一次模型步骤起生效。',
        renderError: '这个设置页渲染时出错了：',
        renderHint: '人格注入本身不受影响（注入发生在宿主侧）。把上面这段报错和浏览器控制台里的内容发给我即可定位。',
        loadError: '读取人格配置失败：',

        scopeLabel: '编排层级',
        'scope.global': '全局',
        'scope.project': '项目',
        'scope.session': '会话',
        'compose.project': '项目',
        'compose.chooseProject': '请选择项目…',
        'compose.custom': '手动输入目录…',
        'compose.cwdPlaceholder': '例如 D:\\work\\project',
        'compose.loadCwd': '载入',
        'compose.session': '会话',
        'compose.chooseSession': '请选择存活会话…',
        'compose.sessionEmpty': '没有可单独配置的存活会话（已归档、子代理、已结束的会话不在此列）。',
        'compose.mode': '注入模式',
        'compose.noMode': '不套用模式（只注入下面手动勾选的板块）',
        'compose.mergeGlobal': '叠加全局层',
        'compose.mergeProject': '叠加项目层',
        'compose.mergeHint': '叠加时本层在前，同 id 的板块合并成一节，文本相同的条例只注入一次。',
        'compose.inModeTitle': '模式内的板块',
        'compose.appendTitle': '可追加的板块',
        'compose.appendHint': '这些板块不在所选模式里，勾上即本层追加。',
        'compose.noAppendable': '全部板块都已在所选模式内，没有可追加的。',
        'compose.expand': '展开条例（{n}）',
        'compose.collapse': '收起条例（{n}）',
        'compose.noClauses': '这个板块还没有条例。',
        'compose.templateOff': '模板已停用',
        'compose.inactiveNote': '这个板块在本层未启用；先勾选启用，再调整它的条例。',
        'compose.excluded': '本层排除',
        'compose.append': '追加到本层',
        'compose.addedBadge': '已追加',
        'compose.excludedBadge': '已排除',
        'compose.save': '保存此层',
        'compose.fillGlobal': '按全局层填写',
        'compose.clear': '清空此层',
        'compose.resetGlobal': '恢复全局默认',
        'compose.saved': '此层已保存，下一次模型步骤起生效。',
        'compose.cleared': '此层已清空。',
        'compose.projectNeeded': '请先选择项目，或输入项目目录后点「载入」。',
        'compose.sessionNeeded': '请先选择一个存活会话。',
        'compose.orphanTitle': '孤儿会话设置',
        'compose.orphanHint': '这些会话已不存在（未归档），它们的私有配置不会生效，可在这里移除。',
        'compose.remove': '移除',
        'compose.orphanRemoved': '已移除该孤儿会话的私有配置。',
        'compose.archivedNote': '已归档、子代理、已结束的会话不能单独配置；归档时会自动清理其私有配置。',
        'compose.archivedCount': '已归档会话：{n} 个',
        'compose.nameCol': '板块',
        'compose.controlCol': '本层开关',

        'blocks.new': '＋ 新建板块',
        'blocks.list': '板块列表',
        'blocks.name': '名称',
        'blocks.namePlaceholder': '板块名称',
        'blocks.desc': '说明（可选）',
        'blocks.descPlaceholder': '这个板块放什么',
        'blocks.clauses': '条例（{n}）',
        'blocks.emptyClauses': '还没有条例。点「＋ 添加条例」写第一条。',
        'blocks.clausePlaceholder': '写一条独立条例，例如：回答前先复述对方的请求。',
        'blocks.enabled': '模板启用',
        'blocks.up': '上移',
        'blocks.down': '下移',
        'blocks.removeClause': '删除单条',
        'blocks.addClause': '＋ 添加条例',
        'blocks.save': '保存板块',
        'blocks.delete': '删除',
        'blocks.builtin': '内置',
        'blocks.newTitle': '新建板块',
        'blocks.titleRequired': '请填写板块名称。',
        'blocks.emptyClause': '有条例内容为空：请填写它，或点「删除单条」去掉空条例后再保存。',
        'blocks.saved': '板块已保存。',
        'blocks.deleted': '板块已删除。',
        'blocks.unsaved': '有未保存的改动',
        'blocks.upClause': '上移条例',
        'blocks.downClause': '下移条例',
        'blocks.templateOffHint': '取消「模板启用」后，这条条例在哪里都不注入；编排页的作用域开关是第二道闸。',

        'modes.new': '＋ 新建模式',
        'modes.list': '模式列表',
        'modes.name': '名称',
        'modes.namePlaceholder': '模式名称',
        'modes.desc': '说明（可选）',
        'modes.descPlaceholder': '这个模式适合什么场合',
        'modes.included': '包含的板块（按注入顺序）',
        'modes.includedEmpty': '还没有板块。从下面的「可添加的板块」里添加。',
        'modes.appendable': '可添加的板块',
        'modes.appendableEmpty': '所有板块都已加入。',
        'modes.add': '添加',
        'modes.up': '上移',
        'modes.down': '下移',
        'modes.remove': '移除',
        'modes.save': '保存模式',
        'modes.reset': '恢复默认板块',
        'modes.delete': '删除模式',
        'modes.builtin': '内置',
        'modes.newTitle': '新建模式',
        'modes.nameRequired': '请填写模式名称。',
        'modes.saved': '模式已保存。',
        'modes.deleted': '模式已删除。',
        'modes.resetDone': '已恢复默认板块。',
        'modes.unsaved': '有未保存的改动',
        'modes.missingBlock': '（板块已删除）',
        'modes.builtinNote': '内置模式可以改名称、说明与板块顺序，也可以「恢复默认板块」；不能删除。',
        'modes.customNote': '自定义模式可以自由增删；仍被编排层或预设引用时，宿主会拒绝删除并列出被谁使用。',

        'presets.follow': '跟随全局层（不单独绑定）',
        'presets.hint': '选择后立即保存。生效顺序：会话层 → 项目层 → 预设绑定 → 全局层——会话有私有设置或所在目录有项目层时，预设绑定不生效。',
        'presets.empty': '没有发现 Agent 预设。',
        'presets.missing': '（当前预设列表里没有它）',
        'presets.saved': '预设绑定已保存。',
        'presets.columnPreset': '预设',
        'presets.columnMode': '绑定模式',

        'preview.target': '预览对象',
        'preview.global': '全局默认',
        'preview.sessionGroup': '某个会话',
        'preview.projectGroup': '某个项目',
        'preview.presetGroup': '某个预设',
        'preview.soft': '末尾软破限',
        'preview.softHint': '开启后在最终提示词末尾追加软破限段落；全局生效，不随层变化。改动即保存。',
        'preview.softSaved': '末尾软破限已保存。',
        'preview.copy': '复制提示词',
        'preview.copied': '已复制提示词。',
        'preview.copyFail': '复制失败，请手动选择提示词文本复制。',
        'preview.refresh': '刷新预览',
        'preview.loading': '正在计算预览…',
        'preview.error': '预览失败：',
        'preview.source': '来源',
        'preview.source.session': '会话层',
        'preview.source.project': '项目层',
        'preview.source.preset': '预设绑定',
        'preview.source.global': '全局层',
        'preview.source.none': '无',
        'preview.layers': '生效的层',
        'preview.main': '主层',
        'preview.merged': '叠加',
        'preview.modeNone': '不套用模式',
        'preview.noLayers': '没有任何层生效。',
        'preview.blocks': '合并后的板块',
        'preview.noBlocks': '当前组合不会注入任何板块或条例。',
        'preview.from': '来自：{layers}',
        'preview.count': '{n} 条',
        'preview.stats': '统计',
        'preview.stat.chars': '字符',
        'preview.stat.blocks': '板块',
        'preview.stat.clauses': '条例',
        'preview.stat.dedupedBlocks': '去重板块',
        'preview.stat.dedupedClauses': '去重条例',
        'preview.truncated': '提示词超过 40,000 字符上限，已截断后续内容。',
        'preview.emptyPrompt': '最终提示词为空：当前组合里没有任何启用的条例。',
        'preview.prompt': '最终提示词',
        'preview.livePreview': '预览按已保存的配置计算；未保存的草稿请先保存。',
        'preview.export': '导出预览（Markdown）',
        'preview.exportHint': '完整的 Markdown 文档：保留板块标题与列表结构，开启软破限时附录在末尾，且不受 40,000 字符截断。只读，不会改动任何配置；草稿请先保存再导出。',
        'preview.exportCopy': '复制 Markdown',
        'preview.exportCopied': '已复制 Markdown。',
        'preview.exportDownload': '下载 .md',
        'preview.exportDownloaded': '已开始下载 {filename}。',
        'preview.exportFail': '下载失败，请重试或复制文本。',
        'preview.exportChars': '{n} 字符',
        'preview.exportEmpty': '（空文档：当前没有可导出的内容）',
        'import.title': '导入 Markdown',
        'import.hint': '把 Markdown 人格文档导回人格库：选一个 .md 文件，或把全文粘贴到下面，先点「预览导入」查看改动，确认无误后再点「确认导入」写入。文档里的「## 标题」作为板块名、「- 条例」作为条例；同名板块（不区分大小写）默认合并并跳过重复条例。注意：同名并入已启用板块的内容会在下一次模型步骤立即生效，只有新建的自定义板块不会自动加入模式。',
        'import.pick': '选择 Markdown 文件…',
        'import.file': '已读入：{name}',
        'import.picked': '已读入 {name}（{n} 字符）。检查无误后点「预览导入」查看将发生的改动。',
        'import.readFail': '读取文件失败：',
        'import.input': '待导入的 Markdown',
        'import.placeholder': '在此粘贴 Markdown 全文，例如以「## 个性」开头的板块与「- 条例」列表…',
        'import.replace': '替换同名板块的条例',
        'import.replaceHint': '勾选后以文档为准：同名板块里文档没有的条例会被删除（文字相同的保留原 id 与启停状态）。不勾选只追加新条例。',
        'import.applySoft': '允许软破限段落打开全局软开关',
        'import.applySoftHint': '默认不勾选：即使文档末尾带有软破限段落（SOFT_TEXT），导入也只改板块条例、不动全局软开关。勾选后若文档带该段落会打开软开关（导入从不关闭已开启的软开关）。',
        'import.preview': '预览导入',
        'import.previewing': '正在预览…',
        'import.run': '确认导入',
        'import.clear': '清空',
        'import.empty': '请先选择 Markdown 文件或粘贴内容。',
        'import.saved': '已导入 Markdown，下一次模型步骤起生效。',
        'import.chars': '{n} 字符',
        'import.previewTitle': '导入预览（尚未写入）',
        'import.reportTitle': '导入结果',
        'import.stalePreview': '内容、选项或预览对象已修改，请重新点击「预览导入」后再确认导入。',
        'import.activeScopeHint': '下方「当前已启用」按本页上方选择的预览对象计算；未选对象时按全局默认计算。',
        'import.summary': '新建板块 {created} · 更新板块 {updated} · 新增条例 {added} · 跳过重复 {skipped} · 删除条例 {removed}',
        'import.softSkipNote': '文档末尾带有软破限段落，但未勾选「允许软破限段落打开全局软开关」：本次导入不会改动全局软开关。',
        'import.softWillOn': '文档末尾带有软破限段落且已勾选允许：确认导入后会打开全局软开关（当前为关闭）。',
        'import.softDidOn': '已按勾选打开全局软开关（当前已开启）。',
        'import.softAlreadyOn': '全局软开关原本已开启，本次保持开启。',
        'import.activeWarn': '注意：板块 {titles} 在当前范围已启用，导入的改动会在下一次模型步骤立即生效。',
        'import.activeGlobalWarn': '提示：板块 {titles} 在全局默认编排中已启用（叠加全局层的会话或项目也会立即生效）。',
        'import.activeBadge': '当前已启用',
        'import.unchangedNote': '这次没有改动任何板块。',
        'import.action.created': '新建',
        'import.action.merged': '合并',
        'import.action.replaced': '替换',
        'import.action.unchanged': '无变化',
        'import.blockCounts': '新增 {added} · 跳过 {skipped} · 删除 {removed} · 现有 {total} 条',
        'blocks.pick': '从左侧选择一个板块，或点「＋ 新建板块」开始。',
        'presets.missingMode': '（绑定的模式已不存在）',

        'tab.reminder': '回铃',
        'reminder.title': '任务途中回铃',
        'reminder.intro': '长任务途中按下面的阈值，向对话追加一条执守摘要提醒；它不修改最终提示词，也不会出现在「预览」页的提示词文本里。',
        'reminder.enabled': '启用回铃',
        'reminder.enabledHint': '总开关。关闭后间隔、压力、重复调用和报错都不再回铃，下面的阈值会原样保留。',
        'reminder.every': '工具调用间隔（次）',
        'reminder.everyHint': '每 5–12 次直接工具调用回铃一次。',
        'reminder.pressure': '上下文压力阈值（%）',
        'reminder.pressureHint': '上下文占用达到 30–90 的整数百分比时，在下一轮模型步骤前回铃；每轮最多一次。',
        'reminder.onRepeat': '重复调用时回铃',
        'reminder.onRepeatHint': '连续以相同工具和参数调用时立即回铃，然后重新计数。',
        'reminder.onError': '工具报错时回铃',
        'reminder.onErrorHint': '同一段连续报错只在第一次报错时回铃；下一次成功调用后重新计数。',
        'reminder.softHint': '回铃附带软提示',
        'reminder.softHintHint': '默认关闭。打开后，仅当全局软开关也已开启时，每条回铃额外附上一句软提示（仍需有生效守则才回铃）。关闭时回铃只带守则与称呼摘要；全局软开关不受此项影响，仍照常写进系统提示词。',
        'reminder.save': '保存回铃设置',
        'reminder.saved': '回铃设置已保存，下一次模型步骤起生效。',
        'reminder.defaults': '恢复默认值',
        'reminder.discard': '撤销改动',
        'reminder.clean': '与已保存的回铃设置一致',
        'reminder.unsaved': '有未保存的改动',
        'reminder.everyInvalid': '工具调用间隔需为 5–12 的整数。',
        'reminder.pressureInvalid': '上下文压力阈值需为 30–90 的整数（百分比）。',
        'reminder.preview': '回铃时机预览',
        'reminder.previewHint': '按当前草稿实时预览；保存后才会生效。',
        'reminder.previewOff': '总开关已关闭：任务途中不会追加任何执守提醒（阈值仍按草稿保留）。',
        'reminder.previewEvery': '工具间隔：每 {every} 次直接工具调用回铃一次。',
        'reminder.previewPressure': '上下文压力：占用达到 {pressure}% 时，在下一轮模型步骤前回铃，每轮最多一次。',
        'reminder.previewRepeatOn': '重复调用：连续以相同工具和参数调用时立即回铃。',
        'reminder.previewRepeatOff': '重复调用：不因重复调用回铃。',
        'reminder.previewErrorOn': '工具报错：连续报错只在第一次报错时回铃。',
        'reminder.previewErrorOff': '工具报错：不因工具报错回铃。',
        'reminder.previewSoftHintOff': '软提示：回铃不附带软提示，软开关只通过系统提示词生效。',
        'reminder.previewSoftHintOnActive': '软提示：全局软开关已开启，每条回铃会附带一句软提示。',
        'reminder.previewSoftHintOnIdle': '软提示：本开关已打开，但全局软开关当前关闭，暂不附带（到「预览」页打开全局软开关后生效）。',
        'reminder.previewNote': '只有当前生效的守则不为空时才会回铃；子代理与嵌套调用不计入。',
        'reminder.previewInvalid': '有字段填写无效，修正后才能保存并按新阈值回铃。',
      },

      en: {
        nav: 'Persona Composer',
        title: 'Persona Composer',
        subtitle: 'Split a persona into blocks and individually switchable clauses, compose them per global, project and session layer. Saved changes apply from the next model step, no restart needed.',
        loading: 'Loading…',
        reload: 'Reload',
        retry: 'Retry',
        dismiss: 'Dismiss',
        cancel: 'Cancel',
        confirmDelete: 'Delete anyway',
        tabsLabel: 'Persona Composer tabs',
        'tab.compose': 'Compose',
        'tab.blocks': 'Blocks',
        'tab.modes': 'Modes',
        'tab.presets': 'Presets',
        'tab.preview': 'Preview',
        dirty: 'Unsaved changes',
        clean: 'Matches the saved settings',
        busy: 'Working…',
        saved: 'Saved. It applies from the next model step.',
        renderError: 'This settings page failed to render: ',
        renderHint: 'Persona injection itself is unaffected (it happens on the host side). Send the error above together with the browser console output to locate the cause.',
        loadError: 'Failed to load persona settings: ',

        scopeLabel: 'Layer',
        'scope.global': 'Global',
        'scope.project': 'Project',
        'scope.session': 'Session',
        'compose.project': 'Project',
        'compose.chooseProject': 'Choose a project…',
        'compose.custom': 'Enter a directory manually…',
        'compose.cwdPlaceholder': 'e.g. D:\\work\\project',
        'compose.loadCwd': 'Load',
        'compose.session': 'Session',
        'compose.chooseSession': 'Choose a live session…',
        'compose.sessionEmpty': 'No live session can be configured individually (archived, subagent and ended sessions are excluded).',
        'compose.mode': 'Injection mode',
        'compose.noMode': 'No mode (only inject the blocks ticked below)',
        'compose.mergeGlobal': 'Merge the global layer',
        'compose.mergeProject': 'Merge the project layer',
        'compose.mergeHint': 'Merged layers come after this one; blocks with the same id are combined and identical clause texts are injected only once.',
        'compose.inModeTitle': 'Blocks in the mode',
        'compose.appendTitle': 'Blocks you can append',
        'compose.appendHint': 'These blocks are not in the selected mode. Tick one to append it to this layer.',
        'compose.noAppendable': 'Every block is already in the selected mode; nothing to append.',
        'compose.expand': 'Show clauses ({n})',
        'compose.collapse': 'Hide clauses ({n})',
        'compose.noClauses': 'This block has no clauses yet.',
        'compose.templateOff': 'Disabled in template',
        'compose.inactiveNote': 'This block is not active in this layer. Enable it above before adjusting its clauses.',
        'compose.excluded': 'Exclude in this layer',
        'compose.append': 'Append to this layer',
        'compose.addedBadge': 'Appended',
        'compose.excludedBadge': 'Excluded',
        'compose.save': 'Save this layer',
        'compose.fillGlobal': 'Copy global layer',
        'compose.clear': 'Clear this layer',
        'compose.resetGlobal': 'Restore global defaults',
        'compose.saved': 'Layer saved. It applies from the next model step.',
        'compose.cleared': 'Layer cleared.',
        'compose.projectNeeded': 'Choose a project first, or enter a directory and press Load.',
        'compose.sessionNeeded': 'Choose a live session first.',
        'compose.orphanTitle': 'Orphan session settings',
        'compose.orphanHint': 'These sessions no longer exist (and are not archived). Their private settings never take effect and can be removed here.',
        'compose.remove': 'Remove',
        'compose.orphanRemoved': 'Removed the private settings of that orphan session.',
        'compose.archivedNote': 'Archived, subagent and ended sessions cannot be configured individually; archived sessions lose their private settings automatically.',
        'compose.archivedCount': 'Archived sessions: {n}',
        'compose.nameCol': 'Block',
        'compose.controlCol': 'This layer',

        'blocks.new': '＋ New block',
        'blocks.list': 'Blocks',
        'blocks.name': 'Name',
        'blocks.namePlaceholder': 'Block name',
        'blocks.desc': 'Description (optional)',
        'blocks.descPlaceholder': 'What belongs in this block',
        'blocks.clauses': 'Clauses ({n})',
        'blocks.emptyClauses': 'No clauses yet. Click “＋ Add clause” to write the first one.',
        'blocks.clausePlaceholder': 'Write one standalone clause. For example: restate the request before answering.',
        'blocks.enabled': 'Enabled in template',
        'blocks.up': 'Up',
        'blocks.down': 'Down',
        'blocks.removeClause': 'Delete this clause',
        'blocks.addClause': '＋ Add clause',
        'blocks.save': 'Save block',
        'blocks.delete': 'Delete',
        'blocks.builtin': 'Built-in',
        'blocks.newTitle': 'New block',
        'blocks.titleRequired': 'Enter a block name.',
        'blocks.emptyClause': 'Some clauses are empty: fill them in or delete them before saving.',
        'blocks.saved': 'Block saved.',
        'blocks.deleted': 'Block deleted.',
        'blocks.unsaved': 'Unsaved changes',
        'blocks.upClause': 'Move clause up',
        'blocks.downClause': 'Move clause down',
        'blocks.templateOffHint': 'A clause disabled in the template is never injected anywhere; the scope switch on the Compose tab is a second gate.',

        'modes.new': '＋ New mode',
        'modes.list': 'Modes',
        'modes.name': 'Name',
        'modes.namePlaceholder': 'Mode name',
        'modes.desc': 'Description (optional)',
        'modes.descPlaceholder': 'When is this mode a good fit',
        'modes.included': 'Included blocks (injection order)',
        'modes.includedEmpty': 'No blocks yet. Add some from “Blocks you can add” below.',
        'modes.appendable': 'Blocks you can add',
        'modes.appendableEmpty': 'Every block is already included.',
        'modes.add': 'Add',
        'modes.up': 'Up',
        'modes.down': 'Down',
        'modes.remove': 'Remove',
        'modes.save': 'Save mode',
        'modes.reset': 'Restore default blocks',
        'modes.delete': 'Delete mode',
        'modes.builtin': 'Built-in',
        'modes.newTitle': 'New mode',
        'modes.nameRequired': 'Enter a mode name.',
        'modes.saved': 'Mode saved.',
        'modes.deleted': 'Mode deleted.',
        'modes.resetDone': 'Default blocks restored.',
        'modes.unsaved': 'Unsaved changes',
        'modes.missingBlock': '(block deleted)',
        'modes.builtinNote': 'Built-in modes can be renamed and reordered, and their blocks restored to defaults; they cannot be deleted.',
        'modes.customNote': 'Custom modes can be edited freely; while a scope or preset still references one, the host refuses to delete it and lists its users.',

        'presets.follow': 'Follow the global layer (no own binding)',
        'presets.hint': 'A choice is saved immediately. Resolution order: session layer → project layer → preset binding → global layer. A preset binding is ignored once the session has private settings or its directory has a project layer.',
        'presets.empty': 'No agent presets were discovered.',
        'presets.missing': '(not in the current preset list)',
        'presets.saved': 'Preset binding saved.',
        'presets.columnPreset': 'Preset',
        'presets.columnMode': 'Bound mode',

        'preview.target': 'Preview target',
        'preview.global': 'Global default',
        'preview.sessionGroup': 'A session',
        'preview.projectGroup': 'A project',
        'preview.presetGroup': 'A preset',
        'preview.soft': 'Trailing soft guardrail',
        'preview.softHint': 'When on, the soft guardrail paragraph is appended to the end of the final prompt. It is global and does not vary per layer. Toggling saves immediately.',
        'preview.softSaved': 'Soft guardrail setting saved.',
        'preview.copy': 'Copy prompt',
        'preview.copied': 'Prompt copied.',
        'preview.copyFail': 'Copy failed. Select the prompt text and copy it manually.',
        'preview.refresh': 'Refresh preview',
        'preview.loading': 'Computing preview…',
        'preview.error': 'Preview failed: ',
        'preview.source': 'Source',
        'preview.source.session': 'Session layer',
        'preview.source.project': 'Project layer',
        'preview.source.preset': 'Preset binding',
        'preview.source.global': 'Global layer',
        'preview.source.none': 'None',
        'preview.layers': 'Active layers',
        'preview.main': 'Primary',
        'preview.merged': 'Merged',
        'preview.modeNone': 'No mode',
        'preview.noLayers': 'No layer is active.',
        'preview.blocks': 'Merged blocks',
        'preview.noBlocks': 'This composition injects no blocks or clauses.',
        'preview.from': 'From: {layers}',
        'preview.count': '{n} clauses',
        'preview.stats': 'Stats',
        'preview.stat.chars': 'Characters',
        'preview.stat.blocks': 'Blocks',
        'preview.stat.clauses': 'Clauses',
        'preview.stat.dedupedBlocks': 'Deduplicated blocks',
        'preview.stat.dedupedClauses': 'Deduplicated clauses',
        'preview.truncated': 'The prompt exceeds the 40,000 character limit; the remainder was truncated.',
        'preview.emptyPrompt': 'The final prompt is empty: no clause is enabled in this composition.',
        'preview.prompt': 'Final prompt',
        'preview.livePreview': 'The preview is computed from saved settings only; save drafts first.',
        'preview.export': 'Export preview (Markdown)',
        'preview.exportHint': 'The complete Markdown document: keeps block headings and list structure, appends the soft guardrail when it is on, and is never cut off at 40,000 characters. Read-only; it changes no settings. Save drafts first.',
        'preview.exportCopy': 'Copy Markdown',
        'preview.exportCopied': 'Markdown copied.',
        'preview.exportDownload': 'Download .md',
        'preview.exportDownloaded': 'Download of {filename} started.',
        'preview.exportFail': 'Download failed. Try again or copy the text.',
        'preview.exportChars': '{n} characters',
        'preview.exportEmpty': '(empty document: nothing to export yet)',
        'import.title': 'Import Markdown',
        'import.hint': 'Import a Markdown persona document back into the library: pick a .md file, or paste the full text below, then press “Preview import” to inspect the changes before “Confirm import” writes them. Each “## heading” becomes a block and each “- clause” a clause; blocks with the same title (case-insensitive) are merged by default and duplicate clauses are skipped. Note: merging into an already enabled block applies on the next model step; only newly created custom blocks are not added to any mode automatically.',
        'import.pick': 'Choose a Markdown file…',
        'import.file': 'Loaded: {name}',
        'import.picked': 'Loaded {name} ({n} characters). Press “Preview import” to review what would change.',
        'import.readFail': 'Could not read the file: ',
        'import.input': 'Markdown to import',
        'import.placeholder': 'Paste the Markdown here, e.g. blocks starting with “## Personality” and “- clause” lists…',
        'import.replace': 'Replace clauses in blocks with the same title',
        'import.replaceHint': 'When checked the document wins: clauses missing from a matching block are deleted (identical text keeps its id and enabled state). Leave unchecked to only append new clauses.',
        'import.applySoft': 'Allow soft-guardrail section to turn on the global soft switch',
        'import.applySoftHint': 'Unchecked by default: even if the document ends with the soft-guardrail paragraph (SOFT_TEXT), import only changes block clauses and leaves the global soft switch untouched. When checked, that section turns the soft switch on (import never turns it off).',
        'import.preview': 'Preview import',
        'import.previewing': 'Previewing…',
        'import.run': 'Confirm import',
        'import.clear': 'Clear',
        'import.empty': 'Choose a Markdown file or paste some content first.',
        'import.saved': 'Markdown imported. It applies from the next model step.',
        'import.chars': '{n} characters',
        'import.previewTitle': 'Import preview (not saved yet)',
        'import.reportTitle': 'Import report',
        'import.stalePreview': 'Content, options or the preview target changed. Press “Preview import” again before confirming.',
        'import.activeScopeHint': '“Enabled here” below is evaluated against the preview target chosen above on this page, or the global default when none is chosen.',
        'import.summary': 'New blocks {created} · Updated blocks {updated} · Clauses added {added} · Duplicates skipped {skipped} · Clauses removed {removed}',
        'import.softSkipNote': 'The document ends with a soft-guardrail section, but turning on the soft switch is not allowed by the checkbox: this import leaves the global soft switch unchanged.',
        'import.softWillOn': 'The document contains a soft-guardrail section and the checkbox is enabled: confirming will turn on the global soft switch (currently off).',
        'import.softDidOn': 'Turned on the global soft switch as requested (now on).',
        'import.softAlreadyOn': 'The global soft switch was already on and stays on.',
        'import.activeWarn': 'Heads up: block(s) {titles} are enabled in the current scope, so imported changes apply from the next model step.',
        'import.activeGlobalWarn': 'Note: block(s) {titles} are enabled in the global default composition (also applies to sessions or projects that merge the global layer).',
        'import.activeBadge': 'Enabled here',
        'import.unchangedNote': 'This import changed nothing.',
        'import.action.created': 'New',
        'import.action.merged': 'Merged',
        'import.action.replaced': 'Replaced',
        'import.action.unchanged': 'Unchanged',
        'import.blockCounts': '+{added} · skipped {skipped} · removed {removed} · {total} total',
        'blocks.pick': 'Pick a block on the left, or start with “＋ New block”.',
        'presets.missingMode': '(the bound mode no longer exists)',

        'tab.reminder': 'Reminders',
        'reminder.title': 'Task-midway reminders',
        'reminder.intro': 'During long tasks, append a short reminder of the active conduct rules at the thresholds below. It leaves the final prompt unchanged and never appears in the prompt text on the Preview tab.',
        'reminder.enabled': 'Enable reminders',
        'reminder.enabledHint': 'Master switch. When off, interval, pressure, repeated-call and error reminders all stay silent; the thresholds below are kept as they are.',
        'reminder.every': 'Tool-call interval (calls)',
        'reminder.everyHint': 'Remind once every 5–12 direct tool calls.',
        'reminder.pressure': 'Context pressure threshold (%)',
        'reminder.pressureHint': 'When context usage reaches this whole-number percentage (30–90), remind before the next model step; at most once per turn.',
        'reminder.onRepeat': 'Remind on repeated calls',
        'reminder.onRepeatHint': 'Remind immediately when the same tool is called again with the same arguments, then restart the count.',
        'reminder.onError': 'Remind on tool errors',
        'reminder.onErrorHint': 'Remind only on the first error of a consecutive error streak; the streak restarts after a successful call.',
        'reminder.softHint': 'Include soft hint in reminders',
        'reminder.softHintHint': 'Off by default. When enabled, each reminder appends a short soft hint — only while the global soft switch is also on (reminders still require active conduct rules). When off, reminders carry only conduct and address summaries; the global soft switch is unaffected and still applies through the system prompt.',
        'reminder.save': 'Save reminder settings',
        'reminder.saved': 'Reminder settings saved. They apply from the next model step.',
        'reminder.defaults': 'Restore defaults',
        'reminder.discard': 'Discard changes',
        'reminder.clean': 'Matches the saved reminder settings',
        'reminder.unsaved': 'Unsaved changes',
        'reminder.everyInvalid': 'The tool-call interval must be a whole number from 5 to 12.',
        'reminder.pressureInvalid': 'The context pressure threshold must be a whole-number percentage from 30 to 90.',
        'reminder.preview': 'Reminder preview',
        'reminder.previewHint': 'Previewed live from the current draft; it applies only after you save.',
        'reminder.previewOff': 'The master switch is off: no conduct reminder will be appended during tasks (thresholds are kept in the draft).',
        'reminder.previewEvery': 'Tool interval: remind once every {every} direct tool calls.',
        'reminder.previewPressure': 'Context pressure: at {pressure}% usage or above, remind before the next model step, at most once per turn.',
        'reminder.previewRepeatOn': 'Repeated calls: remind immediately when the same tool is called again with the same arguments.',
        'reminder.previewRepeatOff': 'Repeated calls: never remind because of repeated calls.',
        'reminder.previewErrorOn': 'Tool errors: remind only on the first error of a consecutive error streak.',
        'reminder.previewErrorOff': 'Tool errors: never remind because of tool errors.',
        'reminder.previewSoftHintOff': 'Soft hint: reminders do not include the soft hint; the soft switch applies only via the system prompt.',
        'reminder.previewSoftHintOnActive': 'Soft hint: the global soft switch is on, so each reminder includes the soft hint.',
        'reminder.previewSoftHintOnIdle': 'Soft hint: this switch is on, but the global soft switch is currently off, so reminders omit it until you turn the global soft switch on in Preview.',
        'reminder.previewNote': 'Reminders fire only when the active conduct rules are non-empty; subagents and nested calls do not count.',
        'reminder.previewInvalid': 'Some fields are invalid; fix them before saving to apply the new thresholds.',
      },
    }

    // ── 纯辅助（可在 node 里直接测）─────────────────────────────────────────

    function messageOf(error) {
      if (!error) return ''
      if (typeof error.message === 'string' && error.message) return error.message
      return String(error)
    }

    function formatText(text, vars) {
      if (!vars) return text
      return String(text).replace(/\{(\w+)\}/g, function (match, name) {
        return vars[name] === undefined || vars[name] === null ? match : String(vars[name])
      })
    }

    function dictLookup(dict, key) {
      if (!dict || typeof dict !== 'object') return undefined
      const table = dict.zh && typeof dict.zh === 'object' ? dict.zh : null
      if (table && typeof table[key] === 'string') return table[key]
      const en = dict.en && typeof dict.en === 'object' ? dict.en : null
      if (en && typeof en[key] === 'string') return en[key]
      return undefined
    }

    /** 文案翻译：优先走 Client locale 服务，缺失或返回 key 时退回内置字典，再自己做占位符插值。 */
    function makeT(translate) {
      return function t(key, vars) {
        let text
        if (typeof translate === 'function') {
          try { text = translate(key, vars) } catch (error) { text = undefined }
        }
        if (typeof text !== 'string' || text === '' || text === key) {
          const fallback = dictLookup(DICT, key)
          if (typeof fallback === 'string') text = fallback
        }
        if (typeof text !== 'string') text = key
        return formatText(text, vars)
      }
    }

    function readJson(res) {
      return res.text().then(function (text) {
        let data = null
        try { data = text === '' ? null : JSON.parse(text) } catch (error) { data = null }
        if (!res.ok) {
          const error = new Error(data && data.error ? data.error : ('HTTP ' + res.status))
          error.status = res.status
          throw error
        }
        if (data && data.ok === false) throw new Error(data.error || 'HTTP ' + res.status)
        return data ? data.data : null
      })
    }

    function apiGet(path) {
      return fetch(API + path, { cache: 'no-store', credentials: 'same-origin' }).then(readJson)
    }

    function apiPost(action, payload) {
      const body = Object.assign({ action: action }, payload || {})
      return fetch(API + '/action', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(readJson)
    }

    function copyText(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(text).then(function () { return true }, function () { return fallbackCopy(text) })
        }
      } catch (error) { /* fall through */ }
      return Promise.resolve(fallbackCopy(text))
    }

    function fallbackCopy(text) {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        ta.style.top = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        ta.remove()
        return ok === true
      } catch (error) { return false }
    }

    /** 把文本存成文件（Blob + 临时 <a download>）；没有 DOM 时返回 false。 */
    function saveTextFile(text, filename) {
      try {
        if (typeof document === 'undefined' || typeof Blob === 'undefined') return false
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false
        const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        try {
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          a.style.display = 'none'
          document.body.appendChild(a)
          a.click()
          if (typeof a.remove === 'function') a.remove()
          return true
        } finally {
          setTimeout(function () {
            try { URL.revokeObjectURL(url) } catch (error) { /* already revoked */ }
          }, 0)
        }
      } catch (error) { return false }
    }

    /** 读入用户选择的 Markdown 文件：优先 Blob.text()，旧浏览器退回 FileReader。 */
    function readMarkdownFile(file) {
      return Promise.resolve().then(function () {
        if (!file) throw new Error('no file')
        if (typeof file.text === 'function') return file.text()
        if (typeof FileReader !== 'undefined') {
          return new Promise(function (resolve, reject) {
            const reader = new FileReader()
            reader.onload = function () { resolve(reader.result) }
            reader.onerror = function () { reject(reader.error || new Error('read failed')) }
            reader.readAsText(file)
          })
        }
        throw new Error('file reading is not supported')
      }).then(function (value) {
        return typeof value === 'string' ? value : String(value == null ? '' : value)
      })
    }

    /** 把宿主返回的导入报告收成稳定的数字计数，缺字段按 0 处理。 */
    function importReportCounts(report) {
      const source = report && typeof report === 'object' ? report : {}
      const count = function (value) { return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0 }
      return {
        created: count(source.createdBlocks),
        updated: count(source.updatedBlocks),
        added: count(source.addedClauses),
        skipped: count(source.skippedClauses),
        removed: count(source.removedClauses),
      }
    }

    /** 与宿主 model.js 的 normalizePathKey 保持一致的项目目录比较键。 */
    function pathKey(value) {
      if (typeof value !== 'string') return ''
      const key = value.trim().replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
      return /^[a-z]:\/$/.test(key) ? key : key.replace(/\/+$/, '')
    }

    function findBlock(store, id) {
      if (!store || !Array.isArray(store.blocks)) return undefined
      for (const block of store.blocks) if (block && block.id === id) return block
      return undefined
    }

    function findMode(store, id) {
      if (!store || !Array.isArray(store.modes)) return undefined
      for (const mode of store.modes) if (mode && mode.id === id) return mode
      return undefined
    }

    function modeBlocks(store, modeId) {
      const mode = modeId ? findMode(store, modeId) : null
      return mode && Array.isArray(mode.blocks) ? mode.blocks : []
    }

    /** 本层 draft 实际启用的板块顺序：模式内（去掉 removed）在前，追加的 added 在后。 */
    function effectiveBlocks(store, draft) {
      const inMode = modeBlocks(store, draft.modeId)
      const out = []
      for (const id of inMode) if (draft.removed.indexOf(id) === -1 && findBlock(store, id) && out.indexOf(id) === -1) out.push(id)
      for (const id of draft.added) if (findBlock(store, id) && out.indexOf(id) === -1) out.push(id)
      return out
    }

    function emptyScopeDraft() {
      return { modeId: null, added: [], removed: [], clausesOff: [], merge: { project: false, global: false } }
    }

    function draftFromScope(scope) {
      const value = scope && typeof scope === 'object' ? scope : {}
      return {
        modeId: typeof value.modeId === 'string' && value.modeId ? value.modeId : null,
        added: Array.isArray(value.added) ? value.added.slice() : [],
        removed: Array.isArray(value.removed) ? value.removed.slice() : [],
        clausesOff: Array.isArray(value.clausesOff) ? value.clausesOff.slice() : [],
        merge: {
          project: !!(value.merge && value.merge.project === true),
          global: !!(value.merge && value.merge.global === true),
        },
      }
    }

    /** 参与「已保存 / 有未保存改动」比较的规范形。全局层没有 merge。 */
    function canonicalScope(kind, draft) {
      const value = draft && typeof draft === 'object' ? draft : {}
      const out = {
        modeId: typeof value.modeId === 'string' && value.modeId ? value.modeId : null,
        added: Array.isArray(value.added) ? value.added.slice() : [],
        removed: Array.isArray(value.removed) ? value.removed.slice() : [],
        clausesOff: Array.isArray(value.clausesOff) ? value.clausesOff.slice() : [],
      }
      if (kind !== 'global') {
        out.merge = {
          project: !!(value.merge && value.merge.project === true),
          global: !!(value.merge && value.merge.global === true),
        }
      }
      return out
    }

    /**
     * 把 draft 收拾成 model.saveScope 会保留的样子（与宿主规则一致）：
     *   - modeId 必须存在，否则视作「不套用模式」；
     *   - added 只留不在模式内的板块；removed 只留模式内的板块；
     *   - 各自去重、保序；clausesOff 去重。
     * 这一步不做「删板块时顺带清 clausesOff」之外的裁剪，免得已保存数据一显示就被判脏。
     */
    function sanitizeScopeDraft(store, draft, kind) {
      const base = draftFromScope(draft)
      const modeId = base.modeId && findMode(store, base.modeId) ? base.modeId : null
      const inMode = modeBlocks(store, modeId)
      const added = []
      for (const id of base.added) if (typeof id === 'string' && findBlock(store, id) && inMode.indexOf(id) === -1 && added.indexOf(id) === -1) added.push(id)
      const removed = []
      for (const id of base.removed) if (typeof id === 'string' && inMode.indexOf(id) !== -1 && removed.indexOf(id) === -1) removed.push(id)
      const clausesOff = []
      for (const id of base.clausesOff) if (typeof id === 'string' && clausesOff.indexOf(id) === -1) clausesOff.push(id)
      return {
        modeId,
        added,
        removed,
        clausesOff,
        merge: kind === 'global' ? { project: false, global: false } : { project: base.merge.project, global: base.merge.global },
      }
    }

    function savedScopeOf(store, target) {
      if (!store || !target) return null
      if (target.kind === 'global') return store.global || null
      if (target.kind === 'project') return store.projects && store.projects[target.key] ? store.projects[target.key] : null
      if (target.kind === 'session') return store.sessions && store.sessions[target.sessionId] ? store.sessions[target.sessionId] : null
      return null
    }

    function blockDraftOf(block) {
      if (!block) return { title: '', description: '', clauses: [] }
      return {
        title: block.title || '',
        description: block.description || '',
        clauses: (block.clauses || []).map(function (clause) {
          return { id: clause.id, text: clause.text, enabled: clause.enabled !== false }
        }),
      }
    }

    function modeDraftOf(mode) {
      if (!mode) return { name: '', description: '', blocks: [] }
      return { name: mode.name || '', description: mode.description || '', blocks: (mode.blocks || []).slice() }
    }

    function sourceLabel(t, source) {
      if (source === 'session') return t('preview.source.session')
      if (source === 'project') return t('preview.source.project')
      if (source === 'preset') return t('preview.source.preset')
      if (source === 'global') return t('preview.source.global')
      return t('preview.source.none')
    }

    function previewQuery(target, store, meta) {
      if (typeof target !== 'string' || target === '') return ''
      if (target.indexOf('session:') === 0) return 'session=' + encodeURIComponent(target.slice(8))
      if (target.indexOf('preset:') === 0) return 'preset=' + encodeURIComponent(target.slice(7))
      if (target.indexOf('project:') === 0) {
        const key = target.slice(8)
        let cwd = ''
        const projects = meta && Array.isArray(meta.projects) ? meta.projects : []
        for (const project of projects) if (project && project.key === key) cwd = project.cwd || ''
        if (!cwd && store && store.projects && store.projects[key]) cwd = store.projects[key].cwd || ''
        return 'cwd=' + encodeURIComponent(cwd || key)
      }
      return ''
    }

    /** 把预览页 query 串转成 importMarkdown 可带的 session/preset/cwd 字段，用于判断板块是否已在该范围启用。 */
    function previewQueryBody(queryString) {
      const out = {}
      if (typeof queryString !== 'string' || queryString === '') return out
      try {
        const params = new URLSearchParams(queryString)
        const keys = ['session', 'preset', 'cwd']
        for (let i = 0; i < keys.length; i++) {
          const value = params.get(keys[i])
          if (value) out[keys[i]] = value
        }
      } catch (error) { /* malformed query: fall back to global default */ }
      return out
    }

    // ── 错误边界（React 只认 class 的 getDerivedStateFromError）────────────────

    class PersonaComposerBoundary extends Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error: error }
      }

      componentDidCatch(error) {
        try { console.error('[dsh-persona-composer] 设置页渲染失败：', error) } catch (ignored) { /* console unavailable */ }
      }

      render() {
        if (this.state.error !== null) {
          const t = typeof this.props.t === 'function' ? this.props.t : makeT(null)
          const message = messageOf(this.state.error) || 'Unknown error'
          return h('div', { className: 'pc-root' },
            h('h1', { className: 'pc-title' }, t('title')),
            h('div', { className: 'pc-box err', role: 'alert' }, t('renderError') + message),
            h('p', { className: 'pc-hint' }, t('renderHint')))
        }
        return this.props.children
      }
    }

    function LocaleBoundary(props) {
      const state = useState(0)
      const bump = state[1]
      useEffect(function () {
        const locale = props.locale
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        let off
        try {
          off = locale.subscribe(function () { bump(function (n) { return n + 1 }) })
        } catch (error) { off = undefined }
        return function () {
          if (typeof off === 'function') {
            try { off() } catch (error) { /* already disposed */ }
          }
        }
      }, [props.locale, bump])
      return h(App, { t: props.t })
    }

    // ── 壳：加载、重载、动作执行、提示条、标签页 ───────────────────────────────

    const TABS = ['compose', 'blocks', 'modes', 'presets', 'reminder', 'preview']

    function App(props) {
      const t = props.t
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [tab, setTab] = useState('compose')
      const alive = useRef(true)

      useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])

      const refresh = useCallback(function () {
        setLoading(true)
        return apiGet('/state')
          .then(function (next) {
            if (!alive.current) return
            setData(next)
            setLoadError('')
          })
          .catch(function (error) {
            if (alive.current) setLoadError(messageOf(error))
          })
          .then(function () { if (alive.current) setLoading(false) })
      }, [])

      useEffect(function () { refresh() }, [refresh])

      const notify = useCallback(function (kind, text) {
        if (alive.current) setNotice({ kind: kind, text: text })
      }, [])

      const run = useCallback(function (action, payload, okText, after) {
        setBusy(true)
        return apiPost(action, payload)
          .then(function (res) {
            if (!alive.current) return res
            if (res && res.store) {
              setData(function (prev) { return prev ? Object.assign({}, prev, { store: res.store }) : prev })
            }
            if (okText) setNotice({ kind: 'ok', text: okText })
            if (typeof after === 'function') after(res)
            // 静默刷新元数据（会话/预设/项目列表）；存储以刚返回的 store 为准。
            apiGet('/state').then(function (next) {
              if (alive.current && next && next.store) setData(next)
            }).catch(function () { /* meta refresh is best-effort */ })
            return res
          })
          .catch(function (error) {
            if (alive.current) setNotice({ kind: 'err', text: messageOf(error) })
            return null
          })
          .then(function (res) {
            if (alive.current) setBusy(false)
            return res
          })
      }, [])

      useEffect(function () {
        if (!notice || notice.kind !== 'ok') return undefined
        const timer = setTimeout(function () {
          if (alive.current) setNotice(function (current) { return current === notice ? null : current })
        }, 5000)
        return function () { clearTimeout(timer) }
      }, [notice])

      const store = data ? data.store : null
      const meta = data ? data.meta : null

      let body
      if (!store && loading) {
        body = h('div', { className: 'pc-empty' }, t('loading'))
      } else if (!store && loadError) {
        body = h('div', { className: 'pc-box err', role: 'alert' },
          h('span', null, t('loadError') + loadError),
          h('button', { type: 'button', className: 'pc-btn small', onClick: refresh }, t('retry')))
      } else if (!store) {
        body = h('div', { className: 'pc-empty' }, t('loading'))
      } else {
        const tabProps = { t: t, store: store, meta: meta, busy: busy, run: run, notify: notify }
        body = h(React.Fragment, null,
          h('nav', { className: 'pc-tabs', role: 'tablist', 'aria-label': t('tabsLabel') },
            TABS.map(function (id) {
              const selected = tab === id
              return h('button', {
                key: id,
                type: 'button',
                role: 'tab',
                id: 'pc-tab-' + id,
                'aria-selected': selected ? 'true' : 'false',
                'aria-controls': 'pc-panel-' + id,
                tabIndex: selected ? 0 : -1,
                className: 'pc-tab',
                onClick: function () { setTab(id) },
                onKeyDown: function (event) {
                  const index = TABS.indexOf(tab)
                  let next = -1
                  if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
                  else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
                  else if (event.key === 'Home') next = 0
                  else if (event.key === 'End') next = TABS.length - 1
                  if (next < 0) return
                  event.preventDefault()
                  const id2 = TABS[next]
                  setTab(id2)
                  const el = document.getElementById('pc-tab-' + id2)
                  if (el && typeof el.focus === 'function') el.focus()
                },
              }, t('tab.' + id))
            })),
          TABS.map(function (id) {
            const active = tab === id
            let content = null
            if (id === 'compose') content = h(ComposeTab, tabProps)
            else if (id === 'blocks') content = h(BlocksTab, tabProps)
            else if (id === 'modes') content = h(ModesTab, tabProps)
            else if (id === 'presets') content = h(PresetsTab, tabProps)
            else if (id === 'reminder') content = h(ReminderTab, tabProps)
            else content = h(PreviewTab, Object.assign({ active: active }, tabProps))
            return h('div', {
              key: id,
              id: 'pc-panel-' + id,
              role: 'tabpanel',
              'aria-labelledby': 'pc-tab-' + id,
              hidden: !active,
              className: 'pc-panel',
            }, content)
          }))
      }

      return h('div', { className: 'pc-root' },
        h('div', { className: 'pc-head' },
          h('div', { className: 'pc-headtext' },
            h('h1', { className: 'pc-title' }, t('title')),
            h('p', { className: 'pc-sub' }, t('subtitle'))),
          h('div', { className: 'pc-headside' },
            busy ? h('span', { className: 'pc-busy', role: 'status' }, t('busy')) : null,
            h('button', { type: 'button', className: 'pc-btn', onClick: refresh, disabled: busy || loading }, t('reload')))),
        notice ? h('div', { className: 'pc-box ' + (notice.kind === 'err' ? 'err' : 'ok'), role: notice.kind === 'err' ? 'alert' : 'status' },
          h('span', { className: 'pc-noticetext' }, notice.text),
          h('button', { type: 'button', className: 'pc-btn small', onClick: function () { setNotice(null) } }, t('dismiss'))) : null,
        loadError && data ? h('div', { className: 'pc-box err', role: 'alert' },
          h('span', null, t('loadError') + loadError),
          h('button', { type: 'button', className: 'pc-btn small', onClick: refresh }, t('retry'))) : null,
        body)
    }

    // ── 标签页 1：编排 ────────────────────────────────────────────────────────

    function defaultDraftFor(store, kind) {
      if (kind === 'global' && store && store.global) return draftFromScope(store.global)
      return emptyScopeDraft()
    }

    function toggleIn(list, id) {
      return list.indexOf(id) === -1 ? list.concat([id]) : list.filter(function (x) { return x !== id })
    }

    /** 切换注入模式：已在新模式里的「追加」去掉（它本来就启用），不在新模式里的「排除」去掉。 */
    function switchModeInDraft(store, draft, modeId) {
      const inMode = modeBlocks(store, modeId)
      const added = draft.added.filter(function (id) { return inMode.indexOf(id) === -1 })
      const removed = draft.removed.filter(function (id) { return inMode.indexOf(id) !== -1 })
      return Object.assign({}, draft, { modeId: modeId || null, added: added, removed: removed })
    }

    function ComposeTab(props) {
      const t = props.t
      const store = props.store
      const meta = props.meta || {}
      const busy = props.busy
      const run = props.run
      const notify = props.notify

      const [scopeKind, setScopeKind] = useState('global')
      const [projectMode, setProjectMode] = useState('list')
      const [projectKey, setProjectKey] = useState('')
      const [projectCwd, setProjectCwd] = useState('')
      const [cwdInput, setCwdInput] = useState('')
      const [sessionId, setSessionId] = useState('')
      const [draft, setDraft] = useState(function () { return sanitizeScopeDraft(store, defaultDraftFor(store, 'global'), 'global') })
      const [baseline, setBaseline] = useState('')
      const [expanded, setExpanded] = useState({})
      const [confirming, setConfirming] = useState('')

      const sessions = Array.isArray(meta.sessions) ? meta.sessions : []
      const orphans = Array.isArray(meta.orphanSessionIds) ? meta.orphanSessionIds : []
      const archived = Array.isArray(meta.archivedSessionIds) ? meta.archivedSessionIds : []

      // 项目候选：元数据里的项目 + store 里已有配置的项目（去重，保持顺序）。
      const projects = useMemo(function () {
        const seen = {}
        const out = []
        const push = function (key, cwd) {
          if (!key || seen[key]) return
          seen[key] = true
          out.push({ key: key, cwd: cwd || '' })
        }
        const metaProjects = Array.isArray(meta.projects) ? meta.projects : []
        for (const project of metaProjects) if (project) push(project.key, project.cwd)
        const stored = store && store.projects ? store.projects : {}
        for (const key of Object.keys(stored)) push(key, stored[key] && stored[key].cwd)
        return out
      }, [meta.projects, store])

      const target = useMemo(function () {
        if (scopeKind === 'global') return { kind: 'global' }
        if (scopeKind === 'project') {
          if (!projectKey) return null
          let cwd = ''
          for (const project of projects) if (project.key === projectKey) cwd = project.cwd
          return { kind: 'project', key: projectKey, cwd: cwd || projectCwd || projectKey }
        }
        if (scopeKind === 'session') {
          if (!sessionId) return null
          return { kind: 'session', sessionId: sessionId }
        }
        return null
      }, [scopeKind, projectKey, projectCwd, sessionId, projects])

      const saved = target ? savedScopeOf(store, target) : null
      const targetKey = target ? (target.kind === 'global' ? 'global' : target.kind === 'project' ? 'project:' + target.key : 'session:' + target.sessionId) : ''
      const savedCanonical = target
        ? JSON.stringify(canonicalScope(scopeKind, sanitizeScopeDraft(store, saved || defaultDraftFor(store, scopeKind), scopeKind)))
        : ''

      // 目标切换，或该目标的已保存值真的变了：重置草稿。别的操作导致 store 变化不会冲掉草稿。
      useEffect(function () {
        if (!target) return
        const next = sanitizeScopeDraft(store, saved || defaultDraftFor(store, scopeKind), scopeKind)
        setDraft(next)
        setBaseline(JSON.stringify(canonicalScope(scopeKind, next)))
        setConfirming('')
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [targetKey, savedCanonical])

      const currentCanonical = JSON.stringify(canonicalScope(scopeKind, sanitizeScopeDraft(store, draft, scopeKind)))
      const dirty = Boolean(target) && currentCanonical !== baseline && baseline !== ''
      const inMode = modeBlocks(store, draft.modeId)
      const effective = effectiveBlocks(store, draft)
      const appendable = (store.blocks || []).filter(function (block) { return inMode.indexOf(block.id) === -1 })

      const patchDraft = function (partial) {
        setDraft(function (prev) { return Object.assign({}, prev, partial) })
      }

      const toggleRemoved = function (blockId) {
        setDraft(function (prev) {
          const removed = toggleIn(prev.removed, blockId)
          // 板块被排除时保留它的 clausesOff 关系（不丢用户已取消的条例），只是不生效。
          return Object.assign({}, prev, { removed: removed })
        })
      }

      const toggleAdded = function (blockId) {
        setDraft(function (prev) { return Object.assign({}, prev, { added: toggleIn(prev.added, blockId) }) })
      }

      const toggleClause = function (clauseId) {
        setDraft(function (prev) { return Object.assign({}, prev, { clausesOff: toggleIn(prev.clausesOff, clauseId) }) })
      }

      const toggleExpanded = function (blockId) {
        setExpanded(function (prev) {
          const next = Object.assign({}, prev)
          next[blockId] = !next[blockId]
          return next
        })
      }

      const onScopeKind = function (kind) {
        if (kind === scopeKind) return
        setScopeKind(kind)
        setConfirming('')
      }

      const onProjectSelect = function (value) {
        if (value === CUSTOM) {
          setProjectMode('custom')
          setProjectKey('')
          return
        }
        setProjectMode('list')
        setProjectKey(value)
        for (const project of projects) if (project.key === value) setProjectCwd(project.cwd || '')
      }

      const loadCustomCwd = function () {
        const raw = cwdInput.trim()
        if (!raw) {
          notify('err', t('compose.projectNeeded'))
          return
        }
        const key = pathKey(raw)
        setProjectCwd(raw)
        setProjectKey(key)
        setProjectMode('custom')
      }

      const save = function () {
        if (!target) {
          notify('err', t(scopeKind === 'project' ? 'compose.projectNeeded' : 'compose.sessionNeeded'))
          return
        }
        const clean = sanitizeScopeDraft(store, draft, scopeKind)
        const scope = scopeKind === 'global'
          ? { modeId: clean.modeId, added: clean.added, removed: clean.removed, clausesOff: clean.clausesOff }
          : { modeId: clean.modeId, added: clean.added, removed: clean.removed, clausesOff: clean.clausesOff, merge: clean.merge }
        run('saveScope', { target: target, scope: scope }, t('compose.saved'), function () {
          setBaseline(JSON.stringify(canonicalScope(scopeKind, clean)))
        })
      }

      const fillFromGlobal = function () {
        const global = sanitizeScopeDraft(store, savedScopeOf(store, { kind: 'global' }) || defaultDraftFor(store, 'global'), 'global')
        setDraft(function (prev) {
          return {
            modeId: global.modeId,
            added: global.added.slice(),
            removed: global.removed.slice(),
            clausesOff: global.clausesOff.slice(),
            merge: { project: prev.merge.project, global: prev.merge.global },
          }
        })
      }

      const clearLayer = function () {
        if (!target) return
        if (scopeKind === 'global') {
          run('clearScope', { target: { kind: 'global' } }, t('compose.cleared'), function () { setConfirming('') })
        } else {
          run('clearScope', { target: target }, t('compose.cleared'), function () { setConfirming('') })
        }
      }

      const removeOrphan = function (id) {
        run('removeSession', { sessionId: id }, t('compose.orphanRemoved'))
      }

      // ── 作用域选择器 ────────────────────────────────────────────────────────

      const scopeTabs = h('div', { className: 'pc-tier' },
        ['global', 'project', 'session'].map(function (kind) {
          const on = scopeKind === kind
          return h('button', {
            key: kind,
            type: 'button',
            className: 'pc-seg' + (on ? ' on' : ''),
            'aria-pressed': on ? 'true' : 'false',
            onClick: function () { onScopeKind(kind) },
          }, t('scope.' + kind))
        }))

      let picker = null
      if (scopeKind === 'project') {
        const selectValue = projectMode === 'custom' ? CUSTOM : (projectKey || '')
        picker = h('div', { className: 'pc-row' },
          h('label', { className: 'pc-field pc-grow' },
            h('span', { className: 'pc-label' }, t('compose.project')),
            h('select', {
              className: 'pc-input',
              value: selectValue,
              'aria-label': t('scope.project'),
              onChange: function (event) { onProjectSelect(event.target.value) },
            },
            h('option', { value: '' }, t('compose.chooseProject')),
            projects.map(function (project) {
              return h('option', { key: project.key, value: project.key }, project.cwd || project.key)
            }),
            h('option', { value: CUSTOM }, t('compose.custom')))),
          projectMode === 'custom'
            ? h('label', { className: 'pc-field pc-grow' },
                h('span', { className: 'pc-label' }, t('compose.custom')),
                h('span', { className: 'pc-inline' },
                  h('input', {
                    type: 'text',
                    className: 'pc-input',
                    value: cwdInput,
                    placeholder: t('compose.cwdPlaceholder'),
                    'aria-label': t('compose.custom'),
                    onChange: function (event) { setCwdInput(event.target.value) },
                    onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); loadCustomCwd() } },
                  }),
                  h('button', { type: 'button', className: 'pc-btn', onClick: loadCustomCwd }, t('compose.loadCwd'))))
            : null)
      } else if (scopeKind === 'session') {
        if (sessions.length === 0) {
          picker = h('p', { className: 'pc-hint' }, t('compose.sessionEmpty'))
        } else {
          picker = h('div', { className: 'pc-row' },
            h('label', { className: 'pc-field pc-grow' },
              h('span', { className: 'pc-label' }, t('compose.session')),
              h('select', {
                className: 'pc-input',
                value: sessionId,
                'aria-label': t('compose.session'),
                onChange: function (event) { setSessionId(event.target.value) },
              },
              h('option', { value: '' }, t('compose.chooseSession')),
              sessions.map(function (session) {
                const label = (session.title && String(session.title).trim()) || session.id
                return h('option', { key: session.id, value: session.id }, label + (session.cwd ? '  —  ' + session.cwd : ''))
              }))))
        }
      }

      // ── 编辑器 ──────────────────────────────────────────────────────────────

      let editor = null
      if (!target) {
        editor = h('p', { className: 'pc-hint' }, t(scopeKind === 'project' ? 'compose.projectNeeded' : 'compose.sessionNeeded'))
      } else {
        const modeRow = h('label', { className: 'pc-field pc-grow' },
          h('span', { className: 'pc-label' }, t('compose.mode')),
          h('select', {
            className: 'pc-input',
            value: draft.modeId || NO_MODE,
            'aria-label': t('compose.mode'),
            onChange: function (event) {
              const value = event.target.value === NO_MODE ? null : event.target.value
              setDraft(function (prev) { return switchModeInDraft(store, prev, value) })
            },
          },
          h('option', { value: NO_MODE }, t('compose.noMode')),
          (store.modes || []).map(function (mode) {
            return h('option', { key: mode.id, value: mode.id }, mode.name)
          })))

        const mergeRow = scopeKind === 'global' ? null : h('div', { className: 'pc-merges' },
          scopeKind === 'session'
            ? h('label', { className: 'pc-check' },
                h('input', {
                  type: 'checkbox',
                  checked: draft.merge.project === true,
                  onChange: function (event) {
                    const checked = event.target.checked
                    setDraft(function (prev) { return Object.assign({}, prev, { merge: { project: checked, global: prev.merge.global } }) })
                  },
                }),
                h('span', null, t('compose.mergeProject')))
            : null,
          h('label', { className: 'pc-check' },
            h('input', {
              type: 'checkbox',
              checked: draft.merge.global === true,
              onChange: function (event) {
                const checked = event.target.checked
                setDraft(function (prev) { return Object.assign({}, prev, { merge: { project: prev.merge.project, global: checked } }) })
              },
            }),
            h('span', null, t('compose.mergeGlobal'))),
          h('span', { className: 'pc-hint inline' }, t('compose.mergeHint')))

        const blockRow = function (block, mode) {
          // mode: 'in'（模式内，可排除）或 'add'（不在模式内，可追加）
          const isIn = mode === 'in'
          const included = isIn ? draft.removed.indexOf(block.id) === -1 : draft.added.indexOf(block.id) !== -1
          const clauses = Array.isArray(block.clauses) ? block.clauses : []
          const open = expanded[block.id] === true
          const onToggle = function () { if (isIn) toggleRemoved(block.id); else toggleAdded(block.id) }
          const badge = isIn
            ? (included ? null : h('span', { className: 'pc-badge off' }, t('compose.excludedBadge')))
            : (included ? h('span', { className: 'pc-badge on' }, t('compose.addedBadge')) : null)

          let clauseList = null
          if (open) {
            clauseList = h('div', { className: 'pc-clauses' },
              clauses.length === 0
                ? h('p', { className: 'pc-hint' }, t('compose.noClauses'))
                : h(React.Fragment, null,
                    included ? null : h('p', { className: 'pc-hint' }, t('compose.inactiveNote')),
                    clauses.map(function (clause) {
                      const templateOff = clause.enabled === false
                      const off = draft.clausesOff.indexOf(clause.id) !== -1
                      const checked = !templateOff && !off
                      return h('label', { key: clause.id, className: 'pc-clause' + (templateOff ? ' is-off' : '') },
                        h('input', {
                          type: 'checkbox',
                          checked: checked,
                          disabled: templateOff || !included,
                          'aria-label': clause.text,
                          onChange: function () { toggleClause(clause.id) },
                        }),
                        h('span', { className: 'pc-clausetext' }, clause.text),
                        templateOff ? h('span', { className: 'pc-badge off' }, t('compose.templateOff')) : null)
                    })))
          }

          return h('div', { key: block.id, className: 'pc-block' + (included ? '' : ' is-off') },
            h('div', { className: 'pc-blockhead' },
              h('label', { className: 'pc-check pc-grow' },
                h('input', {
                  type: 'checkbox',
                  checked: included,
                  'aria-label': block.title,
                  onChange: onToggle,
                }),
                h('span', { className: 'pc-blocktitle' }, block.title),
                badge),
              h('button', {
                type: 'button',
                className: 'pc-btn small ghost',
                'aria-expanded': open ? 'true' : 'false',
                onClick: function () { toggleExpanded(block.id) },
              }, open ? t('compose.collapse', { n: clauses.length }) : t('compose.expand', { n: clauses.length }))),
            clauseList)
        }

        let inModeSection
        if (!draft.modeId) {
          inModeSection = null
        } else if (inMode.length === 0) {
          inModeSection = null
        } else {
          inModeSection = h('section', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('compose.inModeTitle')),
            h('div', { className: 'pc-blocklist' },
              inMode.map(function (id) {
                const block = findBlock(store, id)
                return block ? blockRow(block, 'in') : null
              })))
        }

        const appendSection = h('section', { className: 'pc-section' },
          h('h3', { className: 'pc-h3' }, t('compose.appendTitle')),
          appendable.length === 0
            ? h('p', { className: 'pc-hint' }, t('compose.noAppendable'))
            : h(React.Fragment, null,
                h('p', { className: 'pc-hint' }, t('compose.appendHint')),
                h('div', { className: 'pc-blocklist' },
                  appendable.map(function (block) { return blockRow(block, 'add') }))))

        const confirmText = scopeKind === 'global' ? t('compose.resetGlobal') : t('compose.clear')

        const actions = h('div', { className: 'pc-actions' },
          h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || !dirty, onClick: save }, t('compose.save')),
          scopeKind === 'global' ? null : h('button', { type: 'button', className: 'pc-btn', disabled: busy, onClick: fillFromGlobal }, t('compose.fillGlobal')),
          confirming === 'clear'
            ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'pc-btn danger', disabled: busy, onClick: clearLayer }, confirmText),
                h('button', { type: 'button', className: 'pc-btn', disabled: busy, onClick: function () { setConfirming('') } }, t('cancel')))
            : h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: function () { setConfirming('clear') } }, confirmText),
          h('span', { className: 'pc-state ' + (dirty ? 'dirty' : 'clean'), role: 'status' }, dirty ? t('dirty') : t('clean')))

        editor = h(React.Fragment, null,
          h('div', { className: 'pc-row' }, modeRow),
          mergeRow,
          inModeSection,
          appendSection,
          actions)
      }

      // ── 孤儿会话 ────────────────────────────────────────────────────────────

      const orphanSection = orphans.length === 0 ? null : h('section', { className: 'pc-section pc-orphans' },
        h('h3', { className: 'pc-h3' }, t('compose.orphanTitle')),
        h('p', { className: 'pc-hint' }, t('compose.orphanHint')),
        h('div', { className: 'pc-orphanlist' },
          orphans.map(function (id) {
            return h('div', { key: id, className: 'pc-orphanrow' },
              h('code', { className: 'pc-code' }, id),
              h('button', { type: 'button', className: 'pc-btn small ghost', disabled: busy, onClick: function () { removeOrphan(id) } }, t('compose.remove')))
          })))

      return h('div', { className: 'pc-compose' },
        h('div', { className: 'pc-row pc-row-wrap' },
          h('div', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('scopeLabel')),
            scopeTabs)),
        picker,
        editor,
        h('p', { className: 'pc-hint' }, t('compose.archivedNote')),
        archived.length > 0 ? h('p', { className: 'pc-hint' }, t('compose.archivedCount', { n: archived.length })) : null,
        orphanSection)
    }

    // ── 标签页 2：板块 ────────────────────────────────────────────────────────

    function canonicalBlockDraft(value) {
      const v = value && typeof value === 'object' ? value : {}
      return {
        title: typeof v.title === 'string' ? v.title : '',
        description: typeof v.description === 'string' ? v.description : '',
        clauses: (Array.isArray(v.clauses) ? v.clauses : []).map(function (c) {
          return {
            id: c && typeof c.id === 'string' ? c.id : '',
            text: c && typeof c.text === 'string' ? c.text : '',
            enabled: !(c && c.enabled === false),
          }
        }),
      }
    }

    function canonicalModeDraft(value) {
      const v = value && typeof value === 'object' ? value : {}
      return {
        name: typeof v.name === 'string' ? v.name : '',
        description: typeof v.description === 'string' ? v.description : '',
        blocks: Array.isArray(v.blocks) ? v.blocks.slice() : [],
      }
    }

    function BlocksTab(props) {
      const t = props.t
      const store = props.store
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const blocks = Array.isArray(store.blocks) ? store.blocks : []

      const [selectedId, setSelectedId] = useState('')
      const [draft, setDraft] = useState({ title: '', description: '', clauses: [] })
      const [confirming, setConfirming] = useState(false)

      const selected = selectedId && selectedId !== NEW ? findBlock(store, selectedId) : null
      const savedCanonical = selected ? JSON.stringify(canonicalBlockDraft(selected)) : ''

      useEffect(function () {
        if (selectedId === NEW || selectedId === '') return
        if (!selected) {
          setSelectedId('')
          setDraft({ title: '', description: '', clauses: [] })
          setConfirming(false)
          return
        }
        setDraft(blockDraftOf(selected))
        setConfirming(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [selectedId, savedCanonical])

      const onNew = function () {
        setSelectedId(NEW)
        setDraft({ title: '', description: '', clauses: [] })
        setConfirming(false)
      }
      const onSelect = function (id) {
        if (id === selectedId) return
        setSelectedId(id)
        setConfirming(false)
      }

      const patchClause = function (index, patch) {
        setDraft(function (prev) {
          const clauses = prev.clauses.map(function (clause, i) { return i === index ? Object.assign({}, clause, patch) : clause })
          return Object.assign({}, prev, { clauses: clauses })
        })
      }
      const addClause = function () {
        setDraft(function (prev) { return Object.assign({}, prev, { clauses: prev.clauses.concat([{ text: '', enabled: true }]) }) })
      }
      const removeClause = function (index) {
        setDraft(function (prev) { return Object.assign({}, prev, { clauses: prev.clauses.filter(function (clause, i) { return i !== index }) }) })
      }
      const moveClause = function (index, delta) {
        setDraft(function (prev) {
          const j = index + delta
          if (j < 0 || j >= prev.clauses.length) return prev
          const clauses = prev.clauses.slice()
          const tmp = clauses[index]
          clauses[index] = clauses[j]
          clauses[j] = tmp
          return Object.assign({}, prev, { clauses: clauses })
        })
      }

      const dirty = JSON.stringify(canonicalBlockDraft(draft)) !== JSON.stringify(canonicalBlockDraft(selectedId === NEW ? null : selected))

      const save = function () {
        const title = String(draft.title || '').trim()
        if (!title) {
          notify('err', t('blocks.titleRequired'))
          return
        }
        const clauses = []
        for (let i = 0; i < draft.clauses.length; i++) {
          const clause = draft.clauses[i]
          const text = String(clause.text || '').trim()
          if (!text) {
            notify('err', t('blocks.emptyClause'))
            return
          }
          const item = { text: text, enabled: clause.enabled !== false }
          if (clause.id) item.id = clause.id
          clauses.push(item)
        }
        const input = { title: title, description: String(draft.description || '').trim(), clauses: clauses }
        if (selectedId && selectedId !== NEW) input.id = selectedId
        run('saveBlock', { input: input }, t('blocks.saved'), function (res) {
          if (res && res.block) {
            setSelectedId(res.block.id)
            setDraft(blockDraftOf(res.block))
            setConfirming(false)
          }
        })
      }

      const remove = function () {
        if (!selectedId || selectedId === NEW) return
        if (!confirming) {
          setConfirming(true)
          return
        }
        run('deleteBlock', { id: selectedId }, t('blocks.deleted'), function () {
          setConfirming(false)
          setSelectedId('')
          setDraft({ title: '', description: '', clauses: [] })
        })
      }

      const side = h('div', { className: 'pc-side' },
        h('div', { className: 'pc-label' }, t('blocks.list')),
        h('div', { className: 'pc-list', role: 'list' },
          blocks.map(function (block) {
            const on = selectedId === block.id
            return h('button', {
              key: block.id,
              type: 'button',
              role: 'listitem',
              className: 'pc-listitem' + (on ? ' on' : ''),
              'aria-pressed': on ? 'true' : 'false',
              onClick: function () { onSelect(block.id) },
            },
              h('span', { className: 'pc-listname' }, block.title),
              block.builtin ? h('span', { className: 'pc-badge' }, t('blocks.builtin')) : null)
          })),
        h('button', { type: 'button', className: 'pc-btn', onClick: onNew }, t('blocks.new')))

      let editor
      if (!selectedId) {
        editor = h('div', { className: 'pc-editor' }, h('p', { className: 'pc-hint' }, t('blocks.pick')))
      } else {
        const count = draft.clauses.length
        const rows = count === 0
          ? h('p', { className: 'pc-hint' }, t('blocks.emptyClauses'))
          : draft.clauses.map(function (clause, index) {
              return h('div', { key: clause.id || ('new-' + index), className: 'pc-clause-edit' + (clause.enabled === false ? ' is-off' : '') },
                h('textarea', {
                  className: 'pc-textarea',
                  rows: 2,
                  value: clause.text,
                  placeholder: t('blocks.clausePlaceholder'),
                  'aria-label': t('blocks.clauses', { n: index + 1 }),
                  onChange: function (event) { patchClause(index, { text: event.target.value }) },
                }),
                h('div', { className: 'pc-clause-row' },
                  h('label', { className: 'pc-check' },
                    h('input', {
                      type: 'checkbox',
                      checked: clause.enabled !== false,
                      onChange: function (event) { patchClause(index, { enabled: event.target.checked }) },
                    }),
                    h('span', null, t('blocks.enabled'))),
                  h('button', {
                    type: 'button', className: 'pc-btn small', disabled: index === 0,
                    'aria-label': t('blocks.upClause'), title: t('blocks.upClause'),
                    onClick: function () { moveClause(index, -1) },
                  }, t('blocks.up')),
                  h('button', {
                    type: 'button', className: 'pc-btn small', disabled: index === count - 1,
                    'aria-label': t('blocks.downClause'), title: t('blocks.downClause'),
                    onClick: function () { moveClause(index, 1) },
                  }, t('blocks.down')),
                  h('button', {
                    type: 'button', className: 'pc-btn small ghost',
                    onClick: function () { removeClause(index) },
                  }, t('blocks.removeClause'))))
            })

        const canDelete = !!(selected && !selected.builtin)
        editor = h('div', { className: 'pc-editor' },
          h('h3', { className: 'pc-h3' }, selectedId === NEW ? t('blocks.newTitle') : ((selected && selected.title) || '')),
          h('div', { className: 'pc-row pc-row-wrap' },
            h('label', { className: 'pc-field pc-grow' },
              h('span', { className: 'pc-label' }, t('blocks.name')),
              h('input', {
                type: 'text', className: 'pc-input', value: draft.title, maxLength: 120,
                placeholder: t('blocks.namePlaceholder'), 'aria-label': t('blocks.name'),
                onChange: function (event) { const value = event.target.value; setDraft(function (prev) { return Object.assign({}, prev, { title: value }) }) },
              }))),
          h('label', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('blocks.desc')),
            h('input', {
              type: 'text', className: 'pc-input', value: draft.description, maxLength: 500,
              placeholder: t('blocks.descPlaceholder'), 'aria-label': t('blocks.desc'),
              onChange: function (event) { const value = event.target.value; setDraft(function (prev) { return Object.assign({}, prev, { description: value }) }) },
            })),
          h('section', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('blocks.clauses', { n: count })),
            h('p', { className: 'pc-hint' }, t('blocks.templateOffHint')),
            h('div', { className: 'pc-clause-list' }, rows),
            h('button', { type: 'button', className: 'pc-btn small', disabled: count >= 400, onClick: addClause }, t('blocks.addClause'))),
          h('div', { className: 'pc-actions' },
            h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || !dirty, onClick: save }, t('blocks.save')),
            canDelete
              ? (confirming
                  ? h(React.Fragment, null,
                      h('button', { type: 'button', className: 'pc-btn danger', disabled: busy, onClick: remove }, t('confirmDelete')),
                      h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: function () { setConfirming(false) } }, t('cancel')))
                  : h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: function () { setConfirming(true) } }, t('blocks.delete')))
              : null,
            h('span', { className: 'pc-state ' + (dirty ? 'dirty' : 'clean'), role: 'status' }, dirty ? t('dirty') : t('clean'))))
      }

      return h('div', { className: 'pc-split' }, side, editor)
    }

    // ── 标签页 3：模式 ────────────────────────────────────────────────────────

    function ModesTab(props) {
      const t = props.t
      const store = props.store
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const modes = Array.isArray(store.modes) ? store.modes : []
      const blocks = Array.isArray(store.blocks) ? store.blocks : []

      const [selectedId, setSelectedId] = useState('')
      const [draft, setDraft] = useState({ name: '', description: '', blocks: [] })
      const [confirming, setConfirming] = useState(false)

      const selected = selectedId && selectedId !== NEW ? findMode(store, selectedId) : null
      const savedCanonical = selected ? JSON.stringify(canonicalModeDraft(selected)) : ''

      useEffect(function () {
        if (selectedId === NEW || selectedId === '') return
        if (!selected) {
          setSelectedId('')
          setDraft({ name: '', description: '', blocks: [] })
          setConfirming(false)
          return
        }
        setDraft(modeDraftOf(selected))
        setConfirming(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [selectedId, savedCanonical])

      const onNew = function () {
        setSelectedId(NEW)
        setDraft({ name: '', description: '', blocks: [] })
        setConfirming(false)
      }
      const onSelect = function (id) {
        if (id === selectedId) return
        setSelectedId(id)
        setConfirming(false)
      }

      const moveBlock = function (index, delta) {
        setDraft(function (prev) {
          const j = index + delta
          if (j < 0 || j >= prev.blocks.length) return prev
          const next = prev.blocks.slice()
          const tmp = next[index]
          next[index] = next[j]
          next[j] = tmp
          return Object.assign({}, prev, { blocks: next })
        })
      }
      const removeBlock = function (id) {
        setDraft(function (prev) { return Object.assign({}, prev, { blocks: prev.blocks.filter(function (x) { return x !== id }) }) })
      }
      const addBlock = function (id) {
        setDraft(function (prev) {
          if (prev.blocks.indexOf(id) !== -1) return prev
          return Object.assign({}, prev, { blocks: prev.blocks.concat([id]) })
        })
      }

      const dirty = JSON.stringify(canonicalModeDraft(draft)) !== JSON.stringify(canonicalModeDraft(selectedId === NEW ? null : selected))

      const save = function () {
        const name = String(draft.name || '').trim()
        if (!name) {
          notify('err', t('modes.nameRequired'))
          return
        }
        const input = { name: name, description: String(draft.description || '').trim(), blocks: draft.blocks.slice() }
        if (selectedId && selectedId !== NEW) input.id = selectedId
        run('saveMode', { input: input }, t('modes.saved'), function (res) {
          if (res && res.mode) {
            setSelectedId(res.mode.id)
            setDraft(modeDraftOf(res.mode))
            setConfirming(false)
          }
        })
      }

      const reset = function () {
        if (!selectedId || selectedId === NEW) return
        run('resetBuiltinMode', { id: selectedId }, t('modes.resetDone'), function (res) {
          if (res && res.mode) setDraft(modeDraftOf(res.mode))
        })
      }

      const remove = function () {
        if (!selectedId || selectedId === NEW) return
        run('deleteMode', { id: selectedId }, t('modes.deleted'), function () {
          setConfirming(false)
          setSelectedId('')
          setDraft({ name: '', description: '', blocks: [] })
        })
      }

      const side = h('div', { className: 'pc-side' },
        h('div', { className: 'pc-label' }, t('modes.list')),
        h('div', { className: 'pc-list', role: 'list' },
          modes.map(function (mode) {
            const on = selectedId === mode.id
            return h('button', {
              key: mode.id,
              type: 'button',
              role: 'listitem',
              className: 'pc-listitem' + (on ? ' on' : ''),
              'aria-pressed': on ? 'true' : 'false',
              onClick: function () { onSelect(mode.id) },
            },
              h('span', { className: 'pc-listname' }, mode.name),
              mode.builtin ? h('span', { className: 'pc-badge' }, t('modes.builtin')) : null)
          })),
        h('button', { type: 'button', className: 'pc-btn', onClick: onNew }, t('modes.new')))

      let editor
      if (!selectedId) {
        editor = h('div', { className: 'pc-editor' }, h('p', { className: 'pc-hint' }, t('modes.list')))
      } else {
        const included = draft.blocks.map(function (id, index) {
          const block = findBlock(store, id)
          return h('div', { key: id, className: 'pc-blockrow' },
            h('span', { className: 'pc-blocktitle' }, block ? block.title : t('modes.missingBlock')),
            h('span', { className: 'pc-inline' },
              h('button', { type: 'button', className: 'pc-btn small', disabled: index === 0, 'aria-label': t('modes.up'), title: t('modes.up'), onClick: function () { moveBlock(index, -1) } }, t('modes.up')),
              h('button', { type: 'button', className: 'pc-btn small', disabled: index === draft.blocks.length - 1, 'aria-label': t('modes.down'), title: t('modes.down'), onClick: function () { moveBlock(index, 1) } }, t('modes.down')),
              h('button', { type: 'button', className: 'pc-btn small ghost', onClick: function () { removeBlock(id) } }, t('modes.remove'))))
        })
        const appendable = blocks.filter(function (block) { return draft.blocks.indexOf(block.id) === -1 })
        const appendRows = appendable.map(function (block) {
          return h('div', { key: block.id, className: 'pc-blockrow' },
            h('span', { className: 'pc-blocktitle' }, block.title),
            h('button', { type: 'button', className: 'pc-btn small', onClick: function () { addBlock(block.id) } }, t('modes.add')))
        })
        const canDelete = !!(selected && !selected.builtin)
        editor = h('div', { className: 'pc-editor' },
          h('h3', { className: 'pc-h3' }, selectedId === NEW ? t('modes.newTitle') : ((selected && selected.name) || '')),
          h('div', { className: 'pc-row pc-row-wrap' },
            h('label', { className: 'pc-field pc-grow' },
              h('span', { className: 'pc-label' }, t('modes.name')),
              h('input', {
                type: 'text', className: 'pc-input', value: draft.name, maxLength: 80,
                placeholder: t('modes.namePlaceholder'), 'aria-label': t('modes.name'),
                onChange: function (event) { const value = event.target.value; setDraft(function (prev) { return Object.assign({}, prev, { name: value }) }) },
              }))),
          h('label', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('modes.desc')),
            h('input', {
              type: 'text', className: 'pc-input', value: draft.description, maxLength: 300,
              placeholder: t('modes.descPlaceholder'), 'aria-label': t('modes.desc'),
              onChange: function (event) { const value = event.target.value; setDraft(function (prev) { return Object.assign({}, prev, { description: value }) }) },
            })),
          h('section', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('modes.included')),
            included.length === 0 ? h('p', { className: 'pc-hint' }, t('modes.includedEmpty')) : h('div', { className: 'pc-blocklist' }, included)),
          h('section', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('modes.appendable')),
            appendable.length === 0 ? h('p', { className: 'pc-hint' }, t('modes.appendableEmpty')) : h('div', { className: 'pc-blocklist' }, appendRows)),
          h('p', { className: 'pc-hint' }, t(selected && selected.builtin ? 'modes.builtinNote' : 'modes.customNote')),
          h('div', { className: 'pc-actions' },
            h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || !dirty, onClick: save }, t('modes.save')),
            selected && selected.builtin
              ? h('button', { type: 'button', className: 'pc-btn', disabled: busy, onClick: reset }, t('modes.reset'))
              : null,
            canDelete
              ? (confirming
                  ? h(React.Fragment, null,
                      h('button', { type: 'button', className: 'pc-btn danger', disabled: busy, onClick: remove }, t('confirmDelete')),
                      h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: function () { setConfirming(false) } }, t('cancel')))
                  : h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: function () { setConfirming(true) } }, t('modes.delete')))
              : null,
            h('span', { className: 'pc-state ' + (dirty ? 'dirty' : 'clean'), role: 'status' }, dirty ? t('dirty') : t('clean'))))
      }

      return h('div', { className: 'pc-split' }, side, editor)
    }

    // ── 标签页 4：预设 ────────────────────────────────────────────────────────

    function presetRows(store, meta) {
      const m = meta && typeof meta === 'object' ? meta : {}
      const seen = {}
      const out = []
      const listed = Array.isArray(m.presets) ? m.presets : []
      for (const preset of listed) {
        if (!preset || typeof preset.id !== 'string' || !preset.id || seen[preset.id]) continue
        seen[preset.id] = true
        out.push({ id: preset.id, name: preset.name || preset.id, description: preset.description || '' })
      }
      const stored = store && store.presets && typeof store.presets === 'object' ? store.presets : {}
      for (const id of Object.keys(stored)) {
        if (seen[id]) continue
        seen[id] = true
        out.push({ id: id, name: id, description: '' })
      }
      return out
    }

    function PresetsTab(props) {
      const t = props.t
      const store = props.store
      const meta = props.meta || {}
      const busy = props.busy
      const run = props.run
      const modes = Array.isArray(store.modes) ? store.modes : []
      const stored = store.presets && typeof store.presets === 'object' ? store.presets : {}
      const rows = presetRows(store, meta)

      if (rows.length === 0) {
        return h('div', { className: 'pc-presets' },
          h('p', { className: 'pc-hint' }, t('presets.empty')),
          h('p', { className: 'pc-hint' }, t('presets.hint')))
      }

      return h('div', { className: 'pc-presets' },
        h('p', { className: 'pc-hint' }, t('presets.hint')),
        h('div', { className: 'pc-presetlist', role: 'list' },
          rows.map(function (preset) {
            const binding = stored[preset.id]
            const bound = binding && typeof binding.modeId === 'string' ? binding.modeId : ''
            const known = bound !== '' && findMode(store, bound) !== undefined
            const value = known ? bound : (bound !== '' ? bound : '')
            return h('div', { key: preset.id, className: 'pc-presetrow', role: 'listitem' },
              h('div', { className: 'pc-presetinfo' },
                h('div', { className: 'pc-presetname' }, preset.name),
                h('code', { className: 'pc-code' }, preset.id),
                preset.description ? h('p', { className: 'pc-hint' }, preset.description) : null),
              h('label', { className: 'pc-field pc-presetmode' },
                h('span', { className: 'pc-label' }, t('presets.columnMode')),
                h('select', {
                  className: 'pc-input',
                  value: value,
                  disabled: busy,
                  'aria-label': preset.name + ' — ' + t('presets.columnMode'),
                  onChange: function (event) {
                    const next = event.target.value
                    run('savePreset', { presetId: preset.id, modeId: next === '' ? null : next }, t('presets.saved'))
                  },
                },
                  h('option', { value: '' }, t('presets.follow')),
                  bound !== '' && !known ? h('option', { value: bound }, t('presets.missingMode')) : null,
                  modes.map(function (mode) { return h('option', { key: mode.id, value: mode.id }, mode.name) }))))
          })))
    }

    // ── 标签页 5：预览 ────────────────────────────────────────────────────────

    function previewOptions(store, meta) {
      const m = meta && typeof meta === 'object' ? meta : {}
      const sessions = []
      for (const session of (Array.isArray(m.sessions) ? m.sessions : [])) {
        if (!session || typeof session.id !== 'string' || !session.id) continue
        sessions.push({ value: 'session:' + session.id, label: (session.title && String(session.title).trim()) || session.id })
      }
      const projects = []
      const seenP = {}
      for (const project of (Array.isArray(m.projects) ? m.projects : [])) {
        if (!project || typeof project.key !== 'string' || !project.key || seenP[project.key]) continue
        seenP[project.key] = true
        projects.push({ value: 'project:' + project.key, label: project.cwd || project.key })
      }
      const sp = store && store.projects && typeof store.projects === 'object' ? store.projects : {}
      for (const key of Object.keys(sp)) {
        if (seenP[key]) continue
        seenP[key] = true
        projects.push({ value: 'project:' + key, label: (sp[key] && sp[key].cwd) || key })
      }
      const presets = []
      const seenR = {}
      for (const preset of (Array.isArray(m.presets) ? m.presets : [])) {
        if (!preset || typeof preset.id !== 'string' || !preset.id || seenR[preset.id]) continue
        seenR[preset.id] = true
        const name = preset.name || preset.id
        presets.push({ value: 'preset:' + preset.id, label: name === preset.id ? name : name + ' (' + preset.id + ')' })
      }
      const sr = store && store.presets && typeof store.presets === 'object' ? store.presets : {}
      for (const id of Object.keys(sr)) {
        if (seenR[id]) continue
        seenR[id] = true
        presets.push({ value: 'preset:' + id, label: id })
      }
      return { sessions: sessions, projects: projects, presets: presets }
    }

    function targetAvailable(target, options) {
      if (typeof target !== 'string' || target === '') return true
      return options.sessions.concat(options.projects, options.presets).some(function (item) { return item.value === target })
    }

    // ── 预览页底部：导入 Markdown（选文件或粘贴 → dryRun 预览 → 确认后落盘 → 展示报告）──

    const IMPORT_ACTIONS = ['created', 'merged', 'replaced', 'unchanged']

    function ImportMarkdown(props) {
      const t = props.t
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const query = typeof props.query === 'string' ? props.query : ''

      const [text, setText] = useState('')
      const [replace, setReplace] = useState(false)
      const [applySoft, setApplySoft] = useState(false)
      const [fileName, setFileName] = useState('')
      const [previewReport, setPreviewReport] = useState(null)
      const [previewKey, setPreviewKey] = useState('')
      const [previewing, setPreviewing] = useState(false)
      const [report, setReport] = useState(null)
      const alive = useRef(true)
      useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])

      // 只有输入文本、replace、applySoft、预览范围与预览时完全一致，才允许确认写入。
      const snapshotKey = JSON.stringify([text, replace, applySoft, query])
      const showPreview = previewReport && typeof previewReport === 'object' ? previewReport : null
      const canConfirm = !!showPreview && previewKey === snapshotKey

      const buildPayload = function (dryRun) {
        return Object.assign(
          { markdown: text, replace: replace, applySoft: applySoft, dryRun: dryRun },
          previewQueryBody(query),
        )
      }

      const onFile = function (event) {
        const files = event && event.target && event.target.files
        const file = files && files[0] ? files[0] : null
        if (!file) return
        const name = typeof file.name === 'string' && file.name ? file.name : 'Markdown'
        // 清掉 input 的值，这样改完再选同一个文件仍会触发 change。
        try { event.target.value = '' } catch (error) { /* read-only target */ }
        readMarkdownFile(file).then(function (content) {
          if (!alive.current) return
          setText(content)
          setFileName(name)
          setReport(null)
          notify('ok', t('import.picked', { name: name, n: content.length }))
        }, function (error) {
          if (alive.current) notify('err', t('import.readFail') + messageOf(error))
        })
      }

      const onPreview = function () {
        if (!text.trim()) {
          notify('err', t('import.empty'))
          return
        }
        const key = snapshotKey
        setPreviewing(true)
        apiPost('importMarkdown', buildPayload(true))
          .then(function (data) {
            if (!alive.current) return
            setPreviewReport(data && data.report && typeof data.report === 'object' ? data.report : null)
            setPreviewKey(key)
            setReport(null)
          }, function (error) {
            if (!alive.current) return
            setPreviewReport(null)
            setPreviewKey('')
            notify('err', messageOf(error))
          })
          .then(function () {
            if (alive.current) setPreviewing(false)
          })
      }

      const onImport = function () {
        if (busy || previewing || !canConfirm) return
        run('importMarkdown', buildPayload(false), t('import.saved'), function (data) {
          if (alive.current && data && data.report) {
            setReport(data.report)
            setPreviewReport(null)
            setPreviewKey('')
          }
        })
      }

      const onClear = function () {
        setText('')
        setFileName('')
        setPreviewReport(null)
        setPreviewKey('')
        setReport(null)
      }

      const renderReport = function (sourceReport, isPreview) {
        const counts = importReportCounts(sourceReport)
        const rows = Array.isArray(sourceReport.blocks) ? sourceReport.blocks : []
        const nothingChanged = counts.created === 0 && counts.updated === 0 && counts.removed === 0
        const affects = function (row) { return row && ((Number(row.added) || 0) > 0 || (Number(row.removed) || 0) > 0) }
        const activeRows = rows.filter(function (row) { return affects(row) && row.activeInTarget === true })
        const globalOnlyRows = rows.filter(function (row) { return affects(row) && row.activeInTarget !== true && row.activeInGlobal === true })
        const namesOf = function (list) { return list.map(function (row) { return row.title || '' }).filter(Boolean).join('、') }

        let softNote = null
        if (sourceReport.soft === true) {
          if (sourceReport.applySoft !== true) softNote = t('import.softSkipNote')
          else if (isPreview && sourceReport.softBefore !== true) softNote = t('import.softWillOn')
          else if (!isPreview && sourceReport.softChanged === true) softNote = t('import.softDidOn')
          else softNote = t('import.softAlreadyOn')
        }

        return h('div', {
          className: 'pc-importreport' + (isPreview ? ' pc-importpreview' : ''),
          role: 'region',
          'aria-label': isPreview ? t('import.previewTitle') : t('import.reportTitle'),
        },
          h('h3', { className: 'pc-h3' }, isPreview ? t('import.previewTitle') : t('import.reportTitle')),
          h('p', { className: 'pc-value' }, t('import.summary', {
            created: counts.created, updated: counts.updated, added: counts.added,
            skipped: counts.skipped, removed: counts.removed,
          })),
          activeRows.length
            ? h('div', { className: 'pc-box warn', role: 'status' }, t('import.activeWarn', { titles: namesOf(activeRows) }))
            : null,
          globalOnlyRows.length
            ? h('p', { className: 'pc-hint' }, t('import.activeGlobalWarn', { titles: namesOf(globalOnlyRows) }))
            : null,
          softNote ? h('p', { className: 'pc-hint' }, softNote) : null,
          nothingChanged ? h('p', { className: 'pc-hint' }, t('import.unchangedNote')) : null,
          isPreview && !canConfirm ? h('div', { className: 'pc-box warn', role: 'status' }, t('import.stalePreview')) : null,
          rows.length === 0
            ? null
            : h('div', { className: 'pc-blocklist' },
                rows.map(function (row, index) {
                  const action = row && typeof row.action === 'string' ? row.action : ''
                  const label = IMPORT_ACTIONS.indexOf(action) === -1 ? action : t('import.action.' + action)
                  const added = typeof row.added === 'number' ? row.added : 0
                  const skipped = typeof row.skipped === 'number' ? row.skipped : 0
                  const removed = typeof row.removed === 'number' ? row.removed : 0
                  const total = typeof row.total === 'number' ? row.total : 0
                  const activeHere = affects(row) && row && row.activeInTarget === true
                  return h('div', { key: (row && row.id) || ('import-' + index), className: 'pc-blockrow pc-importrow' },
                    h('span', { className: 'pc-badge' + (action === 'unchanged' ? '' : ' on') }, label),
                    h('span', { className: 'pc-blocktitle' }, (row && row.title) || ''),
                    activeHere ? h('span', { className: 'pc-badge on' }, t('import.activeBadge')) : null,
                    h('span', { className: 'pc-hint inline' }, t('import.blockCounts', { added: added, skipped: skipped, removed: removed, total: total })))
                })))
      }

      return h('section', { className: 'pc-section pc-import' },
        h('div', { className: 'pc-exporthead' },
          h('h3', { className: 'pc-h3' }, t('import.title')),
          h('span', { className: 'pc-hint inline' }, t('import.chars', { n: text.length }))),
        h('p', { className: 'pc-hint' }, t('import.hint')),
        h('div', { className: 'pc-inline' },
          h('span', { className: 'pc-label', 'aria-hidden': 'true' }, t('import.pick')),
          h('input', {
            type: 'file',
            className: 'pc-file',
            accept: '.md,.markdown,.txt,text/markdown,text/plain',
            'aria-label': t('import.pick'),
            disabled: busy || previewing,
            onChange: onFile,
          }),
          fileName ? h('span', { className: 'pc-hint inline' }, t('import.file', { name: fileName })) : null),
        h('label', { className: 'pc-field' },
          h('span', { className: 'pc-label' }, t('import.input')),
          h('textarea', {
            className: 'pc-textarea pc-importtext',
            rows: 8,
            spellCheck: false,
            value: text,
            placeholder: t('import.placeholder'),
            'aria-label': t('import.input'),
            onChange: function (event) {
              setText(event && event.target ? String(event.target.value == null ? '' : event.target.value) : '')
              setReport(null)
            },
          })),
        h('label', { className: 'pc-check' },
          h('input', {
            type: 'checkbox',
            checked: replace,
            disabled: busy || previewing,
            onChange: function (event) {
              setReplace(!!(event && event.target && event.target.checked))
              setReport(null)
            },
          }),
          h('span', null, t('import.replace'))),
        h('p', { className: 'pc-hint' }, t('import.replaceHint')),
        h('label', { className: 'pc-check' },
          h('input', {
            type: 'checkbox',
            checked: applySoft,
            disabled: busy || previewing,
            onChange: function (event) {
              setApplySoft(!!(event && event.target && event.target.checked))
              setReport(null)
            },
          }),
          h('span', null, t('import.applySoft'))),
        h('p', { className: 'pc-hint' }, t('import.applySoftHint')),
        h('p', { className: 'pc-hint' }, t('import.activeScopeHint')),
        h('div', { className: 'pc-actions' },
          h('button', { type: 'button', className: 'pc-btn', disabled: busy || previewing || !text.trim(), onClick: onPreview }, previewing ? t('import.previewing') : t('import.preview')),
          h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || previewing || !canConfirm, onClick: onImport }, t('import.run')),
          h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy || previewing || (!text && !fileName && !report && !showPreview), onClick: onClear }, t('import.clear'))),
        showPreview ? renderReport(showPreview, true) : null,
        report && typeof report === 'object' ? renderReport(report, false) : null)
    }

    function PreviewTab(props) {
      const t = props.t
      const store = props.store
      const meta = props.meta || {}
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const active = props.active !== false

      const [target, setTarget] = useState('')
      const [result, setResult] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(false)
      const [nonce, setNonce] = useState(0)
      const seq = useRef(0)
      const storeKey = JSON.stringify(store)
      const options = previewOptions(store, meta)
      const effective = targetAvailable(target, options) ? target : ''

      useEffect(function () {
        if (!active) return undefined
        const my = ++seq.current
        setLoading(true)
        const list = previewOptions(store, meta)
        const chosen = targetAvailable(target, list) ? target : ''
        const q = previewQuery(chosen, store, meta)
        apiGet('/preview' + (q ? '?' + q : ''))
          .then(function (res) {
            if (seq.current !== my) return
            setResult(res)
            setError('')
          })
          .catch(function (err) {
            if (seq.current !== my) return
            setError(messageOf(err))
          })
          .then(function () { if (seq.current === my) setLoading(false) })
        return function () { if (seq.current === my) seq.current++ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [active, target, storeKey, nonce])

      const soft = store.soft === true
      const toggleSoft = function () {
        run('setSoft', { enabled: !soft }, t('preview.softSaved'))
      }
      const copy = function () {
        const text = result && typeof result.text === 'string' ? result.text : ''
        copyText(text).then(function (ok) {
          notify(ok ? 'ok' : 'err', ok ? t('preview.copied') : t('preview.copyFail'))
        })
      }
      const exportName = 'persona.md'
      const exportText = result && typeof result.markdown === 'string' ? result.markdown : ''
      const exportCopy = function () {
        copyText(exportText).then(function (ok) {
          notify(ok ? 'ok' : 'err', ok ? t('preview.exportCopied') : t('preview.copyFail'))
        })
      }
      const exportDownload = function () {
        const ok = saveTextFile(exportText, exportName)
        notify(ok ? 'ok' : 'err', ok ? t('preview.exportDownloaded', { filename: exportName }) : t('preview.exportFail'))
      }

      const groups = []
      if (options.sessions.length) {
        groups.push(h('optgroup', { key: 'sessions', label: t('preview.sessionGroup') },
          options.sessions.map(function (item) { return h('option', { key: item.value, value: item.value }, item.label) })))
      }
      if (options.projects.length) {
        groups.push(h('optgroup', { key: 'projects', label: t('preview.projectGroup') },
          options.projects.map(function (item) { return h('option', { key: item.value, value: item.value }, item.label) })))
      }
      if (options.presets.length) {
        groups.push(h('optgroup', { key: 'presets', label: t('preview.presetGroup') },
          options.presets.map(function (item) { return h('option', { key: item.value, value: item.value }, item.label) })))
      }

      const controls = h('div', { className: 'pc-preview-controls' },
        h('div', { className: 'pc-row pc-row-wrap' },
          h('label', { className: 'pc-field pc-grow' },
            h('span', { className: 'pc-label' }, t('preview.target')),
            h('select', {
              className: 'pc-input',
              value: effective,
              'aria-label': t('preview.target'),
              onChange: function (event) { setTarget(event.target.value) },
            },
              h('option', { value: '' }, t('preview.global')),
              groups)),
          h('div', { className: 'pc-inline' },
            h('button', { type: 'button', className: 'pc-btn', disabled: loading, onClick: function () { setNonce(function (n) { return n + 1 }) } }, t('preview.refresh')),
            h('button', { type: 'button', className: 'pc-btn', disabled: loading || !result, onClick: copy }, t('preview.copy')))),
        h('div', { className: 'pc-row pc-softrow' },
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': soft ? 'true' : 'false',
            'aria-label': t('preview.soft'),
            className: 'pc-switch' + (soft ? ' on' : ''),
            disabled: busy,
            onClick: toggleSoft,
          }, h('span', { className: 'pc-switchdot' })),
          h('span', { className: 'pc-label' }, t('preview.soft')),
          h('span', { className: 'pc-hint inline' }, t('preview.softHint'))),
        h('p', { className: 'pc-hint' }, t('preview.livePreview')))

      const sections = []
      if (loading) sections.push(h('p', { key: 'loading', className: 'pc-hint', role: 'status' }, t('preview.loading')))
      if (error) {
        sections.push(h('div', { key: 'error', className: 'pc-box err', role: 'alert' }, t('preview.error') + error))
      }
      if (result) {
        const layers = Array.isArray(result.layers) ? result.layers : []
        const blocks = Array.isArray(result.blocks) ? result.blocks : []
        const stats = result.stats || {}
        const stat = function (label, n) {
          return h('div', { key: label, className: 'pc-stat' },
            h('dt', null, label),
            h('dd', null, String(n === undefined || n === null ? 0 : n)))
        }
        sections.push(h('div', { key: 'result', className: 'pc-result' },
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.source')),
            h('p', { className: 'pc-value' }, sourceLabel(t, result.source))),
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.layers')),
            layers.length === 0
              ? h('p', { className: 'pc-hint' }, t('preview.noLayers'))
              : h('div', { className: 'pc-blocklist' },
                  layers.map(function (layer, index) {
                    return h('div', { key: layer.label + ':' + index, className: 'pc-layer' },
                      h('span', { className: 'pc-badge ' + (layer.merged ? '' : 'on') }, t(layer.merged ? 'preview.merged' : 'preview.main')),
                      h('span', { className: 'pc-blocktitle' }, layer.label),
                      h('span', { className: 'pc-hint inline' }, layer.modeName || t('preview.modeNone')),
                      h('span', { className: 'pc-hint inline' }, t('preview.count', { n: layer.clauses || 0 })))
                  }))),
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.blocks')),
            blocks.length === 0
              ? h('p', { className: 'pc-hint' }, t('preview.noBlocks'))
              : h('div', { className: 'pc-blocklist' },
                  blocks.map(function (block) {
                    const from = (Array.isArray(block.sources) ? block.sources : []).map(function (kind) { return t('preview.source.' + kind) }).join(' / ')
                    return h('div', { key: block.id || block.title, className: 'pc-blockrow pc-mergedrow' },
                      h('span', { className: 'pc-blocktitle' }, block.title),
                      h('span', { className: 'pc-hint inline' }, t('preview.count', { n: block.clauses || 0 })),
                      h('span', { className: 'pc-hint inline' }, t('preview.from', { layers: from })))
                  }))),
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.stats')),
            h('dl', { className: 'pc-stats' },
              stat(t('preview.stat.chars'), stats.chars),
              stat(t('preview.stat.blocks'), stats.blocks),
              stat(t('preview.stat.clauses'), stats.clauses),
              stat(t('preview.stat.dedupedBlocks'), stats.dedupedBlocks),
              stat(t('preview.stat.dedupedClauses'), stats.dedupedClauses))),
          result.truncated ? h('div', { className: 'pc-box warn', role: 'alert' }, t('preview.truncated')) : null,
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.prompt')),
            result.text
              ? h('pre', { className: 'pc-prompt' }, result.text)
              : h('p', { className: 'pc-hint' }, t('preview.emptyPrompt'))),
          h('div', { key: 'export', className: 'pc-section pc-export' },
            h('div', { className: 'pc-exporthead' },
              h('h3', { className: 'pc-h3' }, t('preview.export')),
              h('span', { className: 'pc-hint inline' }, t('preview.exportChars', { n: exportText.length }))),
            h('p', { className: 'pc-hint' }, t('preview.exportHint')),
            h('textarea', {
              className: 'pc-textarea pc-exporttext',
              readOnly: true,
              spellCheck: false,
              rows: 10,
              value: exportText,
              'aria-label': t('preview.export'),
              onFocus: function (event) { try { event.target.select() } catch (error) { /* ignore */ } },
            }),
            h('div', { className: 'pc-actions' },
              h('button', { type: 'button', className: 'pc-btn', disabled: loading || !exportText, onClick: exportCopy }, t('preview.exportCopy')),
              h('button', { type: 'button', className: 'pc-btn primary', disabled: loading || !exportText, onClick: exportDownload }, t('preview.exportDownload')),
              exportText ? null : h('span', { className: 'pc-hint inline' }, t('preview.exportEmpty'))))))
      }

      return h('div', { className: 'pc-preview' }, controls, sections,
        h(ImportMarkdown, { t: t, busy: busy, run: run, notify: notify, query: previewQuery(effective, store, meta) }))
    }

    // ── 任务途中回铃：总开关、阈值与时机预览 ─────────────────────────────────

    const REMINDER_DEFAULTS = { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false }
    const REMINDER_EVERY = { min: 5, max: 12 }
    const REMINDER_PRESSURE = { min: 30, max: 90 }

    /** 把宿主给的 reminder 收成一份合法的已保存设置，缺字段回落到默认值。 */
    function reminderSaved(value) {
      const source = value && typeof value === 'object' ? value : {}
      const every = Number.isInteger(source.every) && source.every >= REMINDER_EVERY.min && source.every <= REMINDER_EVERY.max
        ? source.every : REMINDER_DEFAULTS.every
      const pressure = typeof source.pressure === 'number' && Number.isFinite(source.pressure)
        && source.pressure >= REMINDER_PRESSURE.min / 100 && source.pressure <= REMINDER_PRESSURE.max / 100
        ? source.pressure : REMINDER_DEFAULTS.pressure
      return {
        enabled: source.enabled !== false,
        every: every,
        pressure: pressure,
        onRepeat: source.onRepeat !== false,
        onError: source.onError !== false,
        softHint: source.softHint === true,
      }
    }

    /** 已保存设置 → 表单草稿：阈值转成便于编辑的整数字符串。 */
    function reminderDraftOf(value) {
      const saved = reminderSaved(value)
      return {
        enabled: saved.enabled,
        every: String(saved.every),
        pressure: String(Math.round(saved.pressure * 100)),
        onRepeat: saved.onRepeat,
        onError: saved.onError,
        softHint: saved.softHint,
      }
    }

    /** 校验表单草稿；成功时 value 可直接作为 setReminder 的 input。 */
    function parseReminderDraft(draft) {
      const source = draft && typeof draft === 'object' ? draft : {}
      const everyText = String(source.every == null ? '' : source.every).trim()
      const pressureText = String(source.pressure == null ? '' : source.pressure).trim()
      const everyNumber = /^\d+$/.test(everyText) ? Number(everyText) : NaN
      const pressureNumber = /^\d+$/.test(pressureText) ? Number(pressureText) : NaN
      const invalid = {}
      if (!(Number.isInteger(everyNumber) && everyNumber >= REMINDER_EVERY.min && everyNumber <= REMINDER_EVERY.max)) invalid.every = true
      if (!(Number.isInteger(pressureNumber) && pressureNumber >= REMINDER_PRESSURE.min && pressureNumber <= REMINDER_PRESSURE.max)) invalid.pressure = true
      return {
        ok: !invalid.every && !invalid.pressure,
        invalid: invalid,
        value: {
          enabled: source.enabled !== false,
          every: everyNumber,
          pressure: pressureNumber / 100,
          onRepeat: source.onRepeat !== false,
          onError: source.onError !== false,
          softHint: source.softHint === true,
        },
      }
    }

    function ReminderTab(props) {
      const store = props.store
      const t = props.t
      const run = props.run
      const busy = props.busy
      const notify = props.notify
      const saved = reminderDraftOf(store.reminder)
      const savedKey = JSON.stringify([saved.enabled, saved.every, saved.pressure, saved.onRepeat, saved.onError, saved.softHint])
      const [draft, setDraft] = useState(function () { return reminderDraftOf(store.reminder) })
      useEffect(function () { setDraft(reminderDraftOf(store.reminder)) }, [savedKey])
      const dirty = JSON.stringify([draft.enabled, draft.every, draft.pressure, draft.onRepeat, draft.onError, draft.softHint]) !== savedKey
      const parsed = parseReminderDraft(draft)

      const patch = function (field, value) {
        const next = {}
        next[field] = value
        setDraft(function (prev) { return Object.assign({}, prev, next) })
      }
      const toggle = function (field) {
        setDraft(function (prev) {
          const next = Object.assign({}, prev)
          next[field] = !prev[field]
          return next
        })
      }
      const edit = function (field) {
        return function (event) { patch(field, event && event.target ? event.target.value : '') }
      }
      const discard = function () { setDraft(reminderDraftOf(store.reminder)) }
      const restoreDefaults = function () { setDraft(reminderDraftOf(REMINDER_DEFAULTS)) }
      const save = function () {
        if (!parsed.ok) {
          const message = parsed.invalid.every && parsed.invalid.pressure
            ? t('reminder.everyInvalid') + ' ' + t('reminder.pressureInvalid')
            : (parsed.invalid.every ? t('reminder.everyInvalid') : t('reminder.pressureInvalid'))
          notify('err', message)
          return
        }
        run('setReminder', { input: parsed.value }, t('reminder.saved'), function (data) {
          if (data && data.reminder) setDraft(reminderDraftOf(data.reminder))
        })
      }

      const switchButton = function (field, labelKey) {
        const on = draft[field] === true
        return h('button', {
          type: 'button',
          role: 'switch',
          className: 'pc-switch' + (on ? ' on' : ''),
          'aria-checked': on ? 'true' : 'false',
          'aria-label': t(labelKey),
          disabled: busy,
          onClick: function () { toggle(field) },
        }, h('span', { className: 'pc-switchdot', 'aria-hidden': 'true' }))
      }
      const optionRow = function (field, labelKey, hintKey) {
        return h('div', { className: 'pc-reminder-option' },
          switchButton(field, labelKey),
          h('div', { className: 'pc-reminder-optiontext' },
            h('span', { className: 'pc-label' }, t(labelKey)),
            h('p', { className: 'pc-hint' }, t(hintKey))))
      }

      const previewItems = []
      if (draft.enabled) {
        if (!parsed.invalid.every) previewItems.push(t('reminder.previewEvery', { every: parsed.value.every }))
        if (!parsed.invalid.pressure) previewItems.push(t('reminder.previewPressure', { pressure: Math.round(parsed.value.pressure * 100) }))
        previewItems.push(t(draft.onRepeat ? 'reminder.previewRepeatOn' : 'reminder.previewRepeatOff'))
        previewItems.push(t(draft.onError ? 'reminder.previewErrorOn' : 'reminder.previewErrorOff'))
        const softHintKey = !draft.softHint ? 'reminder.previewSoftHintOff' : (store && store.soft === true ? 'reminder.previewSoftHintOnActive' : 'reminder.previewSoftHintOnIdle')
        previewItems.push(t(softHintKey))
      }

      const settings = h('section', { className: 'pc-section' },
        h('div', { className: 'pc-sectionhead' },
          h('h3', { className: 'pc-h3' }, t('reminder.title')),
          h('span', { className: 'pc-state ' + (dirty ? 'dirty' : 'clean'), role: 'status' }, dirty ? t('reminder.unsaved') : t('reminder.clean'))),
        h('div', { className: 'pc-reminder-master' },
          switchButton('enabled', 'reminder.enabled'),
          h('div', { className: 'pc-reminder-mastertext' },
            h('span', { className: 'pc-label' }, t('reminder.enabled')),
            h('p', { className: 'pc-hint' }, t('reminder.enabledHint')))),
        h('div', { className: 'pc-reminder-grid' },
          h('label', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('reminder.every')),
            h('input', {
              type: 'number', className: 'pc-input', inputMode: 'numeric', min: REMINDER_EVERY.min, max: REMINDER_EVERY.max, step: 1,
              value: draft.every, 'aria-label': t('reminder.every'), 'aria-invalid': parsed.invalid.every ? 'true' : undefined,
              onChange: edit('every'),
            }),
            h('p', { className: 'pc-hint' }, t('reminder.everyHint'))),
          h('label', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('reminder.pressure')),
            h('input', {
              type: 'number', className: 'pc-input', inputMode: 'numeric', min: REMINDER_PRESSURE.min, max: REMINDER_PRESSURE.max, step: 1,
              value: draft.pressure, 'aria-label': t('reminder.pressure'), 'aria-invalid': parsed.invalid.pressure ? 'true' : undefined,
              onChange: edit('pressure'),
            }),
            h('p', { className: 'pc-hint' }, t('reminder.pressureHint')))),
        h('div', { className: 'pc-reminder-options' },
          optionRow('onRepeat', 'reminder.onRepeat', 'reminder.onRepeatHint'),
          optionRow('onError', 'reminder.onError', 'reminder.onErrorHint'),
          optionRow('softHint', 'reminder.softHint', 'reminder.softHintHint')),
        h('div', { className: 'pc-actions' },
          h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || !dirty, onClick: save }, t('reminder.save')),
          h('button', { type: 'button', className: 'pc-btn', disabled: busy || !dirty, onClick: discard }, t('reminder.discard')),
          h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: restoreDefaults }, t('reminder.defaults'))))

      const preview = h('section', { className: 'pc-section pc-reminder-preview' },
        h('h3', { className: 'pc-h3' }, t('reminder.preview')),
        h('p', { className: 'pc-hint' }, t('reminder.previewHint')),
        draft.enabled
          ? h('ul', { className: 'pc-reminder-lines' }, previewItems.map(function (line, index) { return h('li', { key: String(index) }, line) }))
          : h('p', { className: 'pc-hint' }, t('reminder.previewOff')),
        parsed.ok ? null : h('p', { className: 'pc-hint pc-field-error', role: 'alert' }, t('reminder.previewInvalid')),
        h('p', { className: 'pc-hint' }, t('reminder.previewNote')))

      return h('div', { className: 'pc-reminder' },
        h('p', { className: 'pc-hint' }, t('reminder.intro')),
        settings,
        preview)
    }

    // ── 样式（全部走主题令牌，深浅色自动跟随）──────────────────────────────────

    const CSS = `
.pc-root{display:flex;flex-direction:column;gap:12px;padding:2px 0 12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55}
.pc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.pc-headtext{display:flex;flex-direction:column;gap:4px;min-width:0}
.pc-title{margin:0;font-size:19px;font-weight:740;letter-spacing:-.3px;color:var(--dsw-alias-label-primary)}
.pc-sub{margin:0;font-size:12.5px;line-height:1.65;color:var(--dsw-alias-label-secondary);max-width:78ch}
.pc-headside{display:flex;align-items:center;gap:8px}
.pc-busy{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.pc-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12.5px}
.pc-box{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;font-size:12px;line-height:1.6;word-break:break-word}
.pc-box.ok{border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f8f5b) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f8f5b) 8%,transparent);color:var(--dsw-alias-state-success-primary,#2f8f5b)}
.pc-box.err{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 8%,transparent);color:var(--dsw-alias-state-error-primary,#c0392b)}
.pc-box.warn{border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#a06a1f) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#a06a1f) 9%,transparent);color:var(--dsw-alias-state-warning-primary,#a06a1f)}
.pc-noticetext{flex:1;min-width:0}
.pc-tabs{display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.pc-tab{appearance:none;border:0;background:transparent;padding:8px 14px;font-size:12.5px;font-weight:620;color:var(--dsw-alias-label-secondary);cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;border-radius:6px 6px 0 0}
.pc-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.pc-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-tab:focus-visible,.pc-btn:focus-visible,.pc-seg:focus-visible,.pc-input:focus-visible,.pc-textarea:focus-visible,.pc-listitem:focus-visible,.pc-switch:focus-visible{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 22%,transparent)}
.pc-panel{padding-top:4px}
.pc-compose,.pc-preview,.pc-presets{display:flex;flex-direction:column;gap:12px}
.pc-row{display:flex;align-items:flex-end;gap:10px}
.pc-row-wrap{flex-wrap:wrap}
.pc-row+.pc-row{margin-top:0}
.pc-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.pc-grow{flex:1;min-width:0}
.pc-label{font-size:12px;font-weight:620;color:var(--dsw-alias-label-primary)}
.pc-tier{display:inline-flex;padding:2px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 55%,transparent);border:1px solid var(--dsw-alias-border-l1);gap:2px}
.pc-seg{appearance:none;border:0;background:transparent;padding:5px 14px;border-radius:7px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pc-seg.on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.pc-input,.pc-textarea,.pc-prompt,.pc-code{font-family:inherit}
.pc-input,.pc-textarea{width:100%;box-sizing:border-box;border-radius:8px;font-size:12.5px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.06));color:var(--dsw-alias-label-primary);padding:0 10px}
.pc-input{height:32px}
.pc-textarea{padding:8px 10px;resize:vertical;line-height:1.6;min-height:54px;display:block}
.pc-inline{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pc-hint{margin:0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.pc-hint.inline{display:inline}
.pc-merges{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.pc-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;min-width:0}
.pc-check input{flex:none;margin:0;width:14px;height:14px;accent-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-section{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#888) 55%,transparent)}
.pc-h3{margin:0;font-size:12.5px;font-weight:660;color:var(--dsw-alias-label-primary)}
.pc-blocklist,.pc-clause-list{display:flex;flex-direction:column;gap:6px}
.pc-block{padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-block.is-off,.pc-clause.is-off{opacity:.55}
.pc-blockhead{display:flex;align-items:center;gap:8px}
.pc-blocktitle{font-size:12.5px;font-weight:620;color:var(--dsw-alias-label-primary);min-width:0;overflow-wrap:anywhere}
.pc-blockrow{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-badge{flex:none;display:inline-block;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:620;line-height:1.6;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3,#888) 60%,transparent)}
.pc-badge.on{color:var(--dsw-alias-state-business-primary,#3b82f6);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 9%,transparent)}
.pc-badge.off{color:var(--dsw-alias-label-tertiary)}
.pc-clauses{display:flex;flex-direction:column;gap:4px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--dsw-alias-border-l1)}
.pc-clause{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.pc-clause input{flex:none;margin-top:3px;width:14px;height:14px;accent-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-clausetext{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.pc-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pc-btn{appearance:none;height:30px;padding:0 14px;border-radius:8px;font-size:12px;font-weight:620;cursor:pointer;white-space:nowrap;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 80%,transparent);color:var(--dsw-alias-label-primary)}
.pc-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.16));border-color:var(--dsw-alias-border-l2)}
.pc-btn.primary{border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-btn.primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 86%,#fff)}
.pc-btn.danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 45%,transparent);color:var(--dsw-alias-state-error-primary,#c0392b);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 8%,transparent)}
.pc-btn.ghost{background:transparent}
.pc-btn.small{height:25px;padding:0 9px;font-size:11.5px;border-radius:7px}
.pc-btn:disabled{opacity:.45;cursor:not-allowed}
.pc-state{font-size:11.5px;margin-left:auto}
.pc-state.dirty{color:var(--dsw-alias-state-warning-primary,#a06a1f)}
.pc-state.clean{color:var(--dsw-alias-label-tertiary)}
.pc-orphans{margin-top:2px}
.pc-orphanlist{display:flex;flex-direction:column;gap:6px}
.pc-orphanrow{display:flex;align-items:center;justify-content:space-between;gap:10px}
.pc-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.pc-split{display:grid;grid-template-columns:minmax(170px,220px) minmax(0,1fr);gap:14px;align-items:start}
@media (max-width:760px){.pc-split{grid-template-columns:minmax(0,1fr)}}
.pc-side{display:flex;flex-direction:column;gap:8px;min-width:0}
.pc-list{display:flex;flex-direction:column;gap:3px;max-height:52vh;overflow:auto;padding-right:2px}
.pc-listitem{appearance:none;display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:7px 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12.5px;cursor:pointer}
.pc-listitem:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary)}
.pc-listitem.on{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 11%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 30%,transparent);color:var(--dsw-alias-label-primary);font-weight:620}
.pc-listname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-editor{display:flex;flex-direction:column;gap:10px;min-width:0}
.pc-clause-edit{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-clause-edit.is-off .pc-textarea{opacity:.6}
.pc-clause-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.pc-presetlist{display:flex;flex-direction:column;gap:8px}
.pc-presetrow{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#888) 55%,transparent)}
.pc-presetinfo{flex:1;min-width:200px;display:flex;flex-direction:column;gap:2px}
.pc-presetname{font-size:13px;font-weight:640;color:var(--dsw-alias-label-primary)}
.pc-presetmode{width:min(320px,100%)}
.pc-preview-controls{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#888) 55%,transparent)}
.pc-softrow{align-items:center;gap:8px}
.pc-switch{appearance:none;flex:none;width:36px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3,#888) 70%,transparent);position:relative;cursor:pointer;padding:0;transition:background .15s}
.pc-switchdot{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .15s}
.pc-switch.on{background:var(--dsw-alias-state-business-primary,#3b82f6);border-color:transparent}
.pc-switch.on .pc-switchdot{left:18px}
.pc-switch:disabled{opacity:.5;cursor:not-allowed}
.pc-result{display:flex;flex-direction:column;gap:10px}
.pc-value{margin:0;font-size:12.5px;font-weight:620;color:var(--dsw-alias-label-primary)}
.pc-layer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05));border:1px solid var(--dsw-alias-border-l1)}
.pc-mergedrow{justify-content:flex-start}
.pc-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;margin:0}
.pc-stat{padding:8px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05));border:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:2px}
.pc-stat dt{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.pc-stat dd{margin:0;font-size:16px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.pc-prompt{margin:0;padding:12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08));font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;max-height:46vh;overflow:auto;color:var(--dsw-alias-label-primary)}
.pc-exporthead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pc-exporttext{min-height:180px;max-height:44vh;padding:10px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08))}
.pc-file{font-family:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);max-width:100%}
.pc-file:focus-visible{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 22%,transparent);border-radius:6px}
.pc-import{display:flex;flex-direction:column;gap:8px}
.pc-importtext{min-height:140px;max-height:44vh;padding:10px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65}
.pc-importreport{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 45%,transparent)}
.pc-importrow{justify-content:flex-start}
.pc-reminder{display:flex;flex-direction:column;gap:12px}
.pc-sectionhead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pc-reminder-master{display:flex;align-items:flex-start;gap:10px}
.pc-reminder-mastertext,.pc-reminder-optiontext{display:flex;flex-direction:column;gap:2px;min-width:0}
.pc-reminder-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px 16px}
.pc-reminder-options{display:flex;flex-direction:column;gap:8px}
.pc-reminder-option{display:flex;align-items:flex-start;gap:10px}
.pc-reminder-master .pc-switch,.pc-reminder-option .pc-switch{margin-top:1px}
.pc-reminder-lines{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.pc-field-error{color:var(--dsw-alias-state-error-primary,#c0392b)}
`

    // ── 接进 shell ────────────────────────────────────────────────────────────

    const inject = ['slots', 'locale']

    function apply(ctx) {
      ctx.effect(function () {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'dsh-persona-composer')
        style.textContent = CSS
        document.head.appendChild(style)
        return function () { style.remove() }
      }, 'dsh-persona-composer: styles')

      const locale = ctx.locale
      let translate = null
      if (locale && typeof locale.bind === 'function') {
        ctx.effect(function () {
          let off = null
          if (typeof locale.register === 'function') {
            try { off = locale.register(NS, { zh: DICT.zh, en: DICT.en }) } catch (error) { off = null }
          }
          return function () {
            if (typeof off === 'function') {
              try { off() } catch (error) { /* already disposed */ }
            }
          }
        }, 'dsh-persona-composer: locale')
        const bound = locale.bind(NS)
        translate = function (key, vars) { return bound(key, vars) }
      }
      const t = makeT(translate)

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'persona-composer',
          order: 47,
          label: function () { return t('nav') },
          locale: NS,
        }, function () {
          return h(PersonaComposerBoundary, { t: t }, h(LocaleBoundary, { locale: locale, t: t }))
        })
      })
    }

    module.exports = {
      name: 'persona-composer',
      inject: inject,
      apply: apply,
      __test: {
        DICT: DICT,
        NS: NS,
        CSS: CSS,
        makeT: makeT,
        formatText: formatText,
        messageOf: messageOf,
        saveTextFile: saveTextFile,
        readMarkdownFile: readMarkdownFile,
        importReportCounts: importReportCounts,
        pathKey: pathKey,
        canonicalScope: canonicalScope,
        canonicalBlockDraft: canonicalBlockDraft,
        canonicalModeDraft: canonicalModeDraft,
        sanitizeScopeDraft: sanitizeScopeDraft,
        draftFromScope: draftFromScope,
        parsePreviewJson: readJson,
        previewQuery: previewQuery,
        previewQueryBody: previewQueryBody,
        previewOptions: previewOptions,
        targetAvailable: targetAvailable,
        sourceLabel: sourceLabel,
        presetRows: presetRows,
        blockDraftOf: blockDraftOf,
        modeDraftOf: modeDraftOf,
        REMINDER_DEFAULTS: REMINDER_DEFAULTS,
        reminderSaved: reminderSaved,
        reminderDraftOf: reminderDraftOf,
        parseReminderDraft: parseReminderDraft,
        ReminderTab: ReminderTab,
        ImportMarkdown: ImportMarkdown,
        BlocksTab: BlocksTab,
        ModesTab: ModesTab,
        PresetsTab: PresetsTab,
        PreviewTab: PreviewTab,
        App: App,
      },
    }
    return module.exports
  },
})
