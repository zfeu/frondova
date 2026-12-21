# CI and periodic checks

Frondova uses GitHub-hosted checks; no local scheduled task is registered. The local pre-push hook is limited to fast checks.

## Workflows

| Workflow | Trigger | Responsibility |
|---|---|---|
| `frondova-gates` | push main / pull request / manual | Fast product gates from `ci-local.mjs gates` |
| `public-gates` | push main / pull request / manual | Public export self-check; non-export checkouts skip |
| `frondova-upstream-sync` | daily 09:40 Asia/Shanghai / manual | Official upstream rc/stable detection, source verification, sync branch/PR, build-level verification, clean auto-merge |
| `frondova-sync-watch` | daily 12:10 Asia/Shanghai / manual | Heartbeat for sync and periodic workflows; stale runs open an issue |
| `frondova-audit-watch` | daily 10:30 Asia/Shanghai / manual | Production dependency advisory audit |
| `frondova-checkup` | Sunday 10:00 / Sunday 12:00 / monthly 1st 09:30 Asia/Shanghai / manual | Full checkup, waiver review, and the complete coverage gate |
| `promote` | daily 20:00 Asia/Shanghai / manual | Promote a develop build after the seven-day threshold; skipped while an open operational-blocker issue labeled `upstream-sync` exists |
| `release` | `v*` tag / manual dry-run | Build, installer smoke, full gates, CNB feed, GitHub Release, postflight |
| `ci` | push main / pull request | Install, typecheck (including product-layer packages), safe-unzip tests, Python SDK tests, public gates, the Windows updater version gate, the update/rollback specs, and the complete desktop suite |

`frondova-sync-watch` uses 26h / 50h / 192h windows so one delayed or dropped scheduled run does not page. A real heartbeat failure opens or updates an issue; recovery closes it automatically. Only tool failures make the job fail.

`promote` lists open issues labeled `upstream-sync` before each run. While any such issue remains open — a sync conflict or source-verification failure, a failed build-level sync verification, a supply-chain advisory, a failed checkup, or a heartbeat failure — the promotion step is skipped and the workflow succeeds; promotion resumes on the next scheduled run after the issue is closed. A missing `upstream-sync` label or a failed issue query fails the job closed instead of promoting. The informational "上游同步完成（待发版决策）" notice uses the separate `release-decision` label and does not block promotion. Manual dispatch defaults to a dry run.

`promote-stable.mjs` also carries a code-level hold set. `0.1.83` is held because its published shell has the rollback no-op; `0.1.84`–`0.1.86` are held because none of them contains the in-app update install-landing fix (first shipped in `0.1.87`). Without those holds the daily run would promote `0.1.84` on 2026-12-13 — one day before `0.1.87` matures — and stable users would then update through an updater that installs into the registry directory instead of the running directory. The hold set is checked before candidate selection, so the auto job resumes at `0.1.87` without re-promoting a defective build.

## L1 的快速门禁（`verify-allowlist.mjs` / `verify-integrity.mjs` / `verify-docs.mjs` / `verify-identifiers.mjs` / `verify-version.mjs` / `verify-commits.mjs` / `verify-closure.mjs` / `verify-hygiene.mjs` / `verify-workspace.mjs` / `verify-pins.mjs` / `verify-overrides.mjs` / `verify-secrets.mjs` / `verify-electron-config.mjs`）

`node product/release/ci-local.mjs gates` runs these checks. They do not require a built artifact.

## Local

```sh
node product/release/ci-local.mjs gates            # fast gates
node product/release/ci-local.mjs gates --public   # public source profile
node product/release/ci-local.mjs rehearse          # upstream merge rehearsal (manual)
node product/release/ci-local.mjs checkup          # periodic checkup
```

The release workflow is the only formal build path. A local build is not a release source record.

## Upstream

Only official `deepseek-ai/deepseek-harness` rc/stable tags are eligible. Alpha/beta tags are ignored. Source verification and the synchronization contract are documented in [upstream-sync.md](upstream-sync.md).
