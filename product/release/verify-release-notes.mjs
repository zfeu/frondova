#!/usr/bin/env node
/**
 * 发布正文门禁：确认 CHANGELOG 的某个版本小节可以对外发布。
 *
 * 为什么需要：发布正文是用户唯一读到的"这版改了什么"。生成器只能给出提交级初稿
 * （英文提交标题），真正的正文必须经人工改写；但"改写"如果没有约束，就可能漏掉
 * 变更、把内部 PR 标题带出去、或整段照抄英文。本门禁把这三件事变成可执行断言。
 *
 * 检查项（任一失败即阻塞发布）：
 *   1. 该版本小节存在；
 *   2. 不含 `(#123)` 这类 PR 编号——那是内部协作标识，不属于用户可见正文；
 *   3. 不含任何一条提交标题的原文——证明正文经过改写而不是照抄；
 *   4. 该区间内每个面向用户的提交类型（feat/fix/perf）的 scope 都出现在正文里——
 *      防止改写时漏掉整块变更；
 *   5. 含「已知边界」小节——让用户知道这版没覆盖什么。
 *
 * 用法：
 *   node product/release/verify-release-notes.mjs --version 0.1.87 --changelog CHANGELOG.md
 *
 * 退出码：0 通过；1 阻塞。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveGit } from '../gates/git.mjs'
import { internalLedgerHits } from './outward-text.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const GIT = resolveGit()

/** 面向用户的提交类型；与 changelog.mjs 的 GROUPS 保持一致。 */
const USER_FACING = new Set(['feat', 'fix', 'perf'])

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    changelog: { type: 'string' },
    scopes: { type: 'string' },
  },
})

if (values.version === undefined) {
  console.error('用法: node product/release/verify-release-notes.mjs --version <版本> [--changelog CHANGELOG.md] [--scopes a,b,c]')
  process.exit(1)
}
const version = values.version
const changelogPath = resolve(values.changelog ?? 'CHANGELOG.md')

const failures = []

if (!existsSync(changelogPath)) {
  console.error(`verify-release-notes: 找不到 ${changelogPath}`)
  process.exit(1)
}

const text = readFileSync(changelogPath, 'utf8')
const start = text.indexOf(`## ${version}（`)
if (start < 0) {
  console.error(`verify-release-notes: CHANGELOG 缺少 ${version} 小节`)
  process.exit(1)
}
const next = text.indexOf('\n## ', start + 3)
const section = text.slice(start, next < 0 ? undefined : next)

// 1. 内部 PR 编号不得出现在用户可见正文里。
const prRefs = section.match(/\(#\d+\)/gu) ?? []
if (prRefs.length > 0) {
  failures.push(`正文含 ${prRefs.length} 处 PR 编号（如 ${prRefs[0]}）；那是内部标识，不属于发布说明`)
}

// 2. 维护者台账词不得出现在用户可见正文里。
const leaked = internalLedgerHits(section)
if (leaked.length > 0) {
  failures.push(`正文含内部工程台账或门禁名：${leaked.join('、')}；这些只属于维护者摘要`)
}

// 3. 已知边界小节必须存在。
if (!/^###\s*已知边界/mu.test(section)) {
  failures.push('正文缺少「已知边界」小节：用户需要知道这版没覆盖什么')
}

/**
 * 取上一版本 tag 与待发布版本的提交区间。
 * @returns {{ previous?: string, records: string[] }} 区间信息；无更早 tag 时 records 为空。
 */
function releaseRange() {
  if (GIT === undefined) return { records: [] }
  const tags = spawnSync(GIT, ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: REPO_ROOT, encoding: 'utf8' })
  const names = (tags.stdout ?? '').split('\n').map(name => name.trim()).filter(Boolean)
  const previous = names.find(name => name !== `v${version}` && compareVersions(name.slice(1), version) < 0)
  if (previous === undefined) return { records: [] }
  // 上界用该版本自己的 tag（若已存在），而不是 HEAD：发布流水线由 tag 触发，
  // 此时 `v${version}` 正是待发布提交；复核已发布版本时若仍取 HEAD，区间会随
  // 后续提交漂移，让旧版本的正文校验被新提交的 scope 误判失败。tag 不存在
  // （本地预检、尚未打 tag）时才回退到 HEAD。
  const upper = names.includes(`v${version}`) ? `v${version}` : 'HEAD'
  // --first-parent：产品发布正文只覆盖本产品第一父链的变更；同步 merge 引入的上游
  // 5000+ 内部提交（scope 面向上游仓库）不要求出现在产品 CHANGELOG 正文。
  const log = spawnSync(GIT, ['log', '--first-parent', `${previous}..${upper}`, '--pretty=format:%s', '--no-merges'], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  })
  return { previous, records: (log.stdout ?? '').split('\n').map(line => line.trim()).filter(Boolean) }
}

/**
 * 比较两个点分版本号。
 * @param {string} a 版本。
 * @param {string} b 版本。
 * @returns {number} 负数表示 a<b。
 */
function compareVersions(a, b) {
  const pa = a.split('-')[0].split('.').map(Number)
  const pb = b.split('-')[0].split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if ((pa[index] ?? 0) !== (pb[index] ?? 0)) return (pa[index] ?? 0) - (pb[index] ?? 0)
  }
  return 0
}

const { previous, records } = releaseRange()

// `--scopes` 让调用方显式声明区间应覆盖的分组，替代从 git 历史推导。测试用它在
// 浅克隆（CI 默认 fetch-depth: 1，无 tag）等拿不到真实区间的环境里保持自包含；
// 显式提供时也不再做「照抄提交标题」检查（那需要真实提交标题）。
const explicitScopes = values.scopes === undefined
  ? null
  : new Set(values.scopes.split(',').map(scope => scope.trim()).filter(Boolean))

if (explicitScopes !== null) {
  // 每个显式分组都必须在正文出现。
  const missing = [...explicitScopes].filter(scope => !section.includes(`**${scope}**`))
  if (missing.length > 0) {
    failures.push(`正文漏掉变更分组：${missing.join('、')}（--scopes 显式声明）`)
  }
} else if (records.length > 0) {
  // 4. 不得照抄提交标题原文。
  const copied = records.filter(subject => section.includes(subject))
  if (copied.length > 0) {
    failures.push(`正文照抄了 ${copied.length} 条提交标题（如「${copied[0].slice(0, 60)}」）；发布说明必须改写成用户语言`)
  }

  // 5. 每个面向用户类型的 scope 都必须在正文出现。
  const scopes = new Set()
  for (const subject of records) {
    const match = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*/u.exec(subject)
    if (match === null || !USER_FACING.has(match[1])) continue
    scopes.add(match[2] ?? 'general')
  }
  const missing = [...scopes].filter(scope => !section.includes(`**${scope}**`))
  if (missing.length > 0) {
    failures.push(`正文漏掉变更分组：${missing.join('、')}（区间 ${previous}..HEAD 存在对应提交）`)
  }
}

if (failures.length > 0) {
  console.error(`verify-release-notes: ${failures.length} 项不满足发布正文要求：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

console.log(`verify-release-notes: 通过（${version}${previous === undefined ? '' : `，区间 ${previous}..HEAD`}）`)
