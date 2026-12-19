#!/usr/bin/env node
/**
 * 把交付目录里的更新 feed 与安装包上传到 CNB Release（公开仓库，作应用内更新源）。
 *
 * 为什么单独写：上游的上传链（`apps/desktop/scripts/upload-*.ts`）绑定腾讯 COS
 * 的对象 key 布局与 EdgeOne 刷新，只适用于"裸 origin + 嵌套目录"。CNB 的 Release
 * 附件是**平铺命名**（附件名不能含 `/`），因此需要一条独立的上传路径。
 *
 * 流程（每一步都实测过）：
 *   1. 确保 tag 为 `latest` 的 Release 存在（不存在则以 main 为基线创建）；
 *   2. PATCH `is_latest=true`，让 `/-/releases/latest/...` 可达；
 *   3. 逐个文件：申请上传地址 → 流式 PUT → verify 确认；
 *   4. 用匿名 GET 回读 feed，校验版本号与 sha512 与本地产物一致（fail-closed）；
 *   5. 按 `--keep`（默认 300）清理更早版本的安装包，回滚窗口约等于全部发布历史；
 *      恒定命名的资产（feed/SBOM/BUILD-INFO/SHA256SUMS/versions.json）始终保留。
 *
 * 用法：
 *   node product/release/publish-cnb.mjs --from <交付目录> --version 0.1.42 [--channel develop] [--keep 300] [--notes-file <发布说明>] [--no-prune] [--dry-run]
 *
 * 凭据：只从环境变量 `CNB_TOKEN` 读取。
 */

import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { verifyFile, signBytes } from './release-signature.mjs'

const DEFAULT_REPO = 'frondova/desktop-releases'
const TAG = 'latest'

/** 必须上传的对象：feed + 安装包 + 差分包；其余（SBOM/BUILD-INFO/SHA256SUMS/签名）尽力上传。 */
const REQUIRED = /^(?:develop|nightly|stable)(?:-mac)?\.ya?ml$|\.exe$|\.dmg$|\.blockmap$/u
// 签名文件随 feed/SHA256SUMS 一并上传（存在即传；未启用发布签名时自然缺省）。
const OPTIONAL = /^(?:SBOM\.cdx\.json|BUILD-INFO\.json(?:\.sig)?|SHA256SUMS\.txt(?:\.sig)?|versions\.json(?:\.sig)?|rollout\.json(?:\.sig)?|(?:develop|nightly|stable)(?:-mac)?\.ya?ml\.sig)$/u

/**
 * 读取 CNB 访问令牌；只读环境变量，避免把凭据落到工作树。
 * @returns {string} 令牌明文。
 */
function readToken() {
  const token = process.env.CNB_TOKEN?.trim()
  if (token === undefined || token === '') {
    throw new Error('publish-cnb: 缺少 CNB 令牌；设置 CNB_TOKEN')
  }
  return token
}

/**
 * 调用 CNB OpenAPI。
 * @param {string} token 访问令牌。
 * @param {string} path 以 / 开头的 API 路径。
 * @param {object} [options] method / body / 超时。
 * @returns {Promise<{status: number, json: any, text: string}>} 响应。
 */
