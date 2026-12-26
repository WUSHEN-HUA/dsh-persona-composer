# 人格编排器（dsh-persona-composer）

把人格拆成可复用的板块和可单独启停的条例，按全局、项目、会话三层编排注入内容，在真正发送给模型前组合出最终的系统提示词；长任务途中还可按工具调用间隔、上下文压力、重复调用或报错追加一条简短的执守回铃。

## 功能

- **动态注入**：宿主侧注册系统提示词上下文 `persona-composer:persona`（order 260，`interpolate: false`，`required: true`）。每次组装提示词时，按当前会话、工作目录和 Agent 预设重新计算文本；配置不变文本就不变，DSH 只在文本真正变化时追加新的运行时上下文消息。`required: true` 让它在关闭了可选运行时上下文的预设（如内置 `chat` 预设的 `includeRuntimeContext: false`）里依然生效。
- **4 种内置注入模式**：工作模式（Soul、身份、个性、用户、守则）、简易模式（Soul、身份、个性、用户）、角色扮演模式（Soul、身份、个性、用户、守则、约定）、自定义模式（空白底稿）。模式可改名、改说明、调整包含的板块与顺序；内置模式可用「恢复默认板块」还原板块成员，自定义模式可新建、删除。
- **板块与条例**：内置 6 个板块——Soul（我是谁：底色、身份与存在方式）、身份（与用户的关系、相处位置）、个性（说话口吻、反应方式、情绪表达）、用户（如何称呼、看待与对待用户）、守则（边界、底线，以及遇到情况时怎么做）、约定（重要但非硬性的长期约定）。另可新建自定义板块；每个板块下是若干条独立条例。
- **每条条例独立启用**：条例自带的「模板启用」开关（`enabled`）停用后在哪里都不注入；作用域层再提供第二道闸 `clausesOff`，只在该层关掉某条条例，不改模板。
- **三层作用域**：全局层、项目层（按工作目录匹配）、会话私有层。每层各自选择注入模式、追加/排除板块、关闭条例，并决定是否叠加更下层。
- **有序合并去重**：叠加时上层在前，同 id 的板块合并成一节，去空白后文本相同的条例只保留第一次出现。
- **预设绑定**：Agent 预设可绑定一个注入模式，在没有更具体的会话层或项目层时作为人格来源。
- **软开关**：开启后在最终提示词末尾追加固定的软破限段落（`SOFT_TEXT`），全局生效，不随层变化。
- **预览与统计**：显示来源层、参与的层、合并后的板块、字符/板块/条例数与去重数量，以及最终提示词全文。
- **Markdown 导出与导入**：预览页底部把生效组合输出成完整的 Markdown 文档（`# 人格设定`、`## 板块名`、`- 条例`，多行条例续行缩进两个空格）；同一份文档可在预览页最下方的 **导入 Markdown** 区选文件或粘贴文本导回（宿主 `importMarkdown` 动作），采用**先 `dryRun` 预览、后确认落盘**的两步流程，按板块标题合并或同步；软破限段落单独识别为全局软开关候选，只有显式 `applySoft: true`（界面勾选「允许软破限段落打开全局软开关」）才会打开软开关，否则不改动软开关。
- **长任务中途回铃（执守回铃）**：`store.reminder` 默认开启（工具调用每 8 次、上下文压力 60%、重复调用与工具报错均回铃）。宿主监听 `tools/post-execute`、`agent/pre-step` 与 `session/event`，在直接工具调用达到间隔、上下文占用达到阈值、连续相同调用或连续报错首次发生时，向模型请求追加一条带 `<system-reminder>` 定框的 `role: user` 执守摘要（只取生效的守则首句，正文不超过 400 字符）。它不修改系统提示词与导出 Markdown，也不写入存储；子代理、嵌套调用、没有生效守则或关闭总开关时不回铃。
- **归档清理与子代理继承**：会话归档时立即删除其私有配置，启动时也会按归档集合清理；子代理不可单独配置，渲染时沿 `parentSession` 向上继承根会话的私有作用域。
- **原子持久化**：配置写入 `<DSH_HOME>/persona-composer/store.json`，临时文件 + 重命名原子替换；文件损坏时改名保留副本并回退默认配置。

## 使用

在 DSH **设置页**左侧新增的一栏 **「人格编排」** 中配置（页面标题与栏名同为「人格编排」）。页面顶部有六个标签页，从左到右：

