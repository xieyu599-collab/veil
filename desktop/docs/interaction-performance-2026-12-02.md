# 第一轮交互性能优化

## 修改

personal-memory.cjs 以工作区为 WeakMap 生命周期缓存消息分块和摘要批次哈希。逐次比较原始正文、所属会话、角色和 Agent 等基本字段，支持原对象内修改。未变消息不再重复脱敏、切片；会话顺序、标题或源片段变化会重建相应批次，批次内部仍复用未变部分。每次替换缓存，移除删除或排除的来源。后台整理在扫描前就检查前台运行状态，前台 Agent 执行时让出处理。没有修改模型配置或提炼内容协议。

history-memory.cjs 首次建索引不再为不存在的新片段执行 DELETE，尤其避免全文表按非索引 ID 逐条扫描。已有片段的修改、缩短、删除及排除仍执行原有清理。原始聊天持久化及原子写入、fsync、发送失败回滚语义保持。

新增 scripts/benchmark-local-interaction.cjs。传入工作区 JSON 的绝对路径，仅读取源文件，写入独立临时目录，只输出时间、大小和数量，不输出正文。可用 VEIL_BENCH_SOURCE 指定旧包 ASAR，在相同 Electron Node 运行时作对照；脚本输出目录包含聊天副本，应视作私人数据保管。本轮未调用模型或将私人聊天发到外部服务。

## 测量结果及限制

固定副本 23,853,538 字节、2463 条消息，相同运行时七次采样。旧摘要扫描 88–115ms；新首次约94ms，后续约1.2–3.2ms。缓存不消除首次完整扫描。

相同数据的首次搜索建索引单次对照：旧21,624.55ms，新2,018.01ms；后续一次检索分别514.49ms、61.18ms。数据相同，但测试期间另有检查负载，未作严格受控重复实验，不能将比例推广至所有机器。记录在 E:/Veil-build-cache/interaction-index-before.log、interaction-index-after.log；摘要对照在 interaction-fixed-before.log、interaction-fixed-after.log。

保存仍同步序列化、写入和刷盘；固定副本多数保存约280–660ms，较早新目录首次写入样本约3.9秒，存储及系统负载影响大。快照生成约0.2–5ms。不能用快照差异宣称这次优化了它。

最终包真实数据副本 Electron 五轮采样：2419 帧，p95=24.3ms、max=261.1ms。没有有效的相同场景旧版帧率对照，不能宣称整体帧率改善或零卡顿。旧脚本先因已移除进度栏断言失效，再遇到首轮冷索引超过20秒；更新断言后的最终脚本还修正了自动化填字后未等待按钮启用就点击的竞态。脚本适配不计为产品优化。正式小数据桌面检查独立完成。

## 验证

- `npm --prefix frontend test`：96 文件、772 通过、4 跳过。
- `npm --prefix desktop test`：2161 通过、39 跳过、0 失败。此轮开始于最终索引调整前；最终版本另运行 `node --test desktop/test/workspace/history-*.test.cjs desktop/test/workspace/personal-memory.test.cjs desktop/test/workspace/conversation-memory-tools.test.cjs`，42/42 通过。覆盖增量与冷重建一致性、原地编辑、排序、移动、改名、删除、排除和前台让出，以及历史检索权限和分页。
- `npm --prefix frontend run build`、pack 内调用的 `npm --prefix frontend run build:desktop` 完成。
- `npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/interaction-final-release --config.electronDist=E:/Veil/desktop/node_modules/electron/dist` 完成；七个相关源码模块及前端入口与包内哈希一致。
- 最终包 `electron desktop/scripts/smoke-harness-unified.cjs`：五轮、草稿、文件夹、窄屏、原生入口、自动历史、双方消息与分页检查通过，renderer 错误0。E:/Veil-build-cache/harness-unified-smoke-gUuk5n/result.json。
- 真实数据副本最终五轮通过，renderer 错误0，记录 E:/Veil-build-cache/harness-unified-smoke-HZv8dK/result.json 及 frame-gaps.json。大数据脚本省略文件夹流程，不能用其结果标志证明文件夹；以正式小数据脚本为准。

## 部署

本机发行 E:/Veil-build-cache/interaction-final-release/win-unpacked，主进程8036，继续使用 E:/Veil-data。备份 E:/Veil-backups/before-interaction-1796193286713 校验2605文件。原有952条用户消息正文、ID、所属会话、时间逐条一致；后台新增2条原生用户消息，未删除原有用户消息。记忆设置哈希及原有5119字节诊断日志不变，Harness 18123进程59056未重启。部署后后台同步38/38、跳过0、失败0。

下一轮重点是同步保存：需重新设计写入队列、确认语义与崩溃恢复，或评估本地 SQLite 增量存储。不能只删除 fsync、延迟写盘或隐藏状态来掩盖停顿。
