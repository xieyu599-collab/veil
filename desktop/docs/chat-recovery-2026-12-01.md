# 聊天连接、历史引用与输入框修复

## 结果

Codex 原失败记录出现 `workspace routing discovery timed out`。系统代理没有启用，Codex 子进程未获得 FlClash 地址。恢复节点后，45 秒探测仍可能未完成；更长的真实账号测试约 68 秒返回成功。

- 为 Codex 增加可清除的本机 HTTP 代理设置，覆盖执行、额度和模型目录读取。入口在账户与用量面板。仅允许 loopback 地址，拒绝远程地址、凭据、路径及查询参数。未修改系统代理、原生登录、模型提供方或 CLI。
- 正式设置为 account 模式和 http://127.0.0.1:7890，继续使用 ChatGPT 账号。
- 单 Agent 权限改为直接下拉选择，显示“文件权限：只读”。只读限制文件写入，不禁止聊天回复。未自动提高权限。
- 输入框不再显示 placeholder，保留双语无障碍名称。
- 全局自动记忆开启时，无需手动勾选来源。“本次不附带历史”仅关闭下一条消息的附带，成功发送后恢复，不改变全局设置，也不会清除模型已经收到的上下文。
- 对“我和 DeepSeek Harness 聊了什么”等问题，按指定 Agent 和授权范围选择最近有实质内容的用户消息，跳过“继续”和 Agent 模板回复。附带来源 Agent、消息 ID 和时间，最多三个会话片段；不是完整历史或任务完成证明。其他问题保持相关性检索。

## 验证

- `npm --prefix frontend test`：95 文件，770 通过，4 跳过。
- 后端定向检查：117 通过，包括新 IPC 来源验证、代理校验及保存执行、权限保持、历史筛选和单次关闭。
- `npm --prefix desktop test`：2,144 通过、39 跳过、1 个 Windows 临时目录清理 EBUSY。行为断言已通过；为该测试清理增加有界重试后，相关文件复测 4/4 通过。未再次运行约 11 分钟的完整后端套件。
- `npm --prefix frontend run build` 通过。
- `npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/chat-recovery-release` 通过，其中执行 `npm --prefix frontend run build:desktop`。
- 源码和最终包 Electron 45.2.3 检查通过：空白输入框、权限菜单、四轮发送、记忆更新、单次关闭及恢复、分类和窄窗口。renderer 错误 0。最终包结果：E:/Veil-build-cache/harness-unified-smoke-0ELM9c/result.json。
- 真实 ChatGPT 账号从磁盘重新加载代理设置，经 CodexAccountService 和原生 app-server 执行。仅发送合成 Harness 历史，返回 `CHECK-32 — synthetic-source-7421`，耗时 67,832 毫秒，source=account。记录 E:/Veil-build-cache/codex-account-recovery-eljgGM/result.json。未代发用户业务请求。

## 部署

发行目录 E:/Veil-build-cache/chat-recovery-release/win-unpacked，VBS 和 CMD 入口已更新，旧发行保留。备份 E:/Veil-backups/before-chat-recovery-1796104600664 校验 2,547 文件；额外保留账户偏好和启动脚本。

确认账本无活动任务后，仅重启 Veil 主进程 37472 → 53336，Harness 服务 PID 59056 保持运行。profile 仍为 E:/Veil-data。

原有 869 条用户消息的 ID、正文、所属会话及时间逐条保持一致，无删除或修改。后台额外同步两条 Harness 用户消息，现有 48 会话、2,281 消息、871 用户消息。记忆设置哈希一致，诊断文件仍为 4,990 字节，无新增错误。部署后同步 idle，eligible=36、mirrored=35、running=0、failures=0；缺少本地来源的既有保护项未强制恢复。

日志、截图、测试文件及发行均在仓库外 E:/Veil-build-cache。
