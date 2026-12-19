#!/usr/bin/env node
/**
 * 把某个已发布版本提升到 stable 更新渠道（同一份字节，不重新构建）。
 *
 * 通道模型（见 VERSIONING.md）：通道是"发布列车"，不是版本号语义。
 *   - develop：每个 tag 构建后自动更新，给愿意尝鲜的用户（主 feed；同字节别名 nightly.yml）；
 *   - stable：只接收被**提升**的版本，给想少变动的用户。
 *
 * 提升 = 改一个指针（`stable.yml` 指向该版本的安装包），因此：
 *   - 用户装到的字节与我们验证过的完全一致（符合"一版一构建"）；
 *   - 回滚 = 把指针指回上一版，分钟级止血；
 *   - 不需要重新打包、重新签名、重新上传 300MB 安装包。
 *
 * 用法：
 *   node product/release/promote.mjs --version 0.1.43                    # 满 7 天后提升
 *   node product/release/promote.mjs --version 0.1.43 --from <交付目录>   # 或从本地交付目录取
 *   node product/release/promote.mjs --version 0.1.43 --dry-run
 *   node product/release/promote.mjs --version 0.1.43 --allow-immature    # 明确记录的例外（绕过 7 天门槛）
 *   node product/release/promote.mjs --version 0.1.43 --key <私钥PEM>     # 同时给 stable.yml 签名并上传 .sig（可选）
 */

import { existsSync, readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createPublicKey } from 'node:crypto'
import { signBytes, verifyBytes } from './release-signature.mjs'
import { verifyReleaseFeed } from './feed-trust.mjs'
import { STABLE_HOLD } from './stable-hold.mjs'

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    from: { type: 'string' },
    repo: { type: 'string', default: 'frondova/desktop-releases' },
    recompute: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'min-age-days': { type: 'string', default: '7' },
    'allow-immature': { type: 'boolean', default: false },
    'allow-held': { type: 'boolean', default: false },
    'release-date': { type: 'string' },
    key: { type: 'string' },
  },
})

if (values.version === undefined) {
  console.error('用法: node product/release/promote.mjs --version <版本> [--from <交付目录>] [--dry-run] [--min-age-days 7] [--allow-immature] [--allow-held] [--release-date <ISO>] [--key <私钥PEM>]')
  process.exit(1)
}
const version = values.version
if (STABLE_HOLD.has(version) && values['allow-held'] !== true) {
  throw new Error(`promote: ${version} 在 stable hold 清单中（已发布二进制无法修复回退缺陷）；确需覆盖请显式 --allow-held`)
}
const cnbRepo = values.repo
const feedBase = `https://cnb.cool/${cnbRepo}/-/releases/download/latest`
const dryRun = values['dry-run'] === true

/**
 * 读取 CNB 令牌：只从环境变量读取，避免把凭据落到工作树。
 * @returns {string | undefined} 令牌。
 */
function readCnbToken() {
  const token = process.env.CNB_TOKEN?.trim()
  return token === undefined || token === '' ? undefined : token
}

/** 读取发布私钥；未配置返回 undefined。 */
function readPrivateKey() {
  if (values.key !== undefined) return readFileSync(resolve(values.key), 'utf8')
  const fromEnv = process.env.FRONDOVA_RELEASE_PRIVATE_KEY?.trim()
  if (fromEnv === undefined || fromEnv === '') return undefined
  return fromEnv.includes('-----BEGIN') ? fromEnv : readFileSync(resolve(fromEnv), 'utf8')
}

/** 取得用于验签的公钥：优先从私钥派生，其次使用显式变量。 */
function readPublicKey() {
  const privateKey = readPrivateKey()
  if (privateKey !== undefined) return createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString()
  const fromEnv = process.env.FRONDOVA_RELEASE_PUBLIC_KEY?.trim()
  if (fromEnv === undefined || fromEnv === '') return undefined
  return fromEnv.includes('-----BEGIN') ? fromEnv : readFileSync(resolve(fromEnv), 'utf8')
}

