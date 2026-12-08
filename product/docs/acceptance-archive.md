# 历史验收记录（归档摘要）

本文件归档 2026-12-05 两份独立验收报告的核心结论。原始证据目录（GitHub API 快照、日志 zip）已清理；它们可从 GitHub API 随时重取，本文件保留不可重取的判定与遗留项。

## PR #3 / `fix/glob-7.2.3`（GHSA-c6wh-w8c3-cv3g）

**验收时结论：FAIL（阻塞项为 CI 门禁，不是功能缺陷）**

- 功能实现经独立验证通过：lock 清理彻底、四处解析边全部 glob 14.0.6、两个补丁真实生效、ExcelJS/asar/rimraf 真实读写与打包回读通过、typecheck 通过、干净树 `--frozen-lockfile` 安装通过。
- 当时的阻塞：`fast-gates` 报 `verify-allowlist` 2 处越界（两个新 patch 文件未登记台账）。
- **后续处置**：两个 patch 已登记进 `product/gates/allowlist.json`，PR 已合并；钉死与公告记录在 `product/gates/pins.json`（含 `GHSA-c6wh-w8c3-cv3g`、`rimraf`、`asar`）。
- 遗留观察：NSIS clean-runner 打包、安装器 smoke、macOS universal/Squirrel 当时未运行，不得声称通过。

## PR #5 / Dependabot 第二批

**验收时结论：保留（内容与流程验证通过；合并被外部必需检查配置阻塞）**

- 代码/文档/SBOM/发布正文改造经独立验证通过：干净树安装、typecheck、定向测试、四道独立门禁、changelog/preflight/SBOM 夹具全部符合预期。
- 当时的阻塞（外部设置）：分支保护要求 context `frondova-gates`，但该工作流实际 check-run 名是 job 名 `fast-gates`，该 SHA 上不存在 `frondova-gates` 检查，`mergeable_state` 为 blocked。
- **后续处置**：分支保护必需检查已改为实际 check-run 名（当前为 `public-gates`、`ci`、`fast-gates`、`windows-platform`、`desktop-suite`、`python`），PR 已合并。
- 遗留观察：NSIS silent smoke 的 SKIP 条件是 `$productShortcuts.Count -eq 0`，hosted runner 无快捷方式时也会 SKIP 通过——silent smoke 不能证明可见快捷方式存在；正式发布前仍需人工交互安装确认。

## 当前维护状态

这两份报告是历史快照。当前分支保护、必需检查与门禁清单以仓库现状为准：`node product/release/status.mjs` 的现场输出与 `.github/workflows/` 中的实际工作流定义。
