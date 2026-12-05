#!/usr/bin/env node
/**
 * 交付目录完整性校验：对已下载/已生成的发布目录复核 SHA256SUMS 与 BUILD-INFO。
 *
 * 校验三件事：
 * 1. SHA256SUMS 覆盖目录内全部文件（除自身），且每个哈希与实际文件一致；
 * 2. BUILD-INFO.json 存在（可用 --allow-legacy 跳过旧版本），其 artifacts 列表的
 *    哈希与实际文件一致，且被 SHA256SUMS 覆盖；
 * 3. 目录中没有未登记的散落文件。
 *
 * 用法：node product/release/verify-release.mjs --dir <发布目录> [--allow-legacy]
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const flagValue = flag => {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}
const dirArg = flagValue('--dir')
if (dirArg === undefined) {
  console.error('verify-release: 缺少 --dir <发布目录>')
  process.exit(1)
}
const directory = resolve(dirArg)
const allowLegacy = process.argv.includes('--allow-legacy')
const sumsPath = join(directory, 'SHA256SUMS.txt')
if (statSync(sumsPath, { throwIfNoEntry: false })?.isFile() !== true) {
  console.error(`verify-release: 缺少 SHA256SUMS.txt：${directory}`)
  process.exit(1)
}

const failures = []
const sums = new Map()
for (const line of readFileSync(sumsPath, 'utf8').split(/\r?\n/)) {
  if (line.trim() === '') continue
  const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line)
  if (match === null) {
    failures.push(`SHA256SUMS 行格式非法：${line.slice(0, 120)}`)
    continue
  }
  if (sums.has(match[2])) failures.push(`SHA256SUMS 文件重复：${match[2]}`)
  sums.set(match[2], match[1])
}

const files = readdirSync(directory).filter(name => statSync(join(directory, name)).isFile())
for (const name of files) {
  if (name === 'SHA256SUMS.txt') continue
  if (!sums.has(name)) failures.push(`文件未被 SHA256SUMS 覆盖：${name}`)
}

for (const [name, expected] of sums) {
  const path = join(directory, name)
  if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    failures.push(`SHA256SUMS 指向的文件不存在：${name}`)
    continue
  }
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (actual !== expected) failures.push(`哈希不一致：${name}`)
}

const buildInfoPath = join(directory, 'BUILD-INFO.json')
if (statSync(buildInfoPath, { throwIfNoEntry: false })?.isFile() !== true) {
  if (!allowLegacy) failures.push('缺少 BUILD-INFO.json（旧版本可用 --allow-legacy 跳过）')
} else {
  try {
    const info = JSON.parse(readFileSync(buildInfoPath, 'utf8'))
    if (info?.schema !== 1) failures.push('BUILD-INFO.json schema 不是 1')
    if (typeof info?.product?.version !== 'string' || info.product.version === '') failures.push('BUILD-INFO.json 缺产品版本')
    if (!Array.isArray(info?.artifacts)) failures.push('BUILD-INFO.json 缺 artifacts 列表')
    for (const artifact of info?.artifacts ?? []) {
      const name = artifact?.file
      if (typeof name !== 'string' || name === '') {
        failures.push('BUILD-INFO.json 存在无文件名的 artifact')
        continue
      }
      if (!sums.has(name)) failures.push(`BUILD-INFO artifact 未被 SHA256SUMS 覆盖：${name}`)
      const path = join(directory, name)
      if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
        failures.push(`BUILD-INFO artifact 文件不存在：${name}`)
        continue
      }
      const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
      if (artifact?.sha256 !== actual) failures.push(`BUILD-INFO 哈希不一致：${name}`)
      if (artifact?.bytes !== statSync(path).size) failures.push(`BUILD-INFO 大小不一致：${name}`)
    }
  } catch (error) {
    failures.push(`BUILD-INFO.json 无法解析：${error instanceof Error ? error.message : String(error)}`)
  }
}

if (failures.length > 0) {
  console.error(`verify-release: ${String(failures.length)} 处问题（${directory}）`)
  for (const failure of failures.slice(0, 50)) console.error(`  ${failure}`)
  if (failures.length > 50) console.error(`  … 其余 ${String(failures.length - 50)} 处省略`)
  process.exit(1)
}

console.log(`verify-release: 通过（${String(files.filter(name => name !== 'SHA256SUMS.txt').length)} 个交付文件，SHA256SUMS 与 BUILD-INFO 一致）`)
