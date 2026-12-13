#!/usr/bin/env node
/**
 * 公开面自检：扫描导出目录，拦截内部路径、凭据位置、令牌形态与凭据环境变量名。
 *
 * 检查项：
 *   a. 策略 exclude 命中的内部路径不得出现在导出里；
 *   b. 必需公开文件在位、非空且为普通文件；
 *   c. 个人 home 绝对路径、当前仓库根字面值与产品层盘符路径；
 *   d. 用户凭据目录与强令牌/私钥形态；
 *   e. 凭据环境变量名：文档类文件（fail）与脚本（warn）分级；
 *   f. 读者面文档与入口清单不得引用被排除的具体文件或产品工作流文件名；
 *   g. 符号链接目标必须在导出树内且文本可扫描；二进制路径列明，密钥类扩展名直接 fail；
 *   h. 可选 manifest 校验：逐文件大小/模式/SHA-256（符号链接为链接目标哈希）。
 *
 * 每次运行都会先在临时目录执行内置负向自检：内容规则、断链三类样本、覆盖规则、
 * 二进制密钥、符号链接目标、报告路径守卫与 manifest 篡改都必须被捕获；合法样本
 * 不得误报；自检失败按工具错误处理。
 *
 * 用法：node product/gates/verify-public-export.mjs --dir <dir> [--report <file>] [--manifest <file>] [--append]
 * 退出码：0=无 fail（warning 可见但不阻断）；1=有 fail 或工具错误。
 */

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CREDENTIAL_HOME_PATHS, LAYER_FILE, literalVariants, MESSAGE_PATH_LITERALS, PERSONAL_HOME_PATHS, WINDOWS_ABSOLUTE } from './leak-patterns.mjs'
import { evaluateSymlinkTarget, isKept, loadPolicy, PUBLIC_MARKER, PUBLIC_MARKER_FORMAT, PUBLIC_MANIFEST_SCHEMA, validatePublicMarker } from './public-export-policy.mjs'

/** 本脚本所在仓库根（导出树）。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 凭据环境变量名：拼装以避免检测器自命中；真实值绝不读取。 */
const CREDENTIAL_ENV_NAMES = ['CNB' + '_TOKEN', 'FRONDOVA_RELEASE' + '_PRIVATE_KEY']

/** 强令牌/私钥形态（收紧到完整形态，降低假阳性）。 */
const SECRET_SHAPES = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/\s=]{40,}/gu],
  ['github-token', /gh[pousr]_[A-Za-z0-9]{36,}/gu],
  ['github-pat', /github_pat_[A-Za-z0-9_]{50,}/gu],
  ['aws-akid', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu],
  ['google-api', /AIza[0-9A-Za-z_-]{35}/gu],
  ['slack', /xox[baprs]-[A-Za-z0-9-]{10,}/gu],
  ['stripe-openai', /sk-(?:live|test|proj)-[A-Za-z0-9]{20,}/gu],
  ['gitlab-pat', /glpat-[A-Za-z0-9_-]{20,}/gu],
  ['aliyun', /\bLTAI[0-9A-Za-z]{12,}/gu],
  ['tencent', /\bAKID[0-9A-Za-z]{13,}/gu],
]

/** 负向自检必须命中的内容规则。 */
const CONTENT_SELF_CHECK_RULES = ['personal-home', 'local-root', 'credential-dir', 'secret-shape', 'credential-env']

/** manifest 版本；与 export-public 的写入格式一致。 */
const MANIFEST_SCHEMA = 'frondova-public-manifest/2'

/** 工具错误时补写报告用的上下文。 */
const context = { report: undefined }

/**
 * 取命令行选项值；缺少值时失败而不是静默当成未提供。
 * @param {string} flag 选项名。
 * @returns {string | undefined} 选项值。
 */
function flagValue(flag) {
  const index = process.argv.indexOf(flag)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 需要一个值`)
  return value
}

/**
 * 路径比较归一：Windows 下大小写不敏感。
 * @param {string} value 路径。
 * @returns {string} 归一后的绝对路径。
 */
function normalizePath(value) {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 解析路径的真实位置：对不存在的目标，先找到最近的已存在祖先做 realpath。
 * @param {string} target 目标路径。
 * @returns {string} 归一后的绝对路径。
 */
function canonicalPath(target) {
  let current = resolve(target)
  const suffix = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(basename(current))
    current = parent
  }
  const base = existsSync(current) ? realpathSync(current) : current
  return resolve(base, ...suffix)
}

/**
 * 判断 child 是否位于 parent 内（含相等）。
 * @param {string} parent 父路径。
 * @param {string} child 子路径。
 * @returns {boolean} 是否位于内部。
 */
function isInside(parent, child) {
  const rel = relative(
    process.platform === 'win32' ? parent.toLowerCase() : parent,
    process.platform === 'win32' ? child.toLowerCase() : child,
  )
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * 报告路径守卫：禁止写入仓库内或 --dir 内。
 * @param {string | undefined} report 报告路径。
 * @param {string} directory 导出目录。
 * @returns {void}
 */
function assertReportPath(report, directory) {
  if (report === undefined) return
  if (isInside(canonicalPath(REPO_ROOT), canonicalPath(report))) throw new Error('--report 不能位于仓库内部')
  if (isInside(canonicalPath(directory), canonicalPath(report))) throw new Error('--report 不能位于 --dir 目录内部')
}

/**
 * 掩码文本中的绝对路径与仓库根/home 字面值。
 * @param {string} value 原始文本。
 * @param {string[]} [extra] 额外需要替换为 `<export>` 的绝对路径。
 * @returns {string} 掩码后的文本。
 */
function maskText(value, extra = []) {
  let text = String(value)
  for (const literal of extra) {
    if (typeof literal !== 'string' || literal === '') continue
    for (const variant of literalVariants(literal)) text = text.split(variant).join('<export>')
  }
  const literals = [[REPO_ROOT, '<repo>'], ...(process.platform === 'win32' ? [[homedir(), '<home>']] : [])]
  for (const [literal, tag] of literals) {
    if (typeof literal !== 'string' || literal === '') continue
    for (const variant of literalVariants(literal)) text = text.split(variant).join(tag)
  }
  return text.replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`]*/gu, '<path>')
}

