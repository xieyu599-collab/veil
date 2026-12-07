# Harness 全局后台同步验证（2026-11-30）

## 检查结论

对正式数据复制出的隔离工作区逐一检查，并分别使用 Node、Electron 安装包以及附带模型快照捕获和 renderer 通知的 Electron 测试。当前没有复现旧日志中的投影异常，不能据此宣称旧异常的所有原因已经查清。

剩余 1 条未镜像会话存在旧关联，但对应本地分组已经不存在。现有代码把它当作删除保护记录，防止自动恢复用户已删除的会话；仅凭关联文件无法区分用户删除与历史中断遗留。本轮没有擅自恢复或删除该记录。

实际缺口是：原生页面关闭后，没有持续全局采集，主要依赖原生页面的 5 秒定时器和启动时的一次同步。已新增主进程后台采集器，不需要保持原生页面打开。

## 行为

- 全局记忆开启时，后台每次完成后空闲约 30 秒再检查；未开启时不执行后台采集。前台 Veil 任务运行时暂缓本次检查。
- 原生执行中的会话暂缓，保持其任务与所有权；缺少本地分组的旧关联单独计数并继续保护。
- 并发检查复用进行中的工作，失败或部分失败采用递增退避，上限 10 分钟。成功后恢复正常间隔。退出时清除定时器。
- 一次同步只获取一次原生列表供已有镜像复用，避免每个会话重新获取整个列表；新增会话仍在提交前复核原生状态。
- 状态写入 `E:/Veil-data/veil-private/harness-history-sync.json`，只含时间、计数和固定错误元数据。诊断记录固定错误代码、错误类型及源文件位置，不写入原始错误正文、RPC 数据、URL、会话内容或凭据。
- 原生页面自身的刷新保留；后台采集没有新增 renderer API，没有修改外部 Harness 程序、模型或权限配置，也不调用在线模型。

后台来源同步完成不代表摘要全部整理完成，也不保证模型每轮主动搜索或理解所有历史。普通会话的自动历史附带和原生 Harness 的按需 MCP 检索仍是不同通道。

## 验证

- 调度、开关、前台暂缓、并发、关闭、失败退避、诊断脱敏及来源统计定向测试，联合 Harness、原生视图、main/preload 安全测试：147 项通过。
- `npm --prefix desktop test`：2,124 项通过、39 项跳过、无失败。日志在 `E:/Veil-build-cache/harness-sync-audit-dkoQi3/desktop-tests.log`。
- `npm --prefix desktop run pack -- --config.electronDist=node_modules/electron/dist --config.directories.output=E:/Veil-build-cache/harness-background-release-1796034168` 通过，包括 build:desktop。前端代码未改，本轮未重跑前端全量测试或普通网页构建。
- Electron 合成资料验证通过：原生页面隐藏后新增历史仍由后台采集并可检索，关闭全局共享后不再采集新增测试消息。既有自动投递、持久化和停止原生页面轮询检查均通过，截图成功。
- 最终安装包的三个修改模块源码哈希匹配。在没有创建原生视图的情况下，后台实际读取原生服务三轮：每轮 eligible=36、mirrored=34、running=1、skippedMissingLocal=1、failures=0。只执行 list/projections/page，未 prompt、改权限、切模型或 cancel。
- 正式数据当前搜索实现检索返回 3 条结果，所有来源 ID 都存在于正式档案，未打印原文。MCP 传输与原生模型调用此前已验收，本轮未重复在线模型测试。

主要命令：

```powershell
node --test desktop/test/agents/harness-history-sync.test.cjs desktop/test/agents/harness-web-sessions.test.cjs desktop/test/security/harness-native-view.test.cjs desktop/test/security/main-security.test.cjs desktop/test/security/preload-security.test.cjs
npm --prefix desktop test
```

诊断和最终包测试脚本保存在 `E:/Veil-build-cache/diagnose-all-harness-sync.cjs`、`E:/Veil-build-cache/verify-harness-background-package.cjs`。包含正式历史的诊断副本只保存在本机，不作为公开测试素材或发布内容。

## 正式运行

备份 `E:/Veil-backups/before-harness-background-1796034168` 已校验，共 2,520 文件。确认 Veil 无进行中的任务后切换主进程，原生 Harness 服务 PID 7288 保持不变。新 Veil 主进程 PID 54680，路径 `E:/Veil-build-cache/harness-background-release-1796034168/win-unpacked/Veil.exe`，profile 仍为 `E:/Veil-data`。桌面包装器和 Start-Veil-Memory.cmd 均已更新，原件保存在诊断目录。不要清理正在使用的发布目录。

人工会话正文排序哈希与共享设置校验一致；47 个分组、2,238 条消息为当时快照，之后会随用户活动变化。手机服务 18789 已由新 Veil 主进程监听。

正式后台两轮结果：

| UTC checkedAt | eligible | mirrored | running | skippedMissingLocal | deferred | failures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2026-11-30T11:00:42.792Z | 36 | 35 | 0 | 1 | 0 | 0 |
| 2026-11-30T11:01:17.077Z | 36 | 35 | 0 | 1 | 0 | 0 |

状态为 idle，重启后的同步错误日志新增数为 0。证据在 `E:/Veil-build-cache/harness-sync-audit-dkoQi3/live-background.json`，保留的 1 条保护记录没有被自动恢复。这个数字表示本轮来源同步状态，不表示所有平台都已接入或所有摘要都已完成。
