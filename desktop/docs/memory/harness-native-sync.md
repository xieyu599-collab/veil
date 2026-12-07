# Harness 原生会话的本地历史同步

打开 Veil 内嵌的 DeepSeek Harness 原生页面后，主进程立即同步一次，每 5 秒重试；离开页面时再同步一次并停止轮询。关闭窗口后停止轮询。故障不阻止原生页面使用，下一次轮询会重试。

同步范围是 Harness 原生工作区登记的普通顶层会话。归档、移除、空白、未归入原生工作区和正在运行的会话不自动导入。新会话读取后会再次检查状态和游标，变化中的会话留到后续重试。已关联会话通过现有刷新机制更新，不重复创建对话。新导入的 Veil 对话默认关闭工作区写权限。

同步只使用本机 Harness 的会话读取接口，不发送模型请求、不更改模型或权限、不释放原生 ACP 会话所有权。用户文本与 AI 公开回复进入 Veil 本地对话存储；思考文本不进入可检索正文。现有执行轨迹按原有规则保存。不会上传到云端，也不会自动把内容发送给其他 Agent。

同步完成的会话可在其他 Veil 会话的“历史记忆”中选择，然后手动引用或授权自动回忆，也可以通过档案工具导出。检索仍是关键词检索，不保证理解所有同义改写。归档或移除原生会话不会自动删除已经导入 Veil 的副本；本阶段没有跨应用删除同步。

删除 Veil 中的本地副本后，同步会保留关联记录并跳过它，避免下一轮重新导入；主动手动关联原生会话仍可再次导入。

这一步仅解决 Harness → Veil 的本地历史收集。直接在 Harness 原生输入框发送消息，仍不会自动附加其他 Veil 会话的历史；跨 Agent 读取须经 Veil 的历史授权流程。同步只在原生页面打开及离开时触发，应用关闭时不运行。

## Electron 验证

在仓库目录执行 `desktop/node_modules/electron/dist/electron.exe desktop/scripts/smoke-harness-history.cjs`。脚本使用隔离用户目录、虚构会话和拦截后的本机 HTTP 页面，不连接真实 Harness 或模型。它打开真实 WebContentsView，等待 5 秒轮询收集新回复，检查 SQLite 检索、磁盘持久化、档案导出、授权后向虚构 Codex runner 传递上下文，以及离开页面后停止轮询。截图和结果保存在系统临时目录，路径随结果输出。

启动 Electron 的子进程环境中须移除 `ELECTRON_RUN_AS_NODE`，否则 Electron 会按普通 Node 运行，无法创建桌面窗口。

## 本轮校验（2026-11-30）

- 同步、原生视图、历史检索、自动回忆和档案的最新定向测试：66 项通过。
- `npm --prefix desktop test`：2,090 项通过，39 项跳过，1 项失败。失败是既有 Hermes runaway 测试清理系统临时目录时的 Windows `EBUSY`。随后执行 `node --test desktop/test/agents/cli/cli-acp-runaway.test.cjs`，4 项全部通过；未修改该测试或将本次全量结果记为通过。
- `npm --prefix frontend test`：755 项通过，4 项跳过。
- `npm --prefix frontend run build` 通过。
- `npm --prefix desktop run pack -- --config.electronDist=node_modules/electron/dist` 通过，包含 `build:desktop`。
- Electron 45.2.3 虚构数据验证通过：2 条原生消息完成自动同步、检索、导出、磁盘保存和授权投递；离开页面后轮询停止。这是实际 Electron 下的组件与存储链路验证，原生接口和模型 runner 使用虚构实现，尚未用真实 Harness 会话验证。

定向命令：`node --test desktop/test/agents/harness-web-sessions.test.cjs desktop/test/security/harness-native-view.test.cjs desktop/test/workspace/history-memory.test.cjs desktop/test/workspace/history-automatic.test.cjs desktop/test/workspace/memory-records.test.cjs`。