/**
 * 把文件内容解码为文本；二进制返回 undefined。
 * @param {Buffer} buffer 文件字节。
 * @returns {string | undefined} 文本或 undefined。
 */
function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8')
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = buffer.subarray(2)
    if (body.length % 2 !== 0) return undefined
    const swapped = Buffer.from(body)
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  if (buffer.subarray(0, Math.min(buffer.length, 8192)).includes(0)) return undefined
  return buffer.toString('utf8')
}

/**
 * 掩码个人 home 路径，只保留形态与目录名。
 * @param {string} value 命中的完整路径。
 * @returns {string} 掩码后的证据。
 */
function maskHome(value) {
  if (/^[A-Za-z]:/u.test(value)) return `${value[0]}:\\Users\\<redacted>`
  if (value.startsWith('/Users/')) return '/Users/<redacted>'
  return '/home/<redacted>'
}

/**
 * 掩码令牌/私钥，只保留前 4 个字符与长度。
 * @param {string} value 命中的值。
 * @param {string} rule 形态名称。
 * @returns {string} 掩码后的证据。
 */
function maskSecret(value, rule) {
  const prefix = value.slice(0, 4).replace(/[\r\n\t]/gu, '?')
  return `${rule}: ${prefix}…（${value.length} 字符）`
}

/**
 * 把仓库相对路径安全地解析到扫描目录内。
 * @param {string} root 扫描目录。
 * @param {string} relativePath 相对路径。
 * @returns {string} 绝对路径。
 */
function safeJoin(root, relativePath) {
  const absolute = resolve(root, ...relativePath.split('/'))
  const rel = relative(root, absolute)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`策略路径越界：${relativePath}`)
  }
  return absolute
}

/**
 * 扫描一个目录的文本内容，返回按「文件 + 规则 + 细分键」聚合的发现。
 * @param {string} directory 目录绝对路径。
 * @param {object} rules 策略 rules 对象。
 * @param {{skipPaths?: string[], readFile?: Function}} [options] 跳过路径与自检注入的读取函数。
 * @returns {{findings: object[], stats: object}} 发现与统计。
 */
