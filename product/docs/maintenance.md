# Public maintenance

This repository is the public main repository for Frondova / 元多叶, a downstream distribution of DeepSeek Harness (DSH). It contains the upstream engine source, the thin product layer, the public checks, and the release automation needed to publish a developer preview.

## Local development

Requirements: Node.js 24 and pnpm through Corepack.

```sh
corepack enable
pnpm install
pnpm run build
pnpm dsh web
```

Desktop packaging uses the same clean checkout:

```sh
node product/release/build-product.mjs
node product/release/build-windows.mjs
```

`build-windows.mjs` writes only build outputs; release metadata and update feeds are produced by the release workflow.

## Checks before pushing

The dependency-free public profile is the fastest useful check:

```sh
node product/release/ci-local.mjs gates --public
```

It runs the public export self-check, working-tree integrity against `HEAD`, secret scanning, Electron configuration checks, dependency pinning, override discipline, and the source-face product closure. It intentionally skips gates that need upstream tags or history, installed generator dependencies, network advisory data, or packaged artifacts; the command prints the exact skipped list and reasons.

After a full install, also run:

```sh
pnpm run typecheck
pnpm --dir product/brand run typecheck
```

With a Windows build on disk, the release profile adds artifact checks:

```sh
node product/release/ci-local.mjs gates --release --artifact apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/win-unpacked
```

`audit-deep.mjs` is an occasional wider check. Without a token it checks the current tree, commit messages, workflow pinning, and repository state; with `GH_TOKEN` or `GITHUB_TOKEN` it also reads the repository visibility and vulnerability-alert setting.

## Release process

Official builds run only on GitHub-hosted runners. A release is a Windows build followed by public checks, signing of update metadata, update-feed upload to CNB, GitHub Release creation, and postflight verification. The workflow is `.github/workflows/release.yml`.

1. Update the single version source and commit it:

   ```sh
   node product/release/version.mjs 0.1.87
   ```

2. Generate the release notes and append them to `CHANGELOG.md`. Before the first product `v*` tag exists, the generator uses the recorded clean-room `0.1.82` baseline in `product/release/changelog-base.json`; after a tag exists, it uses the previous tag and ignores that file. The generator emits commit-level drafts only, so the version section must be rewritten in user language: no PR numbers, no copied commit titles, every user-facing group covered, and a known-boundaries section. Verify the rewrite before tagging; the release workflow publishes that confirmed section (`--from-changelog`) and re-runs the same check, so a bad section fails the build instead of shipping.

   ```sh
   node product/release/changelog.mjs --version 0.1.87 --out notes.md --changelog CHANGELOG.md
   node product/release/verify-release-notes.mjs --version 0.1.87
   ```

3. Run the preflight check. `GH_TOKEN` or `GITHUB_TOKEN` enables the remote duplicate checks; without a token those checks are reported as skipped.

   ```sh
   node product/release/preflight-release.mjs --version 0.1.87
   ```

4. Push the tag. The tag must match `product/version.json`:

   ```sh
   git tag v0.1.87
   git push origin main v0.1.87
   ```

5. The workflow builds the installer, runs the installer smoke test, runs public and artifact gates, signs the update metadata, uploads the update feed to CNB, creates a GitHub Release, and runs postflight. A failed step stops the pipeline. Published tags are immutable: fix forward with a new PATCH version instead of moving or recreating a tag.

6. After the workflow, an operator can rerun postflight with `GH_TOKEN`, `CNB_TOKEN`, and `FRONDOVA_RELEASE_PUBLIC_KEY` in the environment:

   ```sh
   node product/release/postflight-release.mjs --version 0.1.87
   ```

7. The release body is the user-facing download page: it carries the confirmed changelog section and the unsigned-preview notice only. The brand acceptance summary (dedupe rules, surface channels, deviation ledger, gate names) goes to the job summary; `postflight` rejects a published body that contains those internal markers.

8. The first release seeds `stable.yml` with the same bytes so the official channel exists. Later develop releases become eligible for stable after seven days; `.github/workflows/promote.yml` checks daily and copies the same bytes' metadata to `stable.yml`, never rebuilding the installer. A run is skipped while any open issue carries the `upstream-sync` operational-blocker label; the informational "上游同步完成（待发版决策）" notice carries `release-decision` instead and does not block promotion. The workflow still succeeds and promotion resumes on the next scheduled run after blockers are closed; a missing label or failed issue query fails the job closed.

Before a manual stable rollback, prefer a version-level hold: add the bad version to `product/release/stable-hold.mjs`, commit, and push. The next `promote` run then skips that version permanently. If an immediate pause is needed before that commit lands, set the `STABLE_PROMOTION_HOLD` repository variable to `1`; clear it only after the version-level hold is in place. If you cannot add a version-level hold, keep the global pause until the fixed release has itself been promoted to stable, or is mature and selected ahead of the bad release. Do not rely on the global variable alone: after a rollback the stable pointer is lower than the mature bad release in the GitHub release history, so the next daily run would re-promote it.

A rollback target that is itself on the hold list needs `--allow-held`: the hold check runs before the rollback check, so `promote.mjs --version <older>` fails closed with a hold message instead of silently overriding the hold.

`stable-hold.mjs` holds `0.1.83` in code because its published shell has the rollback no-op, and `0.1.84`–`0.1.86` because none carries the in-app update install-landing fix that first shipped in `0.1.87`. `promote-stable.mjs` skips held versions and re-checks the hold before promotion, so the first eligible build is `0.1.87` once it is seven days old.