| 标签页 | 作用 |
| --- | --- |
| **编排** | 编辑某层的实际注入。用分段切换选择「全局」「项目」「会话」；项目从已知项目里选或手动输入目录，会话从存活会话里选。选择「注入模式」下拉（含「不套用模式（只注入下面手动勾选的板块）」），并按层提供叠加开关（项目层「叠加全局层…」，会话层「叠加项目层…」「叠加全局层…」）。列表展示这一层注入的板块与条例：在模式里的板块勾选状态是「本层排除」，不在模式里的板块位于「可追加的板块」区，勾上即本层追加；展开板块后每条条例一个勾选框，模板已停用的条例标注「模板已停用」且不能在本层开启，本层取消勾选只在本层关掉、不改模板。按钮有「保存此层」「按全局层填写」（仅项目/会话层）、「清空此层」（项目/会话层存在单独设置时）或「恢复全局默认」（全局层）。页面会提示「有未保存的改动」或「与已保存的设置一致」。已归档、子代理、已结束的会话不能单独配置；残留的孤儿会话设置可在这里「移除」。 |
| **板块** | 左侧板块列表和「＋ 新建板块」；右侧编辑名称、说明（可选）与条例列表，每条条例有文本框、「模板启用」勾选、上移、下移、删除单条，可「＋ 添加条例」「保存板块」，自定义板块可「删除」。模板里取消「模板启用」后该条例在哪里都不注入；编排页的作用域开关是第二道闸。 |
| **模式** | 左侧模式列表和「＋ 新建模式」；右侧编辑名称、说明（可选）与「包含的板块（按注入顺序）」，可上移、下移、移除，并从「可添加的板块」里加入板块，然后「保存模式」。内置模式提供「恢复默认板块」，自定义模式可「删除模式」（仍被引用时宿主会拒绝并列出被谁使用）。 |
| **预设** | 列出全部 Agent 预设（名称、id、说明），每行一个下拉：默认「跟随全局层（不单独绑定）」，或绑定到某个注入模式；选择后立即保存。生效顺序为 会话层 → 项目层 → 预设绑定 → 全局层：会话有私有设置或所在目录有项目层时，预设绑定不生效。 |
| **回铃** | 配置任务途中回铃：总开关「启用回铃」（role=switch）、「工具调用间隔（次）」与「上下文压力阈值（%）」两个数字输入、以及「重复调用时回铃」「工具报错时回铃」「回铃附带软提示」三个开关（「回铃附带软提示」默认关闭，其余两个默认开启）。改动先进入本地草稿，顶部状态区显示「有未保存的改动」或「与已保存的回铃设置一致」；「回铃时机预览」随草稿实时列出工具间隔、上下文压力、重复调用、报错四项规则与一行软提示说明（软提示关闭时说明回铃不带软提示；打开时按当前全局软开关是否已开启，分别提示「每条回铃会附带」或「全局软开关当前关闭，暂不附带」），总开关关闭时改为静默提示，字段无效时显示 `role=alert` 的校验提示。「保存回铃设置」调用 `setReminder` 并落盘（无效时不发请求），「撤销改动」回到已保存值，「恢复默认值」只把草稿改成 `{ enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false }` 而不落盘；总开关关闭时保存仍保留两个阈值与三个条件开关（总开关关闭时预览只显示静默提示，不展开条件明细）。 |
| **预览** | 选择预览对象「全局默认」「某个会话」「某个项目」「某个预设」；「末尾软破限」开关（role=switch，全局生效，改动即保存）。结果区显示来源（会话层/项目层/预设绑定/全局层）、生效的层（主层/叠加 标签、模式名、板块数与条例数）、合并后的板块（条数、来自哪些层）、字符/板块/条例/去重统计，以及最终提示词全文，并可「复制提示词」「刷新预览」；导出区 **导出预览（Markdown）** 用只读文本框展示完整 Markdown 全文与字符数，提供「复制 Markdown」「下载 .md」（`persona.md`），空文档时两个按钮禁用并提示「（空文档：当前没有可导出的内容）」；再往下是常驻的 **导入 Markdown** 区（详见下节）。预览按**已保存**的配置计算，未保存的草稿要先保存；提示词超过 40,000 字符会截断并提示，但导出预览的 Markdown 始终完整、不截断。 |

保存过程与生效时机：保存中与创建成功后页面顶部有状态横幅（错误为 role=alert）。所有改动写入存储后立即对下一次提示词组装可见——**保存后从下一次模型步骤起生效，无需重启**。预览同样读取已保存配置，不读草稿。回铃页的草稿不会参与判定，保存后下一次触发即使用新的回铃设置。

### 预览页的导入 Markdown 区

位于预览页最底部，不随预览对象或结果区状态隐藏，中英文案随语言切换。它只调用宿主 `importMarkdown`（外加页面自身的预览/状态接口），不碰草稿：

