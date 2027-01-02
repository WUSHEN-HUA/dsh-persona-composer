/**
 * dsh-persona-composer —— 浏览器半侧（手写的 __ModuleLoader__ bundle，无构建步骤）。
 *
 * DSH 设置页的「人格编排」包含「编排」「编辑」「模式」「预设」「回铃」「预览」六个标签页。
 * 在「编辑」页维护板块与条例文本，在「模式」页设置启用的板块与条例。
 *
 * 所有读写走 DSH 现有的普通 Remote：personaComposer.getState / preview / action。
 * 预览结果已含完整 Markdown；界面可直接复制/下载，不另发请求。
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
    const REMOTE_PACKAGE = 'dsh-persona-composer'
    const REMOTE_NAMESPACE = 'personaComposer'
    const NO_MODE = '__none__'
    const CUSTOM = '__custom__'
    const NEW = '__new__'
    let itemTabsId = 0

    // ── 文案字典（随 ctx.locale.register 注册到 Client locale 服务）──────────────

    const DICT = {
      zh: {
        nav: '人格编排',
        title: '人格编排',
        subtitle: '把人格拆成板块与条例，按全局、项目、会话三层编排；保存后从下一次模型步骤起生效，无需重启。',
        loading: '读取中…',
        reload: '刷新列表',
        reloadHint: '仅更新会话、项目和预设列表，不重新读取板块与条例，也不改动未保存的草稿。',
        retry: '重试',
        dismiss: '关闭提示',
        cancel: '取消',
        confirmDelete: '确认删除',
        tabsLabel: '人格编排标签页',
        'tab.compose': '编排',
        'tab.edit': '编辑',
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
        'scope.mode': '模式',
        'scope.project': '项目',
        'scope.session': '会话',
        'compose.project': '项目',
        'compose.chooseProject': '请选择项目…',
        'compose.custom': '手动输入目录…',
        'compose.cwdPlaceholder': '例如 D:\\work\\project',
        'compose.loadCwd': '载入',
        'compose.session': '会话',
        'compose.chooseSession': '请选择会话…',
        'compose.sessionEmpty': '没有可单独配置的会话（已归档、已删除和子代理会话不在此列）。',
        'compose.sessionUntitled': '未命名会话',
        'compose.sessionNoFolder': '未记录目录',
        'compose.sessionLive': '运行中',
        'compose.sessionBlankHidden': '已隐藏 {n} 个从未开始过对话的空会话。',
        'compose.sessionTruncated': '会话较多，这里只列出最近 {n} 个（共 {total} 个）。',
        'compose.timeNow': '刚刚',
        'compose.timeMinutes': '{n} 分钟',
        'compose.timeHours': '{n} 小时',
        'compose.timeDays': '{n} 天',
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
        'compose.sessionNeeded': '请先选择一个会话。',
        'compose.orphanTitle': '孤儿会话设置',
        'compose.orphanHint': '这些会话已不存在（未归档），它们的私有配置不会生效，可在这里移除。',
        'compose.remove': '移除',
        'compose.orphanRemoved': '已移除该孤儿会话的私有配置。',
        'compose.archivedNote': '已归档、子代理、已结束的会话不能单独配置；归档时会自动清理其私有配置。',
        'compose.archivedCount': '已归档会话：{n} 个',
        'compose.nameCol': '板块',
        'compose.controlCol': '本层开关',
        'compose.editBlock': '编辑',
        'compose.contentEditor': '板块与条例内容编辑',
        'edit.hint': '在这里维护板块与条例文本，保存后即可在编排与模式中勾选；编排页每个板块右侧的「编辑」按钮会跳转到此页并选中对应板块。',
        'compose.emptyLayer': '这一层是空层：不改变人格，也不会挡住下层；实际生效时会自动跳过。',
        'compose.emptyLayerClear': '清除此空层',

        'blocks.new': '＋ 新建板块',
        'blocks.list': '板块列表',
        'blocks.name': '名称',
        'blocks.namePlaceholder': '板块名称',
        'blocks.desc': '说明（可选）',
        'blocks.descPlaceholder': '这个板块放什么',
        'blocks.clauses': '条例（{n}）',
        'blocks.emptyClauses': '还没有条例。点「＋ 添加条例」写第一条。',
        'blocks.clausePlaceholder': '写一条独立条例，例如：回答前先复述对方的请求。',
        'blocks.dragHint': '拖动调整顺序；拖到上方板块标签可转移',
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
        'blocks.moveHint': '拖动条例左上角的把手可调整顺序；拖到上方其它板块标签上，可把这条条例转移到那个板块（id 与勾选设置继续有效）。',
        'blocks.moveDirtyHint': '有未保存的改动：先保存当前板块，或放弃改动后，才能把条例拖到其它板块。',
        'blocks.noMoveTargets': '当前只有这一个板块，暂无其它板块可转移。',
        'blocks.moved': '条例已转移到「{title}」。',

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
        'modes.clausesHint': '在此设置模式启用的板块与条例。要新增、删除条例或修改条例文本，请打开「编辑」页。',

        'presets.follow': '跟随全局层（不单独绑定）',
        'presets.hint': '选择后立即保存。生效顺序：会话层 → 项目层 → 全局层 → 预设绑定——预设只兜底：上面各层（含叠加）一条生效条例都没有时，才按预设注入。',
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
        'preview.ignored': '被跳过的空层',
        'preview.emptyLayer': '{label}（空层，已跳过）',
        'preview.copy': '复制提示词',
        'preview.copied': '已复制提示词。',
        'preview.copyFail': '复制失败，请手动选择提示词文本复制。',
        'preview.refresh': '刷新预览',
        'preview.loading': '正在计算预览…',
        'preview.error': '预览失败：',
        'preview.source': '来源',
        'preview.effectiveSource': '生效来源',
        'preview.sourceNote': '实际来源：{source}',
        'preview.source.session': '会话层',
        'preview.source.project': '项目层',
        'preview.source.preset': '预设绑定',
        'preview.source.mode': '模式层',
        'preview.source.global': '全局层',
        'preview.source.none': '无',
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
        'preview.exportHint': '完整的 Markdown 文档：保留板块标题与列表结构，开启软破限时附录在末尾，且不受 40,000 字符截断。只读，不会改动任何配置；草稿请先保存再导出。',
        'preview.exportCopy': '复制 Markdown',
        'preview.exportCopied': '已复制 Markdown。',
        'preview.exportDownload': '下载 .md',
        'preview.exportDownloaded': '已开始下载 {filename}。',
        'preview.exportFail': '下载失败，请重试或复制文本。',
        'preview.exportChars': '{n} 字符',
        'preview.exportEmpty': '（空文档：当前没有可导出的内容）',
        'import.open': '导入',
        'import.title': '导入 Markdown',
        'import.hint': '选一个 .md 文件，或把全文粘贴到下面，先点「预览导入」解析文档，再勾选要入库的条例，最后「确认导入」。文档里的「## 标题」是板块，「- 条例」是条例。',
        'import.note': '导入只把板块和条例放进人格库，不会启用任何内容；要用的条例请到编排页或模式页自己勾选。',
        'import.close': '收起',
        'import.pick': '选择 Markdown 文件…',
        'import.file': '已读入：{name}',
        'import.picked': '已读入 {name}（{n} 字符）。点「预览导入」解析板块。',
        'import.readFail': '读取文件失败：',
        'import.input': '待导入的 Markdown',
        'import.placeholder': '在此粘贴 Markdown 全文，例如以「## 个性」开头的板块与「- 条例」列表…',
        'import.preview': '预览导入',
        'import.previewing': '正在预览…',
        'import.run': '确认导入',
        'import.clear': '清空',
        'import.empty': '请先选择 Markdown 文件或粘贴内容。',
        'import.saved': '已写入人格库（不会自动启用）。',
        'import.chars': '{n} 字符',
        'import.previewTitle': '导入预览（尚未写入）',
        'import.reportTitle': '导入结果',
        'import.stalePreview': '文本、勾选或目标板块已变化，请重新「预览导入」后再确认。',
        'import.summary': '新建板块 {created} · 更新板块 {updated} · 新增条例 {added} · 跳过重复 {skipped}',
        'import.unchangedNote': '这次没有改动任何板块。',
        'import.action.created': '新建',
        'import.action.merged': '合并',
        'import.action.unchanged': '无变化',
        'import.blockCounts': '新增 {added} · 跳过 {skipped} · 现有 {total} 条',
        'import.selectTitle': '选择要导入的条例（默认全不勾）',
        'import.selectHint': '勾板块 = 全选该板块下的条例；展开后可只勾其中几条。右侧目标下拉决定并入哪个现有板块，默认按标题匹配、未匹配则新建；只对勾选的板块生效。',
        'import.pickGroup': '全选「{title}」下的条例',
        'import.pickedCount': '已勾选 {n} 条',
        'import.mappingClauses': '{n} 条',
        'import.mappingAuto': '按标题匹配 / 新建',
        'import.mappingTargetFor': '「{title}」要导入到哪个板块',
        'import.mappingDuplicate': '「{source}」与已映射的来源不能同时导入同一个目标板块「{target}」。',
        'import.fromSource': '来自文档板块：{title}',
        'blocks.pick': '从上方选择一个板块，或点「＋ 新建板块」开始。',
        'presets.missingMode': '（绑定的模式已不存在）',

        'tab.reminder': '回铃',
        'reminder.title': '任务途中回铃',
        'reminder.intro': '长任务途中按下面的阈值，向对话追加一条执守摘要提醒；它不修改最终提示词，也不会出现在「预览」页的提示词文本里。',
        'reminder.enabled': '启用回铃',
        'reminder.enabledHint': '总开关。关闭后间隔、压力、重复调用和报错都不再回铃，下面的阈值会原样保留。',
        'reminder.every': '工具调用间隔（次）',
        'reminder.everyHint': '每 1–200 次直接工具调用回铃一次。',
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
        'reminder.everyInvalid': '工具调用间隔需为 1–200 的整数。',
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
        'reminder.previewNote': '只有当前生效的回铃内容不为空时才会回铃；子代理与嵌套调用不计入。',
        'reminder.previewInvalid': '有字段填写无效，修正后才能保存并按新阈值回铃。',
        'reminder.scope': '回铃作用域',
        'reminder.scopeItem.global': '所有会话的兜底设置',
        'reminder.scopeItem.mode': '按注入模式覆盖',
        'reminder.scopeItem.project': '按项目目录覆盖',
        'reminder.scopeItem.session': '只对一个会话生效',
        'reminder.scopeHint': '解析顺序：会话 > 项目 > 模式 > 全局；每层只覆盖它自己设置的字段，未设置的沿用上层。回铃默认关闭，全局开启后可在任一层用「在此范围关闭回铃」单独关闭。',
        'reminder.mode': '注入模式',
        'reminder.chooseMode': '请选择注入模式…',
        'reminder.modeNeeded': '请先选择一个注入模式。',
        'reminder.projectNeeded': '请先选择项目，或输入项目目录后点「载入」。',
        'reminder.sessionNeeded': '请先选择一个会话。',
        'reminder.following': '当前跟随上层（实际生效来自：{source}）。表单显示的是实际生效的值；点「自定义设置」后保存为这一层自己的设置。',
        'reminder.overrideNote': '这一层有自己的回铃设置，会覆盖上层同名字段。',
        'reminder.customize': '自定义设置',
        'reminder.customized': '已在这一层保存自定义回铃设置。',
        'reminder.offHere': '在此范围关闭回铃',
        'reminder.offHereDone': '已在此范围关闭回铃。',
        'reminder.follow': '跟随上层',
        'reminder.followDone': '已清除这一层的回铃设置，改为跟随上层。',
        'reminder.scopeSaved': '此范围的回铃设置已保存，下一次模型步骤起生效。',
        'reminder.saveScope': '保存此层回铃',
        'reminder.content': '回铃内容',
        'reminder.contentHint': '所有规则共用这一份内容。默认只注入「守则」板块；展开可逐条关闭条例，全部不选则不会回铃。',
        'reminder.contentSplit': '有 {n} 条规则单独设置过内容，与这份共用内容不同。改这里会覆盖它们；想保留就改用规则行尾的按钮单独调。',
        'reminder.contentEmpty': '当前没有选中任何板块：不会生成任何执守摘要。',
        'reminder.contentBlock': '回铃内容 · {title}',
        'reminder.digestPreview': '回铃内容与消息预览',
        'reminder.digestPreviewHint': '按当前草稿实时预览（尚未保存也可查看）；实际回铃只在总开关开启且有可用条例时发送。',
        'reminder.digestLoading': '正在生成回铃预览…',
        'reminder.digestError': '回铃预览失败：',
        'reminder.digestEmpty': '当前设置下不会生成回铃消息（总开关关闭、内容为空或没有启用条例）。',
        'reminder.digestOff': '总开关关闭：任务途中不会追加回铃；下面仍展示按当前内容会生成的摘要。',
        'reminder.digestChars': '{n} 字符',
        'reminder.digestTruncated': '摘要超过 400 字上限，超出部分已按「其余守则从略」截断。',
        'reminder.layers': '叠层链',
        'reminder.layerFields': '覆盖字段：{fields}',
        'reminder.field.enabled': '启用',
        'reminder.field.every': '工具间隔',
        'reminder.field.pressure': '压力阈值',
        'reminder.field.onRepeat': '重复调用',
        'reminder.field.onError': '工具报错',
        'reminder.field.softHint': '软提示',
        'reminder.field.content': '回铃内容',
        'reminder.field.rules': '触发规则',
        'reminder.statusOff': '当前这一层不会回铃：总开关是关的。打开下面的「启用回铃」后才会生效。',
        'reminder.statusNoRule': '已启用回铃，但一条触发规则都没打开，所以实际不会回铃。在下面至少打开一条规则。',
        'reminder.statusNoContent': '已启用回铃，但回铃内容一个板块都没勾，所以实际不会回铃。在下面勾选要注入的板块。',
        'reminder.statusOn': '当前这一层会回铃，触发规则：{rules}。',
        'reminder.rules': '触发规则',
        'reminder.rulesHint': '每条规则一行：打开开关才会回铃，阈值直接填在行里。内容默认全部共用下面那份；需要单独指定时点行尾的按钮。',
        'reminder.ruleToggle': '启用规则：{rule}',
        'reminder.rule.every': '工具调用次数',
        'reminder.rule.everyHint': '每达到指定次数的直接工具调用时回铃。',
        'reminder.rule.pressure': '上下文比例',
        'reminder.rule.pressureHint': '会话上下文占用达到指定百分比时回铃，每轮最多一次。',
        'reminder.rule.loops': '反复思考多轮',
        'reminder.rule.loopsHint': '同一用户轮内模型连续执行到指定步数时回铃。',
        'reminder.rule.repeat': '重复调用',
        'reminder.rule.repeatHint': '连续以相同工具和参数调用时立即回铃。',
        'reminder.rule.error': '工具报错',
        'reminder.rule.errorHint': '连续报错只在第一次报错时回铃。',
        'reminder.rule.mixed': '混合规则',
        'reminder.rule.mixedHint': '所选条件全部满足时回铃；至少要勾选一个条件。',
        'reminder.ruleEveryCount': '工具调用次数阈值',
        'reminder.rulePressureValue': '上下文比例阈值（%）',
        'reminder.ruleLoopsRounds': '思考轮数阈值',
        'reminder.ruleMixedEvery': '混合规则 · 工具调用次数阈值',
        'reminder.ruleMixedPressure': '混合规则 · 上下文比例阈值（%）',
        'reminder.ruleMixedRounds': '混合规则 · 思考轮数阈值',
        'reminder.rule.cond.every': '工具调用次数',
        'reminder.rule.cond.pressure': '上下文比例',
        'reminder.rule.cond.loops': '多轮思考',
        'reminder.rule.cond.repeat': '重复调用',
        'reminder.rule.cond.error': '工具报错',
        'reminder.ruleCond': '混合规则条件：{cond}',
        'reminder.ruleContent': '「{rule}」回铃内容',
        'reminder.ruleContentHint': '只对这条规则生效；全部不选时该规则不会回铃。',
        'reminder.ruleContentNone': '无内容',
        'reminder.ruleContentShow': '内容：{content}',
        'reminder.ruleContentHide': '收起内容',
        'reminder.showPreview': '展开时机与消息预览',
        'reminder.hidePreview': '收起时机与消息预览',
        'reminder.ruleContentBlock': '「{rule}」回铃内容 · {title}',
        'reminder.ruleContentEmpty': '尚未选择板块：该规则不会回铃。',
        'reminder.ruleClause': '「{rule}」条例 · {clause}',
        'reminder.ruleInvalid': '触发规则的阈值填写无效（工具间隔 1–200、比例 30–90、轮数 2–20，混合规则至少选一个条件）。',
        'reminder.previewEveryOff': '工具间隔：已关闭，不按工具调用次数回铃。',
        'reminder.previewPressureOff': '上下文压力：已关闭，不按上下文比例回铃。',
        'reminder.previewLoopsOn': '多轮思考：同一用户轮内达到 {rounds} 步时回铃。',
        'reminder.previewLoopsOff': '多轮思考：不因多轮思考回铃。',
        'reminder.previewMixedOn': '混合规则：所选条件全部满足时回铃。',
        'reminder.previewMixedOff': '混合规则：不启用混合规则。',
        'reminder.rulePreview': '「{rule}」规则摘要',
        'reminder.rulePreviewEmpty': '这条规则当前不会生成回铃消息（内容为空或没有启用条例）。',
      },

      en: {
        nav: 'Persona Composer',
        title: 'Persona Composer',
        subtitle: 'Split a persona into blocks and individually switchable clauses, compose them per global, project and session layer. Saved changes apply from the next model step, no restart needed.',
        loading: 'Loading…',
        reload: 'Refresh lists',
        reloadHint: 'Updates only the session, project and preset lists. It does not reload blocks or clauses, or change unsaved drafts.',
        retry: 'Retry',
        dismiss: 'Dismiss',
        cancel: 'Cancel',
        confirmDelete: 'Delete anyway',
        tabsLabel: 'Persona Composer tabs',
        'tab.compose': 'Compose',
        'tab.edit': 'Edit',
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
        'scope.mode': 'Mode',
        'scope.project': 'Project',
        'scope.session': 'Session',
        'compose.project': 'Project',
        'compose.chooseProject': 'Choose a project…',
        'compose.custom': 'Enter a directory manually…',
        'compose.cwdPlaceholder': 'e.g. D:\\work\\project',
        'compose.loadCwd': 'Load',
        'compose.session': 'Session',
        'compose.chooseSession': 'Choose a session…',
        'compose.sessionEmpty': 'No session can be configured individually (archived, deleted and subagent sessions are excluded).',
        'compose.sessionUntitled': 'Untitled session',
        'compose.sessionNoFolder': 'No recorded directory',
        'compose.sessionLive': 'running',
        'compose.sessionBlankHidden': '{n} empty sessions that never started a turn are hidden.',
        'compose.sessionTruncated': 'Many sessions exist; only the {n} most recent are listed ({total} in total).',
        'compose.timeNow': 'just now',
        'compose.timeMinutes': '{n} min',
        'compose.timeHours': '{n} h',
        'compose.timeDays': '{n} d',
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
        'compose.sessionNeeded': 'Choose a session first.',
        'compose.orphanTitle': 'Orphan session settings',
        'compose.orphanHint': 'These sessions no longer exist (and are not archived). Their private settings never take effect and can be removed here.',
        'compose.remove': 'Remove',
        'compose.orphanRemoved': 'Removed the private settings of that orphan session.',
        'compose.archivedNote': 'Archived, subagent and ended sessions cannot be configured individually; archived sessions lose their private settings automatically.',
        'compose.archivedCount': 'Archived sessions: {n}',
        'compose.nameCol': 'Block',
        'compose.controlCol': 'This layer',
        'compose.editBlock': 'Edit',
        'compose.contentEditor': 'Block and clause content editor',
        'edit.hint': 'Maintain block and clause text here; saved content becomes selectable in Compose and Modes. The per-block Edit button in Compose jumps to this tab and selects that block.',
        'compose.emptyLayer': 'This layer is empty: it changes nothing and never shadows lower layers; it is skipped when composing.',
        'compose.emptyLayerClear': 'Delete this empty layer',

        'blocks.new': '＋ New block',
        'blocks.list': 'Blocks',
        'blocks.name': 'Name',
        'blocks.namePlaceholder': 'Block name',
        'blocks.desc': 'Description (optional)',
        'blocks.descPlaceholder': 'What belongs in this block',
        'blocks.clauses': 'Clauses ({n})',
        'blocks.emptyClauses': 'No clauses yet. Click “＋ Add clause” to write the first one.',
        'blocks.clausePlaceholder': 'Write one standalone clause. For example: restate the request before answering.',
        'blocks.dragHint': 'Drag to reorder; drop on a block tab above to move it there',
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
        'blocks.moveHint': 'Drag a clause by the handle at its top-left to reorder; drop it on another block tab above to move it there (its id and picked state stay intact).',
        'blocks.moveDirtyHint': 'You have unsaved changes: save this block (or discard changes) before dragging clauses to another block.',
        'blocks.noMoveTargets': 'This is the only block; there is nothing else to move clauses to.',
        'blocks.moved': 'Clause moved to “{title}”.',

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
        'modes.clausesHint': 'Choose which blocks and clauses this mode enables. To add, delete, or edit clauses, open the Edit tab.',

        'presets.follow': 'Follow the global layer (no own binding)',
        'presets.hint': 'A choice is saved immediately. Resolution order: session layer → project layer → global layer → preset binding. The preset is only a fallback: it applies when the layers above it (including merges) inject no clause at all.',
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
        'preview.ignored': 'Skipped empty layers',
        'preview.emptyLayer': '{label} (empty, skipped)',
        'preview.copy': 'Copy prompt',
        'preview.copied': 'Prompt copied.',
        'preview.copyFail': 'Copy failed. Select the prompt text and copy it manually.',
        'preview.refresh': 'Refresh preview',
        'preview.loading': 'Computing preview…',
        'preview.error': 'Preview failed: ',
        'preview.source': 'Source',
        'preview.effectiveSource': 'Effective source',
        'preview.sourceNote': 'Resolved source: {source}',
        'preview.source.session': 'Session layer',
        'preview.source.project': 'Project layer',
        'preview.source.preset': 'Preset binding',
        'preview.source.mode': 'Mode layer',
        'preview.source.global': 'Global layer',
        'preview.source.none': 'None',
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
        'preview.exportHint': 'The complete Markdown document: keeps block headings and list structure, appends the soft guardrail when it is on, and is never cut off at 40,000 characters. Read-only; it changes no settings. Save drafts first.',
        'preview.exportCopy': 'Copy Markdown',
        'preview.exportCopied': 'Markdown copied.',
        'preview.exportDownload': 'Download .md',
        'preview.exportDownloaded': 'Download of {filename} started.',
        'preview.exportFail': 'Download failed. Try again or copy the text.',
        'preview.exportChars': '{n} characters',
        'preview.exportEmpty': '(empty document: nothing to export yet)',
        'import.open': 'Import',
        'import.title': 'Import Markdown',
        'import.hint': 'Pick a .md file or paste the full text below, press “Preview import” to parse the document, tick the clauses to store, then “Confirm import”. Each “## heading” is a block and each “- clause” a clause.',
        'import.note': 'Import only puts blocks and clauses into the persona library. Nothing is enabled — tick what you need later on the Compose or Modes tab.',
        'import.close': 'Collapse',
        'import.pick': 'Choose a Markdown file…',
        'import.file': 'Loaded: {name}',
        'import.picked': 'Loaded {name} ({n} characters). Press “Preview import” to parse the sections.',
        'import.readFail': 'Could not read the file: ',
        'import.input': 'Markdown to import',
        'import.placeholder': 'Paste the Markdown here, e.g. blocks starting with “## Personality” and “- clause” lists…',
        'import.preview': 'Preview import',
        'import.previewing': 'Previewing…',
        'import.run': 'Confirm import',
        'import.clear': 'Clear',
        'import.empty': 'Choose a Markdown file or paste some content first.',
        'import.saved': 'Stored in the persona library (nothing was enabled).',
        'import.chars': '{n} characters',
        'import.previewTitle': 'Import preview (not saved yet)',
        'import.reportTitle': 'Import report',
        'import.stalePreview': 'Text, picks or target blocks changed. Press “Preview import” again before confirming.',
        'import.summary': 'New blocks {created} · Updated blocks {updated} · Clauses added {added} · Duplicates skipped {skipped}',
        'import.unchangedNote': 'This import changed nothing.',
        'import.action.created': 'New',
        'import.action.merged': 'Merged',
        'import.action.unchanged': 'Unchanged',
        'import.blockCounts': '+{added} · skipped {skipped} · {total} total',
        'import.selectTitle': 'Pick the clauses to import (none selected by default)',
        'import.selectHint': 'Ticking a block selects all of its clauses; expand it to pick only a few. The target dropdown decides which existing block receives them (default: match by title, otherwise create new); it only applies to ticked blocks.',
        'import.pickGroup': 'Select every clause under “{title}”',
        'import.pickedCount': '{n} clause(s) selected',
        'import.mappingClauses': '{n} clauses',
        'import.mappingAuto': 'Match by title / create new',
        'import.mappingTargetFor': 'Target block for “{title}”',
        'import.mappingDuplicate': '“{source}” cannot use the same target block “{target}” as another mapped section.',
        'import.fromSource': 'From document section: {title}',
        'blocks.pick': 'Pick a block on the left, or start with “＋ New block”.',
        'presets.missingMode': '(the bound mode no longer exists)',

        'tab.reminder': 'Reminders',
        'reminder.title': 'Task-midway reminders',
        'reminder.intro': 'During long tasks, append a short reminder of the active conduct rules at the thresholds below. It leaves the final prompt unchanged and never appears in the prompt text on the Preview tab.',
        'reminder.enabled': 'Enable reminders',
        'reminder.enabledHint': 'Master switch. When off, interval, pressure, repeated-call and error reminders all stay silent; the thresholds below are kept as they are.',
        'reminder.every': 'Tool-call interval (calls)',
        'reminder.everyHint': 'Remind once every 1–200 direct tool calls.',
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
        'reminder.everyInvalid': 'The tool-call interval must be a whole number from 1 to 200.',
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
        'reminder.previewNote': 'Reminders fire only when the active reminder content is non-empty; subagents and nested calls do not count.',
        'reminder.previewInvalid': 'Some fields are invalid; fix them before saving to apply the new thresholds.',
        'reminder.scope': 'Reminder scope',
        'reminder.scopeItem.global': 'Fallback for every session',
        'reminder.scopeItem.mode': 'Override per injection mode',
        'reminder.scopeItem.project': 'Override per project directory',
        'reminder.scopeItem.session': 'Applies to one session only',
        'reminder.scopeHint': 'Resolution order: session > project > mode > global. Each layer overrides only the fields it sets; the rest are inherited. Reminders are off by default; after turning them on globally you can turn them off for one layer with “Turn reminders off here”.',
        'reminder.mode': 'Injection mode',
        'reminder.chooseMode': 'Choose an injection mode…',
        'reminder.modeNeeded': 'Choose an injection mode first.',
        'reminder.projectNeeded': 'Choose a project first, or enter a directory and press Load.',
        'reminder.sessionNeeded': 'Choose a session first.',
        'reminder.following': 'Following the upper layer (effective source: {source}). The form shows the effective values; press “Customize” to save them as this layer’s own settings.',
        'reminder.overrideNote': 'This layer has its own reminder settings and overrides the same fields from upper layers.',
        'reminder.customize': 'Customize',
        'reminder.customized': 'Saved custom reminder settings for this layer.',
        'reminder.offHere': 'Turn reminders off here',
        'reminder.offHereDone': 'Reminders turned off for this layer.',
        'reminder.follow': 'Follow the upper layer',
        'reminder.followDone': 'Cleared this layer’s reminder settings; it follows the upper layer again.',
        'reminder.scopeSaved': 'Reminder settings for this scope saved. They apply from the next model step.',
        'reminder.saveScope': 'Save this layer’s reminders',
        'reminder.content': 'Reminder content',
        'reminder.contentHint': 'Every rule shares this content. Only the “Conduct” block is included by default; expand one to turn individual clauses off, and ticking none disables reminders.',
        'reminder.contentSplit': '{n} rules have their own content that differs from this shared one. Editing here overwrites them; use the button at the end of a rule row to adjust one rule alone.',
        'reminder.contentEmpty': 'No block is selected: no digest will be generated.',
        'reminder.contentBlock': 'Reminder content · {title}',
        'reminder.digestPreview': 'Reminder content and message preview',
        'reminder.digestPreviewHint': 'Previewed live from the current draft (unsaved changes included); a reminder is only sent when the master switch is on and some clause is active.',
        'reminder.digestLoading': 'Building reminder preview…',
        'reminder.digestError': 'Reminder preview failed: ',
        'reminder.digestEmpty': 'No reminder message would be generated with the current settings (master switch off, empty content or no active clause).',
        'reminder.digestOff': 'The master switch is off: no reminder will be appended during tasks; the digest that would be produced from the current content is shown below.',
        'reminder.digestChars': '{n} characters',
        'reminder.digestTruncated': 'The digest exceeds the 400-character limit; the rest was cut off with an omission note.',
        'reminder.layers': 'Layer chain',
        'reminder.layerFields': 'Overridden fields: {fields}',
        'reminder.field.enabled': 'Enabled',
        'reminder.field.every': 'Tool interval',
        'reminder.field.pressure': 'Pressure threshold',
        'reminder.field.onRepeat': 'Repeated calls',
        'reminder.field.onError': 'Tool errors',
        'reminder.field.softHint': 'Soft hint',
        'reminder.field.content': 'Reminder content',
        'reminder.field.rules': 'Trigger rules',
        'reminder.statusOff': 'Reminders are off at this layer: the master switch is off. Turn on “Enable reminder” below to make it take effect.',
        'reminder.statusNoRule': 'Reminders are enabled but no trigger rule is on, so nothing will fire. Turn on at least one rule below.',
        'reminder.statusNoContent': 'Reminders are enabled but no content block is ticked, so nothing will fire. Tick a block below.',
        'reminder.statusOn': 'Reminders fire at this layer. Active rules: {rules}.',
        'reminder.rules': 'Trigger rules',
        'reminder.rulesHint': 'One row per rule: it only fires while its switch is on, and the threshold sits right in the row. Content is shared by default; use the button at the end of a row to override it for that rule alone.',
        'reminder.ruleToggle': 'Enable rule: {rule}',
        'reminder.rule.every': 'Tool-call count',
        'reminder.rule.everyHint': 'Remind every N direct tool calls.',
        'reminder.rule.pressure': 'Context ratio',
        'reminder.rule.pressureHint': 'Remind when session context usage reaches this percentage, at most once per turn.',
        'reminder.rule.loops': 'Repeated thinking rounds',
        'reminder.rule.loopsHint': 'Remind when the model reaches N steps within the same user turn.',
        'reminder.rule.repeat': 'Repeated calls',
        'reminder.rule.repeatHint': 'Remind immediately when the same tool is called again with the same arguments.',
        'reminder.rule.error': 'Tool errors',
        'reminder.rule.errorHint': 'Remind only on the first error of a consecutive failure streak.',
        'reminder.rule.mixed': 'Mixed rule',
        'reminder.rule.mixedHint': 'Remind only when every selected condition is satisfied; select at least one condition.',
        'reminder.ruleEveryCount': 'Tool-call count threshold',
        'reminder.rulePressureValue': 'Context ratio threshold (%)',
        'reminder.ruleLoopsRounds': 'Thinking-round threshold',
        'reminder.ruleMixedEvery': 'Mixed rule · tool-call count threshold',
        'reminder.ruleMixedPressure': 'Mixed rule · context ratio threshold (%)',
        'reminder.ruleMixedRounds': 'Mixed rule · thinking-round threshold',
        'reminder.rule.cond.every': 'Tool-call count',
        'reminder.rule.cond.pressure': 'Context ratio',
        'reminder.rule.cond.loops': 'Thinking rounds',
        'reminder.rule.cond.repeat': 'Repeated calls',
        'reminder.rule.cond.error': 'Tool errors',
        'reminder.ruleCond': 'Mixed rule condition: {cond}',
        'reminder.ruleContent': 'Reminder content for “{rule}”',
        'reminder.ruleContentHint': 'Applies to this rule only; ticking none keeps this rule silent.',
        'reminder.ruleContentNone': 'no content',
        'reminder.ruleContentShow': 'Content: {content}',
        'reminder.ruleContentHide': 'Hide content',
        'reminder.showPreview': 'Show timing and message preview',
        'reminder.hidePreview': 'Hide timing and message preview',
        'reminder.ruleContentBlock': 'Reminder content for “{rule}” · {title}',
        'reminder.ruleContentEmpty': 'No block selected: this rule stays silent.',
        'reminder.ruleClause': 'Clause for “{rule}” · {clause}',
        'reminder.ruleInvalid': 'Some trigger-rule values are invalid (tool interval 1–200, ratio 30–90, rounds 2–20, and the mixed rule needs at least one condition).',
        'reminder.previewEveryOff': 'Tool interval: off, no reminder for tool-call counts.',
        'reminder.previewPressureOff': 'Context pressure: off, no reminder for the context ratio.',
        'reminder.previewLoopsOn': 'Thinking rounds: remind after {rounds} steps within the same user turn.',
        'reminder.previewLoopsOff': 'Thinking rounds: never remind because of thinking rounds.',
        'reminder.previewMixedOn': 'Mixed rule: remind when all selected conditions are met.',
        'reminder.previewMixedOff': 'Mixed rule: not enabled.',
        'reminder.rulePreview': 'Digest for “{rule}”',
        'reminder.rulePreviewEmpty': 'This rule would not produce a reminder message right now (empty content or no active clause).',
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

    // Both Typert faces require a schema factory for strict codecs. The Host
    // validates requests; on the Client, also check success values before use.
    function remoteCodec(type, check, decode) {
      const parse = function (value) {
        if (!isObject(value) || !check(value)) throw new TypeError('Invalid Persona Composer Remote value: ' + type)
        return value
      }
      const codec = { mode: 'strict', typeSymbol: REMOTE_PACKAGE + '#' + type, create: function () { return { parse: parse } } }
      if (decode) codec.decode = parse
      return codec
    }

    const remoteQueryCodec = remoteCodec('PersonaQuery', function (value) {
      return ['sessionId', 'cwd', 'presetId'].every(function (key) {
        return !Object.hasOwn(value, key) || typeof value[key] === 'string'
      })
    })
    const remoteActionCodec = remoteCodec('PersonaAction', function () { return true })

    function remoteDescriptor(method, wire, input, output, checkResult) {
      const parameter = { name: wire, wire: wire, source: 'json', codec: input }
      if (wire === 'query') parameter.acceptsUndefined = true
      return {
        id: REMOTE_PACKAGE + '#' + REMOTE_NAMESPACE + '/' + method,
        service: REMOTE_NAMESPACE,
        namespace: REMOTE_NAMESPACE,
        method: method,
        invocation: { kind: 'direct' },
        parameters: [parameter],
        result: remoteCodec(output, checkResult, true),
      }
    }

    const remoteContribution = {
      package: REMOTE_PACKAGE,
      descriptors: [
        remoteDescriptor('getState', 'query', remoteQueryCodec, 'PersonaState', function (value) {
          return isObject(value.store) && isObject(value.meta)
        }),
        remoteDescriptor('preview', 'query', remoteQueryCodec, 'PersonaPreview', function (value) {
          return typeof value.text === 'string' && typeof value.markdown === 'string'
        }),
        remoteDescriptor('action', 'body', remoteActionCodec, 'PersonaActionResult', function () { return true }),
      ],
    }

    function unwrapRemote(result) {
      if (result && result.ok === true) return result.value
      if (result && result.ok === false && result.error) throw result.error
      throw new Error('Invalid Persona Composer Remote response.')
    }

    async function callAction(api, action, payload) {
      // Match the prior JSON submission: omit optional fields whose value is
      // undefined before handing them to the shared Remote transport.
      const body = JSON.parse(JSON.stringify(Object.assign({}, payload, { action: action })))
      return unwrapRemote(await api.action(body))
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
      return { modeId: null, added: [], removed: [], clausesOn: [], merge: { project: false, global: false } }
    }

    function draftFromScope(scope) {
      const value = scope && typeof scope === 'object' ? scope : {}
      return {
        modeId: typeof value.modeId === 'string' && value.modeId ? value.modeId : null,
        added: Array.isArray(value.added) ? value.added.slice() : [],
        removed: Array.isArray(value.removed) ? value.removed.slice() : [],
        clausesOn: Array.isArray(value.clausesOn) ? value.clausesOn.slice() : [],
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
        clausesOn: Array.isArray(value.clausesOn) ? value.clausesOn.slice() : [],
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
     *   - 各自去重、保序；clausesOn 去重。
     * 这一步不做「删板块时顺带清 clausesOn」之外的裁剪，免得已保存数据一显示就被判脏。
     */
    function sanitizeScopeDraft(store, draft, kind) {
      const base = draftFromScope(draft)
      const modeId = base.modeId && findMode(store, base.modeId) ? base.modeId : null
      const inMode = modeBlocks(store, modeId)
      const added = []
      for (const id of base.added) if (typeof id === 'string' && findBlock(store, id) && inMode.indexOf(id) === -1 && added.indexOf(id) === -1) added.push(id)
      const removed = []
      for (const id of base.removed) if (typeof id === 'string' && inMode.indexOf(id) !== -1 && removed.indexOf(id) === -1) removed.push(id)
      const clausesOn = []
      for (const id of base.clausesOn) if (typeof id === 'string' && clausesOn.indexOf(id) === -1) clausesOn.push(id)
      return {
        modeId,
        added,
        removed,
        clausesOn,
        merge: kind === 'global' ? { project: false, global: false } : { project: base.merge.project, global: base.merge.global },
      }
    }

    function isObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function savedScopeOf(store, target) {
      if (!store || !target) return null
      if (target.kind === 'global') return store.global || null
      if (target.kind === 'project') return store.projects && store.projects[target.key] ? store.projects[target.key] : null
      if (target.kind === 'session') return store.sessions && store.sessions[target.sessionId] ? store.sessions[target.sessionId] : null
      return null
    }

    function isEmptyScopeValue(scope) {
      if (!isObject(scope)) return true
      const modeId = typeof scope.modeId === 'string' && scope.modeId ? scope.modeId : null
      if (modeId) return false
      if (Array.isArray(scope.added) && scope.added.length > 0) return false
      if (Array.isArray(scope.removed) && scope.removed.length > 0) return false
      if (Array.isArray(scope.clausesOn) && scope.clausesOn.length > 0) return false
      if (isObject(scope.merge) && (scope.merge.project === true || scope.merge.global === true)) return false
      return true
    }

    function findMetaSession(meta, id) {
      if (!meta || !Array.isArray(meta.sessions) || typeof id !== 'string' || !id) return null
      for (let i = 0; i < meta.sessions.length; i++) {
        const session = meta.sessions[i]
        if (session && session.id === id) return session
      }
      return null
    }

    function blockDraftOf(block) {
      if (!block) return { title: '', description: '', clauses: [] }
      return {
        title: block.title || '',
        description: block.description || '',
        clauses: (block.clauses || []).map(function (clause) {
          return { id: clause.id, text: clause.text }
        }),
      }
    }

    function modeDraftOf(mode) {
      if (!mode) return { name: '', description: '', blocks: [], clausesOn: [] }
      return {
        name: mode.name || '',
        description: mode.description || '',
        blocks: (mode.blocks || []).slice(),
        clausesOn: Array.isArray(mode.clausesOn) ? mode.clausesOn.slice() : [],
      }
    }

    function sourceLabel(t, source) {
      if (source === 'session') return t('preview.source.session')
      if (source === 'project') return t('preview.source.project')
      if (source === 'preset') return t('preview.source.preset')
      if (source === 'mode') return t('preview.source.mode')
      if (source === 'global') return t('preview.source.global')
      return t('preview.source.none')
    }

    function previewQuery(target, store, meta) {
      if (typeof target !== 'string' || target === '') return {}
      if (target.indexOf('session:') === 0) {
        const id = target.slice(8)
        const query = { sessionId: id }
        const info = findMetaSession(meta, id)
        if (info && typeof info.cwd === 'string' && info.cwd) query.cwd = info.cwd
        if (info && typeof info.presetId === 'string' && info.presetId) query.presetId = info.presetId
        return query
      }
      if (target.indexOf('preset:') === 0) return { presetId: target.slice(7) }
      if (target.indexOf('project:') === 0) {
        const key = target.slice(8)
        let cwd = ''
        const projects = meta && Array.isArray(meta.projects) ? meta.projects : []
        for (const project of projects) if (project && project.key === key) cwd = project.cwd || ''
        if (!cwd && store && store.projects && store.projects[key]) cwd = store.projects[key].cwd || ''
        return { cwd: cwd || key }
      }
      return {}
    }

    // ── 共享数据helper与 UI 基础组件 ─────────────────────────────────────────
    // 这些组件只负责一致的 DOM、ARIA 与视觉状态；业务草稿仍留在各标签页内。

    function projectRows(store, meta) {
      const rows = []
      const seen = new Set()
      const push = function (key, cwd) {
        if (!key || seen.has(key)) return
        seen.add(key)
        rows.push({ key: key, cwd: cwd || '' })
      }
      const listed = meta && Array.isArray(meta.projects) ? meta.projects : []
      for (const project of listed) if (project) push(project.key, project.cwd)
      const stored = store && store.projects ? store.projects : {}
      for (const key of Object.keys(stored)) push(key, stored[key] && stored[key].cwd)
      return rows
    }

    function moveItem(list, index, delta) {
      const nextIndex = index + delta
      if (nextIndex < 0 || nextIndex >= list.length) return list
      const next = list.slice()
      const item = next[index]
      next[index] = next[nextIndex]
      next[nextIndex] = item
      return next
    }

    function SwitchControl(props) {
      const checked = props.checked === true
      return h('button', {
        type: 'button',
        role: 'switch',
        className: 'pc-switch' + (checked ? ' on' : ''),
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': props.label,
        disabled: props.disabled === true,
        onClick: props.onChange,
      }, h('span', { className: 'pc-switchdot', 'aria-hidden': 'true' }))
    }

    function ScopeTabs(props) {
      return h('div', { className: 'pc-tier' },
        props.items.map(function (kind) {
          const selected = props.value === kind
          return h('button', {
            key: kind,
            type: 'button',
            className: 'pc-seg' + (selected ? ' on' : ''),
            'aria-pressed': selected ? 'true' : 'false',
            onClick: function () { if (!selected) props.onChange(kind) },
          }, props.t('scope.' + kind))
        }))
    }

    /** 通用顶部切换条：横向可滚动的分段按钮，板块 / 模式 / 回铃三处共用。 */
    function ItemTabs(props) {
      const items = Array.isArray(props.items) ? props.items : []
      const available = items.filter(function (item) {
        const extra = typeof props.itemProps === 'function' ? props.itemProps(item, props.value === item.key) : null
        return !(extra && (extra.disabled || extra.hidden || extra['aria-hidden'] === true || extra['aria-hidden'] === 'true'))
      })
      // One source of truth: when nothing is selected yet the first available
      // tab is the active one, and class / aria-selected / tabIndex all agree.
      const explicit = available.some(function (item) { return item.key === props.value })
      const activeKey = explicit ? props.value : (available[0] && available[0].key)
      const idPrefix = useRef(null)
      if (!idPrefix.current) idPrefix.current = 'pc-itemtabs-' + (++itemTabsId)
      function moveFocus(event) {
        if (!available.length) return
        // Arrow keys belong to the tabs only; a key pressed in the extra slot
        // (input / button) must keep its own behaviour.
        const source = event.target
        if (source && typeof source.getAttribute === 'function' && source.getAttribute('role') !== 'tab') return
        const currentIndex = available.findIndex(function (item) { return item.key === activeKey })
        let index = currentIndex < 0 ? 0 : currentIndex
        if (event.key === 'Home') index = 0
        else if (event.key === 'End') index = available.length - 1
        else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          // With no real selection the first arrow adopts the visible tab
          // instead of skipping past it.
          if (!explicit) index = currentIndex < 0 ? 0 : currentIndex
          else if (event.key === 'ArrowRight') index = (index + 1) % available.length
          else index = (index - 1 + available.length) % available.length
        }
        else return
        event.preventDefault()
        const item = available[index]
        const target = typeof document !== 'undefined' && document.getElementById(idPrefix.current + '-' + encodeURIComponent(String(item.key)))
        if (target && typeof target.focus === 'function') target.focus()
        if (item.key !== props.value) props.onChange(item.key)
      }
      return h('div', { className: 'pc-tier pc-tierscroll' + (props.className ? ' ' + props.className : ''), role: 'tablist', 'aria-label': props.label || '', onKeyDown: moveFocus },
        items.map(function (item) {
          const selected = item.key === activeKey
          const extra = typeof props.itemProps === 'function' ? props.itemProps(item, selected) : null
          return h('button', Object.assign({
            key: item.key,
            id: idPrefix.current + '-' + encodeURIComponent(String(item.key)),
            type: 'button',
            role: 'tab',
            tabIndex: selected ? 0 : -1,
            className: 'pc-seg' + (selected ? ' on' : ''),
            'aria-selected': selected ? 'true' : 'false',
            'aria-controls': props.panelId || undefined,
            disabled: extra && extra.disabled === true,
            onClick: function () { if (item.key !== props.value) props.onChange(item.key) },
          }, extra || null), item.label)
        }),
        props.extra || null)
    }

    /** 随内容自动长高的文本框：条例多长就显示多高，不再出现内部滚动条。 */
    function AutoTextarea(props) {
      const ref = useRef(null)
      const value = props.value
      useEffect(function () {
        const el = ref.current
        if (!el) return
        el.style.height = 'auto'
        el.style.height = el.scrollHeight + 'px'
      }, [value])
      return h('textarea', Object.assign({}, props, { ref: ref }))
    }

    function ClauseChecklist(props) {
      const t = props.t
      const clauses = Array.isArray(props.clauses) ? props.clauses : []
      const included = props.included !== false
      const clausesOn = Array.isArray(props.clausesOn) ? props.clausesOn : []
      return h('div', { className: 'pc-clauses' },
        clauses.length === 0
          ? h('p', { className: 'pc-hint' }, t('compose.noClauses'))
          : h(React.Fragment, null,
              included ? null : h('p', { className: 'pc-hint' }, t('compose.inactiveNote')),
              clauses.map(function (clause) {
                const on = clausesOn.indexOf(clause.id) !== -1
                const ariaLabel = typeof props.clauseLabel === 'function' ? props.clauseLabel(clause) : clause.text
                return h('label', { key: clause.id, className: 'pc-clause' + (on ? '' : ' is-off') },
                  h('input', {
                    type: 'checkbox',
                    checked: on,
                    disabled: !included || props.disabled === true,
                    'aria-label': ariaLabel,
                    onChange: function () { props.onToggle(clause.id) },
                  }),
                  h('span', { className: 'pc-clausetext' }, clause.text))
              })))
    }

    /** 项目层选择器：下拉选已有项目，或手填目录。编排页与回铃页共用，差异只体现在回调里。 */
    function ProjectPicker(props) {
      const t = props.t
      const projects = Array.isArray(props.projects) ? props.projects : []
      const selectValue = props.custom ? CUSTOM : (props.value || '')
      return h('div', { className: 'pc-row' },
        h('label', { className: 'pc-field pc-grow' },
          h('span', { className: 'pc-label' }, t('compose.project')),
          h('select', {
            className: 'pc-input',
            value: selectValue,
            'aria-label': t('scope.project'),
            onChange: function (event) { props.onSelect(event.target.value) },
          },
          h('option', { value: '' }, t('compose.chooseProject')),
          projects.map(function (project) {
            return h('option', { key: project.key, value: project.key }, project.cwd || project.key)
          }),
          h('option', { value: CUSTOM }, t('compose.custom')))),
        props.custom
          ? h('label', { className: 'pc-field pc-grow' },
              h('span', { className: 'pc-label' }, t('compose.custom')),
              h('span', { className: 'pc-inline' },
                h('input', {
                  type: 'text',
                  className: 'pc-input',
                  value: props.cwd,
                  placeholder: t('compose.cwdPlaceholder'),
                  'aria-label': t('compose.custom'),
                  onChange: function (event) { props.onCwdChange(event.target.value) },
                  onKeyDown: function (event) {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    props.onCwdEnter()
                  },
                }),
                h('button', { type: 'button', className: 'pc-btn', onClick: props.onLoadCwd }, t('compose.loadCwd'))))
          : null)
    }

    /**
     * 会话 id 的可辨识短码。DSH 的 id 前缀高度雷同（`session-…`、`mnemon-task-v1-…`），
     * 取前几位等于没取；随机段在尾部，所以取末尾。
     */
    function sessionShortId(id) {
      const text = String(id || '')
      return text.length > 8 ? text.slice(-8) : text
    }

    /** updatedAt（毫秒）→ 本地「MM-DD HH:mm」；拿不到时间就不显示这一段。 */
    function sessionTimeLabel(updatedAt) {
      if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0) return ''
      const date = new Date(updatedAt)
      if (Number.isNaN(date.getTime())) return ''
      const pad = function (n) { return n < 10 ? '0' + n : String(n) }
      return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    /** 会话的可辨识标签：标题优先，其次目录名，再是短 id 与最后活跃时间；运行中的额外标注。 */
    function sessionOptionLabel(t, session) {
      const id = String(session.id || '')
      const title = session.title && String(session.title).trim()
      const cwd = session.cwd && String(session.cwd).trim()
      const folder = cwd ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : ''
      const parts = [title || t('compose.sessionUntitled')]
      if (folder && folder !== title) parts.push(folder)
      parts.push('#' + sessionShortId(id))
      const when = sessionTimeLabel(session.updatedAt)
      if (when) parts.push(when)
      if (session.live === true) parts.push(t('compose.sessionLive'))
      return parts.join(' · ')
    }

    /** updatedAt（毫秒）→ 「刚刚 / N分钟 / N小时 / N天」；拿不到时间就留空。 */
    function sessionRelativeLabel(t, updatedAt, now) {
      if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0) return ''
      const base = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
      const diff = base - updatedAt
      if (!Number.isFinite(diff) || diff < 0) return ''
      const minute = 60000
      const hour = 60 * minute
      const day = 24 * hour
      if (diff < minute) return t('compose.timeNow')
      if (diff < hour) return t('compose.timeMinutes', { n: Math.floor(diff / minute) })
      if (diff < day) return t('compose.timeHours', { n: Math.floor(diff / hour) })
      return t('compose.timeDays', { n: Math.floor(diff / day) })
    }

    /** 会话按工作目录分组，组内保持传入顺序（调用方已按最后活跃时间降序）。 */
    function sessionGroups(t, sessions) {
      const groups = []
      const index = new Map()
      for (const session of sessions) {
        const cwd = session.cwd && String(session.cwd).trim()
        const folder = cwd ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : ''
        const key = cwd || ''
        let group = index.get(key)
        if (!group) {
          group = { key: key, folder: folder || t('compose.sessionNoFolder'), sessions: [] }
          index.set(key, group)
          groups.push(group)
        }
        group.sessions.push(session)
      }
      return groups
    }

    /**
     * 会话层选择器：按项目分组的展开折叠树，组默认收起，
     * 只有当前选中的会话所在分组自动展开。
     */
    function SessionPicker(props) {
      const t = props.t
      const sessions = Array.isArray(props.sessions) ? props.sessions : []
      const [openKeys, setOpenKeys] = useState({})
      const now = Date.now()
      const hints = []
      if (props.blank) hints.push(t('compose.sessionBlankHidden', { n: props.blank }))
      if (props.truncated) hints.push(t('compose.sessionTruncated', { n: sessions.length, total: props.total || sessions.length }))
      if (sessions.length === 0) {
        return h('div', { className: 'pc-field pc-sessiontree' },
          h('span', { className: 'pc-label' }, t('compose.session')),
          h('p', { className: 'pc-hint' }, t('compose.sessionEmpty')),
          hints.length ? h('p', { className: 'pc-hint' }, hints.join(' ')) : null)
      }
      const groups = sessionGroups(t, sessions)
      const selectedGroup = groups.find(function (group) {
        return group.sessions.some(function (session) { return session.id === props.value })
      })
      const toggle = function (key) {
        setOpenKeys(function (prev) {
          const next = Object.assign({}, prev)
          next[key] = !(prev[key] === undefined ? key === (selectedGroup && selectedGroup.key) : prev[key])
          return next
        })
      }
      return h('div', { className: 'pc-field pc-sessiontree' },
        h('span', { className: 'pc-label' }, t('compose.session')),
        h('div', { className: 'pc-tree', role: 'group', 'aria-label': t('compose.session') },
          groups.map(function (group) {
            const open = openKeys[group.key] === undefined
              ? group.key === (selectedGroup && selectedGroup.key)
              : openKeys[group.key] === true
            return h('div', { key: group.key || '(none)', className: 'pc-treegroup' },
              h('button', {
                type: 'button',
                className: 'pc-treenode' + (open ? ' on' : ''),
                'aria-expanded': open ? 'true' : 'false',
                'data-group-key': group.key,
                onClick: function () { toggle(group.key) },
              },
                h('span', { className: 'pc-treecaret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
                h('span', { className: 'pc-treefolder' }, group.folder),
                h('span', { className: 'pc-treecount' }, String(group.sessions.length))),
              open
                ? h('div', { className: 'pc-treechildren' },
                    group.sessions.map(function (session) {
                      const selected = session.id === props.value
                      const title = session.title && String(session.title).trim()
                      const meta = [
                        session.live === true ? t('compose.sessionLive') : '',
                        sessionRelativeLabel(t, session.updatedAt, now),
                      ].filter(Boolean).join(' · ')
                      return h('button', {
                        key: session.id,
                        type: 'button',
                        className: 'pc-treeleaf' + (selected ? ' on' : ''),
                        'aria-current': selected ? 'true' : undefined,
                        'data-session-id': session.id,
                        title: [session.id, session.cwd].filter(Boolean).join(' — ') || session.id,
                        onClick: function () { props.onChange(selected ? '' : session.id) },
                      },
                        h('span', { className: 'pc-treeleaftext' }, title || t('compose.sessionUntitled')),
                        h('span', { className: 'pc-treeleafmeta' }, meta))
                    }))
                : null)
          })),
        hints.length ? h('p', { className: 'pc-hint' }, hints.join(' ')) : null)
    }

    function StatusNotice(props) {
      const kind = props.kind === 'err' ? 'err' : props.kind === 'warn' ? 'warn' : 'ok'
      return h('div', {
        className: 'pc-box ' + kind + (props.className ? ' ' + props.className : ''),
        role: kind === 'err' ? 'alert' : 'status',
      },
        h('span', { className: 'pc-noticetext' }, props.text),
        props.actionLabel
          ? h('button', { type: 'button', className: 'pc-btn small', onClick: props.onAction }, props.actionLabel)
          : null)
    }

    function AppHeader(props) {
      const t = props.t
      return h('header', { className: 'pc-head' },
        h('div', { className: 'pc-headtext' },
          h('h1', { className: 'pc-title' }, t('title')),
          h('p', { className: 'pc-sub' }, t('subtitle'))),
        h('div', { className: 'pc-headside' },
          props.busy ? h('span', { className: 'pc-busy', role: 'status' }, t('busy')) : null,
          h('button', {
            type: 'button',
            className: 'pc-btn' + (props.importOpen ? ' primary' : ''),
            'aria-expanded': props.importOpen ? 'true' : 'false',
            onClick: props.onToggleImport,
            disabled: props.busy,
          }, t('import.open')),
          h('button', {
            type: 'button',
            className: 'pc-btn',
            title: t('reloadHint'),
            onClick: props.onRefresh,
            disabled: props.busy || props.loading,
          }, t('reload'))))
    }

    function AppTabs(props) {
      const t = props.t
      const selectTab = function (id, focus) {
        props.onChange(id)
        if (!focus || typeof document === 'undefined') return
        const element = document.getElementById('pc-tab-' + id)
        if (element && typeof element.focus === 'function') element.focus()
      }
      return h('nav', { className: 'pc-tier pc-tierscroll pc-apptabs', role: 'tablist', 'aria-label': t('tabsLabel') },
        TABS.map(function (id) {
          const selected = props.value === id
          return h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            id: 'pc-tab-' + id,
            'aria-selected': selected ? 'true' : 'false',
            'aria-controls': 'pc-panel-' + id,
            tabIndex: selected ? 0 : -1,
            className: 'pc-seg' + (selected ? ' on' : ''),
            onClick: function () { selectTab(id, false) },
            onKeyDown: function (event) {
              const index = TABS.indexOf(props.value)
              let next = -1
              if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
              else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
              else if (event.key === 'Home') next = 0
              else if (event.key === 'End') next = TABS.length - 1
              if (next < 0) return
              event.preventDefault()
              selectTab(TABS[next], true)
            },
          }, t('tab.' + id))
        }))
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
      return h(App, { t: props.t, api: props.api })
    }

    // ── 壳：加载、重载、动作执行、提示条、标签页 ───────────────────────────────

    const TABS = ['compose', 'edit', 'modes', 'presets', 'reminder', 'preview']

    function App(props) {
      const t = props.t
      const api = props.api
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [tab, setTab] = useState('compose')
      const [editBlockId, setEditBlockId] = useState('')
      const [importOpen, setImportOpen] = useState(false)
      const alive = useRef(true)
      const requestEpoch = useRef(0)

      useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])

      const refresh = useCallback(function () {
        const epoch = ++requestEpoch.current
        setLoading(true)
        return api.getState({}).then(unwrapRemote)
          .then(function (next) {
            if (!alive.current || epoch !== requestEpoch.current) return
            setData(function (current) {
              return current && next ? Object.assign({}, next, { store: current.store }) : next
            })
            setLoadError('')
          })
          .catch(function (error) {
            if (alive.current && epoch === requestEpoch.current) setLoadError(messageOf(error))
          })
          .then(function () { if (alive.current && epoch === requestEpoch.current) setLoading(false) })
      }, [api])

      useEffect(function () { refresh() }, [refresh])

      const notify = useCallback(function (kind, text) {
        if (alive.current) setNotice({ kind: kind, text: text })
      }, [])

      const run = useCallback(function (action, payload, okText, after) {
        // A mutation supersedes any state request started before it. Its follow-up
        // metadata refresh is itself versioned so a later mutation wins.
        const mutationEpoch = ++requestEpoch.current
        setBusy(true)
        return callAction(api, action, payload)
          .then(function (res) {
            if (!alive.current) return res
            if (res && res.store) {
              if (mutationEpoch !== requestEpoch.current) return res
              setData(function (prev) { return prev ? Object.assign({}, prev, { store: res.store }) : prev })
            }
            if (okText) setNotice({ kind: 'ok', text: okText })
            if (typeof after === 'function') after(res)
            // 静默刷新元数据（会话/预设/项目列表）；存储以刚返回的 store 为准。
            const epoch = ++requestEpoch.current
            api.getState({}).then(unwrapRemote).then(function (next) {
              if (alive.current && next && next.store) {
                if (epoch !== requestEpoch.current) return
                setData(function (current) {
                  return current ? Object.assign({}, next, { store: current.store }) : next
                })
              }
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
      }, [api])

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
        body = h('div', { className: 'pc-empty', role: 'status' }, t('loading'))
      } else if (!store && loadError) {
        body = h(StatusNotice, {
          kind: 'err',
          text: t('loadError') + loadError,
          actionLabel: t('retry'),
          onAction: refresh,
        })
      } else if (!store) {
        body = h('div', { className: 'pc-empty', role: 'status' }, t('loading'))
      } else {
        const tabProps = {
          t: t, store: store, meta: meta, busy: busy, run: run, notify: notify, api: api,
          blockEditorId: editBlockId,
          onSelectBlock: setEditBlockId,
          onEditBlock: function (blockId) { setEditBlockId(blockId); setTab('edit') },
        }
        body = h(React.Fragment, null,
          h(AppTabs, { t: t, value: tab, onChange: setTab }),
          TABS.map(function (id) {
            const active = tab === id
            const panelProps = Object.assign({ active: active }, tabProps)
            let content = null
            if (id === 'compose') content = h(ComposeTab, panelProps)
            else if (id === 'edit') content = h(EditTab, panelProps)
            else if (id === 'modes') content = h(ModesTab, panelProps)
            else if (id === 'presets') content = h(PresetsTab, panelProps)
            else if (id === 'reminder') content = h(ReminderTab, panelProps)
            else content = h(PreviewTab, panelProps)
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
        h(AppHeader, {
          t: t,
          busy: busy,
          loading: loading,
          importOpen: importOpen,
          onToggleImport: function () { setImportOpen(function (value) { return !value }) },
          onRefresh: refresh,
        }),
        importOpen && store
          ? h(ImportMarkdown, { t: t, busy: busy, run: run, notify: notify, store: store, api: api, onClose: function () { setImportOpen(false) } })
          : null,
        notice ? h(StatusNotice, {
          kind: notice.kind,
          text: notice.text,
          actionLabel: t('dismiss'),
          onAction: function () { setNotice(null) },
        }) : null,
        loadError && data ? h(StatusNotice, {
          kind: 'err',
          text: t('loadError') + loadError,
          actionLabel: t('retry'),
          onAction: refresh,
        }) : null,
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

    /** 切换注入模式：已在新模式里的「追加」去掉（它本来就启用），不在新模式里的「排除」去掉；切到「不套用模式」清空条例勾选。 */
    function switchModeInDraft(store, draft, modeId) {
      const inMode = modeBlocks(store, modeId)
      const added = draft.added.filter(function (id) { return inMode.indexOf(id) === -1 })
      const removed = draft.removed.filter(function (id) { return inMode.indexOf(id) !== -1 })
      const clausesOn = modeId ? draft.clausesOn : []
      return Object.assign({}, draft, { modeId: modeId || null, added: added, removed: removed, clausesOn: clausesOn })
    }

    // ── 标签页 2：编辑（板块与条例内容）────────────────────────────────────────

    function EditTab(props) {
      const t = props.t
      return h('section', { className: 'pc-section pc-content-editor' },
        h('h3', { className: 'pc-h3' }, t('compose.contentEditor')),
        h('p', { className: 'pc-hint' }, t('edit.hint')),
        h(BlocksEditor, {
          t: t,
          store: props.store,
          busy: props.busy,
          run: props.run,
          notify: props.notify,
          selectedId: props.blockEditorId,
          onSelect: props.onSelectBlock,
        }))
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
        return projectRows(store, meta)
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
      const emptySaved = Boolean(target && target.kind !== 'global' && saved && isEmptyScopeValue(saved) && !isObject(saved.reminder))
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

      const toggleRemoved = function (blockId) {
        setDraft(function (prev) {
          const removed = toggleIn(prev.removed, blockId)
          // 板块被排除时保留它的 clausesOn 关系（不丢用户已勾选的条例），只是不生效。
          return Object.assign({}, prev, { removed: removed })
        })
      }

      const toggleAdded = function (blockId) {
        setDraft(function (prev) { return Object.assign({}, prev, { added: toggleIn(prev.added, blockId) }) })
      }

      // 显示状态 = 实际注入：作用域 ∪ 模式。取消时从两边都移除，避免「没勾却在注入」。
      const modeClausesOn = function () {
        const mode = draft.modeId ? findMode(store, draft.modeId) : null
        return mode && Array.isArray(mode.clausesOn) ? mode.clausesOn : []
      }
      const shownClausesOn = draft.clausesOn.concat(modeClausesOn().filter(function (id) { return draft.clausesOn.indexOf(id) === -1 }))

      const toggleClause = function (clauseId) {
        const mode = draft.modeId ? findMode(store, draft.modeId) : null
        const modeHas = !!(mode && Array.isArray(mode.clausesOn) && mode.clausesOn.indexOf(clauseId) !== -1)
        const scopeHas = draft.clausesOn.indexOf(clauseId) !== -1
        if (scopeHas || modeHas) {
          setDraft(function (prev) { return Object.assign({}, prev, { clausesOn: prev.clausesOn.filter(function (id) { return id !== clauseId }) }) })
          if (modeHas) {
            run('saveMode', {
              input: {
                id: mode.id,
                name: mode.name,
                description: mode.description,
                blocks: mode.blocks.slice(),
                clausesOn: mode.clausesOn.filter(function (id) { return id !== clauseId }),
              },
            }, t('modes.saved'))
          }
          return
        }
        setDraft(function (prev) { return Object.assign({}, prev, { clausesOn: prev.clausesOn.concat([clauseId]) }) })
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
          ? { modeId: clean.modeId, added: clean.added, removed: clean.removed, clausesOn: clean.clausesOn }
          : { modeId: clean.modeId, added: clean.added, removed: clean.removed, clausesOn: clean.clausesOn, merge: clean.merge }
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
            clausesOn: global.clausesOn.slice(),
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

      const scopeTabs = h(ScopeTabs, {
        t: t,
        items: ['global', 'project', 'session'],
        value: scopeKind,
        onChange: onScopeKind,
      })

      let picker = null
      if (scopeKind === 'project') {
        picker = h(ProjectPicker, {
          t: t,
          projects: projects,
          custom: projectMode === 'custom',
          value: projectKey,
          cwd: cwdInput,
          onSelect: onProjectSelect,
          onCwdChange: setCwdInput,
          onCwdEnter: loadCustomCwd,
          onLoadCwd: loadCustomCwd,
        })
      } else if (scopeKind === 'session') {
        picker = h(SessionPicker, { t: t, sessions: sessions, value: sessionId, onChange: setSessionId, truncated: meta.sessionsTruncated === true, total: meta.sessionsTotal, blank: meta.sessionsBlank || 0 })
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

          const clauseList = open
            ? h(ClauseChecklist, {
                t: t,
                clauses: clauses,
                clausesOn: shownClausesOn,
                included: included,
                onToggle: toggleClause,
              })
            : null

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
                'aria-label': t('compose.editBlock') + ' ' + block.title,
                onClick: function () { props.onEditBlock(block.id) },
              }, t('compose.editBlock')),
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

      const emptyHint = emptySaved
        ? h('div', { className: 'pc-box warn pc-empty-layer', role: 'status' },
            h('span', null, t('compose.emptyLayer')),
            h('button', {
              type: 'button',
              className: 'pc-btn small',
              disabled: busy,
              onClick: function () { run('clearScope', { target: target }, t('compose.cleared')) },
            }, t('compose.emptyLayerClear')))
        : null

      return h('div', { className: 'pc-compose' },
        h('div', { className: 'pc-row pc-row-wrap' },
          h('div', { className: 'pc-field' },
            h('span', { className: 'pc-label' }, t('scopeLabel')),
            scopeTabs)),
        picker,
        emptyHint,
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
        clausesOn: Array.isArray(v.clausesOn) ? v.clausesOn.slice() : [],
      }
    }

    function BlocksEditor(props) {
      const t = props.t
      const store = props.store
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const blocks = Array.isArray(store.blocks) ? store.blocks : []
      const selectedId = typeof props.selectedId === 'string' ? props.selectedId : ''
      const setSelectedId = function (id) {
        if (typeof props.onSelect === 'function') props.onSelect(id)
      }

      const [draft, setDraft] = useState({ title: '', description: '', clauses: [] })
      const [confirming, setConfirming] = useState(false)
      const [drag, setDrag] = useState(null)
      const [dragOverIndex, setDragOverIndex] = useState(-1)
      const [dropBlockId, setDropBlockId] = useState('')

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
        setDrag(null)
        setDragOverIndex(-1)
        setDropBlockId('')
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [selectedId, savedCanonical])

      const onNew = function () {
        setSelectedId(NEW)
        setDraft({ title: '', description: '', clauses: [] })
        setConfirming(false)
        setDrag(null)
        setDragOverIndex(-1)
        setDropBlockId('')
      }
      const onSelect = function (id) {
        if (id === selectedId) return
        setSelectedId(id)
        setConfirming(false)
        setDrag(null)
        setDragOverIndex(-1)
        setDropBlockId('')
      }

      const patchClause = function (index, patch) {
        setDraft(function (prev) {
          const clauses = prev.clauses.map(function (clause, i) { return i === index ? Object.assign({}, clause, patch) : clause })
          return Object.assign({}, prev, { clauses: clauses })
        })
      }
      const addClause = function () {
        setDraft(function (prev) { return Object.assign({}, prev, { clauses: prev.clauses.concat([{ text: '' }]) }) })
      }
      const removeClause = function (index) {
        setDraft(function (prev) { return Object.assign({}, prev, { clauses: prev.clauses.filter(function (clause, i) { return i !== index }) }) })
      }

      const dirty = JSON.stringify(canonicalBlockDraft(draft)) !== JSON.stringify(canonicalBlockDraft(selectedId === NEW ? null : selected))

      const endDrag = function () {
        setDrag(null)
        setDragOverIndex(-1)
        setDropBlockId('')
      }
      const onClauseDragStart = function (event, index, clause) {
        const clauseId = clause && typeof clause.id === 'string' ? clause.id : ''
        setDrag({ index: index, clauseId: clauseId })
        if (event && event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move'
          try { event.dataTransfer.setData('text/plain', clauseId || ('new-' + index)) } catch (error) { /* older engines */ }
        }
      }
      const onClauseDragOver = function (event, index) {
        if (!drag) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
        if (dragOverIndex !== index) setDragOverIndex(index)
      }
      const onClauseDrop = function (event, index) {
        if (!drag) return
        event.preventDefault()
        const from = drag.index
        endDrag()
        if (from === index || from < 0) return
        setDraft(function (prev) {
          const list = prev.clauses.slice()
          const moved = list.splice(from, 1)[0]
          if (!moved) return prev
          list.splice(index, 0, moved)
          return Object.assign({}, prev, { clauses: list })
        })
      }

      const moveClauseTo = function (clauseId, toBlockId) {
        if (!clauseId || !toBlockId || busy || dirty) return
        const target = findBlock(store, toBlockId)
        const title = target ? target.title : ''
        run('moveClauses', { fromBlockId: selectedId, toBlockId: toBlockId, clauseIds: [clauseId] }, t('blocks.moved', { title: title }))
      }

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
          const item = { text: text }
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

      const tabs = h('div', { className: 'pc-tabrow' },
        h(ItemTabs, {
          label: t('blocks.list'),
          value: selectedId,
          panelId: 'pc-blocks-panel',
          items: blocks.map(function (block) { return { key: block.id, label: block.title } }),
          onChange: onSelect,
          itemProps: function (item) {
            if (!drag || !drag.clauseId || item.key === selectedId || dirty || busy) return null
            return {
              className: 'pc-seg' + (dropBlockId === item.key ? ' drop' : ''),
              onDragOver: function (event) {
                event.preventDefault()
                if (dropBlockId !== item.key) setDropBlockId(item.key)
              },
              onDragLeave: function () {
                if (dropBlockId === item.key) setDropBlockId('')
              },
              onDrop: function (event) {
                event.preventDefault()
                const clauseId = drag.clauseId
                endDrag()
                moveClauseTo(clauseId, item.key)
              },
            }
          },
        }),
        h('button', { type: 'button', className: 'pc-btn small ghost', onClick: onNew }, t('blocks.new')))

      let editor
      if (!selectedId) {
        editor = h('div', { className: 'pc-editor', id: 'pc-blocks-panel', role: 'tabpanel', 'aria-label': t('blocks.list') }, h('p', { className: 'pc-hint' }, t('blocks.pick')))
      } else {
        const count = draft.clauses.length
        const others = blocks.filter(function (block) { return block.id !== selectedId })
        const rows = count === 0
          ? h('p', { className: 'pc-hint' }, t('blocks.emptyClauses'))
          : draft.clauses.map(function (clause, index) {
              const dragging = drag && drag.index === index
              return h('div', {
                key: clause.id || ('new-' + index),
                className: 'pc-clause-edit' + (dragging ? ' is-dragging' : '') + (dragOverIndex === index && drag && drag.index !== index ? ' is-drophere' : ''),
                onDragOver: function (event) { onClauseDragOver(event, index) },
                onDrop: function (event) { onClauseDrop(event, index) },
              },
                h('div', { className: 'pc-clause-rail' },
                  h('span', {
                    className: 'pc-clause-grip',
                    draggable: true,
                    'aria-hidden': 'true',
                    title: t('blocks.dragHint'),
                    onDragStart: function (event) { onClauseDragStart(event, index, clause) },
                    onDragEnd: endDrag,
                  }, '⠿'),
                  h('button', {
                    type: 'button',
                    className: 'pc-clause-del',
                    'aria-label': t('blocks.removeClause'),
                    title: t('blocks.removeClause'),
                    onClick: function () { removeClause(index) },
                  }, '×')),
                h(AutoTextarea, {
                  className: 'pc-textarea',
                  value: clause.text,
                  placeholder: t('blocks.clausePlaceholder'),
                  'aria-label': t('blocks.clauses', { n: index + 1 }),
                  onChange: function (event) { patchClause(index, { text: event.target.value }) },
                }))
            })

        const canDelete = !!(selected && !selected.builtin)
        editor = h('div', { className: 'pc-editor', id: 'pc-blocks-panel', role: 'tabpanel', 'aria-label': t('blocks.list') },
          h('h3', { className: 'pc-h3' }, selectedId === NEW ? t('blocks.newTitle') : ((selected && selected.title) || ''),
            selected && selected.builtin ? h('span', { className: 'pc-badge' }, t('blocks.builtin')) : null),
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
            h('p', { className: 'pc-hint' }, others.length === 0 ? t('blocks.noMoveTargets') : dirty ? t('blocks.moveDirtyHint') : t('blocks.moveHint')),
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

      return h('div', { className: 'pc-stack' }, tabs, editor)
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
      const [draft, setDraft] = useState({ name: '', description: '', blocks: [], clausesOn: [] })
      const [confirming, setConfirming] = useState(false)
      const [expanded, setExpanded] = useState({})

      const selected = selectedId && selectedId !== NEW ? findMode(store, selectedId) : null
      const savedCanonical = selected ? JSON.stringify(canonicalModeDraft(selected)) : ''

      useEffect(function () {
        if (selectedId === NEW || selectedId === '') return
        if (!selected) {
          setSelectedId('')
          setDraft({ name: '', description: '', blocks: [], clausesOn: [] })
          setConfirming(false)
          return
        }
        setDraft(modeDraftOf(selected))
        setConfirming(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [selectedId, savedCanonical])

      const onNew = function () {
        setSelectedId(NEW)
        setDraft({ name: '', description: '', blocks: [], clausesOn: [] })
        setExpanded({})
        setConfirming(false)
      }
      const onSelect = function (id) {
        if (id === selectedId) return
        setSelectedId(id)
        setConfirming(false)
      }

      const moveBlock = function (index, delta) {
        setDraft(function (prev) {
          return Object.assign({}, prev, { blocks: moveItem(prev.blocks, index, delta) })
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
      const toggleClause = function (clauseId) {
        setDraft(function (prev) { return Object.assign({}, prev, { clausesOn: toggleIn(prev.clausesOn, clauseId) }) })
      }
      const toggleExpanded = function (id) {
        setExpanded(function (prev) {
          const next = Object.assign({}, prev)
          next[id] = !next[id]
          return next
        })
      }

      const dirty = JSON.stringify(canonicalModeDraft(draft)) !== JSON.stringify(canonicalModeDraft(selectedId === NEW ? null : selected))

      const save = function () {
        const name = String(draft.name || '').trim()
        if (!name) {
          notify('err', t('modes.nameRequired'))
          return
        }
        const input = { name: name, description: String(draft.description || '').trim(), blocks: draft.blocks.slice(), clausesOn: draft.clausesOn.slice() }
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
          setDraft({ name: '', description: '', blocks: [], clausesOn: [] })
        })
      }

      const tabs = h('div', { className: 'pc-tabrow' },
        h(ItemTabs, {
          label: t('modes.list'),
          value: selectedId,
          panelId: 'pc-modes-panel',
          items: modes.map(function (mode) { return { key: mode.id, label: mode.name } }),
          onChange: onSelect,
        }),
        h('button', { type: 'button', className: 'pc-btn small ghost', onClick: onNew }, t('modes.new')))

      let editor
      if (!selectedId) {
        editor = h('div', { className: 'pc-editor', id: 'pc-modes-panel', role: 'tabpanel', 'aria-label': t('modes.list') }, h('p', { className: 'pc-hint' }, t('modes.list')))
      } else {
        const included = draft.blocks.map(function (id, index) {
          const block = findBlock(store, id)
          const clauses = block && Array.isArray(block.clauses) ? block.clauses : []
          const open = expanded[id] === true
          const clauseList = open
            ? h(ClauseChecklist, {
                t: t,
                clauses: clauses,
                clausesOn: draft.clausesOn,
                onToggle: toggleClause,
              })
            : null
          return h('div', { key: id, className: 'pc-block' },
            h('div', { className: 'pc-blockrow' },
              h('span', { className: 'pc-blocktitle' }, block ? block.title : t('modes.missingBlock')),
              h('span', { className: 'pc-inline' },
                h('button', {
                  type: 'button',
                  className: 'pc-btn small ghost',
                  'aria-expanded': open ? 'true' : 'false',
                  onClick: function () { toggleExpanded(id) },
                }, open ? t('compose.collapse', { n: clauses.length }) : t('compose.expand', { n: clauses.length })),
                h('button', { type: 'button', className: 'pc-btn small', disabled: index === 0, 'aria-label': t('modes.up'), title: t('modes.up'), onClick: function () { moveBlock(index, -1) } }, t('modes.up')),
                h('button', { type: 'button', className: 'pc-btn small', disabled: index === draft.blocks.length - 1, 'aria-label': t('modes.down'), title: t('modes.down'), onClick: function () { moveBlock(index, 1) } }, t('modes.down')),
                h('button', { type: 'button', className: 'pc-btn small ghost', onClick: function () { removeBlock(id) } }, t('modes.remove')))),
            clauseList)
        })
        const appendable = blocks.filter(function (block) { return draft.blocks.indexOf(block.id) === -1 })
        const appendRows = appendable.map(function (block) {
          return h('div', { key: block.id, className: 'pc-blockrow' },
            h('span', { className: 'pc-blocktitle' }, block.title),
            h('button', { type: 'button', className: 'pc-btn small', onClick: function () { addBlock(block.id) } }, t('modes.add')))
        })
        const canDelete = !!(selected && !selected.builtin)
        editor = h('div', { className: 'pc-editor', id: 'pc-modes-panel', role: 'tabpanel', 'aria-label': t('modes.list') },
          h('h3', { className: 'pc-h3' }, selectedId === NEW ? t('modes.newTitle') : ((selected && selected.name) || ''),
            selected && selected.builtin ? h('span', { className: 'pc-badge' }, t('modes.builtin')) : null),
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
            h('p', { className: 'pc-hint' }, t('modes.clausesHint')),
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

      return h('div', { className: 'pc-stack' }, tabs, editor)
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

    const IMPORT_ACTIONS = ['created', 'merged', 'unchanged']

    function ImportMarkdown(props) {
      const t = props.t
      const busy = props.busy
      const run = props.run
      const notify = props.notify
      const storeBlocks = props.store && Array.isArray(props.store.blocks) ? props.store.blocks : []
      const close = typeof props.onClose === 'function' ? props.onClose : function () {}

      const [text, setText] = useState('')
      const [fileName, setFileName] = useState('')
      const [previewReport, setPreviewReport] = useState(null)
      const [previewKey, setPreviewKey] = useState('')
      const [previewing, setPreviewing] = useState(false)
      const [report, setReport] = useState(null)
      const [sources, setSources] = useState([])
      const [picks, setPicks] = useState({})
      const [mappings, setMappings] = useState({})
      const [expanded, setExpanded] = useState({})
      const alive = useRef(true)
      useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])

      const blockTitleOf = function (id) {
        const block = storeBlocks.find(function (item) { return item.id === id })
        return block ? block.title : id
      }
      const validMappings = {}
      for (const key of Object.keys(mappings)) {
        const targetId = mappings[key]
        if (typeof targetId === 'string' && targetId && storeBlocks.some(function (block) { return block.id === targetId })) {
          validMappings[key] = targetId
        }
      }
      const targetsKey = JSON.stringify(Object.keys(validMappings).sort().map(function (key) { return [key, validMappings[key]] }))
      const picksKey = JSON.stringify(Object.keys(picks).sort().map(function (key) { return [key, picks[key].slice().sort()] }))
      const pickedCount = Object.keys(picks).reduce(function (total, key) { return total + picks[key].length }, 0)

      // 只有输入文本、勾选与目标映射都和预览时一致，才允许确认写入。
      const snapshotKey = JSON.stringify([text, picksKey, targetsKey])
      const showPreview = previewReport && typeof previewReport === 'object' ? previewReport : null
      const canConfirm = !!showPreview && previewKey === snapshotKey && pickedCount > 0

      const buildPayload = function (dryRun) {
        const pickPayload = {}
        for (const key of Object.keys(picks)) if (picks[key].length) pickPayload[key] = picks[key].slice()
        const payload = { markdown: text, pick: pickPayload, dryRun: dryRun }
        if (Object.keys(validMappings).length) payload.targets = validMappings
        return payload
      }

      const resetSources = function () {
        setSources([])
        setPicks({})
        setMappings({})
        setExpanded({})
      }

      const setMapping = function (sourceTitle, blockId) {
        if (!blockId) {
          setMappings(function (prev) {
            if (!prev[sourceTitle]) return prev
            const next = Object.assign({}, prev)
            delete next[sourceTitle]
            return next
          })
          setReport(null)
          return
        }
        const clash = Object.keys(mappings).find(function (key) { return key !== sourceTitle && mappings[key] === blockId })
        if (clash) {
          notify('err', t('import.mappingDuplicate', { source: clash, target: blockTitleOf(blockId) }))
          return
        }
        setMappings(function (prev) { return Object.assign({}, prev, { [sourceTitle]: blockId }) })
        setReport(null)
      }

      const setSourcePicked = function (title, indexes) {
        setPicks(function (prev) {
          const next = Object.assign({}, prev)
          if (indexes.length) next[title] = indexes
          else delete next[title]
          return next
        })
        setReport(null)
      }
      const toggleSourceAll = function (source, title) {
        const all = (Array.isArray(source.items) ? source.items : []).map(function (item) { return item.index })
        const current = picks[title] || []
        setSourcePicked(title, current.length === all.length ? [] : all)
      }
      const toggleClause = function (title, index) {
        const current = picks[title] || []
        const next = current.indexOf(index) === -1
          ? current.concat([index]).sort(function (a, b) { return a - b })
          : current.filter(function (x) { return x !== index })
        setSourcePicked(title, next)
      }
      const toggleExpanded = function (title) {
        setExpanded(function (prev) {
          const next = Object.assign({}, prev)
          next[title] = !next[title]
          return next
        })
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
          resetSources()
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
        callAction(props.api, 'importMarkdown', buildPayload(true))
          .then(function (data) {
            if (!alive.current) return
            const nextReport = data && data.report && typeof data.report === 'object' ? data.report : null
            setPreviewReport(nextReport)
            setPreviewKey(key)
            setReport(null)
            const nextSources = nextReport && Array.isArray(nextReport.sources) ? nextReport.sources : []
            setSources(nextSources)
            // 文本没变时保留勾选（序号按新解析结果裁剪）；文本一变 onChange 已清空全部选择。
            const validItems = new Map(nextSources.map(function (source) {
              return [source && source.title, (source && Array.isArray(source.items) ? source.items : []).map(function (item) { return item.index })]
            }))
            setPicks(function (prev) {
              const next = {}
              for (const key of Object.keys(prev)) {
                const valid = validItems.get(key)
                if (!valid) continue
                const list = prev[key].filter(function (index) { return valid.indexOf(index) !== -1 })
                if (list.length) next[key] = list
              }
              return next
            })
            const known = {}
            for (const source of nextSources) if (source && typeof source.title === 'string') known[source.title] = true
            setMappings(function (prev) {
              const next = {}
              for (const key of Object.keys(prev)) if (known[key]) next[key] = prev[key]
              return next
            })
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
        resetSources()
      }

      const renderReport = function (sourceReport, isPreview) {
        const counts = importReportCounts(sourceReport)
        const rows = Array.isArray(sourceReport.blocks) ? sourceReport.blocks : []
        const nothingChanged = counts.created === 0 && counts.updated === 0
        return h('div', {
          className: 'pc-importreport' + (isPreview ? ' pc-importpreview' : ''),
          role: 'region',
          'aria-label': isPreview ? t('import.previewTitle') : t('import.reportTitle'),
        },
          h('h3', { className: 'pc-h3' }, isPreview ? t('import.previewTitle') : t('import.reportTitle')),
          h('p', { className: 'pc-value' }, t('import.summary', {
            created: counts.created, updated: counts.updated, added: counts.added, skipped: counts.skipped,
          })),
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
                  const total = typeof row.total === 'number' ? row.total : 0
                  const sourceTitle = row && row.mapped === true && typeof row.sourceTitle === 'string' ? row.sourceTitle : ''
                  const showSource = sourceTitle && sourceTitle.toLowerCase() !== String((row && row.title) || '').toLowerCase()
                  return h('div', { key: (row && row.id) || ('import-' + index), className: 'pc-blockrow pc-importrow' },
                    h('span', { className: 'pc-badge' + (action === 'unchanged' ? '' : ' on') }, label),
                    h('span', { className: 'pc-blocktitle' }, (row && row.title) || ''),
                    showSource ? h('span', { className: 'pc-hint inline' }, t('import.fromSource', { title: sourceTitle })) : null,
                    h('span', { className: 'pc-hint inline' }, t('import.blockCounts', { added: added, skipped: skipped, total: total })))
                })))
      }

      const selectionSection = sources.length === 0
        ? null
        : h('section', { className: 'pc-section pc-importpick' },
            h('h4', { className: 'pc-h3' }, t('import.selectTitle')),
            h('p', { className: 'pc-hint' }, t('import.selectHint')),
            h('div', { className: 'pc-blocklist' },
              sources.map(function (source) {
                const sourceTitle = source && typeof source.title === 'string' ? source.title : ''
                if (!sourceTitle) return null
                const items = Array.isArray(source.items) ? source.items : []
                const chosen = picks[sourceTitle] || []
                const all = items.length > 0 && chosen.length === items.length
                const open = expanded[sourceTitle] === true || chosen.length > 0
                return h('div', { key: sourceTitle, className: 'pc-block pc-importgroup' },
                  h('div', { className: 'pc-blockhead' },
                    h('label', { className: 'pc-check pc-grow' },
                      h('input', {
                        type: 'checkbox',
                        checked: all,
                        disabled: busy || previewing,
                        'aria-label': t('import.pickGroup', { title: sourceTitle }),
                        onChange: function () { toggleSourceAll(source, sourceTitle) },
                      }),
                      h('span', { className: 'pc-blocktitle' }, sourceTitle),
                      h('span', { className: 'pc-hint inline' }, t('import.mappingClauses', { n: items.length }))),
                    h('button', {
                      type: 'button',
                      className: 'pc-btn small ghost',
                      'aria-expanded': open ? 'true' : 'false',
                      onClick: function () { toggleExpanded(sourceTitle) },
                    }, open ? t('compose.collapse', { n: items.length }) : t('compose.expand', { n: items.length }))),
                  h('div', { className: 'pc-row pc-row-wrap' },
                    h('label', { className: 'pc-field pc-grow' },
                      h('span', { className: 'pc-label' }, t('import.mappingTargetFor', { title: sourceTitle })),
                      h('select', {
                        className: 'pc-input pc-mapping-select',
                        value: validMappings[sourceTitle] || '',
                        disabled: busy || previewing,
                        'aria-label': t('import.mappingTargetFor', { title: sourceTitle }),
                        onChange: function (event) {
                          const value = event && event.target ? String(event.target.value == null ? '' : event.target.value) : ''
                          setMapping(sourceTitle, value)
                        },
                      },
                        h('option', { value: '' }, t('import.mappingAuto')),
                        storeBlocks.map(function (block) { return h('option', { key: block.id, value: block.id }, block.title) })))),
                  open
                    ? h('div', { className: 'pc-clauses' }, items.map(function (item) {
                        const on = chosen.indexOf(item.index) !== -1
                        return h('label', { key: item.index, className: 'pc-clause' + (on ? '' : ' is-off') },
                          h('input', {
                            type: 'checkbox',
                            checked: on,
                            disabled: busy || previewing,
                            'aria-label': item.text,
                            onChange: function () { toggleClause(sourceTitle, item.index) },
                          }),
                          h('span', { className: 'pc-clausetext' }, item.text))
                      }))
                    : null)
              })))

      return h('section', { className: 'pc-section pc-import' },
        h('div', { className: 'pc-exporthead' },
          h('h3', { className: 'pc-h3' }, t('import.title')),
          h('span', { className: 'pc-hint inline' }, t('import.chars', { n: text.length })),
          h('button', { type: 'button', className: 'pc-btn small ghost', onClick: close }, t('import.close'))),
        h('p', { className: 'pc-hint' }, t('import.hint')),
        h('p', { className: 'pc-box', role: 'note' }, t('import.note')),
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
              resetSources()
            },
          })),
        h('div', { className: 'pc-actions' },
          h('button', { type: 'button', className: 'pc-btn', disabled: busy || previewing || !text.trim(), onClick: onPreview }, previewing ? t('import.previewing') : t('import.preview')),
          h('button', { type: 'button', className: 'pc-btn primary', disabled: busy || previewing || !canConfirm, onClick: onImport }, t('import.run')),
          h('span', { className: 'pc-hint inline' }, t('import.pickedCount', { n: pickedCount })),
          h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy || previewing || (!text && !fileName && !report && !showPreview), onClick: onClear }, t('import.clear'))),
        selectionSection,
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
        props.api.preview(q).then(unwrapRemote)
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
      }, [props.api, active, target, storeKey, nonce])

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
            h('button', { type: 'button', className: 'pc-btn', disabled: loading, onClick: function () { setNonce(function (n) { return n + 1 }) } }, t('preview.refresh')))),
        h('div', { className: 'pc-row pc-softrow' },
          h(SwitchControl, {
            checked: soft,
            label: t('preview.soft'),
            disabled: busy,
            onChange: toggleSoft,
          }),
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
        const ignored = Array.isArray(result.ignored) ? result.ignored : []
        const blocks = Array.isArray(result.blocks) ? result.blocks : []
        const stats = result.stats || {}
        const stat = function (label, n) {
          return h('div', { key: label, className: 'pc-stat' },
            h('dt', null, label),
            h('dd', null, String(n === undefined || n === null ? 0 : n)))
        }
        sections.push(h('div', { key: 'result', className: 'pc-result' },
          h('div', { className: 'pc-section' },
            h('h3', { className: 'pc-h3' }, t('preview.effectiveSource')),
            layers.length === 0
              ? h('p', { className: 'pc-hint' }, t('preview.noLayers'))
              : h('div', { className: 'pc-blocklist' },
                  layers.map(function (layer, index) {
                    return h('div', { key: layer.label + ':' + index, className: 'pc-layer' },
                      h('span', { className: 'pc-badge ' + (index === 0 ? 'on' : '') }, t(index === 0 ? 'preview.main' : 'preview.merged')),
                      h('span', { className: 'pc-blocktitle' }, layer.label),
                      h('span', { className: 'pc-hint inline' }, layer.modeName || t('preview.modeNone')),
                      h('span', { className: 'pc-hint inline' }, t('preview.count', { n: layer.clauses || 0 })))
                  })),
            h('p', { className: 'pc-hint' }, t('preview.sourceNote', { source: sourceLabel(t, result.source) })),
            ignored.length === 0
              ? null
              : h('div', { className: 'pc-ignored' },
                  h('h4', { className: 'pc-h3' }, t('preview.ignored')),
                  ignored.map(function (item, index) {
                    return h('div', { key: item.kind + ':' + index, className: 'pc-hint' }, t('preview.emptyLayer', { label: item.label }))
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
            h('div', { className: 'pc-exporthead' },
              h('h3', { className: 'pc-h3' }, t('preview.prompt')),
              h('span', { className: 'pc-hint inline' }, t('preview.exportChars', { n: exportText.length }))),
            result.text
              ? h('pre', { className: 'pc-prompt' }, result.text)
              : h('p', { className: 'pc-hint' }, t('preview.emptyPrompt')),
            h('p', { className: 'pc-hint' }, t('preview.exportHint')),
            h('div', { className: 'pc-actions' },
              h('button', { type: 'button', className: 'pc-btn', disabled: loading || !result.text, onClick: copy }, t('preview.copy')),
              h('button', { type: 'button', className: 'pc-btn', disabled: loading || !exportText, onClick: exportCopy }, t('preview.exportCopy')),
              h('button', { type: 'button', className: 'pc-btn primary', disabled: loading || !exportText, onClick: exportDownload }, t('preview.exportDownload')),
              exportText ? null : h('span', { className: 'pc-hint inline' }, t('preview.exportEmpty'))))))
      }

      return h('div', { className: 'pc-preview' }, controls, sections)
    }

    // ── 任务途中回铃：作用域、内容、阈值与预览 ──────────────────────────────

    const REMINDER_DEFAULTS = {
      enabled: false,
      every: 8,
      pressure: 0.6,
      onRepeat: false,
      onError: false,
      softHint: false,
      content: { blocks: [], clausesOn: [] },
    }
    const REMINDER_EVERY = { min: 1, max: 200 }
    const REMINDER_PRESSURE = { min: 30, max: 90 }
    const REMINDER_ROUNDS = { min: 2, max: 20, fallback: 3 }
    const REMINDER_RULE_TYPES = ['every', 'pressure', 'loops', 'repeat', 'error', 'mixed']
    const REMINDER_RULE_CONDITIONS = ['every', 'pressure', 'loops', 'repeat', 'error']

    function reminderClone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function reminderContentOf(value) {
      const source = value && typeof value === 'object' ? value : {}
      const blocks = []
      for (const id of Array.isArray(source.blocks) ? source.blocks : []) {
        if (typeof id === 'string' && blocks.indexOf(id) === -1) blocks.push(id)
      }
      const clausesOn = []
      for (const id of Array.isArray(source.clausesOn) ? source.clausesOn : []) {
        if (typeof id === 'string' && clausesOn.indexOf(id) === -1) clausesOn.push(id)
      }
      return { blocks: blocks, clausesOn: clausesOn }
    }

    function reminderDefaultContent() {
      return { blocks: [], clausesOn: [] }
    }

    function reminderValidEvery(value) {
      return Number.isInteger(value) && value >= REMINDER_EVERY.min && value <= REMINDER_EVERY.max
    }

    function reminderValidPressure(value) {
      return typeof value === 'number' && Number.isFinite(value) && value >= REMINDER_PRESSURE.min / 100 && value <= REMINDER_PRESSURE.max / 100
    }

    function reminderValidRounds(value) {
      return Number.isInteger(value) && value >= REMINDER_ROUNDS.min && value <= REMINDER_ROUNDS.max
    }

    function reminderConditionsOf(value) {
      const source = isObject(value) ? value : {}
      const conditions = {}
      for (const condition of REMINDER_RULE_CONDITIONS) conditions[condition] = source[condition] === true
      return conditions
    }

    function reminderRulesLegacyOf(saved) {
      const content = reminderContentOf(saved.content)
      const copy = function () { return reminderContentOf(content) }
      const conditions = {}
      for (const condition of REMINDER_RULE_CONDITIONS) conditions[condition] = false
      return {
        every: { enabled: false, every: saved.every, content: copy() },
        pressure: { enabled: false, pressure: saved.pressure, content: copy() },
        loops: { enabled: false, rounds: REMINDER_ROUNDS.fallback, content: copy() },
        repeat: { enabled: saved.onRepeat, content: copy() },
        error: { enabled: saved.onError, content: copy() },
        mixed: { enabled: false, conditions: conditions, every: saved.every, pressure: saved.pressure, rounds: REMINDER_ROUNDS.fallback, content: copy() },
      }
    }

    function reminderRulesSavedOf(sourceRules, fallback) {
      const source = isObject(sourceRules) ? sourceRules : {}
      const fallbackContent = isObject(fallback.content) ? reminderContentOf(fallback.content) : reminderDefaultContent()
      const contentOf = function (value) { return isObject(value) ? reminderContentOf(value) : reminderContentOf(fallbackContent) }
      const every = isObject(source.every) ? source.every : {}
      const pressure = isObject(source.pressure) ? source.pressure : {}
      const loops = isObject(source.loops) ? source.loops : {}
      const repeat = isObject(source.repeat) ? source.repeat : {}
      const error = isObject(source.error) ? source.error : {}
      const mixed = isObject(source.mixed) ? source.mixed : {}
      return {
        every: {
          enabled: typeof every.enabled === 'boolean' ? every.enabled : false,
          every: reminderValidEvery(every.every) ? every.every : fallback.every,
          content: contentOf(every.content),
        },
        pressure: {
          enabled: typeof pressure.enabled === 'boolean' ? pressure.enabled : false,
          pressure: reminderValidPressure(pressure.pressure) ? Math.round(pressure.pressure * 100) / 100 : fallback.pressure,
          content: contentOf(pressure.content),
        },
        loops: {
          enabled: typeof loops.enabled === 'boolean' ? loops.enabled : false,
          rounds: reminderValidRounds(loops.rounds) ? loops.rounds : REMINDER_ROUNDS.fallback,
          content: contentOf(loops.content),
        },
        repeat: {
          enabled: typeof repeat.enabled === 'boolean' ? repeat.enabled : fallback.onRepeat,
          content: contentOf(repeat.content),
        },
        error: {
          enabled: typeof error.enabled === 'boolean' ? error.enabled : fallback.onError,
          content: contentOf(error.content),
        },
        mixed: {
          enabled: typeof mixed.enabled === 'boolean' ? mixed.enabled : false,
          conditions: reminderConditionsOf(mixed.conditions),
          every: reminderValidEvery(mixed.every) ? mixed.every : fallback.every,
          pressure: reminderValidPressure(mixed.pressure) ? Math.round(mixed.pressure * 100) / 100 : fallback.pressure,
          rounds: reminderValidRounds(mixed.rounds) ? mixed.rounds : REMINDER_ROUNDS.fallback,
          content: contentOf(mixed.content),
        },
      }
    }

    /** 把宿主给的 reminder 收成一份合法的完整已保存设置，缺字段回落到默认值。 */
    function reminderSaved(value) {
      const source = value && typeof value === 'object' ? value : {}
      const every = reminderValidEvery(source.every) ? source.every : REMINDER_DEFAULTS.every
      const pressure = reminderValidPressure(source.pressure) ? source.pressure : REMINDER_DEFAULTS.pressure
      const base = {
        enabled: typeof source.enabled === 'boolean' ? source.enabled : REMINDER_DEFAULTS.enabled,
        every: every,
        pressure: pressure,
        onRepeat: typeof source.onRepeat === 'boolean' ? source.onRepeat : REMINDER_DEFAULTS.onRepeat,
        onError: typeof source.onError === 'boolean' ? source.onError : REMINDER_DEFAULTS.onError,
        softHint: source.softHint === true,
        content: isObject(source.content) ? reminderContentOf(source.content) : reminderDefaultContent(),
      }
      if (!isObject(source.rules)) return base
      const rules = reminderRulesSavedOf(source.rules, base)
      return {
        enabled: base.enabled,
        every: rules.every.every,
        pressure: rules.pressure.pressure,
        onRepeat: rules.repeat.enabled,
        onError: rules.error.enabled,
        softHint: base.softHint,
        content: reminderContentOf(rules.every.content),
        rules: rules,
      }
    }

    function reminderRulesDraftFromSaved(rules) {
      const safe = reminderRulesSavedOf(rules, reminderSaved(null))
      return {
        every: { enabled: safe.every.enabled, every: String(safe.every.every), content: reminderContentOf(safe.every.content) },
        pressure: { enabled: safe.pressure.enabled, pressure: String(Math.round(safe.pressure.pressure * 100)), content: reminderContentOf(safe.pressure.content) },
        loops: { enabled: safe.loops.enabled, rounds: String(safe.loops.rounds), content: reminderContentOf(safe.loops.content) },
        repeat: { enabled: safe.repeat.enabled, content: reminderContentOf(safe.repeat.content) },
        error: { enabled: safe.error.enabled, content: reminderContentOf(safe.error.content) },
        mixed: {
          enabled: safe.mixed.enabled,
          conditions: reminderConditionsOf(safe.mixed.conditions),
          every: String(safe.mixed.every),
          pressure: String(Math.round(safe.mixed.pressure * 100)),
          rounds: String(safe.mixed.rounds),
          content: reminderContentOf(safe.mixed.content),
        },
      }
    }

    function reminderLegacyRulesDraft(draft) {
      const source = isObject(draft) ? draft : {}
      const content = isObject(source.content) ? reminderContentOf(source.content) : reminderDefaultContent()
      const copy = function () { return reminderContentOf(content) }
      const every = source.every == null ? '' : String(source.every)
      const pressure = source.pressure == null ? '' : String(source.pressure)
      const onRepeat = source.onRepeat === true
      const onError = source.onError === true
      const conditions = {}
      for (const condition of REMINDER_RULE_CONDITIONS) conditions[condition] = false
      return {
        every: { enabled: false, every: every, content: copy() },
        pressure: { enabled: false, pressure: pressure, content: copy() },
        loops: { enabled: false, rounds: String(REMINDER_ROUNDS.fallback), content: copy() },
        repeat: { enabled: onRepeat, content: copy() },
        error: { enabled: onError, content: copy() },
        mixed: { enabled: false, conditions: conditions, every: every, pressure: pressure, rounds: String(REMINDER_ROUNDS.fallback), content: copy() },
      }
    }

    function reminderRulesDraftFrom(rulesSource, legacyDraft) {
      const fallback = reminderLegacyRulesDraft(legacyDraft)
      if (!isObject(rulesSource)) return fallback
      const source = rulesSource
      const textOf = function (value, fallbackValue) { return value == null ? fallbackValue : String(value) }
      const contentOf = function (value, fallbackValue) { return isObject(value) ? reminderContentOf(value) : reminderContentOf(fallbackValue) }
      const every = isObject(source.every) ? source.every : {}
      const pressure = isObject(source.pressure) ? source.pressure : {}
      const loops = isObject(source.loops) ? source.loops : {}
      const repeat = isObject(source.repeat) ? source.repeat : {}
      const error = isObject(source.error) ? source.error : {}
      const mixed = isObject(source.mixed) ? source.mixed : {}
      const conditionsSource = isObject(mixed.conditions) ? mixed.conditions : {}
      const conditions = {}
      for (const condition of REMINDER_RULE_CONDITIONS) {
        conditions[condition] = typeof conditionsSource[condition] === 'boolean' ? conditionsSource[condition] : fallback.mixed.conditions[condition]
      }
      return {
        every: {
          enabled: typeof every.enabled === 'boolean' ? every.enabled : fallback.every.enabled,
          every: textOf(every.every, fallback.every.every),
          content: contentOf(every.content, fallback.every.content),
        },
        pressure: {
          enabled: typeof pressure.enabled === 'boolean' ? pressure.enabled : fallback.pressure.enabled,
          pressure: textOf(pressure.pressure, fallback.pressure.pressure),
          content: contentOf(pressure.content, fallback.pressure.content),
        },
        loops: {
          enabled: typeof loops.enabled === 'boolean' ? loops.enabled : fallback.loops.enabled,
          rounds: textOf(loops.rounds, fallback.loops.rounds),
          content: contentOf(loops.content, fallback.loops.content),
        },
        repeat: {
          enabled: typeof repeat.enabled === 'boolean' ? repeat.enabled : fallback.repeat.enabled,
          content: contentOf(repeat.content, fallback.repeat.content),
        },
        error: {
          enabled: typeof error.enabled === 'boolean' ? error.enabled : fallback.error.enabled,
          content: contentOf(error.content, fallback.error.content),
        },
        mixed: {
          enabled: typeof mixed.enabled === 'boolean' ? mixed.enabled : fallback.mixed.enabled,
          conditions: conditions,
          every: textOf(mixed.every, fallback.mixed.every),
          pressure: textOf(mixed.pressure, fallback.mixed.pressure),
          rounds: textOf(mixed.rounds, fallback.mixed.rounds),
          content: contentOf(mixed.content, fallback.mixed.content),
        },
      }
    }

    /** 已保存设置 → 表单草稿：阈值转成便于编辑的整数字符串。 */
    function reminderDraftOf(value) {
      const saved = reminderSaved(value)
      const draft = {
        enabled: saved.enabled,
        every: String(saved.every),
        pressure: String(Math.round(saved.pressure * 100)),
        onRepeat: saved.onRepeat,
        onError: saved.onError,
        softHint: saved.softHint,
        content: { blocks: saved.content.blocks.slice(), clausesOn: saved.content.clausesOn.slice() },
      }
      if (isObject(saved.rules)) draft.rules = reminderRulesDraftFromSaved(saved.rules)
      return draft
    }

    function reminderIntegerOf(value) {
      const text = String(value == null ? '' : value).trim()
      return /^\d+$/.test(text) ? Number(text) : NaN
    }

    /** 校验表单草稿；成功时 value 可直接作为保存动作的 input。 */
    function parseReminderDraft(draft) {
      const source = draft && typeof draft === 'object' ? draft : {}
      const explicitRules = isObject(source.rules)
      if (!explicitRules) {
        const everyText = String(source.every == null ? '' : source.every).trim()
        const pressureText = String(source.pressure == null ? '' : source.pressure).trim()
        const everyNumber = /^\d+$/.test(everyText) ? Number(everyText) : NaN
        const pressureNumber = /^\d+$/.test(pressureText) ? Number(pressureText) : NaN
        const invalid = {}
        if (!reminderValidEvery(everyNumber)) invalid.every = true
        if (!(Number.isInteger(pressureNumber) && pressureNumber >= REMINDER_PRESSURE.min && pressureNumber <= REMINDER_PRESSURE.max)) invalid.pressure = true
        return {
          ok: !invalid.every && !invalid.pressure,
          invalid: invalid,
          value: {
            enabled: source.enabled === true,
            every: everyNumber,
            pressure: pressureNumber / 100,
            onRepeat: source.onRepeat === true,
            onError: source.onError === true,
            softHint: source.softHint === true,
            content: isObject(source.content) ? reminderContentOf(source.content) : reminderDefaultContent(),
          },
        }
      }
      const rulesDraft = reminderRulesDraftFrom(source.rules, source)
      const everyNumber = reminderIntegerOf(rulesDraft.every.every)
      const pressureNumber = reminderIntegerOf(rulesDraft.pressure.pressure)
      const roundsNumber = reminderIntegerOf(rulesDraft.loops.rounds)
      const mixedEvery = reminderIntegerOf(rulesDraft.mixed.every)
      const mixedPressure = reminderIntegerOf(rulesDraft.mixed.pressure)
      const mixedRounds = reminderIntegerOf(rulesDraft.mixed.rounds)
      const invalid = {}
      if (!reminderValidEvery(everyNumber)) invalid.every = true
      if (!(Number.isInteger(pressureNumber) && pressureNumber >= REMINDER_PRESSURE.min && pressureNumber <= REMINDER_PRESSURE.max)) invalid.pressure = true
      let rulesInvalid = false
      if (!reminderValidEvery(mixedEvery)) rulesInvalid = true
      if (!(Number.isInteger(mixedPressure) && mixedPressure >= REMINDER_PRESSURE.min && mixedPressure <= REMINDER_PRESSURE.max)) rulesInvalid = true
      if (!reminderValidRounds(roundsNumber) || !reminderValidRounds(mixedRounds)) rulesInvalid = true
      const conditions = reminderConditionsOf(rulesDraft.mixed.conditions)
      if (rulesDraft.mixed.enabled === true && !REMINDER_RULE_CONDITIONS.some(function (condition) { return conditions[condition] === true })) {
        rulesInvalid = true
        invalid.mixedConditions = true
      }
      if (rulesInvalid) invalid.rules = true
      const rulesValue = {
        every: { enabled: rulesDraft.every.enabled === true, every: everyNumber, content: reminderContentOf(rulesDraft.every.content) },
        pressure: { enabled: rulesDraft.pressure.enabled === true, pressure: pressureNumber / 100, content: reminderContentOf(rulesDraft.pressure.content) },
        loops: { enabled: rulesDraft.loops.enabled === true, rounds: roundsNumber, content: reminderContentOf(rulesDraft.loops.content) },
        repeat: { enabled: rulesDraft.repeat.enabled === true, content: reminderContentOf(rulesDraft.repeat.content) },
        error: { enabled: rulesDraft.error.enabled === true, content: reminderContentOf(rulesDraft.error.content) },
        mixed: {
          enabled: rulesDraft.mixed.enabled === true,
          conditions: conditions,
          every: mixedEvery,
          pressure: mixedPressure / 100,
          rounds: mixedRounds,
          content: reminderContentOf(rulesDraft.mixed.content),
        },
      }
      return {
        ok: Object.keys(invalid).length === 0,
        invalid: invalid,
        value: {
          enabled: source.enabled === true,
          every: rulesValue.every.every,
          pressure: rulesValue.pressure.pressure,
          onRepeat: rulesValue.repeat.enabled,
          onError: rulesValue.error.enabled,
          softHint: source.softHint === true,
          content: reminderContentOf(rulesValue.every.content),
          rules: rulesValue,
        },
      }
    }

    function reminderDraftKey(draft) {
      const source = draft && typeof draft === 'object' ? draft : {}
      const content = reminderContentOf(source.content)
      const rules = reminderRulesDraftFrom(source.rules, source)
      return JSON.stringify([
        source.enabled === true,
        String(source.every == null ? '' : source.every),
        String(source.pressure == null ? '' : source.pressure),
        source.onRepeat === true,
        source.onError === true,
        source.softHint === true,
        content.blocks,
        content.clausesOn,
        rules,
      ])
    }

    /** 把稀疏回铃覆盖叠到完整配置上（content 整体替换；规则逐字段覆盖）。 */
    function mergeReminderPatch(config, patch) {
      const saved = reminderSaved(config)
      const source = patch && typeof patch === 'object' ? patch : {}
      const next = Object.assign({}, saved, {
        content: { blocks: saved.content.blocks.slice(), clausesOn: saved.content.clausesOn.slice() },
      })
      for (const field of ['enabled', 'onRepeat', 'onError', 'softHint']) {
        if (typeof source[field] === 'boolean') next[field] = source[field]
      }
      if (reminderValidEvery(source.every)) next.every = source.every
      if (reminderValidPressure(source.pressure)) next.pressure = Math.round(source.pressure * 100) / 100
      if (isObject(source.content)) next.content = reminderContentOf(source.content)
      if (isObject(saved.rules) || isObject(source.rules)) {
        const rules = isObject(saved.rules) ? reminderClone(saved.rules) : reminderRulesLegacyOf(saved)
        if (reminderValidEvery(source.every)) rules.every.every = source.every
        if (reminderValidPressure(source.pressure)) rules.pressure.pressure = Math.round(source.pressure * 100) / 100
        if (typeof source.onRepeat === 'boolean') rules.repeat.enabled = source.onRepeat
        if (typeof source.onError === 'boolean') rules.error.enabled = source.onError
        if (isObject(source.content)) {
          for (const type of REMINDER_RULE_TYPES) rules[type].content = reminderContentOf(source.content)
        }
        if (isObject(source.rules)) {
          for (const type of REMINDER_RULE_TYPES) {
            const rulePatch = isObject(source.rules[type]) ? source.rules[type] : null
            if (!rulePatch) continue
            const target = rules[type]
            if (typeof rulePatch.enabled === 'boolean') target.enabled = rulePatch.enabled
            if ((type === 'every' || type === 'mixed') && reminderValidEvery(rulePatch.every)) target.every = rulePatch.every
            if ((type === 'pressure' || type === 'mixed') && reminderValidPressure(rulePatch.pressure)) target.pressure = Math.round(rulePatch.pressure * 100) / 100
            if ((type === 'loops' || type === 'mixed') && reminderValidRounds(rulePatch.rounds)) target.rounds = rulePatch.rounds
            if (type === 'mixed' && isObject(rulePatch.conditions)) {
              for (const condition of REMINDER_RULE_CONDITIONS) {
                if (typeof rulePatch.conditions[condition] === 'boolean') target.conditions[condition] = rulePatch.conditions[condition]
              }
            }
            if (isObject(rulePatch.content)) target.content = reminderContentOf(rulePatch.content)
          }
        }
        next.rules = rules
        next.every = rules.every.every
        next.pressure = rules.pressure.pressure
        next.onRepeat = rules.repeat.enabled
        next.onError = rules.error.enabled
        next.content = reminderContentOf(rules.every.content)
      }
      return next
    }

    /**
     * 客户端镜像宿主 resolveReminder 的作用域叠加，用于表单继承值与来源展示。
     * 解析顺序：全局 → 生效模式 → 项目 → 会话。
     */
    function reminderResolutionFor(store, target, meta) {
      const safe = store && typeof store === 'object' ? store : {}
      let config = reminderSaved(safe.reminder)
      if (!target || target.kind === 'global') return { config: config, source: 'global' }
      const kind = target.kind
      const globalScope = isObject(safe.global) ? safe.global : {}
      const globalModeId = typeof globalScope.modeId === 'string' ? globalScope.modeId : null
      let source = 'global'
      let modeId = null
      let projectEntry = null
      let sessionEntry = null
      if (kind === 'mode') {
        modeId = typeof target.modeId === 'string' ? target.modeId : null
      } else if (kind === 'project') {
        projectEntry = safe.projects && safe.projects[target.key] ? safe.projects[target.key] : null
        modeId = projectEntry && !isEmptyScopeValue(projectEntry) && typeof projectEntry.modeId === 'string' ? projectEntry.modeId : globalModeId
      } else if (kind === 'session') {
        sessionEntry = safe.sessions && safe.sessions[target.sessionId] ? safe.sessions[target.sessionId] : null
        const info = findMetaSession(meta, target.sessionId)
        const cwd = (info && typeof info.cwd === 'string' && info.cwd) || (sessionEntry && typeof sessionEntry.cwd === 'string' ? sessionEntry.cwd : '') || (typeof target.cwd === 'string' ? target.cwd : '')
        const projectKey = pathKey(cwd)
        projectEntry = projectKey && safe.projects && safe.projects[projectKey] ? safe.projects[projectKey] : null
        if (sessionEntry && !isEmptyScopeValue(sessionEntry) && typeof sessionEntry.modeId === 'string') modeId = sessionEntry.modeId
        else if (projectEntry && !isEmptyScopeValue(projectEntry) && typeof projectEntry.modeId === 'string') modeId = projectEntry.modeId
        else {
          const presetId = info && typeof info.presetId === 'string' ? info.presetId : ''
          const preset = presetId && safe.presets && safe.presets[presetId] ? safe.presets[presetId] : null
          const presetModeId = preset && typeof preset.modeId === 'string' ? preset.modeId : null
          modeId = presetModeId && findMode(safe, presetModeId) ? presetModeId : globalModeId
        }
      }
      if (modeId) {
        const mode = findMode(safe, modeId)
        if (mode && isObject(mode.reminder)) {
          config = mergeReminderPatch(config, mode.reminder)
          source = 'mode'
        }
      }
      if (kind === 'project') {
        if (projectEntry && isObject(projectEntry.reminder)) {
          config = mergeReminderPatch(config, projectEntry.reminder)
          source = 'project'
        }
      } else if (kind === 'session') {
        if (projectEntry && isObject(projectEntry.reminder)) {
          config = mergeReminderPatch(config, projectEntry.reminder)
          source = 'project'
        }
        if (sessionEntry && isObject(sessionEntry.reminder)) {
          config = mergeReminderPatch(config, sessionEntry.reminder)
          source = 'session'
        }
      }
      return { config: config, source: source }
    }

    function reminderFieldLabel(t, field) {
      const key = 'reminder.field.' + field
      const text = t(key)
      return text === key ? field : text
    }

    function reminderPreviewBody(target, value, meta) {
      const body = { draft: value }
      if (!target || target.kind === 'global') {
        body.target = { kind: 'global' }
        return body
      }
      if (target.kind === 'mode') {
        body.target = { kind: 'mode', modeId: target.modeId }
        body.modeId = target.modeId
        return body
      }
      if (target.kind === 'project') {
        body.target = { kind: 'project', cwd: target.cwd, key: target.key }
        body.cwd = target.cwd
        return body
      }
      if (target.kind === 'session') {
        const info = findMetaSession(meta, target.sessionId)
        body.target = { kind: 'session', sessionId: target.sessionId }
        body.session = target.sessionId
        if (info && info.cwd) body.cwd = info.cwd
        if (info && info.presetId) body.preset = info.presetId
      }
      return body
    }

    function ReminderTab(props) {
      const store = props.store
      const meta = props.meta || {}
      const t = props.t
      const run = props.run
      const busy = props.busy
      const notify = props.notify
      const active = props.active !== false

      const [scopeKind, setScopeKind] = useState('global')
      const [modeId, setModeId] = useState('')
      const [projectMode, setProjectMode] = useState('list')
      const [projectKey, setProjectKey] = useState('')
      const [projectCwd, setProjectCwd] = useState('')
      const [cwdInput, setCwdInput] = useState('')
      const [sessionId, setSessionId] = useState('')
      const [expanded, setExpanded] = useState({})
      const [ruleExpanded, setRuleExpanded] = useState({})
      const [ruleContentShown, setRuleContentShown] = useState({})
      const [showPreview, setShowPreview] = useState(false)
      const [digest, setDigest] = useState(null)
      const [digestError, setDigestError] = useState('')
      const [digestLoading, setDigestLoading] = useState(false)
      const previewSeq = useRef(0)

      const sessions = Array.isArray(meta.sessions) ? meta.sessions : []
      const projects = useMemo(function () {
        return projectRows(store, meta)
      }, [meta.projects, store])

      const target = useMemo(function () {
        if (scopeKind === 'global') return { kind: 'global' }
        if (scopeKind === 'mode') return modeId ? { kind: 'mode', modeId: modeId } : null
        if (scopeKind === 'project') {
          if (!projectKey) return null
          let cwd = ''
          for (const project of projects) if (project.key === projectKey) cwd = project.cwd
          return { kind: 'project', key: projectKey, cwd: cwd || projectCwd || projectKey }
        }
        if (scopeKind === 'session') return sessionId ? { kind: 'session', sessionId: sessionId } : null
        return null
      }, [scopeKind, modeId, projectKey, projectCwd, sessionId, projects])
      const targetKey = target
        ? (target.kind === 'global' ? 'global' : target.kind === 'mode' ? 'mode:' + target.modeId : target.kind === 'project' ? 'project:' + target.key : 'session:' + target.sessionId)
        : ''

      const savedOverride = useMemo(function () {
        if (!target) return null
        if (target.kind === 'global') return reminderSaved(store.reminder)
        if (target.kind === 'mode') {
          const mode = findMode(store, target.modeId)
          return mode && isObject(mode.reminder) ? mode.reminder : null
        }
        if (target.kind === 'project') {
          const entry = store.projects && store.projects[target.key]
          return entry && isObject(entry.reminder) ? entry.reminder : null
        }
        if (target.kind === 'session') {
          const entry = store.sessions && store.sessions[target.sessionId]
          return entry && isObject(entry.reminder) ? entry.reminder : null
        }
        return null
      }, [store, targetKey])

      const hasOverride = Boolean(target && (target.kind === 'global' || isObject(savedOverride)))
      const editable = hasOverride
      const resolution = useMemo(function () {
        return reminderResolutionFor(store, target, meta)
      }, [store, targetKey, meta])
      const effectiveConfig = resolution.config
      const baselineDraft = reminderDraftOf(effectiveConfig)
      const baselineKey = reminderDraftKey(baselineDraft)

      const [draft, setDraft] = useState(function () { return reminderDraftOf(effectiveConfig) })
      // 目标切换，或已保存的生效配置变化：重置草稿。
      useEffect(function () {
        setDraft(reminderDraftOf(effectiveConfig))
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [targetKey, baselineKey])

      const draftKey = reminderDraftKey(draft)
      const dirty = Boolean(editable) && draftKey !== baselineKey
      const parsed = parseReminderDraft(draft)
      const usesRules = isObject(draft.rules)
      const rulesDraft = reminderRulesDraftFrom(draft.rules, draft)

      const patch = function (field, value) {
        setDraft(function (prev) {
          const next = Object.assign({}, prev)
          next[field] = value
          if (isObject(prev.rules) && (field === 'every' || field === 'pressure')) {
            const rules = reminderClone(prev.rules)
            if (field === 'every') rules.every.every = value
            else rules.pressure.pressure = value
            next.rules = rules
          }
          return next
        })
      }
      const toggle = function (field) {
        setDraft(function (prev) {
          const next = Object.assign({}, prev)
          next[field] = !prev[field]
          if (isObject(prev.rules)) {
            const rules = reminderClone(prev.rules)
            if (field === 'onRepeat') rules.repeat.enabled = next[field]
            if (field === 'onError') rules.error.enabled = next[field]
            next.rules = rules
          }
          return next
        })
      }
      const edit = function (field) {
        return function (event) { patch(field, event && event.target ? event.target.value : '') }
      }
      const toggleExpanded = function (blockId) {
        setExpanded(function (prev) {
          const next = Object.assign({}, prev)
          next[blockId] = !next[blockId]
          return next
        })
      }
      /* 共用内容：改一处，六条规则一起跟着变。 */
      const withSharedContent = function (prev, content) {
        const next = Object.assign({}, prev, { content: content })
        if (isObject(prev.rules)) {
          const rules = reminderClone(prev.rules)
          for (const type of REMINDER_RULE_TYPES) rules[type].content = reminderContentOf(content)
          next.rules = rules
        }
        return next
      }
      const toggleContentBlock = function (blockId) {
        if (!editable) return
        setDraft(function (prev) {
          return withSharedContent(prev, { blocks: toggleIn(prev.content.blocks, blockId), clausesOn: prev.content.clausesOn.slice() })
        })
      }
      const toggleContentClause = function (clauseId) {
        if (!editable) return
        setDraft(function (prev) {
          return withSharedContent(prev, { blocks: prev.content.blocks.slice(), clausesOn: toggleIn(prev.content.clausesOn, clauseId) })
        })
      }
      const updateRules = function (mutate) {
        if (!editable) return
        setDraft(function (prev) {
          const base = reminderRulesDraftFrom(prev.rules, prev)
          const rules = mutate(base) || base
          return Object.assign({}, prev, {
            rules: rules,
            every: rules.every.every,
            pressure: rules.pressure.pressure,
            onRepeat: rules.repeat.enabled,
            onError: rules.error.enabled,
            content: reminderContentOf(rules.every.content),
          })
        })
      }
      const toggleRuleEnabled = function (type) {
        updateRules(function (rules) {
          rules[type].enabled = rules[type].enabled !== true
          return rules
        })
      }
      const editRuleField = function (type, field) {
        return function (event) {
          const value = event && event.target ? event.target.value : ''
          updateRules(function (rules) {
            rules[type][field] = value
            return rules
          })
        }
      }
      const toggleRuleCondition = function (condition) {
        updateRules(function (rules) {
          rules.mixed.conditions[condition] = rules.mixed.conditions[condition] !== true
          return rules
        })
      }
      const toggleRuleExpanded = function (type, blockId) {
        const key = type + ':' + blockId
        setRuleExpanded(function (prev) {
          const next = Object.assign({}, prev)
          next[key] = !next[key]
          return next
        })
      }
      const toggleRuleContentBlock = function (type, blockId) {
        updateRules(function (rules) {
          const content = rules[type].content
          rules[type].content = { blocks: toggleIn(content.blocks, blockId), clausesOn: content.clausesOn.slice() }
          return rules
        })
      }
      const toggleRuleContentClause = function (type, clauseId) {
        updateRules(function (rules) {
          const content = rules[type].content
          rules[type].content = { blocks: content.blocks.slice(), clausesOn: toggleIn(content.clausesOn, clauseId) }
          return rules
        })
      }
      const toggleRuleContentShown = function (type) {
        setRuleContentShown(function (prev) {
          const next = Object.assign({}, prev)
          next[type] = !prev[type]
          return next
        })
      }

      const discard = function () { setDraft(reminderDraftOf(effectiveConfig)) }
      const restoreDefaults = function () { setDraft(reminderDraftOf(REMINDER_DEFAULTS)) }
      const save = function () {
        if (!target) {
          notify('err', t(scopeKind === 'mode' ? 'reminder.modeNeeded' : scopeKind === 'project' ? 'reminder.projectNeeded' : 'reminder.sessionNeeded'))
          return
        }
        if (!parsed.ok) {
          const messages = []
          if (parsed.invalid.every) messages.push(t('reminder.everyInvalid'))
          if (parsed.invalid.pressure) messages.push(t('reminder.pressureInvalid'))
          if (parsed.invalid.rules) messages.push(t('reminder.ruleInvalid'))
          notify('err', messages.length ? messages.join(' ') : t('reminder.ruleInvalid'))
          return
        }
        const action = target.kind === 'global' ? 'setReminder' : 'saveReminderScope'
        const payload = target.kind === 'global' ? { input: parsed.value } : { target: target, input: parsed.value }
        run(action, payload, t(target.kind === 'global' ? 'reminder.saved' : 'reminder.scopeSaved'))
      }
      const customize = function () {
        if (!target || target.kind === 'global') return
        run('saveReminderScope', { target: target, input: reminderSaved(effectiveConfig) }, t('reminder.customized'))
      }
      const turnOffHere = function () {
        if (!target || target.kind === 'global') return
        run('saveReminderScope', { target: target, input: { enabled: false } }, t('reminder.offHereDone'))
      }
      const followUpper = function () {
        if (!target || target.kind === 'global') return
        run('saveReminderScope', { target: target, input: null }, t('reminder.followDone'))
      }

      const previewKey = parsed.ok ? JSON.stringify(parsed.value) : 'invalid'
      useEffect(function () {
        if (!active || !showPreview || !target || !parsed.ok) {
          previewSeq.current++
          setDigestLoading(false)
          setDigestError('')
          return undefined
        }
        const mine = ++previewSeq.current
        setDigestLoading(true)
        callAction(props.api, 'previewReminder', reminderPreviewBody(target, parsed.value, meta))
          .then(function (res) {
            if (previewSeq.current !== mine) return
            setDigest(res && typeof res === 'object' ? res : null)
            setDigestError('')
          })
          .catch(function (error) {
            if (previewSeq.current !== mine) return
            setDigest(null)
            setDigestError(messageOf(error))
          })
          .then(function () { if (previewSeq.current === mine) setDigestLoading(false) })
        return function () { previewSeq.current++ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.api, active, showPreview, targetKey, previewKey])

      const switchButton = function (field, labelKey) {
        return h(SwitchControl, {
          checked: draft[field] === true,
          label: t(labelKey),
          disabled: busy || !editable,
          onChange: function () { toggle(field) },
        })
      }
      const optionRow = function (field, labelKey, hintKey) {
        return h('div', { className: 'pc-reminder-option' },
          switchButton(field, labelKey),
          h('div', { className: 'pc-reminder-optiontext' },
            h('span', { className: 'pc-label' }, t(labelKey)),
            h('p', { className: 'pc-hint' }, t(hintKey))))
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

      const applyCustomCwd = function () {
        const raw = cwdInput.trim()
        if (!raw) return
        setProjectCwd(raw)
        setProjectKey(pathKey(raw))
        setProjectMode('custom')
      }

      const loadCustomCwd = function () {
        if (!cwdInput.trim()) {
          notify('err', t('reminder.projectNeeded'))
          return
        }
        applyCustomCwd()
      }

      let picker = null
      if (scopeKind === 'mode') {
        picker = h('div', { className: 'pc-row' },
          h('label', { className: 'pc-field pc-grow' },
            h('span', { className: 'pc-label' }, t('reminder.mode')),
            h('select', {
              className: 'pc-input',
              value: modeId,
              'aria-label': t('reminder.mode'),
              onChange: function (event) { setModeId(event.target.value) },
            },
            h('option', { value: '' }, t('reminder.chooseMode')),
            (store.modes || []).map(function (mode) {
              return h('option', { key: mode.id, value: mode.id }, mode.name)
            }))))
      } else if (scopeKind === 'project') {
        picker = h(ProjectPicker, {
          t: t,
          projects: projects,
          custom: projectMode === 'custom',
          value: projectKey,
          cwd: cwdInput,
          onSelect: onProjectSelect,
          onCwdChange: setCwdInput,
          onCwdEnter: applyCustomCwd,
          onLoadCwd: loadCustomCwd,
        })
      } else if (scopeKind === 'session') {
        picker = h(SessionPicker, { t: t, sessions: sessions, value: sessionId, onChange: setSessionId, truncated: meta.sessionsTruncated === true, total: meta.sessionsTotal, blank: meta.sessionsBlank || 0 })
      }

      const followBanner = target && target.kind !== 'global' && !hasOverride
        ? h('div', { className: 'pc-box warn pc-reminder-follow', role: 'status' }, t('reminder.following', { source: sourceLabel(t, resolution.source) }))
        : (target && target.kind !== 'global' && hasOverride
            ? h('div', { className: 'pc-box ok pc-reminder-own', role: 'status' }, t('reminder.overrideNote'))
            : null)

      const contentBlocks = Array.isArray(store.blocks) ? store.blocks : []
      const contentKeyOf = function (content) {
        return content.blocks.slice().sort().join(',') + '|' + content.clausesOn.slice().sort().join(',')
      }
      const sharedKey = contentKeyOf(draft.content)
      const splitRules = REMINDER_RULE_TYPES.filter(function (type) { return contentKeyOf(rulesDraft[type].content) !== sharedKey })
      const contentSection = h('section', { className: 'pc-section pc-reminder-content' },
        h('h3', { className: 'pc-h3' }, t('reminder.content')),
        h('p', { className: 'pc-hint' }, t('reminder.contentHint')),
        splitRules.length
          ? h('div', { className: 'pc-box warn', role: 'status' }, t('reminder.contentSplit', { n: splitRules.length }))
          : null,
        draft.content.blocks.length === 0 ? h('p', { className: 'pc-hint', role: 'status' }, t('reminder.contentEmpty')) : null,
        h('div', { className: 'pc-blocklist' },
          contentBlocks.map(function (block) {
            const included = draft.content.blocks.indexOf(block.id) !== -1
            const clauses = Array.isArray(block.clauses) ? block.clauses : []
            const open = expanded[block.id] === true
            const clauseList = open
              ? h(ClauseChecklist, {
                  t: t,
                  clauses: clauses,
                  clausesOn: draft.content.clausesOn,
                  included: included,
                  disabled: !editable,
                  onToggle: toggleContentClause,
                })
              : null
            return h('div', { key: block.id, className: 'pc-block' + (included ? '' : ' is-off') },
              h('div', { className: 'pc-blockhead' },
                h('label', { className: 'pc-check pc-grow' },
                  h('input', {
                    type: 'checkbox',
                    checked: included,
                    disabled: !editable,
                    'aria-label': t('reminder.contentBlock', { title: block.title }),
                    onChange: function () { toggleContentBlock(block.id) },
                  }),
                  h('span', { className: 'pc-blocktitle' }, block.title)),
                h('button', {
                  type: 'button',
                  className: 'pc-btn small ghost',
                  'aria-expanded': open ? 'true' : 'false',
                  onClick: function () { toggleExpanded(block.id) },
                }, open ? t('compose.collapse', { n: clauses.length }) : t('compose.expand', { n: clauses.length }))),
              clauseList)
          })))

      const ruleContentPicker = function (type, title) {
        const content = rulesDraft[type].content
        return h('div', { className: 'pc-rulecontent' },
          h('span', { className: 'pc-label' }, t('reminder.ruleContent', { rule: title })),
          h('p', { className: 'pc-hint' }, t('reminder.ruleContentHint')),
          content.blocks.length === 0 ? h('p', { className: 'pc-hint', role: 'status' }, t('reminder.ruleContentEmpty')) : null,
          h('div', { className: 'pc-blocklist' },
            contentBlocks.map(function (block) {
              const included = content.blocks.indexOf(block.id) !== -1
              const clauses = Array.isArray(block.clauses) ? block.clauses : []
              const openKey = type + ':' + block.id
              const open = ruleExpanded[openKey] === true
              const clauseList = open
                ? h(ClauseChecklist, {
                    t: t,
                    clauses: clauses,
                    clausesOn: content.clausesOn,
                    included: included,
                    disabled: !editable || busy,
                    clauseLabel: function (clause) {
                      return t('reminder.ruleClause', { rule: title, clause: clause.text })
                    },
                    onToggle: function (clauseId) { toggleRuleContentClause(type, clauseId) },
                  })
                : null
              return h('div', { key: block.id, className: 'pc-block' + (included ? '' : ' is-off') },
                h('div', { className: 'pc-blockhead' },
                  h('label', { className: 'pc-check pc-grow' },
                    h('input', {
                      type: 'checkbox',
                      checked: included,
                      disabled: !editable || busy,
                      'aria-label': t('reminder.ruleContentBlock', { rule: title, title: block.title }),
                      onChange: function () { toggleRuleContentBlock(type, block.id) },
                    }),
                    h('span', { className: 'pc-blocktitle' }, block.title)),
                  h('button', {
                    type: 'button',
                    className: 'pc-btn small ghost',
                    'aria-expanded': open ? 'true' : 'false',
                    onClick: function () { toggleRuleExpanded(type, block.id) },
                  }, open ? t('compose.collapse', { n: clauses.length }) : t('compose.expand', { n: clauses.length }))),
                clauseList)
            })))
      }

      const ruleInlineNumber = function (type, field, labelKey, opts, invalidFlag) {
        return h('label', { className: 'pc-inlinefield' },
          h('span', { className: 'pc-label' }, t(labelKey)),
          h('input', {
            type: 'number', className: 'pc-input pc-input-num', inputMode: 'numeric', min: opts.min, max: opts.max, step: 1,
            value: rulesDraft[type][field],
            'aria-label': t(labelKey),
            'aria-invalid': invalidFlag ? 'true' : undefined,
            disabled: busy || !editable,
            onChange: editRuleField(type, field),
          }))
      }

      const ruleContentSummary = function (type) {
        const content = rulesDraft[type].content
        const titles = contentBlocks
          .filter(function (block) { return content.blocks.indexOf(block.id) !== -1 })
          .map(function (block) { return block.title })
        return titles.length ? titles.join('、') : t('reminder.ruleContentNone')
      }

      /* 一条规则一行：开关、阈值、内容摘要全在同一行，不再需要进入子页。 */
      const ruleRow = function (type) {
        const title = t('reminder.rule.' + type)
        const rule = rulesDraft[type]
        const on = rule.enabled === true
        const contentOpen = ruleContentShown[type] === true
        let params = null
        if (type === 'every') {
          params = ruleInlineNumber('every', 'every', 'reminder.ruleEveryCount', { min: REMINDER_EVERY.min, max: REMINDER_EVERY.max }, parsed.invalid.every)
        } else if (type === 'pressure') {
          params = ruleInlineNumber('pressure', 'pressure', 'reminder.rulePressureValue', { min: REMINDER_PRESSURE.min, max: REMINDER_PRESSURE.max }, parsed.invalid.pressure)
        } else if (type === 'loops') {
          params = ruleInlineNumber('loops', 'rounds', 'reminder.ruleLoopsRounds', { min: REMINDER_ROUNDS.min, max: REMINDER_ROUNDS.max }, parsed.invalid.rules)
        } else if (type === 'mixed') {
          const conditions = rule.conditions || {}
          params = h(React.Fragment, null,
            h('div', { className: 'pc-ruleconds' },
              REMINDER_RULE_CONDITIONS.map(function (condition) {
                const condLabel = t('reminder.rule.cond.' + condition)
                return h('label', { key: condition, className: 'pc-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: conditions[condition] === true,
                    disabled: busy || !editable,
                    'aria-label': t('reminder.ruleCond', { cond: condLabel }),
                    onChange: function () { toggleRuleCondition(condition) },
                  }),
                  h('span', { className: 'pc-label' }, condLabel))
              })),
            h('div', { className: 'pc-ruleparams' },
              ruleInlineNumber('mixed', 'every', 'reminder.ruleMixedEvery', { min: REMINDER_EVERY.min, max: REMINDER_EVERY.max }, parsed.invalid.rules || parsed.invalid.every),
              ruleInlineNumber('mixed', 'pressure', 'reminder.ruleMixedPressure', { min: REMINDER_PRESSURE.min, max: REMINDER_PRESSURE.max }, parsed.invalid.rules || parsed.invalid.pressure),
              ruleInlineNumber('mixed', 'rounds', 'reminder.ruleMixedRounds', { min: REMINDER_ROUNDS.min, max: REMINDER_ROUNDS.max }, parsed.invalid.rules)))
        }
        return h('div', { key: type, className: 'pc-ruleitem' + (on ? ' on' : ' is-off') },
          h('div', { className: 'pc-rulerow' },
            h(SwitchControl, {
              checked: on,
              label: t('reminder.ruleToggle', { rule: title }),
              disabled: busy || !editable,
              onChange: function () { toggleRuleEnabled(type) },
            }),
            h('div', { className: 'pc-ruletext' },
              h('span', { className: 'pc-label' }, title),
              h('p', { className: 'pc-hint' }, t('reminder.rule.' + type + 'Hint'))),
            h('div', { className: 'pc-ruleparams' }, params),
            h('button', {
              type: 'button',
              className: 'pc-btn small ghost pc-rulecontentbtn',
              'aria-expanded': contentOpen ? 'true' : 'false',
              onClick: function () { toggleRuleContentShown(type) },
            }, t(contentOpen ? 'reminder.ruleContentHide' : 'reminder.ruleContentShow', { content: ruleContentSummary(type) }))),
          contentOpen ? ruleContentPicker(type, title) : null)
      }

      const rulesSection = h('section', { className: 'pc-section pc-reminder-rules' + (draft.enabled ? '' : ' is-off') },
        h('h3', { className: 'pc-h3' }, t('reminder.rules')),
        h('p', { className: 'pc-hint' }, t('reminder.rulesHint')),
        h('div', { className: 'pc-rulelist' }, REMINDER_RULE_TYPES.map(ruleRow)))

      /* 一眼看出「设置好了没」：当前这一层到底会不会回铃、靠哪几条规则。 */
      const activeRules = REMINDER_RULE_TYPES.filter(function (type) { return rulesDraft[type].enabled === true })
      const statusText = !draft.enabled
        ? t('reminder.statusOff')
        : activeRules.length === 0
          ? t('reminder.statusNoRule')
          : draft.content.blocks.length === 0
            ? t('reminder.statusNoContent')
            : t('reminder.statusOn', { rules: activeRules.map(function (type) { return t('reminder.rule.' + type) }).join('、') })
      const statusKind = draft.enabled && activeRules.length > 0 && draft.content.blocks.length > 0 ? 'ok' : 'warn'
      const statusBar = target
        ? h('div', { className: 'pc-box ' + statusKind + ' pc-reminder-status', role: 'status' },
            h('span', { className: 'pc-noticetext' }, statusText),
            h('span', { className: 'pc-state ' + (dirty ? 'dirty' : 'clean') }, dirty ? t('reminder.unsaved') : t('reminder.clean')))
        : null

      const settings = h('section', { className: 'pc-section pc-reminder-settings' },
        h('div', { className: 'pc-reminder-master' },
          switchButton('enabled', 'reminder.enabled'),
          h('div', { className: 'pc-reminder-mastertext' },
            h('span', { className: 'pc-label' }, t('reminder.enabled')),
            h('p', { className: 'pc-hint' }, t('reminder.enabledHint')))),
        h('div', { className: 'pc-reminder-options' },
          optionRow('softHint', 'reminder.softHint', 'reminder.softHintHint')))

      const actions = !target
        ? null
        : h('div', { className: 'pc-actions' },
            h('button', {
              type: 'button',
              className: 'pc-btn primary',
              disabled: busy || !editable || !dirty,
              onClick: save,
            }, t(target.kind === 'global' ? 'reminder.save' : 'reminder.saveScope')),
            h('button', { type: 'button', className: 'pc-btn', disabled: busy || !editable || !dirty, onClick: discard }, t('reminder.discard')),
            target.kind === 'global'
              ? h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: restoreDefaults }, t('reminder.defaults'))
              : null,
            target.kind !== 'global' && !hasOverride
              ? h('button', { type: 'button', className: 'pc-btn', disabled: busy, onClick: customize }, t('reminder.customize'))
              : null,
            target.kind !== 'global'
              ? h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: turnOffHere }, t('reminder.offHere'))
              : null,
            target.kind !== 'global' && hasOverride
              ? h('button', { type: 'button', className: 'pc-btn ghost', disabled: busy, onClick: followUpper }, t('reminder.follow'))
              : null)

      const previewItems = []
      if (draft.enabled) {
        if (usesRules) {
          previewItems.push(rulesDraft.every.enabled === true
            ? (parsed.invalid.every ? t('reminder.previewInvalid') : t('reminder.previewEvery', { every: parsed.value.every }))
            : t('reminder.previewEveryOff'))
          previewItems.push(rulesDraft.pressure.enabled === true
            ? (parsed.invalid.pressure ? t('reminder.previewInvalid') : t('reminder.previewPressure', { pressure: Math.round(parsed.value.pressure * 100) }))
            : t('reminder.previewPressureOff'))
          previewItems.push(rulesDraft.loops.enabled === true
            ? t('reminder.previewLoopsOn', { rounds: parsed.value.rules ? parsed.value.rules.loops.rounds : rulesDraft.loops.rounds })
            : t('reminder.previewLoopsOff'))
          previewItems.push(t(rulesDraft.repeat.enabled === true ? 'reminder.previewRepeatOn' : 'reminder.previewRepeatOff'))
          previewItems.push(t(rulesDraft.error.enabled === true ? 'reminder.previewErrorOn' : 'reminder.previewErrorOff'))
          previewItems.push(t(rulesDraft.mixed.enabled === true ? 'reminder.previewMixedOn' : 'reminder.previewMixedOff'))
        } else {
          if (!parsed.invalid.every) previewItems.push(t('reminder.previewEvery', { every: parsed.value.every }))
          if (!parsed.invalid.pressure) previewItems.push(t('reminder.previewPressure', { pressure: Math.round(parsed.value.pressure * 100) }))
          previewItems.push(t(draft.onRepeat ? 'reminder.previewRepeatOn' : 'reminder.previewRepeatOff'))
          previewItems.push(t(draft.onError ? 'reminder.previewErrorOn' : 'reminder.previewErrorOff'))
        }
        const softHintKey = !draft.softHint ? 'reminder.previewSoftHintOff' : (store && store.soft === true ? 'reminder.previewSoftHintOnActive' : 'reminder.previewSoftHintOnIdle')
        previewItems.push(t(softHintKey))
      }

      const preview = h('section', { className: 'pc-section pc-reminder-preview' },
        h('h3', { className: 'pc-h3' }, t('reminder.preview')),
        h('p', { className: 'pc-hint' }, t('reminder.previewHint')),
        draft.enabled
          ? h('ul', { className: 'pc-reminder-lines' }, previewItems.map(function (line, index) { return h('li', { key: String(index) }, line) }))
          : h('p', { className: 'pc-hint' }, t('reminder.previewOff')),
        parsed.ok ? null : h('p', { className: 'pc-hint pc-field-error', role: 'alert' }, t('reminder.previewInvalid')),
        h('p', { className: 'pc-hint' }, t('reminder.previewNote')))

      const digestLayers = digest && Array.isArray(digest.layers) ? digest.layers : []
      const digestSection = h('section', { className: 'pc-section pc-reminder-digest' },
        h('h3', { className: 'pc-h3' }, t('reminder.digestPreview')),
        h('p', { className: 'pc-hint' }, t('reminder.digestPreviewHint')),
        digestLoading ? h('p', { className: 'pc-hint', role: 'status' }, t('reminder.digestLoading')) : null,
        digestError ? h('div', { className: 'pc-box err', role: 'alert' }, t('reminder.digestError') + digestError) : null,
        target && parsed.ok && digest && !digestLoading && !digestError
          ? h(React.Fragment, null,
              h('div', { className: 'pc-reminder-source' },
                h('span', { className: 'pc-label' }, t('preview.source') + '：'),
                h('span', { className: 'pc-value' }, sourceLabel(t, digest.source))),
              h('div', { className: 'pc-reminder-layers' },
                h('span', { className: 'pc-label' }, t('reminder.layers')),
                h('div', { className: 'pc-blocklist' },
                  digestLayers.map(function (layer, index) {
                    const fields = Array.isArray(layer.fields) ? layer.fields : []
                    const fieldText = fields.map(function (field) { return reminderFieldLabel(t, field) }).join(', ')
                    return h('div', { key: layer.kind + ':' + index, className: 'pc-layer' },
                      h('span', { className: 'pc-badge ' + (layer.kind === digest.source ? 'on' : '') }, layer.label),
                      h('span', { className: 'pc-hint inline' }, t('reminder.layerFields', { fields: fieldText })))
                  }))),
              digest.enabled ? null : h('p', { className: 'pc-hint', role: 'status' }, t('reminder.digestOff')),
              usesRules
                ? h('div', { className: 'pc-rulepreviews' },
                    REMINDER_RULE_TYPES.map(function (type) {
                      const title = t('reminder.rule.' + type)
                      const rulePreview = digest.rulePreviews && isObject(digest.rulePreviews[type]) ? digest.rulePreviews[type] : null
                      const message = rulePreview && rulePreview.message ? rulePreview.message : ''
                      return h('div', { key: type, className: 'pc-rulepreview' },
                        h('span', { className: 'pc-label' }, t('reminder.rulePreview', { rule: title })),
                        message
                          ? h('pre', { className: 'pc-prompt pc-reminder-message' }, message)
                          : h('p', { className: 'pc-hint' }, t('reminder.rulePreviewEmpty')),
                        rulePreview && rulePreview.truncated ? h('p', { className: 'pc-hint' }, t('reminder.digestTruncated')) : null)
                    }))
                : h(React.Fragment, null,
                    digest.message
                      ? h('pre', { className: 'pc-prompt pc-reminder-message' }, digest.message)
                      : h('p', { className: 'pc-hint' }, t('reminder.digestEmpty')),
                    digest.message ? h('p', { className: 'pc-hint' }, t('reminder.digestChars', { n: digest.chars || 0 })) : null,
                    digest.truncated ? h('div', { className: 'pc-box warn', role: 'alert' }, t('reminder.digestTruncated')) : null))
          : null)

      const previewSection = h('section', { className: 'pc-section pc-reminder-previewwrap' },
        h('button', {
          type: 'button',
          className: 'pc-btn ghost',
          'aria-expanded': showPreview ? 'true' : 'false',
          onClick: function () { setShowPreview(!showPreview) },
        }, t(showPreview ? 'reminder.hidePreview' : 'reminder.showPreview')),
        showPreview ? h(React.Fragment, null, preview, digestSection) : null)

      /* 顶部：四层范围切换；下方：这一层的详细设置。 */
      const scopeTabs = h(ItemTabs, {
        label: t('reminder.scope'),
        value: scopeKind,
        panelId: 'pc-reminder-panel',
        items: ['global', 'mode', 'project', 'session'].map(function (kind) {
          return { key: kind, label: t('scope.' + kind) }
        }),
        onChange: setScopeKind,
      })

      return h('div', { className: 'pc-reminder' },
        h('p', { className: 'pc-hint' }, t('reminder.intro')),
        scopeTabs,
        h('div', { className: 'pc-scopedetail', id: 'pc-reminder-panel', role: 'tabpanel', 'aria-label': t('reminder.scope') },
            h('section', { className: 'pc-section pc-reminder-scope' },
              h('h3', { className: 'pc-h3' }, t('scope.' + scopeKind)),
              h('p', { className: 'pc-hint' }, t('reminder.scopeItem.' + scopeKind)),
              h('p', { className: 'pc-hint' }, t('reminder.scopeHint')),
              picker,
              followBanner,
              statusBar),
            target
              ? h(React.Fragment, null, settings, rulesSection, contentSection, actions, previewSection)
              : h('section', { className: 'pc-section' },
                  h('p', { className: 'pc-hint' }, t(scopeKind === 'mode' ? 'reminder.modeNeeded' : scopeKind === 'project' ? 'reminder.projectNeeded' : 'reminder.sessionNeeded')))))
    }

    // ── 样式（全部走主题令牌，深浅色自动跟随）──────────────────────────────────

    const CSS = `
.pc-root{
  --pc-text:var(--dsw-alias-label-primary);
  --pc-muted:var(--dsw-alias-label-secondary);
  --pc-subtle:var(--dsw-alias-label-tertiary);
  --pc-border:var(--dsw-alias-border-l2);
  --pc-accent:var(--dsw-alias-state-business-primary,#3b82f6);
  --pc-code-font:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  display:flex;
  flex-direction:column;
  gap:16px;
  padding:4px 0 20px;
  color:var(--pc-text);
  font-size:14px;
  line-height:1.65;
}
.pc-root *,.pc-root *::before,.pc-root *::after{box-sizing:border-box}
.pc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.pc-headtext{display:flex;flex-direction:column;gap:6px;min-width:0;max-width:82ch}
.pc-title{margin:0;font-size:22px;line-height:1.3;font-weight:740;letter-spacing:-.35px;color:var(--pc-text)}
.pc-sub{margin:0;font-size:13px;line-height:1.75;color:var(--pc-muted);max-width:78ch}
.pc-headside{display:flex;align-items:center;gap:10px}
.pc-busy{font-size:12px;color:var(--pc-muted)}
.pc-empty{padding:32px 20px;text-align:center;color:var(--pc-muted);font-size:13px;border:1px dashed var(--pc-border);border-radius:12px}
.pc-box{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;border-radius:10px;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.pc-box.ok{border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f8f5b) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f8f5b) 8%,transparent);color:var(--dsw-alias-state-success-primary,#2f8f5b)}
.pc-box.err{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 8%,transparent);color:var(--dsw-alias-state-error-primary,#c0392b)}
.pc-box.warn{border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#a06a1f) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#a06a1f) 9%,transparent);color:var(--dsw-alias-state-warning-primary,#a06a1f)}
.pc-noticetext{flex:1;min-width:0}
.pc-tier{display:inline-flex;padding:2px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 55%,transparent);border:1px solid var(--dsw-alias-border-l1);gap:2px}
.pc-apptabs{align-self:flex-start;max-width:100%}
.pc-tabrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.pc-panel{padding-top:8px}
.pc-compose,.pc-preview,.pc-presets{display:flex;flex-direction:column;gap:16px}
.pc-row{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.pc-row-wrap{flex-wrap:wrap}
.pc-row+.pc-row{margin-top:0}
.pc-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.pc-grow{flex:1;min-width:180px}
.pc-label{font-size:13px;font-weight:640;line-height:1.5;color:var(--pc-text)}
.pc-tier{display:inline-flex;padding:2px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 55%,transparent);border:1px solid var(--dsw-alias-border-l1);gap:2px}
.pc-seg{appearance:none;min-height:32px;border:0;background:transparent;padding:6px 14px;border-radius:7px;font-size:12.5px;font-weight:620;color:var(--pc-muted);cursor:pointer}
.pc-seg.on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 0 0 1px var(--pc-border),0 1px 2px rgba(0,0,0,.12)}
.pc-seg.drop{border:1px dashed var(--dsw-alias-state-business-primary,#3b82f6);color:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-btn:focus-visible,.pc-seg:focus-visible,.pc-input:focus-visible,.pc-textarea:focus-visible,.pc-switch:focus-visible,.pc-file:focus-visible,.pc-clause-del:focus-visible,.pc-clause-grip:focus-visible{outline:2px solid var(--pc-accent);outline-offset:2px;box-shadow:0 0 0 4px color-mix(in srgb,var(--pc-accent) 14%,transparent)}
.pc-input,.pc-textarea,.pc-prompt,.pc-code{font-family:inherit}
.pc-input,.pc-textarea{width:100%;border-radius:8px;font-size:13px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.06));color:var(--pc-text);padding:0 12px;transition:border-color .15s,box-shadow .15s}
.pc-input{height:38px}
.pc-input:hover:not(:disabled),.pc-textarea:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
.pc-input:disabled,.pc-textarea:disabled{opacity:.65;cursor:not-allowed}
.pc-textarea{padding:10px 12px;resize:vertical;line-height:1.75;min-height:64px;display:block}
.pc-inline{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pc-hint{margin:0;font-size:12.5px;line-height:1.75;color:var(--pc-muted);overflow-wrap:anywhere}
.pc-hint.inline{display:inline}
.pc-merges{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.pc-check{display:inline-flex;align-items:center;gap:8px;min-height:26px;font-size:13px;line-height:1.6;color:var(--pc-text);cursor:pointer;min-width:0}
.pc-check input{flex:none;margin:0;width:16px;height:16px;accent-color:var(--pc-accent)}
.pc-section{display:flex;flex-direction:column;gap:10px;padding:16px;border-radius:12px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-stack{display:flex;flex-direction:column;gap:14px}
.pc-tierscroll{display:flex;max-width:100%;overflow-x:auto;scrollbar-width:thin}
.pc-tierscroll>.pc-seg{flex:none;white-space:nowrap}
.pc-h3{margin:0;font-size:14px;line-height:1.5;font-weight:680;color:var(--pc-text)}
.pc-blocklist,.pc-clause-list{display:flex;flex-direction:column;gap:6px}
.pc-block{padding:10px 12px;border-radius:10px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08))}
.pc-block.is-off,.pc-clause.is-off{opacity:.68}
.pc-blockhead{display:flex;align-items:center;gap:10px;min-height:32px}
.pc-blocktitle{font-size:13px;font-weight:640;line-height:1.6;color:var(--pc-text);min-width:0;overflow-wrap:anywhere}
.pc-blockrow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:9px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08))}
.pc-badge{flex:none;display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:640;line-height:1.55;border:1px solid var(--pc-border);color:var(--pc-muted);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3,#888) 60%,transparent)}
.pc-badge.on{color:var(--dsw-alias-state-business-primary,#3b82f6);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 9%,transparent)}
.pc-badge.off{color:var(--dsw-alias-label-tertiary)}
.pc-clauses{display:flex;flex-direction:column;gap:6px;margin-top:10px;padding-top:10px;border-top:1px dashed var(--pc-border)}
.pc-clause{display:flex;align-items:flex-start;gap:9px;padding:7px 8px;border-radius:8px;font-size:13px;line-height:1.75;color:var(--pc-muted)}
.pc-clause:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.07))}
.pc-clause input{flex:none;margin-top:4px;width:16px;height:16px;accent-color:var(--pc-accent)}
.pc-clausetext{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.pc-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:2px}
.pc-btn{appearance:none;min-height:34px;padding:0 15px;border-radius:8px;font-size:13px;font-weight:640;line-height:1.4;cursor:pointer;white-space:nowrap;border:1px solid var(--pc-border);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#888) 80%,transparent);color:var(--pc-text);transition:background .15s,border-color .15s,box-shadow .15s}
.pc-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.16));border-color:var(--dsw-alias-border-l2)}
.pc-btn.primary{border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-btn.primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 86%,#fff)}
.pc-btn.danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 45%,transparent);color:var(--dsw-alias-state-error-primary,#c0392b);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 8%,transparent)}
.pc-btn.ghost{background:transparent}
.pc-btn.small{min-height:30px;padding:0 10px;font-size:12px;border-radius:7px}
.pc-btn:disabled{opacity:.5;cursor:not-allowed}
.pc-state{font-size:12.5px;margin-left:auto}
.pc-state.dirty{color:var(--dsw-alias-state-warning-primary,#a06a1f)}
.pc-state.clean{color:var(--dsw-alias-label-tertiary)}
.pc-orphans{margin-top:2px}
.pc-orphanlist{display:flex;flex-direction:column;gap:6px}
.pc-orphanrow{display:flex;align-items:center;justify-content:space-between;gap:10px}
.pc-code{font-family:var(--pc-code-font);font-size:12px;line-height:1.65;color:var(--pc-muted);overflow-wrap:anywhere}
.pc-editor{display:flex;flex-direction:column;gap:10px;min-width:0}
.pc-clause-edit{position:relative;display:flex;flex-direction:column;gap:8px;padding:8px 10px 8px 34px;border-radius:10px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08))}
.pc-clause-edit .pc-textarea{resize:none;overflow:hidden;min-height:56px;padding:8px 10px;line-height:1.7;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-clause-edit.is-dragging{opacity:.55}
.pc-clause-edit.is-drophere{border-color:var(--dsw-alias-state-business-primary,#3b82f6);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary,#3b82f6)}
.pc-clause-rail{position:absolute;left:8px;top:8px;display:flex;flex-direction:column;align-items:center;gap:2px}
.pc-clause-grip{width:16px;height:18px;line-height:18px;text-align:center;font-size:13px;color:var(--pc-subtle);cursor:grab;user-select:none}
.pc-clause-grip:active{cursor:grabbing}
.pc-clause-del{width:18px;height:18px;padding:0;display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1;cursor:pointer;border-radius:50%;border:1px solid color-mix(in srgb,var(--pc-muted) 45%,transparent);background:transparent;color:var(--pc-muted)}
.pc-clause-del:hover{color:var(--dsw-alias-state-error-primary,#c0392b);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 60%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 10%,transparent)}
.pc-clause-edit.is-off .pc-textarea{opacity:.6}
.pc-h3 .pc-badge{margin-left:6px;vertical-align:middle}
.pc-presetlist{display:flex;flex-direction:column;gap:8px}
.pc-presetrow{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:14px 16px;border-radius:12px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-presetinfo{flex:1;min-width:200px;display:flex;flex-direction:column;gap:2px}
.pc-presetname{font-size:13px;font-weight:640;color:var(--dsw-alias-label-primary)}
.pc-presetmode{width:min(320px,100%)}
.pc-preview-controls{display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:12px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}
.pc-softrow{align-items:center;gap:8px}
.pc-switch{appearance:none;flex:none;width:40px;height:22px;margin:4px 0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3,#888) 70%,transparent);position:relative;cursor:pointer;padding:0;transition:background .15s,border-color .15s}
.pc-switch::before{content:"";position:absolute;inset:-6px -4px}
.pc-switchdot{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.35),0 0 0 1px rgba(0,0,0,.08);transition:left .15s}
.pc-switch.on{background:var(--dsw-alias-state-business-primary,#3b82f6);border-color:transparent}
.pc-switch.on .pc-switchdot{left:20px}
.pc-switch:disabled{opacity:.5;cursor:not-allowed}
.pc-result{display:flex;flex-direction:column;gap:10px}
.pc-value{margin:0;font-size:12.5px;font-weight:620;color:var(--dsw-alias-label-primary)}
.pc-layer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05));border:1px solid var(--dsw-alias-border-l1)}
.pc-mergedrow{justify-content:flex-start}
.pc-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;margin:0}
.pc-stat{padding:8px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05));border:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:2px}
.pc-stat dt{font-size:12px;color:var(--pc-muted)}
.pc-stat dd{margin:0;font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--pc-text)}
.pc-prompt{margin:0;padding:14px 16px;border-radius:10px;border:1px solid var(--pc-border);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08));font-family:var(--pc-code-font);font-size:12.5px;line-height:1.8;tab-size:2;white-space:pre-wrap;overflow-wrap:anywhere;max-height:56vh;overflow:auto;color:var(--pc-text)}
.pc-exporthead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pc-file{font-family:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);max-width:100%}
.pc-input::placeholder,.pc-textarea::placeholder{color:var(--pc-subtle);opacity:1}
.pc-import{display:flex;flex-direction:column;gap:8px}
.pc-importtext{min-height:160px;max-height:52vh;padding:12px 14px;font-family:var(--pc-code-font);font-size:12.5px;line-height:1.8;tab-size:2}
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
.pc-reminder-lines{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:6px;font-size:13px;line-height:1.75;color:var(--pc-text)}
.pc-field-error{color:var(--dsw-alias-state-error-primary,#c0392b)}
.pc-empty-layer{flex-wrap:wrap}
.pc-reminder-content .pc-blockhead{flex-wrap:wrap}
.pc-reminder-follow,.pc-reminder-own{align-items:flex-start;flex-direction:column;gap:0}
.pc-reminder-source,.pc-reminder-layers{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pc-reminder-digest .pc-prompt{max-height:32vh}
.pc-rulelist{display:flex;flex-direction:column;gap:8px}
.pc-ruleitem{display:flex;flex-direction:column;gap:8px;padding:9px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#888) 25%,transparent)}
.pc-ruleitem.on{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 8%,transparent)}
.pc-ruleitem.is-off .pc-ruletext,.pc-ruleitem.is-off .pc-ruleparams{opacity:.6}
.pc-rulerow{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.pc-rulerow .pc-switch{flex:none}
.pc-ruletext{display:flex;flex-direction:column;gap:2px;min-width:150px;flex:1 1 170px}
.pc-ruleparams{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pc-inlinefield{display:inline-flex;align-items:center;gap:6px}
.pc-input-num{width:84px;min-width:84px}
.pc-rulecontentbtn{flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-ruleconds{display:flex;align-items:center;gap:12px;flex-wrap:wrap;flex-basis:100%}
.pc-rulecontent{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1)}
.pc-rulecontent .pc-blockhead{flex-wrap:wrap}
.pc-reminder-rules.is-off .pc-rulelist{opacity:.72}
.pc-reminder-status{align-items:center;gap:10px}
.pc-reminder{container-type:inline-size}
.pc-scopedetail{min-width:0;display:flex;flex-direction:column;gap:16px}
.pc-reminder-previewwrap{display:flex;flex-direction:column;gap:12px;align-items:flex-start}
.pc-reminder-previewwrap>.pc-section{width:100%}
.pc-sessiontree{display:flex;flex-direction:column;gap:6px}
.pc-tree{display:flex;flex-direction:column;gap:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:4px;max-height:36vh;overflow:auto}
.pc-treegroup{display:flex;flex-direction:column;gap:2px}
.pc-treenode,.pc-treeleaf{appearance:none;display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:7px}
.pc-treenode{min-height:32px;padding:5px 8px;font-weight:600}
.pc-treeleaf{min-height:30px;padding:4px 8px 4px 26px}
.pc-treenode:hover,.pc-treeleaf:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.pc-treenode:focus-visible,.pc-treeleaf:focus-visible{outline:2px solid var(--pc-accent);outline-offset:1px}
.pc-treecaret{flex:none;width:12px;color:var(--pc-muted);font-size:11px}
.pc-treefolder{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-treecount{flex:none;color:var(--pc-subtle);font-size:12px;font-weight:500}
.pc-treechildren{display:flex;flex-direction:column;gap:1px}
.pc-treeleaf.on{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 14%,transparent)}
.pc-treeleaftext{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-treeleafmeta{flex:none;color:var(--pc-subtle);font-size:12px}
.pc-rulepreviews{display:flex;flex-direction:column;gap:10px}
.pc-rulepreview{display:flex;flex-direction:column;gap:4px}
.pc-ignored{padding-top:4px}

/* 窄屏：优先保证字段、长路径与主要操作不被挤压。 */
@media (max-width:640px){
  .pc-root{gap:14px;font-size:13.5px}
  .pc-headside{width:100%;justify-content:flex-end}
  .pc-busy{margin-right:auto}
  .pc-row{align-items:stretch}
  .pc-row>.pc-field,.pc-row>.pc-grow{flex:1 1 100%}
  .pc-row>.pc-inline{width:100%}
  .pc-tier{display:flex;width:100%;overflow-x:auto}
  .pc-seg{flex:1 0 auto}
  .pc-section,.pc-preview-controls{padding:13px}
  .pc-blockhead{align-items:flex-start;flex-wrap:wrap}
  .pc-blockhead .pc-check{flex:1 1 180px}
  .pc-actions .pc-state{flex-basis:100%;margin-left:0}
  .pc-presetinfo{min-width:0;flex-basis:100%}
  .pc-presetmode{width:100%}
  .pc-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .pc-softrow .pc-hint{flex-basis:100%}
  .pc-prompt{max-height:60vh;padding:12px}
  .pc-file{width:100%}
}
@media (prefers-reduced-motion:reduce){
  .pc-root *,.pc-root *::before,.pc-root *::after{scroll-behavior:auto!important;transition:none!important}
}
`

    // ── 接进 shell ────────────────────────────────────────────────────────────

    const inject = ['slots', 'locale', 'remote']

    async function apply(ctx) {
      await ctx.remote.$mount(remoteContribution)
      const api = ctx.get('remote:' + REMOTE_NAMESPACE)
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
          return h(PersonaComposerBoundary, { t: t }, h(LocaleBoundary, { locale: locale, t: t, api: api }))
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
        unwrapRemote: unwrapRemote,
        remoteContribution: remoteContribution,
        previewQuery: previewQuery,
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
        reminderContentOf: reminderContentOf,
        reminderDraftKey: reminderDraftKey,
        reminderResolutionFor: reminderResolutionFor,
        reminderPreviewBody: reminderPreviewBody,
        isEmptyScopeValue: isEmptyScopeValue,
        sessionOptionLabel: sessionOptionLabel,
        sessionShortId: sessionShortId,
        sessionTimeLabel: sessionTimeLabel,
        ReminderTab: ReminderTab,
        ItemTabs: ItemTabs,
        ImportMarkdown: ImportMarkdown,
        BlocksEditor: BlocksEditor,
        ModesTab: ModesTab,
        PresetsTab: PresetsTab,
        PreviewTab: PreviewTab,
        App: App,
      },
    }
    return module.exports
  },
})
