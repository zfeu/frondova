#!/usr/bin/env node
/**
 * 门禁九：标识符冻结 canary。
 *
 * 「去化」只允许作用于用户可见的字符串与资源；上游包名、CLI 命令名、协议路由、
 * 配置文件名、引擎环境变量属于兼容契约，一旦改名会同时打穿上游同步、插件生态、
 * 用户数据与升级路径。本门禁对 identifiers.json 的锚点做存在性断言：谁改名、
 * 谁删除、谁把上游标识符自有化，都会在这里红灯。
 *
 * 这是 canary 而不是全量扫描：锚点覆盖每类契约的代表，成本低、误报少。上游
 * 合法变更（例如协议升级）时，更新 identifiers.json 并在内部维护笔记记录
 * 原因，而不是直接放宽断言。
 *
 * 用法：node product/gates/verify-identifiers.mjs
 */

import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const manifest = JSON.parse(readFileSync(join(GATE_DIR, 'identifiers.json'), 'utf8'))

if (!Array.isArray(manifest.anchors) || manifest.anchors.length === 0) {
  console.error('verify-identifiers: identifiers.json 没有 anchors')
  process.exit(1)
}

const problems = []
const seen = new Set()
for (const [index, anchor] of manifest.anchors.entries()) {
  if (typeof anchor !== 'object' || anchor === null) {
    problems.push(`锚点 #${String(index)}：必须是对象`)
    continue
  }
  if (typeof anchor.id !== 'string' || anchor.id === '') problems.push(`锚点 #${String(index)}：缺 id`)
  else if (seen.has(anchor.id)) problems.push(`锚点 #${String(index)}：id 重复（${anchor.id}）`)
  else seen.add(anchor.id)
  if (typeof anchor.file !== 'string' || anchor.file === '') problems.push(`锚点 #${String(index)}：缺 file`)
  if (typeof anchor.pattern !== 'string' || anchor.pattern === '') problems.push(`锚点 #${String(index)}：缺 pattern`)
  if (typeof anchor.reason !== 'string' || anchor.reason === '') problems.push(`锚点 #${String(index)}：缺 reason`)
}

if (problems.length > 0) {
  console.error(`verify-identifiers: identifiers.json 结构非法（${String(problems.length)} 处）`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}

const failures = []
for (const anchor of manifest.anchors) {
  const path = resolve(REPO_ROOT, anchor.file)
  if (statSync(path, { throwIfNoEntry: false }) === undefined) {
    failures.push(`[${anchor.id}] 文件不存在：${anchor.file}（${anchor.reason}）`)
    continue
  }
  let pattern
  try {
    pattern = new RegExp(anchor.pattern, 'u')
  } catch (error) {
    failures.push(`[${anchor.id}] 正则非法：${error instanceof Error ? error.message : String(error)}`)
    continue
  }
  const text = readFileSync(path, 'utf8')
  if (!pattern.test(text)) failures.push(`[${anchor.id}] 锚点缺失：${anchor.file} 不再匹配 /${anchor.pattern}/（${anchor.reason}）`)
}

if (failures.length > 0) {
  console.error(`verify-identifiers: ${String(failures.length)} 个标识符锚点失守`)
  for (const failure of failures) console.error(`  ${failure}`)
  console.error('  处理方式：确认是上游合法变更还是误改；合法变更更新 identifiers.json 并在内部维护笔记记录，误改立即还原。')
  process.exit(1)
}

console.log(`verify-identifiers: 通过（${String(manifest.anchors.length)} 个标识符锚点全部在位）`)
