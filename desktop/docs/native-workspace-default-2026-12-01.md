# Harness 默认进入原生工作区

App.vue 的初始展示及切换会话后的展示均改为原生工作区。只有 DeepSeek Harness 单 Agent 会话启用该展示，其他 Agent 保持原有页面。右上角可以切换统一聊天，同一会话内双向切换保留草稿；重新打开会话恢复原生默认值。

未改变发送、记忆同步、模型配置和文件权限。原生入口仍按需检索共享记忆，发送前自动附带历史使用现有统一聊天入口。

验证：

- 前端全量 770 通过、4 跳过。
- 网页构建、桌面构建（pack 内执行）和打包通过。
- 最终包 Electron 45.2.3 检查默认原生、双向切换、草稿保留、分类 CRUD 与弹窗遮挡、重载定位、四轮统一发送及记忆更新、窄窗口布局，通过且 renderer 错误 0。记录 E:/Veil-build-cache/harness-unified-smoke-rfwqzs/result.json。
- 后端全量 2145 通过、39 跳过，1 个 Hermes 测试清理 Windows 临时目录 EBUSY，行为断言通过。该文件单独复测 4/4 通过。日志 E:/Veil-build-cache/native-default-desktop.log 和 native-default-hermes-recheck.log。没有宣称全量零失败。

部署目录 E:/Veil-build-cache/native-default-release/win-unpacked，启动入口已切换，正式主进程 PID 37028。备份 E:/Veil-backups/before-native-default-1796106933937，2554 文件校验通过。原有 863 条用户消息逐条保留、无新增部署诊断、记忆设置哈希一致，profile 仍为 E:/Veil-data。
