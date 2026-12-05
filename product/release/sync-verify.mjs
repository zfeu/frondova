#!/usr/bin/env node
/**
 * 同步后验证编排：把「钉死复核 + 全量门禁 + 触碰套件」做成一条命令。
 *
 * 上游 sync 完成后的既定 runbook 依赖人工逐项勾选，极易漏步。本脚本按
 * 失败即停的顺序执行：
 *   1. 钉死复核（verify-pins：供应链修复版与产品层工作区成员仍在位）；
 *   2. 全量门禁（run-all：白名单/完整性/标识符/钉死/版本/卫生/组合/产物/运行时/供应链审计）；
 *   3. 触碰套件（allowlist 覆盖到的包逐包串行跑 vitest，--retry=1 --maxWorkers=4；我方偏离就是同步最可能被
 *      破坏的面）。套件对环境类失败按 `sync-test-baseline.json` 登记文件容忍
 *      （真实网络/签名证书/mac 链/系统沙箱等，逐条有理由）；任何**未登记**
 *      文件的失败都会让本步骤失败。`--strict-tests` 忽略基线做全严格判定。
 *
 * 用法：node product/release/sync-verify.mjs [--no-tests] [--strict-tests] [--artifact <win-unpacked 目录>]
 * 退出码：0=全绿；1=任一步失败（输出失败步骤）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const GATE_DIR = join(REPO_ROOT, 'product', 'gates')

const noTests = process.argv.includes('--no-tests')
const strictTests = process.argv.includes('--strict-tests')
const artifactFlag = process.argv.indexOf('--artifact')
const artifact = artifactFlag !== -1 ? process.argv[artifactFlag + 1] : undefined
if (artifactFlag !== -1 && artifact === undefined) {
  console.error('sync-verify: --artifact 需要一个产物目录参数')
  process.exit(1)
}

/**
 * 运行一个 node 脚本并继承输出。
 * @param script - 脚本绝对路径。
 * @param args - 额外参数。
 * @returns 退出码。
 */
function runNode(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: REPO_ROOT, stdio: 'inherit' })
  if (result.error !== undefined) {
    console.error(`sync-verify: 无法启动 ${script}：${result.error.message}`)
    return 1
  }
  return result.status ?? 1
}

/**
 * 找到仓库内某路径所属的包目录（最近含 package.json 的祖先）。
 * @param repoPath - 仓库相对路径（文件或目录，可带结尾 /）。
 * @returns 仓库相对的包目录；根目录或找不到时为 undefined。
 */
function packageDirOf(repoPath) {
  let current = repoPath.endsWith('/') ? repoPath.slice(0, -1) : repoPath
  current = current.includes('/') ? dirname(current) : ''
  while (current !== '' && current !== '.') {
    if (existsSync(join(REPO_ROOT, current, 'package.json'))) return current
    if (!current.includes('/')) break
    current = dirname(current)
  }
  return undefined
}

/**
 * 把 vitest JSON 报告里的绝对路径归一化成仓库相对路径（/ 分隔）。
 * @param name - 报告里的文件路径。
 * @returns 仓库相对路径。
 */
function repoRelative(name) {
  const rel = relative(REPO_ROOT, name)
  return rel.split(sep).join('/')
}

const steps = []
/**
 * 记录并执行一个步骤。
 * @param label - 步骤名。
 * @param fn - 返回退出码的函数。
 * @returns 是否继续后续步骤。
 */
function step(label, fn) {
  console.log(`\n=== sync-verify: ${label} ===`)
  const status = fn()
  steps.push({ label, status })
  if (status !== 0) {
    console.error(`sync-verify: 步骤「${label}」失败（exit ${String(status)}）`)
    return false
  }
  return true
}

let ok = step('钉死复核（verify-pins）', () => runNode(join(GATE_DIR, 'verify-pins.mjs')))
if (ok) ok = step('全量门禁（run-all）', () => runNode(join(GATE_DIR, 'run-all.mjs'), artifact === undefined ? [] : ['--artifact', resolve(artifact)]))