export function scanDirectory(directory, rules, options = {}) {
  const placeholders = new Set()
  for (const name of rules.placeholderUsers ?? []) {
    placeholders.add(name)
    placeholders.add(name.toLowerCase())
  }
  const docExtensions = new Set(rules.docExtensions ?? [])
  const credentialEnvAllowPaths = new Set(rules.credentialEnvAllowPaths ?? [])
  const binarySecretExtensions = new Set((rules.binarySecretExtensions ?? []).map(value => value.toLowerCase()))
  const skipDirectories = new Set(rules.skipDirectories ?? ['.git'])
  const maxScanBytes = rules.maxScanBytes ?? 8 * 1024 * 1024
  const skipPaths = new Set((options.skipPaths ?? []).map(normalizePath))
  const readFile = options.readFile ?? readFileSync
  const collected = new Map()
  const stats = {
    files: 0,
    scanned: 0,
    skippedBinary: 0,
    skippedLarge: 0,
    symlinks: 0,
    unreadable: 0,
    binaryFiles: [],
    symlinkTargets: [],
  }

  /**
   * 记录一条发现；同键只保留首次证据并累加次数。
   * @param {string} path 相对路径。
   * @param {string} rule 规则名。
   * @param {'fail' | 'warn'} severity 严重度。
   * @param {string} evidence 掩码后的证据。
   * @param {string} key 细分键（如令牌形态或环境变量名）。
   * @returns {void}
   */
  const collect = (path, rule, severity, evidence, key = '') => {
    const mapKey = `${path}\u0000${rule}\u0000${key}`
    const existing = collected.get(mapKey)
    if (existing !== undefined) {
      existing.count += 1
      return
    }
    collected.set(mapKey, { path, rule, severity, count: 1, evidence })
  }

  /**
   * 扫描单个文本文件/链接目标。
   * @param {string} path 相对路径。
   * @param {string} text 文本。
   * @returns {void}
   */
  const scanText = (path, text) => {
    const extension = extname(path).toLowerCase()
    for (const match of text.matchAll(PERSONAL_HOME_PATHS)) {
      const name = match[1].replace(/[.,;:)\]}]+$/u, '')
      if (placeholders.has(name) || placeholders.has(name.toLowerCase())) continue
      collect(path, 'personal-home', 'fail', maskHome(match[0]))
    }
    for (const literal of MESSAGE_PATH_LITERALS) {
      for (const variant of literalVariants(literal)) {
        if (variant.length > 4 && text.includes(variant)) {
          collect(path, 'local-root', 'fail', 'current repository root literal')
          break
        }
      }
    }
    for (const [label, pattern] of CREDENTIAL_HOME_PATHS) {
      let hits = 0
      for (const _match of text.matchAll(pattern)) hits += 1
      if (hits > 0) collect(path, 'credential-dir', 'fail', `凭据目录写法（${label}）`)
    }
    for (const [shape, pattern] of SECRET_SHAPES) {
      let first
      for (const match of text.matchAll(pattern)) {
        if (first === undefined) first = match[0]
      }
      if (first !== undefined) collect(path, 'secret-shape', 'fail', maskSecret(first, shape), shape)
    }
    for (const name of CREDENTIAL_ENV_NAMES) {
      if (!text.includes(name)) continue
      if (credentialEnvAllowPaths.has(path)) continue
      const severity = docExtensions.has(extension) ? 'fail' : 'warn'
      collect(path, 'credential-env', severity, `环境变量名 ${name}`, name)
    }
    if (LAYER_FILE.test(path)) {
      for (const [label, pattern] of WINDOWS_ABSOLUTE) {
        if (pattern.test(text)) collect(path, 'product-absolute', 'fail', `产品层盘符绝对路径（${label}）`)
      }
    }
  }

  /**
   * 递归遍历目录。
   * @param {string} current 当前绝对目录。
   * @returns {void}
   */
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name)
      const path = relative(directory, absolute).split(sep).join('/')
      if (entry.isDirectory()) {
        if (!skipDirectories.has(entry.name)) visit(absolute)
        continue
      }
      if (entry.isSymbolicLink()) {
        stats.files += 1
        stats.symlinks += 1
        if (skipPaths.has(normalizePath(absolute))) continue
        let target
        try {
          target = readlinkSync(absolute)
        } catch (error) {
          stats.unreadable += 1
          collect(path, 'unreadable-file', 'fail', `无法读取符号链接（${maskText(error instanceof Error ? error.message : String(error))}）`)
          continue
        }
        const evaluation = evaluateSymlinkTarget(path, target, { normalizeBackslashes: process.platform === 'win32' })
        if (!evaluation.ok) {
          collect(path, 'symlink-target', 'fail', `链接目标不安全（${evaluation.reason ?? 'unknown'}）`)
        } else if (!existsSync(join(directory, evaluation.normalized))) {
          collect(path, 'symlink-target', 'fail', '链接目标不存在（悬空链接）')
        }
        stats.symlinkTargets.push({ path, target: maskText(target, [directory]) })
        stats.scanned += 1
        scanText(path, target)
        continue
      }
      if (!entry.isFile()) continue
      stats.files += 1
      if (skipPaths.has(normalizePath(absolute))) continue
      let stat
      try {
        stat = lstatSync(absolute)
      } catch (error) {
        stats.unreadable += 1
        collect(path, 'unreadable-file', 'fail', `无法读取文件状态（${maskText(error instanceof Error ? error.message : String(error))}）`)
        continue
      }
      if (stat.size > maxScanBytes) {
        stats.skippedLarge += 1
        collect(path, 'scan-coverage', 'fail', `文件 ${stat.size} 字节超过单文件扫描上限 ${maxScanBytes}`)
        continue
      }
      let buffer
      try {
        buffer = readFile(absolute)
      } catch (error) {
        stats.unreadable += 1
        collect(path, 'unreadable-file', 'fail', `无法读取文件（${maskText(error instanceof Error ? error.message : String(error))}）`)
        continue
      }
      const text = decodeText(buffer)
      if (text === undefined) {
        stats.skippedBinary += 1
        stats.binaryFiles.push(path)
        if (binarySecretExtensions.has(extname(path).toLowerCase())) {
          collect(path, 'secret-binary', 'fail', `密钥类二进制扩展名（${extname(path).toLowerCase()}）`)
        }
        continue
      }
      stats.scanned += 1
      scanText(path, text)
    }
  }

  visit(directory)
  return { findings: [...collected.values()], stats }
}

/**
 * 检查策略排除的内部路径是否出现在导出中；keep 命中的路径优先保留。
 * 前缀排除只允许 keep 列出的文件存在，其余任何文件都会失败。
 * @param {object} policy 已校验的策略。
 * @param {string} directory 导出目录。
 * @returns {object[]} 发现。
 */
function checkExcluded(policy, directory) {
  const findings = []
  const keep = policy.keep ?? []
  for (const entry of policy.exclude) {
    const relativePath = entry.path ?? entry.prefix.replace(/\/$/u, '')
    const absolute = safeJoin(directory, relativePath)
    if (!existsSync(absolute)) continue
    if (entry.path !== undefined) {
      if (isKept(entry.path, keep)) continue
      findings.push({
        path: relativePath,
        rule: 'excluded-path-present',
        severity: 'fail',
        count: 1,
        evidence: '策略排除的内部路径出现在导出中（exclude 未生效或目录被手工放入）',
      })
      continue
    }
    const stat = lstatSync(absolute)
    if (!stat.isDirectory()) {
      if (!isKept(relativePath, keep)) {
        findings.push({ path: relativePath, rule: 'excluded-path-present', severity: 'fail', count: 1, evidence: '前缀排除路径以文件形式存在' })
      }
      continue
    }
    const offending = []
    const visit = current => {
      for (const item of readdirSync(current, { withFileTypes: true })) {
        const child = join(current, item.name)
        const rel = relative(directory, child).split(sep).join('/')
        if (item.isDirectory()) visit(child)
        else if (!isKept(rel, keep)) offending.push(rel)
      }
    }
    visit(absolute)
    if (offending.length > 0) {
      findings.push({
        path: relativePath,
        rule: 'excluded-path-present',
        severity: 'fail',
        count: offending.length,
        evidence: `${offending.length} 个未保留文件（例如 ${offending.slice(0, 3).join('、')}）`,
      })
    }
  }
  return findings
}

/**
 * 检查必需公开文件在位、非空且为普通文件（不跟随符号链接）。
 * @param {object} policy 已校验的策略。
 * @param {string} directory 导出目录。
 * @returns {object[]} 发现。
 */
