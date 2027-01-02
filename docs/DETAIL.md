# 人格编排器（dsh-persona-composer）

把人格拆成可复用的板块和可单独启停的条例，按全局、项目、会话三层编排注入内容，在真正发送给模型前组合出最终的系统提示词；长任务途中还可按工具调用次数、上下文比例、反复思考多轮、重复调用、工具报错或混合规则追加一条简短的执守回铃，每条规则可独立启停并自定义注入内容。

## 版本要求

**最低支持 DSH `0.4.0` 系列（`0.4.0-alpha.1` 起），Node.js `^24.22.3 || >=26.13.1`。**

| 项目 | 要求 | 依据 |
| --- | --- | --- |
| DSH（清单声明） | `^0.4.0-alpha.1` | `package.json` 的 `engines.dsh`。DSH 加载插件时按 semver（含预发布）预检；`0.4.0` 系列从 `0.4.0-alpha.1` 起都在范围内，`0.3.0-rc.5` 及更早不在范围内。 |
| DSH（可加载下界） | `0.4.0-alpha.1` | 客户端固定读取冒号关联服务键 `remote:personaComposer`；`api-gateway` 从 `0.4.0-alpha.1` 起才产出 `remote:<ns>`，`0.3.0-rc.5` 及更早为 `remote.<ns>`，插件没有旧键回退。`0.4.0-rc.1` 之后的 `0.4.0-rc.2` 没有改动任何插件用到的接口。 |
| DSH（功能完整下界） | `0.4.0-alpha.2` | 该版新增 `workspace/session-deleted` 事件；`0.4.0-alpha.1` 删除会话时无法即时清理私有配置，只能等下次启动按归档集合清理。 |
| 协议包 peer | `0.4.0-rc.1` 起宿主才带 `cordis ~4.3.0` | 插件依赖 `@deepseek-ai/dsh-typert-protocol@0.4.0-rc.2`，其 peer 要求 `@deepseek-ai/cordis ~4.3.0` 与 `@deepseek-ai/dsh-error 0.4.0-rc.2`；`0.4.0-alpha.1`/`alpha.2` 宿主的 cordis 为 `4.2.2-alpha.3`/`4.2.2-alpha.4`。把插件装到 alpha 宿主时需同步换用对应版本的协议包，否则出现 peer 不匹配。 |
| Node.js（清单与宿主） | `^24.22.3 \|\| >=26.13.1` | `package.json` 的 `engines.node` 与 DSH 0.3.0-rc.5 至 0.4.0-rc.2 的 `engines.node` 一致；测试脚本使用 `--test-isolation=none`，需 Node 24+，验证环境为 Node 24.22.3。 |

补充说明：

- `0.4.0-alpha.1` 起即可加载运行（删除会话不即时清理），`0.4.0-alpha.2` 起功能完整；`0.4.0-rc.1` 与 `0.4.0-rc.2` 对插件所用接口没有改动，rc.2 只是协议包依赖的版本号。
- 若连 `remote:` 键名也不要求（需改代码并重打包），接口层面最早要到 `0.2.1-alpha.3`：该版起 `ctx.invocation.peer.principal` 与 `PromptContext.required`/`interpolate` 才同时具备；`0.2.1-alpha.2` 及更早缺少 `peer.principal`，所有者校验会让所有 Remote 调用返回 403，`0.2.1-alpha.1` 及更早还缺 `required`/`interpolate`。
- 上述下界来自对各版本官方源码、npm 运行时包与协议包的逐项对比，以及 `0.3.0-rc.5`、`0.4.0-alpha.1`、`0.4.0-alpha.2`、`0.4.0-alpha.3`、`0.4.0-rc.1`、`0.4.0-rc.2` 六个版本协议包的本地替换测试（159 项全部通过）；尚未在真实宿主中做端到端启动验证。

## 功能

- **动态注入**：宿主侧注册系统提示词上下文 `persona-composer:persona`（order 260，`interpolate: false`，`required: true`）。每次组装提示词时，按当前会话、工作目录和 Agent 预设重新计算文本；配置不变文本就不变，DSH 只在文本真正变化时追加新的运行时上下文消息。`required: true` 让它在关闭了可选运行时上下文的预设（如内置 `chat` 预设的 `includeRuntimeContext: false`）里依然生效。
- **4 种内置注入模式**：工作模式（Soul、身份、个性、用户、守则）、简易模式（Soul、身份、个性、用户）、角色扮演模式（Soul、身份、个性、用户、守则、约定）、自定义模式（空白底稿）。模式可改名、改说明、调整包含的板块与顺序，并用 `mode.clausesOn` 勾选本模式要注入的条例（只开关，不改写文本；默认空数组 = 一条都不启用）；内置模式可用「恢复默认板块」还原板块成员并清空 `clausesOn`，自定义模式可新建、删除。
- **板块与条例**：内置 6 个板块——Soul（我是谁：底色、身份与存在方式）、身份（与用户的关系、相处位置）、个性（说话口吻、反应方式、情绪表达）、用户（如何称呼、看待与对待用户）、守则（边界、底线，以及遇到情况时怎么做）、约定（重要但非硬性的长期约定）。另可新建自定义板块；每个板块下是若干条独立条例。所有内容编辑统一在「编辑」页进行，编排页每个板块行的「编辑」快捷入口会跳转到该页并选中对应板块；条例文本框随内容自动长高，拖动条例左上角把手可调整顺序，拖到上方其它板块标签可把条例转移到该板块（`id` 与文本保留，模式/作用域里的 `clausesOn` 引用继续有效）；每条卡片右上角的红色「×」删除单条。
- **条例默认全关（opt-in）**：作用域、模式、回铃内容都只记录 `clausesOn`（启用了哪些条例），空数组表示全部关闭。新建作用域、新建模式、内置模式、回铃默认内容一律一条都不勾；新加的条例也不会在任何地方自动选上。实际注入集合 = `scope.clausesOn ∪ mode.clausesOn`，界面显示与实际注入严格一致。
- **三层作用域**：全局层、项目层（按工作目录匹配）、会话私有层。每层各自选择注入模式、追加/排除板块、勾选条例，并决定是否叠加更下层。空人格层（不选模式、无增删/勾选/合并）不参与主层选择、不会遮挡下层，并作为 `ignored` 在预览中提示。
- **有序合并去重**：叠加时上层在前，同 id 的板块合并成一节，去空白后文本相同的条例只保留第一次出现。
- **预设绑定（仅兜底）**：Agent 预设可绑定一个注入模式；优先级为 会话层 → 项目层 → 全局层 → 预设，只有上面各层（含叠加）一条生效条例都没有时才使用预设。
- **软开关**：开启后在**非空人格**的最终提示词末尾追加固定的软破限段落（`SOFT_TEXT`），全局生效，不随层变化；空人格不会因为软开关而产生任何注入内容。
- **预览与统计**：一个「生效来源」区块按层展示实际注入来源（主层高亮、被跳过的空层列出并可清除），一个「最终提示词」区块展示全文并提供「复制提示词 / 复制 Markdown / 下载 .md」，另给字符/板块/条例/去重统计。预览查询对会话对象会同时带上该会话的 `cwd` 与预设。
- **Markdown 导出与导入**：生效组合可导出成完整 Markdown 文档（`# 人格设定`、`## 板块名`、`- 条例`，多行条例续行缩进两个空格）。header 的「导入」按钮展开导入面板（宿主 `importMarkdown` 动作）：先 `dryRun` 预览解析文档，再按板块勾选要入库的条例（默认全不勾）后确认。导入只追加被勾选的条例，**永不删除、永不改写已有条例，不改软开关、不改任何 `clausesOn` 与模式**；`targets` 可把文档板块并入指定现有板块，且只对已勾选板块生效。文档末尾的软破限段落只被识别为软文本（不作为条例导入），导入从不改变软开关。解析时 HTML 注释（`<!-- ... -->`）无论行首、行内还是跨行都从正文中移除，两侧正文按原顺序拼接；围栏代码与行内反引号代码里的 `<!--` 按字面保留，未闭合的注释会报错并拒绝导入（详见接口表中的 `importMarkdown`）。
- **长任务中途回铃（执守回铃）**：`store.reminder` 默认关闭（开关默认 `false`，间隔 8、压力 60%、重复/报错关、软提示关、六类规则全部关闭、内容不选任何板块）。回铃按全局 → 生效模式 → 项目 → 会话顺序做稀疏字段级覆盖（content 若出现则整体替换），可覆盖在 `store.reminder`、`modes[i].reminder`、`projects[key].reminder`、`sessions[id].reminder`；项目/会话回铃覆盖可独立存在于人格空层上。宿主监听 `tools/post-execute`、`agent/pre-step` 与 `session/event`，按当前会话解析出的回铃配置判断是否触发，在直接工具调用达到间隔、上下文占用达到阈值、连续相同调用或连续报错首次发生时，向模型请求追加一条带 `<system-reminder>` 定框的 `role: user` 执守摘要（只取回铃内容所选板块中未关闭条例的首句，身份/用户板块只提供一条称呼行，正文不超过 400 字符）。它不修改系统提示词与导出 Markdown，也不写入存储；子代理、嵌套调用、选中内容为空或关闭总开关时不回铃。
- **归档清理与子代理继承**：会话归档时立即删除其私有配置，启动时也会按归档集合清理；子代理不可单独配置，渲染时沿 `parentSession` 向上继承根会话的私有作用域。
- **原子持久化**：配置写入 `<DSH_HOME>/persona-composer/store.json`，临时文件 + 重命名原子替换；文件损坏时改名保留副本并回退默认配置。