- **文件选择**：`input type=file`，`accept=".md,.markdown,.txt,text/markdown,text/plain"`。选中后用 `file.text()`（不支持时退回 `FileReader`）读取，读出的文本填入下方文本框并提示「已读入 …（N 字符）」，同时清空文件框的值方便重选。读取失败在顶部提示「读取文件失败：」加错误信息，文本不变，也不发请求。
- **文本框**：多行输入，右上角实时显示字符数。改动文本后若有已导入结果报告会清掉结果报告；若存在旧预览则标记为失效（确认按钮禁用，显示「内容、选项或预览对象已修改…」提示）。
- **替换同名板块的条例**（第 1 个勾选框）：默认不勾选，即按板块标题合并、重复条例跳过；勾选后同名板块的条例同步为文档内容（文本相同的条例保留原 `id` 与启用状态，其余删除计入 `removed`），对应 `replace: true`。切换勾选会使旧预览失效。
- **允许软破限段落打开全局软开关**（第 2 个勾选框）：**默认不勾选**。不勾选时即使文档末尾带 `SOFT_TEXT` 也只导入板块条例、不改动全局软开关（对应 `applySoft: false`）；勾选后对应 `applySoft: true`，若文档末尾带 `SOFT_TEXT` 则在确认导入时打开全局软开关（从不关闭已开启的软开关）。切换勾选同样使旧预览失效。
- **预览导入**：预览按钮。文本为空白时只提示「请先选择 Markdown 文件或粘贴内容」，不发请求；否则直接 `POST /action` 发送 `{ action: 'importMarkdown', markdown, replace, applySoft, dryRun: true, ...预览对象参数 }`（预览进行中本地禁用按钮并显示「正在预览…」，不触发全局写操作的 busy 状态与 store 刷新）。成功后在下方展示 `role="region"`、`aria-label` 为「导入预览（尚未写入）」的预览报告；失败（如非法 Markdown 400）在顶部提示错误，不展示预览也不放开确认按钮。
- **确认导入**：主按钮，文本为「确认导入」。只有当当前 `text`、`replace`、`applySoft` 与当前预览对象 query 拼出的快照与最近一次成功预览完全一致时才可用（`disabled` 由两者共同决定，点击处理函数里也会再次检查）。点击后调用 `run('importMarkdown', { ..., dryRun: false })` 真正落盘，成功后展示「导入结果」报告并收起预览区，同时照常刷新 `/state` 与 `/preview`。
- **清空**：文本、文件名、预览与报告都为空且不忙时禁用；点击后清空这些本地状态，不动已保存的配置。
- **报告与立即生效提示**：第一行是汇总（新建/更新板块数、新增/跳过/删除条例数），下面逐板块列出动作徽标（新建/合并/替换/无变化）、板块标题与条例计数。
  - 若某板块本次有条例增删（`added > 0` 或 `removed > 0`）且 `activeInTarget === true`（已在当前预览对象生效组合里启用），行内额外显示「当前已启用」徽标，并在报告顶部显示警告框列出这些板块名，说明改动会在下一次模型步骤立即注入。
  - 若板块 `activeInTarget === false` 但 `activeInGlobal === true`，补一行提示说明它在全局默认编排中已启用（叠加全局层的会话或项目也会立即生效）。
  - 「当前已启用」按本页上方「预览对象」下拉框计算（未选对象时按全局默认计算），所以切换预览对象后旧预览同样失效，需重新预览。
  - 软开关提示按报告字段明确区分：未允许 `applySoft` 但文档带 `SOFT_TEXT` → 提示不改动软开关；预览中允许且当前关闭 → 提示确认后会打开；结果中 `softChanged === true` → 提示已打开；原本已开 → 提示保持开启。
- **新建与同名并入的区别**：未知标题会作为新的自定义板块进入人格库，不会自动加入任何模式（`activeInTarget`/`activeInGlobal` 均为 `false`）；但同名（不区分大小写）匹配到已存在板块（包括默认启用的内置板块 Soul/身份/个性/用户/守则）时会直接并入该板块，若该板块在当前生效组合中就会立即注入。

## 优先级与继承规则

组合函数 `composePersona(store, { sessionId, cwd, presetId })` 的真实顺序如下，命中一条即停止判断「主层是谁」：

1. **有会话私有作用域**：`sessionId` 命中 `store.sessions` → 主层取会话层。仅当该层 `merge.project === true` 且 `cwd` 对应目录存在项目作用域时叠加项目层；仅当 `merge.global === true` 时叠加全局层。叠加的层序为 会话层 → 项目层 → 全局层（项目层自己的 `merge.global` 在这里不再起作用）。
2. **否则有项目作用域**：`cwd` 归一化后命中 `store.projects` → 主层取项目层。仅当项目层 `merge.global === true` 时再叠加全局层，层序为 项目层 → 全局层。
3. **否则预设绑定了可用模式**：解析出的 Agent 预设 id 在 `store.presets` 中有绑定且该模式仍存在 → 取该模式自身的板块集合作为单一层（相当于 `modeId` 为该模式、`added/removed/clausesOff` 全空），不叠加全局层。
4. **否则取全局层**（归一化后的存储总有全局层，默认是工作模式）。

层的解析细节：

