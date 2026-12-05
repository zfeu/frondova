# Public source tree and history

This repository is the public main repository for Frondova. It contains the upstream DSH source, the Frondova product layer, public checks, and the public release workflows. It is not a read-only source dump: maintenance instructions live in [maintenance.md](maintenance.md).

The public history contains the reviewed product commits and the official upstream `dsh-v0.2.2-rc.5` tag attached as an additional parent. The product tree remains the reviewed public tree; private history is not imported. A deterministic marker, `.frondova-public-export.json`, records the export format, policy schema, and manifest schema used for the public export. The marker also lets local tooling distinguish a public tree from a development tree when installing hooks or choosing a check profile.

## Setup

Requirements: Node.js 24 and pnpm through Corepack.

```sh
corepack enable
pnpm install
```

`pnpm install` may install a pre-push hook. In a public tree the hook only runs `node product/release/ci-local.mjs gates --public`; it does not require release credentials, private history, or built artifacts.

## Public checks

Run the dependency-free public profile from the repository root:

```sh
node product/release/ci-local.mjs gates --public
```

The profile runs the export self-check (excluded paths, required files, personal paths, credential locations, token shapes, broken references, manifest rules), secret scanning, Electron configuration checks, working-tree integrity against `HEAD`, dependency pins, override discipline, and the source-face product closure. It does not run gates that require upstream tags or history, installed generator dependencies, network advisory data, or packaged artifacts. The command prints the exact skipped list and reasons.

`.github/workflows/public-gates.yml` runs this same profile on push and pull requests. `.github/workflows/ci.yml` installs dependencies, runs `pnpm run typecheck`, and runs the public profile. The release workflow adds artifact gates and packaging.

## Upstream history boundary

The official upstream tag is recorded in `product/version.json` and is attached as an additional parent of the public history. Synchronization uses `.github/workflows/frondova-upstream-sync.yml`; see [upstream-sync.md](upstream-sync.md) and [ci.md](ci.md). Private history is never imported. Because the imported history has no earlier product `v*` tag, the first release notes use the recorded clean-room baseline in `product/release/changelog-base.json`; later releases use the previous product tag.

## Release and signature limits

The tree contains release automation, not release binaries. Official release binaries are built by `.github/workflows/release.yml` on a GitHub-hosted Windows runner. The pipeline signs update metadata with Ed25519, injects the public key at build time, and verifies the published feed after upload. A source build without the injected public key does not enable that verification. Current Windows binaries are unsigned developer previews: expect SmartScreen warnings and no Authenticode publisher identity. See [SECURITY.md](../../SECURITY.md) for the supported range and security boundaries.

## Known limits

- The public check profile is intentionally dependency-free. Run `pnpm run typecheck` after a full install; CI runs it on every push and pull request.
- Broken-link scanning covers reader-facing product documentation and entry manifests only. Upstream documentation and code comments may reference upstream CI workflows or history that is not included here; that is a known boundary, not a claim of zero broken links.
- Linux checkouts preserve symbolic links; Windows checkouts may materialize them as text files unless symlink creation is enabled.
- The export manifest and its SHA-256 hashes are produced by the export tool; keep the manifest with the source when verifying byte identity.
- Build composition (`verify-build`) requires installed dependencies (`js-yaml`) and is not part of the dependency-free profile; run it after a full install if needed.