## 使用

在 DSH **设置页**左侧新增的一栏 **「人格编排」** 中配置（页面标题与栏名同为「人格编排」）。页面顶部有六个标签页，从左到右：

| 标签页 | 作用 |
| --- | --- |
| **编排** | 编辑某层的实际注入：启用/关闭板块与条例。作用域部分：用分段切换选择「全局」「项目」「会话」；项目从已知项目里选或手动输入目录，会话从存活会话里选。选择「注入模式」下拉（含「不套用模式」），并按层提供叠加开关。列表展示这一层注入的板块与条例：在模式里的板块可标「本层排除」，不在模式里的板块位于「可追加的板块」区；展开板块后每条条例一个勾选框，勾选状态 = 作用域 ∪ 模式的合并结果，取消一个模式已勾的条例会同时把它从模式里移除。切到「不套用模式」会清空本层已勾选的条例。按钮有「保存此层」「按全局层填写」「清空此层」或「恢复全局默认」。若当前项目/会话保存了空人格层（且不含回铃覆盖），页面会显示空层提示与「清除此空层」按钮。 |
| **编辑** | 板块与条例内容的唯一编辑位置：顶部紧凑切换条选择板块、新建/删除板块、随内容自动长高的条例文本框、添加/删除/保存；拖动条例左上角把手调整顺序，拖到板块标签可把条例转移到其它板块（有未保存改动时不允许并给出提示）。编排页每个板块行的「编辑」快捷入口会跳转到本页并选中对应板块。 |
| **模式** | 顶部切换条列出全部模式并以「＋ 新建模式」结尾；下方编辑名称、说明（可选）与「包含的板块（按注入顺序）」——可上移、下移、移除，并从「可添加的板块」里加入板块；每个板块行可展开查看条例并勾选本模式要注入的条例（写入 `mode.clausesOn`，默认一条都不勾）。本页只启用/关闭，不提供条例文本编辑，也没有回铃入口。内置模式提供「恢复默认板块」（同时清空 `clausesOn`），自定义模式可「删除模式」。 |
| **预设** | 列出全部 Agent 预设（名称、id、说明），每行一个下拉：默认「跟随全局层（不单独绑定）」，或绑定到某个注入模式；选择后立即保存。生效顺序为 会话层 → 项目层 → 全局层 → 预设绑定：预设只兜底——上面各层（含叠加）一条生效条例都没有时才生效。 |
| **回铃** | 顶部切换「全局 / 模式 / 项目 / 会话」四层作用域：解析顺序为 会话 > 项目 > 生效模式 > 全局。全局保存完整配置（总开关默认关闭，工具间隔 8、压力 60%、重复/报错关、回铃软提示关、六类规则全部关闭，内容默认不选板块）；模式/项目/会话层为稀疏覆盖，无覆盖时只读显示实际继承值并提供「自定义设置」（保存当前生效完整配置）、「在此范围关闭回铃」（保存 `{ enabled: false }`）、「跟随上层」（清除该层覆盖）；有覆盖时显示完整表单与「保存此层回铃」「撤销改动」「在此范围关闭回铃」「跟随上层」。总开关打开后额外显示「触发规则」区：六类规则（工具调用次数、上下文比例、反复思考多轮、重复调用、工具报错、混合规则）各自有名称为 `启用规则：<规则名>` 的开关、阈值输入与独立的板块/条例内容选择器（只影响该规则，默认全不勾；混合规则提供五个条件勾选框及各自阈值，启用但未勾选任何条件时拒绝保存）；旧字段控件仍保留并与对应规则双向同步（every/pressure/onRepeat/onError 及旧内容选择器绑定 every 内容），一旦某条规则被编辑就以 `rules` 形式保存并隐藏旧的单一内容选择器。回铃内容区列出所有板块及勾选框，展开后逐条勾选条例（默认全不勾），全部不选时提示不会生成摘要。下方同时有「回铃时机预览」（随草稿列阈值规则，规则模式下逐条列出各规则开关与阈值）与「回铃内容与消息预览」（按当前草稿实时调用 `previewReminder`，显示来源、叠层链、是否关闭、定框后的 `<system-reminder>` 消息、字符数与截断提示；规则模式下按六条规则分别显示摘要）；字段无效时不发修改请求。 |
| **预览** | 选择预览对象「全局默认」「某个会话」「某个项目」「某个预设」；「末尾软破限」开关（role=switch，全局生效，改动即保存）。结果区分为「生效来源」（layer 列表、主层高亮、被跳过的空层与清除入口）、合并后的板块、统计、最终提示词（附「复制提示词 / 复制 Markdown / 下载 .md」，Markdown 不受 40,000 字符截断）与「刷新预览」。预览按**已保存**的配置计算。导入面板在页面 header，不在此页。 |

