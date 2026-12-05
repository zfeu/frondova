#!/usr/bin/env node
/**
 * 从提交历史生成一份发布说明，并可追加到仓库根的 `CHANGELOG.md`。
 *
 * 为什么需要：发布说明是"这一版改了什么"的唯一面向人的记录。之前 GitHub Release
 * 只有一行"unsigned preview"模板、CNB body 只有"自动发布"，等于没有变更内容。
 *
 * 数据来源是本仓库的 conventional commits（`type(scope): subject`），按类型分组。
 * 上一版本取最近的 `v*` tag；没有 tag 时用全部历史。
 *
 * 用法：
 *   node product/release/changelog.mjs --version 0.1.43 --out notes.md [--changelog CHANGELOG.md]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveGit } from '../gates/git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
// 本机 git 常不在 PATH（MinGit 安装），统一走解析器，否则静默拿不到提交。
const GIT = resolveGit()

/**
 * 分组顺序与中文标题：**只收面向用户的变更类型**。
 * 基础设施提交（chore/ci/build/docs/test/style）与任何未识别类型一律不进发布说明——
 * 版本号推进、账号/远端/工具链运维、内部重构等与产品用户无关，混进来是噪音。
 * （0.1.52 实发教训：GitHub 账号改名这类运维提交混进了更新日志。）
 */
const GROUPS = [
  { key: 'feat', title: '新增' },
  { key: 'fix', title: '修复' },
  { key: 'perf', title: '性能' },
]

/**
 * 运行 git 并返回标准输出。
 * @param {string[]} args git 参数。
 * @returns {string} 去尾空白的输出；失败返回空串。
 */
function git(args) {
  if (GIT === undefined) {
    console.error('changelog: 找不到 git（设置 GIT_EXE 或把 git 加入 PATH）')
    process.exit(1)
  }
  const result = spawnSync(GIT, args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (result.status !== 0) return ''
  return (result.stdout ?? '').trim()
}

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    out: { type: 'string' },
    changelog: { type: 'string' },
  },
})

if (values.version === undefined || values.out === undefined) {
  console.error('用法: node product/release/changelog.mjs --version <版本> --out <文件> [--changelog <CHANGELOG.md>]')
  process.exit(1)
}

const version = values.version
const tag = `v${version}`

// 上一版本：当前版本 tag 之前最近的一个 v* tag（按版本序），没有就取全部历史。
const tags = git(['tag', '--list', 'v*', '--sort=-v:refname']).split('\n').filter(Boolean)
const previous = tags.find(name => name !== tag && compare(name.slice(1), version) < 0)
const range = previous === undefined ? '' : `${previous}..HEAD`
const logArgs = ['log', ...(range === '' ? [] : [range]), '--pretty=format:%s%x09%h%x09%b%x1e', '--no-merges']
// 没有对比 tag 时不去读整个历史：本仓库含上万条上游提交，罗列它们毫无意义。
const records = previous === undefined
  ? []
  : git(logArgs).split('\x1e').map(item => item.trim()).filter(Boolean)

/**
 * 解析 revert 记录，得到"被撤回的提交"集合。
 *
 * 支持 `git revert` 生成的 `This reverts commit <sha>` 与手写的 `Reverts: <sha>`。
 * 没有标记的手写 revert 无法自动关联，生成器会单独告警，提醒人工复核。
 * @param {string[]} items 原始提交记录。
 * @returns {{ reverted: Set<string>, reverts: string[] }} 被撤回的短 SHA 与全部 revert 主题。
 */
function collectReverts(items) {
  const reverted = new Set()
  const reverts = []
  for (const item of items) {
    const [subject, , body = ''] = item.split('\t')
    if (!/^revert\b/iu.test(subject)) continue
    reverts.push(subject)
    for (const match of body.matchAll(/(?:This reverts commit|Reverts:)\s+([0-9a-f]{7,40})/giu)) {
      reverted.add(match[1].slice(0, 7))
    }
  }
  return { reverted, reverts }
}

const { reverted, reverts } = collectReverts(records)

/**
 * 比较两个点分版本号。
 * @param {string} a 版本。
 * @param {string} b 版本。
 * @returns {number} 负数表示 a<b。
 */
