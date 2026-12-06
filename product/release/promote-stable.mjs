#!/usr/bin/env node
/**
 * 将已满观察期的最新 nightly 提升为 stable（同一份字节，不重新构建）。
 *
 * 这是「stable 是成熟度通道，不是签名状态」的自动执行器：签名仍可独立挂起，
 * 但 unsigned 版本在 nightly 连续运行满 7 天且没有显式 hold 时，可以进入
 * stable feed。`promote.mjs` 仍负责实际指针写入、7 天门槛和回读校验。
 *
 * 用法：
 *   node product/release/promote-stable.mjs
 *   node product/release/promote-stable.mjs --dry-run
 *   node product/release/promote-stable.mjs --min-age-days 7
 *
 * 暂停自动提升：设置环境变量 `STABLE_PROMOTION_HOLD=1`（工作流从仓库变量读取）。
 */

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    'min-age-days': { type: 'string', default: '7' },
    'feed-base': { type: 'string', default: 'https://cnb.cool/frondova/desktop-releases/-/releases/download/latest' },
    'dry-run': { type: 'boolean', default: false },
  },
})

const minAgeDays = Number(values['min-age-days'])
if (!Number.isFinite(minAgeDays) || minAgeDays < 0) throw new Error('--min-age-days 必须是非负数字')
if (process.env.STABLE_PROMOTION_HOLD === '1') {
  console.log('promote-stable: STABLE_PROMOTION_HOLD=1，跳过本次自动提升')
  process.exit(0)
}

/** 已知不能进入 stable 的版本（例如已发布二进制无法修复的回退缺陷）。 */
const STABLE_HOLD = new Set(['0.1.83'])

const feedBase = values['feed-base']
const feedResponse = await fetch(`${feedBase}/nightly.yml`, { signal: AbortSignal.timeout(30_000) })
if (feedResponse.status !== 200) throw new Error(`promote-stable: 读取 nightly.yml 失败 HTTP ${String(feedResponse.status)}`)
const feed = await feedResponse.text()
const nightlyVersion = /^version:\s*(.+)$/mu.exec(feed)?.[1]?.trim()
const nightlyReleaseDate = /^releaseDate:\s*'?([^'\n]+)'?$/mu.exec(feed)?.[1]?.trim()
if (nightlyVersion === undefined || nightlyReleaseDate === undefined) throw new Error('promote-stable: nightly feed 缺少 version 或 releaseDate')
if (Number.isNaN(Date.parse(nightlyReleaseDate))) throw new Error(`promote-stable: releaseDate 非法：${nightlyReleaseDate}`)

const stableResponse = await fetch(`${feedBase}/stable.yml`, { signal: AbortSignal.timeout(30_000) })
let stableVersion
if (stableResponse.status === 200) {
  stableVersion = /^version:\s*(.+)$/mu.exec(await stableResponse.text())?.[1]?.trim()
} else if (stableResponse.status !== 404) {
  throw new Error(`promote-stable: 读取 stable.yml 失败 HTTP ${String(stableResponse.status)}`)
}
const compare = (left, right) => {
  const a = left.split('-')[0].split('.').map(Number)
  const b = right.split('-')[0].split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0)
  }
  return 0
}
const isMature = releaseDate => (Date.now() - Date.parse(releaseDate)) / 86_400_000 >= minAgeDays

// 稳定指针已等于 nightly 时仍要校验/修复 stable.yml.sig；否则签名半写会永久卡住。
if (stableVersion === nightlyVersion) {
  if (values['dry-run'] === true) {
    console.log(`promote-stable: stable 已指向 ${nightlyVersion}，dry-run 跳过`)
    process.exit(0)
  }
  const promote = join(import.meta.dirname, 'promote.mjs')
  const result = spawnSync(process.execPath, [promote, '--version', nightlyVersion, '--min-age-days', values['min-age-days']], { encoding: 'utf8' })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) throw new Error(`promote-stable: stable 指针校验/修复失败，退出码 ${String(result.status)}`)
  console.log(`promote-stable: stable 指针与签名已校验（${nightlyVersion}）`)
  process.exit(0)
}

// 优先从 GitHub Releases 历史选候选：nightly 更新快于 7 天时，单纯看当前
// nightly 会永远等不到成熟版本。没有 GitHub 令牌时退回当前 nightly（本地预演）。
let candidate = { version: nightlyVersion, releaseDate: nightlyReleaseDate, source: 'nightly' }
const ghToken = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '').trim()
if (ghToken !== '') {
  const repo = process.env.GITHUB_REPOSITORY ?? 'zfeu/frondova'
  const releasesResponse = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
    headers: { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'frondova-promote' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!releasesResponse.ok) throw new Error(`promote-stable: 读取 GitHub Releases 失败 HTTP ${String(releasesResponse.status)}`)
  const releases = await releasesResponse.json()
  const candidates = (Array.isArray(releases) ? releases : [])
    .filter(release => release?.draft !== true && typeof release?.tag_name === 'string' && /^v\d+\.\d+\.\d+$/u.test(release.tag_name)
      && typeof release?.published_at === 'string' && isMature(release.published_at)
      && !STABLE_HOLD.has(release.tag_name.slice(1))
      && (stableVersion === undefined || compare(release.tag_name.slice(1), stableVersion) > 0))
    .map(release => ({ version: release.tag_name.slice(1), releaseDate: release.published_at, source: 'github-release' }))
    .sort((left, right) => compare(right.version, left.version))
  if (candidates[0] !== undefined) candidate = candidates[0]
  else {
    console.log(`promote-stable: 没有高于 stable ${String(stableVersion)} 且满 ${minAgeDays} 天的 GitHub Release，跳过`)
    process.exit(0)
  }
} else if (!isMature(nightlyReleaseDate)) {
  const ageDays = (Date.now() - Date.parse(nightlyReleaseDate)) / 86_400_000
  console.log(`promote-stable: ${nightlyVersion} 仅发布 ${ageDays.toFixed(1)} 天（门槛 ${minAgeDays} 天），跳过`)
  process.exit(0)
}

if (STABLE_HOLD.has(candidate.version)) {
  console.log(`promote-stable: ${candidate.version} 在 stable hold 清单中，跳过`)
  process.exit(0)
}

if (stableVersion !== undefined && compare(candidate.version, stableVersion) <= 0) {
  console.log(`promote-stable: 候选 ${candidate.version} 不高于 stable ${stableVersion}，跳过`)
  process.exit(0)
}

if (values['dry-run'] === true) {
  console.log(`promote-stable: dry-run — ${candidate.version}（${candidate.source}）已满 ${minAgeDays} 天，将提升到 stable`)
  process.exit(0)
}

const promote = join(import.meta.dirname, 'promote.mjs')
const args = [promote, '--version', candidate.version, '--min-age-days', values['min-age-days']]
if (candidate.source === 'github-release' && candidate.version !== nightlyVersion) args.push('--recompute', '--release-date', candidate.releaseDate)
const result = spawnSync(process.execPath, args, { encoding: 'utf8' })
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
if (result.status !== 0) throw new Error(`promote-stable: promote.mjs 退出码 ${String(result.status)}`)
console.log(`promote-stable: 已将 ${candidate.version} 提升到 stable`)