保存过程与生效时机：保存中与创建成功后页面顶部有状态横幅（错误为 role=alert）。所有改动写入存储后立即对下一次提示词组装可见——**保存后从下一次模型步骤起生效，无需重启**。预览同样读取已保存配置，不读草稿。回铃页的草稿不会参与判定，保存后下一次触发即使用新的回铃设置。

### header 的导入 Markdown 面板

页面 header 右侧固定有「导入」与「刷新列表」两个按钮；「刷新列表」只重新读取会话、项目和预设等元数据，保留当前窗口已加载的板块、条例与未保存草稿，不读取其他窗口或磁盘上的新内容。点「导入」（`aria-expanded`）在 header 下方展开完整面板，点面板里的「收起」或再点一次 header 按钮关闭。面板只调用宿主 `importMarkdown`，不碰草稿，也不读取预览对象：

- **固定说明**：面板顶部写明「导入只把板块和条例放进人格库，不会启用任何内容」。
- **文件选择**：`input type=file`，`accept=".md,.markdown,.txt,text/markdown,text/plain"`。选中后用 `file.text()`（不支持时退回 `FileReader`）读取，读出的文本填入下方文本框并提示「已读入 …（N 字符）」，同时清空文件框的值方便重选。读取失败在顶部提示「读取文件失败：」加错误信息，文本不变，也不发请求。
- **文本框**：多行输入，右上角实时显示字符数。改动文本会清空已解析的板块与勾选，并使旧预览失效。
- **预览导入**：文本为空白时只提示「请先选择 Markdown 文件或粘贴内容」，不发请求；否则调用 `personaComposer.action({ action: 'importMarkdown', markdown, pick: {}, dryRun: true })`。宿主据此只解析文档并返回 `report.sources`（每个来源带 `{ title, clauses, items: [{ index, text }] }`），不写盘。
- **两级勾选**：预览成功后出现「选择要导入的条例（默认全不勾）」区，每个文档板块一行：板块勾选框（勾上 = 全选该板块下全部条例）、标题、条例数、`<select>` 目标板块下拉（默认「按标题匹配 / 新建」，可改选任一现有板块）、展开按钮；展开后逐条列出条例勾选框，可只勾其中几条。目标板块映射只在被勾选的板块上生效，多个文档板块不能映射到同一个目标板块（前端立即拦截并提示）。
- **确认导入**：未勾选任何条例时按钮禁用；`text`、勾选集合或目标映射与最近一次预览不一致时同样禁用，并提示需要重新「预览导入」。点击后通过 `personaComposer.action` 提交 `{ action: 'importMarkdown', markdown, pick: { [文档板块标题]: [序号...] }, targets?, dryRun: false }`，宿主只把勾选到的条例追加进库。成功后展示「导入结果」，更新当前窗口配置并重新读取元数据。
- **清空**：文本、文件名、预览与报告都为空且不忙时禁用；点击后清空这些本地状态，不动已保存的配置。
- **报告**：第一行是汇总（新建/更新板块数、新增/跳过重复条例数），下面逐板块列出动作徽标（新建/合并/无变化）、板块标题、来源板块（映射时）与条例计数。
- **永不发生的副作用**：导入不删除或改写已有条例，不修改 `soft`、任何作用域的 `clausesOn` 或任何模式；新建的板块不加入任何模式。因此导入完成后所有地方的勾选不变，下一次模型步骤的提示词与导入前完全一致。同文本条例按去空白后的签名跳过并计入 `skipped`。
- **空 pick 的拒绝**：真实导入（`dryRun !== true`）在 `pick` 为空时抛 `PersonaError(400)`（「请先勾选要导入的条例。」），不会写盘；`dryRun: true` 允许空 `pick`，仅用于解析文档。

## 优先级与继承规则

组合函数 `composePersona(store, { sessionId, cwd, presetId })` 的真实顺序如下，命中一条即停止判断「主层是谁」：

1. **有非空会话私有作用域**：`sessionId` 命中 `store.sessions` 且该条目不满足「空层」→ 主层取会话层。仅当该层 `merge.project === true` 且 `cwd` 对应目录存在非空项目作用域时叠加项目层；仅当 `merge.global === true` 时叠加全局层。叠加的层序为 会话层 → 项目层 → 全局层（项目层自己的 `merge.global` 在这里不再起作用）。
2. **否则有非空项目作用域**：`cwd` 归一化后命中 `store.projects` 且该条目非空 → 主层取项目层。仅当项目层 `merge.global === true` 时再叠加全局层，层序为 项目层 → 全局层。
3. **否则取全局层**（归一化后的存储总有全局层，默认是工作模式）。
4. **预设只兜底**：按 1–3 算出的层（含叠加）合并后有效条例数为 0，且解析出的 Agent 预设 id 在 `store.presets` 中有绑定、该模式仍存在 → 追加一个 `preset` 层作为实际来源（`source`/`strategy` 为 `preset`，`modeId` 取预设绑定的模式）；否则预设完全不参与组合。

「空层」判定由 `isEmptyScope(scope)` 给出：`modeId` 为空且 `added`/`removed`/`clausesOn` 都为空且 `merge.project`/`merge.global` 都非 `true`（忽略独立存在的 `reminder` 覆盖）。会话层与项目层在合成前先做这个判定；命中的空条目不会成为主层、不会遮挡下层，并在 `composePersona` 结果里以 `ignored: [{ kind, label, reason: 'empty' }]` 报告。全局层仍作为最后的兜底。

层的解析细节：

