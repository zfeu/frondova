/**
 * 公开导出策略的读取与匹配（export-public 与 verify-public-export 共用）。
 *
 * 策略 JSON 是唯一真源：排除项、必需文件与扫描规则都从这里读取。结构错误
 * 一律失败而不是退回默认值——导出管线宁可不跑，也不能带着未校验的排除面
 * 生成一份“看起来干净”的公开树。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 策略文件绝对路径（与本模块同目录）。 */
export const POLICY_PATH = join(dirname(fileURLToPath(import.meta.url)), 'public-export-policy.json')

/** 公开导出 marker 的固定文件名、格式与 manifest schema。 */
export const PUBLIC_MARKER = '.frondova-public-export.json'
export const PUBLIC_MARKER_FORMAT = 'frondova-public-export/1'
export const PUBLIC_MANIFEST_SCHEMA = 'frondova-public-manifest/2'

/**
 * 校验公开导出 marker 的精确字段集合与 schema 值。
 * @param {object} record 已解析的 marker。
 * @param {string} policySchema 当前策略 schema。
 * @returns {string[]} 违规说明；空数组表示合规。
 */
export function validatePublicMarker(record, policySchema) {
  const problems = []
  const keys = Object.keys(record).sort().join(',')
  if (keys !== 'format,manifestSchema,policySchema') problems.push(`marker 字段集合非法：${keys || '(empty)'}`)
  if (record.format !== PUBLIC_MARKER_FORMAT) problems.push('marker format 非法')
  if (record.manifestSchema !== PUBLIC_MANIFEST_SCHEMA) problems.push('marker manifestSchema 非法')
  if (record.policySchema !== policySchema) problems.push('marker policySchema 非法')
  return problems
}

/**
 * 校验一个仓库相对路径：拒绝绝对路径、反斜杠、`.`/`..` 段与控制字符。
 * @param {string} value 待校验路径。
 * @param {string} label 错误信息里的字段名。
 * @param {boolean} [allowTrailingSlash] 是否允许目录前缀末尾的 `/`。
 * @returns {void}
 */
