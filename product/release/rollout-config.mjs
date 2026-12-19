#!/usr/bin/env node
/**
 * 生成并发布签名 rollout 配置：按版本/渠道放量或启用 kill switch。
 *
 * 客户端在安装更新前拉取 `rollout.json` + `.sig`，验签后按本机分桶决定是否允许安装；
 * 配置缺失/无效/验签失败一律放行（fail-safe），避免控制面故障阻断更新。
 *
 * 用法：
 *   node product/release/rollout-config.mjs --version 0.1.62 --percent 10
 *   node product/release/rollout-config.mjs --version 0.1.62 --enabled false   # kill switch
 *   [--channel develop] [--repo frondova/desktop-releases] [--key <PEM 路径>]
 *   [--out <目录>]（只写本地不发布时配合 --dry-run）
 *
 * 私钥：--key 或 $FRONDOVA_RELEASE_PRIVATE_KEY；CNB 令牌：仅 $CNB_TOKEN。
 */

import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { signBytes, verifyBytes } from './release-signature.mjs'

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    percent: { type: 'string', default: '100' },
    enabled: { type: 'string', default: 'true' },
    channel: { type: 'string', default: 'develop' },
    repo: { type: 'string', default: 'frondova/desktop-releases' },
    key: { type: 'string' },
    out: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
})

if (values.version === undefined || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(values.version)) {
  console.error('用法: node product/release/rollout-config.mjs --version <版本> [--percent 0-100] [--enabled true|false] [--channel develop|nightly|stable] [--dry-run]')
  process.exit(1)
}
const percent = Number(values.percent)
if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
  console.error(`rollout-config: --percent 必须是 0..100 的整数：${values.percent}`)
  process.exit(1)
}
if (values.enabled !== 'true' && values.enabled !== 'false') {
  console.error(`rollout-config: --enabled 只能是 true/false：${values.enabled}`)
  process.exit(1)
}
if (values.channel !== 'develop' && values.channel !== 'nightly' && values.channel !== 'stable') {
  console.error(`rollout-config: --channel 只能是 develop/nightly/stable：${values.channel}`)
  process.exit(1)
}

function privateKey() {
  const fromArg = values.key
  const fromEnv = process.env.FRONDOVA_RELEASE_PRIVATE_KEY?.trim()
  const value = fromArg ?? fromEnv
  if (value === undefined || value === '') throw new Error('缺少私钥：--key <PEM 路径> 或 $FRONDOVA_RELEASE_PRIVATE_KEY')
  return value.includes('-----BEGIN') ? value : readFileSync(resolve(value), 'utf8')
}

function token() {
  const value = process.env.CNB_TOKEN?.trim()
  if (value === undefined || value === '') throw new Error('缺少 CNB 令牌：设置 CNB_TOKEN')
  return value
}

async function api(authToken, path, options = {}) {
  const { method = 'GET', body } = options
  const headers = { Authorization: `Bearer ${authToken}`, Accept: 'application/json', 'User-Agent': 'frondova-release' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`https://api.cnb.cool${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  return { status: response.status, text, json: text === '' ? undefined : JSON.parse(text) }
}

async function uploadAsset(authToken, repo, releaseId, filePath, name) {
  const size = statSync(filePath).size
  const target = await api(authToken, `/${repo}/-/releases/${releaseId}/asset-upload-url`, {
    method: 'POST', body: { asset_name: name, size, overwrite: true },
  })
  if (target.status !== 201 || typeof target.json?.upload_url !== 'string') {
    throw new Error(`申请上传地址失败 ${target.status} ${target.text.slice(0, 160)}`)
  }
  const put = await fetch(target.json.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
    body: Readable.toWeb(createReadStream(filePath)),
    duplex: 'half',
    signal: AbortSignal.timeout(120_000),
  })
  if (!put.ok) throw new Error(`上传 ${name} 失败 ${put.status}`)
  const verified = await api(authToken, new URL(target.json.verify_url).pathname, { method: 'POST' })
  if (verified.status !== 200) throw new Error(`确认 ${name} 失败 ${verified.status}`)
  console.log(`rollout-config: 已上传 ${name}`)
}

async function main() {
  const key = privateKey()
  const config = {
    schemaVersion: 1,
    channel: values.channel,
    targetVersion: values.version,
    enabled: values.enabled === 'true',
    percent,
    updatedAt: new Date().toISOString(),
  }
  const bytes = Buffer.from(`${JSON.stringify(config, null, 2)}\n`)
  const signature = signBytes(bytes, key)
  const publicKey = (process.env.FRONDOVA_RELEASE_PUBLIC_KEY ?? '').trim()
  if (publicKey !== '' && !verifyBytes(bytes, signature, publicKey)) throw new Error('本地验签失败：公钥与私钥不匹配')

  const out = values.out === undefined ? process.cwd() : resolve(values.out)
  mkdirSync(out, { recursive: true })
  const configPath = join(out, 'rollout.json')
  const sigPath = join(out, 'rollout.json.sig')
  writeFileSync(configPath, bytes)
  writeFileSync(sigPath, `${signature}\n`)
  console.log(`rollout-config: 已生成 ${configPath}（版本 ${values.version}，渠道 ${values.channel}，${config.enabled ? `${percent}%` : '已关闭'}）`)
  if (values['dry-run']) return

  const authToken = token()
  const release = await api(authToken, `/${values.repo}/-/releases/tags/latest`)
  if (release.status !== 200 || release.json?.id === undefined) throw new Error(`读取 CNB latest Release 失败：${release.status}`)
  const releaseId = String(release.json.id)
  await uploadAsset(authToken, values.repo, releaseId, configPath, 'rollout.json')
  await uploadAsset(authToken, values.repo, releaseId, sigPath, 'rollout.json.sig')
  console.log('rollout-config: 发布完成（客户端下次安装前生效）')
}

main().catch(error => {
  console.error(`rollout-config: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
