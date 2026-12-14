#!/usr/bin/env node
/**
 * CI 编排：把「推送前快速门禁 / 上游预演 / 周期性体检 / 月度豁免复核」做成
 * 四个稳定子命令，供 git pre-push 钩子与云端 checkup/waivers workflow 调用。
 * 不依赖任何外部 CI 服务；本地与云端共用同一入口。
 *
 * 子命令：
 *   gates    [--public] [--release] [--full] [--artifact <dir>]
 *                                          默认跑快速本地门禁（白名单/完整性/文档一致性/
 *                                          标识符/版本/提交规范/产品闭包/卫生/钉死，约 9 秒）；
 *                                          --public 只跑公开导出树可运行的检查；
 *                                          --release 在 --public 基础上增加产物门禁
 *                                          （必须用 --artifact 指向 win-unpacked）；
 *                                          --full 走 run-all 全量门禁
 *                                          （约 3 分钟，需已有构建产物时更有意义）
 *   rehearse [--ref <ref>]                 上游同步预演（默认 upstream/master；
 *                                          退出码 2=有发现 时写 needs-review 标记）
 *   checkup  [--full] [--artifact <dir>]   周期性体检：sync-verify --no-tests
 *                                          （钉死+全量门禁）；--full 连触碰套件一起跑
 *   waivers                                月度豁免复核：allowlist 到期 +
 *                                          acceptedHits/露出面通道到期（不需产物）
 *
 * 输出：日志写入 %LOCALAPPDATA%\frondova-ci（可用 FRONDOVA_CI_LOG_DIR 覆盖），
 * 按命令保留最近 30 份；rehearse 有发现时写 needs-review.txt、通过时清除。
 *
 * git 解析：依次尝试 GIT_EXE 环境变量、PATH、常见安装位置（本机 git 不在 PATH
 * 时非交互环境也能跑），并把命中目录前置到子进程 PATH，供各门禁内部调用。
 *
 * 用法：node product/release/ci-local.mjs <gates|rehearse|checkup|waivers> [选项]
 * 退出码：0=通过；非零=失败（rehearse 的 2 表示预演发现问题，非工具错误）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from '../gates/git.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const GATE_DIR = join(REPO_ROOT, 'product', 'gates')
const RELEASE_DIR = join(REPO_ROOT, 'product', 'release')
const LOG_DIR = process.env.FRONDOVA_CI_LOG_DIR ?? join(process.env.LOCALAPPDATA ?? tmpdir(), 'frondova-ci')
const KEEP_LOGS = 30
const MARKER = join(LOG_DIR, 'needs-review.txt')

/**
 * 取命令行选项值。
 * @param flag - 选项名。
 * @returns 值，未提供时为 undefined。
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}

/**
 * 生成本次运行的日志文件名并写入头部。
 * @param command - 子命令名。
 * @param headerLines - 头部行。
 * @returns 日志路径与追加函数。
 */
