#!/usr/bin/env node
/**
 * 公开源码导出（第一增量）：把指定 ref 的当前树写成一个不带历史的目录，按
 * 策略排除内部文档与私有运维工具，产出可复现实的清单哈希，并调用公开面自检。
 *
 * 安全边界：
 *   - 只读源仓库：内容来自 git 树与 blob，不复制 .git、不带历史、不带未跟踪文件；
 *   - 输出目录必须在仓库之外且为空，报告与清单也不得落进仓库；
 *   - 符号链接在支持的平台保留；Windows 无法创建链接时按 git core.symlinks=false
 *     语义写为目标文本，并在报告中逐条列明，不静默降级；
 *   - 任一自检 fail 都让整体退出码为 1；warning 可见但不阻断。
 *
 * 用法：node product/release/export-public.mjs --out <dir> [--from <ref>] [--report <file>]
 * 退出码：0=导出且自检通过；1=自检发现或导出失败。
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from '../gates/git.mjs'
import { evaluateSymlinkTarget, isExcluded, loadPolicy } from '../gates/public-export-policy.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const VERIFY_SCRIPT = join(REPO_ROOT, 'product', 'gates', 'verify-public-export.mjs')
const IDENTITY_NAME = 'Frondova'
const IDENTITY_EMAIL = 'build@frondova.local'
const PUBLIC_MARKER = '.frondova-public-export.json'
const MANIFEST_SCHEMA = 'frondova-public-manifest/2'

/** 解析结果与错误上下文：失败时据此补写报告（报告路径可能来自半途解析的参数）。 */
const context = { from: undefined, out: undefined, report: undefined }

/**
 * 大小写归一：Windows 路径比较不区分大小写。
 * @param {string} value 路径。
 * @returns {string} 归一后的路径。
 */
function fold(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/**
 * 解析路径的真实位置：对不存在的目标，先找到最近的已存在祖先做 realpath，
 * 再拼回剩余段，避免经由 junction/符号链接绕过仓库边界检查。
 * @param {string} target 目标路径。
 * @returns {string} 归一后的绝对路径。
 */
function canonicalPath(target) {
  let current = resolve(target)
  const suffix = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(basename(current))
    current = parent
  }
  const base = existsSync(current) ? realpathSync(current) : current
  return resolve(base, ...suffix)
}

/**
 * 判断 child 是否位于 parent 内（含相等）。
 * @param {string} parent 父路径。
 * @param {string} child 子路径。
 * @returns {boolean} 是否位于内部。
 */
