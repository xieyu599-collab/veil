# Veil

[English](README.md) · [架构](architecture.md) · [桌面说明](desktop/README.md)

Veil 是本地优先的 Electron Agent 工作台，支持单独对话、多模型并发回复、独立会话窗口、本地附件和内嵌 SSH 终端。Agent 在主进程运行，界面通过经过校验的 preload API 调用。工作区写入需要用户明确授权。

Agent 能否使用取决于各自的安装、原生配置和账户状态。模型调用按对应服务商的规则计费。会话记录保存在本机；Agent 可能将提示词和选定附件发送给自身配置的模型服务商。

## 从源码运行

安装 Node.js 22.12 或更新版本、npm，以及需要使用的 Agent 工具。

```sh
npm --prefix frontend ci
npm --prefix desktop ci
npm --prefix desktop run dev
```

Windows 可运行 `start-veil.ps1` 构建并启动，或双击 `start-veil-silent.vbs` 静默启动。脚本根据自身位置解析项目路径，Agent 沿用原生配置。应用不依赖必须部署的服务器或容器。

## 数据与迁移

Windows 启动器优先使用 `VEIL_USER_DATA_DIR` 指定的目录，其次使用项目旁已有的 `Veil-data`，最后使用 `%APPDATA%/Veil`。仅在对应的新目录不存在时，接续旧的 `Meldwork-data` 或默认配置目录。升级前关闭旧版，并在项目外保留私人备份。

现有 Veil 数据优先，不会被旧数据覆盖。旧版文件和浏览器偏好会自动迁移；加密凭据保持原始字节，继续使用操作系统安全存储。本次更名不支持跨操作系统或跨系统账户迁移加密凭据。

## 检查与打包

```sh
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run build:desktop
npm --prefix desktop test
npm --prefix desktop run eval:deterministic
npm --prefix desktop run pack
node --test veil-landing/test/landing.test.cjs
```

`pack` 在 `desktop/dist/` 生成本地解包应用，`dist:win` 生成 Windows 安装器。正式发布前应完成目标平台的签名、公证和实机验证。目前尚未配置 Veil 的公开下载和仓库地址，上游安装包不能作为 Veil 发布版。

## 发布前

按 [OPEN_SOURCE_CHECKLIST.md](OPEN_SOURCE_CHECKLIST.md) 检查。`work/` 中的本机诊断和交接资料已忽略。上传前仍需检查 Git 历史和图片、视频的分发权；构建通过不代表素材授权已确认。

## 许可证与来源

Veil 基于 [Meldwork](https://github.com/Ryder-Sun/Meldwork) 修改，保留 [NOTICE](NOTICE) 中的原作者声明。源码采用 [Apache License 2.0](LICENSE)，允许按许可证条款商用，详见 [COMMERCIAL_USE.md](COMMERCIAL_USE.md)。第三方 Agent 名称与图标归其权利人所有。启动插画和视频的来源及公开分发权需单独确认。