- **层内生效板块**：取该层 `modeId` 模式的板块顺序，去掉该层 `removed` 里的，再按 `added` 的顺序追加（去重、只保留仍存在的板块）。`modeId` 为空时只有 `added` 里的板块。保存作用域时，`added` 中与所选模式重复的条目会被丢弃，`removed` 中不属于所选模式的条目会被丢弃。
- **层内生效条例**：只取生效板块下的条例；条文必须文本非空，且条例 id 在「生效集合」里——`生效集合 = scope.clausesOn ∪ mode.clausesOn`（`modeId` 为空时只有前者）。
- **合并去重**：按层序从主层到下层遍历。板块按 id 合并到第一次出现的那一节，下层的新条例追加在后面；条例按「去空白并折叠连续空白」后的文本在全部层间去重，只保留先出现的一条（因此会话层与全局层写同一句只注入一次）。没有任何生效条例的板块不输出、也不计入统计。`dedupedBlocks` 记录后续层里重复遇到的板块次数，`dedupedClauses` 记录因空文本或重复而被丢弃的条例条数。
- **输出格式**：`# 人格设定` 开头，每个板块一节 `## 板块名`，每条条例一行 `- 条例文本`（多行条例的续行缩进两个空格），节与节之间空一行。没有任何生效条例时基础文本为空。`composePersona` 结果同时带 `text`（受 40,000 字符上限约束的提示词）与 `markdown`（不截断的完整文档；开启软开关且基础文本非空时在末尾空行后接 `SOFT_TEXT`）。
- **软文本与截断**：开启软开关且基础文本非空时，在基础文本末尾以空行接上 `SOFT_TEXT`；基础文本为空（没有任何生效条例）时 `text` 与 `markdown` 都为空串，**不注入软文本**。最终文本超过 40,000 字符时：保留软文本与截断说明「（人格提示词超过 40000 字上限，已截断后续内容。）」，把基础文本截到剩余长度并尽量退到最后一个换行处，返回 `truncated: true`。
- **预设解析（渲染时）**：先取 `agentPresets.composedPreset(agent.ctx)`，再取会话记录的预设（`agentPresets.presetForSession(session)`，回退 `header.agentPreset`），再回退 `context.presetId`。绑定的模式只有在规则 4（兜底）才会被使用。
- **工作目录与项目键**：渲染时 `cwd` 取上下文传入值，但会话 `header.cwd` 为非空字符串时优先用它。项目键把反斜杠转 `/`、折叠连续 `/`、转小写、去掉末尾 `/`（盘符根如 `d:/` 保留末尾 `/`），所以同一目录的不同写法视为同一项目。
- **子代理继承**：渲染时，会话 header 满足 `origin === 'subagent'`、`parentSession` 非空或 `delegationDepth > 0` 任一条件即视为子代理。宿主沿 `parentSession` 向上（最多 16 层）找到第一个非子代理会话，用它的 id 查会话私有作用域；链断掉或找不到时视为没有会话私有作用域，按上面规则 2–4 走。子代理不能拥有自己的会话层。
- **接口预览的查询解析**：三个读取方法使用查询对象 `{ sessionId?, cwd?, presetId? }`。指定 `sessionId` 且可读取会话信息时，缺少 `cwd` 或 `presetId` 会从会话补全。预览结果与正式注入使用同一个组合函数。

## 配置与存储

- **位置**：默认 `<DSH_HOME>/persona-composer/store.json`。`DSH_HOME` 环境变量（去空白后非空）优先，否则为 `~/.dsh`。宿主插件配置项 `statePath` 可覆盖为任意路径（`path.resolve` 后使用）。
- **文件结构**：JSON 对象，`version: 2`，字段 `blocks`、`modes`、`presets`、`global`、`projects`、`sessions`、`soft`、`reminder`。全局层默认 `{ modeId: 'mode-work', added: [], removed: [], clausesOn: [] }`；默认存储包含 6 个内置板块（无条例）、4 个内置模式（每个带 `clausesOn: []`）、空的 `presets`/`projects`/`sessions`、`soft: false`，以及 `reminder: { enabled: false, every: 8, pressure: 0.6, onRepeat: false, onError: false, softHint: false, content: { blocks: [], clausesOn: [] } }`。回铃覆盖可稀疏存在于 `modes[i].reminder`、`projects[key].reminder`、`sessions[id].reminder`，仅保留提供的合法字段；归一化会裁掉指向已删除板块/条例的回铃内容引用。
- **v1 → v2 迁移**：读到 `version < 2` 的数据时，把每个模式 / 作用域 / 回铃内容的 `clausesOff` 换算成 `clausesOn = 该组有效板块的全部条例 id − clausesOff − 旧模板启用（enabled:false）的条例`；`modeId: null` 的旧作用域按同一公式（有效板块 = `added` 去重后仍存在的板块）。迁移只做一次，迁移后新增的条例不在任何 `clausesOn` 里，天然默认关闭；已有配置的注入结果保持不变。
- **原子写与并发**：写临时文件 `<store>.tmp-<pid>-<时间戳>(-随机数)` 后重命名覆盖目标，目录自动创建；写盘成功后才替换内存状态。所有修改经由宿主内部队列串行执行，序列化后带 2 空格缩进并以换行结尾。
- **大小上限**：序列化后的配置超过 2 MiB（`MAX_STORE_BYTES` = 2,097,152 字节）时拒绝保存，提示「人格配置数据超过大小上限（2097152 字节），未能保存。」；`personaComposer.action` 的 JSON 参数上限为 2 MiB + 64 KiB。插件拒绝超限操作时，`error.details.status` 为 `413`；DSH 共享连接自身的限制仍适用。
- **损坏回退**：文件不存在（ENOENT）直接用默认配置；读取失败记警告日志后用默认配置；JSON 解析失败或根节点不是对象时，把原文件改名为 `<store>.corrupt-<时间戳>`（尽力而为，失败也不阻塞）并回退默认配置。`version` 小于 2 但根节点是对象时按 v1 规则迁移并保留可识别字段。
- **归一化与上限**：提示词上限 40,000 字符；板块总数最多 200（含 6 个内置）；每板块条例最多 400 条；单条条例文本最多 20,000 字符（首尾去空白、行尾空白清理）；模式最多 100 个（含 4 个内置）；板块名称最多 120 字符，板块说明最多 500 字符；模式名称最多 80 字符，模式说明最多 300 字符；项目作用域最多 500 条，会话作用域最多 5,000 条；预设标识最长 200 字符；项目目录最长 1000 字符。板块/条例 id 需匹配 `[A-Za-z0-9_-]{1,100}`，新建时由宿主生成 `blk-`、`cl-`、`mode-` 加 10 位十六进制随机字符。回铃设置归一化时逐字段容错：`enabled`/`onRepeat`/`onError`/`softHint` 只收布尔值（`softHint` 非布尔或缺失时回落 `false`），`every` 是 1–200 的整数，`pressure` 是 0.3–0.9 的有限数并四舍五入到两位小数（界面显示为 30–90 的整数百分比），`content` 为 `{ blocks: [板块 id], clausesOn: [条例 id] }`（去重保序，空数组表示不启用任何条例）；可选的 `rules` 为六类规则的完整映射（`every`/`pressure`/`loops`/`repeat`/`error`/`mixed`），每条规则归一化为 `{ enabled, ...阈值, content }`，其中 `loops.rounds`（以及 `mixed.rounds`）为 2–20 的整数，`mixed.conditions` 为五个布尔条件（`every`/`pressure`/`loops`/`repeat`/`error`）；旧配置没有 `rules` 时结果保持旧形状，不回填该键。缺失或非法的字段各自回退默认值，不会让整个存储失效。

## 任务途中回铃（执守回铃）

