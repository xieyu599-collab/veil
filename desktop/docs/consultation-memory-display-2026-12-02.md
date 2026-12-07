# 咨询窗口历史上下文展示修复

## 原因与修改

咨询窗口原先直接用 MarkdownMessage 渲染存储中的 user.content。该字段包含提交时自动附带的 veil-history-context，HTML 包裹标签被 Markdown 安全处理后，内部英文说明和 JSON 仍作为普通文本显示。

ConsultationWindow.vue 改用与主聊天相同的 HistoryMessage 展示问题，默认隐藏来源卡片；标题提示用 splitHistoryContext 提取原始问题。只改展示，不重写已保存消息。已核对用户实际存储中的“解释服务器405是什么意思”，提取结果仅为原始问题。

自动记忆检索的通用问句措辞先过滤再分词，避免仅凭“解释、是什么意思”等片段命中不相关历史。泛化措辞没有有效主题时不回退旧话题。含 HTTP/服务器/状态码等主题的查询要求三位码值也出现在来源正文中，405 不再将仅有401的记录作为证据；短追问继承查询主题时沿用该限制。手选历史、明确的 Agent 历史回忆接口保持。

这不是关闭共享记忆。存在确实匹配405的历史时仍可调用，也不能据此保证所有自然语言问题的检索结果都准确。

## 验证

- 前端 `npm --prefix frontend test -- consultation.spec.js` 实际执行全部96个文件，773通过、4跳过；新增问题气泡、标题提示不泄露上下文且存储不变的用例。
- 后端 `npm --prefix desktop test`：2161通过、39跳过，1项 Hermes 临时目录清理 EBUSY。`node --test desktop/test/agents/cli/cli-acp-runaway.test.cjs` 单独复测4/4通过，未宣称全量零失败。
- 最终追问主题调整后，`node --test desktop/test/workspace/history-*.test.cjs desktop/test/workspace/personal-memory.test.cjs desktop/test/workspace/conversation-memory-tools.test.cjs`：43/43通过，包含405/401、通用措辞、短追问、跨Agent回忆、权限和分页。
- `npm --prefix frontend run build`、pack调用的 `npm --prefix frontend run build:desktop` 完成。
- `npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/consult-memory-final-release --config.electronDist=E:/Veil/desktop/node_modules/electron/dist` 完成，七个相关源码模块及前端入口与包内哈希一致。
- 最终包 `electron desktop/scripts/smoke-consultation-memory.cjs`：合成旧问题、标题提示、新发送405不带401历史、重载、原始存储保持检查通过，renderer错误0。E:/Veil-build-cache/consult-memory-final-electron.log，截图及结果 C:/Users/Rain/AppData/Local/Temp/veil-consult-memory-XsG59x。测试首次遇到 capturePage 的 UnknownVizError，确认发生在捕获画面阶段；令测试窗口重载后显示、禁用后台节流并等待呈现后，最终截图通过。未修改产品窗口配置来规避测试。
- 最终包主聊天五轮桌面检查通过：历史更新与分页、原生入口、草稿、文件夹、窄屏，renderer错误0。E:/Veil-build-cache/harness-unified-smoke-4VT0AA/result.json。

## 交付

本机 E:/Veil-build-cache/consult-memory-final-release/win-unpacked，主进程45588，数据仍 E:/Veil-data。备份 E:/Veil-backups/before-consult-memory-1796197820488 校验2619文件。958条原用户消息正文、ID、会话归属和时间逐条一致；记忆设置哈希、5119字节诊断日志、账号配置均不变。Harness 18123进程59056未重启，同步38/38，跳过0、失败0。

未调用模型生成测试回复，未上传真实聊天内容，未提交 Git 更改。