function openLog(command, headerLines) {
  mkdirSync(LOG_DIR, { recursive: true })
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  const stamp = `${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const path = join(LOG_DIR, `${command}-${stamp}.log`)
  const parts = [...headerLines]
  writeFileSync(path, `${parts.join('\n')}\n`)
  return {
    path,
    append(text) {
      parts.push(text)
      writeFileSync(path, `${parts.join('\n')}\n`)
    },
  }
}

/**
 * 按命令前缀清理旧日志，只保留最近 KEEP_LOGS 份。
 * @param command - 子命令名。
 */
function pruneLogs(command) {
  try {
    const files = readdirSync(LOG_DIR)
      .filter(file => file.startsWith(`${command}-`) && file.endsWith('.log'))
      .sort()
    for (const file of files.slice(0, Math.max(0, files.length - KEEP_LOGS))) {
      rmSync(join(LOG_DIR, file), { force: true })
    }
  } catch {
    // 日志目录不可读时不影响主流程。
  }
}

const git = resolveGit()
if (git === undefined) {
  console.error('ci-local: 找不到 git。请安装 Git 或设置 GIT_EXE 环境变量。')
  process.exit(1)
}
const childEnv = { ...process.env, GIT_EXE: git }
if (git.includes(sep) || git.includes('/')) {
  // Windows 的环境变量键通常是 Path 而非 PATH；大小写不敏感但 Node 会原样传递，
  // 直接新增 PATH 会留下两个同名变量、旧值生效（实测 ENOENT 的根因）。
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  childEnv[pathKey] = `${dirname(git)}${delimiter}${process.env[pathKey] ?? ''}`
}

const command = process.argv[2]
const full = process.argv.includes('--full')
const publicProfile = process.argv.includes('--public')
const releaseProfile = process.argv.includes('--release')
const artifact = flagValue('--artifact')

/** 公开 profile 不包含的门禁与理由；只排除确实依赖开发历史/文档/脚本或产物的项。 */
const PUBLIC_SKIPPED = [
  ['verify-allowlist', '依赖上游基线 tag；公开树保留台账但不复核上游锚点'],
  ['verify-docs', '需要完整产品维护文档组合'],
  ['verify-version', '依赖上游基线 tag'],
  ['verify-commits', '依赖完整上游提交历史'],
  ['verify-update-feed', '可独立运行；发布流水线在产物生成后用 --release 或直接调用'],
  ['verify-docsync', '需要安装依赖与上游生成物；不在无依赖公开检查中'],
  ['verify-upstream', '需要 tsx/node_modules；不在无依赖公开检查中'],
  ['verify-build', '需要安装 js-yaml 等依赖；不在无依赖公开检查中'],
  ['verify-product/runtime/package-paths/artifact-clean', '需要打包产物；--release --artifact 会运行'],
  ['verify-audit', '需要网络公告源'],
]

/**
 * 公开树可运行的源码检查；--public 与 --release 共用，避免两套清单漂移。
 * @returns {Array<[string, string, string[]]>} 步骤列表。
 */
function publicSteps() {
  return [
    ['公开导出自检（verify-public-export）', join(GATE_DIR, 'verify-public-export.mjs'), ['--dir', REPO_ROOT]],
    ['改动完整性（verify-integrity --base HEAD）', join(GATE_DIR, 'verify-integrity.mjs'), ['--base', 'HEAD']],
    ['密钥扫描（verify-secrets）', join(GATE_DIR, 'verify-secrets.mjs'), []],
    ['Electron 配置（verify-electron-config）', join(GATE_DIR, 'verify-electron-config.mjs'), []],
    ['钉死（verify-pins）', join(GATE_DIR, 'verify-pins.mjs'), []],
    ['覆盖纪律（verify-overrides）', join(GATE_DIR, 'verify-overrides.mjs'), []],
    ['产品闭包源码面（verify-closure）', join(GATE_DIR, 'verify-closure.mjs'), []],
  ]
}

/**
 * 依次运行 node 脚本步骤，输出同时落日志。
 * @param log - openLog 的返回值。
 * @param steps - [标签, 脚本路径, 额外参数] 列表。
 * @returns 首个非零退出码；全绿为 0。
 */
function runSteps(log, steps) {
  for (const [label, script, extra] of steps) {
    console.log(`\n=== ci-local: ${label} ===`)
    const args = [script, ...(extra ?? [])]
    // 显式放大缓冲：默认 1MB 会被冗长门禁（例如把整段 asar 头倾倒到 stderr 的崩溃）
    // 撑爆成 ENOBUFS，把真实失败原因掩盖成“无法启动”。留足余量让门禁自身的错误
    // 信息能完整呈现，而不是被截断。
    const result = spawnSync(process.execPath, args, {
      cwd: REPO_ROOT, env: childEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    process.stdout.write(output)
    log.append(`\n=== ${label}（exit ${String(result.status ?? 'signal')}）===\n${output}`)
    if (result.error !== undefined) {
      console.error(`ci-local: 无法启动 ${script}：${result.error.message}`)
      return 1
    }
    if ((result.status ?? 1) !== 0) return result.status ?? 1
  }
  return 0
}

/**
 * 写或清除 needs-review 标记。
 * @param found - 是否有需要人工复核的发现。
 * @param detail - 标记正文。
 */
function updateMarker(found, detail) {
  if (found) {
    writeFileSync(MARKER, `${detail}\n`)
    console.log(`\nci-local: 已写标记 ${MARKER}（处理完后删除或重跑通过的 rehearse 会自动清除）`)
  } else {
    rmSync(MARKER, { force: true })
  }
}

const header = [
  `# frondova ci-local ${String(command)}`,
  `# started: ${new Date().toISOString()}`,
  `# repo: ${REPO_ROOT}`,
  `# git: ${git}`,
]