- **配置与校验**：`setReminder(store, input)` 只接受 `enabled`、`onRepeat`、`onError`、`softHint`（布尔）、`every`（1–200 的整数）、`pressure`（0.3–0.9 的有限数，保存时保留两位小数）、`content`（`{ blocks?: [板块 id], clausesOn?: [条例 id] }`，整体替换，引用的 id 必须存在），以及可选的 `rules`（对象，键只能是 `every`/`pressure`/`loops`/`repeat`/`error`/`mixed`；每条规则可含 `enabled`（布尔）、`content`（同结构，引用必须存在）与对应阈值：`every.every` 1–200、`pressure.pressure` 0.3–0.9、`loops.rounds` 2–20、`mixed.every`/`mixed.pressure`/`mixed.rounds` 同范围、`mixed.conditions` 只收五个布尔条件）；可以只给部分字段；未知字段、错误类型或越界值抛 `PersonaError(400)`。它把补丁合并到归一化后的全局 `store.reminder`，不改原对象，返回 `{ store, reminder }`：当旧配置没有 `rules` 且补丁也不含 `rules` 时保持旧形状；只要原配置或补丁含 `rules`，结果即带完整六类 `rules` 并把顶层旧字段镜像为 `every=rules.every.every`、`pressure=rules.pressure.pressure`、`onRepeat=rules.repeat.enabled`、`onError=rules.error.enabled`、`content=rules.every.content`。旧字段补丁映射到对应规则（`every`/`pressure`/`onRepeat`/`onError`），旧 `content` 补丁应用到所有规则的 `content`；`rules` 补丁按规则逐字段稀疏合并（`mixed.conditions` 也是逐条件合并）。`saveReminderScope(store, target, input)` 负责其它作用域：`target` 为 `{ kind: 'global' }` 时委托 `setReminder`；`{ kind: 'mode', modeId }`、`{ kind: 'project', cwd }`、`{ kind: 'session', sessionId }` 时 `input` 为稀疏补丁（只保存提供的合法字段，含稀疏 `rules`），`input: null` 清除该层覆盖（跟随上层）；保存项目/会话覆盖时若条目不存在会按空人格层创建，会话条目遵循与人格相同的权限（已归档/已结束/子代理由宿主拒绝）。`resolveReminder(store, { sessionId, cwd, presetId, target?, modeId? })` 按 默认 → 全局 → 生效模式 → 项目 → 会话 合并（`content` 整体替换，`rules` 按规则逐字段合并；旧配置经 `resolveReminderRules` 派生六类规则），返回 `{ config, source, layers, effectiveModeId, effectiveModeName, strategy }`：生效模式取人格层级（会话 → 项目 → 全局 → 预设兜底）中最上层非空 scope 的 `modeId`；不影响人格合并标志，可解析出独立存在于空人格层上的回铃覆盖；`target` 可把叠层限制到指定作用域（`global`/`mode`/`project`/`session`）供回铃页即时预览。`previewReminder(store, options)` 在此基础上可再叠加未保存草稿 `draft`（同补丁结构，最高优先级），返回 `{ source, layers, config, effectiveModeId, effectiveModeName, summary, message, chars, hasRules, truncated, enabled, rules, rulePreviews }`，其中 `rules` 是解析后的完整六类规则映射，`rulePreviews` 是按规则类型给出的 `{ enabled, hasRules, message, chars, truncated }`（按该规则自己的 `content` 生成摘要，顶层 `summary`/`message` 仍沿用 `config.content` 即 every 规则内容），不写盘。`normalizeReminder` 是读取/迁移时的容错函数，不会抛错；删除板块/条例时各规则 `content` 的引用也会同步裁掉。回铃配置不参与 `composePersona`、`/preview` 或导出 Markdown。
- **执守摘要 `extractConductSummary(store, options)`**：按该上下文解析出的回铃 `content`（或显式传入的 `reminderConfig`）取所选板块，不再按板块标题猜测守则；未勾选的板块不会进入摘要。`identity` 与 `user` 板块不生成正文小节，只用于提供至多一条含「称呼」「叫我」或「叫他」的称呼行（仅当它们被勾选时；若没有任何其它正文小节则整条摘要为空，不会只靠称呼行）。每条选中条例的 id 必须在 `content.clausesOn` 中；每条例只取首个非空行，去掉标题井号、列表/引用/编号符号与强调包装；在第一个 `。！？!?`（连同其后的引号或右括号）处截断，没有中文句末标点时才看英文 `.` 后跟空白或行尾；清理多余空白和首尾 Markdown 强调后若超过 60 字符，截到前 60 字符并去掉末尾顿挫标点再加 `…`。同一摘要里按忽略空白差异后的文本去重，保持所选板块与条例顺序。**仅当全局软开关开启且解析后的 `reminder.softHint === true`（默认 `false`）同时成立时**才附上 `REMINDER_SOFT_HINT`；`softHint` 关闭时即使全局 `soft` 为 `true` 也不附（返回对象的 `soft` 字段仍如实等于全局 `store.soft === true`）。附带时 `REMINDER_SOFT_HINT` 同样计入 400 字符上限，`fits` 预留其长度后再决定保留多少条守则。正文以 `REMINDER_PREFIX` 开头，以 `【板块名】` 分节、每条以 `- ` 开头；超出长度时丢弃靠后的句子并加一行 `（其余守则从略）`，最后固定以 `REMINDER_TAIL` 结尾。总长度（含前后缀、称呼句、软提示与省略说明）不超过 400 字符。返回 `{ text, sections, chars, hasRules, soft, truncated }`；没有任何正文条例时 `text` 为 `""`、`hasRules` 为 `false`。
- **消息定框**：`renderReminderMessage(summaryOrText, reason)` 接受摘要对象或纯字符串，去掉首尾空白后返回 `<system-reminder>\n<body>\n</system-reminder>`；空正文返回 `""`。正文不随 `reason` 改变，`reason` 只影响宿主消息的 `source.summary`。宿主生成的通知消息形状为 `{ id: <uuid>, role: 'user', content: [{ type: 'text', text: <定框后的摘要> }], source: { kind: 'persona-reminder', form: 'notice', summary: '任务途中回铃：<原因>' } }`，原因标签分别为 `every` 工具间隔、`pressure` 上下文压力、`repeat` 重复调用、`error` 工具报错、`loops` 多轮思考、`mixed` 混合规则。通知不写入会话日志或 `store.json`，也不在下一轮被当作真人输入；`source.kind === 'persona-reminder'` 同时用于识别「本轮已有回铃」。
- **直接工具调用计数（`tools/post-execute`）**：只统计 `exec.parent === undefined` 且会话不是子代理的直接工具调用；按该会话解析出的回铃配置判断，关闭总开关或会话为子代理时直接跳过；规则由 `resolveReminderRules` 给出（旧配置派生六类规则）。每个 agent 独立保存 `count`、`lastKey`、`repeat`、`errorStreak`、`rounds`、`pressureTurn`。每次计入时 `count += 1`；以工具名与参数生成的规范化键（参数键顺序不影响）与 `lastKey` 相同则 `repeat += 1`，否则 `lastKey = key`、`repeat = 1`；`result.isError === true` 时 `errorStreak += 1`，否则清零。工具事件只评估工具侧规则，候选按优先级排列：`rules.error.enabled` 且本次为错误且 `errorStreak === 1`（`error`）→ `rules.repeat.enabled` 且 `repeat >= 2`（`repeat`）→ `rules.every.enabled` 且 `count >= rules.every.every`（`every`）。对每个候选使用该规则自己的 `content` 懒生成执守摘要；内容为空/无正文的规则跳过并继续尝试下一候选，最多生成一条通知，作为 `additionalContexts` 的第一项并排在下游已有附加上下文之前。发出回铃后 `count`、`lastKey`、`repeat`、`rounds` 重新开始，`errorStreak` 保留到下一次成功调用或重置事件。重复调用与报错可在达到工具间隔之前先触发；连续报错只有第一次由 `error` 规则触发，后续是否因 `repeat` 触发取决于重复调用规则开关。若没有任何候选产出正文，工具计数仍会累计但本次不注入。
- **上下文比例、多轮思考与混合规则（`agent/pre-step`）**：监听以 `{ prepend: true }` 注册，先等待下游决策；只有 `decision.kind === 'enter'`、`payload.signal` 未中止、会话非子代理且总开关开启时才继续。每次进入 pre-step（等待下游且非中止后）`rounds += 1`，用于「反复思考多轮」与混合规则的 `loops` 条件；步骤之间无工具调用也会累计。候选规则按优先级评估：`mixed`（启用、至少勾选了一个条件且所选条件全部满足；`every` 看 `count >= mixed.every`，`pressure` 看当前读数比例 `>= mixed.pressure`，`loops` 看 `rounds >= mixed.rounds`，`repeat` 看 `repeat >= 2`，`error` 看 `errorStreak > 0`）→ `pressure`（启用且未在本 `payload.turn` 发过，读数比例 `>= rules.pressure.pressure`）→ `loops`（启用且 `rounds >= rules.loops.rounds`）。读取 `tokenMeter.contextPressure(session)` 返回的 `pressureTokens` 与 `contextWindow`（都必须为有限数且 `contextWindow > 0`）；读数只在需要时读取一次；取不到、读数非法或内部异常时相关依赖比例的条件视为不满足，不影响模型步骤。每个候选使用对应规则自己的 `content` 生成摘要，内容为空的规则跳过并尝试下一候选；命中后作为 `decision.messages` 的末项追加在本次将进入的消息之后。`mixed` 或 `pressure` 发出时记录该 `payload.turn` 已用掉每轮一次的标记（`pressureTurn`）；本轮 `payload.messages` 或 `decision.messages` 里已经带有 `source.kind === 'persona-reminder'` 的消息时不重复注入。发出任何回铃后 `count`、`lastKey`、`repeat`、`rounds` 重置；每轮一次的标记在真人新消息后清除。未启用 `mixed`/`loops` 且该轮已发过压力回铃时，直接返回不再读取读数。
- **重置与隔离**：`agent/pre-step` 检查 `payload.messages` 与 `decision.messages` 时，只要发现任意 `source.kind === 'user'` 的真人消息，就把该 agent 的工具计数、重复链、报错连击、思考步数 `rounds` 和压力轮次标记全部清零；插件自己的 `persona-reminder` 永远不触发这次重置。`session/event` 收到 `compaction/summary`、`compaction/prune` 或 `compaction/end` 时，清零该会话下已登记 agent 的工具计数、重复链、报错连击与思考步数，但保留压力轮次标记；其他事件不影响计数。子代理会话与嵌套调用既不计数也不注入。计数只存在进程内存（agent 用 `WeakMap`），不持久化；重启或重载插件后重新计数。

