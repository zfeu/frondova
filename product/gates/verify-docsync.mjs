#!/usr/bin/env node
/**
 * 门禁十六：仓库文档一致性。
 *
 * 上游的 `doc-sync` 套件有 40+ 个门禁，其中**生成物检查**与**文档约定**直接受
 * 我们的偏离影响：任何一次行号漂移（例如给 webserver 加 CSP 方法）都会让
 * `docs/config-catalog.md`、Cordis API 目录、事件图变成陈旧内容，而我们的其余
 * 门禁看不到——0.1.38–0.1.44 就因此带着三处 stale 产物发过版。
 *
 * 本门禁只跑**与偏离相关、可在本机复现**的子集：
 *
 *   gen-config-catalog --check     配置目录（webserver/system-prompt 行号）
 *   gen-cordis-catalog --check     Cordis API 目录与子系统文档
 *   gen-doc-graphs --check         事件/依赖图文档
 *   gen-client-catalog --check     客户端插件目录
 *   gen-dependency-catalog --check 依赖目录
 *   verify-md-wrap                 一段一行（AGENTS.md 等被我们编辑的文档）
 *   verify-doc-budgets             文档字数预算
 *   verify-concrete-terms          禁用模糊来源词（旧脚本名曾撞词，已改名）
 *   gen-cli-help --check           CLI 帮助参考（品牌文案改动会影响它）
 *
 * **明确不适用的上游门禁**（不在此处跑，理由见 `product/docs/handoff.md`）：
 *   verify-repository-references   产品 `version.json` 必须钉 commit，历史笔记保留
 *                                  commit hash 作为证据；该规则面向上游文档仓库
 *   documentation site checks      文档站不随产品交付，且部分用例依赖 realpath 环境
 *   verify-public-repository-links / verify-archived-agent-notes
 *                                  上游仓库自身链接与冻结笔记，与产品偏离无关
 *
 * 用法：node product/gates/verify-docsync.mjs [--list]
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveGit } from './git.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/** 纳入产品门禁的上游文档脚本；顺序按「快 → 慢」。 */
const DOC_GATES = [
  { script: 'scripts/verify-md-wrap.ts', label: '一段一行' },
  { script: 'scripts/verify-doc-budgets.ts', label: '文档字数预算' },
  { script: 'scripts/verify-concrete-terms.ts', label: '禁用模糊来源词' },
  { script: 'scripts/gen-config-catalog.ts', check: true, label: '配置目录' },
  { script: 'scripts/gen-dependency-catalog.ts', check: true, label: '依赖目录' },
  { script: 'scripts/gen-client-catalog.ts', check: true, label: '客户端插件目录' },
  { script: 'scripts/gen-cli-help.ts', check: true, retries: 1, label: 'CLI 帮助参考（上游 30s 上限）' },
  { script: 'scripts/gen-cordis-catalog.ts', check: true, heapMb: 6144, label: 'Cordis API 目录' },
  { script: 'scripts/gen-doc-graphs.ts', check: true, heapMb: 6144, label: '事件/依赖图' },
]

if (process.argv.includes('--list')) {
  for (const gate of DOC_GATES) console.log(`${gate.script}${gate.check === true ? ' --check' : ''}  —  ${gate.label}`)
  process.exit(0)
}

const TSX_CLI = join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
if (!existsSync(TSX_CLI)) {
  console.error(`verify-docsync: 找不到 tsx（${TSX_CLI}）；先执行 pnpm install`)
  process.exit(1)
}

// 生成器内部会调用 git（行号/文件清单）；本机 git 常不在 PATH，统一前置。
const git = resolveGit()
let env = { ...process.env }
if (git !== undefined && isAbsolute(git)) {
  env.PATH = `${dirname(git)}${delimiter}${env.PATH ?? ''}`
}

const failures = []
for (const gate of DOC_GATES) {
  const scriptPath = join(REPO_ROOT, gate.script)
  if (!existsSync(scriptPath)) {
    failures.push(`${gate.script} 不存在（上游可能已改名，需要同步）`)
    continue
  }
  console.log(`\n=== verify-docsync: ${gate.script}（${gate.label}）===`)
  const gateEnv = gate.heapMb === undefined
    ? env
    : { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --max-old-space-size=${String(gate.heapMb)}`.trim() }
  const args = [TSX_CLI, gate.script]
  if (gate.check === true) args.push('--check')
  // 少数上游脚本内置 30s 子进程上限，负载高时可能超时；只对显式声明的条目重试一次。
  let result
  const attempts = (gate.retries ?? 0) + 1
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) console.log(`verify-docsync: ${gate.script} 重试（上游脚本自带 30s 上限，负载下可能超时）`)
    result = spawnSync(process.execPath, args, {
      cwd: REPO_ROOT, stdio: 'inherit', env: gateEnv, timeout: 900_000,
    })
    if (result.status === 0 && result.error === undefined) break
  }
  if (result.error !== undefined) {
    failures.push(`${gate.script} 无法启动：${result.error.message}`)
    continue
  }
  if (result.status !== 0) failures.push(`${gate.script} 失败（exit ${String(result.status ?? 'signal')}）`)
}

if (failures.length > 0) {
  console.error(`\nverify-docsync: ${String(failures.length)} 个文档一致性门禁失败`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(`\nverify-docsync: 通过（${String(DOC_GATES.length)} 个文档一致性门禁全部通过）`)
