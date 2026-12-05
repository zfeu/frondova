#!/usr/bin/env node
/**
 * 产品版本与上游引擎版本的唯一源。
 *
 * 两条版本线必须分开：
 * - `engine`：上游 dsh 家族版本。上游的 release 校验要求 packages/* 与 apps/cli 等
 *   全部成员共享同一版本，因此它必须保持上游 tag 的版本，不能按产品节奏改。
 * - `version`：产品自己的发布版本。它只进入安装包名、应用内「关于」与安装信息，
 *   由 electron-builder 的 extraMetadata 写入打包清单，不参与引擎一致性校验。
 *
 * 用法：
 *   node product/release/version.mjs                打印两个版本
 *   node product/release/version.mjs --sync         把 engine 写回四份引擎清单
 *   node product/release/version.mjs --check        校验唯一源、清单与上游基线一致
 *   node product/release/version.mjs 0.1.41         切换产品版本
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 仓库根目录。 */
export const REPO_ROOT = resolve(HERE, '..', '..')

/** 唯一版本源。 */
export const VERSION_FILE = join(REPO_ROOT, 'product', 'version.json')

/** 白名单基线清单（用于交叉校验上游 tag）。 */
const ALLOWLIST_FILE = join(REPO_ROOT, 'product', 'gates', 'allowlist.json')

/**
 * 必须与引擎版本一致的清单：上游打包链的版本一致性检查覆盖这四处。
 * packages/* 的全部成员由上游 release 校验负责，这里不改写。
 */
export const ENGINE_MANIFESTS = [
  'package.json',
  'apps/desktop/package.json',
  'apps/cli/package.json',
  'apps/desktop-host/package.json',
]

/**
 * 必须与产品版本一致的自有包清单：pack-product 把它们打进交付 tarball，
 * 版本漂移会让 tarball 文件名与产品版本脱钩。
 */
export const PRODUCT_MANIFESTS = [
  'product/brand/package.json',
  'product/composition/package.json',
]

/**
 * 校验并规范化一个版本。
 * @param value - 待校验的版本字符串。
 * @param label - 出错时的字段名。
 * @returns semver 规范化后的版本。
 * @throws 版本非法、含 build metadata 或缺失时。
 */
function normalizeVersion(value, label) {
  // 严格 semver 校验（与 semver 包的默认严格模式等价：禁止前导零、数字段必须存在）。
  // 这里不引入 semver 依赖：快速门禁必须零依赖安装才能在 CI 上秒级运行。
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value)
  if (match === null) throw new Error(`${label} ${JSON.stringify(value)} 不是合法 semver`)
  // electron-updater 用 semver 比较安装版本；build metadata 不参与优先级，会让两次构建相等。
  if (match[5] !== undefined) throw new Error(`${label} ${JSON.stringify(value)} 不能携带 build metadata`)
  return match[4] === undefined ? `${match[1]}.${match[2]}.${match[3]}` : `${match[1]}.${match[2]}.${match[3]}-${match[4]}`
}

/**
 * 读取唯一版本源。
 * @returns 版本记录（产品版本、引擎版本与上游基线）。
 */
export function readVersionRecord() {
  const record = JSON.parse(readFileSync(VERSION_FILE, 'utf8'))
  if (typeof record !== 'object' || record === null) throw new Error('product/version.json 必须是对象')
  if (typeof record.version !== 'string') throw new Error('product/version.json 缺少 version')
  if (typeof record.engine !== 'string') throw new Error('product/version.json 缺少 engine')
  const upstream = record.upstream
  if (typeof upstream !== 'object' || upstream === null
    || typeof upstream.tag !== 'string' || typeof upstream.commit !== 'string') {
    throw new Error('product/version.json 的 upstream 必须包含 tag 与 commit')
  }
  return {
    version: normalizeVersion(record.version, '产品版本'),
    engine: normalizeVersion(record.engine, '引擎版本'),
    upstream: { tag: upstream.tag, commit: upstream.commit },
  }
}

/**
 * 读取一份引擎清单声明的版本。
 * @param relativePath - 相对仓库根的清单路径。
 * @returns 清单版本。
 */
export function readManifestVersion(relativePath) {
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, relativePath), 'utf8'))
  if (typeof manifest.version !== 'string') throw new Error(`${relativePath} 没有 version`)
  return manifest.version
}

/**
 * 只替换清单里的 version 值，其余字节与排版保持不变：上游合并时冲突面最小。
 * @param relativePath - 相对仓库根的清单路径。
 * @param version - 目标版本。
 */
