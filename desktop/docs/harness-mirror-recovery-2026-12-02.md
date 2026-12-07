# Harness 镜像恢复与关联巩固

## 原因与修复

旧同步报告的 skippedMissingLocal=1 对应原生“连接指定主机对话检查”。原始 Harness 会话仍存在，但 Veil 本地镜像不存在、旧链接仍保留。该计数表示为避免被删除会话自行复活而跳过，不代表原始记录丢失。无法仅根据旧链接判断此前删除或关联失效的具体经过。

另有可复现缺陷：重新导入会生成新链接，旧链接仍位于前面；后台同步原先用 find 取首个链接，导致有效的新镜像被旧链接遮挡。现在同一原生会话的链接优先选择仍存在的本地会话；没有有效链接时继续保留删除抑制规则。新增回归覆盖删除、跳过、显式恢复、重载链接及后续内容更新。

按用户本次恢复要求，只恢复上述一条。使用原生 list/projections/page 只读接口与现有 importHistory 投影，不调用 prompt、permissions、cancel 或模型，不释放 ACP 所有者。读取后复核来源未运行、目录仍有效且 cursor 一致。没有批量恢复其他删除记录，也没有清除旧关联记录。

恢复 131 条消息，用户 62、Agent 69。离线恢复首次保存时现有状态加载器规范化了旧 Agent 消息末尾空白；核对发现后，以备份原始数据为基线，仅追加恢复会话和消息，保留原有正文。更新后逐条核对原有 888 条用户消息，ID、正文、所属会话、时间均一致。

## 运行验证

新版已部署至 E:/Veil-build-cache/restore-harness-release/win-unpacked，主进程 51820，数据仍为 E:/Veil-data。Harness 18123 服务主进程 59056 保持不变。备份 E:/Veil-backups/before-restore-harness-1796176597432，2605 文件校验完成。记忆设置哈希及 4990 字节诊断日志不变，账号设置未修改。

重启后的后台同步报告：eligible=38、mirrored=38、skippedMissingLocal=0、deferred=0、failures=0。通过与 Codex 相同的本地后台记忆工具，从已有 Codex 会话权限范围列出五页目录，恢复会话可搜索、可读取，正文来源标记为 deepseek-harness。该授权目录当时有 40 个 Harness 会话、1908 条消息；它与后台原生工作区同步的 38 个会话统计口径不同。记录在 E:/Veil-build-cache/restore-harness-verification.log。

这证明本次已知缺口恢复且可检索，不能推导为外部账号所有历史完整导入，亦不代表每轮把所有正文传入模型。

## 检查

- `node --test desktop/test/agents/harness-web-sessions.test.cjs desktop/test/agents/harness-history-sync.test.cjs desktop/test/workspace/conversation-memory-tools.test.cjs`：60/60。
- `npm --prefix desktop test`：2159 通过、39 跳过、0 失败。
- `npm --prefix frontend test`：96 文件、772 通过、4 跳过。
- `npm --prefix frontend run build` 通过；pack 内的 `npm --prefix frontend run build:desktop` 通过。
- `npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/restore-harness-release --config.electronDist=E:/Veil/desktop/node_modules/electron/dist` 通过。
- 最终 ASAR 的 `electron desktop/scripts/smoke-harness-unified.cjs`：五轮通过，原生入口、草稿、文件夹、窄屏、历史更新与分页、单聊无顶部进度栏，renderer 错误 0。E:/Veil-build-cache/harness-unified-smoke-DHMzlc/result.json。
- 安装包六个相关源码模块及前端入口与工作区产物哈希一致。

检查和恢复期间未提交 Git 更改，未动其他未提交工作。
