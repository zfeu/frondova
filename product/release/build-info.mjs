#!/usr/bin/env node
/**
 * 构建来源清单 BUILD-INFO.json。
 *
 * 每个交付版本随附一份机器可读的构建来源：产品版本、上游基线与 commit、本仓 git
 * 提交/分支/工作区是否干净、Node/平台/架构、以及交付文件的大小与 SHA256。它不替代
 * SHA256SUMS，而是让「这个安装包从哪来、由什么构建、包含哪些文件」可被审计与回溯。
 *
 * 用法：node product/release/build-info.mjs --out <file> [--artifacts <dir>] [--extra <file> ...]
 * 时间戳可用 SOURCE_DATE_EPOCH 固定，便于可复现构建。
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from '../gates/git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const version = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8'))

const values = flag => {
  const out = []
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === flag && process.argv[index + 1] !== undefined) out.push(process.argv[index + 1])
  }
  return out
}
const outArg = values('--out')[0]
const artifactDirArg = values('--artifacts')[0]
const extraArgs = values('--extra')

const GIT = resolveGit()
/**
 * 运行 git 并返回 stdout；git 不可用或命令失败时返回 undefined。
 * @param args - git 参数。
 * @returns 输出或 undefined。
 */
function git(args) {
  if (GIT === undefined) return undefined
  try {
    return execFileSync(GIT, args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
}

const commit = git(['rev-parse', 'HEAD'])
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
const status = git(['status', '--porcelain'])
// Prefer an explicit reproducible epoch; otherwise use the commit timestamp so
// rebuilding the same tagged commit does not invent a new source timestamp.
const commitTimestamp = git(['show', '-s', '--format=%ct', 'HEAD'])
const timestamp = process.env.SOURCE_DATE_EPOCH !== undefined && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH)
  ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
  : commitTimestamp !== undefined && /^\d+$/.test(commitTimestamp)
    ? new Date(Number(commitTimestamp) * 1000).toISOString()
    : new Date().toISOString()

const artifactFiles = []
if (artifactDirArg !== undefined) {
  const directory = resolve(artifactDirArg)
  for (const name of readdirSync(directory).sort()) {
    if (name === 'BUILD-INFO.json' || name === 'SHA256SUMS.txt') continue
    const path = join(directory, name)
    if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) continue
    artifactFiles.push(path)
  }
}
for (const extra of extraArgs) {
  const path = resolve(extra)
  if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    console.error(`build-info: --extra 文件不存在：${path}`)
    process.exit(1)
  }
  artifactFiles.push(path)
}

const unique = new Map()
for (const path of artifactFiles) {
  const bytes = readFileSync(path)
  unique.set(basename(path), {
    file: basename(path),
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
}

const info = {
  schema: 1,
  product: { name: 'Frondova', version: version.version },
  engine: version.engine,
  upstream: version.upstream,
  build: {
    timestamp,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    git: {
      commit: commit ?? null,
      branch: branch ?? null,
      dirty: status !== undefined && status !== '',
    },
  },
  artifacts: [...unique.values()].sort((a, b) => a.file.localeCompare(b.file)),
}

const json = `${JSON.stringify(info, null, 2)}\n`
if (outArg !== undefined) {
  writeFileSync(resolve(outArg), json)
  console.log(`build-info: 已写入 ${resolve(outArg)}（${String(info.artifacts.length)} 个文件）`)
} else {
  process.stdout.write(json)
}
