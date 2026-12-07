# 跨 Agent 记忆现场验收（2026-11-30）

用户确认 Harness 页面恢复后授权开始跨 Agent 验收。本轮测试结果位于 `E:/Veil-build-cache/cross-agent-acceptance-M88DPT/result.json`，测试档案也在同一隔离目录，不是正式个人数据备份。

## 实际测试与范围

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 本地 Qwen → Harness | 通过 | Qwen 真实 Ollama 回复持久化到隔离 LocalWorkspace；新 Harness 会话收到正常 sendMessage 自动附带的历史，答对随机测试标签，并引用原始消息 ID |
| Harness → 本地 Qwen | 通过 | 排除原始 Qwen 会话，只检索 Harness 记录；Qwen 答对标签，引用 Harness 消息 ID |
| Harness 明确请求搜索 | 通过 | 真实原生模型调用一次 MCP，从正式历史获得 3 条结果；来源 ID 均存在，回复引用来源 |
| Harness 自然询问过去项目 | 本次通过 | 未指定工具名，原生模型主动调用两次记忆搜索，合计获得 6 条结果；来源 ID 均存在，回复引用来源，无其他工具调用 |
| 排除源会话 | 通过 | 反向测试实际投递的历史中不含被排除源消息条目 |
| 关闭共享、排除目标会话 | 通过 | attachHistory 返回原请求，不附带历史 |

本地 Qwen 使用注入的测试 runner 调用真实 Ollama API，未验证 Qwen 原生 CLI。Harness 使用实际默认模型、实际 RPC 与实际 MCP，没有修改其模型或提供方配置。不能把这次结果扩展成所有 CLI、所有模型均已验证。自动附带历史和模型主动调用 MCP 是两条不同的通道：前者的成功不要求额外调用 MCP，后者取决于模型行为。本次自然询问成功不保证以后每轮都会搜索，关键词检索也不保证召回所有相关记录。

测试创建了明确标为只读验收的原生会话；源资料为合成测试信息，不是真实偏好。正式会话数据中检查未发现星砂测试标签或验收分组。正式历史检索只读取，测试输出未打印正式历史正文。

首轮临时验收脚本没有兼容原生 user/message 缺少 turn 字段的情况，虽原生回合已完成，脚本仍误判超时。修正脚本为从对应 turn/start 获取归属后完整重跑通过；没有为通过验收修改产品行为。首轮失败记录仍保留在 `E:/Veil-build-cache/cross-agent-acceptance-OdubEF`。

## 后台及启动入口

正式库摘要在本轮开始时为 137 条，最终成功测试期间从 145 增至 146 条，证实后台继续推进。随后检查：146 条摘要中 96 条为部分有效结果；当时共有 976 个输入批次，133 个失败或部分批次有重试记录。还没有整理完毕，不能将摘要条目数当成完全成功批次数。原文检索不依赖全部摘要完成。

现场正式档案已包含 41 个分组、1,878 条消息，其中 30 个为 Harness 镜像分组；这些是现场快照，不承诺后续不变。共享、本地整理保持开启，模型 `qwen3.5:4b`，正式配置没有新增排除项。本轮范围控制测试只改隔离目录配置。

桌面 `Veil.lnk` 仍调用原有 `C:/Users/Rain/AppData/Local/Veil/launch-local.vbs`，该包装器已指向验证过的 `E:/Veil-build-cache/memory-release-1796024230/win-unpacked/Veil.exe` 并显式指定 `E:/Veil-data`。保留 HERMES_HOME、DSH_HOME 和 PATH 配置；包装器原件保存在验收目录的 `launch-local.before.vbs`。不要清理此正在使用的发布目录。开发者仍可显式运行仓库的 `start-veil.ps1`，日常入口不会再隐式构建开发版。

通过 cscript 实际执行包装器成功，单实例锁将启动交给既有 PID 22808，未创建另一数据实例；手机服务 18789 仍由该 PID 监听。

## 本轮执行命令

```powershell
node E:/Veil-build-cache/verify-cross-agent.cjs
node E:/Veil-build-cache/verify-cross-agent-reverse.cjs E:/Veil-build-cache/cross-agent-acceptance-M88DPT
C:/Windows/System32/cscript.exe //nologo C:/Users/Rain/AppData/Local/Veil/launch-local.vbs
```

仅新增现场验收记录和修改本机启动包装器，产品源码未修改。本轮未重跑全量测试、前端构建或打包；此前构建验证见 stability-2026-11-30.md。主窗口页面恢复由用户确认，本轮主要验证记忆链路，不宣称逐一点击所有 Agent 的界面完成验收。
