#!/usr/bin/env node
/**
 * 生成签名历史清单（versions.json）：为更新回退提供可信的历史安装包哈希来源。
 *
 * 为什么需要：更新 feed 只覆盖当前版本，历史安装包的 SHA-256 没有公开出处；
 * 回退若直接信任下载字节，等同于打开降级投毒面。清单由发布私钥签名、壳层用
 * 内置公钥验签，回退时才能按“先验清单、再验安装包哈希”的顺序 fail-closed。
 *
 * 读远端的旧清单 -> 校验旧签名（有公钥时）-> 追加/替换当前版本条目 -> 裁剪。
 * 输出只写交付目录的 versions.json；签名由发布签名步骤统一完成。
 *
 * 用法：
 *   node product/release/history-manifest.mjs --dir <交付目录> --version 0.1.58
 *   [--feed-base https://cnb.cool/frondova/desktop-releases/-/releases/download/latest]
 *   [--keep 30] [--public-key <PEM 路径或文本>]
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { verifyBytes } from './release-signature.mjs'

const DEFAULT_FEED = 'https://cnb.cool/frondova/desktop-releases/-/releases/download/latest'
const SCHEMA_VERSION = 1
const HEX64 = /^[a-f0-9]{64}$/u
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    version: { type: 'string' },
    'feed-base': { type: 'string', default: DEFAULT_FEED },
    keep: { type: 'string', default: '30' },
    'public-key': { type: 'string' },
  },
})

if (values.dir === undefined || values.version === undefined) {
  console.error('用法: node product/release/history-manifest.mjs --dir <交付目录> --version <版本> [--feed-base <基址>] [--keep 30] [--public-key <PEM>]')
  process.exit(1)
}
if (!VERSION.test(values.version)) {
  console.error(`history-manifest: 版本格式非法：${values.version}`)
  process.exit(1)
}
const keep = Number(values.keep)
if (!Number.isInteger(keep) || keep < 2 || keep > 300) {
  console.error(`history-manifest: --keep 必须是 2..300 的整数：${values.keep}`)
  process.exit(1)
}

const directory = resolve(values.dir)
const installerName = `Frondova-${values.version}-win-x64.exe`
const installerPath = join(directory, installerName)
if (!existsSync(installerPath)) {
  console.error(`history-manifest: 交付目录缺少安装包：${installerName}`)
  process.exit(1)
}

function resolvePublicKey() {
  const fromArg = values['public-key']
  const fromEnv = process.env.FRONDOVA_RELEASE_PUBLIC_KEY
  const value = fromArg ?? fromEnv
  if (value === undefined || value.trim() === '') return undefined
  return value.includes('-----BEGIN') ? value : readFileSync(resolve(value.trim()), 'utf8')
}

const feedBase = values['feed-base'].replace(/\/+$/u, '')
const publicKey = resolvePublicKey()

/**
 * 读取远端历史清单；不存在返回 missing；存在则必须验签通过。
 * @returns {Promise<{ missing: boolean, versions: Array<{version: string, fileName: string, sha256: string, releasedAt: string}> }>} 历史。
 */
