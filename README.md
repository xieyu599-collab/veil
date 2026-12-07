# Veil

[简体中文](README.zh-CN.md) · [Architecture](architecture.md) · [Desktop guide](desktop/README.md)

Veil is a local-first Electron workspace for installed Agent tools. It supports direct conversations, concurrent replies, independent conversation windows, local attachments and an embedded SSH terminal. Agent commands execute in the Electron main process through validated preload APIs. Workspace writes require explicit authorization.

Agent availability depends on each tool's installation, native configuration and account. Model calls can incur charges from the provider configured by that Agent. Conversation history stays on this computer; prompts and selected attachments may be sent by Agents to their configured providers.

## Run from source

Install Node.js 22.12 or newer and npm, then install the Agent tools you want to use.

```sh
npm --prefix frontend ci
npm --prefix desktop ci
npm --prefix desktop run dev
```

On Windows, `start-veil.ps1` builds and launches the desktop application; `start-veil-silent.vbs` launches it without a console. Paths are resolved from the checkout. Native Agent settings remain owned by their tools. The app does not need a mandatory server or container.

## Data and migration

The Windows launcher uses `VEIL_USER_DATA_DIR` when set, otherwise an adjacent `Veil-data` directory when present, then `%APPDATA%/Veil`. An adjacent `Meldwork-data` directory or the previous default profile is adopted only when the corresponding Veil destination does not exist. Close the previous app before upgrading and keep a private backup outside this checkout.

Existing Veil data takes precedence. Previous profile files and browser preferences are migrated without overwriting current data; encrypted credential bytes are not rewritten. Credentials continue to use operating-system secure storage. Data migration across different operating systems or user accounts is not supported by this rename.

## Verify and package

```sh
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run build:desktop
npm --prefix desktop test
npm --prefix desktop run eval:deterministic
npm --prefix desktop run pack
node --test veil-landing/test/landing.test.cjs
```

`pack` produces a local unpacked application under `desktop/dist/`. `dist:win` produces a Windows installer. Signing, notarization and platform acceptance must be performed for the intended release target. No Veil public download or repository URL has been configured; upstream release binaries are not Veil releases.

## Before publishing

Follow [OPEN_SOURCE_CHECKLIST.md](OPEN_SOURCE_CHECKLIST.md). Local diagnostics and handoff notes under `work/` are ignored. Review Git history and bundled media rights before uploading a repository or release. A passing build does not establish redistribution rights for images, video or third-party trademarks.

## License and provenance

Veil is derived from [Meldwork](https://github.com/Ryder-Sun/Meldwork). Original copyright notices are retained in [NOTICE](NOTICE). Source code is licensed under [Apache License 2.0](LICENSE), including commercial use under its terms; see [COMMERCIAL_USE.md](COMMERCIAL_USE.md). Third-party Agent names and logos remain their owners' property. The bundled startup illustration and video require separate provenance confirmation before public redistribution.
