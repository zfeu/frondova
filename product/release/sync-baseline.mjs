#!/usr/bin/env node
/**
 * 同步合并后的基线推进：把 `product/version.json` 的 upstream.tag / upstream.commit
 * 与 engine 指向新合并的上游 tag。
 *
 * 为什么要有这一步：合并上游 tag 后，引擎清单（packages/* 等）已是新版本，而
 * 产品版本源仍指向旧基线——verify-version 会判不一致。本脚本只改唯一源的三处
 * 字段；引擎清单的写回由紧随其后的 `version.mjs --sync` 完成（单一职责）。
 *
 * 用法：
 *   node product/release/sync-baseline.mjs --tag dsh-vX.Y.Z[-rc.N] --commit <40hex>
 *   node product/release/sync-baseline.mjs --tag … --commit … --check   # 只演练不写
 * 退出码：0=成功（含无变化）；1=参数/格式错误。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const VERSION_FILE = join(REPO_ROOT, 'product', 'version.json')

/**
 * 读取 --key value 形式的参数。
 * @param key 参数名。
 * @returns 参数值；缺省为 undefined。
 */
function flagValue(key) {
  const index = process.argv.indexOf(key)
  return index !== -1 ? process.argv[index + 1] : undefined
}

const tag = flagValue('--tag')
const commit = flagValue('--commit')
const checkOnly = process.argv.includes('--check')
const TAG_PATTERN = /^dsh-v\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/u
const COMMIT_PATTERN = /^[0-9a-f]{40}$/u

if (tag === undefined || commit === undefined) {
  console.error('用法：node product/release/sync-baseline.mjs --tag dsh-vX.Y.Z[-rc.N] --commit <40hex> [--check]')
  process.exit(1)
}
if (!TAG_PATTERN.test(tag)) {
  console.error(`sync-baseline: tag 格式非法（须形如 dsh-v0.2.2-rc.6）：${tag}`)
  process.exit(1)
}
if (!COMMIT_PATTERN.test(commit)) {
  console.error(`sync-baseline: commit 须为 40 位小写十六进制：${commit}`)
  process.exit(1)
}

const engine = tag.replace(/^dsh-v/u, '')
const record = JSON.parse(readFileSync(VERSION_FILE, 'utf8'))
const changes = []
if (record.upstream?.tag !== tag) changes.push(`upstream.tag: ${String(record.upstream?.tag)} → ${tag}`)
if (record.upstream?.commit !== commit) changes.push(`upstream.commit: ${String(record.upstream?.commit)} → ${commit}`)
if (record.engine !== engine) changes.push(`engine: ${String(record.engine)} → ${engine}`)

if (changes.length === 0) {
  console.log(`sync-baseline: 基线已是 ${tag}，无需变更`)
  process.exit(0)
}
for (const change of changes) console.log(`sync-baseline: ${change}`)
if (checkOnly) {
  console.log('sync-baseline: --check 演练模式，未写入')
  process.exit(0)
}

record.engine = engine
record.upstream = { tag, commit }
writeFileSync(VERSION_FILE, `${JSON.stringify(record, null, 2)}\n`)
console.log('sync-baseline: 已写入 product/version.json（engine 清单写回请执行 version.mjs --sync）')
