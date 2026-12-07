# 共享历史目录与单聊状态

## 修改

“你能看到我和deepseek的聊天吗”等问法原先可能落到通用关键词检索，只带少量匹配片段。现在识别明确的 Agent 历史问法及已有受限追问；自动片段、手动片段和正文读取均附已知 Agent 来源，未知来源不推断。

独立 Codex 的明确 Agent 历史提问由主进程先请求授权范围内的本地目录，将总会话数、总消息数、第一页和同步报告传入模型。新增 veil_list_conversations，每页八个会话；搜索结果也可继续翻页。完整目录游标可跨轮继续，来源或权限变化后失效；正文句柄和正文游标仍限当前轮。目录计数区分可访问内容和已读内容，模型需读取正文才能确认实际回复。

权限仍逐次检查；当前会话、排除会话、关闭共享和本次禁用规则保持。目录、搜索与正文合计每轮最多十次调用、四万输出字符，主进程预读占一次。长篇历史通过分页按需读取，不能保证单轮读完任何大小的全部档案。目录和读取仍由本地 Worker 处理，不增加云存储依赖。

目录及分页工具接入独立 Codex 原生 app-server；关联的 Codex 桌面对话、原生 Harness 等入口没有因此获得同样的动态工具能力，仍遵循已有接入边界。不能据此宣称所有客户端均能完整读取全部历史。

单聊移除顶部 ConversationProgress，保留回复位置的流式状态、停止入口、错误与人工授权卡片。群聊保留总进度。默认聊天消息不展示历史引用卡片。

## 数据覆盖

2026-12-02 追查更新：此前 skippedMissingLocal=1 为原生记录仍在、本地镜像不存在、旧链接保留，并非原始会话丢失。本次按用户要求恢复并修复旧链接遮挡有效链接的问题；同步已达到 38/38，详见 [恢复记录](harness-mirror-recovery-2026-12-02.md)。以下为此前检查快照。

本次检查本地有 38 个 Harness 会话、1770 条消息。同步报告为 idle、eligible 37、mirrored 36、skippedMissingLocal 1、failures 0。目录与同步报告统计对象不同，不能简单相减或据此证明外部账号完整导入。新增目录明确 externalArchiveComplete=unverified，保留缺失数量与同步状态，不伪装完整。

## 验证

执行命令：`npm --prefix frontend test`、`npm --prefix frontend run build`、`npm --prefix frontend run build:desktop`（由 pack 调用）、`npm --prefix desktop test`、`npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/memory-catalog-final-release --config.electronDist=E:/Veil/desktop/node_modules/electron/dist`；专项使用 `node --test`，桌面使用 `electron desktop/scripts/smoke-harness-unified.cjs`，指定最终包 ASAR 与前端入口。

- 前端全量：96 文件通过，772 项通过、4 项跳过。
- 后端全量：2157 项通过、39 项跳过，1 项 Hermes 临时目录清理 EBUSY；所在文件单独复测 4/4 通过。未宣称全量零失败。
- 最终专项：历史识别、分页、跨轮目录游标、权限、后台与原生动态工具共 18 项通过。
- 网页构建、桌面构建和 desktop pack 完成。最终 Electron 45.2.3 安装包运行五轮隔离测试：无单聊顶部进度栏、原生工作区切换、草稿、窄屏、文件夹、历史双方消息、正文分页和禁用恢复通过，renderer 错误 0。记录在 E:/Veil-build-cache/harness-unified-smoke-fvlE2f/result.json。
- 当前 ChatGPT 账号真实只读验证，使用十二个合成会话；两页目录完整列出十二个名称，再搜索并读取末尾会话，得到 CATALOG_END_7421。没有发送真实私人聊天内容。最终记录在 E:/Veil-build-cache/memory-catalog-live-WZ7xhW/result.json。

## 本机交付

发行目录 E:/Veil-build-cache/memory-catalog-final-release/win-unpacked，使用原 E:/Veil-data 数据目录。启动器更新后主进程 13808，Harness 的 18123 服务未重启。备份 E:/Veil-backups/before-memory-catalog-1796138111867 校验 2605 文件；更新前后 885 条用户消息 ID、正文、会话归属与时间逐条一致，记忆设置哈希和 4990 字节诊断日志不变。模型账号、代理、权限配置未修改。