function writeManifestVersion(relativePath, version) {
  const path = join(REPO_ROOT, relativePath)
  const text = readFileSync(path, 'utf8')
  const pattern = /^(\s*"version":\s*")[^"]*(")/mu
  if (!pattern.test(text)) throw new Error(`${relativePath} 中找不到顶层 version 字段`)
  writeFileSync(path, text.replace(pattern, `$1${version}$2`))
}

/**
 * 把唯一源的引擎版本写进四处引擎清单（上游合并后用于消除版本冲突）。
 * @returns 同步后的版本记录。
 */
export function syncEngineVersion() {
  const record = readVersionRecord()
  for (const manifest of ENGINE_MANIFESTS) writeManifestVersion(manifest, record.engine)
  return record
}

/**
 * 比较两个产品版本的核心数字与预发布标记；用于阻止发布版本回退。
 * @param left - 左版本。
 * @param right - 右版本。
 * @returns 负数/0/正数。
 */
function compareVersions(left, right) {
  const core = value => value.split('-')[0].split('.').map(Number)
  const leftCore = core(left)
  const rightCore = core(right)
  for (let index = 0; index < 3; index += 1) {
    if (leftCore[index] !== rightCore[index]) return leftCore[index] - rightCore[index]
  }
  const leftPre = left.includes('-')
  const rightPre = right.includes('-')
  if (leftPre !== rightPre) return leftPre ? -1 : 1
  return leftPre ? left.localeCompare(right) : 0
}

/**
 * 切换产品版本；引擎版本不动，自有包清单同步到新产品版本。
 * @param version - 新产品版本（semver，不含 build metadata）。
 * @returns 更新后的版本记录。
 */
export function setProductVersion(version) {
  const record = readVersionRecord()
  const next = { version: normalizeVersion(version, '产品版本'), engine: record.engine, upstream: record.upstream }
  if (compareVersions(next.version, record.version) < 0) {
    throw new Error(`产品版本 ${next.version} 低于当前 ${record.version}；发布版本不允许回退`)
  }
  writeFileSync(VERSION_FILE, `${JSON.stringify(next, undefined, 2)}\n`)
  for (const manifest of PRODUCT_MANIFESTS) writeManifestVersion(manifest, next.version)
  return next
}

/**
 * 收集唯一源、引擎清单与上游基线之间的全部不一致。
 * @returns 失败描述列表；空数组表示一致。
 */
export function versionFailures() {
  const failures = []
  let record
  try {
    record = readVersionRecord()
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)]
  }
  if (!/^[0-9a-f]{7,40}$/u.test(record.upstream.commit)) {
    failures.push(`upstream.commit ${JSON.stringify(record.upstream.commit)} 不是 7-40 位小写十六进制`)
  }
  try {
    // allowlist.json 的 baseline 字段自 2026-11-15 起仅为人工对照记录：verify-allowlist
    // 运行时直接从本文件 upstream.tag 派生基线，因此这里不再强制两者相等。
    if (record.upstream.tag !== `dsh-v${record.engine}`) {
      failures.push(`upstream.tag ${record.upstream.tag} 与引擎版本 ${record.engine} 不匹配（应为 dsh-v${record.engine}）`)
    }
  } catch (error) {
    failures.push(`无法校验上游 tag：${error instanceof Error ? error.message : String(error)}`)
  }
  for (const manifest of ENGINE_MANIFESTS) {
    let version
    try {
      version = readManifestVersion(manifest)
    } catch (error) {
      failures.push(`${manifest} 无法读取：${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (version !== record.engine) failures.push(`${manifest} 的版本 ${version} 与引擎版本 ${record.engine} 不一致`)
  }
  for (const manifest of PRODUCT_MANIFESTS) {
    let version
    try {
      version = readManifestVersion(manifest)
    } catch (error) {
      failures.push(`${manifest} 无法读取：${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (version !== record.version) failures.push(`${manifest} 的版本 ${version} 与产品版本 ${record.version} 不一致`)
  }
  return failures
}

/**
 * 断言版本一致性，失败时抛出汇总错误。
 */
export function assertVersions() {
  const failures = versionFailures()
  if (failures.length === 0) return
  throw new Error(`版本不一致：\n  ${failures.join('\n  ')}`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command] = process.argv.slice(2)
  try {
    if (command === undefined || command === '--show') {
      const record = readVersionRecord()
      console.log(`product version: ${record.version}（引擎 ${record.engine}，上游 ${record.upstream.tag} @ ${record.upstream.commit.slice(0, 7)}）`)
    } else if (command === '--sync') {
      const record = syncEngineVersion()
      console.log(`version: 已把引擎版本 ${record.engine} 同步到 ${ENGINE_MANIFESTS.length} 份清单`)
    } else if (command === '--check') {
      assertVersions()
      const record = readVersionRecord()
      console.log(`version: 通过（产品 ${record.version}，引擎 ${record.engine}，上游 ${record.upstream.tag}）`)
    } else if (command.startsWith('-')) {
      throw new Error(`未知参数 ${command}；可用 --show / --sync / --check 或一个版本号`)
    } else {
      const record = setProductVersion(command)
      console.log(`version: 产品版本已切换到 ${record.version}（引擎保持 ${record.engine}）`)
    }
  } catch (error) {
    console.error(`version: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
