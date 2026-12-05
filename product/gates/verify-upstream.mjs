#!/usr/bin/env node
/**
 * 门禁十三：上游契约子集。
 *
 * 上游自带 100+ 个 verify/gen 脚本，整套照搬既慢又有大量环境/文档类误报。
 * 本门禁只跑**产品适用、速度快、价值高**的那一小撮——它们守的是引擎契约，
 * 一旦被我们的改动破坏，症状会在运行时才暴露：
 *
 *   verify-config-source-ownership  出货配置里不得内联凭据/端点
 *   verify-application-entrypoints  只有 dsh profile 能启动受支持的 Node 应用
 *   verify-no-bare-dispatcher       不得绕过代理直连
 *   verify-no-top-level-await       入口不得有顶层 await
 *   verify-plugin-entry-exports     插件入口只导出 Loader 加载的东西
 *
 * 这些脚本由上游维护，本门禁只负责按固定清单调用并汇总结果，不复制其逻辑。
 * 需要更慢/更全的上游门禁时，按 `product/docs/handoff.md` 手动执行。
 *
 * 用法：node product/gates/verify-upstream.mjs [--list]
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/** 纳入产品门禁的上游脚本；顺序按「快 → 慢」，便于尽早失败。 */
const UPSTREAM_GATES = [
  { script: 'scripts/verify-config-source-ownership.ts', label: '出货配置不得内联凭据/端点' },
  { script: 'scripts/verify-application-entrypoints.ts', label: '唯一受支持启动入口' },
  { script: 'scripts/verify-no-bare-dispatcher.ts', label: '不得绕过代理直连' },
  { script: 'scripts/verify-no-top-level-await.ts', label: '入口不得有顶层 await' },
  // 该脚本绑定完整 ts.Program 扫描全部包入口（3063 个源文件），2GB 默认堆在
  // GitHub runner 上会 OOM（实测 exit 134）。tsx 会把脚本转交给子进程执行，
  // 命令行 --max-old-space-size 不会继承，必须走 NODE_OPTIONS。
  { script: 'scripts/verify-plugin-entry-exports.ts', label: '插件入口导出面合规', heapMb: 6144 },
]

if (process.argv.includes('--list')) {
  for (const gate of UPSTREAM_GATES) console.log(`${gate.script}  —  ${gate.label}`)
  process.exit(0)
}

// tsx 的可执行入口：仓库根 node_modules 里的 cli.mjs 比 .CMD 更适合 spawn。
const TSX_CLI = join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
if (!existsSync(TSX_CLI)) {
  console.error(`verify-upstream: 找不到 tsx（${TSX_CLI}）；先执行 pnpm install`)
  process.exit(1)
}

const failures = []
for (const gate of UPSTREAM_GATES) {
  const scriptPath = join(REPO_ROOT, gate.script)
  if (!existsSync(scriptPath)) {
    failures.push(`${gate.script} 不存在（上游可能已改名，需要同步）`)
    continue
  }
  console.log(`\n=== verify-upstream: ${gate.script}（${gate.label}）===`)
  // 堆上限走 NODE_OPTIONS：tsx 把脚本交给子进程执行，命令行参数不会继承。
  const env = gate.heapMb === undefined
    ? process.env
    : { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=${String(gate.heapMb)}`.trim() }
  const result = spawnSync(process.execPath, [TSX_CLI, gate.script], {
    cwd: REPO_ROOT, stdio: 'inherit', env,
  })
  if (result.error !== undefined) {
    failures.push(`${gate.script} 无法启动：${result.error.message}`)
    continue
  }
  if (result.status !== 0) failures.push(`${gate.script} 失败（exit ${String(result.status ?? 'signal')}）`)
}

if (failures.length > 0) {
  console.error(`\nverify-upstream: ${String(failures.length)} 个上游契约门禁失败`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(`\nverify-upstream: 通过（${String(UPSTREAM_GATES.length)} 个上游契约门禁全部通过）`)
