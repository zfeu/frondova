#!/usr/bin/env node
/**
 * 产物洁净门禁：最终 app.asar 里不得出现 TypeScript 源码 / source map / 测试框架
 * （自有源码、测试、.map 回潮会被这层拦住，不只靠一次性审计）。
 *
 * 判据（命中即红）：文件名以 `.ts` / `.tsx` / `.map` 结尾；路径含 `vitest`；
 * 或含 `.test.js` / `.spec.js`（含第三方依赖自带的测试文件，正式包不应携带）；
 * 或含 `.pdb`（调试符号携带本机构建路径，不属于交付物）。
 *
 * 用法：node product/gates/verify-artifact-clean.mjs [win-unpacked 产物目录]
 * 省略参数时用默认目标；产物不存在时跳过（源码面运行）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const artifact = process.argv[2] !== undefined && process.argv[2] !== ''
  ? resolve(process.argv[2])
  : resolve(REPO_ROOT, 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts', 'win-unpacked')
const asar = join(artifact, 'resources', 'app.asar')
if (!existsSync(asar)) {
  console.log(`verify-artifact-clean: 跳过（无产物：${asar}）`)
  process.exit(0)
}

const buf = readFileSync(asar)
const latin = buf.toString('latin1')
const start = latin.indexOf('{"files"')
if (start < 0) { console.error('verify-artifact-clean: 无法解析 app.asar 头'); process.exit(1) }
let depth = 0, inStr = false, esc = false, i = start
for (; i < latin.length; i += 1) {
  const c = latin[i]
  if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
  if (c === '"') inStr = true
  else if (c === '{') depth += 1
  else if (c === '}') { depth -= 1; if (depth === 0) { i += 1; break } }
}
const tree = JSON.parse(latin.slice(start, i))
const bad = []
const walk = (node, prefix) => {
  for (const [k, v] of Object.entries(node.files ?? {})) {
    const path = prefix ? `${prefix}/${k}` : k
    if (v.files) { walk(v, path); continue }
    if (/\.(?:ts|tsx|map)$/u.test(path)) bad.push(`自有源码/映射：${path}`)
    else if (/\.pdb$/iu.test(path)) bad.push(`调试符号：${path}`)
    else if (/vitest/u.test(path)) bad.push(`测试框架：${path}`)
    else if (/\.(?:test|spec)\.(?:[cm]?js)$/u.test(path)) bad.push(`测试文件：${path}`)
    else if (/\/node_modules\/.*\/\.github\//u.test(path)) bad.push(`第三方仓库元数据：${path}`)
  }
}
walk(tree, '')

if (bad.length > 0) {
  console.error(`verify-artifact-clean: 产物含不应交付的文件 ${bad.length} 个，拒绝：`)
  for (const item of bad.slice(0, 40)) console.error(`  ${item}`)
  process.exit(1)
}
console.log('verify-artifact-clean: 通过（app.asar 无 .ts/.tsx/.map/.pdb/vitest）')
