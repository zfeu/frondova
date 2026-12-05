#!/usr/bin/env node
/**
 * 门禁二十一：依赖覆盖纪律。
 *
 * 2026-11-30 两次实测教训催生：
 *  - 0.1.55：`vite` 用「裸覆盖」全局推到 8.2.4，把按 Vite 6 类型编写的应用侧
 *    一并拉上 8.x，构建期 TS 直接打崩——裸覆盖不区分版本线。
 *  - 0.1.54：公告批量更新后发布才在 verify-audit 拦下；覆盖写进
 *    pnpm-workspace.yaml 时没有「逐条复核 + 钉死」的强制环节。
 *
 * 两条纪律，fail-closed：
 *   R1 登记：overrides 里每条「版本覆盖」（非 link:/file:/workspace:）
 *      必须在 pins.json 有一条能匹配该行的钉死条目——没登记 = 没复核。
 *   R2 范围化：锁文件里同一包存在多条已解析版本线时，禁止裸覆盖
 *      （不带 `@版本` selector）——必须写成 `'pkg@<旧线版本>': '<目标版>'`
 *      只命中该线。父级限定写法（`parent>child`）天然范围化，不适用 R2。
 *
 * 用法：node product/gates/verify-overrides.mjs
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const WORKSPACE_FILE = 'pnpm-workspace.yaml'

const workspace = readFileSync(join(REPO_ROOT, WORKSPACE_FILE), 'utf8')
const manifest = JSON.parse(readFileSync(join(GATE_DIR, 'pins.json'), 'utf8'))
const lock = readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8')

/** pins.json 里针对 pnpm-workspace.yaml 的行级钉死（编译为正则）。 */
const pins = manifest.pins
  .filter(pin => pin.file === WORKSPACE_FILE && typeof pin.pattern === 'string')
  .map(pin => new RegExp(pin.pattern, 'm'))

/**
 * 解析 overrides 段的条目。
 * @returns {{ line: string, key: string, value: string }[]} 原始行、去引号键值。
 */
function parseOverrides() {
  const lines = workspace.split(/\r?\n/u)
  const start = lines.findIndex(line => /^overrides:\s*$/u.test(line))
  if (start === -1) return []
  const entries = []
  for (const line of lines.slice(start + 1)) {
    if (/^\S/u.test(line)) break
    if (/^\s*(?:#.*)?$/u.test(line)) continue
    const match = /^\s+(?:'([^']+)'|([^:\s#][^:]*?)):\s*(.+?)\s*$/u.exec(line)
    if (match === null) continue
    const key = match[1] ?? match[2]
    const value = match[3].replace(/^'(.*)'$/u, '$1')
    entries.push({ line, key, value })
  }
  return entries
}

/**
 * 从锁文件统计每个包的全部已解析版本（`packages:`/`snapshots:` 键）。
 * @returns {Map<string, Set<string>>} 包名 → 版本集合。
 */
function resolveLines() {
  const versions = new Map()
  const pattern = /^ {2}'?((?:@[^/'\s]+\/)?[^@'\s]+)@([^'\s:()]+)'?(?:\([^)]*\))*:\s*$/gmu
  for (const match of lock.matchAll(pattern)) {
    const [, name, version] = match
    if (!/^\d/u.test(version)) continue
    if (!versions.has(name)) versions.set(name, new Set())
    versions.get(name).add(version)
  }
  return versions
}

/**
 * 拆分 override 键为包名与是否有版本 selector。
 * @param key - override 键（如 `vite`、`vite@6.4.3`、`'@hono/node-server@1.19.17'`、`parent>child`）。
 * @returns {{ parent: boolean, name: string, hasSelector: boolean }} 解析结果。
 */
function parseKey(key) {
  if (key.includes('>')) {
    const child = key.slice(key.lastIndexOf('>') + 1)
    const index = child.startsWith('@') ? child.indexOf('@', 1) : child.indexOf('@')
    return { parent: true, name: index === -1 ? child : child.slice(0, index), hasSelector: index !== -1 }
  }
  const index = key.startsWith('@') ? key.indexOf('@', 1) : key.indexOf('@')
  return { parent: false, name: index === -1 ? key : key.slice(0, index), hasSelector: index !== -1 }
}

const failures = []
const overrides = parseOverrides()
if (overrides.length === 0) failures.push(`${WORKSPACE_FILE}: 未解析到任何 overrides 条目`)

const lines = resolveLines()
let bareSingle = 0
for (const entry of overrides) {
  const pinned = pins.some(pattern => pattern.test(entry.line))
  const isLink = /^(?:link|file|workspace):/u.test(entry.value)
  if (!pinned && !isLink) {
    failures.push(`未登记的版本覆盖（pins.json 缺少匹配条目）：${entry.line.trim()}`)
    continue
  }
  const { parent, name, hasSelector } = parseKey(entry.key)
  if (parent || hasSelector) continue
  const resolved = [...(lines.get(name) ?? [])]
  if (resolved.length > 1) {
    failures.push(
      `裸覆盖 ${name} 命中多条版本线（${resolved.sort().join(', ')}）——改为 ` +
      `'${name}@<旧线版本>': '<目标版>' 的范围化写法，只命中该线`,
    )
    continue
  }
  bareSingle += 1
}

if (failures.length > 0) {
  console.error(`verify-overrides: ${String(failures.length)} 条覆盖纪律失守`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(
  `verify-overrides: 通过（${String(overrides.length)} 条覆盖全部已登记；` +
  `${String(bareSingle)} 条裸覆盖均为单版本线，余为范围化或父级限定）`,
)
