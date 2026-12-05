#!/usr/bin/env node
/**
 * 本地交付镜像：把 CI 发布到 CNB 更新源的版本资产回落到本地交付区
 * （`frondova-release/preview/<版本>/`），并按 runbook 契约逐字节校验。
 *
 * 为什么需要：runbook 的交付目录契约（SHA256SUMS / BUILD-INFO / verify-release）
 * 原本假设「本地构建」；CI 发版之后（0.1.54 起），本地交付区就没有新版本——离线
 * 安装、rollback、复核都缺一份对得上的拷贝。本工具把「远端已统一」回落到本地。
 *
 * 校验链（fail-closed）：
 *   1. 从 feed 拉 SHA256SUMS.txt 并以它为下载清单（只含当前版本覆盖的文件，
 *      保证 verify-release 的「SHA256SUMS 覆盖目录内全部文件」契约成立）；
 *   2. 每个文件下载后逐一比对 SHA-256；
 *   3. BUILD-INFO.json 的 product.version 必须等于请求版本；
 *   4. 交由 `verify-release.mjs` 做最终目录校验（脚本末尾自动调用）。
 *
 * 历史版本（早于当前 feed 覆盖范围的安装包）：远端不再提供其 SBOM/BUILD-INFO/
 * SHA256SUMS，无法取得远端背书——用 `--archive` 落到 `frondova-release/archive/<版本>/`，
 * 并生成 **本机计算** 的 SHA256SUMS.local.txt（明确标注 unattested，不冒充远端背书）。
 *
 * 用法：
 *   node product/release/sync-delivery.mjs --version 0.1.57
 *   node product/release/sync-delivery.mjs --version 0.1.56 --archive
 * 选项：--base-url <平铺 feed 基址>（默认 CNB latest）、--dir <目标目录>、--repo <owner/name>
 */

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DEFAULT_REPO = 'frondova/desktop-releases'

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    repo: { type: 'string' },
    'base-url': { type: 'string' },
    dir: { type: 'string' },
    archive: { type: 'boolean', default: false },
  },
})
if (values.version === undefined) {
  console.error('用法：node product/release/sync-delivery.mjs --version <版本> [--archive] [--base-url <基址>] [--dir <目录>]')
  process.exit(1)
}
const version = values.version
const repo = values.repo ?? DEFAULT_REPO
const baseUrl = values['base-url'] ?? `https://cnb.cool/${repo}/-/releases/download/latest`
const defaultDir = values.archive
  ? join(REPO_ROOT, '..', 'frondova-release', 'archive', version)
  : join(REPO_ROOT, '..', 'frondova-release', 'preview', version)
const targetDir = resolve(values.dir ?? defaultDir)

/** 流式下载并计算 SHA-256（大文件不整体进内存）。 */
async function download(url, destination) {
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000), redirect: 'follow' })
  if (!response.ok || response.body === null) throw new Error(`HTTP ${String(response.status)} ${url}`)
  const partial = `${destination}.part`
  const hash = createHash('sha256')
  let bytes = 0
  const handle = openSync(partial, 'w')
  try {
    for await (const chunk of response.body) {
      hash.update(chunk)
      writeSync(handle, chunk)
      bytes += chunk.length
    }
  } finally {
    closeSync(handle)
  }
  renameSync(partial, destination)
  return { bytes, sha256: hash.digest('hex') }
}

/** 计算本地文件 SHA-256。 */
function fileSha256(path) {
  const hash = createHash('sha256')
  const handle = openSync(path, 'r')
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024)
  try {
    for (;;) {
      const read = readSync(handle, buffer, 0, buffer.length, null)
      if (read === 0) break
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(handle)
  }
  return hash.digest('hex')
}

mkdirSync(targetDir, { recursive: true })

if (values.archive) {
  // 历史版本：远端只保留安装包本体（SBOM/BUILD-INFO/SHA256SUMS 已被新版本覆盖）。
  const files = [`Frondova-${version}-win-x64.exe`, `Frondova-${version}-win-x64.exe.blockmap`]
  const sumsLines = []
  for (const name of files) {
    const destination = join(targetDir, name)
    console.log(`sync-delivery: 下载 ${name} …`)
    const { bytes, sha256 } = await download(`${baseUrl}/${name}`, destination)
    console.log(`  ✓ ${name} ${(bytes / 1048576).toFixed(1)} MB ${sha256.slice(0, 16)}…`)
    sumsLines.push(`${sha256}  ${name}`)
  }
  writeSyncFile: {
    const handle = openSync(join(targetDir, 'SHA256SUMS.local.txt'), 'w')
    try { writeSync(handle, `${sumsLines.join('\n')}\n`) } finally { closeSync(handle) }
  }
  console.log('sync-delivery: 已落到 archive（哈希为本机计算，unattested；远端已不再为该版本提供 BUILD-INFO/SBOM）')
  process.exit(0)
}

// 现役版本：以远端 SHA256SUMS 为清单下载并校验。
const sumsText = await (await fetch(`${baseUrl}/SHA256SUMS.txt`, { signal: AbortSignal.timeout(30_000), redirect: 'follow' })).text()
const expected = new Map()
for (const line of sumsText.split(/\r?\n/u)) {
  const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line.trim())
  if (match !== null) expected.set(match[2], match[1])
}
if (expected.size === 0) {
  console.error('sync-delivery: 远端 SHA256SUMS.txt 为空或格式异常——拒绝继续（fail-closed）')
  process.exit(1)
}
if (!expected.has(`Frondova-${version}-win-x64.exe`)) {
  console.error(`sync-delivery: 远端 SHA256SUMS 未覆盖 ${version} 的安装包（该版本可能已不是现役）——历史版本请加 --archive`)
  process.exit(1)
}

for (const [name, sha256] of expected) {
  const destination = join(targetDir, name)
  if (existsSync(destination) && fileSha256(destination) === sha256) {
    console.log(`sync-delivery: ${name} 已存在且哈希一致，跳过`)
    continue
  }
  if (existsSync(destination)) rmSync(destination, { force: true })
  console.log(`sync-delivery: 下载 ${name} …`)
  const downloaded = await download(`${baseUrl}/${name}`, destination)
  if (downloaded.sha256 !== sha256) {
    console.error(`sync-delivery: 哈希不一致 ${name}（期望 ${sha256}，实际 ${downloaded.sha256}）——删除并失败`)
    rmSync(destination, { force: true })
    process.exit(1)
  }
  console.log(`  ✓ ${name} ${(downloaded.bytes / 1048576).toFixed(1)} MB ${sha256.slice(0, 16)}…`)
}

// 清单文件本身也落盘（verify-release 契约：SHA256SUMS 覆盖目录内除自身外的全部文件）。
writeFileSync(join(targetDir, 'SHA256SUMS.txt'), sumsText)

const buildInfo = JSON.parse(readFileSync(join(targetDir, 'BUILD-INFO.json'), 'utf8'))
if (buildInfo?.product?.version !== version) {
  console.error(`sync-delivery: BUILD-INFO 版本（${String(buildInfo?.product?.version)}）与请求 ${version} 不一致`)
  process.exit(1)
}

console.log(`sync-delivery: 目录 ${targetDir}`)
const verify = spawnSync(process.execPath, [join(REPO_ROOT, 'product', 'release', 'verify-release.mjs'), '--dir', targetDir], { stdio: 'inherit' })
process.exit(verify.status ?? 1)
