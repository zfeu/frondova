#!/usr/bin/env node
/**
 * 门禁一：改动白名单校验。
 *
 * 与上游基线 tag 逐文件比对，任何落在 `product/gates/allowlist.json` 之外的
 * 新增、修改或删除都视为越界，直接失败。这样上游升级时被误改的核心文件会
 * 在合并前暴露，而不是在下次 merge 时才炸。
 *
 * 清单条目为 `{ path, reason, upstreamStatus, owner, reviewBy }`（2026-11-24 起）：
 * path 以 `/` 结尾表示前缀目录，reason 记录偏离原因，upstreamStatus 取
 * `inappropriate`（自有产品层/品牌，不应上游化）或 `pending`（规避上游问题，
 * 上游修复后可撤）；owner 是豁免责任人，reviewBy 是复核到期日（YYYY-MM-DD），
 * 到期未复核即失败——豁免不允许永久静默存在。
 * 默认严格：任何缺少 reason / upstreamStatus / owner / reviewBy 的条目都失败；
 * `--allow-legacy-entries` 仅为迁移旧字符串格式保留豁免（会打印警告）。
 *
 * 用法：node product/gates/verify-allowlist.mjs [--baseline <tag>] [--allow-legacy-entries]
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

import { resolveGit } from './git.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

const GIT = resolveGit()
if (GIT === undefined) {
  console.error('verify-allowlist: 找不到 git。请安装 Git、设置 GIT_EXE，或把 git 加入 PATH。')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(join(GATE_DIR, 'allowlist.json'), 'utf8'))
const allowLegacyEntries = process.argv.includes('--allow-legacy-entries')
const UPSTREAM_STATUSES = new Set(['inappropriate', 'pending'])
/**
 * 允许的偏离类别。任何不符合这四类的偏离都不是"产品需要"，而是"想改上游"。
 *   debrand  去化（产品要求）
 *   defect   上游缺陷 / 安全缺口，不修就坏
 *   build    构建期行为（插件够不到：打包、安装器、更新元数据）
 *   product  产品层必须（如产品包只读保护）
 */
const CATEGORIES = new Set(['debrand', 'defect', 'build', 'product'])
const WAIVER_DATE = /^\d{4}-\d{2}-\d{2}$/
const TODAY = process.env.FRONDOVA_TODAY ?? new Date().toISOString().slice(0, 10)

/**
 * 校验复核日期：必须是真实存在的 YYYY-MM-DD（拒绝 2027-02-30 这类非法日期）。
 * @param value - 条目里的 reviewBy。
 * @returns 是否合法。
 */