function validateRelativePath(value, label, allowTrailingSlash = false) {
  if (typeof value !== 'string' || value === '') throw new Error(`${label} 必须是非空字符串`)
  if (value.startsWith('/') || value.includes('\\')) throw new Error(`${label} 必须是 / 分隔的仓库相对路径：${value}`)
  if (/[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${label} 含控制字符：${value}`)
  if (!allowTrailingSlash && value.endsWith('/')) throw new Error(`${label} 不能以 / 结尾：${value}`)
  const normalized = allowTrailingSlash && value.endsWith('/') ? value.slice(0, -1) : value
  if (normalized === '') throw new Error(`${label} 必须是非空字符串`)
  const parts = normalized.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`${label} 含空段、"." 或 ".."：${value}`)
  }
}

/**
 * 校验 exclude/keep 条目：必须有 path 或 prefix，且带非空 reason。
 * @param {object} entry 条目。
 * @param {string} label 错误信息里的字段名。
 * @returns {void}
 */
function validateExcludeEntry(entry, label) {
  if (typeof entry !== 'object' || entry === null) throw new Error(`${label} 必须是对象`)
  const hasPath = typeof entry.path === 'string' && entry.path !== ''
  const hasPrefix = typeof entry.prefix === 'string' && entry.prefix !== ''
  if (hasPath === hasPrefix) throw new Error(`${label} 必须且只能有 path 或 prefix`)
  if (typeof entry.reason !== 'string' || entry.reason.trim() === '') throw new Error(`${label} 缺 reason`)
  if (hasPath) {
    validateRelativePath(entry.path, `${label}.path`)
  } else {
    validateRelativePath(entry.prefix, `${label}.prefix`, true)
    if (!entry.prefix.endsWith('/')) throw new Error(`${label}.prefix 必须以 / 结尾（目录前缀）：${entry.prefix}`)
  }
}

/**
 * 读取并校验公开导出策略。
 * @returns {object} 已校验的策略对象。
 */
export function loadPolicy() {
  let policy
  try {
    policy = JSON.parse(readFileSync(POLICY_PATH, 'utf8'))
  } catch (error) {
    throw new Error(`无法读取公开导出策略 ${POLICY_PATH}：${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) throw new Error('策略必须是 JSON 对象')
  if (typeof policy.schema !== 'string' || policy.schema.trim() === '') throw new Error('策略缺 schema')
  if (typeof policy.note !== 'string' || policy.note.trim() === '') throw new Error('策略缺 note')
  if (!Array.isArray(policy.exclude) || policy.exclude.length === 0) throw new Error('策略 exclude 必须是非空数组')
  for (const [index, entry] of policy.exclude.entries()) {
    validateExcludeEntry(entry, `exclude[${index}]`)
  }
  if (policy.keep !== undefined) {
    if (!Array.isArray(policy.keep)) throw new Error('策略 keep 必须是数组')
    for (const [index, entry] of policy.keep.entries()) {
      validateExcludeEntry(entry, `keep[${index}]`)
    }
  }
  if (!Array.isArray(policy.required) || policy.required.length === 0) throw new Error('策略 required 必须是非空数组')
  for (const [index, required] of policy.required.entries()) {
    validateRelativePath(required, `required[${index}]`)
    if (isExcluded(required, policy.exclude, policy.keep ?? [])) throw new Error(`required 文件被 exclude 命中：${required}`)
  }
  if (typeof policy.rules !== 'object' || policy.rules === null || Array.isArray(policy.rules)) throw new Error('策略 rules 必须是对象')
  const rules = policy.rules
  if (rules.placeholderUsers !== undefined) {
    if (!Array.isArray(rules.placeholderUsers) || rules.placeholderUsers.some(name => typeof name !== 'string' || name === '')) {
      throw new Error('rules.placeholderUsers 必须是字符串数组')
    }
  }
  for (const key of ['docExtensions', 'skipDirectories', 'workflowReferenceNames', 'binarySecretExtensions']) {
    if (rules[key] !== undefined && (!Array.isArray(rules[key]) || rules[key].some(value => typeof value !== 'string' || value === ''))) {
      throw new Error(`rules.${key} 必须是字符串数组`)
    }
  }
  for (const key of ['maxScanBytes', 'printLimit']) {
    if (rules[key] !== undefined && (!Number.isInteger(rules[key]) || rules[key] <= 0)) throw new Error(`rules.${key} 必须是正整数`)
  }
  if (rules.referenceScan !== undefined) {
    if (typeof rules.referenceScan !== 'object' || rules.referenceScan === null || Array.isArray(rules.referenceScan)) {
      throw new Error('rules.referenceScan 必须是对象')
    }
    for (const key of ['extensions', 'names']) {
      const value = rules.referenceScan[key]
      if (value !== undefined && (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item === ''))) {
        throw new Error(`rules.referenceScan.${key} 必须是字符串数组`)
      }
    }
  }
  return policy
}

/**
 * 判断仓库相对路径是否命中 keep 保留项：`path` 精确匹配，`prefix` 目录前缀匹配。
 * @param {string} path 仓库相对路径（`/` 分隔）。
 * @param {object[]} keep 已校验的 keep 数组。
 * @returns {boolean} 是否保留。
 */
export function isKept(path, keep) {
  return keep.some(entry => (entry.path !== undefined ? path === entry.path : path.startsWith(entry.prefix)))
}

/**
 * 判断仓库相对路径是否命中排除项：`path` 精确匹配，`prefix` 目录前缀匹配；
 * keep 命中的路径优先保留（策略级例外）。
 * @param {string} path 仓库相对路径（`/` 分隔）。
 * @param {object[]} exclude 已校验的 exclude 数组。
 * @param {object[]} [keep] 已校验的 keep 数组。
 * @returns {boolean} 是否被排除。
 */
export function isExcluded(path, exclude, keep = []) {
  if (isKept(path, keep)) return false
  return exclude.some(entry => (entry.path !== undefined ? path === entry.path : path.startsWith(entry.prefix)))
}

/**
 * 校验符号链接目标：拒绝绝对路径、盘符/UNC、环境变量、`~` 与越出导出树的相对路径。
 * Git blob 目标必须使用 `/`；只有 Windows `readlinkSync` 返回的目标才允许先归一化。
 * @param {string} linkPath 链接的仓库相对路径（`/` 分隔）。
 * @param {string} target 链接目标文本。
 * @param {{normalizeBackslashes?: boolean}} [options] 仅对 Windows readlink 结果归一化。
 * @returns {{ok: boolean, normalized?: string, reason?: string}} 校验结果。
 */
export function evaluateSymlinkTarget(linkPath, target, options = {}) {
  if (typeof target !== 'string' || target === '') return { ok: false, reason: 'empty' }
  const portableTarget = options.normalizeBackslashes === true ? target.replaceAll('\\', '/') : target
  if (portableTarget.includes('\\')) return { ok: false, reason: 'backslash' }
  if (portableTarget.startsWith('/') || portableTarget.startsWith('~') || portableTarget.startsWith('$') || portableTarget.startsWith('%') || /^[A-Za-z]:/u.test(portableTarget)) {
    return { ok: false, reason: 'absolute-or-env' }
  }
  const normalized = posix.normalize(posix.join(posix.dirname(linkPath), portableTarget))
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    return { ok: false, reason: 'outside' }
  }
  return { ok: true, normalized }
}
