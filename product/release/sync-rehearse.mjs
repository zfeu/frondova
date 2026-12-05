#!/usr/bin/env node
/**
 * 上游同步预演：在临时 worktree 对候选上游 ref 做 dry-run merge，把「真合并时
 * 才会爆」的冲突提前变成可复查的报告（对应大厂 downstream 的 vendor-drop 预演）。
 *
 * 报告四类风险：
 *   1. 文本冲突（git 无法自动合并的文件）；
 *   2. 语义风险面（上游改动的文件 ∩ 我方偏离清单——自动合并可能静默改写我方语义）；
 *   3. 钉死失守（pins.json：自动合并把供应链修复版覆盖回上游旧版）；
 *   4. 偏离被覆写（我方偏离文件在合并结果里与上游候选完全相同 = 偏离丢失或被同款修复取代）。
 *
 * 主仓库零改动：全部操作在 os.tmpdir() 下的独立 worktree 完成，结束即回收
 * （--keep 保留现场供人工检查）。
 *
 * 用法：node product/release/sync-rehearse.mjs [--ref <ref>] [--baseline <ref>] [--keep]
 *   默认 --ref upstream/master；--baseline 默认取 product/version.json 的 upstream.commit。
 *   退出码：0=预演干净；2=预演发现问题（报告已输出）；1=运行错误（网络/git 不可用等）。
 *   环境变量：GIT_EXE 可指定 git 可执行文件；未设置时自动解析 PATH 与 MinGit 常见位置。
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from '../gates/git.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const GIT = process.env.GIT_EXE?.trim() || resolveGit() || 'git'

/**
 * 读取命令行参数值。
 * @param flag - 参数名（含 -- 前缀）。
 * @returns 参数值，未提供时为 undefined。
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}

/**
 * 运行一条 git 命令；失败时抛出带 stderr 的错误。
 * @param args - git 参数列表。
 * @param options - cwd 与是否允许失败。
 * @returns stdout（失败且 allowed 时含退出码的非零结果由调用方处理）。
 */
