# Veil source release checklist / 源码发布检查

- Run the test, build and package commands in README. Verify Electron startup, existing conversations, Agent detection and SSH reconnect on the target platform. / 执行 README 中的检查，验证桌面启动、会话保留、Agent 检测和 SSH 重连。
- Keep `work/`, profiles, credentials, private prompts, diagnostics, dependencies and release artifacts out of the public source. `.gitignore` does not remove previously committed files. Review all Git history before publishing; rotate any credential that was previously committed. / 排除本机数据，检查全部 Git 历史；忽略规则不会清除历史提交。
- Retain LICENSE, original NOTICE attribution and dependency licenses. Confirm redistribution rights for startup images/video and third-party artwork. Media rights are currently unverified. / 保留原作者署名及许可证，确认启动图片、视频和第三方素材的公开分发权，目前尚未完成确认。
- Configure the actual Veil repository, support and release URLs only after the repository exists. Do not advertise upstream binaries as Veil builds. / 仓库建立后填写真实链接，不将上游安装包当作 Veil 发布版。
- Use a private backup outside the checkout for migration acceptance. Verify credentials without printing their values. Existing Veil data must win over old data. / 在项目外保存私人备份，验证迁移时不输出密钥，禁止覆盖已有新数据。
- Windows is the current local acceptance target. macOS/Linux require their own testing; OS-encrypted secrets are not portable between system accounts. / 当前本机验证面向 Windows，其余平台需单独验收，加密凭据不能跨系统账户直接迁移。

This checklist prepares a release; it does not publish or certify the repository. / 本清单用于发布准备，不代表已经发布或完成全部审查。
