# Frondova / 元多叶

English | [中文](README.zh.md)

Frondova (元多叶) is an independent downstream distribution of [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). It is not affiliated with, endorsed by, or maintained by DeepSeek.

The upstream DSH engine remains the source of truth. This repository keeps the upstream packages and adds a thin product layer for the desktop experience, branding, packaging, updates, and release verification.

## Status

Frondova is in developer preview. Build artifacts are unsigned unless a release states otherwise. Review [SECURITY.md](SECURITY.md) before running a build. The project does not provide official DeepSeek support.

## Platform support <a id="platform-support"></a>

Official desktop installers are provided for Windows x64 only. The table records environments that have actually been verified; it is not a statement that other platforms work.

| Platform | Status |
|---|---|
| Windows 10 22H2 x64 (build 19045) | Verified |
| Windows 11 x64 (build 26300, 26H2) | Verified (runtime + interactive installer: UI, install, launch, and uninstall) |
| Windows Server, Windows arm64, macOS, Linux desktop | Not supported |

The `windows-2022` CI runner is a packaging and build-verification environment, not a Windows 11 client support statement. Current binaries are unsigned developer previews.

## Build and run <a id="run"></a><a id="run-from-source"></a>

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

## Releases and updates

Official release artifacts are built by the GitHub-hosted pipeline in `.github/workflows/release.yml`. A `v*` tag that matches `product/version.json` starts a build, installer smoke test, public and artifact gates, update-metadata signing, upload to the CNB update source, GitHub Release creation, and postflight verification. The pipeline never moves or recreates a published tag; fix forward with a new PATCH version. The first release after the clean-room import uses the recorded 0.1.82 baseline for release notes because no earlier product tag exists; later releases use the previous product tag.

The application update feed is served from the public CNB release repository `frondova/desktop-releases`. The GitHub Release mirrors the same artifacts for human download; the updater does not read GitHub Releases. Update metadata is signed with Ed25519 and verified before use. The first release seeds `stable.yml` with the same bytes so the official channel exists; later nightly releases become eligible for stable only after seven days, and `.github/workflows/promote.yml` runs daily and copies the same bytes' metadata to `stable.yml` without rebuilding. An open operational-blocker issue labeled `upstream-sync` pauses promotion until the issue is closed; the informational "upstream sync complete, release decision pending" notice uses `release-decision` and does not pause promotion. Current Windows binaries are unsigned developer previews and do not carry an Authenticode publisher identity.

See [product/docs/maintenance.md](product/docs/maintenance.md) for local checks, the release runbook, required secret and variable names, upstream synchronization boundaries, and known limits.

## Repository layout

| Path | Role |
|---|---|
| `packages/`, `vendor/` | Upstream DSH engine and vendored foundation packages |
| `product/` | Frondova product layer: brand, composition, desktop packaging, gates, release tooling |
| `apps/desktop/` | Desktop shell, installer, update and recovery code |
| `.github/workflows/` | Public checks, release pipeline, and stable promotion |
| `docs/` | Upstream engine documentation; product documentation lives under `product/docs/` |

The product layer is intentionally thin so upstream DSH updates can still be followed.

## Relationship to upstream

- Upstream engine: [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness), MIT.
- Frondova product layer: this repository, MIT unless a file states otherwise.
- Third-party components and licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The public history contains the reviewed product commits and the official upstream tag attached as an additional parent. Synchronization follows `.github/workflows/frondova-upstream-sync.yml`; private history is never imported. Frondova issues should be reported to this repository. Report upstream engine issues to the upstream project only when they reproduce in unmodified DSH.

## Security

Report vulnerabilities through GitHub private vulnerability reporting, not a public issue. See [SECURITY.md](SECURITY.md) for the supported range and current security boundaries.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Frondova is a downstream distribution; upstream engine changes belong upstream. External pull requests are not accepted at this stage.

## License

[MIT](LICENSE). Upstream copyright and third-party notices are retained. Nothing in this repository changes the license of a third-party component.
