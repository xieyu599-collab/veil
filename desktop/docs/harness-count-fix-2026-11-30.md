# Harness 侧栏会话数量跳动修复（2026-11-30）

## 原因

两条真实原生会话包含历史 replace 事件。其 endSeq 指向 tool/result，旧导入器先过滤掉工具事件，再要求起止端点都必须出现在用户/助手消息数组中，因此报 LOCAL_HARNESS_LIMIT。自动同步每 5 秒先提交新分组、随后导入失败并删除该分组；隔离复现的计数为 32、32、31，下一轮重复。新建分组的排序也会使列表移动。

诊断记录在 `E:/Veil-build-cache/harness-count-diagnosis-pPImyq`，没有修改正式数据或原生会话。失败会话 ID：

- session-33db3b80-9a0a-4e4e-8a4a-495b80ac1081
- session-b865f8b5-192f-4598-93f5-1c5b37c42cc4

## 修复

Veil 的 `harness-web-sessions.cjs` 按原生客户端的逻辑位置映射处理 replace：接受工具等非聊天事件作为端点；后续替换引用此前替换记录时，使用其原始位置，而不是按记录编号直接筛选。越界、未知端点、非法操作与错误位置范围继续拒绝。只导入可见的用户/助手文本，保持内部消息与私有推理过滤。

历史消息构建在创建分组前完成。`LocalWorkspace.createGroup` 转发主进程内部的初始化回调，分组标识和完整历史在一次 conversation commit 中保存、通知；失败时回滚，没有“空分组先出现再删除”的中间状态。自动镜像与手动关联复用同一导入方法，没有向 renderer 添加新 API。

现场还发现旧版本中断后留下了有 harnessSessionId、却缺失关联及历史的空镜像。新导入器原地恢复此镜像，不重复创建分组。主进程对已开启全局记忆的实例，在首次 Agent 刷新完成后安排一次后台同步，不阻塞启动；没有开启共享时不执行这次同步。同步错误写入既有私有诊断日志，仅记录固定错误代码，不记录会话正文和凭据。

没有修改 Harness 安装、模型、权限预设或原生历史；同步仍只读，不调用模型或释放原生所有者。数量可能因补入此前失败的两个会话而一次性增加，这与反复跳动不同。

## 验证记录

- Harness 回归 37 项通过；合并原生视图回归共 54 项通过。覆盖工具端点、连续替换、记录编号逆序但逻辑位置有效的范围、非法范围、损坏日期，以及链接保存、工作区保存失败时不发布临时分组。
- 两条真实历史在隔离工作区导入成功，共 350 条消息。连续三轮仅发布两次完整快照：1 分组/324 消息，2 分组/350 消息，没有分组回落或无历史的中间快照。
- 最终 app.asar 在 Electron 内再次验证同样的真实历史，结果相同；三个修改的产品源文件与最终包 SHA-256 一致。
- Electron 45.2.3 的历史同步、检索、自动投递、持久化和停止轮询检查通过，本次嵌入视图截图成功。
- 独立目录打包通过，包含 build:desktop；没有覆盖运行中的发布目录。前端产品源码未改，本轮没有重跑前端全量测试或普通网页构建。
- 主修复同时执行桌面全量测试：2,115 项通过、39 项跳过、无失败。最终范围边界补充由 54 项定向测试再次验证。
- 随后补充空镜像恢复、错误诊断隔离与启动同步的条件/并发回归，联合原生视图、main 和 preload 安全测试共 141 项通过；该补充版本没有再次运行整个桌面全量套件。最终包再次包含 build:desktop，四个修改的产品模块与包中源码哈希一致，真实历史三轮验证再次通过。

验证命令及产物：

```powershell
node --test desktop/test/agents/harness-web-sessions.test.cjs desktop/test/security/harness-native-view.test.cjs
node E:/Veil-build-cache/verify-harness-count-fix.cjs
npm --prefix desktop test
npm --prefix desktop run pack -- --config.electronDist=node_modules/electron/dist --config.directories.output=E:/Veil-build-cache/harness-count-release-1796032519
```

最终包真实历史测试输出在 `E:/Veil-build-cache/harness-count-fix-O3Um3h/package-verify.out`，桌面全量日志在 `E:/Veil-build-cache/harness-count-desktop-tests.log`。

## 现场切换

备份 `E:/Veil-backups/before-harness-count-1796031178` 已校验，2,520 个文件。最终桌面启动包装器与 Start-Veil-Memory.cmd 已指向 `E:/Veil-build-cache/harness-count-release-1796032519/win-unpacked/Veil.exe`，最终主进程 PID 24392，数据仍为 E:/Veil-data。Veil 运行台账无进行中任务后才切换进程；原生 Harness 服务 PID 7288 没有变化，手机服务 18789 已由新 Veil 主进程恢复。本地人工会话正文哈希与共享设置校验一致。

首次切换后的 25 秒采样会话数为 35、没有回落，但两条问题历史尚未全部导入，不能据此宣称主动同步验证通过；此前将此状态归因于页面未打开的判断证据不足。用户明确确认右侧实际对话已打开。桌面控制工具仍报 failed to write kernel assets，无法进一步观察主窗口；补充后台同步及空镜像恢复后继续现场验证。

最终正式目录已包含两条问题历史的 324 和 26 条消息。连续 25 秒、114 次采样，会话数稳定 37，全部会话 ID 的排序哈希保持一致，没有数量回落，bothImported=true。记录在 `E:/Veil-build-cache/harness-count-fix-O3Um3h/live-monitor.json`，最终包的三轮验证在 package-recovery-verify.out。该结果验证真实数据同步和数量稳定，未冒充桌面截图或逐项视觉验收。

其它部分原生历史仍出现 HARNESS_HISTORY_PROJECTION_FAILED 诊断，已保留在私有日志；这类失败不会再发布临时分组。本轮没有据此宣称所有原生历史都完整同步，也没有扩大本次修复为全部历史兼容性改造。
