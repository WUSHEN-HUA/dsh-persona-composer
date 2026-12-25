# 人格编排器（dsh-persona-composer）

把人格拆成可复用的板块和可单独启停的条例，按全局、项目、会话三层编排注入内容，在真正发送给模型前组合出最终的系统提示词。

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
- **Markdown 导出与导入**：预览页底部把生效组合输出成完整的 Markdown 文档（`# 人格设定`、`## 板块名`、`- 条例`，多行条例续行缩进两个空格）；同一份文档可通过 `importMarkdown` 导回，按板块标题合并或同步，软破限段落单独识别为全局软开关。
- **归档清理与子代理继承**：会话归档时立即删除其私有配置，启动时也会按归档集合清理；子代理不可单独配置，渲染时沿 `parentSession` 向上继承根会话的私有作用域。
- **原子持久化**：配置写入 `<DSH_HOME>/persona-composer/store.json`，临时文件 + 重命名原子替换；文件损坏时改名保留副本并回退默认配置。

## 使用

在 DSH **设置页**左侧新增的一栏 **「人格编排」** 中配置（页面标题与栏名同为「人格编排」）。页面顶部有五个标签页，从左到右：

| 标签页 | 作用 |
| --- | --- |
| **编排** | 编辑某层的实际注入。用分段切换选择「全局」「项目」「会话」；项目从已知项目里选或手动输入目录，会话从存活会话里选。选择「注入模式」下拉（含「不套用模式（只注入下面手动勾选的板块）」），并按层提供叠加开关（项目层「叠加全局层…」，会话层「叠加项目层…」「叠加全局层…」）。列表展示这一层注入的板块与条例：在模式里的板块勾选状态是「本层排除」，不在模式里的板块位于「可追加的板块」区，勾上即本层追加；展开板块后每条条例一个勾选框，模板已停用的条例标注「模板已停用」且不能在本层开启，本层取消勾选只在本层关掉、不改模板。按钮有「保存此层」「按全局层填写」（仅项目/会话层）、「清空此层」（项目/会话层存在单独设置时）或「恢复全局默认」（全局层）。页面会提示「有未保存的改动」或「与已保存的设置一致」。已归档、子代理、已结束的会话不能单独配置；残留的孤儿会话设置可在这里「移除」。 |
| **板块** | 左侧板块列表和「＋ 新建板块」；右侧编辑名称、说明（可选）与条例列表，每条条例有文本框、「模板启用」勾选、上移、下移、删除单条，可「＋ 添加条例」「保存板块」，自定义板块可「删除」。模板里取消「模板启用」后该条例在哪里都不注入；编排页的作用域开关是第二道闸。 |
| **模式** | 左侧模式列表和「＋ 新建模式」；右侧编辑名称、说明（可选）与「包含的板块（按注入顺序）」，可上移、下移、移除，并从「可添加的板块」里加入板块，然后「保存模式」。内置模式提供「恢复默认板块」，自定义模式可「删除模式」（仍被引用时宿主会拒绝并列出被谁使用）。 |
| **预设** | 列出全部 Agent 预设（名称、id、说明），每行一个下拉：默认「跟随全局层（不单独绑定）」，或绑定到某个注入模式；选择后立即保存。生效顺序为 会话层 → 项目层 → 预设绑定 → 全局层：会话有私有设置或所在目录有项目层时，预设绑定不生效。 |
| **预览** | 选择预览对象「全局默认」「某个会话」「某个项目」「某个预设」；「末尾软破限」开关（role=switch，全局生效，改动即保存）。结果区显示来源（会话层/项目层/预设绑定/全局层）、生效的层（主层/叠加 标签、模式名、板块数与条例数）、合并后的板块（条数、来自哪些层）、字符/板块/条例/去重统计，以及最终提示词全文，并可「复制提示词」「刷新预览」；最下方的 **导出预览（Markdown）** 用只读文本框展示完整 Markdown 全文与字符数，提供「复制 Markdown」「下载 .md」（`persona.md`），空文档时两个按钮禁用并提示「（空文档：当前没有可导出的内容）」。预览按**已保存**的配置计算，未保存的草稿要先保存；提示词超过 40,000 字符会截断并提示，但导出预览的 Markdown 始终完整、不截断。 |

