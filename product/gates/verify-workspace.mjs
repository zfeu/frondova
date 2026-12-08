#!/usr/bin/env node
/**
 * 门禁二十二：工作区卫生。
 *
 * `verify-hygiene` 只管仓库内部；本门禁管**仓库的父目录**（工作区根），因为
 * 「乱」几乎都发生在仓库外面：整仓拷贝、旧 worktree、日志转储、一次性导出。
 *
 * 规则（任一违反即失败）：
 *   1. 工作区根只允许白名单目录与文件；
 *   2. 不允许出现 `<repo>-*` 形式的同前缀目录（那是整仓拷贝/旧 worktree 的特征）；
 *   3. 工作区根的散落文件不得超过阈值（默认 0 个，白名单除外）。
 *
 * 例外：`frondova-e2e-artifacts`（试验场，文档已声明）与 git worktree
 * （`git worktree list` 注册的目录）都不算违规。
 *
 * CI 跳过：托管 runner 的 checkout 父目录由平台拥有（`/home/runner/work/<repo>/`
 * 等），不是我们的工作区，检查它只会误报。检测到 `GITHUB_ACTIONS=true` 且未显式
 * 传 `--workspace` 时打印跳过并退出 0；本地开发与显式指定工作区时始终生效。
 *
 * 用法：node product/gates/verify-workspace.mjs [--workspace <dir>]
 * 退出码：0 通过；1 有违规。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from './git.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/** 工作区根：仓库的父目录；可用 --workspace 覆盖（测试用）。 */
const flagIndex = process.argv.indexOf('--workspace')
const explicitWorkspace = flagIndex !== -1 && process.argv[flagIndex + 1] !== undefined
const workspace = explicitWorkspace ? resolve(process.argv[flagIndex + 1]) : dirname(REPO_ROOT)

// 托管 CI 的 checkout 父目录由平台拥有，检查它只会误报；显式传 --workspace 时仍生效。
if (!explicitWorkspace && process.env.GITHUB_ACTIONS === 'true') {
  console.log('verify-workspace: 跳过（托管 CI 的 checkout 父目录不属于本项目工作区）')
  process.exit(0)
}

/** 仓库目录名（用于识别同前缀的整仓拷贝）。 */
const REPO_NAME = REPO_ROOT.split(/[\\/]/u).pop()

/** 工作区根允许出现的条目（目录名或文件名）。 */
const ALLOWED_ENTRIES = new Set([
  'frondova',                 // 主仓库
  'frondova-e2e-artifacts',   // 试验场（文档声明）
  'START-HERE.md',            // 工作区入口文档
])

/**
 * 读取已注册的 git worktree 目录名，worktree 不算违规。
 * @returns {Set<string>} 工作区根下的 worktree 目录名。
 */
function registeredWorktrees() {
  const git = resolveGit()
  if (git === undefined) return new Set()
  try {
    const output = execFileSync(git, ['worktree', 'list', '--porcelain'], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    })
    const names = new Set()
    for (const line of output.split('\n')) {
      if (!line.startsWith('worktree ')) continue
      const path = line.slice('worktree '.length).trim()
      if (dirname(path) === workspace) names.add(path.slice(path.lastIndexOf('/') + 1))
    }
    return names
  } catch {
    return new Set()
  }
}

if (!existsSync(workspace)) {
  console.error(`verify-workspace: 工作区不存在：${workspace}`)
  process.exit(1)
}

const worktrees = registeredWorktrees()
const violations = []
for (const entry of readdirSync(workspace, { withFileTypes: true })) {
  const name = entry.name
  if (ALLOWED_ENTRIES.has(name) || worktrees.has(name)) continue
  // 同前缀目录是整仓拷贝/旧 worktree 的典型特征，单独报出以便判断。
  if (entry.isDirectory() && name.startsWith(`${REPO_NAME}-`)) {
    violations.push(`疑似整仓拷贝/旧 worktree：${name}（用 git worktree 或分支替代，删掉它）`)
    continue
  }
  const size = entry.isFile() ? statSync(join(workspace, name)).size : 0
  violations.push(entry.isDirectory() ? `未登记目录：${name}` : `散落文件：${name}（${String(size)} 字节）`)
}

if (violations.length > 0) {
  console.error(`verify-workspace: 工作区根有 ${String(violations.length)} 处不合规（${workspace}）`)
  for (const item of violations.slice(0, 30)) console.error(`  ${item}`)
  if (violations.length > 30) console.error(`  … 其余 ${String(violations.length - 30)} 处省略`)
  console.error('  允许的条目：' + [...ALLOWED_ENTRIES].join('、') + '（外加已注册的 git worktree）')
  console.error('  处理：删除一次性目录/文件，或把它们移进 frondova-e2e-artifacts')
  process.exit(1)
}

console.log(`verify-workspace: 通过（工作区根仅 ${String(ALLOWED_ENTRIES.size)} 项白名单 + ${String(worktrees.size)} 个 worktree）`)
