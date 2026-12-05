#!/usr/bin/env node
/**
 * 上游新版本监控：从 stdin 读上游 `dsh-v*` tag 列表，若有比当前基线更新的
 * rc/stable（排除 alpha / beta 预发布）则打印该 tag，否则不打印（空）。
 *
 * 用途：frondova-upstream-sync 的检测步骤用它选取候选版本（有则进入自动同步流程，
 * 无则静默结束）；口径与基线一致（`product/version.json` 的 upstream.tag）。
 *
 * 用法：git -C <上游镜像> tag --list 'dsh-v*' | node product/release/upstream-watch.mjs
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const baseline = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8')).upstream.tag

/**
 * 解析 `dsh-vX.Y.Z[-pre]` 为可比较结构。
 * @param version 形如 `dsh-v0.2.2-rc.5` 或 `dsh-v0.2.2` 的 tag。
 * @returns 核心数字段与预发布标识（正式版为 undefined）。
 */
function parse(version) {
  const [core, ...rest] = version.replace(/^dsh-v/u, '').split('-')
  return { core: core.split('.').map(Number), pre: rest.length > 0 ? rest.join('-') : undefined }
}

/**
 * 按语义版本比较：核心数字优先，同核心下正式版高于预发布，预发布按自然序。
 * @param a 版本 tag。
 * @param b 版本 tag。
 * @returns 负数表示 a<b。
 */
function compare(a, b) {
  const left = parse(a), right = parse(b)
  for (let index = 0; index < 3; index += 1) {
    const diff = (left.core[index] ?? 0) - (right.core[index] ?? 0)
    if (diff !== 0) return diff
  }
  if (left.pre === undefined && right.pre !== undefined) return 1
  if (left.pre !== undefined && right.pre === undefined) return -1
  if (left.pre === undefined && right.pre === undefined) return 0
  return left.pre.localeCompare(right.pre, 'en', { numeric: true })
}

const tags = readFileSync(0, 'utf8').split('\n').map(line => line.trim())
  .filter(tag => /^dsh-v\d+\.\d+\.\d+/u.test(tag) && !/alpha|beta/iu.test(tag))
if (tags.length === 0) {
  console.error(`upstream-watch: 上游无 rc/stable tag（基线 ${baseline}）`)
  process.exit(0)
}
const newest = tags.sort((a, b) => compare(b, a))[0]
if (compare(newest, baseline) > 0) {
  console.log(newest)
  console.error(`upstream-watch: 发现更新的 rc/stable ${newest}（基线 ${baseline}）`)
} else {
  console.error(`upstream-watch: 基线 ${baseline} 已是最新 rc/stable`)
}