保存过程与生效时机：保存中与创建成功后页面顶部有状态横幅（错误为 role=alert）。所有改动写入存储后立即对下一次提示词组装可见——**保存后从下一次模型步骤起生效，无需重启**。预览同样读取已保存配置，不读草稿。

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
- **文件结构**：JSON 对象，`version: 1`，字段 `blocks`、`modes`、`presets`、`global`、`projects`、`sessions`、`soft`。全局层默认 `{ modeId: 'mode-work', added: [], removed: [], clausesOff: [] }`；默认存储包含 6 个内置板块（无条例）、4 个内置模式、空的 `presets`/`projects`/`sessions`、`soft: false`。
- **原子写与并发**：写临时文件 `<store>.tmp-<pid>-<时间戳>(-随机数)` 后重命名覆盖目标，目录自动创建；写盘成功后才替换内存状态。所有修改经由宿主内部队列串行执行，序列化后带 2 空格缩进并以换行结尾。写入成功后发出 Cordis 事件 `persona-composer/changed`（`{ source: 'host' }`）。
- **大小上限**：序列化后的配置超过 2 MiB（`MAX_STORE_BYTES` = 2,097,152 字节）时拒绝保存并返回错误「人格配置数据超过大小上限（2097152 字节），未能保存。」；HTTP `POST /action` 请求体上限为 2 MiB + 64 KiB。
- **损坏回退**：文件不存在（ENOENT）直接用默认配置；读取失败记警告日志后用默认配置；JSON 解析失败或根节点不是对象时，把原文件改名为 `<store>.corrupt-<时间戳>`（尽力而为，失败也不阻塞）并回退默认配置。`version` 不等于 1 但根节点是对象时仍尽力归一化保留可识别字段。
- **归一化与上限**：提示词上限 40,000 字符；板块总数最多 200（含 6 个内置）；每板块条例最多 400 条；单条条例文本最多 20,000 字符（首尾去空白、行尾空白清理）；模式最多 100 个（含 4 个内置）；板块名称最多 120 字符，板块说明最多 500 字符；模式名称最多 80 字符，模式说明最多 300 字符；项目作用域最多 500 条，会话作用域最多 5,000 条；预设标识最长 200 字符；项目目录最长 1000 字符。板块/条例 id 需匹配 `[A-Za-z0-9_-]{1,100}`，新建时由宿主生成 `blk-`、`cl-`、`mode-` 加 10 位十六进制随机字符。

## 接口

宿主在 `webServer` 注册前缀 `/api/persona-composer`，同源校验：`Sec-Fetch-Site` 为 `cross-site` 或 `same-site` 时拒绝，带 `Origin` 时其 host 必须等于请求 `Host`，跨源返回 403。响应为 `application/json; charset=utf-8`、`cache-control: no-store`，统一封套 `{ "ok": true, "data": ... }` 或 `{ "ok": false, "error": "..." }`。错误码：参数或 JSON 错误 400、跨源 403、找不到 404、方法不对 405、冲突或已归档 409、请求体或存储过大 413、非 JSON 请求体 415、未预期错误 500。

### `GET /api/persona-composer/state?session=&preset=&cwd=`

返回 `data: { store, meta, preview }`：