## Remote

设置页通过 DSH 的共享 Remote Gateway 调用三个普通方法（一次调用、一次返回）。插件不注册自定义 HTTP 路由或 Remote 流，也不监听额外端口。连接准入由 DSH 负责；插件在宿主端另行检查调用者是否为 `owner`，非所有者不能读取人格文本、会话/项目元数据或保存配置。

客户端收到 `{ ok: true, value }` 或 `{ ok: false, error }`。下面所说的返回值指成功分支的 `value`；业务错误的数字（如 400、404、409、413）位于 `error.details.status`，不是 HTTP 响应状态。网关对方法、参数或访问的拒绝使用 DSH 自身的 Remote 错误码。

前两个读取方法都接受一个 `query` 参数：`{ sessionId?: string, cwd?: string, presetId?: string }`。没有查询条件时，客户端传 `{}` 或显式传 `undefined`。若提供可识别的会话 id，宿主会从会话补全缺少的工作目录和预设。

### `personaComposer.getState(query)`

返回 `{ store, meta, preview }`：

- `store`：完整归一化后的存储。
- `meta`：`sessions`（仅存活、非子代理、未归档的会话，字段 `id`、`title`、`cwd`、`presetId`）、`presets`（`id`、`name`、`description`；`agentPresets` 服务不可用时回退为已绑定预设的 id 列表）、`projects`（`key`、`cwd`，来自已存项目层、存活会话目录与 `workspaceRegistry.list()`）、`archivedSessionIds`、`orphanSessionIds`（存储里有会话配置、但既不在存活列表也不在归档列表里的会话 id）、`softText`、`reminder`（归一化后的全局回铃完整设置；模式/项目/会话覆盖在 `store` 对应条目上）、`version`（不下发服务端文件系统绝对路径 `statePath`）。
- `preview`：仅当解析出非空的 `sessionId`、`cwd` 或 `presetId` 时计算（`composePersona` 结果），否则为 `null`。

### `personaComposer.preview(query)`

返回 `composePersona` 结果：`text`（最终提示词，空人格为 `""`）、`markdown`（完整 Markdown 文档，不截断）、`truncated`、`soft`、`source`（`session`｜`project`｜`preset`｜`global`｜`none`）、`strategy`（同 `source`）、`presetId`、`presetModeId`、`layers`（每层 `kind`、`label`、`modeId`、`modeName`、`merged`、`blocks` 板块标题、`clauses` 条例数）、`ignored`（被跳过的空层 `[{ kind, label, reason: 'empty' }]`）、`blocks`（合并后每个有内容的板块 `id`、`title`、`clauses`、`sources`）、`stats`（`chars`、`baseChars`、`blocks`、`clauses`、`dedupedBlocks`、`dedupedClauses`）。

### `personaComposer.action(body)`

`body` 必须是可无损传输的 JSON 对象，`action` 字段指定操作。下面列出支持的操作及返回值；有实际改动时，宿主先落盘再返回完整的 `store`：

