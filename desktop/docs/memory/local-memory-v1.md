# 本地全局记忆初版

本版使用当前 Veil 用户目录存储全部新增记忆数据，不引入云端存储、容器或必需的模型服务。2026-11-30 核查到本机正在运行的 Veil 使用 `--user-data-dir=E:\Veil-data`，因此沿用该目录，没有复制、搬移或改写原始聊天。

## 已实现

- 通用设置新增“本地个人记忆”：全局自动回忆、本地整理模型、排除会话、整理进度、最近 20 批草稿及原文引文。
- 全局开启后，所有已进入 Veil 本地存储的普通会话均可检索，未来新会话自动加入。无需为每个目标会话另选来源；当前会话自身不重复附加。
- 排除会话不参与后台整理和历史索引；在排除的目标会话中不自动附加其他历史。
- 后台串行处理，每批最多 3 段，每段最多 1,200 字符，为中文输入及 JSON 格式约束预留上下文空间；长消息继续切片，不只整理开头。已完成且原文未变的批次不重复调用模型。
- 固定请求本机 `127.0.0.1:11434`，只接受已安装的本地 Ollama 模型。不下载模型、不跟随 HTTP 重定向、不使用系统代理，不向云端回退。
- 输出按 JSON 格式校验，记忆必须带有效来源与逐字引文。助手来源强制标成未获用户确认的记录；所有摘要均为机器整理草稿。
- 摘要记忆中的措辞可补充关键词索引，检索结果仍返回含原始引文的正文片段。摘要不代替原文，也不直接作为已确认事实发送。
- 原文修改、删除、排除或模型切换后，不再使用旧草稿。推理期间发生变动会丢弃该次结果，后续重新整理。
- 前台 Agent 运行时暂停整理；开始前台任务会中止正在进行的后台请求。退出应用时停止定时任务并中止请求。

## 存储位置

在当前实际用户目录 `E:\Veil-data` 下：

| 文件 | 用途 |
|---|---|
| `veil-workspace.json` | 原始对话、分组等现有数据 |
| `veil-private/personal-memory.json` | 全局开关、模型选择、排除范围 |
| `veil-private/memory.sqlite` | 派生摘要、记忆草稿、来源与原文指纹 |
| `veil-private/history-index.sqlite` | 可重建的检索索引 |
| `veil-private/harness-sessions.json` | 原生 Harness 会话关联 |

附件继续使用现有 `attachments` 等目录。原生 Agent 自己的数据仍由原生工具管理。记忆服务始终跟随 Veil 当前用户目录，不单独写到 C 盘。

## 本机模型核查与使用

本机约 16GB 内存，RTX 4060 Laptop GPU，显存约 8GB。Ollama 模型清单确认已安装 `qwen3.5:4b`，模型大小约 3.32GB，Q4_K_M 量化，文件位于 `E:\Ollama\models`。启动时发现服务没有响应，通过已有 `E:\Ollama\Start-Rain.ps1 -ServerOnly` 启动，没有修改启动脚本或原生 Agent 配置。

1. 退出旧版 Veil 后，通过 `E:\Veil-build-cache\Start-Veil-Memory.cmd` 启动本次构建。它固定使用 `--user-data-dir=E:\Veil-data`；不要同时用两个实例写同一个目录。
2. 打开 设置 → 通用 → 本地个人记忆，确认全局开关、本地整理和模型选择。
3. 本机 Ollama 已启动时，后台会按批整理，也可点击“立即整理一批”。未启动时显示错误并重试；普通原文检索不依赖模型在线。
4. 在使用 Veil 发送流程的其他 Agent 会话中正常提问，相关原文按需自动附加，仍显示来源。

当前用户已明确选择全局共享和本地整理；本轮会在该 E 盘用户目录首次创建配置并选择已有的 Qwen 模型。若配置已经存在则保留，不覆盖用户设置。其他用户目录默认关闭，需在设置中开启。

## 边界

- 全局范围是 Veil 已收集的对话。原生工具中尚未同步的记录不会凭空进入数据库。
- Harness → Veil 的同步沿用原有机制；直接在 Harness 原生输入框发送消息，尚不会读取 Veil 的全局记忆。各原生入口仍需使用它们支持的接口逐个接入。
- 本版提供关键词加记忆措辞的检索，未实现向量嵌入、自动确认事实、跨设备同步或跨原生工具删除同步。
- 摘要主要用于浏览和辅助找回原文。本版没有用摘要替换发给 Agent 的全部历史片段，因此不承诺固定 Token 节省比例。
- 本地整理没有外部模型 API Token 费用，但会使用显存、内存、算力与电力。向在线 Agent 附加的原文仍计入其输入 Token。
- 原始数据优先保留；本版没有额外新增完整备份恢复入口。系统临时目录中的测试档案不是个人数据备份。

## 可重复校验

```powershell
node --test desktop/test/workspace/personal-memory.test.cjs
node --test desktop/test/security/main-security.test.cjs desktop/test/security/preload-security.test.cjs
node desktop/scripts/smoke-personal-memory.cjs qwen3.5:4b
```

真实模型脚本只使用虚构对话。本轮观测到一次约 21.2 秒的整理，3 条虚构原文得到 1 份摘要和 3 条有可核对引文的记忆。这不是性能基准，不代表所有批次耗时。

Electron 的 `smoke-harness-history.cjs` 在隔离用户目录中验证原生视图的自动同步、全局自动回忆投递、原文检索、持久化与停止轮询。原生接口和最终 Agent runner 为虚构实现。此 Windows 环境的嵌入视图截图返回 `UnknownVizError`，脚本单独记录 `screenshotSaved: false`；功能断言照常执行。完整应用的设置界面另通过 computer-use 在独立 E 盘目录中实际操作验证：开启、保存、模型整理、进度、记忆草稿、引文和中英文切换。

Ollama 请求格式依据 [官方 API 文档](https://github.com/ollama/ollama/blob/main/docs/api.md)，不启用模型工具调用。

## 最终检查记录（2026-11-30）

- 最新相关定向测试：73 项通过。
- `npm --prefix desktop test`：2,100 项通过，39 项跳过，无失败。首轮发现新增 IPC 缺少测试清单登记，补齐后全量重跑通过。
- `npm --prefix frontend test`：758 项通过，4 项跳过，无失败。
- `npm --prefix frontend run build`：通过。
- `npm --prefix desktop run pack -- --config.electronDist=node_modules/electron/dist`：通过，包含 `build:desktop`。校验了最终 app.asar 确实包含前台任务中止后台整理和缩小的中文分批设置。
- 真实本机 Qwen 的虚构资料整理验证通过两次，均得到 1 份摘要及 3 条有来源的记忆。
- Electron 45.2.3 的全局历史投递验证通过；嵌入视图截图不可用已单独标记。完整应用设置界面的实际 Windows 操作验证通过。
- 已为现有 `E:\Veil-data` 首次写入全局开启、本地整理开启、`qwen3.5:4b`、排除范围为空的配置。没有重启或关闭用户原有实例，退出旧实例并通过上述入口启动后生效。