async function readRemote() {
  const response = await fetch(`${feedBase}/versions.json`, { signal: AbortSignal.timeout(30_000) })
  if (response.status === 404) return { missing: true, versions: [] }
  if (!response.ok) throw new Error(`读取远端 versions.json 失败：${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (publicKey === undefined) throw new Error('远端已有 versions.json，但未提供公钥，无法校验历史清单')
  const sigResponse = await fetch(`${feedBase}/versions.json.sig`, { signal: AbortSignal.timeout(30_000) })
  if (!sigResponse.ok) throw new Error(`读取远端 versions.json.sig 失败：${sigResponse.status}`)
  const signature = (await sigResponse.text()).trim()
  if (!verifyBytes(bytes, signature, publicKey)) throw new Error('远端 versions.json 签名无效，拒绝在其基础上追加')
  const parsed = JSON.parse(bytes.toString('utf8'))
  if (parsed?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.versions)) {
    throw new Error('远端 versions.json 结构非法')
  }
  const versions = parsed.versions.map(entry => {
    if (typeof entry?.version !== 'string' || typeof entry?.fileName !== 'string'
      || typeof entry?.sha256 !== 'string' || typeof entry?.releasedAt !== 'string'
      || !VERSION.test(entry.version) || entry.fileName !== `Frondova-${entry.version}-win-x64.exe`
      || !HEX64.test(entry.sha256) || Number.isNaN(Date.parse(entry.releasedAt))) {
      throw new Error('远端 versions.json 含非法条目')
    }
    return { version: entry.version, fileName: entry.fileName, sha256: entry.sha256, releasedAt: entry.releasedAt }
  })
  return { missing: false, versions }
}

/**
 * 首次引导：远端还没有清单时，从 GitHub Release 的 SHA256SUMS 回收已发布版本的哈希。
 * 仅在 CI（有 GITHUB_TOKEN）运行；令牌只用于读取本仓库的历史发布资产。
 * @returns {Promise<Array<{version: string, fileName: string, sha256: string, releasedAt: string}>>} 按发布时间升序。
 */
async function readGitHubHistory() {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  if (token === undefined || token === '' || repo === undefined || repo === '') return []
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }
  const releasesResponse = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers, signal: AbortSignal.timeout(30_000) })
  if (!releasesResponse.ok) throw new Error(`引导历史清单：读取 GitHub Releases 失败：${releasesResponse.status}`)
  const releases = await releasesResponse.json()
  const entries = []
  for (const release of Array.isArray(releases) ? releases : []) {
    const tag = typeof release?.tag_name === 'string' ? release.tag_name : ''
    const version = tag.startsWith('v') ? tag.slice(1) : ''
    if (!VERSION.test(version) || typeof release?.published_at !== 'string') continue
    const fileName = `Frondova-${version}-win-x64.exe`
    const assets = Array.isArray(release.assets) ? release.assets : []
    if (!assets.some(asset => asset?.name === fileName)) continue
    const manifestAsset = assets.find(asset => asset?.name === 'SHA256SUMS.txt')
    if (manifestAsset === undefined) continue
    const manifestResponse = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${manifestAsset.id}`, {
      headers: { ...headers, accept: 'application/octet-stream' }, signal: AbortSignal.timeout(30_000),
    })
    if (!manifestResponse.ok) throw new Error(`引导历史清单：读取 ${tag} 的 SHA256SUMS 失败：${manifestResponse.status}`)
    const line = (await manifestResponse.text()).split(/\r?\n/u).find(row => row.includes(fileName))
    const sha256 = line?.match(/^([a-f0-9]{64})\s/u)?.[1]
    if (sha256 === undefined) throw new Error(`引导历史清单：${tag} 的 SHA256SUMS 缺少 ${fileName}`)
    entries.push({ version, fileName, sha256, releasedAt: release.published_at })
  }
  entries.sort((left, right) => Date.parse(left.releasedAt) - Date.parse(right.releasedAt))
  console.log(`history-manifest: 首次引导，从 GitHub Releases 回收 ${entries.length} 个历史版本`)
  return entries
}

async function main() {
  const sha256 = createHash('sha256').update(readFileSync(installerPath)).digest('hex')
  const remote = await readRemote()
  const history = remote.missing ? await readGitHubHistory() : remote.versions
  const existing = history.find(entry => entry.version === values.version)
  if (existing !== undefined) {
    if (existing.sha256 !== sha256) throw new Error(`版本 ${values.version} 已在历史清单但哈希不同；同版本禁止替换产物`)
    console.log(`history-manifest: ${values.version} 已在清单且哈希一致，保持原条目`)
  } else {
    history.push({ version: values.version, fileName: installerName, sha256, releasedAt: new Date().toISOString() })
  }
  const pruned = history.slice(-keep)
  const manifest = { schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), versions: pruned }
  const output = join(directory, 'versions.json')
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`history-manifest: 已写入 ${basename(output)}（${pruned.length} 个版本，保留上限 ${keep}）`)
}

main().catch(error => {
  console.error(`history-manifest: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