if (ok && !noTests) {
  ok = step('触碰套件（allowlist 覆盖的包）', () => {
    const allow = JSON.parse(readFileSync(join(GATE_DIR, 'allowlist.json'), 'utf8')).allow
    const dirs = new Set()
    for (const entry of allow) {
      const path = typeof entry === 'string' ? entry : entry.path
      if (path.startsWith('product/')) continue
      const dir = packageDirOf(path)
      if (dir !== undefined) dirs.add(dir)
    }
    const sorted = [...dirs].sort()
    console.log(`覆盖 ${String(sorted.length)} 个包：${sorted.join(', ')}`)
    const vitest = join(REPO_ROOT, 'node_modules', 'vitest', 'vitest.mjs')
    if (!existsSync(vitest)) {
      console.error('sync-verify: 缺少 node_modules/vitest/vitest.mjs，请先 pnpm install')
      return 1
    }
    // 逐包串行 + 有限并发 + 失败重试 1 次：整包并行在全量 653 个 spec 时会因负载
    // 把 5s 超时类测试随机打红（三轮实测失败集合 27/21/25 波动）。逐包隔离后
    // 失败集合只剩确定性环境类，基线才稳定可审计。
    const failedFiles = []
    for (const [index, dir] of sorted.entries()) {
      const reportPath = join(tmpdir(), `frondova-sync-verify-${String(process.pid)}-${String(index)}.json`)
      const result = spawnSync(process.execPath, [
        vitest, 'run', dir,
        '--retry=1', '--maxWorkers=4',
        '--reporter=dot', '--reporter=json', `--outputFile=${reportPath}`,
      ], { cwd: REPO_ROOT, stdio: 'inherit' })
      let report
      try {
        report = JSON.parse(readFileSync(reportPath, 'utf8'))
      } catch (error) {
        console.error(`sync-verify: ${dir}: 无法读取 vitest 报告（${error instanceof Error ? error.message : String(error)}）`)
        return 1
      } finally {
        rmSync(reportPath, { force: true })
      }
      if (result.error !== undefined) {
        console.error(`sync-verify: ${dir}: 无法启动 vitest：${result.error.message}`)
        return 1
      }
      const failed = (report.testResults ?? [])
        .filter(file => file.status === 'failed')
        .map(file => repoRelative(file.name))
      failedFiles.push(...failed)
      const total = report.numTotalTests ?? 0
      console.log(`  ${dir}: ${total === 0 ? '无测试文件（跳过）' : `${String(total)} 例${failed.length === 0 ? '，全绿' : `，失败 ${String(failed.length)} 个文件`}`}`)
    }

    const baseline = JSON.parse(readFileSync(join(GATE_DIR, 'sync-test-baseline.json'), 'utf8')).files
      .map(entry => entry.file)
    const baselineSet = new Set(strictTests ? [] : baseline)
    const uniqueFailed = [...new Set(failedFiles)]
    const unexpected = uniqueFailed.filter(file => !baselineSet.has(file))
    const resolvedBaseline = baseline.filter(file => !uniqueFailed.includes(file))
    if (unexpected.length > 0) {
      console.error(`sync-verify: ${String(unexpected.length)} 个未登记失败文件（环境类请登记到 sync-test-baseline.json 并写明理由）：`)
      for (const file of unexpected) console.error(`  ${file}`)
      return 1
    }
    if (uniqueFailed.length > 0) {
      console.log(`环境类失败 ${String(uniqueFailed.length)} 个文件已在基线登记（sync-test-baseline.json；--strict-tests 可做全严格判定）`)
      for (const file of uniqueFailed) console.log(`  · ${file}`)
    }
    if (resolvedBaseline.length > 0) {
      console.log(`提示：${String(resolvedBaseline.length)} 个基线文件本次已转绿（建议连续多次转绿后再从基线删除，避免网络/负载类抖动）：${resolvedBaseline.join(', ')}`)
    }
    return 0
  })
}

console.log('')
for (const entry of steps) console.log(`  ${entry.status === 0 ? '✓' : '✗'} ${entry.label}`)
if (!ok) {
  console.error('\nsync-verify: 同步后验证未通过——修复后重跑；禁止在此状态下打包发布')
  process.exit(1)
}
console.log(noTests
  ? '\nsync-verify: 全部通过（已跳过触碰套件；发布前请去掉 --no-tests 跑全量）'
  : '\nsync-verify: 全部通过（钉死/门禁/触碰套件；环境类失败按基线登记容忍）')
process.exit(0)