- **层内生效板块**：取该层 `modeId` 模式的板块顺序，去掉该层 `removed` 里的，再按 `added` 的顺序追加（去重、只保留仍存在的板块）。`modeId` 为空时只有 `added` 里的板块。保存作用域时，`added` 中与所选模式重复的条目会被丢弃，`removed` 中不属于所选模式的条目会被丢弃。
- **层内生效条例**：只取生效板块下的条例；条例必须 `enabled !== false`、文本非空，且条例 id 不在该层 `clausesOff` 中。模板停用的条例无法在层内重新打开。
- **合并去重**：按层序从主层到下层遍历。板块按 id 合并到第一次出现的那一节，下层的新条例追加在后面；条例按「去空白并折叠连续空白」后的文本在全部层间去重，只保留先出现的一条（因此会话层与全局层写同一句只注入一次）。没有任何生效条例的板块不输出、也不计入统计。`dedupedBlocks` 记录后续层里重复遇到的板块次数，`dedupedClauses` 记录因空文本或重复而被丢弃的条例条数。
- **输出格式**：`# 人格设定` 开头，每个板块一节 `## 板块名`，每条条例一行 `- 条例文本`（多行条例的续行缩进两个空格），节与节之间空一行。没有任何生效条例时基础文本为空。`composePersona` 结果同时带 `text`（受 40,000 字符上限约束的提示词）与 `markdown`（不截断的完整文档；开启软开关时在末尾空行后接 `SOFT_TEXT`，仅软文本时 `markdown` 为 `SOFT_TEXT`、基础文本为空时 `markdown` 为空串）。
- **软文本与截断**：开启软开关时在基础文本末尾以空行接上 `SOFT_TEXT`（基础文本为空时只输出软文本）。最终文本超过 40,000 字符时：保留软文本与截断说明「（人格提示词超过 40000 字上限，已截断后续内容。）」，把基础文本截到剩余长度并尽量退到最后一个换行处，返回 `truncated: true`。
- **预设解析（渲染时）**：先取 `agentPresets.composedPreset(agent.ctx)`，再取会话记录的预设（`agentPresets.presetForSession(session)`，回退 `header.agentPreset`），再回退 `context.presetId`。绑定的模式只有在规则 3 才会被使用。
- **工作目录与项目键**：渲染时 `cwd` 取上下文传入值，但会话 `header.cwd` 为非空字符串时优先用它。项目键把反斜杠转 `/`、折叠连续 `/`、转小写、去掉末尾 `/`（盘符根如 `d:/` 保留末尾 `/`），所以同一目录的不同写法视为同一项目。
- **子代理继承**：渲染时，会话 header 满足 `origin === 'subagent'`、`parentSession` 非空或 `delegationDepth > 0` 任一条件即视为子代理。宿主沿 `parentSession` 向上（最多 16 层）找到第一个非子代理会话，用它的 id 查会话私有作用域；链断掉或找不到时视为没有会话私有作用域，按上面规则 2–4 走。子代理不能拥有自己的会话层。
- **接口预览的查询解析**：`session`/`sessionId`、`preset`/`presetId`、`cwd`/`path` 均可作别名。若给了存活会话 id 且查询未指定 `cwd`，用该会话 `header.cwd`；未指定 `preset` 时用该会话解析到的预设 id。预览结果与正式注入使用同一个组合函数。

## 配置与存储

- **位置**：默认 `<DSH_HOME>/persona-composer/store.json`。`DSH_HOME` 环境变量（去空白后非空）优先，否则为 `~/.dsh`。宿主插件配置项 `statePath` 可覆盖为任意路径（`path.resolve` 后使用）。
- **文件结构**：JSON 对象，`version: 1`，字段 `blocks`、`modes`、`presets`、`global`、`projects`、`sessions`、`soft`、`reminder`。全局层默认 `{ modeId: 'mode-work', added: [], removed: [], clausesOff: [] }`；默认存储包含 6 个内置板块（无条例）、4 个内置模式、空的 `presets`/`projects`/`sessions`、`soft: false`，以及 `reminder: { enabled: true, every: 8, pressure: 0.6, onRepeat: true, onError: true, softHint: false }`（旧存储缺这个字段或缺 `softHint` 子字段时，归一化会补上默认值，`softHint` 一律回落为 `false`）。
- **原子写与并发**：写临时文件 `<store>.tmp-<pid>-<时间戳>(-随机数)` 后重命名覆盖目标，目录自动创建；写盘成功后才替换内存状态。所有修改经由宿主内部队列串行执行，序列化后带 2 空格缩进并以换行结尾。写入成功后发出 Cordis 事件 `persona-composer/changed`（`{ source: 'host' }`）。
- **大小上限**：序列化后的配置超过 2 MiB（`MAX_STORE_BYTES` = 2,097,152 字节）时拒绝保存并返回错误「人格配置数据超过大小上限（2097152 字节），未能保存。」；HTTP `POST /action` 请求体上限为 2 MiB + 64 KiB。
- **损坏回退**：文件不存在（ENOENT）直接用默认配置；读取失败记警告日志后用默认配置；JSON 解析失败或根节点不是对象时，把原文件改名为 `<store>.corrupt-<时间戳>`（尽力而为，失败也不阻塞）并回退默认配置。`version` 不等于 1 但根节点是对象时仍尽力归一化保留可识别字段。
- **归一化与上限**：提示词上限 40,000 字符；板块总数最多 200（含 6 个内置）；每板块条例最多 400 条；单条条例文本最多 20,000 字符（首尾去空白、行尾空白清理）；模式最多 100 个（含 4 个内置）；板块名称最多 120 字符，板块说明最多 500 字符；模式名称最多 80 字符，模式说明最多 300 字符；项目作用域最多 500 条，会话作用域最多 5,000 条；预设标识最长 200 字符；项目目录最长 1000 字符。板块/条例 id 需匹配 `[A-Za-z0-9_-]{1,100}`，新建时由宿主生成 `blk-`、`cl-`、`mode-` 加 10 位十六进制随机字符。回铃设置归一化时逐字段容错：`enabled`/`onRepeat`/`onError`/`softHint` 只收布尔值（`softHint` 非布尔或缺失时回落 `false`），`every` 是 5–12 的整数，`pressure` 是 0.3–0.9 的有限数并四舍五入到两位小数（界面显示为 30–90 的整数百分比）；缺失或非法的字段各自回退默认值，不会让整个存储失效。