- `store`：完整归一化后的存储。
- `meta`：`sessions`（仅存活、非子代理、未归档的会话，字段 `id`、`title`、`cwd`、`presetId`）、`presets`（`id`、`name`、`description`；`agentPresets` 服务不可用时回退为已绑定预设的 id 列表）、`projects`（`key`、`cwd`，来自已存项目层、存活会话目录与 `workspaceRegistry.list()`）、`archivedSessionIds`、`orphanSessionIds`（存储里有会话配置、但既不在存活列表也不在归档列表里的会话 id）、`softText`、`version`、`statePath`。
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
| `removeSession` | `sessionId`（或 `id`） | 删除指定会话的私有配置；不存在时不做改动，返回 `{ store, removed: false }`，删除成功返回 `removed: true`。 |
| `importMarkdown` | `markdown`（别名 `text`；空白或非字符串返回 400），可选 `replace: boolean`、`dryRun: boolean` | 把 Markdown 文档导入人格库：`## 标题` 为板块名（可选的 `#` 文档标题或无标题时使用「导入的人格」），`- 条例`/段落为条例。同名板块（不区分大小写）默认合并，重复条例跳过；`replace: true` 时把该板块条例同步为文档内容（文本相同的条例保留原 `id` 与启用状态，其余删除计入 `removed`）。文档末尾若带导出的软破限段落则打开全局软开关，缺失时从不关闭软开关。未知标题新建自定义板块。`dryRun: true` 只返回报告不落盘；无改动时也不写盘。返回 `{ store, report }`（`dryRun` 时另带 `dryRun: true`）；`report` 含 `blocks`（`id`、`title`、`action` 为 `created`/`merged`/`replaced`/`unchanged`、`added`、`skipped`、`removed`、`kept`、`total`）、`createdBlocks`、`updatedBlocks`、`addedClauses`、`skippedClauses`、`removedClauses`、`soft`。文档超过 500,000 字符、单条条例超过 20,000 字符、空文档或没有任何条例均返回 400。 |

当前版本不支持其他 `action`，未知操作返回 400「不支持的操作：…」。

## 已知边界

- **内置对象不能删除**：6 个内置板块和 4 个内置模式不可删除（返回 400）。内置板块可改名、改说明、编辑条例；内置模式可改名、改说明、调整板块，「恢复默认板块」只还原板块成员，不会还原名称、说明或板块内容。
- **预设绑定是最后的兜底**：只要会话有私有作用域，或该 `cwd` 有项目作用域，预设绑定就完全不参与组合，也不会作为额外层叠加。没有会话层、没有项目层、预设也未绑定时才用全局层。
- **子代理不能单独配置**：对子代理调用 `saveScope`/`clearScope`（会话目标）会在校验阶段被拒绝（子代理保存返回 400），`state.meta.sessions` 也不列出子代理；子代理渲染时只继承其根会话的私有作用域（沿 `parentSession` 最多 16 层）。
- **已归档与会话存活限制**：已归档会话不能再保存私有配置（409），其私有配置在收到 `workspace/session-archived` 事件时立即删除并落盘；启动时按 `workspaceRegistry.archivedSessionIds` 再清理一次。存储里指向已不存在、也未归档的孤儿会话 id 仅在 `state.meta.orphanSessionIds` 暴露，可用 `removeSession` 或界面「移除」清掉；`clearScope` 和 `removeSession` 不校验会话是否存活。
- **`{{...}}` 不插值**：条例文本原样进入提示词，上下文以 `interpolate: false` 注册，`{{not_a_var}}` 之类的写法会按字面输出，不会被模板引擎替换。
- **只是提示词上下文贡献者**：插件不写会话日志、不追加会话消息、不注册工具，也不修改对话记录；它只向系统提示词提供一个动态上下文，并额外提供 `/api/persona-composer` 管理接口。
- **软开关是全局单一开关**：不存在按层或按会话的软开关；开启后 `SOFT_TEXT` 追加到所有来源最终文本的末尾，并与正文一起受 40,000 字符上限约束（截断时软文本保留）。
- **长度与容量上限**：最终提示词超过 40,000 字符会被截断（截断点尽量落在换行处，并带提示语）；存储文件超过 2 MiB 拒绝保存；每板块 400 条条例、单条条例 20,000 字符、最多 200 板块与 100 模式；超限请求返回 4xx 或相应错误文本。
- **项目目录按归一化键匹配**：大小写不敏感、斜杠统一；同一目录的不同拼写视为同一项目。
- **草稿不生效**：预览与注入都只读取已保存配置；页面上的未保存改动在保存前不会影响下一次模型步骤。配置保存后下一次模型步骤生效，无需重启。
- **组合失败静默降级**：渲染提示词时内部异常只记警告日志并返回空文本，不会让模型步骤失败；需要排查时查看宿主日志里的 `[persona-composer]` 前缀警告。