function isInside(parent, child) {
  const rel = relative(fold(parent), fold(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * 解析命令行参数。
 * @param {string[]} argv 去掉 node 与脚本名后的参数。
 * @returns {{from: string, out: string, report: string | undefined}} 解析结果。
 */
function parseCli(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (!['--from', '--out', '--report'].includes(flag)) throw new Error(`未知参数：${flag}`)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 需要一个值`)
    values.set(flag, value)
    index += 1
  }
  const out = values.get('--out')
  if (out === undefined) throw new Error('必须提供 --out <dir>')
  return {
    from: values.get('--from') ?? 'origin/main',
    out: resolve(out),
    report: values.get('--report') === undefined ? undefined : resolve(values.get('--report')),
  }
}

/**
 * 校验输出与报告位置：不得在仓库内、不得是仓库的祖先，报告也不得位于导出目录内。
 * @param {string} out 导出目录。
 * @param {string | undefined} report 报告路径。
 * @returns {void}
 */
function assertOutputLocation(out, report) {
  const repo = canonicalPath(REPO_ROOT)
  const outCanonical = canonicalPath(out)
  if (isInside(repo, outCanonical)) throw new Error(`--out 不能位于仓库内部：${out}`)
  if (isInside(outCanonical, repo)) throw new Error(`--out 不能是仓库的祖先目录：${out}`)
  if (report === undefined) return
  const reportCanonical = canonicalPath(report)
  if (isInside(repo, reportCanonical)) throw new Error(`--report 不能位于仓库内部：${report}`)
  if (isInside(outCanonical, reportCanonical)) throw new Error(`--report 不能位于 --out 目录内部：${report}`)
}

/**
 * 要求输出目录为空（不存在时创建）。绝不删除或覆盖既有内容。
 * @param {string} out 导出目录。
 * @returns {void}
 */
function prepareOut(out) {
  if (existsSync(out)) {
    const stat = statSync(out)
    if (!stat.isDirectory()) throw new Error(`--out 已存在但不是目录：${out}`)
    const entries = readdirSync(out)
    if (entries.length > 0) {
      throw new Error(`--out 必须为空目录（当前 ${entries.length} 项，例如：${entries.slice(0, 3).join('、')}）`)
    }
    return
  }
  mkdirSync(out, { recursive: true })
}

/**
 * 运行 git 并返回结果（不抛异常，由调用方判定）。
 * @param {string} git git 可执行文件。
 * @param {string[]} args git 参数。
 * @param {object} [options] spawnSync 选项。
 * @returns {import('node:child_process').SpawnSyncReturns<string>} 执行结果。
 */
function runGit(git, args, options = {}) {
  return spawnSync(git, ['-c', 'core.quotepath=false', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...options,
  })
}

/**
 * 把 ref 解析成提交 SHA。
 * @param {string} git git 可执行文件。
 * @param {string} ref 用户提供的 ref/commit。
 * @returns {string} 40 位提交 SHA。
 */
function resolveCommit(git, ref) {
  const result = runGit(git, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  if (result.error !== undefined) throw new Error(`git 无法启动：${result.error.message}`)
  if (result.status !== 0) throw new Error(`无法解析 --from ${ref}：不是本仓可解析的 ref 或 commit`)
  const commit = result.stdout.trim()
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`--from ${ref} 解析结果不是提交：${commit.slice(0, 80)}`)
  return commit
}

/**
 * 校验 git 树里的路径可安全落到本地文件系统与清单。
 *
 * 拒绝 Windows 不可表示的名字（保留字符、结尾点/空格、设备名）与跨平台
 * 大小写归一后的重复路径——公开导出必须能在 Windows 与 Linux 上都完整检出。
 * @param {string} path 仓库相对路径。
 * @returns {void}
 */
function validateTreePath(path) {
  if (path.startsWith('/') || path.includes('\\')) throw new Error(`不支持的树路径（绝对路径或反斜杠）：${path.slice(0, 120)}`)
  if (/[\u0000-\u001f\u007f]/u.test(path)) throw new Error(`树路径含控制字符：${path.slice(0, 120)}`)
  const parts = path.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) throw new Error(`不安全的树路径：${path.slice(0, 120)}`)
  for (const part of parts) {
    if (/[<>:"|?*]/u.test(part)) throw new Error(`树路径含 Windows 不可表示字符：${path.slice(0, 120)}`)
    if (/[. ]$/u.test(part)) throw new Error(`树路径段以点或空格结尾（Windows 会归一化）：${path.slice(0, 120)}`)
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/iu.test(part)) throw new Error(`树路径含 Windows 设备名：${path.slice(0, 120)}`)
  }
}

/**
 * 读取 ref 当前树的全部条目。
 * @param {string} git git 可执行文件。
 * @param {string} commit 提交 SHA。
 * @returns {{mode: string, type: string, oid: string, path: string}[]} 树条目。
 */
function listTree(git, commit) {
  const result = runGit(git, ['ls-tree', '-r', '-z', commit])
  if (result.error !== undefined) throw new Error(`git ls-tree 无法启动：${result.error.message}`)
  if (result.status !== 0) throw new Error(`git ls-tree 失败（exit ${result.status}）：${(result.stderr ?? '').trim().slice(0, 300)}`)
  const entries = []
  const foldedPaths = new Map()
  for (const record of result.stdout.split('\0')) {
    if (record === '') continue
    const match = /^(\d{6}) (blob|commit) ([0-9a-f]{40})\t([\s\S]+)$/u.exec(record)
    if (match === null) throw new Error(`无法解析 ls-tree 记录：${record.slice(0, 80)}`)
    const [, mode, type, oid, path] = match
    validateTreePath(path)
    const folded = path.toLowerCase()
    if (foldedPaths.has(folded)) throw new Error(`树路径大小写归一后重复，Windows 无法同时检出：${foldedPaths.get(folded)} 与 ${path}`)
    foldedPaths.set(folded, path)
    entries.push({ mode, type, oid, path })
  }
  return entries
}

/**
 * 把仓库相对路径安全地解析到输出目录内。
 * @param {string} root 输出目录。
 * @param {string} relativePath 仓库相对路径。
 * @returns {string} 绝对路径。
 */
function safeJoin(root, relativePath) {
  const absolute = resolve(root, ...relativePath.split('/'))
  const rel = relative(root, absolute)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`路径越界：${relativePath}`)
  }
  return absolute
}

/**
 * 写一个树条目；符号链接失败时按 core.symlinks=false 语义回退并记录。
 * @param {string} outRoot 输出目录。
 * @param {{mode: string, path: string}} entry 树条目。
 * @param {Buffer} body blob 内容。
 * @param {object[]} written 已写条目列表（原地追加）。
 * @param {object[]} symlinkFallbacks 符号链接回退列表（原地追加）。
 * @param {Set<string>} available 导出树内可用的文件/目录路径。
 * @returns {void}
 */
function writeEntry(outRoot, entry, body, written, symlinkFallbacks, available) {
  const absolute = safeJoin(outRoot, entry.path)
  mkdirSync(dirname(absolute), { recursive: true })
  if (entry.mode === '120000') {
    const target = body.toString('utf8').replace(/\r?\n$/u, '')
    if (target === '') throw new Error(`符号链接目标为空：${entry.path}`)
    const evaluation = evaluateSymlinkTarget(entry.path, target)
    if (!evaluation.ok) throw new Error(`符号链接目标不安全（${evaluation.reason ?? 'unknown'}）：${entry.path}`)
    if (!available.has(evaluation.normalized)) {
      throw new Error(`符号链接目标不在导出树内（可能指向被排除文件）：${entry.path} -> ${evaluation.normalized}`)
    }
    const sha256 = createHash('sha256').update(target, 'utf8').digest('hex')
    try {
      symlinkSync(target, absolute, 'file')
      written.push({ path: entry.path, size: Buffer.byteLength(target), mode: '120000', kind: 'symlink', sha256 })
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN'
      if (!['EPERM', 'EACCES', 'ENOSYS', 'EINVAL', 'UNKNOWN'].includes(code)) throw error
      writeFileSync(absolute, target)
      written.push({ path: entry.path, size: Buffer.byteLength(target), mode: '120000', kind: 'symlink-fallback', sha256 })
      symlinkFallbacks.push({ path: entry.path, code })
    }
    return
  }
  if (entry.mode === '100644' || entry.mode === '100755') {
    writeFileSync(absolute, body)
    if (process.platform !== 'win32') chmodSync(absolute, entry.mode === '100755' ? 0o755 : 0o644)
    written.push({ path: entry.path, size: body.length, mode: entry.mode, kind: 'file', sha256: createHash('sha256').update(body).digest('hex') })
    return
  }
  throw new Error(`不支持的文件模式 ${entry.mode}：${entry.path}`)
}

/**
 * 用一次 `git cat-file --batch` 流式写出所有 blob，保持字节原样。
 * @param {string} git git 可执行文件。
 * @param {string} outRoot 输出目录。
 * @param {{mode: string, type: string, oid: string, path: string}[]} entries 已过滤的树条目。
 * @returns {Promise<{written: object[], symlinkFallbacks: object[], skipped: object[]}>} 写出结果。
 */
async function writeTree(git, outRoot, entries) {
  const written = []
  const symlinkFallbacks = []
  const skipped = []
  const blobs = []
  const available = new Set()
  for (const entry of entries) {
    const parts = entry.path.split('/')
    for (let index = 1; index <= parts.length; index += 1) available.add(parts.slice(0, index).join('/'))
    if (entry.type === 'commit') skipped.push({ path: entry.path, reason: 'gitlink（子模块）不导出' })
    else blobs.push(entry)
  }
  if (blobs.length === 0) return { written, symlinkFallbacks, skipped }
  await new Promise((resolvePromise, reject) => {
    const child = spawn(git, ['-c', 'core.quotepath=false', 'cat-file', '--batch'], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let pending = Buffer.alloc(0)
    let index = 0
    let failure
    let stderr = ''
    const fail = error => {
      if (failure !== undefined) return
      failure = error
      child.kill()
    }
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', fail)
    child.on('close', code => {
      if (failure !== undefined) {
        reject(failure)
        return
      }
      if (index < blobs.length) {
        const detail = stderr.trim() === '' ? '' : `：${stderr.trim().slice(0, 200)}`
        reject(new Error(`git cat-file 提前结束（exit ${code}，已写 ${index}/${blobs.length}）${detail}`))
        return
      }
      resolvePromise()
    })
    child.stdout.on('data', chunk => {
      if (failure !== undefined) return
      pending = Buffer.concat([pending, chunk])
      try {
        while (index < blobs.length) {
          const headerEnd = pending.indexOf(0x0a)
          if (headerEnd === -1) return
          const header = pending.subarray(0, headerEnd).toString('utf8')
          const match = /^([0-9a-f]{40}) blob (\d+)$/u.exec(header)
          if (match === null) throw new Error(`无法解析 cat-file 头：${header.slice(0, 80)}`)
          const size = Number(match[2])
          const bodyStart = headerEnd + 1
          const bodyEnd = bodyStart + size
          if (pending.length < bodyEnd + 1) return
          writeEntry(outRoot, blobs[index], pending.subarray(bodyStart, bodyEnd), written, symlinkFallbacks, available)
          index += 1
          pending = pending.subarray(bodyEnd + 1)
        }
      } catch (error) {
        fail(error)
      }
    })
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') fail(error)
    })
    child.stdin.end(`${blobs.map(entry => entry.oid).join('\n')}\n`)
  })
  return { written, symlinkFallbacks, skipped }
}

/**
 * 生成排序后的导出清单与 SHA-256。清单是跨平台可复现实的：每行包含路径、
 * 大小、模式与内容 SHA-256（符号链接为链接目标文本哈希）；符号链接是否真的
 * 创建成功不影响该哈希。
 * @param {object[]} written 已写条目。
 * @returns {{text: string, sha256: string, sorted: object[]}} 清单内容、哈希与排序条目。
 */
function buildManifest(written) {
  const sorted = [...written].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  const text = sorted.length === 0
    ? ''
    : `${sorted.map(entry => `${entry.path}\t${entry.size}\t${entry.mode}\t${entry.sha256}`).join('\n')}\n`
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  return { text, sha256, sorted }
}

/**
 * 在导出目录初始化独立 git 仓并做单提交；失败时返回原因，由报告呈现。
 * @param {string} git git 可执行文件。
 * @param {string} outRoot 导出目录。
 * @param {object[]} written 已写条目（用于保留可执行位）。
 * @returns {object} 提交状态。
 */
function initGitRepo(git, outRoot, written) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: IDENTITY_NAME,
    GIT_AUTHOR_EMAIL: IDENTITY_EMAIL,
    GIT_COMMITTER_NAME: IDENTITY_NAME,
    GIT_COMMITTER_EMAIL: IDENTITY_EMAIL,
  }
  const run = args => spawnSync(git, ['-C', outRoot, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env,
    windowsHide: true,
  })
  const init = run(['init', '-q'])
  if (init.error !== undefined || init.status !== 0) {
    return { status: 'failed', detail: `git init 失败（${init.error?.message ?? `exit ${init.status}`}）` }
  }
  run(['symbolic-ref', 'HEAD', 'refs/heads/main'])
  const added = run(['add', '-A', '-f', '--', '.'])
  if (added.error !== undefined || added.status !== 0) {
    return { status: 'failed', detail: `git add 失败（${(added.stderr ?? '').trim().slice(0, 200) || `exit ${added.status}`}）` }
  }
  for (const entry of written) {
    if (entry.mode === '100755') run(['update-index', '--chmod=+x', '--', entry.path])
  }
  const message = 'chore: public source export\n\nSingle-commit snapshot of the reviewed public tree, generated by product/release/export-public.mjs. Upstream history is intentionally not preserved.'
  const committed = run(['-c', 'user.name=' + IDENTITY_NAME, '-c', 'user.email=' + IDENTITY_EMAIL, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message])
  if (committed.error !== undefined || committed.status !== 0) {
    return { status: 'failed', detail: `git commit 失败（${(committed.stderr ?? '').trim().slice(0, 300) || `exit ${committed.status}`}）` }
  }
  const head = run(['rev-parse', 'HEAD'])
  const tracked = run(['ls-files', '-z'])
  const staged = run(['ls-files', '-s', '-z'])
  const stagedExecutables = staged.stdout.split('\0').filter(record => record.startsWith('100755 ')).length
  const expectedExecutables = written.filter(entry => entry.mode === '100755').length
  const status = run(['status', '--porcelain'])
  return {
    status: 'committed',
    commit: head.stdout.trim(),
    trackedCount: tracked.stdout.split('\0').filter(Boolean).length,
    clean: status.stdout.trim() === '',
    modePreserved: stagedExecutables === expectedExecutables,
    executableCount: expectedExecutables,
  }
}

/**
 * 写（覆盖）报告开头。
 * @param {string | undefined} report 报告路径。
 * @param {string[]} lines 行。
 * @returns {void}
 */
function beginReport(report, lines) {
  if (report === undefined) return
  mkdirSync(dirname(report), { recursive: true })
  writeFileSync(report, `${lines.join('\n')}\n`)
}

/**
 * 追加报告段落。
 * @param {string | undefined} report 报告路径。
 * @param {string[]} lines 行。
 * @returns {void}
 */
function appendReport(report, lines) {
  if (report === undefined) return
  appendFileSync(report, `\n${lines.join('\n')}\n`)
}

/**
 * 调用公开面自检，透传目录、报告与 manifest 路径。
 * @param {string} git git 可执行文件。
 * @param {string} out 导出目录。
 * @param {string | undefined} report 报告路径。
 * @param {string} manifestPath manifest 路径。
 * @returns {{status: number, error: Error | undefined}} 自检退出码与启动错误。
 */
function runVerify(git, out, report, manifestPath) {
  const args = [VERIFY_SCRIPT, '--dir', out, '--manifest', manifestPath]
  if (report !== undefined) args.push('--report', report, '--append')
  const result = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, GIT_EXE: git },
    windowsHide: true,
  })
  return { status: result.status ?? 1, error: result.error }
}

/**
 * 在导出目录内运行公开门禁 profile。
 * @param {string} out 导出目录。
 * @param {string} logDir e2e 内的公开 profile 日志目录。
 * @returns {{status: number, output: string}} 退出码与输出。
 */
function runPublicProfile(out, logDir) {
  const script = join(out, 'product', 'release', 'ci-local.mjs')
  if (!existsSync(script)) return { status: 1, output: '缺少 product/release/ci-local.mjs' }
  const result = spawnSync(process.execPath, [script, 'gates', '--public'], {
    cwd: out,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FRONDOVA_CI_LOG_DIR: logDir },
    windowsHide: true,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  process.stdout.write(output)
  if (result.error !== undefined) return { status: 1, output: `无法启动公开 profile：${result.error.message}` }
  return { status: result.status ?? 1, output }
}

/**
 * 汇总导出级发现（符号链接回退、跳过的子模块、git 单提交问题）。
 * @param {object} gitInfo initGitRepo 的返回值。
 * @param {object[]} symlinkFallbacks 符号链接回退。
 * @param {object[]} skipped 跳过的树条目。
 * @param {number} writtenCount 已写文件数。
 * @returns {object[]} 发现列表。
 */
function exportFindings(gitInfo, symlinkFallbacks, skipped, writtenCount) {
  const findings = []
  for (const fallback of symlinkFallbacks) {
    findings.push({
      path: fallback.path,
      rule: 'symlink-fallback',
      severity: 'warn',
      count: 1,
      evidence: `平台无法创建符号链接（${fallback.code}），已按 core.symlinks=false 语义写为目标文本；Linux CI 会保留链接`,
    })
  }
  for (const entry of skipped) {
    findings.push({ path: entry.path, rule: 'gitlink-skipped', severity: 'warn', count: 1, evidence: entry.reason })
  }
  if (gitInfo.status !== 'committed') {
    findings.push({ path: '', rule: 'git-single-commit', severity: 'fail', count: 1, evidence: gitInfo.detail })
  } else if (gitInfo.trackedCount !== writtenCount) {
    findings.push({
      path: '',
      rule: 'git-tracked-count',
      severity: 'fail',
      count: 1,
      evidence: `git 索引 ${gitInfo.trackedCount} 项 ≠ 导出 ${writtenCount} 项（.gitignore 或模式差异，需人工复核）`,
    })
  }
  return findings
}

/**
 * 主流程。
 * @returns {Promise<void>}
 */
async function main() {
  const options = parseCli(process.argv.slice(2))
  context.out = options.out
  assertOutputLocation(options.out, options.report)
  context.report = options.report
  const git = resolveGit()
  if (git === undefined) throw new Error('找不到 git。请安装 Git、设置 GIT_EXE，或把 git 加入 PATH。')
  const commit = resolveCommit(git, options.from)
  console.log('export-public: exporting reviewed public tree')
  const policy = loadPolicy()
  prepareOut(options.out)

  const tree = listTree(git, commit)
  const excluded = []
  const kept = []
  for (const entry of tree) {
    if (isExcluded(entry.path, policy.exclude, policy.keep ?? [])) excluded.push(entry)
    else kept.push(entry)
  }

  beginReport(options.report, [
    '# 公开源码导出报告（干跑）',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    '- 源：reviewed public tree',
    `- 输出目录：\`${options.out}\``,
    `- 策略：\`product/gates/public-export-policy.json\``,
    `- 树条目：${tree.length}`,
    '',
    '导出进行中，完成后会追加清单、符号链接差异与自检结果。',
  ])

  const { written, symlinkFallbacks, skipped } = await writeTree(git, options.out, kept)
  const marker = {
    format: 'frondova-public-export/1',
    manifestSchema: MANIFEST_SCHEMA,
    policySchema: policy.schema,
  }
  const markerText = `${JSON.stringify(marker, null, 2)}\n`
  writeFileSync(join(options.out, PUBLIC_MARKER), markerText)
  written.push({
    path: PUBLIC_MARKER,
    size: Buffer.byteLength(markerText),
    mode: '100644',
    kind: 'file',
    sha256: createHash('sha256').update(markerText, 'utf8').digest('hex'),
  })
  const manifest = buildManifest(written)
  const manifestPath = options.report !== undefined ? `${options.report}.manifest.txt` : `${options.out}.manifest.txt`
  mkdirSync(dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, manifest.text)
  const gitInfo = initGitRepo(git, options.out, written)
  const findings = exportFindings(gitInfo, symlinkFallbacks, skipped, written.length)
  const exportFailureCount = findings.filter(finding => finding.severity === 'fail').length

  const symlinkCount = written.filter(entry => entry.kind !== 'file').length
  console.log(`export-public: 写出 ${written.length} 个条目（排除 ${excluded.length} 个策略命中），manifestSha256=${manifest.sha256}`)
  console.log(`export-public: 符号链接 ${symlinkCount} 个，其中平台回退 ${symlinkFallbacks.length} 个`)
  console.log(`export-public: git 单提交 ${gitInfo.status === 'committed' ? gitInfo.commit : `跳过（${gitInfo.detail}）`}`)

  const excludedRows = excluded.length === 0
    ? ['（无）']
    : ['| 路径 | 模式 | 理由 |', '|---|---|---|', ...excluded.map(entry => {
        const source = policy.exclude.find(item => (item.path !== undefined ? item.path === entry.path : entry.path.startsWith(item.prefix)))
        return `| \`${entry.path}\` | ${source?.path !== undefined ? 'path' : 'prefix'} | ${source?.reason ?? '（未登记）'} |`
      })]
  const keepRows = (policy.keep ?? []).length === 0
    ? ['（无）']
    : ['| 路径 | 模式 | 理由 |', '|---|---|---|', ...(policy.keep ?? []).map(entry => (
        `| \`${entry.path ?? entry.prefix}\` | ${entry.path !== undefined ? 'path' : 'prefix'} | ${entry.reason} |`
      ))]
  const findingRows = findings.length === 0
    ? ['（无）']
    : ['| 路径 | 规则 | 严重度 | 次数 | 证据 |', '|---|---|---|---|---|', ...findings.map(finding => `| \`${finding.path || '(仓库)'}\` | ${finding.rule} | ${finding.severity} | ${finding.count} | ${finding.evidence} |`)]
  const manifestSample = manifest.text.split('\n').filter(line => line !== '').slice(0, 3)
  appendReport(options.report, [
    '## 导出结果',
    '',
    `- 文件数：${written.length}`,
    `- 排除数：${excluded.length}`,
    `- keep 例外：${(policy.keep ?? []).length}`,
    `- 符号链接：${symlinkCount}（平台回退 ${symlinkFallbacks.length}）`,
    `- manifestSha256：\`${manifest.sha256}\``,
    `- manifest 文件：\`${manifestPath}\``,
    `- manifest schema：\`${MANIFEST_SCHEMA}\``,
    `- 公开标记：\`${PUBLIC_MARKER}\``,
    `- git 单提交：${gitInfo.status === 'committed' ? `\`${gitInfo.commit}\`` : `失败（${gitInfo.detail}）`}`,
    `- git 工作区：${gitInfo.status === 'committed' ? (gitInfo.clean ? 'clean' : '不干净（需复核）') : '未初始化'}`,
    `- 可执行位保留：${gitInfo.status === 'committed' ? (gitInfo.modePreserved ? '是' : '未验证（Windows 本地）') : '不适用'}`,
    '',
    '清单样例（前 3 行）：',
    '',
    '```text',
    ...manifestSample,
    '```',
    '',
    '## 排除清单',
    '',
    ...excludedRows,
    '',
    '## 保留例外（keep）',
    '',
    ...keepRows,
    '',
    '## 导出级发现',
    '',
    ...findingRows,
  ])

  console.log('export-public: 调用公开面自检 verify-public-export.mjs …')
  const verify = runVerify(git, options.out, options.report, manifestPath)
  if (verify.error !== undefined) {
    console.error(`export-public: 无法启动自检：${verify.error.message}`)
  }
  const publicLogDir = join(dirname(options.report ?? options.out), 'public-profile-logs')
  console.log('export-public: 在导出目录内运行公开门禁 profile …')
  const publicProfile = runPublicProfile(options.out, publicLogDir)
  const publicProfileLines = publicProfile.output.trim() === ''
    ? ['（无输出）']
    : publicProfile.output.trim().split('\n').slice(-120)
  const status = verify.status === 0 && publicProfile.status === 0 && exportFailureCount === 0 ? 'pass' : 'fail'
  appendReport(options.report, [
    '## 公开门禁 profile（导出树内）',
    '',
    '- 命令：`node product/release/ci-local.mjs gates --public`',
    `- 退出码：${publicProfile.status}`,
    `- 结果：${publicProfile.status === 0 ? 'PASS' : 'FAIL'}`,
    '',
    '```text',
    ...publicProfileLines,
    '```',
    '',
    '## 总体状态',
    '',
    '```json',
    JSON.stringify({
      source: 'reviewed public tree',
      outDir: options.out,
      fileCount: written.length,
      excludedCount: excluded.length,
      manifestSha256: manifest.sha256,
      manifestSchema: MANIFEST_SCHEMA,
      findings,
      verifyExitCode: verify.status,
      publicProfileExitCode: publicProfile.status,
      status,
    }, null, 2),
    '```',
    '',
    status === 'pass'
      ? '- status: PASS（导出、manifest、公开 profile 与公开面自检通过）'
      : '- status: FAIL（见导出级发现/公开面自检/公开 profile）',
  ])
  console.log(status === 'pass'
    ? `export-public: 结果 PASS（文件 ${written.length}，排除 ${excluded.length}，报告 ${options.report ?? '未要求'}）`
    : `export-public: 结果 FAIL（自检 ${verify.status}、公开 profile ${publicProfile.status}、导出级 fail ${exportFailureCount}；报告 ${options.report ?? '未要求'}）`)
  process.exitCode = status === 'pass' ? 0 : 1
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`export-public: 失败：${message}`)
  try {
    appendReport(context.report, [
      '## 导出失败',
      '',
      `- 错误：${message}`,
      '',
      '```json',
      JSON.stringify({ source: 'reviewed public tree', findings: [{ rule: 'export-error', severity: 'fail', evidence: message }], status: 'error' }, null, 2),
      '```',
    ])
  } catch {
    // 报告不可写时只保留控制台错误；不得让二次异常吞掉主错误。
  }
  process.exitCode = 1
})
