# 统一发送与 Harness 自动记忆（2026-11-30）

## 使用方式

在 Veil 左侧选择 DeepSeek Harness 会话，默认显示 Veil 的统一时间线和输入框。直接发送即可经过已有的自动历史检索，不必先勾选其他会话，也不依赖模型主动调用 MCP。前提是本机全局记忆共享已开启，目标会话与来源会话未被排除。

新建 Harness 对话首次发送时，通过其本地原生服务创建会话并保存绑定；已有绑定继续原生会话。通过原有模型设置解析选项，不额外指定供应商或更换原生模型。发送权限继续由 Veil 当前会话的只读/显式写入授权决定。只有不存在原生 Web 启动组件、且尚未关联原生会话的 CLI 安装保留原 CLI 回退；已绑定会话的认证、启动或执行失败不会自动改用另一会话。

顶部“原生工作区”是可选入口。进入后使用 Harness 自己的界面，其发送过程不经过 Veil 统一预处理，记忆仍取决于其按需 MCP 调用。切回“统一聊天”恢复草稿；切换到另一条会话后默认恢复统一聊天。Veil 自身发送或运行中禁止切换视图。原生工作区仍是原服务的工作区页面，不保证定位到 Veil 当前选中的会话。

## 检索边界

- “接着做”“下一步”等简短追问使用当前会话最近一条有实际主题的用户消息构造检索词，跳过连续泛化追问，剥离之前附带的历史，避免旧引用反复充当新检索主题。没有可用主题时不猜测其他会话的主题。
- 显式新问题继续使用其自身检索词。本轮没有增加在线模型查询改写请求。
- 仍使用现有本地关键词索引和摘要检索提示；最多附带三段来源原文，保留消息 ID、角色、时间和校验哈希。它是相关信息检索，不是把全部对话塞入每轮请求，也不保证每条相关信息都命中或被模型采纳。
- 新建并绑定的原生会话即使尚未出现在外部工作区注册表，也由后台同步跟踪；只处理已有且存活的显式本地绑定，遵守归档、移除和空会话条件，不修改外部注册表。
- 原始档案和记忆设置继续位于 `E:/Veil-data`，没有云端会话存储或新服务器依赖。自动附带的原文会成为所选 Agent 的输入，使用在线模型时会计入输入 token。
- 不支持接入的独立官方 App 不会自动共享。原生传输原有的图片附件限制继续生效，不能把此次变更理解为支持所有客户端、工具和附件。

## 验证证据

- 前端全量测试：93 文件通过，761 项通过、4 项跳过。普通网页构建、桌面构建和桌面打包通过。
- 定向测试覆盖原生会话创建与持久化、失效 ID、取消/工作区变化、启动回退边界、自动历史附带、连续追问、明确新主题、关闭共享、工作区切换与咨询引用路径。
- `desktop/scripts/smoke-harness-unified.cjs` 在 Electron 45.2.3 中使用独立 profile，验证真实 Vue 界面的默认统一输入框、原生 WebContentsView 切换、草稿保留、发送、更新后追问和 820 像素窗口布局。合成数据模式不调用在线模型。
- 实际本地 Harness 服务测试仅发送两轮虚构项目 `VEILMEM7421`。第一轮从另一个 Agent 的会话取到 `CHECK-32`；将源消息改为 `CHECK-47` 后，第二轮只发送“接着做”，实际请求和回答均使用新值。两轮均引用正确来源消息 ID，原生记录中工具调用为 0；创建会话一次，没有 selectModel 调用。
- 实际测试资料：`E:/Veil-build-cache/harness-unified-smoke-WgzK6l`。最终包的合成 Electron 检查（包含运行中禁止切换）：`E:/Veil-build-cache/harness-unified-smoke-r7dmLL/result.json`。截图和日志位于对应测试目录，不放在仓库根目录，不包含正式聊天内容。
- 最终包 `E:/Veil-build-cache/harness-unified-release-1796043654/win-unpacked` 已校验 main、Harness 会话服务、历史检索及原生视图四个模块源码哈希匹配。

首次后端全量结果为 2,129 通过、1 失败、39 跳过；未据此认定是本次改动或并发负载导致。保留完整日志重新执行同一个 `npm --prefix desktop test` 后，2,130 项通过、39 项跳过、0 失败，耗时约 522 秒。日志在 `E:/Veil-build-cache/harness-unified-desktop-tests.log`。首次失败未复现，原因尚未确认，不能表述为已修复该失败。

