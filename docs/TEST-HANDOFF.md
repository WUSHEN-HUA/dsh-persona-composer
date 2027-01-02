# Persona Composer 测试交接

## 环境

在插件源码根目录执行。版本要求：

| 项目 | 要求 |
| --- | --- |
| DSH | `0.4.0` 系列（清单 `engines.dsh: ^0.4.0-alpha.1`）：`0.4.0-alpha.1` 起可加载（`remote:` 键名），`0.4.0-alpha.2` 起功能完整（`workspace/session-deleted`）；在 alpha 宿主上需同步换用匹配的 `dsh-typert-protocol`（peer 要求 cordis 4.3 从 `0.4.0-rc.1` 起） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（与 DSH 自身要求一致；测试脚本 `--test-isolation=none` 需 Node 24+，验证环境为 Node 24.22.3） |

需要清单中的依赖（`npm install`）。本地测试不需要改动正在使用的 profile。各版本下界的完整依据见 [DETAIL.md · 版本要求](DETAIL.md#版本要求)。

## 建议执行顺序

```powershell
node --version
npm.cmd install
node --test --test-isolation=none test/model-markdown.test.js
node --test --test-isolation=none test/model-reminder.test.js
node --test --test-isolation=none test/host.test.js
node --test --test-isolation=none test/client.test.js
node --test --test-isolation=none test/client-ui.test.js
node --test --test-isolation=none test/*.test.js
```

按顺序执行并记录每条命令的退出码、通过/失败用例数和首个失败堆栈。以最后一条命令的本次输出为准，不沿用旧 HTTP 版本的测试计数。

## 修复验收点

1. **并发 Markdown 导入**：Host 用例同时提交两份不同条例；两个响应均为成功，最终 store 同时包含两条新增条例，原有条例仍保留。
2. **未闭合注释**：`parsePersonaMarkdown` 在普通正文（行首、行内或跨行）遇到未闭合的 `<!--` 时抛出 `PersonaError`，Remote 调用失败并保留文案「Markdown 注释未闭合，无法导入。」；闭合注释从正文移除，两侧正文按原顺序拼接。围栏代码与行内反引号代码里的 `<!--` 按字面保留。
3. **ItemTabs 键盘操作**：初始只有当前 tab `tabIndex=0`；左右键循环切换，Home/End 跳到首尾；焦点移到目标 tab；每个 tab 有稳定且唯一的 DOM id；不可用项不参与焦点顺序。
4. **客户端过期状态响应**：延迟一次 `getState()`，先让 `action()` 返回较新的配置，再释放旧结果；旧响应不得覆盖配置或清除新请求的错误/加载状态。保存后的补充读取用于更新元数据，不能覆盖刚保存的配置。
5. **Remote 接线与权限**：`getState`、`preview`、`action` 均经过 DSH 共享 Gateway；所有者能读写，非所有者被拒绝且不落盘。插件不注册自己的路由或流。预览不得写入存储。
6. **全量回归与声明**：检查失败用例的名称和错误，再核对清单中的版本、`engines`、`./typert` 导出与发布文件范围，并核对 README 和接口说明确实与实现一致。

## 额外检查

- 核对改动范围：共享 Remote 传输、测试和文档变更不应改写人格模型、存储格式或现用 profile。
- UI 单测使用 `react-test-renderer` 验证组件 props/交互；它不等价于在 DSH 浏览器中的视觉检查。若测试 agent 有 DSH 实际运行环境，再补充检查方向键焦点、横向滚动和禁用项的可见状态。
