# 会话文件夹（2026-11-30）

各 Agent 标题旁的文件夹图标可新建单层分类。右键会话，选择“移动到文件夹”，也可选择“未分类”。点击文件夹标题折叠/展开，标题旁提供重命名和删除操作。名称在同一个 Agent 下忽略英文大小写去重，长度为 1–60 个字符。

删除文件夹只将会话移回未分类，不删除聊天。分类不改变会话 ID、工作目录、写入权限、原生 Harness 会话绑定或全局共享记忆范围。未创建分类的 Agent 保留原有会话列表与分页；创建分类后显示该 Agent 的文件夹和未分类会话，各文件夹可独立折叠。当前只提供各 Agent 内的单层分类，不自动按标题推断类别。

## 数据与接口

- 分类独立保存在 profile 下的 `veil-private/conversation-folders.json`，正式目录为 `E:/Veil-data/veil-private/conversation-folders.json`。首次创建/变更才写入文件；重启后恢复。没有新增模型请求或分类 token 消耗。
- 主进程 `ConversationFolders` 验证输入、同 Agent 归属、重复名称、文件大小与容量，并用现有私有文件原子写入机制保存。损坏的分类文件报错并保留原件，不默默清空。删除会话后的陈旧归属在读取时过滤，下一次分类写入时清理。
- renderer 通过现有可信 preload 的四个专用接口 get/save/remove/move 管理分类，不获得文件路径或任意文件读写能力。现有每个 IPC 都拒绝不可信 renderer 的检查已覆盖新增通道。
- 现有记忆备份脚本增加分类文件白名单，备份和恢复测试确认分类随备份恢复。
- 管理弹窗支持 Escape、背景点击关闭、Tab 焦点限制、焦点返回与阻止背景滚动；原生视图使用现有遮挡机制。界面文案支持中英文。

## 验证

- `npm --prefix desktop test`：2,135 项通过、39 项跳过、0 失败。日志 `E:/Veil-build-cache/folders-desktop-tests.log`。
- `npm --prefix frontend test`：94 文件，764 项通过、4 项跳过。日志 `E:/Veil-build-cache/folders-frontend-tests.log`。
- `npm --prefix frontend run build`、`npm --prefix frontend run build:desktop`（由 pack 调用）、`npm --prefix desktop run pack -- --config.directories.output=E:/Veil-build-cache/conversation-folders-release-1796050001` 通过。最后两处调整为标题栏布局与空文件夹的 aria-controls，随后在最终包中通过 Electron 验证；未因此重复全量测试。
- 存储测试覆盖重启持久化、同 Agent 限制、重复名称、失效会话、损坏数据保留、移回未分类、删除分类后对话/原生绑定/权限保持原样。前端测试覆盖完整创建/移动/重命名/删除、持久分类加载、折叠、空文件夹与 Escape/focus/scroll。
- `desktop/scripts/smoke-harness-unified.cjs` 复用独立合成 profile，通过正式 IPC 创建分类、右键移动、重命名、折叠，重载后展开并实际点击打开会话，再删除分类；确认两条原会话和原文保留。此后两次自动记忆发送检查仍通过。本轮没有向线上模型发送测试请求。
- 最终包的 Electron 45.2.3 可见测试窗口和实际鼠标事件验证通过，renderer 错误为 0。资料及截图：`E:/Veil-build-cache/harness-unified-smoke-AVLJwg/result.json`、同目录 `conversation-folders.png`。所有资料为虚构数据。
- main-ipc、preload、分类存储三个打包模块哈希匹配，打包前端入口与构建产物一致。

## 正式运行

备份 `E:/Veil-backups/before-conversation-folders-1796050001` 共 2,542 个文件，校验通过。启动入口原件在 `E:/Veil-build-cache/conversation-folders-launchers-1796050001`，旧包保留。确认 Veil 无运行任务后，启动入口更新为最终包并切换主进程 7872 → 35404，profile 仍是 `E:/Veil-data`。

切换前为 47 分组、2,264 消息、863 用户消息。正文和记忆设置核对结果保存在 `E:/Veil-build-cache/conversation-folders-profile-{before,after}.json`，不记录原文。没有自动归类正式会话或修改原生工作区注册表。

切换后数量、用户原文排序哈希与记忆设置哈希一致，诊断日志无新增；手机服务 18789 由新主进程监听，原生 Harness 服务 59056 未重启。正式后台 `2026-11-30T14:36:18.145Z` 状态 idle：mirrored=35、原有缺失本地镜像保护记录=1、failures=0。
