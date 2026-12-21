# Maintenance handoff

Frondova / 元多叶 is a downstream distribution of DeepSeek Harness. The upstream engine is the source of truth; product changes stay in the product layer and are recorded in `product/gates/allowlist.json`.

## First checks

```sh
node product/release/status.mjs
node product/release/ci-local.mjs gates --public
```

`status.mjs` reads the current version, gate counts, allowlist state, waiver dates, and working-tree status. Do not treat a document's numbers as authoritative.

## Commands

```sh
node product/release/ci-local.mjs gates            # fast product gates
node product/release/ci-local.mjs gates --public   # public source profile
node product/release/ci-local.mjs checkup          # periodic checkup
node product/release/ci-local.mjs waivers          # allowlist/brand waiver review
node product/release/ci-local.mjs rehearse         # upstream merge rehearsal
```

The release workflow is the only formal build path; a local build is not a release source record.

## Gates

`node product/gates/run-all.mjs --artifact <win-unpacked>` is the full release/sync gate. Single gates:

| Gate | Meaning |
|---|---|
| `verify-allowlist.mjs` | Deviations are registered and review dates are current |
| `verify-integrity.mjs` | No conflict markers or truncated files |
| `verify-docs.mjs` | Handoff, gate inventory, and terminology are consistent |
| `verify-identifiers.mjs` | Package/CLI/protocol/config/env anchors are intact |
| `verify-version.mjs` | Version source, manifests, and upstream baseline agree |
| `verify-commits.mjs` | Commit message convention |
| `verify-build.mjs` | Composition, brand package, attribution, CSP wiring |
| `verify-product.mjs` | Packaged artifact has no unregistered upstream brand residue |
| `verify-runtime.mjs` | Native runtime starts with the product composition |
| `verify-hygiene.mjs` | No one-off residue in the source workspace |
| `verify-workspace.mjs` | The workspace root holds only the repo, the sandbox, and registered worktrees |
| `verify-secrets.mjs` | No real credentials or internal paths in tracked source |
| `verify-electron-config.mjs` | Desktop sources have no insecure webPreferences |
| `verify-pins.mjs` | Supply-chain/product pins are present |
| `verify-audit.mjs` | Production dependency advisories match the accepted baseline |
| `verify-closure.mjs` | Product-layer packages are mounted and version-locked |
| `verify-upstream.mjs` | Upstream contract subset is intact |
| `verify-update-feed.mjs` | Update feed/signature separation and channel rules |
| `verify-docsync.mjs` | Generated docs are fresh and follow conventions |
| `verify-package-paths.mjs` | Delivered packages contain no build-machine paths |
| `verify-artifact-clean.mjs` | ASAR contains no source/test/map/debug-symbol residue |
| `verify-overrides.mjs` | Every dependency override has a registered pin |

**快速门禁**：`verify-allowlist.mjs` / `verify-integrity.mjs` / `verify-docs.mjs` / `verify-identifiers.mjs` / `verify-version.mjs` / `verify-commits.mjs` / `verify-closure.mjs` / `verify-hygiene.mjs` / `verify-workspace.mjs` / `verify-pins.mjs` / `verify-overrides.mjs` / `verify-secrets.mjs` / `verify-electron-config.mjs` do not need built artifacts. The release profile adds product, runtime, package-path, artifact-clean, and update-feed gates.

## Upstream gates

`verify-upstream.mjs` runs only the five upstream contract checks that affect the shipped runtime. The following upstream checks are intentionally not part of the public gate:

- `verify-repository-references`: the product pins an upstream commit in `version.json`; the upstream documentation-repository rule is not applicable.
- Documentation-site checks: the documentation site is not shipped, and some cases depend on a realpath-specific environment.
- `verify-public-repository-links` and `verify-archived-agent-notes`: upstream repository links and frozen notes are unrelated to product deviations.

For a wider manual pass, run `node product/gates/verify-upstream.mjs`; the full upstream script set is not vendored into the public tree.

## Reading order

- [Architecture and maintenance](maintenance.md)
- [CI and periodic checks](ci.md)
- [Upstream synchronization](upstream-sync.md)
- [Brand boundary](../brand-boundary.md)
- [Plugin compatibility](plugin-compatibility.md)
- [Patch inventory](patch-inventory.md)

## Rules

- Upstream package names, CLI names, protocol routes, configuration keys, and environment variables are compatibility anchors.
- Upstream runtime and native packages stay intact; changes are limited to the registered product layer and approved security patches.
- Every deviation has a reason, owner, review date, and removal condition.
- Never publish private credentials, local paths, internal notes, or private repository history.
- Upstream synchronization stops on conflicts or failed gates; it does not auto-publish a release.
