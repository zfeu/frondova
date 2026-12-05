#!/usr/bin/env node
/**
 * 生成 CycloneDX 1.5 SBOM（依赖清单）。
 *
 * 从 pnpm-lock.yaml 的 packages 段提取 npm 依赖名与版本，生成随 Release 附带的
 * SBOM.cdx.json。只解析锁文件的顶层包键，不解析 YAML 结构；版本、来源与完整性
 * 仍以 pnpm-lock.yaml 为准。包集模式会携带并输出包 manifest 的 license，SPDX
 * 简单 id 写成 CycloneDX license.id，其余（含缺失）写成可审计的 license.name。
 *
 * 用法：node product/release/sbom.mjs [--out <file>] [--package-set <desktop-packages.json>]
 * 时间戳可用 SOURCE_DATE_EPOCH 固定，便于可复现构建。
 *
 * `--package-set` 指向桌面核心包集描述（desktop-packages.json）时，组件列表来自
 * 实际安装包选中的包集，而不是整份工作区锁文件；scope 会写成
 * `desktop-package-set`。未提供时保留锁文件口径并明确标注 `workspace-lockfile`。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import spdxExpressionParse from 'spdx-expression-parse'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const lockPath = join(REPO_ROOT, 'pnpm-lock.yaml')
const version = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8'))

const flagValue = flag => {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}
const outArg = flagValue('--out')
const packageSetArg = flagValue('--package-set')

function npmPurl(name, versionText) {
  const purlName = name.startsWith('@') ? `%40${name.slice(1)}` : name
  return `pkg:npm/${purlName}@${versionText}`
}

/**
 * Convert one manifest license string into a CycloneDX license choice.
 * @param value - Package license field, when present.
 * @returns A single SPDX id when the expression is a simple id, otherwise a name.
 */
function licenseChoice(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return { license: { name: 'UNKNOWN' } }
  try {
    const parsed = spdxExpressionParse(text)
    if (typeof parsed.license === 'string') return { license: { id: parsed.license } }
  } catch {
    // Non-SPDX strings remain auditable as names rather than disappearing.
  }
  return { license: { name: text } }
}

function lockfileComponents() {
  const lines = readFileSync(lockPath, 'utf8').split(/\r?\n/)
  const rawKeys = []
  let inPackages = false
  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (!inPackages) continue
    if (/^\S/.test(line)) break
    const match = line.match(/^ {2}(?! )(?:'([^']+)'|"([^"]+)"|([^:][^:]*)):\s*$/)
    if (match !== null) rawKeys.push(match[1] ?? match[2] ?? match[3])
  }
  if (rawKeys.length === 0) throw new Error('pnpm-lock.yaml 的 packages 段为空或格式不可识别')
  const components = new Map()
  for (const raw of rawKeys) {
    const clean = raw.replace(/^\//, '').split('(')[0]
    if (clean.startsWith('file:') || clean.startsWith('link:') || clean.includes('://')) continue
    const at = clean.lastIndexOf('@')
    if (at <= 0) continue
    const name = clean.slice(0, at)
    const versionText = clean.slice(at + 1)
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(versionText)) continue
    const key = `${name}@${versionText}`
    if (!components.has(key)) components.set(key, {
      type: 'library',
      name,
      version: versionText,
      purl: npmPurl(name, versionText),
      licenses: [licenseChoice(undefined)],
    })
  }
  return [...components.values()]
}

function packageSetComponents(packageSetPath) {
  const value = JSON.parse(readFileSync(packageSetPath, 'utf8'))
  if (value === null || typeof value !== 'object' || value.schemaVersion !== 1 || !Array.isArray(value.packages)) {
    throw new Error(`${basename(packageSetPath)} 不是有效的桌面包集描述`)
  }
  const components = value.packages.map((entry) => {
    if (entry === null || typeof entry !== 'object'
      || typeof entry.name !== 'string' || typeof entry.version !== 'string') {
      throw new Error(`${basename(packageSetPath)} 包含无效包记录`)
    }
    if (entry.license !== undefined && (typeof entry.license !== 'string' || entry.license.trim() === '')) {
      throw new Error(`${basename(packageSetPath)} 的 ${entry.name} 包含非法 license 字段`)
    }
    const component = {
      type: 'library',
      name: entry.name,
      version: entry.version,
      purl: npmPurl(entry.name, entry.version),
      licenses: [licenseChoice(entry.license)],
    }
    if (typeof entry.integrity === 'string' && entry.integrity.startsWith('sha512-')) {
      const content = Buffer.from(entry.integrity.slice('sha512-'.length), 'base64').toString('hex')
      component.hashes = [{ alg: 'SHA-512', content }]
    }
    return component
  })
  if (components.length === 0) throw new Error(`${basename(packageSetPath)} 不含任何包`)
  return components
}

const components = packageSetArg === undefined
  ? lockfileComponents()
  : packageSetComponents(resolve(packageSetArg))
const sbomScope = packageSetArg === undefined ? 'workspace-lockfile' : 'desktop-package-set'
const sorted = components.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))
const epoch = process.env.SOURCE_DATE_EPOCH
const timestamp = epoch !== undefined && /^\d+$/.test(epoch)
  ? new Date(Number(epoch) * 1000).toISOString()
  : new Date().toISOString()
const properties = [
  { name: 'frondova:engine', value: version.engine },
  { name: 'frondova:upstream.tag', value: version.upstream.tag },
  { name: 'frondova:upstream.commit', value: version.upstream.commit },
  { name: 'frondova:sbomScope', value: sbomScope },
]
if (packageSetArg !== undefined) {
  properties.push({ name: 'frondova:packageSetFile', value: basename(resolve(packageSetArg)) })
}
const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    timestamp,
    tools: [{ vendor: 'Frondova', name: 'frondova-sbom', version: version.version }],
    component: {
      type: 'application',
      name: 'frondova',
      version: version.version,
    },
    properties,
  },
  components: sorted,
}

const json = `${JSON.stringify(sbom, null, 2)}\n`
if (outArg !== undefined) {
  writeFileSync(resolve(outArg), json)
  console.log(`sbom: 已写入 ${resolve(outArg)}（${String(sorted.length)} 个组件）`)
} else {
  process.stdout.write(json)
}