function git(args, options = {}) {
  return execFileSync(GIT, args, {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/**
 * 运行 git 并返回 { ok, stdout, stderr }，不抛错。
 * @param args - git 参数列表。
 * @param cwd - 工作目录。
 * @returns 运行结果。
 */
function tryGit(args, cwd = REPO_ROOT) {
  try {
    return { ok: true, stdout: git(args, { cwd }), stderr: '' }
  } catch (error) {
    return { ok: false, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 按行拆分非空输出。
 * @param text - 原始输出。
 * @returns 非空行数组。
 */
function lines(text) {
  return text.split('\n').map(line => line.trim()).filter(line => line.length > 0)
}

/**
 * 归一化换行，避免 autocrlf 造成的内容比较假阳性。
 * @param text - 文件内容。
 * @returns LF 归一化后的文本。
 */
function normalized(text) {
  return text.replaceAll('\r\n', '\n')
}

/**
 * 判断仓库相对路径是否被白名单条目覆盖（条目以 / 结尾为前缀）。
 * @param entries - allowlist 条目（新对象或旧字符串）。
 * @param path - 仓库相对路径。
 * @returns 是否覆盖。
 */
function covered(entries, path) {
  return entries.some((entry) => {
    const pattern = typeof entry === 'string' ? entry : entry.path
    return pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern
  })
}

/**
 * 逐层读取 JSON 键路径。
 * @param value - 当前层值。
 * @param path - 剩余键路径。
 * @returns 命中的值，缺失时为 undefined。
 */
function walk(value, path) {
  let current = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

/**
 * 检查一条钉死在指定目录下是否仍成立。
 * @param pin - pins.json 条目。
 * @param root - 检查根目录（预演 worktree）。
 * @returns 失守描述；成立时返回 undefined。
 */
function pinFailure(pin, root) {
  let content
  try {
    content = readFileSync(join(root, pin.file), 'utf8')
  } catch (error) {
    return `${pin.file}: 不可读（${error instanceof Error ? error.message : String(error)}）`
  }
  if (Array.isArray(pin.path)) {
    let parsed
    try {
      parsed = JSON.parse(content)
    } catch (error) {
      return `${pin.file}: JSON 解析失败（${error instanceof Error ? error.message : String(error)}）`
    }
    const actual = walk(parsed, pin.path)
    return String(actual) === pin.expect ? undefined : `${pin.file} ${pin.path.join('.')}: 期望 ${pin.expect}，实际 ${String(actual)}`
  }
  if (typeof pin.pattern === 'string') {
    return new RegExp(pin.pattern, 'm').test(content) ? undefined : `${pin.file}: 未匹配 ${pin.pattern}`
  }
  return `${pin.file}: 条目既无 path 也无 pattern`
}

const versionRecord = JSON.parse(readFileSync(join(SCRIPT_DIR, '..', 'version.json'), 'utf8'))
const baseline = flagValue('--baseline') ?? versionRecord.upstream?.commit ?? versionRecord.upstream?.tag
const candidate = flagValue('--ref') ?? 'upstream/master'
const keep = process.argv.includes('--keep')

if (typeof baseline !== 'string' || baseline === '') {
  console.error('sync-rehearse: product/version.json 缺少 upstream.commit/tag，且未提供 --baseline')
  process.exit(1)
}

if (!tryGit(['--version']).ok) {
  console.error(`sync-rehearse: 无法执行 git（${GIT}）。本机 git 不在 PATH 时设置 GIT_EXE（指向 git.exe 全路径），或将 MinGit 的 cmd 目录加入 PATH。`)
  process.exit(1)
}

if (!tryGit(['rev-parse', '--verify', `${baseline}^{commit}`]).ok) {
  console.error(`sync-rehearse: 基线 ${baseline} 不在本地仓库，请先 git fetch upstream 基线 tag`)
  process.exit(1)
}

// 候选 ref 缺失时按 blobless 方式抓取：只取提交与树，按需拉 blob，仓库体积不膨胀。
if (!tryGit(['rev-parse', '--verify', `${candidate}^{commit}`]).ok) {
  const branch = candidate.startsWith('upstream/') ? candidate.slice('upstream/'.length) : undefined
  // 本地路径 remote（CI 的裸镜像缓存）不支持 --filter；远程才用 blobless。
  const upstreamUrl = tryGit(['remote', 'get-url', 'upstream']).stdout.trim()
  const localRemote = !upstreamUrl.includes('://') || upstreamUrl.startsWith('file:')
  const filter = localRemote ? [] : ['--filter=blob:none']
  console.log(`sync-rehearse: 本地无 ${candidate}，从 ${upstreamUrl || 'upstream'} 抓取（${localRemote ? '本地镜像，完整对象' : '远程，blobless'}）…`)
  const fetched = branch === undefined
    ? tryGit(['fetch', ...filter, 'upstream'])
    : tryGit(['fetch', ...filter, 'upstream', branch])
  if (!fetched.ok) {
    console.error(`sync-rehearse: fetch 失败——${fetched.stderr}`)
    process.exit(1)
  }
}
if (!tryGit(['rev-parse', '--verify', `${candidate}^{commit}`]).ok) {
  console.error(`sync-rehearse: 抓取后仍无法解析候选 ref ${candidate}`)
  process.exit(1)
}

// blobless 部分克隆在预演 merge 时会按需取 blob，GitHub 拒绝任意 oid（not our ref）。
// 明确退出并给出全量化命令，避免留下含混的工具错误。
if (tryGit(['config', '--get', 'remote.upstream.promisor']).stdout.trim() === 'true') {
  console.error('sync-rehearse: 本仓库的 upstream 是 blobless 部分克隆（remote.upstream.promisor=true），预演 merge 需要完整对象。')
  console.error('  GitHub 端已由 frondova-upstream-sync 全自动同步覆盖；本地要跑请先全量化：')
  console.error('    git config --unset remote.upstream.promisor')
  console.error('    git config --unset remote.upstream.partialclonefilter')
  console.error('    git fetch upstream master')
  process.exit(1)
}

const mergeBase = git(['merge-base', baseline, candidate]).trim()
const upstreamDelta = lines(git(['diff', '--name-only', `${mergeBase}..${candidate}`, '--']))
const deviated = lines(git(['diff', '--name-only', baseline, '--']))
const allowlist = JSON.parse(readFileSync(join(SCRIPT_DIR, '..', 'gates', 'allowlist.json'), 'utf8')).allow
const registeredDeviations = deviated.filter(path => covered(allowlist, path))
const riskSurface = upstreamDelta.filter(path => covered(allowlist, path))

const worktree = mkdtempSync(join(tmpdir(), 'frondova-sync-rehearse-'))
let problems = 0
let toolError = false
let conflicts = []
let pinFailures = []
let conflictedPins = []
let overwritten = []

try {
  git(['worktree', 'add', '--detach', worktree, 'HEAD'])
  // CI runner 默认没有 git 身份；merge 需要提交者信息，显式传入避免 empty ident 失败。
  const merge = tryGit(['-c', 'user.name=frondova-ci', '-c', 'user.email=ci@frondova.invalid', 'merge', '--no-commit', '--no-ff', candidate], worktree)
  const unmerged = tryGit(['diff', '--name-only', '--diff-filter=U'], worktree)
  conflicts = unmerged.ok ? lines(unmerged.stdout) : []
  if (!merge.ok && conflicts.length === 0) {
    throw new Error(`预演 merge 失败且无冲突清单：${merge.stderr.trim()}`)
  }

  const conflictSet = new Set(conflicts)
  const pins = JSON.parse(readFileSync(join(SCRIPT_DIR, '..', 'gates', 'pins.json'), 'utf8')).pins
  for (const pin of pins) {
    // 冲突文件在解决前可能含冲突标记（JSON 会解析失败），钉死复核推迟到解决后由 verify-pins 做。
    if (conflictSet.has(pin.file)) {
      conflictedPins.push(pin.file)
      continue
    }
    const failure = pinFailure(pin, worktree)
    if (failure !== undefined) pinFailures.push(`${failure}——${pin.reason}`)
  }
  for (const path of registeredDeviations) {
    if (conflictSet.has(path)) continue
    if (!upstreamDelta.includes(path)) continue
    const upstream = tryGit(['show', `${candidate}:${path}`], worktree)
    if (!upstream.ok) continue
    let local
    try {
      local = readFileSync(join(worktree, path), 'utf8')
    } catch {
      continue
    }
    if (normalized(local) === normalized(upstream.stdout)) overwritten.push(path)
  }
} catch (error) {
  toolError = true
  console.error(`sync-rehearse: 工具错误（退出码 1）——${error instanceof Error ? error.message : String(error)}`)
  console.error('  常见原因：上游镜像缓存损坏/不完整、对象被 force-push 覆盖；可删除 upstream.git 缓存后重跑。')
  process.exitCode = 1
} finally {
  if (keep) {
    console.log(`\nsync-rehearse: 现场保留在 ${worktree}（检查完请手动 git worktree remove --force）`)
  } else {
    tryGit(['merge', '--abort'], worktree)
    tryGit(['worktree', 'remove', '--force', worktree])
    rmSync(worktree, { recursive: true, force: true })
  }
}

if (toolError) process.exit(1)

console.log(`sync-rehearse: 基线 ${baseline.slice(0, 12)} → 候选 ${candidate}`)
console.log(`  上游增量文件：${String(upstreamDelta.length)}；我方登记偏离：${String(registeredDeviations.length)}`)
if (conflicts.length > 0) {
  problems += 1
  console.log(`\n  ✗ 文本冲突 ${String(conflicts.length)} 个（需要人工解决）：`)
  for (const path of conflicts) console.log(`      ${path}`)
}
if (pinFailures.length > 0) {
  problems += 1
  console.log(`\n  ✗ 钉死失守 ${String(pinFailures.length)} 条（自动合并会把修复版覆盖回旧版）：`)
  for (const failure of pinFailures) console.log(`      ${failure}`)
}
if (overwritten.length > 0) {
  problems += 1
  console.log(`\n  ✗ 偏离被覆写 ${String(overwritten.length)} 个（合并结果与上游候选相同；若上游已做同款修复可接受并撤登记）：`)
  for (const path of overwritten) console.log(`      ${path}`)
}
if (conflictedPins.length > 0) {
  console.log(`\n  ! ${String(new Set(conflictedPins).size)} 条钉死位于冲突文件中（合并解决后由 verify-pins 复核）：`)
  for (const file of [...new Set(conflictedPins)]) console.log(`      ${file}`)
}

if (riskSurface.length > 0) {
  console.log(`\n  ! 语义风险面 ${String(riskSurface.length)} 个（上游改动 ∩ 我方偏离，自动合并后需语义复核）：`)
  for (const path of riskSurface.slice(0, 80)) console.log(`      ${path}`)
  if (riskSurface.length > 80) console.log(`      … 其余 ${String(riskSurface.length - 80)} 个见报告上限`)
}

if (problems > 0) {
  console.log('\nsync-rehearse: 预演发现问题（退出码 2）——先解决/评估，再执行真实合并')
  process.exit(2)
}
console.log('\nsync-rehearse: 预演干净——无文本冲突、无钉死失守、无偏离覆写')
process.exit(0)