function checkRequired(policy, directory) {
  const findings = []
  for (const required of policy.required) {
    const absolute = safeJoin(directory, required)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      findings.push({ path: required, rule: 'missing-required', severity: 'fail', count: 1, evidence: '必需公开文件缺失' })
      continue
    }
    if (stat.isSymbolicLink()) {
      findings.push({ path: required, rule: 'missing-required', severity: 'fail', count: 1, evidence: '必需路径是符号链接；要求普通文件' })
      continue
    }
    if (!stat.isFile() || stat.size === 0) {
      findings.push({
        path: required,
        rule: 'missing-required',
        severity: 'fail',
        count: 1,
        evidence: stat.isFile() ? '必需公开文件为空' : '必需路径不是普通文件',
      })
    }
  }
  return findings
}

/**
 * 转义正则元字符，用于把策略前缀拼成匹配具体文件的表达式。
 * @param {string} value 原始文本。
 * @returns {string} 转义后的文本。
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * 检查读者面文档与入口清单是否引用被排除的具体文件或产品工作流文件名。
 * 只扫描 referenceScan 指定的扩展名/文件名；实现代码与内部 gate 台账不在
 * 该规则范围，避免把维护面实现误判为公开断链。目录前缀只匹配带文件扩展名
 * 的具体引用（裸目录/概念性提及不命中）；工作流前缀只查产品自有名字。
 * @param {object} policy 已校验的策略。
 * @param {string} directory 导出目录。
 * @param {{skipPaths?: string[]}} [options] 额外跳过的绝对路径（报告/manifest）。
 * @returns {{findings: object[], scanned: number}} 发现与扫描文件数。
 */
function checkExcludedReferences(policy, directory, options = {}) {
  const rules = policy.rules
  const extensions = new Set((rules.referenceScan?.extensions ?? []).map(value => value.toLowerCase()))
  const names = new Set(rules.referenceScan?.names ?? [])
  if (extensions.size === 0 && names.size === 0) return { findings: [], scanned: 0 }
  // keep 中的工作流是公开树自有文件，文档引用它们是合法的，不再算断链。
  const kept = new Set((policy.keep ?? []).map(entry => entry.path).filter(Boolean))
  const needles = [...new Set([
    ...policy.exclude.filter(entry => entry.path !== undefined).map(entry => entry.path),
    ...(rules.workflowReferenceNames ?? []).filter(name => !kept.has(`.github/workflows/${name}`)),
  ])]
  const prefixPatterns = policy.exclude
    .filter(entry => entry.prefix !== undefined && entry.prefix !== '.github/workflows/')
    .map(entry => new RegExp(`${escapeRegExp(entry.prefix)}[A-Za-z0-9._\\-/]+\\.(?:md|mjs|cjs|js|ts|tsx|json|ya?ml|sh|ps1|py|toml|txt)`, 'gu'))
  if (needles.length === 0 && prefixPatterns.length === 0) return { findings: [], scanned: 0 }
  const skipDirectories = new Set(rules.skipDirectories ?? ['.git'])
  const skipPaths = new Set((options.skipPaths ?? []).map(normalizePath))
  const findings = []
  let scanned = 0
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name)
      const path = relative(directory, absolute).split(sep).join('/')
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!skipDirectories.has(entry.name)) visit(absolute)
        continue
      }
      if (!entry.isFile()) continue
      if (skipPaths.has(normalizePath(absolute))) continue
      if (!extensions.has(extname(path).toLowerCase()) && !names.has(basename(path))) continue
      let buffer
      try {
        buffer = readFileSync(absolute)
      } catch {
        continue
      }
      const text = decodeText(buffer)
      if (text === undefined) continue
      scanned += 1
      for (const needle of needles) {
        let count = 0
        let from = 0
        while (from <= text.length) {
          const index = text.indexOf(needle, from)
          if (index === -1) break
          count += 1
          from = index + needle.length
        }
        if (count > 0) findings.push({ path, rule: 'excluded-reference', severity: 'fail', count, evidence: needle })
      }
      for (const pattern of prefixPatterns) {
        const counts = new Map()
        for (const match of text.matchAll(pattern)) counts.set(match[0], (counts.get(match[0]) ?? 0) + 1)
        for (const [needle, count] of counts) {
          findings.push({ path, rule: 'excluded-reference', severity: 'fail', count, evidence: needle })
        }
      }
    }
  }
  visit(directory)
  return { findings, scanned }
}

/**
 * 校验导出 manifest：逐文件大小/模式/SHA-256；符号链接按目标文本哈希。
 * Windows 允许 `120000` 条目以普通文件形式存在（core.symlinks=false 回退）。
 * @param {string} directory 导出目录。
 * @param {string | undefined} manifestPath manifest 文件。
 * @returns {{findings: object[], checked: number}} 发现与校验条目数。
 */