## 任务途中回铃（执守回铃）

- **配置与校验**：`setReminder(store, input)` 只接受 `enabled`、`onRepeat`、`onError`、`softHint`（布尔）、`every`（5–12 的整数）、`pressure`（0.3–0.9 的有限数，保存时保留两位小数），可以只给部分字段；未知字段、错误类型或越界值抛 `PersonaError(400)`。它把补丁合并到归一化后的 `store.reminder`，不改原对象，返回 `{ store, reminder }`。`normalizeReminder` 是读取/迁移时的容错函数，不会抛错。回铃设置是全局单一配置，不随层或会话变化，也不参与 `composePersona`、`/preview` 或导出 Markdown。
- **执守摘要 `extractConductSummary(store, { sessionId, cwd, presetId })`**：按与 `composePersona` 相同的层选择、板块合并与条例去重规则取最终生效的板块，只保留 `id === 'conduct'` 或标题匹配 `守则|边界|底线|硬规则|原则` 的板块。每条生效条例只取首个非空行，去掉标题井号、列表/引用/编号符号与强调包装；在第一个 `。！？!?`（连同其后的引号或右括号）处截断，没有中文句末标点时才看英文 `.` 后跟空白或行尾；清理多余空白和首尾 Markdown 强调后若超过 60 字符，截到前 60 字符并去掉末尾顿挫标点再加 `…`。同一摘要里按忽略空白差异后的文本去重，保持板块与条例原顺序。摘要还会从生效的 `identity`/`user` 板块里取至多一条含「称呼」「叫我」或「叫他」的首句，以 `称呼与身份：` 开头附上；**仅当全局软开关开启且 `store.reminder.softHint === true`（「回铃附带软提示」，默认 `false`）同时成立时**才附上 `REMINDER_SOFT_HINT`；`softHint` 关闭时即使全局 `soft` 为 `true` 也不附（返回对象的 `soft` 字段仍如实等于全局 `store.soft === true`）。附带时 `REMINDER_SOFT_HINT` 同样计入下方 400 字符上限，`fits` 预留其长度后再决定保留多少条守则。正文以 `REMINDER_PREFIX`（`任务途中回铃，以下是你需要持续遵守的约束：`）开头，守则按 `【板块名】` 分节、每条以 `- ` 开头；超出长度时丢弃靠后的句子并加一行 `（其余守则从略）`，最后固定以 `REMINDER_TAIL`（`以上只是执守摘要，完整设定见系统提示词中的人格设定。`）结尾。总长度（含前后缀、称呼句、软提示与省略说明）不超过 400 字符。返回 `{ text, sections, chars, hasRules, soft }`；没有任何生效守则句子时 `text` 为 `""`、`hasRules` 为 `false`。
- **消息定框**：`renderReminderMessage(summaryOrText, reason)` 接受摘要对象或纯字符串，去掉首尾空白后返回 `<system-reminder>\n<body>\n</system-reminder>`；空正文返回 `""`。正文不随 `reason` 改变，`reason` 只影响宿主消息的 `source.summary`。宿主生成的通知消息形状为 `{ id: <uuid>, role: 'user', content: [{ type: 'text', text: <定框后的摘要> }], source: { kind: 'persona-reminder', form: 'notice', summary: '任务途中回铃：<原因>' } }`，原因标签分别为 `every` 工具间隔、`pressure` 上下文压力、`repeat` 重复调用、`error` 工具报错。通知不写入会话日志或 `store.json`，也不在下一轮被当作真人输入；`source.kind === 'persona-reminder'` 同时用于识别「本轮已有回铃」。
- **直接工具调用计数（`tools/post-execute`）**：只统计 `exec.parent === undefined` 且会话不是子代理的直接工具调用；关闭总开关、会话为子代理或摘要为空时直接跳过且不动计数。每个 agent 独立保存 `count`、`lastKey`、`repeat`、`errorStreak`、`pressureTurn`。每次计入时 `count += 1`；以工具名与参数生成的规范化键（参数键顺序不影响）与 `lastKey` 相同则 `repeat += 1`，否则 `lastKey = key`、`repeat = 1`；`result.isError === true` 时 `errorStreak += 1`，否则清零。命中优先级为：`onError` 且本次为错误且 `errorStreak === 1`（`error`）→ `onRepeat` 且 `repeat >= 2`（`repeat`）→ `count >= every`（`every`）。同一次结果只生成一条通知，作为 `additionalContexts` 的第一项并排在下游已有附加上下文之前。发出回铃后 `count`、`lastKey`、`repeat` 重新开始，`errorStreak` 保留到下一次成功调用或重置事件。重复调用与报错可在达到工具间隔之前先触发；连续报错只有第一次由 `error` 规则触发，后续是否因 `repeat` 触发取决于重复调用开关。
- **上下文压力（`agent/pre-step`）**：监听以 `{ prepend: true }` 注册，先等待下游决策；只有 `decision.kind === 'enter'`、`payload.signal` 未中止、会话非子代理、当前生效摘要非空且成立时才追加。读取 `tokenMeter.contextPressure(session)` 返回的 `pressureTokens` 与 `contextWindow`（都必须为有限数且 `contextWindow > 0`）；`pressureTokens / contextWindow >= pressure` 时生成 `pressure` 回铃，作为 `decision.messages` 的末项追加在本次将进入的消息之后。每个 agent 按 `payload.turn` 最多回铃一次；本轮 `payload.messages` 或 `decision.messages` 里已经带有 `source.kind === 'persona-reminder'` 的消息时不重复注入。取不到 `tokenMeter`、读数非法、阈值未到或发生内部异常时静默跳过，不影响模型步骤。压力回铃发出后同样重置工具调用计数链；每轮最多一次的标记在真人新消息后清除。
- **重置与隔离**：`agent/pre-step` 检查 `payload.messages` 与 `decision.messages` 时，只要发现任意 `source.kind === 'user'` 的真人消息，就把该 agent 的工具计数、重复链、报错连击和压力轮次标记全部清零；插件自己的 `persona-reminder` 永远不触发这次重置。`session/event` 收到 `compaction/summary`、`compaction/prune` 或 `compaction/end` 时，清零该会话下已登记 agent 的工具计数、重复链与报错连击，但保留压力轮次标记；其他事件不影响计数。子代理会话与嵌套调用既不计数也不注入。计数只存在进程内存（agent 用 `WeakMap`），不持久化；重启或重载插件后重新计数。

