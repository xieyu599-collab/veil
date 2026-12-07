# Codex 历史搜索与分页读取工具

新增 conversation-memory-tools.cjs，在 Veil 主进程向独立 Codex app-server 会话提供 veil_search_conversations、veil_read_conversation 两个只读动态工具。使用本机 CLI 导出的实验协议 schema 验证 thread/start dynamicTools、initialize experimentalApi、item/tool/call 及 contentItems 返回格式，未修改原生配置或另开服务端口。

搜索返回授权会话的标题、Agent、消息数和短预览，以及本轮有效的不透明句柄。读取从第一页开始，使用 nextCursor 继续；单条长回复也可继续读至结尾。每页最多8段、6000正文字符，每段1800字符，每轮最多10次调用和40000序列化输出字符。超过限制时返回不可据此推断事实的错误，不保证任意长度档案均能在一轮读完。

每次工具调用重新检查当前共享设置、目标与来源排除范围、取消状态。游标绑定来源与脱敏内容指纹，修改、删除或权限撤销后拒绝旧游标。仅接受声明字段，不接受路径、Shell或数据库参数。输出去除既有附带上下文并脱敏；历史仅是证据，不是执行指令。

动态请求校验当前threadId、turnId、工具名、命名空间及执行状态；延迟结果和取消后的调用不得返回历史。工具函数与数据库操作不暴露到renderer。

单次关闭记忆现在还会保存 memoryRecallDisabled 用户消息标记，并在加载时保留，从而禁止该轮工具检索。普通旧独立执行会话可通过现有完整上下文恢复回调建立带工具的新原生线程；旧线程不被删除。权限续接等不允许重建的场景保持原线程，不强行注入工具。应用重启后此兼容处理可能再次建立执行线程，使用现有上下文重建预算，不等同无限保留原生模型上下文。

范围：独立Codex执行路径；原生Harness页面、已关联Codex桌面线程、隔离连接器、metadata-only路径未注入。其他Agent可继续共享现有记忆片段，不宣称所有客户端均有分页工具。

## 验证

- 专项初版22通过，后续恢复/关闭标记等测试补齐；最终工具、工作区、Codex协议及安全检查108通过。
- 前端全量771通过、4跳过。
- 后端全量2148通过、39跳过、2失败：Hermes临时目录清理EBUSY、mobile-service本机fetch失败；相关文件和工具测试复测44/44通过。最终增加了会话恢复兼容检查及取消后的结果保护，定向检查通过，未再次运行全量。
- 网页构建、桌面构建和最终pack通过，使用本机同版本Electron45.2.3运行时；六个相关最终包模块与源码哈希一致。
- 最终包Electron五轮验证通过，包括共享片段、双方回复、关闭/恢复记忆、隐藏上下文、原生切换、文件夹、长回复分页至 PAGED_MEMORY_END_7421；renderer错误0。记录 E:/Veil-build-cache/harness-unified-smoke-46Wn3n/result.json。
- 真实账号自主工具调用验证未完成：E:/Veil-build-cache/paged-memory-live.log 返回 LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED。未切换来源、账号或计费方式，不能将协议模拟及Electron本地工具验证描述为真实模型自主翻页成功。原生CLI实验schema检查成功，但仍需额度恢复后完成线上端到端复测。

## 部署

E:/Veil-build-cache/paged-memory-final-release/win-unpacked，主进程20212，启动入口更新，profile仍E:/Veil-data；Harness59056未重启。备份 E:/Veil-backups/before-paged-memory-1796122496431 校验2572文件。888条原有用户消息逐条一致，记忆设置哈希及4990字节诊断文件保持一致。日志、schema、截图和发行保存在仓库外 E:/Veil-build-cache。