function verifyManifest(directory, manifestPath) {
  const findings = []
  if (manifestPath === undefined) return { findings, checked: 0 }
  let text
  try {
    text = readFileSync(manifestPath, 'utf8')
  } catch {
    throw new Error('无法读取 --manifest')
  }
  const lines = text.split(/\r?\n/u).filter(line => line !== '')
  const seen = new Set()
  let checked = 0
  for (const [index, line] of lines.entries()) {
    const parts = line.split('\t')
    if (parts.length !== 4) throw new Error(`manifest 第 ${String(index + 1)} 行格式非法（要求 path\\tsize\\tmode\\tsha256）`)
    const [path, sizeText, mode, sha256] = parts
    if (seen.has(path)) throw new Error(`manifest 路径重复：${path}`)
    seen.add(path)
    if (!/^\d+$/u.test(sizeText) || !/^[0-9a-f]{64}$/u.test(sha256)) throw new Error(`manifest 第 ${String(index + 1)} 行数值/哈希非法`)
    if (!['100644', '100755', '120000'].includes(mode)) throw new Error(`manifest 第 ${String(index + 1)} 行模式非法：${mode}`)
    const size = Number(sizeText)
    let stat
    const absolute = safeJoin(directory, path)
    try {
      stat = lstatSync(absolute)
    } catch {
      findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: 'manifest 条目在导出中缺失' })
      continue
    }
    let content
    if (mode === '120000') {
      if (stat.isSymbolicLink()) {
        try {
          content = readlinkSync(absolute)
        } catch {
          findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: '无法读取符号链接目标' })
          continue
        }
      } else if (process.platform === 'win32' && stat.isFile()) {
        try {
          content = readFileSync(absolute)
        } catch {
          findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: '无法读取符号链接回退文件' })
          continue
        }
      } else {
        findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: 'manifest 期望符号链接，导出中是其他类型' })
        continue
      }
    } else {
      if (!stat.isFile()) {
        findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: 'manifest 期望普通文件，导出中是其他类型' })
        continue
      }
      if (process.platform !== 'win32') {
        const executable = (stat.mode & 0o111) !== 0
        if ((mode === '100755') !== executable) {
          findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: '可执行位与 manifest 不一致' })
          continue
        }
      }
      try {
        content = readFileSync(absolute)
      } catch {
        findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: '无法读取文件内容' })
        continue
      }
    }
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const hash = createHash('sha256').update(buffer).digest('hex')
    if (buffer.length !== size || hash !== sha256) {
      findings.push({ path, rule: 'manifest-mismatch', severity: 'fail', count: 1, evidence: '内容哈希/大小与 manifest 不一致' })
    }
    checked += 1
  }
  return { findings, checked }
}

/**
 * 校验公开导出 marker 的精确字段集合与 schema。
 * @param {object} policy 已校验的策略。
 * @param {string} directory 导出目录。
 * @returns {object[]} 发现。
 */
function checkMarker(policy, directory) {
  const marker = join(directory, PUBLIC_MARKER)
  if (!existsSync(marker)) return []
  try {
    const record = JSON.parse(readFileSync(marker, 'utf8'))
    return validatePublicMarker(record, policy.schema).map(evidence => ({
      path: PUBLIC_MARKER, rule: 'marker', severity: 'fail', count: 1, evidence,
    }))
  } catch (error) {
    return [{
      path: PUBLIC_MARKER, rule: 'marker', severity: 'fail', count: 1,
      evidence: `marker 不可解析：${maskText(error instanceof Error ? error.message : String(error))}`,
    }]
  }
}

/**
 * 内置负向自检：逐类断言全部命中，并验证合法样本不误报。
 * @param {object} policy 已校验的策略。
 * @returns {object} 自检结果。
 */