async function api(token, path, options = {}) {
  const { method = 'GET', body, timeout = 30000 } = options
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'User-Agent': 'frondova-release',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`https://api.cnb.cool${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  const text = await response.text()
  let json
  try { json = text === '' ? undefined : JSON.parse(text) } catch { json = undefined }
  return { status: response.status, json, text }
}

/**
 * 确保 `latest` Release 存在并标记为最新，返回其 id。
 * @param {string} token 访问令牌。
 * @param {string} repo owner/name。
 * @param {number} version 产品版本，用于 Release 标题。
 * @param {boolean} dryRun 只打印不写。
 * @param {string} [notes] 发布说明正文；给出时覆盖 Release 描述。
 * @returns {Promise<string>} release id。
 */
async function ensureRelease(token, repo, version, dryRun, notes) {
  const existing = await api(token, `/${repo}/-/releases/tags/${TAG}`)
  if (existing.status === 200 && existing.json?.id !== undefined) {
    const id = String(existing.json.id)
    console.log(`publish-cnb: 复用 Release ${TAG}（id=${id}）`)
    const patch = {}
    if (existing.json.is_latest !== true) patch.make_latest = 'true'
    if (notes !== undefined) patch.body = notes
    if (Object.keys(patch).length > 0) {
      if (dryRun) console.log(`  [dry-run] 将 PATCH ${Object.keys(patch).join(', ')}`)
      else {
        const patched = await api(token, `/${repo}/-/releases/${id}`, { method: 'PATCH', body: patch })
        if (patched.status !== 200) throw new Error(`publish-cnb: 更新 Release 失败 ${patched.status} ${patched.text.slice(0, 160)}`)
        console.log(`  ${Object.keys(patch).join('、')} 已更新`)
      }
    }
    return id
  }
  if (existing.status !== 404) {
    throw new Error(`publish-cnb: 查询 Release 失败 ${existing.status} ${existing.text.slice(0, 160)}`)
  }
  if (dryRun) { console.log('  [dry-run] 将创建 Release latest'); return 'dry-run' }
  const created = await api(token, `/${repo}/-/releases`, {
    method: 'POST',
    body: { tag_name: TAG, target_commitish: 'main', name: 'Frondova 更新源', body: notes ?? '自动发布：产物与更新元数据', prerelease: false },
  })
  if (created.status !== 201 || created.json?.id === undefined) {
    throw new Error(`publish-cnb: 创建 Release 失败 ${created.status} ${created.text.slice(0, 160)}`)
  }
  const id = String(created.json.id)
  // CNB 的 make_latest 是字符串字段（'true'/'false'），不是布尔；is_latest 只读。\n  const patched = await api(token, `/${repo}/-/releases/${id}`, { method: 'PATCH', body: { make_latest: 'true' } })
  if (patched.status !== 200) throw new Error(`publish-cnb: 设置 is_latest 失败 ${patched.status}`)
  console.log(`publish-cnb: 已创建 Release ${TAG}（id=${id}）并置为最新`)
  return id
}

/**
 * 清理同一 Release 里超出保留窗口的历史安装包。
 *
 * 为什么需要：CNB 的 `latest` Release 是滚动的，版本化命名的安装包（`.exe` /
 * `.exe.blockmap`）每版新增 2 个，而单个 Release 有 50 个附件的上限。不做清理会
 * 在约 23 个版本后撞上限，且存储持续增长。
 *
 * 只删"版本化命名的安装包"，恒定命名的资产（feed、SBOM、BUILD-INFO、SHA256SUMS）
 * 一律保留——它们始终指向最新一版。
 * @param {string} token 访问令牌。
 * @param {string} repo owner/name。
 * @param {string} releaseId Release id。
 * @param {number} keep 保留的版本数（按语义化版本从新到旧）。
 * @returns {Promise<number>} 删除的资产数。
 */
async function pruneOldVersions(token, repo, releaseId, keep) {
  const detail = await api(token, `/${repo}/-/releases/${releaseId}`)
  if (detail.status !== 200 || !Array.isArray(detail.json?.assets)) {
    console.log('publish-cnb: 无法读取资产清单，跳过清理（不影响本次发布）')
    return 0
  }
  const VERSIONED = /^Frondova-(\d+\.\d+\.\d+)-[a-z0-9-]+\.(?:exe|dmg)(?:\.blockmap)?$/u
  const byVersion = new Map()
  for (const asset of detail.json.assets) {
    const name = asset.name ?? asset.asset_name
    const match = typeof name === 'string' ? VERSIONED.exec(name) : null
    if (match === null) continue
    const list = byVersion.get(match[1]) ?? []
    list.push({ id: asset.id ?? asset.asset_id, name })
    byVersion.set(match[1], list)
  }
  const versions = [...byVersion.keys()].sort((a, b) => {
    const pa = a.split('.').map(Number)
    const pb = b.split('.').map(Number)
    for (let index = 0; index < 3; index += 1) if (pa[index] !== pb[index]) return pb[index] - pa[index]
    return 0
  })
  const drop = versions.slice(keep)
  if (drop.length === 0) return 0
  let deleted = 0
  for (const version of drop) {
    for (const asset of byVersion.get(version)) {
      const response = await api(token, `/${repo}/-/releases/${releaseId}/assets/${String(asset.id)}`, { method: 'DELETE' })
      if (response.status === 204 || response.status === 200) {
        deleted += 1
      } else {
        console.log(`  跳过 ${asset.name}（删除返回 ${response.status}）`)
      }
    }
  }
  console.log(`publish-cnb: 保留最近 ${keep} 个版本，清理了 ${deleted} 个历史附件（${drop.join(', ')}）`)
  return deleted
}

/**
 * 读取远端当前 feed 的版本与 sha512（匿名 GET）。
 *
 * 「不存在」与「读不到」必须区分：前者可以继续发布，后者是安全故障——网络/鉴权/解析
 * 异常时若按不存在放行，同版本覆盖与降级保护会被静默跳过（2026-11-26 审计）。
 * @param {string} baseUrl 平铺 feed 基址。
 * @param {string} feedName feed 文件名。
 * @returns {Promise<{status: 'ok', version: string, sha512: string} | {status: 'missing'} | {status: 'error', detail: string}>} 读取结果。
 */
async function readRemoteFeed(baseUrl, feedName) {
  let response
  try {
    response = await fetch(`${baseUrl}/${feedName}`, { signal: AbortSignal.timeout(30000) })
  } catch (error) {
    return { status: 'error', detail: error instanceof Error ? error.message : String(error) }
  }
  if (response.status === 404) return { status: 'missing' }
  if (response.status !== 200) return { status: 'error', detail: `HTTP ${response.status}` }
  let text
  try {
    text = await response.text()
  } catch (error) {
    return { status: 'error', detail: error instanceof Error ? error.message : String(error) }
  }
  const version = /^version:\s*(.+)$/mu.exec(text)?.[1]?.trim()
  const sha512 = /^sha512:\s*(.+)$/mu.exec(text)?.[1]?.trim()
  if (version === undefined || sha512 === undefined) return { status: 'error', detail: 'feed 缺少 version/sha512' }
  return { status: 'ok', version, sha512 }
}

/**
 * 比较两个点分版本号。
 * @param {string} a 版本。
 * @param {string} b 版本。
 * @returns {number} 正数表示 a 更新。
 */
function compareVersions(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * 同版本 / 降级保护。
 *
 * 规则：同一版本只允许"字节完全相同"的幂等重传；字节不同必须升版本。
 * 这挡住两类真实事故：同名不同字节（用户装的和 feed 说的不是同一个包）、
 * 以及把旧版本推回去覆盖新版本。
 * @param {string} baseUrl 平铺 feed 基址。
 * @param {string} feedName feed 文件名。
 * @param {string} version 本次版本。
 * @param {string} installerPath 本地安装包路径。
 * @returns {Promise<'proceed' | 'skip'>} 是否可以继续上传。
 */
async function guardVersion(baseUrl, feedName, version, installerPath) {
  const remote = await readRemoteFeed(baseUrl, feedName)
  if (remote.status === 'error') {
    throw new Error(`publish-cnb: 无法读取远端 ${feedName}（${remote.detail}）；为安全拒绝覆盖发布，网络恢复后重试`)
  }
  if (remote.status === 'missing') return 'proceed'
  if (remote.version === version) {
    const localSha = createHash('sha512').update(readFileSync(installerPath)).digest('base64')
    if (remote.sha512 === localSha) {
      console.log(`publish-cnb: 远端已是 ${version} 且字节一致——按幂等处理，跳过重复上传`)
      return 'skip'
    }
    throw new Error(`publish-cnb: 远端已有 ${version} 但字节不同。同一版本禁止覆盖，请提升 product/version.json 后重新发版`)
  }
  if (compareVersions(remote.version, version) > 0) {
    throw new Error(`publish-cnb: 远端版本 ${remote.version} 高于本次 ${version}，拒绝降级发布`)
  }
  return 'proceed'
}

/**
 * 引导 stable 渠道：远端没有 `stable.yml` 时，用本次 feed 创建它。
 *
 * 为什么必须做：应用设置里有「正式版 / 开发版」切换（上游原生），用户切到正式版
 * 会去读 `stable.yml`；文件不存在就是 404 → 更新检查失败。首次发布时把 stable
 * 指向当前版本，之后只由 `promote.mjs` 维护（提升制）。已有 stable 永不被 nightly
 * 覆盖。
 * @param {string} token 访问令牌。
 * @param {string} repo owner/name。
 * @param {string} releaseId Release id。
 * @param {string} baseUrl 平铺 feed 基址。
 * @param {string} feedText 本次 feed 文本。
 * @param {string | undefined} privateKey 发布私钥；首次引导 stable 时必须提供并签名。
 * @returns {Promise<void>}
 */
async function bootstrapStable(token, repo, releaseId, baseUrl, feedText, privateKey) {
  let exists = false
  try {
    const probe = await fetch(`${baseUrl}/stable.yml`, { signal: AbortSignal.timeout(20000) })
    if (probe.status === 200) exists = true
    else if (probe.status !== 404) throw new Error(`publish-cnb: 无法确认 stable.yml 状态 HTTP ${String(probe.status)}`)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  if (exists) return

  if (privateKey === undefined) {
    throw new Error('publish-cnb: 首次引导 stable.yml 需要 FRONDOVA_RELEASE_PRIVATE_KEY；拒绝创建未签名的正式版渠道')
  }
  const payload = Buffer.from(feedText, 'utf8')
  // 先签名：密钥/格式错误必须在任何远端写入前失败。
  const signature = signBytes(payload, privateKey)
  const sigPayload = Buffer.from(`${signature}\n`, 'utf8')
  const target = await api(token, `/${repo}/-/releases/${releaseId}/asset-upload-url`, {
    method: 'POST',
    body: { asset_name: 'stable.yml', size: payload.length, overwrite: true },
  })
  if (target.status !== 201 || typeof target.json?.upload_url !== 'string') {
    throw new Error(`publish-cnb: 引导 stable.yml 失败（申请地址 ${target.status}）`)
  }
  const put = await fetch(target.json.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length) },
    body: Readable.toWeb(Readable.from(payload)),
    duplex: 'half',
    signal: AbortSignal.timeout(60000),
  })
  if (!put.ok) throw new Error(`publish-cnb: 引导 stable.yml 失败（上传 ${put.status}）`)
  const verified = await api(token, new URL(target.json.verify_url).pathname, { method: 'POST' })
  if (verified.status !== 200) throw new Error(`publish-cnb: stable.yml 确认失败（${verified.status}）`)

  const sigTarget = await api(token, `/${repo}/-/releases/${releaseId}/asset-upload-url`, {
    method: 'POST',
    body: { asset_name: 'stable.yml.sig', size: sigPayload.length, overwrite: true },
  })
  if (sigTarget.status !== 201 || typeof sigTarget.json?.upload_url !== 'string') {
    throw new Error(`publish-cnb: 引导 stable.yml.sig 失败（申请地址 ${sigTarget.status}）`)
  }
  const sigPut = await fetch(sigTarget.json.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(sigPayload.length) },
    body: Readable.toWeb(Readable.from(sigPayload)),
    duplex: 'half',
    signal: AbortSignal.timeout(60000),
  })
  if (!sigPut.ok) throw new Error(`publish-cnb: 引导 stable.yml.sig 失败（上传 ${sigPut.status}）`)
  const sigVerified = await api(token, new URL(sigTarget.json.verify_url).pathname, { method: 'POST' })
  if (sigVerified.status !== 200) throw new Error(`publish-cnb: stable.yml.sig 确认失败（${sigVerified.status}）`)
  console.log('publish-cnb: 已引导 stable.yml 与 stable.yml.sig（正式版渠道首次可用，此后由 promote.mjs 维护）')
}

/**
 * 流式上传一个文件并确认。
 * @param {string} token 访问令牌。
 * @param {string} repo owner/name。
 * @param {string} releaseId Release id。
 * @param {string} filePath 本地绝对路径。
 * @param {string} name 附件名（不能含 `/`）。
 * @param {boolean} dryRun 只打印不写。
 * @returns {Promise<void>}
 */
async function uploadAsset(token, repo, releaseId, filePath, name, dryRun) {
  const size = statSync(filePath).size
  if (dryRun) { console.log(`  [dry-run] 将上传 ${name}（${(size / 1024 / 1024).toFixed(1)} MB）`); return }

  const target = await api(token, `/${repo}/-/releases/${releaseId}/asset-upload-url`, {
    method: 'POST',
    body: { asset_name: name, size, overwrite: true },
  })
  if (target.status !== 201 || typeof target.json?.upload_url !== 'string') {
    throw new Error(`publish-cnb: 申请上传地址失败 ${target.status} ${target.text.slice(0, 200)}`)
  }

  const started = Date.now()
  // 必须流式：整包读入内存会占用数百 MB；且不能挂 data 监听（会抢占数据流）。
  const put = await fetch(target.json.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
    body: Readable.toWeb(createReadStream(filePath)),
    duplex: 'half',
    signal: AbortSignal.timeout(30 * 60 * 1000),
  })
  const seconds = (Date.now() - started) / 1000
  if (!put.ok) throw new Error(`publish-cnb: 上传 ${name} 失败 ${put.status} ${(await put.text()).slice(0, 200)}`)

  const verified = await api(token, new URL(target.json.verify_url).pathname.replace(/^\/+/u, '/'), { method: 'POST', timeout: 120000 })
  if (verified.status !== 200) throw new Error(`publish-cnb: 确认 ${name} 失败 ${verified.status} ${verified.text.slice(0, 200)}`)
  console.log(`  ${name}  ${(size / 1024 / 1024).toFixed(1)} MB  ${seconds.toFixed(1)}s  ${(size / 1024 / 1024 / seconds).toFixed(2)} MB/s`)
}

/**
 * 匿名回读 feed 并校验版本与 sha512（fail-closed：不起作用就当失败）。
 * @param {string} baseUrl 平铺 feed 基址。
 * @param {string} feedName feed 文件名。
 * @param {string} expectedVersion 产品版本。
 * @param {string} artifactPath 本地安装包路径。
 * @returns {Promise<void>}
 */
async function verifyFeed(baseUrl, feedName, expectedVersion, artifactPath) {
  const feedUrl = `${baseUrl}/${feedName}`
  const response = await fetch(feedUrl, { signal: AbortSignal.timeout(60000) })
  if (response.status !== 200) throw new Error(`publish-cnb: 回读 feed 失败 ${response.status} ${feedUrl}`)
  const text = await response.text()
  const version = /^version:\s*(.+)$/mu.exec(text)?.[1]?.trim().replace(/^['"]|['"]$/gu, '')
  if (version !== expectedVersion) throw new Error(`publish-cnb: feed version=${String(version)} 与产品版本 ${expectedVersion} 不一致`)
  const sha = /^sha512:\s*(.+)$/mu.exec(text)?.[1]?.trim()
  const hash = createHash('sha512').update(readFileSync(artifactPath)).digest('base64')
  if (sha !== hash) throw new Error('publish-cnb: feed 的 sha512 与本地安装包不一致')
  const path = /^path:\s*(.+)$/mu.exec(text)?.[1]?.trim()
  if (path === undefined) throw new Error('publish-cnb: feed 缺少 path 字段')
  const artifact = await fetch(`${baseUrl}/${encodeURIComponent(path)}`, {
    headers: { Range: 'bytes=0-0' }, redirect: 'follow', signal: AbortSignal.timeout(60000),
  })
  if (artifact.status !== 206 && artifact.status !== 200) throw new Error(`publish-cnb: feed 引用的安装包不可下载 ${artifact.status}`)
  console.log(`publish-cnb: feed 回读校验通过（version=${expectedVersion}，sha512 一致，安装包可下载）`)
}

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    version: { type: 'string' },
    channel: { type: 'string', default: 'develop' },
    repo: { type: 'string', default: DEFAULT_REPO },
    'base-url': { type: 'string' },
    'notes-file': { type: 'string' },
    keep: { type: 'string', default: '300' },
    'no-prune': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
})

if (values.from === undefined || values.version === undefined) {
  console.error('用法: node product/release/publish-cnb.mjs --from <交付目录> --version <版本> [--channel develop|nightly|stable] [--repo owner/name] [--base-url URL] [--dry-run]')
  process.exit(1)
}
const channel = values.channel
if (channel !== 'develop' && channel !== 'nightly' && channel !== 'stable') {
  console.error(`publish-cnb: 不支持的 channel ${channel}（只能是 develop、nightly 或 stable）`)
  process.exit(1)
}
// 参数错误必须在任何上传/回读之前失败（旧实现先传 300MB 再报错）。
const keep = Number(values.keep)
if (!Number.isInteger(keep) || keep < 2) {
  console.error('publish-cnb: --keep 必须是 ≥2 的整数（保留最近 N 个版本）')
  process.exit(1)
}

const directory = resolve(values.from)
if (statSync(directory, { throwIfNoEntry: false })?.isDirectory() !== true) {
  console.error(`publish-cnb: --from 不是目录：${directory}`)
  process.exit(1)
}

const feedName = `${channel}.yml`
const files = readdirSync(directory).filter(name => REQUIRED.test(name) || OPTIONAL.test(name))
const feed = files.find(name => name === feedName)
if (feed === undefined) {
  console.error(`publish-cnb: 交付目录缺少 ${feedName}；打包时需设置 DOWNLOAD_PROD_ORIGIN 让 electron-builder 生成 feed`)
  process.exit(1)
}
const installer = files.find(name => name.endsWith('.exe') || name.endsWith('.dmg'))
if (installer === undefined) {
  console.error('publish-cnb: 交付目录缺少安装包')
  process.exit(1)
}

// 发布侧 fail-closed：签名客户端的更新链要求 feed 必须签名。缺 <feed>.sig 一律拒绝发布，
// 绝不把 unsigned feed 推上线（否则所有签名客户端会 fail-closed 拒绝更新）。
// 可选：配 FRONDOVA_RELEASE_PUBLIC_KEY 时额外对 feed 验签。
if (!files.includes(`${feedName}.sig`)) {
  console.error(`publish-cnb: 交付目录缺少 ${feedName}.sig —— 拒绝发布未签名 feed（签名客户端会 fail-closed）；请先 sign-release --dir <目录> --key <私钥>`)
  process.exit(1)
}
const feedPublicKey = process.env.FRONDOVA_RELEASE_PUBLIC_KEY?.trim()
if (feedPublicKey !== undefined && feedPublicKey !== '') {
  const pem = feedPublicKey.includes('-----BEGIN') ? feedPublicKey : readFileSync(feedPublicKey, 'utf8')
  if (!verifyFile(join(directory, feedName), pem)) {
    console.error(`publish-cnb: ${feedName} 签名校验失败（内容被改或公钥不匹配）；拒绝发布`)
    process.exit(1)
  }
}

const repo = values.repo
const baseUrl = values['base-url'] ?? `https://cnb.cool/${repo}/-/releases/download/${TAG}`
const dryRun = values['dry-run'] === true

console.log(`publish-cnb: 仓库 ${repo}  渠道 ${channel}  版本 ${values.version}  文件 ${files.length} 个${dryRun ? '（dry-run）' : ''}`)
// dry-run 仍读令牌：需要只读查询确认 Release 是否存在，但不发生任何写操作。
const token = readToken()
// 发布说明：让 CNB Release 页与 GitHub Release 展示同一份变更内容。
const notes = values['notes-file'] === undefined
  ? undefined
  : readFileSync(values['notes-file'], 'utf8').trim()

// 同版本 / 降级保护先于任何写操作：能幂等就跳过，冲突就报错。
const guard = await guardVersion(baseUrl, feedName, values.version, join(directory, installer))
if (guard === 'skip') {
  console.log('publish-cnb: 幂等完成（远端已是最新且字节一致）')
  process.exit(0)
}

const releaseId = await ensureRelease(token, repo, values.version, dryRun, notes === '' ? undefined : notes)
for (const name of files.sort()) {
  await uploadAsset(token, repo, releaseId, join(directory, name), name, dryRun)
}
if (dryRun) {
  console.log('publish-cnb: dry-run 完成，未写入任何远端对象')
} else {
  await verifyFeed(baseUrl, feedName, values.version, join(directory, installer))
  console.log(`publish-cnb: 已交付到 ${baseUrl}/`)
  // stable 更新通道必须始终可用：应用内「正式版」切换读取 stable.yml，缺失会报错。
  // 这里只在 stable.yml **不存在时** seed 当前 feed；已有 stable 永不被 nightly 覆盖，
  // 后续提升由 promote.mjs（默认 7 天门槛）维护。首次 seed 必须同时写签名。
  const privateKeyValue = process.env.FRONDOVA_RELEASE_PRIVATE_KEY?.trim()
  const privateKey = privateKeyValue === undefined || privateKeyValue === ''
    ? undefined
    : privateKeyValue.includes('-----BEGIN') ? privateKeyValue : readFileSync(resolve(privateKeyValue), 'utf8')
  await bootstrapStable(token, repo, releaseId, baseUrl, readFileSync(join(directory, feedName), 'utf8'), privateKey)
  if (values['no-prune'] !== true) await pruneOldVersions(token, repo, releaseId, keep)
}
