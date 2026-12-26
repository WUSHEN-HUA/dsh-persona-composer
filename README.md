# 人格编排器 · dsh-persona-composer

为 DeepSeek Harness（DSH）提供可组合人格的插件：把人格拆成板块与条例，按全局、项目、会话三层编排注入内容，每次组装系统提示词时重新计算，只把最终命中的设定交给模型；另可在长任务途中按阈值追加一条执守摘要回铃。

包名 `dsh-persona-composer`，版本 `0.3.0`，由 Host 侧（`lib/index.js`、`lib/model.js`）和客户端设置面板（`lib/client.js`）两部分组成。包未发布到 npm；`private: true` 仅用于本地 bundle 安装，不用于公开发布。

## 功能特性

- **4 种内置注入模式**：工作模式、简易模式、角色扮演模式、自定义模式。模式可改名、改说明、调整包含的板块；内置模式可恢复默认板块，自定义模式可增删改。
- **6 个内置板块 + 自定义板块**：Soul、身份、个性、用户、守则、约定；可新建任意自定义板块，每个板块下挂若干条条例。
- **条例级开关**：每条条例有独立的模板启用开关；作用域层再用 `clausesOff` 二次关闭某条条例，只影响该层、不改模板。
- **三层作用域 + 有序合并**：全局层、项目层（按工作目录匹配）、会话私有层。会话可叠加项目层与全局层，项目可叠加全局层；叠加时上层在前，同板块按 id 合并为一节，文本相同（去空白与折叠空白后）的条例只保留一次。
- **预设绑定**：把 Agent 预设绑定到某个注入模式，在没有会话私有层或项目层时作为人格来源。
- **软开关**：开启后在最终提示词末尾追加固定的软破限文本，全局生效。
- **预览与统计**：输出最终提示词全文、来源层、参与的层与模式、合并后的板块及字符/板块/条例/去重统计。
- **Markdown 导出与导入**：预览页底部给出完整的 Markdown 文档（`# 人格设定`、`## 板块`、`- 条例`），超过 40,000 字符的提示词上限也不截断；可一键复制或下载为 `persona.md`。同一页最下方的 **导入 Markdown** 区可以直接选择 `.md`/`.markdown`/`.txt` 文件或粘贴文本，把它们导回人格库（宿主 `importMarkdown` 动作）：按板块标题合并（勾选「替换同名板块」则同步为该板块的全部条例），软破限段落识别为全局软开关而不是条例，导入后列出逐板块的增删改报告；新建的板块仍要到「编排」或「模式」里启用才会注入。
- **长任务中途回铃**：新建的存储默认开启。模型直接调用工具每达 `every` 次（默认 8，可设 5–12），或上下文压力达到阈值（默认 60%，可设 30–90 的整数百分比），就在步骤之间注入一条 `role: user` 的执守摘要提醒；连续以相同工具和参数调用，或工具报错时也可触发。摘要只取最终生效的守则类板块首句、称呼身份句与软开关提示，正文不超过 400 字符，与最终系统提示词互不修改。子代理、嵌套调用、没有生效守则或关闭总开关时不回铃；真人新消息与上下文压缩会重置计数。
- **归档清理与子代理继承**：会话归档时立即清理其私有配置，启动时再按归档集合清理一次；子代理不能单独配置，渲染时向上继承根会话的私有作用域。
- **原子持久化**：写入 `<DSH_HOME>/persona-composer/store.json`（先写临时文件再重命名）；文件损坏时改名保留为 `.corrupt-<时间戳>` 并回退默认配置。

更完整的规则见 [docs/DETAIL.md](docs/DETAIL.md)。

## 安装

将本目录作为本地 bundle 安装到目标 DSH profile：在插件管理里选择「添加插件」并填入本目录的绝对路径，等价于 `plugin_manager` 的 `install_bundle`（`target` 为绝对包目录）。`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`，该补丁以 id `persona-composer` 插入名为 `dsh-persona-composer` 的插件行；`dsh.client` 段落声明面向 web 平台的客户端入口与外部依赖 `react`。

分发相关文件都列在 `package.json` 的 `files` 中：`lib`、`locale`、`docs`、`icon.svg`、`cordis.patch.yml`、`README.md`、`LICENSE`。`exports` 除了运行时入口 `.`、`./client` 和 `./package.json`，还导出 `./locale/*.json` 与 `./icon`，供插件管理读取中英文标题、详情文档和图标。宿主插件通过 `ctx.systemPrompt` 与 `ctx.webServer` 两个服务工作，并读取 `DSH_HOME`（缺省为 `~/.dsh`）决定数据目录；客户端依赖 `react`（peer dependency）。

## 使用

激活后，宿主会注册系统提示词上下文 `persona-composer:persona`（order 260），并在 `/api/persona-composer` 下注册同源 JSON 接口。

界面由客户端实现（`lib/client.js`，注册到 DSH 设置页的「人格编排」栏）：页面顶部有六个标签页，从左到右为 **编排**、**板块**、**模式**、**预设**、**回铃**、**预览**。其中「编排」编辑全局/项目/会话三层，「板块」维护板块与条例，「模式」维护注入模式与板块顺序，「预设」为 Agent 预设绑定注入模式，「回铃」调整任务途中回铃的开关与阈值，「预览」查看最终提示词并控制软开关。界面提供中文与英文两套文案，跟随 DSH 的语言设置。

基本流程：