## 接口

宿主在 `webServer` 注册前缀 `/api/persona-composer`（`kind: 'prefix'`），并显式声明 `auth: 'required'`。插件 handler 入口对所有请求（含 `GET`）做同源与回环校验：
- `Sec-Fetch-Site` 为 `cross-site` 或 `same-site` 时拒绝（403）；
- **回环 `Host` 白名单（防 DNS Rebinding）**：请求带 `Host` 头时，其主机名必须是 `localhost`、`127.0.0.1` 或 `[::1]`（可带合法端口 1–65535 的数字端口），否则返回 403——浏览器 DNS Rebinding 后 `Host` 仍为攻击者域名，因此即使 `Origin.host === Host` 也无法通过；
- 带 `Origin` 时：Origin 的 hostname 必须是回环地址，且若有 `Host` 头则 `Origin.host` 必须与 `Host` 一致，否则返回 403；
- 不带 `Host` 头也不带 `Origin` 的非浏览器请求（如 HTTP/1.0 脚本）允许通过。
因此请让 DSH Web 监听在 `127.0.0.1`，通过局域网 IP / 自定义域名访问设置页时本插件接口会回 403。另外，DSH WebServer `0.2.2-rc.5` 及更早版本宿主不做路由级认证（`auth` 字段被忽略），由上述插件内校验防守；`0.2.3-alpha` / `0.3.x` 宿主支持 `auth` 策略：有认证提供方时先过宿主认证，无认证提供方时宿主直接返回 503（不进入插件 handler；`ctx.systemPrompt` 人格注入不受影响）。响应为 `application/json; charset=utf-8`、`cache-control: no-store`，统一封套 `{ "ok": true, "data": ... }` 或 `{ "ok": false, "error": "..." }`。错误码：参数或 JSON 错误 400、跨源 403、找不到 404、方法不对 405、冲突或已归档 409、请求体或存储过大 413、非 JSON 请求体 415、未预期错误 500。

### `GET /api/persona-composer/state?session=&preset=&cwd=`

返回 `data: { store, meta, preview }`：

- `store`：完整归一化后的存储。
- `meta`：`sessions`（仅存活、非子代理、未归档的会话，字段 `id`、`title`、`cwd`、`presetId`）、`presets`（`id`、`name`、`description`；`agentPresets` 服务不可用时回退为已绑定预设的 id 列表）、`projects`（`key`、`cwd`，来自已存项目层、存活会话目录与 `workspaceRegistry.list()`）、`archivedSessionIds`、`orphanSessionIds`（存储里有会话配置、但既不在存活列表也不在归档列表里的会话 id）、`softText`、`reminder`（归一化后的回铃设置）、`version`（不下发服务端文件系统绝对路径 `statePath`）。
- `preview`：仅当查询里给了 `session`、`cwd`、`preset` 任一参数时计算（`composePersona` 结果），否则为 `null`。

### `GET /api/persona-composer/preview?session=&preset=&cwd=`

返回 `composePersona` 结果：`text`（最终提示词，空人格为 `""`）、`markdown`（完整 Markdown 文档，不截断）、`truncated`、`soft`、`source`（`session`｜`project`｜`preset`｜`global`｜`none`）、`strategy`（同 `source`）、`presetId`、`presetModeId`、`layers`（每层 `kind`、`label`、`modeId`、`modeName`、`merged`、`blocks` 板块标题、`clauses` 条例数）、`blocks`（合并后每个有内容的板块 `id`、`title`、`clauses`、`sources`）、`stats`（`chars`、`baseChars`、`blocks`、`clauses`、`dedupedBlocks`、`dedupedClauses`）。查询参数同 `/export`。

### `GET /api/persona-composer/export?session=&preset=&cwd=`