| action | 请求字段 | 行为与返回 |
| --- | --- | --- |
| `saveBlock` | `input: { id?, title, description?, clauses?: [{ id?, text }] }`（也接受 `block`、`value` 或把字段直接放在请求体顶层） | 新建（不带 `id`，最多 200 个板块）或更新（带 `id`，不存在返回 404）。`title` 必填，1–120 字符；`clauses` 最多 400 条，每条文本必填且不超过 20,000 字符（条例不再有 `enabled` 字段，传入也会被忽略）；更新时省略 `clauses` 则保留原条例。条例 `id` 与其他板块冲突返回 409。返回 `{ store, block }`。 |
| `deleteBlock` | `id`（或 `blockId`） | 删除自定义板块并清理所有模式、作用域中对该板块及其条例的引用；内置板块返回 400。返回 `{ store }`。 |
| `moveClauses` | `fromBlockId`、`toBlockId`、`clauseIds: [条例 id]`（也接受包在 `input` 或 `move` 里） | 把来源板块里的所选条例移到目标板块：两个板块必须存在且不同（不存在返回 404），`clauseIds` 非空且都属于来源板块，目标板块移入后不得超过 400 条；条例保留原 `id` 与文本，按来源顺序追加到目标板块末尾。返回 `{ store, moved: [条例 id], from: 来源板块, to: 目标板块 }`。 |
| `saveMode` | `input: { id?, name, description?, blocks: [板块 id], clausesOn?: [条例 id] }`（也接受 `mode`、`value` 或顶层字段） | 新建（不带 `id`，最多 100 个模式）或更新。`name` 必填、不超过 80 字符、与现有模式重名（不区分大小写）返回 400；`blocks` 里的板块必须存在，去重并按给定顺序保存；`clausesOn` 为模式启用的条例（空数组 = 一条都不启用），条例必须存在，缺省时新建为空、更新时保留原值；更新时省略 `description` 不改原说明，模式上已有的 `reminder` 覆盖保持不变。返回 `{ store, mode }`。 |
| `deleteMode` | `id`（或 `modeId`） | 仅能删除未被引用的自定义模式；内置模式返回 400；仍被全局层、项目层、会话层或预设绑定时返回 400 并列出引用方（最多 5 个）。宿主随后把任何悬空的模式引用（防御性）修复为未选择模式。返回 `{ store }`。 |
| `resetBuiltinMode` | `id`（或 `modeId`） | 仅接受 4 个内置模式 id；把该模式包含的板块恢复为内置默认列表并清空 `clausesOn`，名称、说明与 `reminder` 覆盖不变。返回 `{ store, mode }`。 |
| `saveScope` | `target: { kind: 'global' }` ｜ `{ kind: 'project', cwd }` ｜ `{ kind: 'session', sessionId }`，`scope: { modeId, added?, removed?, clausesOn?, merge? }`（也接受顶层 `kind/cwd/key/sessionId` 与 `scope`/`value`/`input`/平铺字段） | 保存某层配置。`modeId` 为已存在的模式 id 或 `null`；`added`、`removed`、`clausesOn` 中每个 id 都必须存在，否则 400。非全局层 `merge` 只保留布尔值（`project` 仅会话层有效，`global` 各层有效）；全局层不存 `merge`。会话目标额外校验：已归档返回 409、不存在或已结束返回 404、子代理返回 400。返回 `{ store, scope }`，项目层另带归一化后的 `key`。 |
| `clearScope` | `target` 同上 | 全局层恢复默认 `{ modeId: 'mode-work', added: [], removed: [], clausesOn: [] }`（全局回铃 `store.reminder` 保留）；项目/会话层清空人格字段并保留其独立回铃覆盖 `reminder`，若条目没有人格设置也没有回铃覆盖则删除该条目。返回 `{ store }`。 |
| `savePreset` | `presetId`（别名 `preset`、`agentPreset`、`id`）与 `modeId`（缺失时取 `mode`，都没有则视为取消绑定） | `presetId` 去空白后 1–200 字符；`modeId` 为 `null`、`""` 或未提供任何模式字段时删除绑定，否则必须是已存在的模式。返回 `{ store }`。 |
| `setSoft` | `enabled: boolean`（非布尔时回退取 `value`） | 设置全局软开关，非布尔值返回 400。返回 `{ store }`。 |
| `setReminder` | `input: { enabled?, onRepeat?, onError?, softHint?, every?, pressure?, content?: { blocks?, clausesOn? }, rules?: { every?, pressure?, loops?, repeat?, error?, mixed? } }`（也接受 `reminder`、`value` 对象，或把字段直接放在请求体顶层） | 严格校验并部分更新全局回铃设置：布尔开关（含 `softHint`）只收布尔值，不改动全局 `store.soft`；`every` 为 1–200 的整数；`pressure` 为 0.3–0.9 的有限数（保存时四舍五入到两位小数）；`content` 整体替换，`clausesOn` 为启用的条例（空 = 不启用），引用的板块/条例必须存在；`rules` 的键只能是六类规则，每条规则只收 `enabled`（布尔）、`content`（同结构，引用必须存在）与各自阈值（`every` 1–200、`pressure` 0.3–0.9、`rounds` 2–20、`mixed.conditions` 五个布尔条件），未知类型/字段/越界值返回 400。原配置或补丁含 `rules` 时输出完整六类 `rules` 并镜像顶层旧字段；旧字段补丁映射到对应规则，旧 `content` 补丁应用到全部规则。缺省字段保持原值，落盘并返回 `{ store, reminder }`。 |
| `saveReminderScope` | `target: { kind: 'global' }` ｜ `{ kind: 'mode', modeId }` ｜ `{ kind: 'project', cwd }` ｜ `{ kind: 'session', sessionId }`，`input`（别名 `reminder`/`value`，或把字段直接放顶层） | 保存某层回铃覆盖：全局委托 `setReminder`；模式/项目/会话只保存提供的合法字段为稀疏覆盖（含稀疏 `rules`，按规则逐字段合并）并返回该覆盖（`null` 表示清空覆盖回到跟随上层）；`input: null` 清除覆盖（项目/会话若清空后既无人格设置也无回铃则移除条目）。会话目标与 `saveScope` 同样校验存活/归档/子代理。返回 `{ store, reminder }`（模式/项目/会话的 `reminder` 为该层稀疏覆盖或 `null`）。 |
| `previewReminder` | `target?` 同 `saveReminderScope`，或 `session`（别名 `sessionId`）、`cwd`（别名 `path`）、`preset`（别名 `presetId`）、`modeId`，以及可选 `draft`（未保存的回铃补丁，可含 `rules`） | 只读预览，不写盘：按上下文/目标解析回铃配置并叠加 `draft`，返回 `{ source, layers, config, effectiveModeId, effectiveModeName, summary, message, chars, hasRules, truncated, enabled, rules, rulePreviews }`，其中顶层 `message` 是带 `<system-reminder>` 定框的文本（沿用 `config.content`，无可注入内容时为 `""`），`chars` 为摘要正文字符数；`rules` 为解析后的完整六类规则，`rulePreviews[type]` 为该规则自己的 `{ enabled, hasRules, message, chars, truncated }`。 |
| `removeSession` | `sessionId`（或 `id`） | 删除指定会话的私有配置；不存在时不做改动，返回 `{ store, removed: false }`，删除成功返回 `removed: true`。 |
| `importMarkdown` | `markdown`（别名 `text`；空白或非字符串返回 400），`pick: { [文档板块标题]: [条例序号...] }`，可选 `dryRun: boolean`、`targets: { [文档板块标题]: 现有板块 id }` | 只把**被勾选的条例**追加进人格库：`## 标题` 为板块名（无标题时用「导入的人格」），`- 条例` 为条例；`pick` 里的序号对应该板块解析出的条例下标，未列出的板块/条例一律跳过。同名板块（不区分大小写）默认合并并跳过重复文本，`targets` 可把某文档板块并入指定现有板块（只对已勾选板块生效；目标不存在返回 404，两个文档板块写入同一目标板块返回 400）。**导入永不删除或改写已有条例，不修改 `soft`、任何 `clausesOn` 或任何模式**，新建板块不加入模式。解析时 HTML 注释（`<!-- ... -->`）无论行首、行内还是跨行都从正文中移除，两侧正文按原顺序拼接；围栏代码与行内反引号代码里的 `<!--` 按字面保留；未闭合的注释返回 400「Markdown 注释未闭合，无法导入。」。`dryRun: true` 时允许空 `pick`，只解析并返回 `report.sources`（不写盘、不 emit）；真实导入（`dryRun !== true`）在 `pick` 为空时返回 400「请先勾选要导入的条例。」。文档超过 500,000 字符、单条条例超过 20,000 字符、空文档或没有任何条例均返回 400。返回 `{ store, report }`（`dryRun` 时另带 `dryRun: true`）；`report` 含 `sources`（每个来源 `{ title, clauses, items: [{ index, text }] }`）、`blocks`（每行 `id`、`title`、`action`（`created`/`merged`/`unchanged`）、`builtin`、`added`、`skipped`、`kept`、`total`；映射命中的行另带 `mapped: true` 与 `sourceTitle`）、`createdBlocks`、`updatedBlocks`、`addedClauses`、`skippedClauses`。 |

