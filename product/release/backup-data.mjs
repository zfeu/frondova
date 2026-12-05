#!/usr/bin/env node
/**
 * 数据根备份：把产品数据根复制到独立备份目录，并生成清单。
 *
 * 升级/回滚前先备份，避免 profile、插件配置与工作区数据在版本切换中丢失。
 * 只复制、不删除、不覆盖已有备份；目标目录已存在时直接失败。
 *
 * 用法：node product/release/backup-data.mjs [--data <dir>] [--out <dir>] [--dry-run]
 * 默认数据根：%APPDATA%\frondova\home（Windows）、
 *             ~/Library/Application Support/frondova/home（macOS）、
 *             $XDG_DATA_HOME/frondova/home（Linux）。
 * 默认备份根：~/frondova-backups/frondova-backup-<时间戳>。
 */

import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')

const flagValue = flag => {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}
const dryRun = process.argv.includes('--dry-run')
const dataArg = flagValue('--data') ?? process.env.FRONDOVA_DATA_ROOT

/**
 * 默认数据根：与 apps/desktop/src/paths.ts 的 applyProductHome 保持一致。
 * @returns 数据根绝对路径。
 */
function defaultDataRoot() {
  if (dataArg !== undefined) return resolve(dataArg)
  if (process.platform === 'win32') return join(process.env.APPDATA ?? homedir(), 'frondova', 'home')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'frondova', 'home')
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'frondova', 'home')
}

const source = defaultDataRoot()
if (statSync(source, { throwIfNoEntry: false })?.isDirectory() !== true) {
  console.error(`backup-data: 数据根不存在或不是目录：${source}`)
  process.exit(1)
}

const stamp = new Date().toISOString().replace(/[-:]/gu, '').replace(/\..+$/u, '').replace('T', '-')
const target = resolve(flagValue('--out') ?? join(homedir(), 'frondova-backups', `frondova-backup-${stamp}`))
const sourceResolved = resolve(source)
if (target === sourceResolved || target.startsWith(`${sourceResolved}\\`) || target.startsWith(`${sourceResolved}/`)) {
  console.error('backup-data: 备份目录不能位于数据根内部')
  process.exit(1)
}
if (statSync(target, { throwIfNoEntry: false }) !== undefined) {
  console.error(`backup-data: 备份目录已存在，拒绝覆盖：${target}`)
  process.exit(1)
}

/**
 * 统计目录内文件数与字节数。
 * @param root - 目录。
 * @returns 统计结果。
 */
function measure(root) {
  let files = 0
  let bytes = 0
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const nested = measure(path)
      files += nested.files
      bytes += nested.bytes
    } else if (entry.isFile()) {
      files += 1
      bytes += statSync(path).size
    }
  }
  return { files, bytes }
}

const stats = measure(source)
const productVersion = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8')).version
if (dryRun) {
  console.log(`backup-data: dry-run（${stats.files} 个文件，${stats.bytes} 字节）`)
  console.log(`  from: ${source}`)
  console.log(`  to:   ${target}`)
  process.exit(0)
}

mkdirSync(dirname(target), { recursive: true })
cpSync(source, target, { recursive: true, errorOnExist: true })
const manifest = {
  schema: 1,
  productVersion,
  timestamp: new Date().toISOString(),
  source,
  target,
  files: stats.files,
  bytes: stats.bytes,
}
writeFileSync(join(target, 'BACKUP-MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`backup-data: 已备份 ${stats.files} 个文件（${stats.bytes} 字节）到 ${target}`)
