#!/usr/bin/env node
/**
 * 上游同步来源校验（fail-closed）：确认待同步的 tag 确实来自官方
 * `deepseek-ai/deepseek-harness`，且本地镜像该 tag 的提交 == 官方 GitHub API
 * 记录的提交。防：错仓 / 镜像或代理被篡改 / 手滑。
 *
 * 任何不一致、官方无此 tag、API 不可达——一律退出非零，禁止同步（绝不"猜着同步"）。
 *
 * 用法：node product/release/upstream-sync.mjs --tag dsh-v0.2.3-rc.1 [--mirror <bare 镜像路径>]
 * 凭据：可选 GH_TOKEN / GITHUB_TOKEN（GitHub API 限流用）；不读取本地凭据文件。
 */

import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

/** 上游官方仓库，硬编码——绝不允许从别处同步。 */
const OFFICIAL_REPO = 'deepseek-ai/deepseek-harness'
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const { values } = parseArgs({ options: { tag: { type: 'string' }, mirror: { type: 'string' } } })
if (values.tag === undefined) {
  console.error('用法: node product/release/upstream-sync.mjs --tag <dsh-vX.Y.Z> [--mirror <镜像>]')
  process.exit(1)
}
const tag = values.tag
if (!/^dsh-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u.test(tag)) {
  console.error(`upstream-sync: 非法 tag ${tag}`)
  process.exit(1)
}
const gitDir = values.mirror ?? REPO_ROOT
const git = args => execFileSync('git', ['-C', gitDir, ...args], { encoding: 'utf8' }).trim()

let localCommit
try {
  localCommit = git(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`])
} catch {
  console.error(`upstream-sync: 本地镜像无 tag ${tag}（先 fetch 上游 tag）`)
  process.exit(1)
}

const token = process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || ''
const headers = {
  Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'frondova-upstream-sync',
  ...(token === '' ? {} : { Authorization: `Bearer ${token}` }),
}

/** 查询官方仓库某 tag 指向的提交（annotated tag 需二次解引用）。 */
async function officialCommitFor(tagName) {
  const refRes = await fetch(`https://api.github.com/repos/${OFFICIAL_REPO}/git/ref/tags/${encodeURIComponent(tagName)}`, { headers })
  if (refRes.status !== 200) {
    console.error(`upstream-sync: 官方 ${OFFICIAL_REPO} 无 tag ${tagName}（HTTP ${refRes.status}）——拒绝同步`)
    process.exit(1)
  }
  const ref = await refRes.json()
  let sha = ref.object?.sha
  if (ref.object?.type === 'tag') {
    const tagRes = await fetch(`https://api.github.com/repos/${OFFICIAL_REPO}/git/tags/${ref.object.sha}`, { headers })
    sha = (await tagRes.json()).object?.sha ?? sha
  }
  return sha
}

let officialCommit
try {
  officialCommit = await officialCommitFor(tag)
} catch (error) {
  console.error(`upstream-sync: 查询官方 API 失败（${error instanceof Error ? error.message : String(error)}）——fail-closed 拒绝同步`)
  process.exit(1)
}
if (typeof officialCommit !== 'string' || !/^[0-9a-f]{40}$/u.test(officialCommit)) {
  console.error('upstream-sync: 无法解析官方提交 SHA——拒绝同步')
  process.exit(1)
}
if (localCommit !== officialCommit) {
  console.error(`upstream-sync: 提交不一致！本地镜像 ${localCommit} ≠ 官方 ${officialCommit}——疑似镜像/代理篡改或错仓，拒绝同步`)
  process.exit(1)
}
console.log(`upstream-sync: 校验通过 ${tag} @ ${officialCommit}（官方 ${OFFICIAL_REPO}）`)
