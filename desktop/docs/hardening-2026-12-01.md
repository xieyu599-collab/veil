# 记忆、Harness 与会话分类巩固（2026-12-01）

本轮修复前次检查确认的三个边界问题，不改变聊天正文、工作目录、写入授权、模型配置或共享记忆范围。

## 请求状态恢复

`harness-web-sessions.cjs` 现在将 prompt 的 HTTP 401 识别为明确拒绝，释放对应的持久 pending，继续报告认证错误，不自动重发。401 与用户取消同时发生时，取消错误也保留明确拒绝标记，避免重新卡住。

区分提交失败与读取失败：只有 prompt 自身的拒绝可以释放提交状态。原生服务已经接收请求而后续历史读取发生 401 或 RPC 拒绝时，保留 pending 并通过历史恢复结果，不能把它当作未发送请求。已有丢失确认、取消、权限验证和单次提交检查继续保留。

## 服务就绪检查

`harness-native-launch.cjs` 将探测结果区分为 ready、refused、waiting：

- 根页面返回 200、受支持的重定向或认证状态才算 ready；503、500、404 不算启动完成。
- 超时或其他不明确的网络故障属于 waiting，不拉起竞争进程。
- 连续三次明确 ECONNREFUSED，间隔 500 毫秒，且没有存活的已启动子进程时，才允许启动一次原生服务。
- 并发 ensure 仍合并；已有子进程尚在启动或上次等待超时后仍存活，不再重复启动。等待期限仍为 90 秒，保留退出与启动组件缺失错误。
- 探测响应体及时取消，不改变外部 Harness 文件，也不停止现有服务。

真实本地 HTTP 测试中，模拟服务先返回两次 503、再返回 200，ensure 等待到恢复，没有 spawn。正式本地服务也通过新启动器复用检查，没有重启。

## 分类加载和定位

`useConversationFolders.js` 记录待定位的最新会话，在首次分类加载完成及当前分类写入完成后处理。选择会话早于分类返回，或分类写入期间发生导航，都能在合适时机展开所属文件夹。

定位完成即消费该请求，不持续监听 collapsed；因此用户手动折叠当前文件夹后，普通刷新不会再次强行展开。导航回首页会取消待定位请求，已展开或未分类会话不产生无意义写入。

## 验证

- 定向后端 142 项通过，包括 401 → durable pending 释放 → 后续显式发送、取消与拒绝并发、已接收请求的读取失败恢复，以及启动器超时、503、连续拒绝连接和并发启动。
- 前端全量：95 文件，768 项通过、4 项跳过。新增四项分类定位测试包含延迟加载、写入期间导航、手动折叠与回到首页。日志 `E:/Veil-build-cache/hardening-frontend-tests.log`。
- 首轮后端全量 2,139 项通过、39 跳过，之后补齐两个并发/读取失败回归测试并通过定向检查。最终代码再次执行 `npm --prefix desktop test`：2,141 项通过、39 跳过、0 失败，耗时约 519 秒；日志 `E:/Veil-build-cache/hardening-desktop-final.log`。
- `npm --prefix frontend run build`、`npm --prefix frontend run build:desktop`（pack 调用）、`npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/hardening-release-1796099216` 通过。
- 最终包的五个相关主进程模块哈希与源码一致，打包前端入口与最新构建一致。
- 最终包 Electron 45.2.3 验证通过：正式 IPC 的统一发送、工作区切换、草稿保留、分类 CRUD/折叠/重载/实际点击打开，以及“先打开会话、后返回分类”的延迟场景。两轮合成回复的自动记忆附带和更新后追问也通过。renderer 错误为 0，未调用线上模型。资料 `E:/Veil-build-cache/harness-unified-smoke-lfmjko/result.json`。

测试、构建和截图均保存在仓库外的 E:/Veil-build-cache，不作为发行内容。

## 正式运行与备份

备份 `E:/Veil-backups/before-hardening-1796099216` 共 2,547 个文件，备份脚本内的校验通过。启动入口原件在 `E:/Veil-build-cache/hardening-launchers-1796099216`，旧发行目录保留。

确认没有运行中的 Veil 任务后，启动入口切换为最终包，主进程 35404 → 37472，profile 继续是 E:/Veil-data；Harness 服务 59056 未重启。切换前后为 48 分组、2,270 消息、865 用户消息，用户正文排序哈希、记忆设置哈希一致，无新增诊断。记录 `E:/Veil-build-cache/hardening-profile-{before,after}.json` 不包含原文。

正式后台 `2026-12-01T04:36:01.992Z` 为 idle：eligible=36、mirrored=35、running=0、skippedMissingLocal=1、deferred=0、failures=0。原有保护记录保持不变；本轮没有自动重发正式业务请求，也没有清除缺少证据的历史提交状态。

全量回归完成后的 `2026-12-01T04:42:28.781Z` 再次返回同样的 idle 和来源统计，failures=0。
