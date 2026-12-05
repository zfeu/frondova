#!/usr/bin/env node
/**
 * 门禁六：目录卫生校验。
 *
 * 开发目录只应存在源码、配置与上游构建系统自己的 gitignored 缓存。一次性
 * 测试脚本、诊断转储、空输出文件属于残留，必须在收尾时清理。本脚本把它们
 * 找出来并失败，避免开发目录变成大杂烩。
 *
 * 用法：node product/gates/verify-hygiene.mjs
 */

import { readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, extname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/** 永不扫描的目录：依赖与上游构建缓存。 */
const SKIP_DIRECTORIES = new Set(['node_modules', '.git', '.desktop-build', 'lib', 'dist', 'build', '.artifacts'])

/** 禁止出现在开发目录的临时产物后缀。 */
const FORBIDDEN_EXTENSIONS = new Set(['.log', '.tmp', '.pyc', '.dmp', '.etl'])

/** 禁止出现在开发目录根部的临时文件名。 */
const FORBIDDEN_ROOT_NAMES = new Set(['audit.json', 'tsconfig.tsbuildinfo.bak'])

const violations = []

/**
 * 递归检查目录。断链目录（失效 junction 等）作为残留上报，而不是让门禁
 * 以未捕获异常崩掉——那会让「目录变脏」这个本该被指出的事实变成噪音。
 * @param directory - 当前目录。
 * @param depth - 相对仓库根的层数。
 */
function walk(directory, depth) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    violations.push(`不可访问目录（断链或权限问题，请删除或修复）: ${directory.slice(REPO_ROOT.length + 1)}`
      + `${error && typeof error === 'object' && 'code' in error ? `（${error.code}）` : ''}`)
    return
  }
  for (const entry of entries) {
    const path = join(directory, entry.name)
    const rel = path.slice(REPO_ROOT.length + 1)
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name) || entry.name === '__pycache__') {
        if (entry.name === '__pycache__') violations.push(`残留目录: ${rel}`)
        continue
      }
      walk(path, depth + 1)
      continue
    }
    if (!entry.isFile()) continue
    const extension = extname(entry.name).toLowerCase()
    if (FORBIDDEN_EXTENSIONS.has(extension)) violations.push(`残留文件: ${rel}`)
    if (depth === 0 && FORBIDDEN_ROOT_NAMES.has(entry.name)) violations.push(`根目录残留: ${rel}`)
    let size
    try {
      size = statSync(path).size
    } catch {
      violations.push(`不可访问文件（断链或权限问题）: ${rel}`)
      continue
    }
    if (size === 0 && depth === 0) violations.push(`空文件: ${rel}`)
  }
}

walk(REPO_ROOT, 0)

if (violations.length > 0) {
  // 试验场位置随仓库推导（与 build-windows 的 TEMP 跨卷重定向同源），不硬编码本机路径。
  const sandbox = resolve(REPO_ROOT, '..', 'frondova-e2e-artifacts')
  console.error(`verify-hygiene: 发现 ${violations.length} 处残留，请移动到 ${sandbox} 或删除`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}

console.log('verify-hygiene: 通过（开发目录无残留）')
