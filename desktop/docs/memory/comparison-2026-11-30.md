# 个人记忆实现对照，2026-11-30

## 结论

本轮支持继续维护 Veil 的本地资料格式和已有检索路径。外部工具的文件存储、MCP 查询接口和版本化更新值得参考，现有证据尚不足以支持整体替换检索后端。

后续优先验证独立资料包的导入适配和只读 MCP 接口，再用更大的中文查询集测语义召回与事实有效期。当前统一格式限于消息档案，尚未实现跨产品同步或外部资料导入 Veil 聊天界面。

## 环境与边界

| 项目 | 本轮配置 |
| --- | --- |
| 系统 | Windows x64 |
| Veil | 当前工作区的 history-memory.cjs，中文双字切分加 SQLite FTS5 |
| Basic Memory | PyPI basic-memory 1.0.0，FastMCP 4.1.3，bm_search 的 text 模式 |
| MCP Memory Service | PyPI mcp-memory-service 13.1.0，memory_search 的 exact 模式 |
| Python | 本机 CPython 3.12.10，第三方依赖位于独立临时目录 |
| 外部接口 | 两个服务均实际完成 stdio MCP 初始化、列工具、写入、检索、修改和删除 |
| 资料 | 仓库中的虚构中文夹具，7 条授权消息和 1 条未授权消息 |
| 返回数量 | 每次最多 3 个结果 |
| 模型调用 | 没有调用回答生成模型，未评估语义模型质量 |

这是一组数据与接口冒烟检查。Veil 的分词全文检索、Basic Memory 的 text 查询、MCP Memory Service 的 exact 子串查询具有不同语义，结果数不能用于推导整体产品优劣。测试仅检查指定项目或存储分区的过滤结果，未测试恶意客户端、OAuth 或跨用户访问控制。

所有第三方写入均使用同一份预先脱敏的 JSONL 档案。脱敏能力因此属于档案导出层的验证，不能归功于第三方引擎。

## 查询结果

正例检查预期来源消息是否出现在前 3 项，负例检查是否没有返回来源。以下通过数包括两个负例。

| 检查 | Veil | Basic Memory text | MCP Memory Service exact |
| --- | --- | --- | --- |
| STM32 标识符 | 通过 | 通过 | 通过 |
| 机械臂控制器中文关键词 | 通过 | 通过 | 通过 |
| 意外失联能自己恢复通讯吗 | 未命中 | 未命中 | 未命中 |
| 回复使用什么语言 | 通过 | 未命中 | 未命中 |
| SQLite FTS5 混合语言 | 通过 | 通过 | 通过 |
| 无关查询，量子纠缠测量 | 无结果 | 无结果 | 无结果 |
| 未授权项目的隐藏标记 | 无结果 | 无结果 | 无结果 |
| 冒烟检查通过数 | 6/7 | 5/7 | 5/7 |

第三个查询对应的原文是“下一步测试 USB 串口断线后能否重新连接，并记录重连耗时”。本轮三种词面模式均未命中。它应进入后续中文语义评测集。

在“机械臂控制器”查询中，三者均先返回旧 ESP32 决定，再返回新的 STM32 决定。在“STM32”查询中，建议消息排在用户确认消息前面。召回资料后仍需使用角色、来源时间、确认状态和替代关系判断有效事实，本轮没有验证自动冲突消解。

## 更新、删除与可迁移性

| 检查 | Veil | Basic Memory | MCP Memory Service |
| --- | --- | --- | --- |
| 修改来源后，能找到 UPDATED-RP2040 | 通过 | 通过，显式覆盖同一笔记 | 通过，显式 versioned 更新 |
| 删除来源后，不再返回该来源 | 通过 | 通过，bm_delete | 通过，memory_delete |
| 统一消息档案往返读取 | 通过 | 使用同一档案经适配写入 | 使用同一档案经适配写入 |
| 源 ID 与正文指纹 | 统一格式保存 | 通过笔记元数据与稳定文件名关联 | 通过写入哈希与元数据关联 |

MCP Memory Service 的搜索默认输出文本和服务端哈希，夹具适配器需要将哈希映射回原始消息 ID。Basic Memory 的标准 MCP serverInfo 版本显示的是 FastMCP 版本，不能据此判断 basic-memory 包版本。本轮单独读取了包元数据。

Basic Memory 覆盖写入时，适配器需再次提供原始来源元数据。MCP Memory Service 使用显式 versioned 更新创建新版本。本轮的更新结果不代表任一引擎会自动把任意聊天中的新陈述识别为旧决定的替代。

## 环境问题与处理

