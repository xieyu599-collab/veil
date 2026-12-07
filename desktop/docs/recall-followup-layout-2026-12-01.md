# 状态条占位、记忆追问范围和工具审计

ConversationTimelineView 将进度条从 message-scroll 移到独立flex行；conversation-task.css 不再吸顶覆盖消息。保留透明背景和布局占位，消息只在下方滚动。并排阅读继续使用现有并排状态展示。

history-memory 新增 recallKinds：明确指定Agent的回忆请求优先；“你现在知道什么”“为什么看不到”“继续讲这个话题”等有界短追问，从本会话最近12条用户消息恢复最近实质问题中的Agent范围，先剥离附带上下文，避免将证据当查询。明确新话题阻止回溯。无此意图的普通问题保持原关键词路径。

同一范围用于自动附带及分页工具过滤，仍逐次校验分享设置和来源排除。不是所有自然语言追问都能可靠推断，也不承诺每轮模型都调用工具。主进程提供的工具说明要求历史证据不足时先查证，区分无结果、关闭、错误及预算耗尽。

Codex请求处理记录实际工具开始、完成、失败事件；完成详情只含结果数及是否有下一页，不记录历史正文和查询参数。“搜索共享历史”“读取历史对话”通过既有中英文系统显示在执行详情。未调用工具时不能据此宣称已完整查阅历史。

验证：前端全量771通过、4跳过；后端全量2153通过、39跳过，1项legacy CLI测试在清理Windows临时目录时EBUSY，该项单独复测3/3通过。最终相关专项26通过，含实际审计事件断言。网页构建、桌面构建和pack通过。

最终包Electron五轮验证通过，包括状态条在滚动区外且bottom不超过scroller.top、滚动定位、记忆开关/更新、双方回复、分页、原生切换及文件夹；renderer错误0。记录 E:/Veil-build-cache/harness-unified-smoke-bZam53/result.json。

真实ChatGPT账号测试成功，先搜索再读取三页（8、8、3条）并找到最后一页的PAGED_OK_7421。显式工具提示测试记录 E:/Veil-build-cache/paged-memory-live-dJsur2；不含工具名称的自然问题“查一下我和DeepSeek关于机械臂的历史讨论，最后确定的校验标签是什么”也成功，记录 E:/Veil-build-cache/paged-memory-live-fCN0ED/result.json。均为合成会话，没有将真实私人历史发送作验证。

部署目录 E:/Veil-build-cache/recall-followup-release/win-unpacked，PID13580。备份 E:/Veil-backups/before-recall-followup-1796125738146 校验2583文件。890条原有用户消息逐条一致，记忆设置哈希及诊断4990字节不变。仍只为Veil独立Codex执行路径提供分页工具，未扩展原生Harness或关联Codex桌面线程的工具接入。