if (command === 'gates' && releaseProfile) {
  if (!existsSync(join(REPO_ROOT, '.frondova-public-export.json'))) {
    console.error('ci-local: gates --release 只能在公开树中运行（缺少 .frondova-public-export.json）')
    process.exit(1)
  }
  if (artifact === undefined) {
    console.error('ci-local: gates --release 需要 --artifact <win-unpacked 目录>')
    process.exit(1)
  }
  const artifactDir = resolve(artifact)
  if (!existsSync(artifactDir)) {
    console.error(`ci-local: 产物目录不存在：${artifactDir}`)
    process.exit(1)
  }
  const log = openLog('gates-release', header)
  const steps = [
    ...publicSteps(),
    ['产品门禁（verify-product）', join(GATE_DIR, 'verify-product.mjs'), [artifactDir]],
    ['运行时（verify-runtime）', join(GATE_DIR, 'verify-runtime.mjs'), [artifactDir]],
    ['包路径（verify-package-paths）', join(GATE_DIR, 'verify-package-paths.mjs'), [artifactDir]],
    ['产物洁净（verify-artifact-clean）', join(GATE_DIR, 'verify-artifact-clean.mjs'), [artifactDir]],
    ['更新源配置（verify-update-feed）', join(GATE_DIR, 'verify-update-feed.mjs'), []],
  ]
  const status = runSteps(log, steps)
  log.append(`\n# result: ${status === 0 ? 'PASS' : `FAIL (${String(status)})`}`)
  pruneLogs('gates-release')
  console.log(`\nci-local gates --release: ${status === 0 ? '通过' : `失败（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

if (command === 'gates' && publicProfile) {
  if (!existsSync(join(REPO_ROOT, '.frondova-public-export.json'))) {
    console.error('ci-local: gates --public 只能在公开树中运行（缺少 .frondova-public-export.json）；开发树请用 gates / gates --full')
    process.exit(1)
  }
  const log = openLog('gates-public', header)
  const steps = publicSteps()
  const status = runSteps(log, steps)
  log.append(`\n# result: ${status === 0 ? 'PASS' : `FAIL (${String(status)})`}`)
  pruneLogs('gates-public')
  console.log('\nci-local gates --public: 未包含的门禁（依赖开发历史/文档/发布脚本或产物）：')
  for (const [label, reason] of PUBLIC_SKIPPED) console.log(`  - ${label}: ${reason}`)
  console.log(`\nci-local gates --public: ${status === 0 ? '通过' : `失败（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

if (command === 'gates') {
  const log = openLog('gates', header)
  const steps = full
    ? [['全量门禁（run-all）', join(GATE_DIR, 'run-all.mjs'), artifact === undefined ? [] : ['--artifact', resolve(artifact)]]]
    : [
        ['白名单（verify-allowlist）', join(GATE_DIR, 'verify-allowlist.mjs'), []],
        ['改动完整性（verify-integrity）', join(GATE_DIR, 'verify-integrity.mjs'), []],
        ['文档一致性（verify-docs）', join(GATE_DIR, 'verify-docs.mjs'), []],
        ['标识符冻结（verify-identifiers）', join(GATE_DIR, 'verify-identifiers.mjs'), []],
        ['版本一致（verify-version）', join(GATE_DIR, 'verify-version.mjs'), []],
        ['提交规范（verify-commits）', join(GATE_DIR, 'verify-commits.mjs'), []],
        ['产品闭包（verify-closure）', join(GATE_DIR, 'verify-closure.mjs'), []],
        ['目录卫生（verify-hygiene）', join(GATE_DIR, 'verify-hygiene.mjs'), []],
        ['工作区卫生（verify-workspace）', join(GATE_DIR, 'verify-workspace.mjs'), []],
        ['钉死（verify-pins）', join(GATE_DIR, 'verify-pins.mjs'), []],
        ['覆盖纪律（verify-overrides）', join(GATE_DIR, 'verify-overrides.mjs'), []],
        ['密钥扫描（verify-secrets）', join(GATE_DIR, 'verify-secrets.mjs'), []],
        ['Electron 配置（verify-electron-config）', join(GATE_DIR, 'verify-electron-config.mjs'), []],
      ]
  const status = runSteps(log, steps)
  log.append(`\n# result: ${status === 0 ? 'PASS' : `FAIL (${String(status)})`}`)
  pruneLogs('gates')
  console.log(`\nci-local gates: ${status === 0 ? '通过' : `失败（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

if (command === 'rehearse') {
  const ref = flagValue('--ref')
  const log = openLog('rehearse', header)
  const status = runSteps(log, [['同步预演（sync-rehearse）', join(RELEASE_DIR, 'sync-rehearse.mjs'), ref === undefined ? [] : ['--ref', ref]]])
  log.append(`\n# result: ${status === 0 ? 'PASS' : status === 2 ? 'FINDINGS' : `ERROR (${String(status)})`}`)
  pruneLogs('rehearse')
  updateMarker(status !== 0, `frondova ci-local rehearse ${new Date().toISOString()}\nexit=${String(status)}\nlog=${log.path}`)
  console.log(`\nci-local rehearse: ${status === 0 ? '干净' : status === 2 ? '有发现（需人工复核）' : `工具错误（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

if (command === 'checkup') {
  const log = openLog('checkup', header)
  const args = full ? [] : ['--no-tests']
  if (artifact !== undefined) args.push('--artifact', resolve(artifact))
  const status = runSteps(log, [['同步后验证（sync-verify）', join(RELEASE_DIR, 'sync-verify.mjs'), args]])
  log.append(`\n# result: ${status === 0 ? 'PASS' : `FAIL (${String(status)})`}`)
  pruneLogs('checkup')
  console.log(`\nci-local checkup: ${status === 0 ? '通过' : `失败（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

if (command === 'waivers') {
  const log = openLog('waivers', header)
  const status = runSteps(log, [
    ['偏离台账与到期（verify-allowlist）', join(GATE_DIR, 'verify-allowlist.mjs'), []],
    ['品牌策略/通道/豁免到期（verify-product --policy-only）', join(GATE_DIR, 'verify-product.mjs'), ['--policy-only']],
  ])
  log.append(`\n# result: ${status === 0 ? 'PASS' : `FAIL (${String(status)})`}`)
  pruneLogs('waivers')
  console.log(`\nci-local waivers: ${status === 0 ? '通过（无到期豁免）' : `失败（exit ${String(status)}）`}，日志 ${log.path}`)
  process.exit(status)
}

console.error('ci-local: 用法 node product/release/ci-local.mjs <gates|rehearse|checkup|waivers> [--public|--release] [--full] [--ref <ref>] [--artifact <dir>]')
process.exit(1)