1. 默认 Anaconda Python 3.13.5 缺少 _sqlite3，导致初次启动失败。切换到本机 CPython 3.12.10 后恢复，未计为第三方项目缺陷。
2. 隔离环境的 Windows Python 启动器不可用，使用系统 Python 加隔离 site-packages 运行公开 CLI 入口。启动器和包文件均位于临时目录，未修改全局 Python 包或用户的 Agent 配置。
3. Basic Memory 首次初始化触发本地嵌入模型下载，下载没有完成，MCP 调用超时。最终对照设置 HF_HUB_OFFLINE=1 和 TRANSFORMERS_OFFLINE=1，使用明确的 text 模式。
4. MCP Memory Service 默认初始化在本机超时，设置其支持的 MCP_INIT_TIMEOUT=3 后完成握手。最终词面测试关闭 ONNX，服务报告 hash embeddings 回退；查询明确使用 exact，因此本轮没有将伪向量用于语义评分。

这些情况证明部署配置需要单独验证，无法用于比较语义准确率。结果中记录了实际包版本、模式、MCP 请求和响应。原始日志与数据库未提交到仓库；临时实验目录可能随会话清理，仓库保留夹具、驱动和本报告中的结果摘要。

## 复现

数据集和 Veil 运行器随仓库提供。

```powershell
node desktop/scripts/compare-memory.cjs --out "C:/Temp/veil-memory-run"
```

为两个服务分别创建隔离环境并安装本轮版本。例如使用 uv，所有路径应替换为自己的新目录。

```powershell
uv venv --python 3.12 "C:/Temp/veil-basic-env"
uv pip install --python "C:/Temp/veil-basic-env/Scripts/python.exe" --prerelease=allow "basic-memory==1.0.0" "fastmcp==4.1.3"
uv venv --python 3.12 "C:/Temp/veil-service-env"
uv pip install --python "C:/Temp/veil-service-env/Scripts/python.exe" "mcp-memory-service[sqlite]==13.1.0"
```

用 Basic Memory 环境中的 MCP SDK 驱动两个独立服务。输出文件和它对应的状态目录必须尚不存在。

```powershell
& "C:/Temp/veil-basic-env/Scripts/python.exe" desktop/scripts/compare-memory-mcp.py --engine basic --fixture "C:/Temp/veil-memory-run" --python "C:/Temp/veil-basic-env/Scripts/python.exe" --out "C:/Temp/veil-basic-result.json"
& "C:/Temp/veil-basic-env/Scripts/python.exe" desktop/scripts/compare-memory-mcp.py --engine service --fixture "C:/Temp/veil-memory-run" --python "C:/Temp/veil-service-env/Scripts/python.exe" --out "C:/Temp/veil-service-result.json"
```

若 Windows 虚拟环境启动器不可用，脚本支持 --server-site 指定服务的隔离 site-packages。驱动端可通过 VEIL_COMPARISON_CLIENT_SITE 指定包含 MCP SDK 的隔离目录。完整 MCP 请求响应会写到结果 JSON，服务 stderr 写到对应状态目录。结果包含虚构测试内容，不应将此脚本直接用于未审核的个人档案。

## 本轮校验

- 档案定向测试 4 项通过，覆盖来源范围、往返读取、脱敏、非法 Unicode、内容篡改、身份冲突、引用副本移除、代码围栏、文件防覆盖和错误日志。
- 桌面全量测试 2,086 项通过，39 项跳过，没有失败。
- 前端全量测试 755 项通过，4 项跳过，没有失败。
- 前端 build 和 build:desktop 通过。打包命令使用本机同版本 Electron，避免下载运行时。
- Python MCP 驱动通过语法检查。两个隔离服务的实际 MCP 调用均已完成，本轮未将第三方依赖加入应用。

执行命令包括 node --test desktop/test/workspace/memory-records.test.cjs、npm --prefix desktop test、npm --prefix frontend test、npm --prefix frontend run build，以及 npm --prefix desktop run pack -- --config.electronDist=node_modules/electron/dist。

## 参考

- [Basic Memory 仓库](https://github.com/basicmachines-co/basic-memory)
- [Basic Memory 笔记格式](https://github.com/basicmachines-co/basic-memory/blob/main/NOTE-FORMAT.md)
- [MCP Memory Service 仓库](https://github.com/doobidoo/mcp-memory-service)
- [统一消息档案格式](./portable-records-v1.md)

本轮通过公开工具接口调用独立安装的软件，没有把第三方实现代码复制或加入 Veil 运行依赖。后续若决定直接集成代码，应针对采用版本核对许可证及依赖。