/**
 * 取得该版本的 feed 内容。三种来源，按可靠性排序：
 *   1. `--from <交付目录>`：本地就有该版本的交付目录（最可靠）；
 *   2. 当前 CNB `nightly.yml` 恰好就是这个版本（最常见：刚发布完想提升）；
 *   3. `--recompute`：从 CNB 下载该版本的安装包，重算 size/sha512 重建 feed。
 *
 * 不走 GitHub 资产下载：`objects.githubusercontent.com` 在本机常不可达（实测超时）。
 * @returns {Promise<string>} feed 文本。
 */
async function loadFeed() {
  const publicKey = readPublicKey()
  if (values.from !== undefined) {
    const feedName = existsSync(resolve(values.from, 'develop.yml')) ? 'develop.yml' : 'nightly.yml'
    const path = resolve(values.from, feedName)
    if (!existsSync(path)) throw new Error(`本地交付目录缺少 develop.yml（或 nightly.yml）：${path}`)
    const signaturePath = `${path}.sig`
    if (publicKey === undefined) throw new Error(`promote: --from 需要发布公钥或私钥以校验 ${feedName}.sig`)
    if (!existsSync(signaturePath)) throw new Error(`本地交付目录缺少 ${feedName}.sig：${signaturePath}`)
    const text = readFileSync(path, 'utf8')
    const signature = readFileSync(signaturePath, 'utf8')
    if (!verifyReleaseFeed(Buffer.from(text, 'utf8'), signature, publicKey)) {
      throw new Error(`本地交付目录的 ${feedName} 签名校验失败；拒绝提升未认证 feed`)
    }
    return text
  }

  for (const feedName of ['develop.yml', 'nightly.yml']) {
    const response = await fetch(`${feedBase}/${feedName}`, { signal: AbortSignal.timeout(30000) })
    if (response.status !== 200) continue
    const text = await response.text()
    if (/^version:\s*(.+)$/mu.exec(text)?.[1]?.trim() !== version) continue
    if (publicKey === undefined) throw new Error(`promote: 提升线上 ${feedName} 需要发布公钥或私钥以校验 ${feedName}.sig`)
    const signatureResponse = await fetch(`${feedBase}/${feedName}.sig`, { signal: AbortSignal.timeout(30000) })
    const signature = signatureResponse.status === 200 ? await signatureResponse.text() : undefined
    if (verifyReleaseFeed(Buffer.from(text, 'utf8'), signature, publicKey)) return text
    if (values.recompute !== true) {
      throw new Error(`${feedName} 签名缺失或无效；拒绝把未认证 feed 提升到 stable（可用 --recompute 从签名 versions.json 重建）`)
    }
    console.warn(`promote: ${feedName} 签名缺失或无效；改用 --recompute 从签名 versions.json 重建`)
  }

  if (values.recompute === true) {
    const artifact = `Frondova-${version}-win-x64.exe`
    const url = `${feedBase}/${encodeURIComponent(artifact)}`
    console.log(`promote: 正在从 CNB 下载 ${artifact} 以重算哈希（约 300MB）…`)
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15 * 60 * 1000) })
    if (response.status !== 200) throw new Error(`下载 ${artifact} 失败 HTTP ${String(response.status)}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const { createHash } = await import('node:crypto')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const sha512 = createHash('sha512').update(bytes).digest('base64')
    const manifestResponse = await fetch(`${feedBase}/versions.json`, { signal: AbortSignal.timeout(30000) })
    if (manifestResponse.status !== 200) throw new Error(`读取 versions.json 失败 HTTP ${String(manifestResponse.status)}`)
    const manifestBytes = Buffer.from(await manifestResponse.arrayBuffer())
    const sigResponse = await fetch(`${feedBase}/versions.json.sig`, { signal: AbortSignal.timeout(30000) })
    if (sigResponse.status !== 200) throw new Error(`读取 versions.json.sig 失败 HTTP ${String(sigResponse.status)}`)
    const publicKey = readPublicKey()
    if (publicKey === undefined) throw new Error('--recompute 需要发布公钥或私钥以校验 versions.json')
    if (!verifyBytes(manifestBytes, (await sigResponse.text()).trim(), publicKey)) {
      throw new Error('versions.json 签名校验失败；拒绝使用未认证的安装包')
    }
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    const entry = Array.isArray(manifest?.versions)
      ? manifest.versions.find(value => value?.version === version)
      : undefined
    if (entry === undefined || entry.fileName !== artifact || entry.sha256 !== sha256) {
      throw new Error(`安装包 ${artifact} 与签名的 versions.json 条目不一致；拒绝重算`)
    }
    if (typeof entry.releasedAt !== 'string' || Number.isNaN(Date.parse(entry.releasedAt))) {
      throw new Error(`versions.json 的 ${version} releasedAt 非法；拒绝重算`)
    }
    return [
      `version: ${version}`,
      'files:',
      `  - url: ${artifact}`,
      `    sha512: ${sha512}`,
      `    size: ${bytes.length}`,
      `path: ${artifact}`,
      `sha512: ${sha512}`,
      `releaseDate: '${entry.releasedAt}'`,
      '',
    ].join('\n')
  }

  throw new Error(`当前 develop/nightly feed 不是 ${version}；请用 --from <交付目录>，或加 --recompute 从 CNB 重算`)
}

const feed = await loadFeed()
const feedVersion = /^version:\s*(.+)$/mu.exec(feed)?.[1]?.trim()
if (feedVersion !== version) {
  throw new Error(`该 feed 的 version=${String(feedVersion)} ≠ 请求提升的 ${version}`)
}
const artifactPath = /^path:\s*(.+)$/mu.exec(feed)?.[1]?.trim()

/**
 * 比较两个产品版本的核心数字。
 * @param left - 左版本。
 * @param right - 右版本。
 * @returns 负数/0/正数。
 */
function compareProductVersions(left, right) {
  const a = left.split('-')[0].split('.').map(Number)
  const b = right.split('-')[0].split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0)
  }
  return 0
}

/** 当前 stable feed 的版本；只有 404 视为尚未初始化，其余错误 fail-closed。 */
let stableVersion
try {
  const response = await fetch(`${feedBase}/stable.yml`, { signal: AbortSignal.timeout(30000) })
  if (response.status === 200) stableVersion = /^version:\s*(.+)$/mu.exec(await response.text())?.[1]?.trim()
  else if (response.status !== 404) throw new Error(`读取 stable.yml 失败 HTTP ${String(response.status)}`)
} catch (error) {
  throw error instanceof Error ? error : new Error(String(error))
}
let repairPayload
if (stableVersion === version) {
  if (dryRun) {
    console.log(`promote: stable 已指向 ${version}，dry-run 无需提升`)
    process.exit(0)
  }
  const key = readPrivateKey()
  if (key === undefined) throw new Error('promote: stable 指向本版但需要私钥校验/修复签名；拒绝跳过')
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()
  const canonical = Buffer.from(feed, 'utf8')
  let stableBytes
  let stableSignature
  try {
    const stable = await fetch(`${feedBase}/stable.yml`, { signal: AbortSignal.timeout(30000) })
    if (stable.status === 200) stableBytes = Buffer.from(await stable.arrayBuffer())
    const sig = await fetch(`${feedBase}/stable.yml.sig`, { signal: AbortSignal.timeout(30000) })
    if (sig.status === 200) stableSignature = (await sig.text()).trim()
  } catch { /* repair below */ }
  if (stableBytes !== undefined && stableSignature !== undefined && verifyReleaseFeed(stableBytes, stableSignature, publicKey)) {
    if (!stableBytes.equals(canonical)) {
      throw new Error('stable.yml 已签名但内容与已认证 develop/nightly feed 不一致；拒绝重签或覆盖')
    }
    console.log(`promote: stable 已指向 ${version}，签名有效，无需提升`)
    process.exit(0)
  }
  console.log(`promote: stable 指向 ${version} 但签名缺失或不匹配；使用已认证 develop/nightly feed 重建 stable.yml`)
  repairPayload = canonical
}
const isRollback = stableVersion !== undefined && compareProductVersions(version, stableVersion) < 0

// 7 天门槛（VERSIONING.md §6）：默认强制执行，避免 develop 刚出就进正式版。
// 回滚到更旧版本是止血操作，跳过年龄门槛；`--allow-immature` 只用于
// 明确记录在 CHANGELOG 的例外。
const minAgeDays = Number(values['min-age-days'])
if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
  throw new Error(`--min-age-days 必须是非负数字（实际 ${String(values['min-age-days'])}）`)
}
if (repairPayload !== undefined) {
  console.log('promote: 修复 stable 签名，跳过年龄门槛')
} else {
  const feedReleaseDate = /^releaseDate:\s*'?([^'\n]+)'?$/mu.exec(feed)?.[1]?.trim()
  const releaseDate = values['release-date'] ?? feedReleaseDate
  if (releaseDate === undefined || Number.isNaN(Date.parse(releaseDate))) {
    throw new Error('promote: feed 缺 releaseDate；用 --release-date <ISO> 提供该版本发布时间（--recompute 生成的 feed 用当前时间，不能证明历史版本已满 7 天）')
  }
  const ageDays = (Date.now() - Date.parse(releaseDate)) / 86_400_000
  if (isRollback) {
    console.log(`promote: 回滚到更旧的 ${version}（当前 stable ${String(stableVersion)}），跳过 7 天门槛`)
  } else if (ageDays < minAgeDays) {
    if (values['allow-immature'] !== true) {
      throw new Error(`promote: ${version} 发布仅 ${ageDays.toFixed(1)} 天，未满 ${String(minAgeDays)} 天门槛；例外需显式 --allow-immature 并在 CHANGELOG 记录`)
    }
    console.warn(`promote: 警告——--allow-immature 绕过 ${String(minAgeDays)} 天门槛；必须在 CHANGELOG 记录`)
  }
  console.log(`promote: 发布 ${ageDays.toFixed(1)} 天（门槛 ${String(minAgeDays)} 天）；准备把 ${version}（${String(artifactPath)}）提升到 stable 渠道`)
}

if (dryRun) {
  console.log('promote: dry-run 完成，未写入')
  process.exit(0)
}

// stable feed 的元数据必须签名：客户端对 stable feed 验签失败会 fail-closed。
// 无密钥即拒绝提升。这里签名的是 stable.yml，不改变安装包本身的签名状态：
// 提升复用 develop 的同一份字节，二进制仍是 unsigned preview。
// 密钥经 --key <路径> 或 $FRONDOVA_RELEASE_PRIVATE_KEY（PEM 文本或路径）注入。
const privateKeyPem = readPrivateKey()
if (privateKeyPem === undefined) {
  throw new Error('promote: stable 提升需签名私钥（--key 或 FRONDOVA_RELEASE_PRIVATE_KEY）；拒绝写出未签名的 stable 元数据')
}
// 构建期校验密钥可用，并派生公钥用于最终回读验签。
const publicKeyPem = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString()

const token = readCnbToken()
if (token === undefined) throw new Error('缺少 CNB 令牌（设置 CNB_TOKEN）')

const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'frondova-release' }
const jsonHeaders = { ...headers, 'Content-Type': 'application/json' }

// 1. 找到 latest Release
const latest = await fetch(`https://api.cnb.cool/${cnbRepo}/-/releases/tags/latest`, { headers, signal: AbortSignal.timeout(25000) })
if (latest.status !== 200) throw new Error(`查询 latest Release 失败 HTTP ${String(latest.status)}`)
const releaseId = String((await latest.json()).id)

// 2. 申请 stable.yml 上传地址
const payload = repairPayload ?? Buffer.from(feed, 'utf8')
// 先签名：密钥/格式错误必须在任何远端写入前失败，避免 stable.yml 已更新但 sig 缺失。
const signature = signBytes(payload, privateKeyPem)
const sigPayload = Buffer.from(`${signature}\n`, 'utf8')
const target = await fetch(`https://api.cnb.cool/${cnbRepo}/-/releases/${releaseId}/asset-upload-url`, {
  method: 'POST', headers: jsonHeaders,
  body: JSON.stringify({ asset_name: 'stable.yml', size: payload.length, overwrite: true }),
  signal: AbortSignal.timeout(25000),
})
if (target.status !== 201) throw new Error(`申请上传地址失败 HTTP ${String(target.status)}`)
const { upload_url: uploadUrl, verify_url: verifyUrl } = await target.json()

// 3. 上传并确认
const put = await fetch(uploadUrl, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length) },
  body: Readable.toWeb(Readable.from(payload)),
  duplex: 'half',
  signal: AbortSignal.timeout(120000),
})
if (!put.ok) throw new Error(`上传 stable.yml 失败 HTTP ${String(put.status)}`)
const verified = await fetch(verifyUrl, { method: 'POST', headers: jsonHeaders, signal: AbortSignal.timeout(60000) })
if (verified.status !== 200) throw new Error(`确认 stable.yml 失败 HTTP ${String(verified.status)}`)

