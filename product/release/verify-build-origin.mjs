#!/usr/bin/env node
/**
 * 发布前校验构建来源：确认"交付出去了什么、从哪个提交构建的"完全对得上。
 *
 * 为什么需要：版本号可以手滑重复、tag 可以打到错的提交、工作区可以是脏的。
 * 这些错误一旦发布，用户拿到的是"版本号说是 A、内容其实是 B"的产物，而且
 * 更新源会因此长期不一致。本脚本把这类错误在发布前挡下来。
 *
 * 检查项（任一不满足即失败）：
 *   1. BUILD-INFO 里的产品版本 == 本次要发布的版本；
 *   2. `dirty` 必须为 false —— 脏工作区构建出来的字节无法复现；
 *   3. BUILD-INFO 的 commit == tag `v<版本>` 指向的提交（tag 不存在时退化为 HEAD 并提示）；
 *   4. 交付目录里每个产物的 sha256 与 SHA256SUMS.txt 一致。
 *
 * 用法：node product/release/verify-build-origin.mjs --dir <交付目录> --version <版本>
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveGit } from '../gates/git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const GIT = resolveGit()

const { values } = parseArgs({
  options: { dir: { type: 'string' }, version: { type: 'string' } },
})

if (values.dir === undefined || values.version === undefined) {
  console.error('用法: node product/release/verify-build-origin.mjs --dir <交付目录> --version <版本>')
  process.exit(1)
}

const directory = resolve(values.dir)
const version = values.version
const failures = []

if (statSync(directory, { throwIfNoEntry: false })?.isDirectory() !== true) {
  console.error(`verify-build-origin: 交付目录不存在：${directory}`)
  process.exit(1)
}

// 1. BUILD-INFO 存在且可解析
const buildInfoPath = join(directory, 'BUILD-INFO.json')
if (!existsSync(buildInfoPath)) {
  console.error('verify-build-origin: 交付目录缺少 BUILD-INFO.json（publish 步骤未完成？）')
  process.exit(1)
}
const buildInfo = JSON.parse(readFileSync(buildInfoPath, 'utf8'))

// 2. 版本一致
const recordedVersion = buildInfo.product?.version
if (recordedVersion !== version) {
  failures.push(`BUILD-INFO 的产品版本是 ${String(recordedVersion)}，本次发布 ${version}`)
}

// 3. 干净构建
if (buildInfo.build?.git?.dirty !== false) {
  failures.push(`BUILD-INFO 记录 dirty=${String(buildInfo.build?.git?.dirty)}；发布必须来自干净工作区（字节才可复现）`)
}

// 4. 提交与 tag 对应
const recordedCommit = buildInfo.build?.git?.commit
if (typeof recordedCommit !== 'string' || recordedCommit.length < 7) {
  failures.push('BUILD-INFO 缺少 git.commit')
} else {
  if (GIT === undefined) {
    failures.push('找不到 git，无法校验 tag 与构建提交的对应关系')
  } else {
    const tag = `v${version}`
    const tagged = spawnSync(GIT, ['rev-list', '-n', '1', tag], { cwd: REPO_ROOT, encoding: 'utf8' })
    if (tagged.status !== 0) {
      // tag 尚未创建（例如手动 dry-run 发布）：退化为 HEAD 校验并提示。
      const head = spawnSync(GIT, ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' })
      const headSha = (head.stdout ?? '').trim()
      if (!headSha.startsWith(recordedCommit.slice(0, 12))) {
        failures.push(`tag ${tag} 不存在，且构建提交 ${recordedCommit.slice(0, 12)} 不是当前 HEAD ${headSha.slice(0, 12)}`)
      } else {
        console.log(`verify-build-origin: 提示——tag ${tag} 尚未创建，已按 HEAD 校验通过（正式发布应由 tag 触发）`)
      }
    } else {
      const tagSha = (tagged.stdout ?? '').trim()
      if (!tagSha.startsWith(recordedCommit.slice(0, 12)) && !recordedCommit.startsWith(tagSha.slice(0, 12))) {
        failures.push(`tag ${tag} 指向 ${tagSha.slice(0, 12)}，但产物由 ${recordedCommit.slice(0, 12)} 构建`)
      }
    }
  }
}

// 5. 产物与校验和一致
const sumsPath = join(directory, 'SHA256SUMS.txt')
if (!existsSync(sumsPath)) {
  failures.push('交付目录缺少 SHA256SUMS.txt')
} else {
  for (const line of readFileSync(sumsPath, 'utf8').split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64})\s{2}(.+)$/u.exec(line.trim())
    if (match === null) continue
    const [, expected, name] = match
    const filePath = join(directory, name)
    if (!existsSync(filePath)) { failures.push(`SHA256SUMS 列出的 ${name} 不在交付目录`); continue }
    const actual = createHash('sha256').update(readFileSync(filePath)).digest('hex')
    if (actual !== expected) failures.push(`${name} 的 sha256 与 SHA256SUMS 不一致`)
  }
}

if (failures.length > 0) {
  console.error(`verify-build-origin: ${String(failures.length)} 处构建来源问题，拒绝发布`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(`verify-build-origin: 通过（版本 ${version}，提交 ${String(recordedCommit).slice(0, 12)}，干净工作区，校验和一致）`)