纯读取，解析查询的方式与 `/preview` 相同，返回 `data: { markdown, filename: 'persona.md', chars }`：`markdown` 是当前生效组合的完整 Markdown 文档（不截断、含软文本当且仅当软开关开启；空人格为 `""`），`chars` 是 `markdown.length`。只接受 GET，其他方法返回 405；不会写盘。它对应界面导出预览区的同一份内容（界面预览页直接使用 `/preview` 返回的 `markdown` 字段，不额外请求 `/export`）。

### `POST /api/persona-composer/action`

请求体必须是 `application/json` 的对象，`action` 字段指定操作。以下是全部支持的操作及返回的 `data`（写操作都会先落盘再返回完整 `store`）：

| action | 请求字段 | 行为与返回 |
| --- | --- | --- |
| `saveBlock` | `input: { id?, title, description?, clauses?: [{ id?, text, enabled? }] }`（也接受 `block`、`value` 或把字段直接放在请求体顶层） | 新建（不带 `id`，最多 200 个板块）或更新（带 `id`，不存在返回 404）。`title` 必填，1–120 字符；`clauses` 最多 400 条，每条文本必填且不超过 20,000 字符，`enabled` 缺省为 `true`；更新时省略 `clauses` 则保留原条例。条例 `id` 与其他板块冲突返回 409。返回 `{ store, block }`。 |
| `deleteBlock` | `id`（或 `blockId`） | 删除自定义板块并清理所有模式、作用域中对该板块及其条例的引用；内置板块返回 400。返回 `{ store }`。 |
| `saveMode` | `input: { id?, name, description?, blocks: [板块 id] }`（也接受 `mode`、`value` 或顶层字段） | 新建（不带 `id`，最多 100 个模式）或更新。`name` 必填、不超过 80 字符、与现有模式重名（不区分大小写）返回 400；`blocks` 里的板块必须存在，去重并按给定顺序保存；更新时省略 `description` 不改原说明。返回 `{ store, mode }`。 |
| `deleteMode` | `id`（或 `modeId`） | 仅能删除未被引用的自定义模式；内置模式返回 400；仍被全局层、项目层、会话层或预设绑定时返回 400 并列出引用方（最多 5 个）。宿主随后把任何悬空的模式引用（防御性）修复为未选择模式。返回 `{ store }`。 |
| `resetBuiltinMode` | `id`（或 `modeId`） | 仅接受 4 个内置模式 id；把该模式包含的板块恢复为内置默认列表，名称与说明不变。返回 `{ store, mode }`。 |
| `saveScope` | `target: { kind: 'global' }` ｜ `{ kind: 'project', cwd }` ｜ `{ kind: 'session', sessionId }`，`scope: { modeId, added?, removed?, clausesOff?, merge? }`（也接受顶层 `kind/cwd/key/sessionId` 与 `scope`/`value`/`input`/平铺字段） | 保存某层配置。`modeId` 为已存在的模式 id 或 `null`；`added`、`removed`、`clausesOff` 中每个 id 都必须存在，否则 400。非全局层 `merge` 只保留布尔值（`project` 仅会话层有效，`global` 各层有效）；全局层不存 `merge`。会话目标额外校验：已归档返回 409、不存在或已结束返回 404、子代理返回 400。返回 `{ store, scope }`，项目层另带归一化后的 `key`。 |
| `clearScope` | `target` 同上 | 全局层恢复默认 `{ modeId: 'mode-work', added: [], removed: [], clausesOff: [] }`；项目层删除该目录配置；会话层删除该会话私有配置。返回 `{ store }`。 |
| `savePreset` | `presetId`（别名 `preset`、`agentPreset`、`id`）与 `modeId`（缺失时取 `mode`，都没有则视为取消绑定） | `presetId` 去空白后 1–200 字符；`modeId` 为空（`null`、`undefined` 或 `""`）时删除绑定，否则必须是已存在的模式。返回 `{ store }`。 |
| `setSoft` | `enabled: boolean`（非布尔时回退取 `value`） | 设置全局软开关，非布尔值返回 400。返回 `{ store }`。 |
| `setReminder` | `input: { enabled?, onRepeat?, onError?, softHint?, every?, pressure? }`（也接受 `reminder`、`value` 对象，或把字段直接放在请求体顶层） | 严格校验并部分更新全局回铃设置：布尔开关（含 `softHint`）只收布尔值，不改动全局 `store.soft`；`every` 为 5–12 的整数；`pressure` 为 0.3–0.9 的有限数（保存时四舍五入到两位小数）；未知字段返回 400。缺省字段保持原值，落盘并返回 `{ store, reminder }`。 |
| `removeSession` | `sessionId`（或 `id`） | 删除指定会话的私有配置；不存在时不做改动，返回 `{ store, removed: false }`，删除成功返回 `removed: true`。 |
| `importMarkdown` | `markdown`（别名 `text`；空白或非字符串返回 400），可选 `replace: boolean`、`dryRun: boolean`、`applySoft: boolean`、以及范围字段 `session`（或 `sessionId`）/ `preset`（或 `presetId`）/ `cwd`（或 `path`） | 把 Markdown 文档导入人格库：`## 标题` 为板块名（可选 `#` 文档标题或无标题时用「导入的人格」），`- 条例`/段落为条例。同名板块（不区分大小写）默认合并，重复条例跳过；`replace: true` 时把该板块条例同步为文档内容（同文本条例保留原 `id` 与启用状态，其余删除计入 `removed`）。未知标题新建自定义板块（不自动加入任何模式）。文档末尾的 `SOFT_TEXT` 段落识别为 `report.soft`，但不会作为条例；**只有 `applySoft: true` 才会打开全局软开关**，缺省或 `false` 时 `store.soft` 完全不变，导入也从不关闭已开启的软开关。`dryRun: true` 只计算并返回报告，不写盘、不 emit 变更事件。返回 `{ store, report }`（`dryRun` 时另带 `dryRun: true`）；`report` 含 `blocks`（每行 `id`、`title`、`action`（`created`/`merged`/`replaced`/`unchanged`）、`builtin`、`added`、`skipped`、`removed`、`kept`、`total`、`activeInGlobal`、`activeInTarget`——后两项表示导入后该板块是否在当前全局默认/给定 `session`/`preset`/`cwd` 生效组合的模式中启用）、`createdBlocks`、`updatedBlocks`、`addedClauses`、`skippedClauses`、`removedClauses`、`soft`、`applySoft`、`softBefore`、`softAfter`、`softChanged`、`softSkipped`（`soft: true` 且未允许 `applySoft` 时为 `true`）。文档超过 500,000 字符、单条条例超过 20,000 字符、空文档或没有任何条例均返回 400。 |