## 正式版本切换

备份 `E:/Veil-backups/before-harness-unified-1796043654` 共 2,520 个文件，校验通过。启动入口的原件在 `E:/Veil-build-cache/harness-unified-launchers-1796043654`。确认 Veil 账本所有任务终结后，只停止旧主进程 54680，启动已验收的新包；新主进程为 37836。`launch-local.vbs` 和 `Start-Veil-Memory.cmd` 已指向新包，profile 继续使用 `E:/Veil-data`，旧包保留供回退。

切换前后 47 个分组、2,239 条消息、854 条用户消息；用户原文排序哈希与记忆设置哈希一致，诊断日志没有新增。手机服务 18789 由新 Veil 进程监听，原生 Harness 的 18123 服务进程 7288 未重启。资料核对脚本和无原文的结果位于 `E:/Veil-build-cache/harness-unified-profile-{audit.cjs,before.json,after.json}`。

正式后台在 `2026-11-30T13:17:42.454Z` 返回 idle：eligible=36、mirrored=35、running=0、skippedMissingLocal=1、deferred=0、failures=0。原有缺失本地镜像保护记录继续保留，不能把它解释为新同步失败，也没有自动恢复它。该状态表示来源采集完成，不代表全部摘要已整理完毕。

## 随后发生的连接故障与修复

用户截图显示 `LOCAL_HARNESS_UNAVAILABLE`。检查时 18123 没有监听，后台同步也在重试；稍后原生服务由 Veil 拉起为进程 59056，list API 恢复。旧进程 7288 已退出；外部日志有 stale-web 回收记录，但现有证据不足以判断最初不可达的完整原因，不将旁路 relay 日志当作根因。

确认的 Veil 缺口是正式 `local-workspace:send` IPC 在调用执行器之前，先对已有 Harness 绑定执行 refresh。若服务不可达，这里直接失败，无法进入执行器内的启动检查。原先 Electron 验证脚本直接调用 workspace.sendMessage，跳过了这个 IPC 边界，因此没有覆盖该问题。

修复在正式 IPC 的列表、绑定、已绑定刷新和发送预检查中接入同一个 HarnessNativeLauncher。服务恢复时，对原登录 cookie 返回 401 的 list/page/projections/modelCatalog 只重新认证重试一次；prompt/create/cancel 等写操作不重试，不重放失败的业务请求。增加 IPC 启动顺序、启动失败、原生忙碌阻止发送、普通 Agent 不受影响、401 恢复和重试上限测试。

146 项定向测试通过。更新后的 Electron 脚本经过正式 IPC，在最终修复包中完成两轮实际原生模型测试，验证来源引用与更新后追问；资料在 `E:/Veil-build-cache/harness-unified-smoke-pLKpy6`。桌面 pack（含桌面前端构建）通过，main、main-ipc 和 Harness 会话模块打包哈希一致。前端产品源码未改，前端全量测试与普通网页构建沿用本轮之前的通过结果。

备份 `E:/Veil-backups/before-harness-recovery-1796046000` 共 2,542 文件，校验通过。确认无 Veil 运行任务后切换到 `E:/Veil-build-cache/harness-recovery-release-1796046000/win-unpacked`，新主进程 7872；原生服务进程 59056 保持不变。切换前后为 47 分组、2,248 消息、858 用户消息，用户正文与记忆设置哈希一致，无新增诊断。无原文的核对结果在 `E:/Veil-build-cache/harness-recovery-profile-{before,after}.json`。

修复后的 `npm --prefix desktop test` 全量结果为 2,132 通过、39 跳过、0 失败，耗时约 508 秒，完整日志 `E:/Veil-build-cache/harness-recovery-desktop-tests.log`。正式后台在 `2026-11-30T13:33:46.561Z` 保持 idle，35 条镜像同步、1 条原有缺失本地镜像保护记录、0 失败。没有重发截图中的业务请求。

复现命令：

```powershell
npm --prefix desktop test
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run build:desktop
npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/<unique-release>
# 清除 ELECTRON_RUN_AS_NODE，再用 Electron 启动：
desktop/node_modules/electron/dist/electron.exe desktop/scripts/smoke-harness-unified.cjs
# --live 会对原生模型执行两轮虚构、只读测试；保留独立数据便于核对。
```