function runSelfCheck(policy) {
  const rules = policy.rules
  const directory = mkdtempSync(join(tmpdir(), 'frondova-public-export-selfcheck-'))
  const failures = []
  const positives = new Set()
  const requireRule = (findings, rule, label, minCount = 1) => {
    const finding = findings.find(item => item.rule === rule)
    if (finding !== undefined && finding.count >= minCount) positives.add(rule)
    else failures.push(label)
  }
  try {
    const fakeHome = 'C:' + '\\Users\\' + '张三'
    const lowercaseHome = 'c:' + '\\users\\' + 'negcheckuser'
    const fakeToken = 'gh' + 'p_' + 'A'.repeat(36)
    const fakeDir = '~' + '/.frondova'
    const fakeProfileDir = '%' + 'USERPROFILE%' + '\\' + '.frondova'
    const fakeEnv = 'CNB' + '_TOKEN'
    const fakeKey = '-----BEGIN ' + 'RSA PRIVATE KEY-----' + 'A'.repeat(40)
    const localRoot = MESSAGE_PATH_LITERALS[0] ?? ''
    writeFileSync(join(directory, 'bad.md'), [
      `home: ${fakeHome}\\notes.txt`,
      `lower: ${lowercaseHome}\\notes.txt`,
      `root: ${localRoot}\\notes.txt`,
      `token: ${fakeToken}`,
      `dir: ${fakeDir}/cnb-token`,
      `profile: ${fakeProfileDir}\\cnb-token`,
      `env: ${fakeEnv}`,
      `key: ${fakeKey}`,
    ].join('\n') + '\n')
    mkdirSync(join(directory, 'product'), { recursive: true })
    writeFileSync(join(directory, 'product', 'abs.md'), 'artifact: ' + 'C:' + '\\build\\artifact' + '\n')
    writeFileSync(join(directory, 'bad.pem'), Buffer.from([0, 1, 2, 3, 4]))
    const goodPlaceholder = '/' + 'Users/' + '<user>' + '/app'
    const goodRunner = '/' + 'home/runner/work'
    writeFileSync(join(directory, 'good.md'), [
      'upstream: https://github.com/deepseek-ai/deepseek-harness',
      'url: https://example.com/Users/alice/file',
      `placeholder: ${goodPlaceholder}`,
      `runner: ${goodRunner}`,
      'profile: ' + '%' + 'USERPROFILE%' + '\\AppData\\Local',
    ].join('\n') + '\n')
    const scan = scanDirectory(directory, rules)
    const bad = scan.findings.filter(finding => finding.path === 'bad.md')
    for (const rule of CONTENT_SELF_CHECK_RULES) {
      const minCount = rule === 'personal-home' || rule === 'credential-dir' ? 2 : 1
      requireRule(bad, rule, `负向内容样本未命中：${rule}`, minCount)
    }
    requireRule(scan.findings.filter(finding => finding.path === 'product/abs.md'), 'product-absolute', '负向产品盘符样本未命中')
    requireRule(scan.findings, 'secret-binary', '负向二进制密钥样本未命中')
    if (scan.findings.some(finding => finding.path === 'good.md')) failures.push('合法内容样本误报')
    const coverageDir = join(directory, 'coverage')
    mkdirSync(coverageDir, { recursive: true })
    writeFileSync(join(coverageDir, 'large.txt'), '0123456789\n')
    requireRule(scanDirectory(coverageDir, { ...rules, maxScanBytes: 4 }).findings, 'scan-coverage', '超限扫描样本未命中')
    const unreadableDir = join(directory, 'unreadable')
    mkdirSync(unreadableDir, { recursive: true })
    writeFileSync(join(unreadableDir, 'x.txt'), 'x\n')
    requireRule(
      scanDirectory(unreadableDir, rules, { readFile: () => { throw new Error('simulated EACCES') } }).findings,
      'unreadable-file',
      '不可读样本未命中',
    )
    const exact = policy.exclude.find(entry => entry.path !== undefined && !isKept(entry.path, policy.keep ?? []))?.path
    if (exact !== undefined) {
      const absolute = join(directory, exact)
      mkdirSync(dirname(absolute), { recursive: true })
      writeFileSync(absolute, 'x\n')
      requireRule(checkExcluded(policy, directory), 'excluded-path-present', '排除路径样本未命中')
    }
    const keptPath = (policy.keep ?? []).find(entry => entry.path !== undefined)?.path
    const workflowExclude = policy.exclude.find(entry => entry.prefix === '.github/workflows/')
    if (keptPath !== undefined && workflowExclude !== undefined) {
      const keptAbsolute = join(directory, keptPath)
      mkdirSync(dirname(keptAbsolute), { recursive: true })
      writeFileSync(keptAbsolute, 'name: kept\n')
      writeFileSync(join(dirname(keptAbsolute), 'private.yml'), 'name: private\n')
      const workflowFinding = checkExcluded(policy, directory).find(finding => finding.path === '.github/workflows')
      if (workflowFinding !== undefined && workflowFinding.evidence.includes('private.yml') && !workflowFinding.evidence.includes('public-gates.yml')) {
        positives.add('keep-exception')
      } else {
        failures.push('keep 例外样本未命中（应只报告未保留 workflow）')
      }
    }
    const requiredDir = join(directory, 'required-sample')
    mkdirSync(requiredDir, { recursive: true })
    const required = checkRequired(policy, requiredDir)
    if (required.length === policy.required.length) positives.add('missing-required')
    else failures.push('缺失必需文件样本未命中')
    const keptWorkflows = new Set((policy.keep ?? []).map(entry => entry.path).filter(Boolean))
    // 合成一个未被 keep 的工作流名，保留「未保留 workflow 引用必须命中」的自检面。
    const workflow = 'sample-unkept-workflow.yml'
    const referencePolicy = {
      ...policy,
      rules: { ...rules, workflowReferenceNames: [...(rules.workflowReferenceNames ?? []), workflow] },
    }
    const prefix = policy.exclude.find(entry => entry.prefix !== undefined && entry.prefix !== '.github/workflows/')?.prefix
    const prefixSample = prefix === undefined ? undefined : `${prefix}example.md`
    const badReference = [exact, workflow, prefixSample].filter(value => value !== undefined)
    if (badReference.length > 0) {
      writeFileSync(join(directory, 'bad-ref.md'), `${badReference.map(value => `See ${value}`).join('\n')}\n`)
      writeFileSync(join(directory, 'good-ref.md'), `See ${policy.required[0] ?? 'LICENSE'} and https://example.com/notes\n`)
      const keptSample = [...keptWorkflows][0]?.split('/').at(-1)
      if (keptSample !== undefined) writeFileSync(join(directory, 'kept-ref.md'), `See ${keptSample}\n`)
      const reference = checkExcludedReferences(referencePolicy, directory)
      const badRef = reference.findings.filter(finding => finding.path === 'bad-ref.md')
      const evidence = new Set(badRef.map(finding => finding.evidence))
      for (const sample of badReference) {
        if (evidence.has(sample)) positives.add(`excluded-reference:${sample}`)
        else failures.push(`断链样本未命中：${sample}`)
      }
      if (reference.findings.some(finding => finding.path === 'good-ref.md')) failures.push('合法断链样本误报')
      if (reference.findings.some(finding => finding.path === 'kept-ref.md')) failures.push('keep 工作流引用被误报')
      const skipped = checkExcludedReferences(referencePolicy, directory, { skipPaths: [join(directory, 'bad-ref.md')] })
      if (skipped.findings.some(finding => finding.path === 'bad-ref.md')) failures.push('断链扫描未跳过报告/manifest 路径')
    }
    const badTargets = ['/etc/passwd', 'C:' + '\\x', '~' + '/.frondova', '%' + 'USERPROFILE%' + '\\.frondova', '../../../x', '..' + '\\..' + '\\x', '\\\\server\\share', '..' + '\\x']
    for (const target of badTargets) {
      if (evaluateSymlinkTarget('a/b', target).ok) failures.push(`符号链接目标样本未拒绝：${target}`)
      else positives.add('symlink-target')
    }
    if (!evaluateSymlinkTarget('a/b', 'target.md').ok) failures.push('合法符号链接目标被拒绝')
    if (!evaluateSymlinkTarget('.claude/skills', '..' + '\\.agents\\skills', { normalizeBackslashes: true }).ok) failures.push('Windows 风格合法符号链接目标被拒绝')
    if (evaluateSymlinkTarget('.claude/skills', '..' + '\\.agents\\skills').ok) failures.push('非 Windows 模式接受了反斜杠目标')
    const markerDir = join(directory, 'marker')
    mkdirSync(markerDir, { recursive: true })
    const validMarker = { format: PUBLIC_MARKER_FORMAT, manifestSchema: PUBLIC_MANIFEST_SCHEMA, policySchema: policy.schema }
    writeFileSync(join(markerDir, PUBLIC_MARKER), `${JSON.stringify(validMarker)}\n`)
    if (checkMarker(policy, markerDir).length > 0) failures.push('合法 marker 被误报')
    writeFileSync(join(markerDir, PUBLIC_MARKER), `${JSON.stringify({ ...validMarker, sourceCommit: 'a'.repeat(40) })}\n`)
    if (!checkMarker(policy, markerDir).some(finding => finding.evidence.includes('字段集合'))) failures.push('带额外字段的 marker 未拒绝')
    writeFileSync(join(markerDir, PUBLIC_MARKER), `${JSON.stringify({ ...validMarker, policySchema: 'wrong/999' })}\n`)
    if (!checkMarker(policy, markerDir).some(finding => finding.evidence.includes('policySchema'))) failures.push('错误 schema 的 marker 未拒绝')
    const linkDir = join(directory, 'links')
    mkdirSync(linkDir, { recursive: true })
    writeFileSync(join(linkDir, 'target.md'), 'contents\n')
    try {
      symlinkSync('target.md', join(linkDir, 'good.md'), 'file')
      symlinkSync('missing.md', join(linkDir, 'bad.md'), 'file')
      const linkFindings = scanDirectory(linkDir, rules).findings
      if (linkFindings.some(finding => finding.path === 'good.md' && finding.rule === 'symlink-target')) failures.push('合法符号链接被误报')
      if (!linkFindings.some(finding => finding.path === 'bad.md' && finding.rule === 'symlink-target')) failures.push('悬空符号链接未被捕获')
      else positives.add('symlink-scan')
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN'
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(code)) failures.push(`符号链接样本无法创建：${code}`)
    }
    const manifestDir = join(directory, 'manifest')
    mkdirSync(manifestDir, { recursive: true })
    writeFileSync(join(manifestDir, 'a.txt'), 'hello')
    const manifestFile = join(directory, 'manifest.txt')
    const hash = createHash('sha256').update('hello').digest('hex')
    writeFileSync(manifestFile, `a.txt\t5\t100644\t${hash}\n`)
    if (verifyManifest(manifestDir, manifestFile).findings.length > 0) failures.push('合法 manifest 误报')
    else positives.add('manifest-valid')
    writeFileSync(join(manifestDir, 'a.txt'), 'jello')
    requireRule(verifyManifest(manifestDir, manifestFile).findings, 'manifest-mismatch', 'manifest 篡改样本未命中')
    let guarded = false
    try {
      assertReportPath(join(directory, 'report.md'), directory)
    } catch {
      guarded = true
      positives.add('report-guard')
    }
    if (!guarded) failures.push('报告路径守卫未拦截 --dir 内路径')
    if (maskText('C:' + '\\Users\\' + 'x').includes('Users')) failures.push('绝对路径掩码未生效')
    else positives.add('mask')
    if (failures.length > 0) return { status: 'fail', detail: failures.join('、') }
    return {
      status: 'pass',
      positives: positives.size,
      referencePositives: badReference.length,
      falsePositives: 0,
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * 比较发现：fail 在前，其次按路径与规则。
 * @param {object} left 发现。
 * @param {object} right 发现。
 * @returns {number} 排序值。
 */
function compareFindings(left, right) {
  if (left.severity !== right.severity) return left.severity === 'fail' ? -1 : 1
  if (left.path !== right.path) return left.path < right.path ? -1 : 1
  return left.rule < right.rule ? -1 : left.rule > right.rule ? 1 : 0
}

/**
 * 转义 Markdown 表格单元格。
 * @param {string} value 原始值。
 * @returns {string} 转义后的值。
 */
function cell(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')
}

/**
 * 写入或追加报告。
 * @param {string | undefined} report 报告路径。
 * @param {string} text 报告内容。
 * @param {boolean} append 是否追加。
 * @returns {void}
 */
function writeReport(report, text, append) {
  if (report === undefined) return
  mkdirSync(dirname(report), { recursive: true })
  if (append && existsSync(report)) appendFileSync(report, `\n${text}\n`)
  else writeFileSync(report, `${text}\n`)
}

/**
 * 主流程。
 * @returns {void}
 */
function main() {
  const dirArg = flagValue('--dir')
  if (dirArg === undefined) throw new Error('必须提供 --dir <导出目录>')
  const directory = resolve(dirArg)
  const reportArg = flagValue('--report')
  const report = reportArg === undefined ? undefined : resolve(reportArg)
  const manifestArg = flagValue('--manifest')
  const manifestPath = manifestArg === undefined ? undefined : resolve(manifestArg)
  const append = process.argv.includes('--append')
  if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error('--dir 不是目录')
  assertReportPath(report, directory)
  context.report = report

  const policy = loadPolicy()
  const rules = policy.rules
  const selfCheck = runSelfCheck(policy)
  if (selfCheck.status !== 'pass') throw new Error(`内置负向自检失败：${selfCheck.detail}`)

  const skipPaths = []
  for (const candidate of [report, manifestPath]) {
    if (candidate === undefined) continue
    const rel = relative(directory, candidate)
    if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) skipPaths.push(candidate)
  }
  const scan = scanDirectory(directory, rules, { skipPaths })
  const reference = checkExcludedReferences(policy, directory, { skipPaths })
  const manifest = verifyManifest(directory, manifestPath)
  const stats = { ...scan.stats, referenceScanned: reference.scanned, manifestChecked: manifest.checked }
  const findings = [
    ...checkExcluded(policy, directory),
    ...checkRequired(policy, directory),
    ...checkMarker(policy, directory),
    ...scan.findings,
    ...reference.findings,
    ...manifest.findings,
  ].sort(compareFindings)
  const failCount = findings.filter(finding => finding.severity === 'fail').length
  const warnCount = findings.filter(finding => finding.severity === 'warn').length
  const printLimit = rules.printLimit ?? 50

  console.log(`verify-public-export: 内置负向自检通过（${selfCheck.positives} 类命中，断链样本 ${selfCheck.referencePositives ?? 0} 类命中，合法样本 ${selfCheck.falsePositives} 误报）`)
  for (const finding of findings.slice(0, printLimit)) {
    console.log(`  ${finding.severity.toUpperCase()} [${finding.rule}] ${finding.path || '(目录)'} ×${finding.count} — ${finding.evidence}`)
  }
  if (findings.length > printLimit) console.log(`  … 其余 ${findings.length - printLimit} 条见报告`)

  const byRule = new Map()
  for (const finding of findings) {
    const entry = byRule.get(finding.rule) ?? { fail: 0, warn: 0, files: new Set() }
    entry[finding.severity] += 1
    if (finding.path !== '') entry.files.add(finding.path)
    byRule.set(finding.rule, entry)
  }
  const ruleRows = [...byRule.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1)).map(([rule, entry]) => (
    `| ${rule} | ${entry.fail} | ${entry.warn} | ${entry.files.size} |`
  ))
  const findingRows = findings.length === 0
    ? ['（无）']
    : ['| 路径 | 规则 | 严重度 | 次数 | 证据（掩码） |', '|---|---|---|---|---|', ...findings.map(finding => (
        `| \`${cell(finding.path || '(目录)')}\` | ${finding.rule} | ${finding.severity} | ${finding.count} | ${cell(finding.evidence)} |`
      ))]
  const binaryRows = stats.binaryFiles.length === 0
    ? ['（无）']
    : ['| 路径 |', '|---|', ...stats.binaryFiles.map(path => `| \`${cell(path)}\` |`)]
  const symlinkRows = stats.symlinkTargets.length === 0
    ? ['（无）']
    : ['| 链接 | 目标（掩码） |', '|---|---|', ...stats.symlinkTargets.map(item => `| \`${cell(item.path)}\` | \`${cell(item.target)}\` |`)]
  const displayDir = maskText(directory, [directory])
  const status = failCount === 0 ? 'pass' : 'fail'
  const section = [
    '## 公开面自检（verify-public-export）',
    '',
    `- 目录：\`${displayDir}\``,
    `- 文件数：${stats.files}（文本扫描 ${stats.scanned}；断链扫描 ${stats.referenceScanned}；manifest 校验 ${stats.manifestChecked}；二进制跳过 ${stats.skippedBinary}；符号链接 ${stats.symlinks}；超限 ${stats.skippedLarge}；不可读 ${stats.unreadable}）`,
    `- 规则自检：${selfCheck.status.toUpperCase()}（负向样本 ${selfCheck.positives} 类命中、断链 ${selfCheck.referencePositives ?? 0} 类命中；合法样本 ${selfCheck.falsePositives} 误报）`,
    `- 发现：${failCount} fail / ${warnCount} warn`,
    '',
    '### 按规则汇总',
    '',
    '| 规则 | fail | warn | 命中文件 |',
    '|---|---|---|---|',
    ...(ruleRows.length === 0 ? ['| （无） | 0 | 0 | 0 |'] : ruleRows),
    '',
    '### 发现明细',
    '',
    ...findingRows,
    '',
    '### 二进制跳过',
    '',
    ...binaryRows,
    '',
    '### 符号链接',
    '',
    ...symlinkRows,
    '',
    '```json',
    JSON.stringify({
      kind: 'verify-public-export',
      dir: displayDir,
      manifestSchema: MANIFEST_SCHEMA,
      fileCount: stats.files,
      scannedFiles: stats.scanned,
      stats,
      failCount,
      warnCount,
      findings,
      selfCheck: { status: selfCheck.status, positives: selfCheck.positives, referencePositives: selfCheck.referencePositives ?? 0, falsePositives: selfCheck.falsePositives },
      status,
    }, null, 2),
    '```',
  ]
  writeReport(report, section.join('\n'), append)

  if (failCount > 0) {
    console.error(`verify-public-export: 失败（${failCount} fail / ${warnCount} warn；完整报告 ${report ?? '未要求'}）`)
    process.exitCode = 1
    return
  }
  console.log(`verify-public-export: 通过${warnCount > 0 ? `（${warnCount} 条 warn 不阻断）` : ''}`)
  process.exitCode = 0
}

const invokedPath = process.argv[1]
const isMain = invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href
if (isMain) {
  try {
    main()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const masked = maskText(message)
    console.error(`verify-public-export: 工具错误：${masked}`)
    try {
      writeReport(context.report, [
        '## 公开面自检（verify-public-export）',
        '',
        `- 工具错误：${masked}`,
        '',
        '```json',
        JSON.stringify({ kind: 'verify-public-export', findings: [{ rule: 'tool-error', severity: 'fail', evidence: masked }], status: 'error' }, null, 2),
        '```',
      ], true)
    } catch {
      // 报告不可写时只保留控制台错误；不得让二次异常吞掉主错误。
    }
    process.exitCode = 1
  }
}