function compare(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if ((pa[index] ?? 0) !== (pb[index] ?? 0)) return (pa[index] ?? 0) - (pb[index] ?? 0)
  }
  return 0
}

const buckets = new Map(GROUPS.map(group => [group.key, []]))
for (const item of records) {
  const [subject, sha] = item.split('\t')
  if (reverted.has(sha)) continue
  if (/^revert\b/iu.test(subject)) continue
  const match = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/u.exec(subject)
  // 只保留面向用户的类型；基础设施/未识别提交直接丢弃，不进发布说明。
  if (match === null) continue
  const [, type, scope, text] = match
  if (!buckets.has(type)) continue
  const entry = scope === undefined ? text : `**${scope}**：${text}`
  buckets.get(type).push(entry)
}

// 手写 revert（消息里没有 Reverts: <sha>）无法自动抵消被撤回的条目，必须让人复核。
if (reverts.length > 0) {
  const linked = reverts.length - reverts.filter(subject => !records.some(item => {
    const [itemSubject, , body = ''] = item.split('\t')
    return itemSubject === subject && /(?:This reverts commit|Reverts:)\s+[0-9a-f]{7,40}/iu.test(body)
  })).length
  if (linked < reverts.length) {
    console.error('changelog: 警告——存在未标注 Reverts: <sha> 的 revert，被撤回的条目可能仍出现在变更列表里：')
    for (const subject of reverts) console.error(`  ${subject}`)
    console.error('  处理：回滚请用 `git revert <sha>`（自动记录），或在提交正文写 `Reverts: <sha>`。')
  }
}

const date = new Date().toISOString().slice(0, 10)
const sections = [`## ${version}（${date}）`, '']
if (previous !== undefined) sections.push(`对比基数：\`${previous}\` → \`${tag}\``, '')
if (previous === undefined) {
  // 没有可用的上一版本 tag 时，不去罗列整个历史（本仓库含上万条上游提交），
  // 只如实说明：这一版没有可自动计算的变更区间。
  sections.push('早期版本：本文件自记录起点之后完整维护；此版之前没有可计算的对比 tag，',
    '变更线索见 `CHANGELOG.md` 与 `git log`。', '')
}
let emitted = 0
for (const group of GROUPS) {
  const entries = buckets.get(group.key)
  if (entries.length === 0) continue
  sections.push(`### ${group.title}`, '')
  for (const entry of entries) sections.push(`- ${entry}`)
  sections.push('')
  emitted += entries.length
}
if (emitted === 0 && previous !== undefined) {
  sections.push('（本版无提交级变更记录：仅版本号推进。）', '')
}

const body = sections.join('\n')
const outPath = resolve(values.out)
writeFileSync(outPath, body, 'utf8')
console.log(`changelog: 已生成 ${outPath}（${emitted} 条，基数 ${previous ?? '全历史'}）`)

if (values.changelog !== undefined) {
  const changelogPath = resolve(values.changelog)
  const header = '# 变更日志\n\n本文件由 `product/release/changelog.mjs` 在发布时自动维护：每个版本一节，\n按提交类型分组。版本号规则见 `VERSIONING.md`。\n\n'
  const existing = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : header
  // 幂等：按行切节移除同名版本节；preamble 归一为固定头，避免行级正则误删标题后
  // 留下无头段落（0.1.45 实际发生：重跑一次只删掉 `## 版本（日期）` 行）。
  const target = new RegExp(`^## ${version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}（`, 'u')
  const kept = []
  let skipping = false
  for (const line of existing.split('\n')) {
    if (line.startsWith('## ')) skipping = target.test(line)
    if (!skipping) kept.push(line)
  }
  const withoutOld = kept.join('\n')
  const sectionStart = withoutOld.search(/^## /mu)
  const tail = sectionStart === -1 ? '' : withoutOld.slice(sectionStart)
  const next = `${header}${body}\n${tail}`
  writeFileSync(changelogPath, next.replace(/\n{3,}/gu, '\n\n').replace(/\n+$/u, '\n'), 'utf8')
  console.log(`changelog: 已写入 ${changelogPath}`)
}
