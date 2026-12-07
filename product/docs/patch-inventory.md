# Patch and decision inventory

This page distinguishes the project records that are often called "patches". It is a public inventory, not an internal decision record.

| Record | Count | Location | Purpose |
|---|---:|---|---|
| pnpm source patches | 14 | `patches/` | Applied through `patchedDependencies`; exact package-version patches |
| Security deviations | 43 | `product/gates/allowlist.json` (`securityPatch: true`) | CSP, Electron permission whitelist, dependency security floors, safe ZIP extraction, Python 3.11/Pillow 13, and related security deviations |
| Cordis configuration overlays | 86 | `**/*.patch.yml` | Profile and test composition; not npm dependency patches |
| Internal decision notes | 26 | private archive only | Historical rationale; not part of the public tree |

The 2026-12-05 migration audit counted 29 security deviations before the newly discovered Python/CI entries were registered; later security rounds raised the public count to 43. The authoritative count is always the filtered `allowlist.json`.

## pnpm source patches

The 14 patched packages are:

- `@botiverse/oar`
- `@earendil-works/pi-ai`
- `@electron/asar`
- `@electron/osx-sign`
- `@fortune-sheet/core`
- `@fortune-sheet/react`
- `@yao-pkg/pkg`
- `app-builder-lib`
- `exceljs`
- `lexical`
- `mdast-util-gfm-autolink-literal`
- `micromark-extension-gfm-autolink-literal`
- `node-pty`
- `rimraf`

A dependency upgrade that changes one of these versions must regenerate the matching patch, update the `patchedDependencies` key, and run the affected tests. A patch is not removed merely to silence a dependency alert.

## Security deviations

`securityPatch: true` entries are kept in `product/gates/allowlist.json` so an upstream synchronization cannot silently overwrite CSP, Electron permission, dependency-floor, or safe-extraction fixes. Each entry records a reason and a removal condition.

## Internal records

Internal decision notes and audit records are intentionally not part of the public tree. Public decisions that affect maintainers are summarized in this repository's documentation; private context, paths, and credentials remain private.

## Dependabot

Dependabot alerts are dependency advisories, not source patches. The repository has no open alerts and no manual dismissals; automatic dismissals remain platform state, not a substitute for a fix.
