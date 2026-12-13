#!/usr/bin/env node
/**
 * 门禁十五：提交信息规范。
 *
 * 为什么需要：发布说明是从提交信息生成的（`product/release/changelog.mjs`）。
 * 提交信息不合规，CHANGELOG 就退化成无法分类的句子——这是"发布纪律"的最上游。
 *
 * 范围纪律：**不追溯历史**。起点由 `product/gates/commit-policy.json` 的
 * `enforceAfter` 指定；该提交之前的历史提交（含早期非 conventional 写法）一律
 * 跳过——它们已经推送，改写会破坏引用。上游基线的数万条提交更不在范围内。
 *
 * 两种用法：
 *   - 门禁：`node product/gates/verify-commits.mjs`
 *   - 提交时钩子：`node product/gates/verify-commits.mjs --message-file <文件>`
 *
 * 规则：`type(scope)!: subject`
 *   - type 属于 commit-policy.json 的白名单；
 *   - subject 非空、不以句号结尾、不超过 subjectMaxLength；
 *   - 合并提交（`Merge `）跳过主题检查；
 *   - 提交消息（含正文，不受合并豁免）不得携带本机绝对路径：消息随提交进入远端历史，
 *     而 verify-secrets 只扫文件内容（本机路径字面值 / Windows Users / mac 与 Linux
 *     用户目录；泛盘符正则会把 URL 协议的冒号也命中，不使用）。
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveGit } from './git.mjs'
import { checkMessagePaths } from './leak-patterns.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

const policy = JSON.parse(readFileSync(join(GATE_DIR, 'commit-policy.json'), 'utf8'))
const TYPES = new Set(policy.types ?? [])
const MAX_LENGTH = Number(policy.subjectMaxLength ?? 100)

const CONVENTIONAL = /^([a-z]+)(?:\(([^)\n]+)\))?(!)?: (.+)$/u


/**
 * 校验一条提交主题。
 * @param {string} subject 提交主题。
 * @returns {string[]} 违规说明（空数组表示合规）。
 */
function checkSubject(subject) {
  if (/^Merge /u.test(subject)) return []
  const problems = []
  const match = CONVENTIONAL.exec(subject)
  if (match === null) {
    problems.push(`不符合 "type(scope): subject" —— ${subject.slice(0, 80)}`)
    return problems
  }
  const [, type, , , text] = match
  if (!TYPES.has(type)) problems.push(`未知类型 "${type}"（允许：${[...TYPES].join(' / ')}）`)
  if (text.trim() === '') problems.push('缺少描述')
  if (text.length > MAX_LENGTH) problems.push(`描述过长（${String(text.length)} 字符，上限 ${String(MAX_LENGTH)}）`)
  if (/[。.]$/u.test(text.trim())) problems.push('描述不应以句号结尾')
  return problems
}

/** 提交时钩子模式：只校验本次提交的信息。 */
const { values } = parseArgs({ options: { 'message-file': { type: 'string' } } })
if (values['message-file'] !== undefined) {
  const raw = readFileSync(values['message-file'], 'utf8')
  const content = raw.split(/\r?\n/u).filter(line => !line.trimStart().startsWith('#')).join('\n')
  // 忽略注释行与空行，取第一行作为主题。
  const subject = content.split(/\r?\n/u).map(line => line.trim()).find(line => line !== '') ?? ''
  const problems = [...checkSubject(subject), ...checkMessagePaths(content)]
  if (problems.length > 0) {
    console.error('verify-commits: 提交信息不合规')
    for (const problem of problems) console.error(`  ${problem}`)
    console.error('  格式：type(scope): subject —— 例：fix(update): 同版本禁止不同字节覆盖')
    process.exit(1)
  }
  console.log('verify-commits: 提交信息通过（钩子模式）')
  process.exit(0)
}

const git = resolveGit()
if (git === undefined) {
  console.error('verify-commits: 找不到 git（设置 GIT_EXE 或把 git 加入 PATH）')
  process.exit(1)
}

const start = policy.enforceAfter
if (typeof start !== 'string' || start.length < 7) {
  console.error('verify-commits: commit-policy.json 缺少有效的 enforceAfter')
  process.exit(1)
}
const range = `${start}..HEAD`
// --first-parent 排除同步 merge 引入的上游提交历史：上游用 "im"/"vendor" 等非规范类型，
// 它们属于上游仓库的既有历史，不属于本产品的提交规范范围（规则只约束我方第一父链）。
const log = spawnSync(git, ['log', '--first-parent', range, '--pretty=format:%h%x09%s'], {
  cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
})
if (log.status !== 0) {
  console.error(`verify-commits: 无法读取 ${range}（enforceAfter 提交是否存在于本仓库？）`)
  process.exit(1)
}

const failures = []
let checked = 0
for (const line of (log.stdout ?? '').split('\n')) {
  if (line.trim() === '') continue
  const [sha, subject = ''] = line.split('\t')
  checked += 1
  if (!/^Merge /u.test(subject)) {
    for (const problem of checkSubject(subject)) failures.push(`${sha} ${problem}`)
  }
}

// 消息路径扫描：含正文；--first-parent 同样只扫我方第一父链（上游历史 body 不适用本产品规则）。
// 记录以 \x1e 结尾、sha 与正文用首个 \t 分隔（正文可能含 \t，只切第一处）。
const bodies = spawnSync(git, ['log', '--first-parent', range, '--pretty=format:%h%x09%B%x1e'], {
  cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
})
if (bodies.status !== 0) {
  console.error(`verify-commits: 无法读取 ${range} 的提交消息正文`)
  process.exit(1)
}
for (const record of (bodies.stdout ?? '').split('\x1e')) {
  const trimmed = record.trim()
  if (trimmed === '') continue
  const separator = trimmed.indexOf('\t')
  const sha = separator === -1 ? trimmed.slice(0, 12) : trimmed.slice(0, separator)
  const message = separator === -1 ? '' : trimmed.slice(separator + 1)
  for (const problem of checkMessagePaths(message)) failures.push(`${sha} ${problem}`)
}

if (failures.length > 0) {
  console.error(`verify-commits: ${String(failures.length)} 条提交不合规（范围 ${range}）`)
  for (const failure of failures) console.error(`  ${failure}`)
  console.error('  处理：`git commit --amend` 改写后重推。规范不追溯 enforceAfter 之前的历史。')
  process.exit(1)
}

console.log(`verify-commits: 通过（${String(checked)} 条提交，范围 ${range}）`)
