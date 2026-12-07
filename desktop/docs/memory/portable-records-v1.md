# 个人对话档案 v1

本格式用于把用户选中的 Veil 文本消息导出为可以独立读取、校验和建立索引的资料。JSONL 为机器读取格式，Markdown 为阅读副本。SQLite 索引可以从资料重建。

## 记录与身份

每行一个 UTF-8 JSON 对象，字段定义见 [JSON Schema](./records-v1.schema.json)。所有字段均显式保存，未知字段和未知版本会被拒绝。

| 字段 | 含义 |
| --- | --- |
| schema / version / kind | 固定为 veil-memory / 1 / message |
| id | message- 加上 source 对象的规范 JSON 的 UTF-8 SHA-256 |
| source.application | 来源工具，当前导出器写 veil |
| source.instanceId | 用户指定的稳定实例名，例如 owner-desktop，用于区分本机不同资料库 |
| source.conversationId / messageId | 来源原生会话和消息 ID |
| conversationTitle | 会话标题 |
| role / agent | user 或 assistant，以及原始 Agent 标识。assistant 内容保留为助手陈述 |
| occurredAt | 标准 UTC ISO 时间，毫秒精度。来源时间无法可靠解析时为 null |
| content / contentHash | 正文及其 UTF-8 SHA-256 |
| transformations | 已执行的转换，包含已知凭据脱敏和历史引用副本移除 |

规范 JSON 的对象键按字典序递归排序，数组保持原顺序，使用 JSON 字符串编码且不添加空白。采用 Veil 已有的 canonicalJson 实现。记录 ID 取决于来源身份，正文修改后 ID 保持稳定、contentHash 改变。指纹用于一致性校验，无法作为来源真实性的签名。

校验器除 JSON Schema 外还检查实际日期、ID 推导、正文指纹、非空正文、已知凭据，以及 UTF-8 大小限制。每条完整记录上限为 1 MiB，整个档案上限为 64 MiB。

## 导出范围与内容处理

导出必须指定实例名和至少一个会话 ID。原始数据文件保持原样。导出器包含用户和 Agent 文本，忽略系统诊断消息、附件二进制、运行凭据、权限和客户端配置。已识别的正文和标题凭据使用现有 redactSecrets 处理，规则无法保证识别所有敏感信息，导出前仍应核对所选资料。

Veil 附加到消息末尾的 veil-history-context 引用块会被移除，并记录 history-attachment-omitted。引用块可能包含未选中会话的副本，原始来源应通过其所属会话单独选择导出。

Markdown 副本按消息保留来源、角色、时间、指纹和正文。正文放入足够长的代码围栏，供人阅读和其他工具重新处理。它不把聊天自动转换为已确认的长期事实。

## 去重、变更与删除

重复的相同记录在读取时去重。同一个 ID 对应不同内容或元数据时，读取器报 MEMORY_RECORD_CONFLICT，要求调用方显式处理冲突。v1 不采用最后一条覆盖前一条的规则。

当前工具支持导出、校验和 Markdown 转换。decodeRecords 可以让后续导入器读取记录，但本轮未将外部记录写入 Veil 原生会话。它也不提供同步删除、删除墓碑或已分发副本的撤回。确认记忆、有效时间和替代关系保留给后续版本设计。

## 命令

在仓库根目录运行，替换下面的占位路径和 ID。输出文件必须尚不存在，工具不会覆盖已有文件。

```powershell
node desktop/scripts/memory-records.cjs export --workspace "C:/data/veil-workspace.json" --instance owner-desktop --group group-id --out "C:/data/archive.jsonl"
node desktop/scripts/memory-records.cjs validate --input "C:/data/archive.jsonl"
node desktop/scripts/memory-records.cjs markdown --input "C:/data/archive.jsonl" --out "C:/data/archive.md"
```

同一个来源资料库应始终使用相同实例名。另一个本地资料库应使用不同名称，避免原生消息 ID 碰撞。

## 对照夹具

desktop/samples/memory-comparison/zh-cases.json 只包含虚构资料。运行以下命令创建新的结果目录，生成档案、阅读副本、查询集和 Veil 检索结果。

```powershell
node desktop/scripts/compare-memory.cjs --out "C:/Temp/veil-memory-comparison-new-run"
```

测试关注 top-3 来源命中、无关查询、会话范围过滤、修改后可检索和删除后排除。它不评估回答生成、事实冲突推断或真实历史的检索准确率。外部后端的对照结果必须记录包版本、实际检索模式和所用模型，无法加载语义模型时不能把伪向量回退计入语义效果。
