# Frondova / 元多叶

English | [中文](README.zh.md)

Frondova (元多叶) is a desktop AI agent workspace for Windows. It runs a complete agent harness — models, tools, plugins, and durable sessions — inside a native, sandboxed application, and is also usable from the web and the command line.

It is an independent downstream distribution built on [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Frondova is not affiliated with, endorsed by, or maintained by DeepSeek, and provides no official DeepSeek support.

> **Status: developer preview.** Builds are unsigned and provided as-is. Read [SECURITY.md](SECURITY.md) and [SAFETY.md](SAFETY.md) before running anything.

## What it is

Frondova keeps the upstream DSH engine as the source of truth and adds a thin product layer for the desktop experience, branding, packaging, updates, and release verification. The engine stays upstream-native, so Frondova can keep following DSH releases; the product layer is where everything users see, read, or connect to by default is rebranded as Frondova / 元多叶.

## Features

- **Desktop, web, and CLI from one engine.** A native Windows application, a browser UI (`dsh web`), and headless/automation profiles (`headless`, `sdk`, `acp`) all run the same agent harness.
- **Bring your own models.** DeepSeek (account or API key) plus a multi-provider adapter for OpenAI-compatible gateways and self-hosted servers, configured without code changes.
- **Real tools, not just chat.** Shell and command execution, filesystem access, web search and fetch, browser and computer use, external MCP tools, subagents, and shared team tasks.
- **Everything is a plugin.** Capabilities are composed from plugins, so behavior is configurable and extensible without forking the engine.
- **Durable, resumable sessions.** Sessions are logged and can be browsed, resumed, and exported.
- **Sandboxed desktop shell.** The desktop app runs with Electron sandboxing, context isolation, asar integrity validation, and cookie encryption.
- **Signed auto-updates.** The updater reads an Ed25519-signed update feed and verifies it before use.

## Download

Developer preview installers are published on the [Releases page](https://github.com/zfeu/frondova/releases). The Windows x64 installer is named `Frondova-<version>-win-x64.exe`.

Current builds are unsigned developer previews with no Authenticode publisher identity, so Windows SmartScreen warns on first run. See [Releases and updates](#releases-and-updates) for how the updater works and [SECURITY.md](SECURITY.md) for the current security boundaries.

## Quick start (from source) <a id="run"></a><a id="run-from-source"></a>

Requirements: Node.js 24 and pnpm (through Corepack).

```sh
corepack enable
pnpm install
pnpm run build
pnpm dsh web
```

For desktop packaging, run `node product/release/build-product.mjs` and `node product/release/build-windows.mjs` from a clean checkout.

Before pushing, run the public checks:

```sh
node product/release/ci-local.mjs gates --public
pnpm run typecheck
```

## Platform support <a id="platform-support"></a>

Official desktop installers are provided for Windows x64 only. The table records environments that have actually been verified; it is not a statement that other platforms work.

| Platform | Status |
|---|---|
| Windows 10 22H2 x64 (build 19045) | Verified |
| Windows 11 x64 (build 26300, 26H2) | Verified (runtime + interactive installer: UI, install, launch, and uninstall) |
| Windows Server, Windows arm64, macOS, Linux desktop | Not supported |

The `windows-2022` CI runner is a packaging and build-verification environment, not a Windows 11 client support statement.

## Releases and updates <a id="releases-and-updates"></a>

Official artifacts are built by the GitHub-hosted pipeline in `.github/workflows/release.yml`. A `v*` tag that matches `product/version.json` starts the build, installer smoke test, public and artifact gates, update-metadata signing, upload to the CNB update source, GitHub Release creation, and postflight verification. The pipeline never moves or recreates a published tag; fix forward with a new PATCH version.

The application update feed is served from the public CNB release repository `frondova/desktop-releases`. The GitHub Release mirrors the same artifacts for manual download; the updater does not read GitHub Releases. Update metadata is Ed25519-signed and verified before use. Nightly builds become eligible for the stable channel after seven days, and `.github/workflows/promote.yml` promotes the same bytes without rebuilding.

See [product/docs/maintenance.md](product/docs/maintenance.md) for local checks, the release runbook, required secret and variable names, upstream synchronization boundaries, and known limits.

## Relationship to upstream <a id="relationship-to-upstream"></a>

- Upstream engine: [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness), MIT.
- Frondova product layer: this repository, MIT unless a file states otherwise.
- Third-party components and licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The public history contains the reviewed product commits and the official upstream tag attached as an additional parent. Synchronization follows `.github/workflows/frondova-upstream-sync.yml`; private history is never imported. Report Frondova issues to this repository. Report upstream engine issues to the upstream project only when they reproduce in unmodified DSH.

## Documentation

Frondova documentation covers the product layer; engine documentation is upstream and linked as-is.

**Frondova**

- [User guide](docs/frondova/user-guide.md): install, first launch, models, plugins, uninstall.
- [Plugin development](docs/frondova/plugin-development.md): build a distributable standalone plugin and publish it to a market.
- [Security](SECURITY.md) and [Safety](SAFETY.md).

**Engine (upstream)**

The upstream engine's user and developer documentation is included verbatim and updated with upstream syncs; Frondova does not modify it. `DSH` there refers to the engine.

- [Web UI guide](docs/user/guide/index.md) · [Models](docs/user/guide/providers.md) · [Plugin market](docs/user/guide/plugin-market.md) · [Network proxy](docs/user/guide/network-proxy.md)
- [Developer tutorial](docs/cordis-tutorial/index.md) · [Your first plugin](docs/user/develop/basic/index.md) · [Cordis primer](docs/cordis-primer.md)

## Repository layout

| Path | Role |
|---|---|
| `packages/`, `vendor/` | Upstream DSH engine and vendored foundation packages |
| `product/` | Frondova product layer: brand, composition, desktop packaging, gates, release tooling |
| `apps/desktop/` | Desktop shell, installer, update and recovery code |
| `.github/workflows/` | Public checks, release pipeline, and stable promotion |
| `docs/` | Upstream engine documentation; product documentation lives under `product/docs/` |

The product layer is intentionally thin so upstream DSH updates can still be followed.

## Security

Report vulnerabilities through GitHub private vulnerability reporting, not a public issue. See [SECURITY.md](SECURITY.md) for the supported range and current security boundaries.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Frondova is a downstream distribution; upstream engine changes belong upstream. External pull requests are not accepted at this stage.

## License

[MIT](LICENSE). Upstream copyright and third-party notices are retained. Nothing in this repository changes the license of a third-party component.