当前版本不支持其他 `action`，未知操作返回 400「不支持的操作：…」。

## 已知边界

- **内置对象不能删除**：6 个内置板块和 4 个内置模式不可删除（返回 400）。内置板块可改名、改说明、编辑条例；内置模式可改名、改说明、调整板块与模式级条例勾选，「恢复默认板块」只还原板块成员并清空 `clausesOn`，不会还原名称、说明或板块内容。
- **预设绑定是最后的兜底**：先按会话 → 项目 → 全局（含叠加）算出人格层；只有这些层合并后一条生效条例都没有时，绑定预设才会作为额外层生效，否则预设完全不参与组合。
- **子代理不能单独配置**：对子代理保存私有配置会被拒绝（400），`getState` 返回的 `meta.sessions` 也不列出子代理；子代理渲染时只继承其根会话的私有作用域（沿 `parentSession` 最多 16 层）。
- **已归档与会话存活限制**：已归档会话不能再保存私有配置（409），其私有配置在收到 `workspace/session-archived` 事件时立即删除并落盘；启动时按 `workspaceRegistry.archivedSessionIds` 再清理一次。会话被删除时（`workspace/session-deleted`，载荷为 `sessionIds` 数组，重复 id 去重、畸形载荷忽略）批量删除对应私有配置并落盘。归档与删除两条清理路径的落盘失败回退都只在写队列内发布内存快照，不再于队列外赋值，避免旧快照覆盖后续变更。`getState` 返回的 `meta.orphanSessionIds` 列出存储里指向已不存在、也未归档的孤儿会话 id，可用 `removeSession` 或界面「移除」清掉；`clearScope` 和 `removeSession` 不校验会话是否存活。删除监听把清理 promise 交回 Host：官方 `announceDeletion` 以 `ctx.parallel('workspace/session-deleted', { sessionIds: gone })` 派发，只报确认消失的子集、不等待监听但会记录 rejection，因此交回 promise 才能让清理失败在 Host 侧可见；空载荷与畸形载荷不产生 promise。官方删除不派发 `workspace/session-archived`，这条监听是删除清理的唯一入口。
- **`{{...}}` 不插值**：条例文本原样进入提示词，上下文以 `interpolate: false` 注册，`{{not_a_var}}` 之类的写法会按字面输出，不会被模板引擎替换。
- **只贡献提示词与运行时回铃**：插件不写会话日志、不注册工具，也不修改已存的对话记录；设置页另通过共享 Remote 管理配置。只有在回铃开启且命中条件时，才通过钩子返回值临时附加一条 `source.kind === 'persona-reminder'` 的用户通知（工具执行后放入 `additionalContexts`，模型步骤前放入 `decision.messages`），不写盘，也不会出现在提示词预览与 Markdown 导出中。
- **软开关是全局单一开关**：不存在按层或按会话的软开关；开启后 `SOFT_TEXT` 追加到**非空**人格最终文本的末尾（空人格不注入任何内容），并与正文一起受 40,000 字符上限约束（截断时软文本保留）。
- **回铃通知与人格注入相互独立**：回铃不修改系统提示词、作用域组合或导出内容；每条规则的回铃内容按该规则解析后的 `reminder.rules[type].content` 选择板块与条例（旧配置无 `rules` 时按旧 `reminder.content` 派生到每条规则；默认只选守则板块，不受人格模式排除影响；`identity`/`user` 只用于一条称呼行；没有选中任何可生成正文的条例时该规则不产出摘要，即使总开关开着也不会注入）。回铃配置支持全局/模式/项目/会话四层稀疏覆盖（`content` 整体替换，`rules` 按规则逐字段合并）；它的触发计数不持久化，重启插件后清零。
- **回铃的跳过与重置**：子代理会话和嵌套工具调用（`exec.parent !== undefined`）既不计数也不注入；从关闭总开关改为开启不会重置已累计的内存计数，但真人新消息与上下文压缩事件按上文规则清零，下一次工具调用才开始计数。压力与混合规则中的比例条件依赖 `tokenMeter.contextPressure`；服务缺失、读数无效或模型步骤被中止时只跳过本次，不报错，也不消耗该轮次数；多轮思考的 `rounds` 与工具计数一样在发送回铃、真人新消息和压缩事件时清零。
- **长度与容量上限**：最终提示词超过 40,000 字符会被截断（截断点尽量落在换行处，并带提示语）；存储文件超过 2 MiB 拒绝保存；每板块 400 条条例、单条条例 20,000 字符、最多 200 板块与 100 模式；超限请求返回 4xx 或相应错误文本。
- **项目目录按归一化键匹配**：大小写不敏感、斜杠统一；同一目录的不同拼写视为同一项目。
- **草稿不生效**：预览与注入都只读取已保存配置；页面上的未保存改动在保存前不会影响下一次模型步骤。配置保存后下一次模型步骤生效，无需重启。
- **组合失败静默降级**：渲染提示词时内部异常只记警告日志并返回空文本，不会让模型步骤失败；需要排查时查看宿主日志里的 `[persona-composer]` 前缀警告。
