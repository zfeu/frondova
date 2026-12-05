#!/usr/bin/env node
/**
 * 发布前检查（preflight）：把 runbook 里的"发布前该确认什么"变成可执行断言。
 *
 * 为什么需要：清单写在文档里靠人记，迟早漏项；漏项在发布后才发现，代价是
 * 用户拿到不一致的版本。本脚本把能自动判断的全部自动判断，不能自动判断的
 * 明确标成「人工确认」。
 *
 * 用法：
 *   node product/release/preflight-release.mjs --version 0.1.44
 *   node product/release/preflight-release.mjs --version 0.1.44 --allow-dirty   # 仅本地试跑
 *
 * 退出码：0 通过；1 有阻塞项。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveGit } from '../gates/git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const GIT = resolveGit()

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    'allow-dirty': { type: 'boolean', default: false },
  },
})

if (values.version === undefined) {
  console.error('用法: node product/release/preflight-release.mjs --version <版本> [--allow-dirty]')
  process.exit(1)
}
const version = values.version

const blockers = []
const warnings = []
const manual = []

/**
 * 读取 GitHub 令牌；缺失时返回 undefined（API 类检查会降级为提示）。
 * 只读环境变量：CI 用 GITHUB_TOKEN，本地可用 GH_TOKEN。
 * @returns {string | undefined} 令牌。
 */
function readGitHubToken() {
  const token = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '').trim()
  return token === '' ? undefined : token
}

if (GIT === undefined) {
  blockers.push('找不到 git（设置 GIT_EXE 或把 git 加入 PATH）')
}

// 1. 版本唯一源
const record = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8'))
if (record.version !== version) {
  blockers.push(`product/version.json 是 ${String(record.version)}，本次准备发布 ${version}；先跑 version.mjs ${version}`)
}

// 2. 工作区干净（脏工作区构建无法复现）
if (GIT !== undefined) {
  const status = spawnSync(GIT, ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' })
  const dirty = (status.stdout ?? '').trim() !== ''
  if (dirty) {
    if (values['allow-dirty'] === true) warnings.push('工作区有未提交改动（--allow-dirty 已放行，仅限本地试跑；正式发布会被拒）')
    else blockers.push('工作区有未提交改动：正式发布必须来自干净提交')
  }

  // 3. 分支
  const branch = (spawnSync(GIT, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout ?? '').trim()
  if (branch !== 'main') warnings.push(`当前分支是 ${branch}，发布通常从 main 打 tag`)

  // 4. tag 是否已存在（本地 / 远端）
  const tag = `v${version}`
  const localTag = spawnSync(GIT, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], { cwd: REPO_ROOT, encoding: 'utf8' })
  if (localTag.status === 0) blockers.push(`tag ${tag} 已存在：同一版本不得重复发布`)
  const remoteTag = spawnSync(GIT, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { cwd: REPO_ROOT, encoding: 'utf8' })
  if ((remoteTag.stdout ?? '').trim() !== '') blockers.push(`远端已有 tag ${tag}：同一版本不得重复发布`)

  // 5. CHANGELOG 必须已有该版本小节：发布会把同一份正文写入 GitHub/CNB，
  // 缺节即阻塞（--allow-dirty 只放行工作区脏，不放行缺发布说明）。
  const changelogPath = join(REPO_ROOT, 'CHANGELOG.md')
  if (existsSync(changelogPath)) {
    const changelog = readFileSync(changelogPath, 'utf8')
    if (!changelog.includes(`## ${version}（`)) {
      blockers.push(`CHANGELOG.md 尚无 ${version} 小节：发布前用 changelog.mjs --changelog 生成并提交`)
    }
  } else {
    blockers.push('缺少 CHANGELOG.md')
  }
}

// 6. 更新源配置（决定 OTA 是否启用）
const envPath = join(REPO_ROOT, 'apps', 'desktop', '.env.windows')
if (existsSync(envPath)) {
  const env = readFileSync(envPath, 'utf8')
  if (!/^DOWNLOAD_PROD_ORIGIN=https:\/\//mu.test(env)) {
    warnings.push('.env.windows 未配置 DOWNLOAD_PROD_ORIGIN：本次构建不会生成更新 feed（OTA 不生效）')
  }
} else {
  warnings.push('缺少 apps/desktop/.env.windows：打包环境不完整（CI 会自行写入）')
}

// 7. 远端发布状态（GitHub Release / CNB feed）
const ghToken = readGitHubToken()
const repo = process.env.GITHUB_REPOSITORY ?? 'zfeu/frondova'
const cnbRepo = process.env.CNB_REPO ?? 'frondova/desktop-releases'
if (ghToken === undefined) {
  warnings.push('未找到 GitHub 令牌（GH_TOKEN / GITHUB_TOKEN）：跳过远端 Release 检查')
} else {
  const headers = { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'frondova-release' }
  try {
    const releases = await (await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, { headers, signal: AbortSignal.timeout(20000) })).json()
    if (Array.isArray(releases) && releases.some(item => item.tag_name === `v${version}`)) {
      blockers.push(`GitHub 已有 Release v${version}：同一版本不得重复发布`)
    }
  } catch {
    warnings.push('读取 GitHub Release 失败（网络）：远端重复发布检查未完成')
  }
}

try {
  const response = await fetch(`https://cnb.cool/${cnbRepo}/-/releases/download/latest/nightly.yml`, { signal: AbortSignal.timeout(20000) })
  if (response.status === 200) {
    const text = await response.text()
    const remote = /^version:\s*(.+)$/mu.exec(text)?.[1]?.trim()
    if (remote === version) blockers.push(`CNB feed 已是 ${version}：同一版本不得重复发布（字节不同更会被拒）`)
    else if (remote !== undefined) {
      const cmp = (() => {
        const pa = remote.split('.').map(Number); const pb = version.split('.').map(Number)
        for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
        return 0
      })()
      if (cmp > 0) blockers.push(`CNB feed 已是更高的 ${remote}：不能降级发布`)
    }
  }
} catch {
  warnings.push('读取 CNB feed 失败（网络）：更新源状态检查未完成')
}

// 8. 设计内挂起项：如实提示，不阻塞
manual.push('代码签名证书：未接入 → 安装包无 Authenticode 签名，首次浏览器下载会触发 SmartScreen')
manual.push('stable 更新 feed：每日检查 nightly，满 7 天把同一份字节的元数据提升到 stable；不重建，二进制仍为 unsigned preview')
manual.push('发布后需人工确认：安装到真机、点「应用 → 检查更新…」能看到本版')

console.log(`preflight: 版本 ${version}`)
if (blockers.length === 0) console.log('  阻塞项：无')
for (const blocker of blockers) console.log(`  ✗ ${blocker}`)
for (const warning of warnings) console.log(`  ! ${warning}`)
for (const item of manual) console.log(`  · ${item}`)

if (blockers.length > 0) {
  console.error(`\npreflight: 未通过（${String(blockers.length)} 个阻塞项）`)
  process.exit(1)
}
console.log(`\npreflight: 通过（${String(warnings.length)} 条提示、${String(manual.length)} 条人工确认）`)