当前版本不支持其他 `action`，未知操作返回 400「不支持的操作：…」。

## 已知边界

- **内置对象不能删除**：6 个内置板块和 4 个内置模式不可删除（返回 400）。内置板块可改名、改说明、编辑条例；内置模式可改名、改说明、调整板块，「恢复默认板块」只还原板块成员，不会还原名称、说明或板块内容。
- **预设绑定是最后的兜底**：只要会话有私有作用域，或该 `cwd` 有项目作用域，预设绑定就完全不参与组合，也不会作为额外层叠加。没有会话层、没有项目层、预设也未绑定时才用全局层。
- **子代理不能单独配置**：对子代理调用 `saveScope`/`clearScope`（会话目标）会在校验阶段被拒绝（子代理保存返回 400），`state.meta.sessions` 也不列出子代理；子代理渲染时只继承其根会话的私有作用域（沿 `parentSession` 最多 16 层）。
- **已归档与会话存活限制**：已归档会话不能再保存私有配置（409），其私有配置在收到 `workspace/session-archived` 事件时立即删除并落盘；启动时按 `workspaceRegistry.archivedSessionIds` 再清理一次。存储里指向已不存在、也未归档的孤儿会话 id 仅在 `state.meta.orphanSessionIds` 暴露，可用 `removeSession` 或界面「移除」清掉；`clearScope` 和 `removeSession` 不校验会话是否存活。
- **`{{...}}` 不插值**：条例文本原样进入提示词，上下文以 `interpolate: false` 注册，`{{not_a_var}}` 之类的写法会按字面输出，不会被模板引擎替换。
- **只贡献提示词与运行时回铃**：插件不写会话日志、不注册工具，也不修改已存的对话记录；它向系统提示词提供一个动态上下文，并额外提供 `/api/persona-composer` 管理接口。只有在回铃开启且命中条件时，才通过钩子返回值临时附加一条 `source.kind === 'persona-reminder'` 的用户通知（工具执行后放入 `additionalContexts`，模型步骤前放入 `decision.messages`），不写盘，也不会出现在提示词预览与 Markdown 导出中。
- **软开关是全局单一开关**：不存在按层或按会话的软开关；开启后 `SOFT_TEXT` 追加到所有来源最终文本的末尾，并与正文一起受 40,000 字符上限约束（截断时软文本保留）。
- **回铃是独立的全局通知**：回铃不修改系统提示词、作用域组合或导出内容；没有生效的守则类板块（或守则条例全部停用/被排除）时，即使总开关开着也不会生成摘要或注入。回铃设置是单份全局配置，不存在按层/会话的阈值或开关；它的计数不持久化，重启插件后清零。
- **回铃的跳过与重置**：子代理会话和嵌套工具调用（`exec.parent !== undefined`）既不计数也不注入；从关闭总开关改为开启不会重置已累计的内存计数，但真人新消息与上下文压缩事件按上文规则清零，下一次工具调用才开始计数。压力路径依赖 `tokenMeter.contextPressure`；服务缺失、读数无效或模型步骤被中止时只跳过本次，不报错，也不消耗该轮次数。
- **长度与容量上限**：最终提示词超过 40,000 字符会被截断（截断点尽量落在换行处，并带提示语）；存储文件超过 2 MiB 拒绝保存；每板块 400 条条例、单条条例 20,000 字符、最多 200 板块与 100 模式；超限请求返回 4xx 或相应错误文本。
- **项目目录按归一化键匹配**：大小写不敏感、斜杠统一；同一目录的不同拼写视为同一项目。
- **草稿不生效**：预览与注入都只读取已保存配置；页面上的未保存改动在保存前不会影响下一次模型步骤。配置保存后下一次模型步骤生效，无需重启。
- **组合失败静默降级**：渲染提示词时内部异常只记警告日志并返回空文本，不会让模型步骤失败；需要排查时查看宿主日志里的 `[persona-composer]` 前缀警告。
