#!/usr/bin/env node
/**
 * 签发发布物：对交付目录里的更新 feed 与 SHA256SUMS 生成 `.sig`。
 *
 * 这是「自持密钥 + 与发布权限分离」的发布侧：私钥由发布流水线从受保护 secret
 * 注入，**绝不进入仓库、产物或日志**。构建步骤只产出未签名的 feed/清单，发布
 * 流水线随后完成签名。
 *
 * 用法：
 *   node product/release/sign-release.mjs --dir <交付目录> --key <私钥PEM路径>
 *   node product/release/sign-release.mjs --dir <交付目录>          # 私钥取 $FRONDOVA_RELEASE_PRIVATE_KEY（PEM 文本或路径）
 *   node product/release/sign-release.mjs --dir . --files nightly.yml,SHA256SUMS.txt
 *
 * 默认签名对象：`nightly*.yml` / `stable*.yml` / `SHA256SUMS.txt` / `BUILD-INFO.json` / `versions.json`（存在即签）。
 * 已存在的 `.sig` 会被覆盖（同一文件只能有一个当前签名）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { signFile, fileSignaturePath } from './release-signature.mjs'

const TARGET = /^(?:develop|nightly|stable)(?:-mac)?\.ya?ml$|^SHA256SUMS\.txt$|^BUILD-INFO\.json$|^versions\.json$/u

/** 解析私钥：优先 --key 文件，其次环境变量（PEM 文本或路径）。 */
function resolvePrivateKey(arg) {
  if (arg !== undefined) return readFileSync(resolve(arg), 'utf8')
  const fromEnv = process.env.FRONDOVA_RELEASE_PRIVATE_KEY?.trim()
  if (fromEnv === undefined || fromEnv === '') {
    throw new Error('sign-release: 缺少私钥；用 --key <PEM 路径> 或设置 FRONDOVA_RELEASE_PRIVATE_KEY')
  }
  if (fromEnv.includes('-----BEGIN')) return fromEnv
  return readFileSync(resolve(fromEnv), 'utf8')
}

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    key: { type: 'string' },
    files: { type: 'string' },
  },
})

if (values.dir === undefined) {
  console.error('用法: node product/release/sign-release.mjs --dir <交付目录> [--key <私钥PEM>] [--files a.yml,b.txt]')
  process.exit(1)
}

const directory = resolve(values.dir)
if (!existsSync(directory)) {
  console.error(`sign-release: 目录不存在：${directory}`)
  process.exit(1)
}

const requested = values.files === undefined ? undefined : values.files.split(',').map(name => name.trim()).filter(Boolean)
const targets = requested ?? ['develop.yml', 'nightly.yml', 'stable.yml', 'develop-mac.yml', 'nightly-mac.yml', 'stable-mac.yml', 'SHA256SUMS.txt', 'BUILD-INFO.json', 'versions.json']

let privateKey
try {
  privateKey = resolvePrivateKey(values.key)
} catch (error) {
  console.error(`sign-release: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const signed = []
const missing = []
for (const name of targets) {
  if (!TARGET.test(name)) {
    console.error(`sign-release: 拒绝签名非发布物 ${name}（只签 feed、SHA256SUMS、BUILD-INFO 与 versions.json）`)
    process.exit(1)
  }
  const path = join(directory, name)
  if (!existsSync(path)) { missing.push(name); continue }
  const sig = signFile(path, privateKey)
  signed.push(`${name} → ${fileSignaturePath(name)}`)
}

if (signed.length === 0) {
  console.error(`sign-release: 没有可签名文件（期望：nightly/stable.yml、SHA256SUMS.txt、BUILD-INFO.json）`)
  process.exit(1)
}
for (const line of signed) console.log(`sign-release: 已签名 ${line}`)
if (missing.length > 0) console.log(`sign-release: 跳过不存在 ${missing.join(', ')}`)
