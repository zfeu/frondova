#!/usr/bin/env node
/**
 * 发布物签名校验（fail-closed）：目录里存在的每个更新 feed / SHA256SUMS 都必须有
 * 有效 `.sig`，否则以非零码退出。
 *
 * 与 `verify-release.mjs`（SHA256SUMS/BUILD-INFO 完整性校验）互补，不是替代。
 * 用途：发布后核验（postflight）与 CI 的「发布侧 fail-closed」——一旦启用签名，
 * 没签、签错、签后被改都会在这里当场失败，无需等用户上报。
 *
 * 用法：
 *   node product/release/verify-release-signatures.mjs --dir <交付目录> --pubkey <公钥PEM路径>
 *   node product/release/verify-release-signatures.mjs --dir .          # 公钥取 $FRONDOVA_RELEASE_PUBLIC_KEY（PEM 文本或路径）
 *   node product/release/verify-release-signatures.mjs --dir . --files nightly.yml
 *
 * 退出码：0 全部通过；1 有缺失或验签失败。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { verifyFile, fileSignaturePath } from './release-signature.mjs'

const TARGET = /^(?:develop|nightly|stable)(?:-mac)?\.ya?ml$|^SHA256SUMS\.txt$|^BUILD-INFO\.json$|^versions\.json$/u

/** 解析公钥：优先 --pubkey，其次环境变量（PEM 文本或路径）。 */
function resolvePublicKey(arg) {
  if (arg !== undefined) return readFileSync(resolve(arg), 'utf8')
  const fromEnv = process.env.FRONDOVA_RELEASE_PUBLIC_KEY?.trim()
  if (fromEnv === undefined || fromEnv === '') {
    throw new Error('verify-release-signatures: 缺少公钥；用 --pubkey <PEM 路径> 或设置 FRONDOVA_RELEASE_PUBLIC_KEY')
  }
  if (fromEnv.includes('-----BEGIN')) return fromEnv
  return readFileSync(resolve(fromEnv), 'utf8')
}

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    pubkey: { type: 'string' },
    files: { type: 'string' },
  },
})

if (values.dir === undefined) {
  console.error('用法: node product/release/verify-release-signatures.mjs --dir <交付目录> [--pubkey <公钥PEM>] [--files a.yml]')
  process.exit(1)
}

const directory = resolve(values.dir)
if (!existsSync(directory)) {
  console.error(`verify-release-signatures: 目录不存在：${directory}`)
  process.exit(1)
}

let publicKey
try {
  publicKey = resolvePublicKey(values.pubkey)
} catch (error) {
  console.error(`verify-release-signatures: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

// 显式指定 --files 时只验这些；否则验目录中所有存在的发布物。
const candidates = values.files === undefined
  ? ['develop.yml', 'nightly.yml', 'stable.yml', 'develop-mac.yml', 'nightly-mac.yml', 'stable-mac.yml', 'SHA256SUMS.txt', 'BUILD-INFO.json', 'versions.json'].filter(name => existsSync(join(directory, name)))
  : values.files.split(',').map(name => name.trim()).filter(Boolean)

if (candidates.length === 0) {
  console.error('verify-release-signatures: 目录中没有可校验的发布物（nightly/stable.yml、SHA256SUMS.txt、BUILD-INFO.json）')
  process.exit(1)
}

const failures = []
const passed = []
for (const name of candidates) {
  if (!TARGET.test(name)) { failures.push(`${name}: 不是可签的发布物类型`); continue }
  const path = join(directory, name)
  if (!existsSync(path)) { failures.push(`${name}: 文件不存在`); continue }
  if (!existsSync(join(directory, fileSignaturePath(name)))) { failures.push(`${name}: 缺少签名 ${fileSignaturePath(name)}`); continue }
  if (!verifyFile(path, publicKey)) { failures.push(`${name}: 验签失败（内容被改或公钥不匹配）`); continue }
  passed.push(name)
}

for (const name of passed) console.log(`verify-release-signatures: 通过 ${name}`)
if (failures.length > 0) {
  console.error(`verify-release-signatures: ${failures.length} 个发布物未通过签名校验（fail-closed）`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}
console.log(`verify-release-signatures: 全部通过（${passed.length} 个发布物签名有效）`)