// 4. 匿名回读确认
const readback = await fetch(`${feedBase}/stable.yml`, { signal: AbortSignal.timeout(30000) })
if (readback.status !== 200) throw new Error(`回读 stable.yml 失败 HTTP ${String(readback.status)}`)
const readbackVersion = /^version:\s*(.+)$/mu.exec(await readback.text())?.[1]?.trim()
if (readbackVersion !== version) throw new Error(`回读的 stable.yml 版本 ${String(readbackVersion)} ≠ ${version}`)

// 5. stable 签名：使用第 2 步预先生成的同一份 payload 签名并上传 stable.yml.sig。
const sigTarget = await fetch(`https://api.cnb.cool/${cnbRepo}/-/releases/${releaseId}/asset-upload-url`, {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ asset_name: 'stable.yml.sig', size: sigPayload.length, overwrite: true }),
    signal: AbortSignal.timeout(25000),
  })
if (sigTarget.status !== 201) throw new Error(`申请 stable.yml.sig 上传地址失败 HTTP ${String(sigTarget.status)}`)
const { upload_url: sigUploadUrl, verify_url: sigVerifyUrl } = await sigTarget.json()
const sigPut = await fetch(sigUploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(sigPayload.length) },
    body: Readable.toWeb(Readable.from(sigPayload)),
    duplex: 'half',
    signal: AbortSignal.timeout(60000),
  })