1. 在 **板块** 中维护条例文本，并用每条条例的启用开关控制它是否进入模板。
2. 在 **模式** 中挑选要包含的板块并排序；也可新建自己的模式。
3. 在 **编排** 中为全局、某个项目或某个会话选择模式，追加/排除板块、关闭个别条例，并按需打开叠加开关。
4. 在 **回铃** 调整「启用回铃」总开关、工具调用间隔（次）、上下文压力阈值（%）、重复调用与工具报错开关；草稿会实时显示在「回铃时机预览」里，点「保存回铃设置」后生效，也可「撤销改动」或「恢复默认值」（仅改草稿，仍需保存）。
5. 在 **预览** 查看来源层、合并后的板块与最终提示词，按需打开软开关；页面底部的 **导出预览（Markdown）** 显示完整文档与字符数，可「复制 Markdown」或「下载 .md」（文件名 `persona.md`），空文档时两个按钮不可用。同一页最下方是 **导入 Markdown**：点「选择 .md 文件」或直接把 Markdown 粘贴进文本框，需要整块同步时勾选「替换同名板块」，再点「导入到人格库」；下方会列出新增/更新/未变/替换的板块与条例数，以及是否识别到软破限段落。导入空内容会被拦下，读取失败或导入出错会在页面顶部提示。
6. 保存后，改动从下一次模型步骤起生效，无需重启 DSH。

各标签页的详细说明、优先级与继承规则、存储格式、HTTP 接口与已知边界，见 [docs/DETAIL.md](docs/DETAIL.md)。

## 开发与测试

要求 Node.js `>=20.3.0`（`package.json` 的 `engines.node`）。测试框架是 Node 内置的 `node:test`，不需要运行 DSH 本体；界面测试额外需要 `react` 与 `react-test-renderer`（已列在 `devDependencies`，本目录的 `node_modules` 里装好的是 18.3.1）：

```bash
npm test
# 等价于 node --test --test-isolation=none test/*.test.js
```

`package.json` 的 `test` 脚本已带 `--test-isolation=none`，这样每个测试文件在同一个进程里加载，也避开受限环境里子进程隔离的问题。六个测试文件（共 84 个用例）：

- `test/model-markdown.test.js`：纯模型层的 Markdown 导出/导入，包括 `composePersona().markdown` 与 `exportPersonaMarkdown` 的一致性、超长不截断、软文本后缀、空人格、多行条例往返、同名板块合并与 `replace` 同步、软开关识别，以及解析器对标题/列表/引用/围栏/注释/分割线/BOM/CRLF 与错误输入的处理。
- `test/model-reminder.test.js`：回铃的纯模型层，包括 `DEFAULT_REMINDER`、旧存储迁移默认值、`normalizeReminder` 容错、`setReminder` 合并与严格校验、`extractConductSummary` 的首句抽取/去重/称呼身份句/软开关提示/200–400 字摘要/截断与分层生效，以及 `renderReminderMessage` 的 `<system-reminder>` 定框。
- `test/host.test.js`：用伪造的 Cordis 上下文与 Node HTTP 请求/响应流，覆盖注册、接口守卫、完整生命周期、作用域优先级、归档清理、子代理继承、损坏文件回退与字面量 `{{...}}` 处理；并覆盖 `GET /export` 的只读、只接受 GET、不截断、会话/项目/预设查询，`importMarkdown` 的合并落盘、`dryRun`、`replace`、软开关与非法输入，以及回铃的配置读写、监听注册与 `prepend`、工具间隔/压力/重复调用/工具报错四类触发、真人消息与压缩事件重置、子代理与嵌套调用跳过和静默条件。
- `test/client.test.js`：客户端纯函数与 `apply` 注册，包括词典键一致性、路径归一化、草稿清洗、预览查询串、回铃草稿与百分比换算/边界校验、导入报告计数归一化、JSON 解析、`saveTextFile` 下载与降级、样式注入/清理。
- `test/client-ui.test.js`：用 `react-test-renderer` 渲染真实的 `App` 和六个标签页，把界面的 `fetch` 桥接到真实的 Host 处理器和临时存储文件。逐个点击、输入并断言发出的请求、落盘的 `store.json` 与刷新后的界面，覆盖三层作用域编排、板块与模式增删改查、预设绑定、回铃页（默认值与实时预览、非法阈值拦截、保存、撤销、恢复默认值、关总开关保留阈值）、预览与软破限开关、导出预览区（只读全文、字符数、复制成功/失败、下载成功/失败、空文档禁用）、导入 Markdown 区（选文件读入、空内容拦截、合并与报告、重复导入无改动、清空、替换同步并保留停用状态、读取失败、软破限段落识别）、错误提示及英文界面。

## 目录结构

```text
dsh-persona-composer/
├── cordis.patch.yml         # 插入 id 为 persona-composer 的插件行
├── icon.svg                 # 插件图标（36×36，自包含 SVG）
├── LICENSE                  # MIT
├── README.md
├── package.json
├── docs/
│   └── DETAIL.md            # 中文详情文档（Plugin Manager 详情页）
├── lib/
│   ├── index.js             # 宿主入口：提示词上下文、接口、持久化、归档同步
│   ├── model.js             # 纯组合模型：归一化、作用域、composePersona 算法
│   └── client.js            # 客户端面板（设置页「人格编排」栏，中英双语）
├── locale/
│   ├── en.json              # 英文标题、描述与详情文档指向
│   └── zh.json              # 中文标题、描述与详情文档指向
└── test/
    ├── model-markdown.test.js # Markdown 导出/导入纯模型测试
    ├── model-reminder.test.js # 回铃配置、执守摘要与消息定框纯模型测试
    ├── host.test.js         # 宿主级测试
    ├── client.test.js       # 客户端纯函数与注册测试
    ├── client-ui.test.js    # 界面交互集成测试（渲染真实客户端 + 真实 Host）
    └── helpers/
        └── client-harness.js # 测试用加载器：模拟模块加载、桥接 fetch、操作 React 测试树
```

## 许可证

MIT，见 [LICENSE](LICENSE)。