function validWaiverDate(value) {
  if (typeof value !== 'string' || !WAIVER_DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

/**
 * 读取命令行覆盖的基线 ref。
 *
 * 默认基线从唯一版本源 `product/version.json` 的 upstream.tag 自动跟随——上游同步
 * 只需推进该文件，本门禁即随新基线复核；allowlist.json 的 baseline 字段保留作
 * 人工对照记录，不再是运行时来源。
 * @returns 基线 ref；未指定时用唯一版本源的上游 tag。
 */
function resolveBaseline() {
  const flag = process.argv.indexOf('--baseline')
  if (flag !== -1 && process.argv[flag + 1] !== undefined) return process.argv[flag + 1]
  try {
    const versionRecord = JSON.parse(readFileSync(join(GATE_DIR, '..', 'version.json'), 'utf8'))
    if (typeof versionRecord?.upstream?.tag === 'string' && versionRecord.upstream.tag !== '') {
      return versionRecord.upstream.tag
    }
  } catch {
    // 唯一版本源不可读时回退到清单字段，让门禁给出可诊断的失败而非崩溃。
  }
  return manifest.baseline
}

/**
 * 运行一条 git 命令并返回按行拆分的结果。
 * @param args - git 参数列表。
 * @returns 非空行。
 */
function git(args) {
  // core.quotepath=false：非 ASCII 路径按原文输出，避免 \uXXXX 转义导致白名单匹配失败。
  return execFileSync(GIT, ['-c', 'core.quotepath=false', ...args], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').map(line => line.trim()).filter(line => line.length > 0)
}

/**
 * 校验清单条目结构；返回错误描述，合法时返回 undefined。
 * @param entry - 清单原始条目。
 * @returns 结构错误文本。
 */
function entryProblem(entry) {
  if (typeof entry === 'string') {
    return allowLegacyEntries ? undefined : '字符串条目缺 reason/upstreamStatus'
  }
  if (typeof entry !== 'object' || entry === null) return '条目必须是字符串或对象'
  if (typeof entry.path !== 'string' || entry.path === '') return '缺 path'
  if (typeof entry.reason !== 'string' || entry.reason === '') return '缺 reason'
  if (!UPSTREAM_STATUSES.has(entry.upstreamStatus)) return `upstreamStatus 必须是 ${[...UPSTREAM_STATUSES].join('/')}`
  if (typeof entry.owner !== 'string' || entry.owner.trim() === '') return '缺 owner（豁免责任人）'
  if (!validWaiverDate(entry.reviewBy)) return 'reviewBy 必须是真实存在的 YYYY-MM-DD 日期'
  // 偏离只允许四类理由：去化 / 缺陷修复 / 构建期 / 产品层必须。
  // 这样"只做去化和产品层、少碰上游"不是口号，而是每次门禁都在验的事实。
  if (!CATEGORIES.has(entry.category)) return `category 必须是 ${[...CATEGORIES].join('/')}`
  if (typeof entry.removalCondition !== 'string' || entry.removalCondition.trim() === '') {
    return '缺 removalCondition（上游满足什么条件后可以删除本改动）'
  }
  // 安全补丁是独立通道：必须显式声明，且理由/移除条件不能自指，必须指向上游的
  // 具体能力或版本——否则"什么时候能删"就永远无法判断。
  if (entry.securityPatch !== undefined && typeof entry.securityPatch !== 'boolean') {
    return 'securityPatch 必须是布尔值'
  }
  if (entry.securityPatch === true) {
    if (!/上游/u.test(entry.removalCondition)) {
      return 'securityPatch 的 removalCondition 必须写明上游满足什么条件（含「上游」字样）'
    }
    if (/一并删除|随.*补丁/u.test(entry.removalCondition)) {
      return 'securityPatch 的 removalCondition 不得自指（不能写"随补丁一并删除"）'
    }
  }
  return undefined
}

/**
 * 判断一个仓库相对路径是否被白名单覆盖。
 * @param path - 仓库相对路径，使用 `/` 分隔。
 * @returns 是否允许改动。
 */
function allowed(path) {
  for (const entry of manifest.allow) {
    const pattern = typeof entry === 'string' ? entry : entry.path
    if (pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern) return true
  }
  return false
}

const problems = []
const seenPaths = new Map()
for (const [index, entry] of manifest.allow.entries()) {
  const problem = entryProblem(entry)
  if (problem !== undefined) problems.push(`条目 #${String(index)}：${problem}`)
  const path = typeof entry === 'string' ? entry : entry?.path
  if (typeof path === 'string' && path !== '') {
    if (seenPaths.has(path)) problems.push(`条目 #${String(index)}：path 重复（${path}，首次 #${String(seenPaths.get(path))}）`)
    else seenPaths.set(path, index)
  }
}
if (problems.length > 0) {
  console.error(`verify-allowlist: 清单结构非法（${String(problems.length)} 处）`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}

// 豁免到期不是警告而是失败：到期未复核的偏离会永远留在台账里，最终没人知道
// 它为什么还在。今天由 FRONDOVA_TODAY 覆盖，便于测试与可复现审计。
const expired = manifest.allow.filter(entry => typeof entry === 'object' && entry !== null && entry.reviewBy < TODAY)
if (expired.length > 0) {
  console.error(`verify-allowlist: ${String(expired.length)} 条豁免已到期（今天 ${TODAY}）`)
  for (const entry of expired.slice(0, 20)) console.error(`  已到期: ${entry.path}（owner ${entry.owner}，reviewBy ${entry.reviewBy}）`)
  if (expired.length > 20) console.error(`  … 其余 ${String(expired.length - 20)} 条省略`)
  console.error('  处理方式：重新复核后更新 reviewBy；不再需要则删除条目并还原上游实现。')
  process.exit(1)
}

const legacy = manifest.allow.filter(entry => typeof entry === 'string').length
if (legacy > 0) {
  console.warn(`verify-allowlist: 警告——仍有 ${String(legacy)} 条旧字符串条目，建议迁移为 {path, reason, upstreamStatus}`)
}

const baseline = resolveBaseline()
// `git diff <baseline>` 已同时覆盖暂存区与工作区；单独再取 `--cached` 会把
// 「已暂存但与基线一致」的还原动作误报为越界（2026-11-23 实测：把幻影偏离
// 还原成基线的文件被当成本次改动）。只补未跟踪文件即可。
// --no-renames 把改名拆成「删除旧路径 + 新增新路径」：`git diff --name-only`
// 默认对改名只列出新路径，旧路径的删除会绕过白名单（2026-11-26 审计实测）。
const tracked = git(['diff', '--name-only', '--no-renames', baseline, '--'])
const untracked = git(['ls-files', '--others', '--exclude-standard'])
const deleted = git(['diff', '--name-only', '--no-renames', '--diff-filter=D', baseline, '--'])
const changed = [...new Set([...tracked, ...untracked])]
// 删除同时出现在 tracked 与 deleted 里；只按删除报一次，不重复报账。
const deletedSet = new Set(deleted)

const violations = changed.filter(path => !allowed(path) && !deletedSet.has(path))
const deletedOutside = deleted.filter(path => !allowed(path))

if (violations.length > 0 || deletedOutside.length > 0) {
  console.error(`verify-allowlist: ${String(violations.length + deletedOutside.length)} 处越界改动（基线 ${baseline}）`)
  for (const path of violations) console.error(`  越界改动: ${path}`)
  for (const path of deletedOutside) console.error(`  越界删除: ${path}`)
  process.exit(1)
}

/**
 * 台账只增不减会让豁免永远留着、没人知道它为什么还在。
 * 一个条目若在基线上已无差异（上游合入了同样改动，或我们已还原），它就是陈旧条目：
 * 不阻塞，但必须打印，让维护者按 removalCondition 删除。
 * @returns 陈旧条目路径。
 */
function staleEntries() {
  const changedSet = new Set(changed)
  return manifest.allow
    .map(entry => (typeof entry === 'string' ? entry : entry?.path))
    .filter(path => typeof path === 'string' && path !== '')
    .filter(path => (path.endsWith('/')
      ? ![...changedSet].some(candidate => candidate.startsWith(path))
      : !changedSet.has(path)))
}

const stale = staleEntries()
if (stale.length > 0) {
  console.warn(`verify-allowlist: ${String(stale.length)} 条陈旧豁免（基线上已无差异，可按 removalCondition 删除）：`)
  for (const path of stale.slice(0, 20)) console.warn(`  陈旧: ${path}`)
  if (stale.length > 20) console.warn(`  … 其余 ${String(stale.length - 20)} 条省略`)
}

const entryNote = legacy === 0 ? '；清单条目全部带理由/责任人/复核日期' : `；含 ${String(legacy)} 条旧格式条目`
const reviewDates = manifest.allow
  .filter(entry => typeof entry === 'object' && entry !== null && typeof entry.reviewBy === 'string')
  .map(entry => entry.reviewBy)
  .sort()
const nextReview = reviewDates.length > 0 ? `，最近复核 ${reviewDates[0]}` : ''
// 分类计数直接进结论：让"只做去化与产品层"每次都有数字可看。
const categoryCounts = [...CATEGORIES]
  .map(key => `${key} ${String(manifest.allow.filter(entry => typeof entry === 'object' && entry?.category === key).length)}`)
  .join(' / ')
console.log(`verify-allowlist: 通过（基线 ${baseline}，改动 ${String(changed.length)} 处，全部在 ${String(manifest.allow.length)} 条白名单内${nextReview}${entryNote}）`)
console.log(`  偏离分类：${categoryCounts}`)
const securityCount = manifest.allow.filter(entry => typeof entry === 'object' && entry !== null && entry.securityPatch === true).length
console.log(`  安全补丁（另计）：${String(securityCount)} 条`)