if (!sigPut.ok) throw new Error(`上传 stable.yml.sig 失败 HTTP ${String(sigPut.status)}`)
const sigVerified = await fetch(sigVerifyUrl, { method: 'POST', headers: jsonHeaders, signal: AbortSignal.timeout(60000) })
if (sigVerified.status !== 200) throw new Error(`确认 stable.yml.sig 失败 HTTP ${String(sigVerified.status)}`)
console.log('promote: 已签名 stable.yml 并上传 stable.yml.sig')

const sigReadback = await fetch(`${feedBase}/stable.yml.sig`, { signal: AbortSignal.timeout(30000) })
if (sigReadback.status !== 200) throw new Error(`回读 stable.yml.sig 失败 HTTP ${String(sigReadback.status)}`)
const sigReadbackText = (await sigReadback.text()).trim()
if (!verifyBytes(payload, sigReadbackText, publicKeyPem)) {
  throw new Error('stable.yml.sig 回读验签失败：stable 元数据与签名不匹配')
}
console.log('promote: stable.yml.sig 回读验签通过')

console.log(`promote: 完成——stable 渠道现在指向 ${version}（安装包 ${String(artifactPath)}，未重新构建）`)
console.log(`promote: 回滚方式：对上一个版本重跑本命令即可；若该版本在 stable hold 清单中（见 product/release/stable-hold.mjs），需显式加 --allow-held`)
