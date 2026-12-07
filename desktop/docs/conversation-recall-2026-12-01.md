# 指定 Agent 的双方对话回忆

历史概览从每个会话一条用户消息升级为会话窗口：最多选三个授权会话，每个锚点前后各两条 user/agent 消息；包含回复及追问，按来源会话内顺序输出，并保留 messageId、角色、时间、chunk offset 和 sourceAgent。

每条消息最多读取两个 1200 字符索引块，每个会话约 5200 序列化字符预算，整体最多 24 块、20000 字符（包括当前问题和封装）。优先锚点及后续回复，其次向前补齐。读取现有已脱敏索引，复用排除范围、单次禁用和现有清理逻辑，不直接发送未脱敏正文。

明确问到会话名称时优先该会话；“继续”等现有短追问会从本会话最近的实质用户问题恢复指定 Agent 的范围，并按当前授权重新检索。没有从旧的附带证据中提取新查询。普通关键词检索继续使用现有路径，未实现模型直接调用任意页完整会话的工具。原生 Harness 的检索入口与统一聊天的发送前附带保持原有边界。

前端解析器接受有界会话窗口，后台历史仍默认隐藏，手动引用最多三项的交互不变。提示明确内容为可能截断的对话窗口，不将建议或历史回复当作任务完成证明。

验证：后端专项17通过；前端全量771通过、4跳过；后端全量2147通过、39跳过、0失败。网页构建和pack（包含桌面构建）通过。初次pack等待Electron下载，终止该专属构建进程后，以本机同版本45.2.3运行时重新pack成功，没有修改系统网络。

源码与最终包Electron五轮检查通过：默认原生、统一聊天切换、草稿保留、分类及弹窗、记忆更新、单次关闭恢复、来源Agent回复读取及隐藏上下文。renderer错误0。最终包记录 E:/Veil-build-cache/harness-unified-smoke-GRcKyo/result.json。

真实ChatGPT账号经CodexAccountService读取合成Harness历史。标签仅出现在来源Agent回复中，返回 CHECK-32，synthetic-agent-7421，18819毫秒，source=account。记录 E:/Veil-build-cache/codex-account-recovery-yuVpOo/result.json；未代发正式用户业务请求或发送真实历史进行模型验证。

部署 E:/Veil-build-cache/conversation-recall-release/win-unpacked，PID57708；原启动入口备份及2572文件备份位于 E:/Veil-backups/before-conversation-recall-1796116348659。887条原有用户消息逐条不变，记忆设置哈希不变，诊断仍4990字节。profile仍 E:/Veil-data。