`workflow_dispatch` on `release.yml` is a dry run: it builds and checks but does not sign, upload, or create a Release.

## Release credentials

Repository secrets:

| Name | Purpose |
|---|---|
| `CNB_TOKEN` | Write access to the CNB release used as the update source |
| `FRONDOVA_RELEASE_PRIVATE_KEY` | Ed25519 private key used to sign update metadata during release and promotion |

Repository variable:

| Name | Purpose |
|---|---|
| `FRONDOVA_RELEASE_PUBLIC_KEY` | Ed25519 public key injected at build time and used by postflight to verify published metadata |

Optional repository variable:

| Name | Purpose |
|---|---|
| `STABLE_PROMOTION_HOLD` | Set to `1` to pause automatic stable promotion |

No credential value belongs in the repository or in logs. The workflows pass secrets only to the steps that need them. Local scripts read credentials from environment variables; they do not read credential files from a user home directory.

## Update source and artifacts

The application update feed is published to the public CNB release repository `frondova/desktop-releases` under the flat `latest` feed base:

`https://cnb.cool/frondova/desktop-releases/-/releases/download/latest`

The GitHub Release is the human-facing mirror of the same artifacts. It is not consulted by the updater. CNB keeps the current feed and recent installer assets; release metadata files keep fixed names (`develop.yml`, `nightly.yml`, `stable.yml`, `SHA256SUMS.txt`, `BUILD-INFO.json`, `versions.json`) and have detached Ed25519 signatures where applicable.

## Signing and binary trust

The update metadata is signed with an Ed25519 key held in a protected repository secret. The public key is injected into the desktop build. The updater verifies metadata before using it. Current Windows installers are unsigned developer previews: there is no Authenticode publisher identity, and Windows SmartScreen may warn on first download. Metadata signing does not make the binary Authenticode-signed.

`versions.json` records historical installer hashes for safe rollback. It is signed with the same release key; the shell verifies it before accepting a rollback target.

## Upstream relationship and synchronization

The upstream engine is pinned in `product/version.json`. The public tree preserves the upstream packages and vendored foundation packages; product changes stay in the product layer (`product/`, `apps/desktop/`, and explicitly listed product files). Upstream package names, CLI names, protocol routes, configuration keys, and environment variables are treated as compatibility anchors.

The official upstream tag pinned in `product/version.json` is attached as a parent of the public history. The product tree remains the reviewed public tree; private history is never imported. Synchronization is performed by `.github/workflows/frondova-upstream-sync.yml` with the contract documented in [upstream-sync.md](upstream-sync.md) and the schedules in [ci.md](ci.md).

## Known limits

- The public check profile skips checks requiring installed dependencies, packaged artifacts, network advisory data, or upstream tags/history. CI runs `typecheck` after a full install; the release workflow adds artifact gates.
- The first release seeds the stable channel with the same bytes. Later stable updates are promoted after seven days; a promotion is metadata-only and does not rebuild or re-sign the installer binary.
- The release workflow targets `windows-2022` and GitHub-hosted runners. No self-hosted runner is required or supported by this workflow.
- Official release artifacts are unsigned Windows preview builds. Code-signing certificates are not configured.
- Builds download pinned runtime archives; in a network-restricted environment, pre-populate the documented downloads cache rather than changing hash checks.
- Linux checkouts preserve symbolic links; Windows checkouts may materialize some links as text files unless symlink creation is enabled.
- The official desktop installers support Windows x64 only. Windows 10 22H2 x64 (build 19045) is verified; Windows 11 x64 (build 26300, 26H2) is verified (runtime plus interactive installer: UI, install, launch, and uninstall); Windows Server, Windows arm64, macOS, and Linux desktop are unsupported. The `windows-2022` CI runner is a packaging and build-verification environment, not a Windows 11 client support statement. The platform matrix is maintained in the README [Platform support](../../README.md#platform-support) section.
- The deviation ledger must shrink as well as grow: `verify-allowlist` reports entries whose path no longer differs from the pinned upstream tag as stale. Stale entries do not block, but they are printed so the owner can delete them per their removal condition.
- When several releases pass the seven-day threshold, stable selects the highest qualifying version in version-descending order; lower eligible versions can be skipped. The threshold, the hold list, and the "higher than current stable" rule are unchanged.
- Promotion requires an authenticated feed: `promote.mjs` verifies `develop.yml.sig`/`nightly.yml.sig` (or the `.sig` beside a `--from` directory) before writing stable, and a missing or invalid stable signature is repaired from the authenticated feed rather than from arbitrary readback bytes. A promotion with no valid feed signature fails closed; `--recompute` rebuilds the payload from the signed `versions.json` and installer hash instead.
- The stable channel currently points at `0.1.82`, which predates the public clean-room history: it has no `v0.1.82` tag or GitHub Release. Its installer, metadata, and signatures live on CNB, and the signed `versions.json` entry is the authoritative hash record. GitHub Releases exist from `v0.1.83` onward.
- On Windows 10 19045, the local console SIGINT probe cannot complete in the maintainer environment; `windows-2022` CI is the authoritative signal for that check. This is an unproven local harness limitation, not a demonstrated product defect; it is neither recorded as fixed nor as a product bug.

## Security

Report vulnerabilities through GitHub private vulnerability reporting, not a public issue. See [`SECURITY.md`](../../SECURITY.md) for the supported range and security boundaries.
