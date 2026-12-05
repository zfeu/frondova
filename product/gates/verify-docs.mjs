#!/usr/bin/env node
/**
 * 门禁十一：文档一致性。
 *
 * 交接文档最容易「写的时候对、后来就不对」。本门禁把这件事变成可执行检查：
 *
 *   1. 交接文档必须存在且非空；
 *   2. 活文档与活代码里不得用中文数字写死会漂移的门禁计数——
 *      数量只由 status.mjs 现场输出，文档只写规则（历史笔记 product/notes/ 不在此列，
 *      那是当时的记录，改写等于伪造历史）；
 *   3. 文档提到的门禁脚本必须真实存在并已接入 run-all.mjs；
 *   4. 文档里带目录的路径引用（如 `product/docs/x.md`）必须存在；
 *   5. 交接卡的门禁表必须覆盖 run-all.mjs 的全部门禁（新增门禁必须同步）；
 *   6. 快速门禁清单必须与 ci-local.mjs 的定义一致（新增/删除必须同步活文档）；
 *   7. 项目性质术语：权威定义在位，活文档不得使用可被 git 拓扑误读的绝对句；
 *   8. CHANGELOG 首个版本节之前不得有游离内容（自动维护头被改写或拼接）；
 *   9. 台账状态一致性：更新 feed 已投递时 brand-surfaces 不得仍为 pending。
 *
 * 用法：node product/gates/verify-docs.mjs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/**
 * 必须存在的仓库标准文件（相对仓库根）。
 *
 * 这是"仓库规范"的可执行部分：只在文档里写、没有门禁守，就等于没有规范。
 */
const REQUIRED_DOCS = [
  'product/docs/handoff.md',
  'CHANGELOG.md',
  'VERSIONING.md',
  'SECURITY.md',
]

/** 参与一致性校验的文档（存在才校验）。 */
const CHECKED_DOCS = [
  'product/docs/handoff.md',
  'product/README.md',
  '../START-HERE.md',
]

/** 写死的门禁数量：数量会随门禁增减漂移，只能由 status.mjs 输出。 */
const STALE_COUNT = /(?:[一二三四五六七八九十]+门禁|[一二三四五六七八九十]+快)(?![速门])/u

/** 带目录的仓库相对路径引用（裸文件名不校验，避免误报）。 */
const PATH_REFERENCE = /`((?:[\w.-]+\/)+[\w.-]+\.(?:md|mjs|json|yml|yaml|ts|tsx))`/gu

/** 文档里出现的产品门禁脚本名（只认 product/gates 下真实存在的 .mjs）。 */
const GATE_REFERENCE = /\b(verify-[a-z-]+)\.mjs\b/gu

/**
 * 判断一个 verify-*.mjs 是否是产品门禁（位于 product/gates）。
 * @param script - 带扩展名的脚本名。
 * @returns 是否是产品门禁。
 */
function isProductGate(script) {
  return existsSync(join(GATE_DIR, script))
}

/** 裸脚本名可能所在的目录。 */
const SCRIPT_DIRS = ['product/gates', 'product/release', 'product/ci', 'scripts']

/**
 * 从 run-all.mjs 解析实际编排的门禁脚本顺序。
 * @returns 脚本文件名列表。
 */
function actualGates() {
  const text = readFileSync(join(GATE_DIR, 'run-all.mjs'), 'utf8')
  return [...text.matchAll(/script: '([^']+)'/gu)].map(match => match[1])
}

/**
 * 判断一个裸脚本名在已知目录里是否存在。
 * @param script - 带扩展名的脚本名。
 * @returns 是否存在。
 */
function scriptExists(script) {
  return SCRIPT_DIRS.some(directory => existsSync(join(REPO_ROOT, directory, script)))
}

const failures = []
const gates = actualGates()
if (gates.length === 0) failures.push('run-all.mjs 没有解析到任何门禁脚本')

for (const relative of REQUIRED_DOCS) {
  if (!existsSync(join(REPO_ROOT, relative))) failures.push(`交接文档缺失：${relative}`)
}

const docs = []
for (const relative of CHECKED_DOCS) {
  const path = resolve(REPO_ROOT, relative)
  if (!existsSync(path)) continue
  if (statSync(path).size === 0) { failures.push(`${relative}: 空文件`); continue }
  docs.push({ label: relative, path })
}

for (const doc of docs) {
  const lines = readFileSync(doc.path, 'utf8').split(/\r?\n/)

  for (const [index, line] of lines.entries()) {
    // 1. 写死的门禁数量
    if (STALE_COUNT.test(line)) {
      failures.push(`${doc.label}:${String(index + 1)} 写死门禁数量（数量以 status.mjs 输出为准）：${line.trim().slice(0, 80)}`)
    }
    // 2. 产品门禁脚本必须存在且已接入（只校验 product/gates 下真实存在的门禁；
    //    product/release 下的发布工具如 verify-release.mjs 不是门禁，跳过）
    for (const match of line.matchAll(GATE_REFERENCE)) {
      const script = `${match[1]}.mjs`
      if (!isProductGate(script)) continue
      if (!gates.includes(script)) {
        failures.push(`${doc.label}:${String(index + 1)} 门禁 ${script} 存在但未接入 run-all.mjs`)
      }
    }
    // 3. 带目录的路径引用必须存在（相对仓库根、相对文档自身目录、相对上级目录）
    for (const match of line.matchAll(PATH_REFERENCE)) {
      const reference = match[1]
      const candidates = [
        join(REPO_ROOT, reference),
        resolve(dirname(doc.path), reference),
        resolve(REPO_ROOT, '..', reference),
      ]
      if (!candidates.some(candidate => existsSync(candidate))) {
        failures.push(`${doc.label}:${String(index + 1)} 引用了不存在的路径 ${reference}`)
      }
    }
  }
}

// 4. 交接卡的门禁表必须覆盖全部实际门禁
const handoff = docs.find(doc => doc.label === 'product/docs/handoff.md')
if (handoff !== undefined) {
  const text = readFileSync(handoff.path, 'utf8')
  for (const script of gates) {
    const bare = script.replace(/\.mjs$/u, '')
    if (!text.includes(script) && !text.includes(bare)) {
      failures.push(`product/docs/handoff.md: 门禁表漏写 ${script}（新增门禁必须同步交接卡）`)
    }
  }
}

// 4b. START-HERE 的门禁地图必须覆盖全部实际门禁（入口文档不能只列一半）。
const startHerePath = resolve(REPO_ROOT, '..', 'START-HERE.md')
if (existsSync(startHerePath)) {
  const startHere = readFileSync(startHerePath, 'utf8')
  for (const script of gates) {
    const bare = script.replace(/\.mjs$/u, '')
    if (!startHere.includes(bare)) {
      failures.push(`../START-HERE.md: 门禁地图漏写 ${script}（入口文档必须与 run-all 同步）`)
    }
  }
}

// 5. 快速门禁清单必须与 ci-local.mjs 的定义一致。
const ciLocalPath = join(REPO_ROOT, 'product', 'release', 'ci-local.mjs')
const ciLocal = readFileSync(ciLocalPath, 'utf8')
const fastBlock = ciLocal.slice(ciLocal.indexOf("if (command === 'gates')"), ciLocal.indexOf("if (command === 'rehearse')"))
const fastGates = [...fastBlock.matchAll(/join\(GATE_DIR, '(verify-[a-z-]+)\.mjs'\)/gu)].map(match => match[1])
if (fastGates.length === 0) failures.push('ci-local.mjs: 未解析到快速门禁清单')
const FAST_GATE_SURFACES = [
  ['product/docs/handoff.md', '**快速门禁**'],
  ['../START-HERE.md', '**快速门禁**'],
  ['product/docs/ci.md', 'L1 的快速门禁'],
]
for (const [relative, marker] of FAST_GATE_SURFACES) {
  const path = resolve(REPO_ROOT, relative)
  if (!existsSync(path)) {
    // START-HERE 在仓库根之外，CI checkout 不会带它；仓库内文档缺失仍然失败。
    if (!relative.startsWith('../')) failures.push(`快速门禁文档缺失：${relative}`)
    continue
  }
  const line = readFileSync(path, 'utf8').split(/\r?\n/u).find(value => value.includes(marker))
  if (line === undefined) { failures.push(`${relative}: 缺少「${marker}」清单`); continue }
  for (const gate of fastGates) {
    if (!line.includes(gate)) failures.push(`${relative}: 快速门禁清单漏写 ${gate}`)
  }
}

// 6. 项目性质术语：权威定义在位；活文档不得使用可被 git 拓扑误读的绝对句。
//    判定看同步关系（brand-boundary 第 10 节），不看提交图或平台标记。
const TERM_AUTHORITY = 'product/docs/brand-boundary.md'
const TERM_REQUIRED = ['分叉（fork）', '下游发行版（downstream distribution）']
const FORK_ABSOLUTE = /(?:不是|非)\s*fork\b/iu
const TERM_SURFACES = [
  'product/docs/handoff.md',
  'product/README.md',
  '../START-HERE.md',
  'AGENTS.md',
]
const authorityPath = join(REPO_ROOT, TERM_AUTHORITY)
if (!existsSync(authorityPath)) {
  failures.push(`术语权威文件缺失：${TERM_AUTHORITY}`)
} else {
  const authority = readFileSync(authorityPath, 'utf8')
  for (const term of TERM_REQUIRED) {
    if (!authority.includes(term)) failures.push(`${TERM_AUTHORITY}: 缺少术语定义 ${term}`)
  }
}
for (const relative of TERM_SURFACES) {
  const path = resolve(REPO_ROOT, relative)
  if (!existsSync(path)) continue
  const surfaceLines = readFileSync(path, 'utf8').split(/\r?\n/u)
  for (const [index, line] of surfaceLines.entries()) {
    if (FORK_ABSOLUTE.test(line)) {
      failures.push(`${relative}:${String(index + 1)} 使用可被 git 拓扑误读的绝对表述（改为「非分叉的下游发行版」并链接术语定义）`)
    }
  }
}

// 7. CHANGELOG 自动维护头之前不得有游离内容（生成器幂等缺陷或手工拼接的回潮）。
const changelogText = readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8')
const firstSectionAt = changelogText.search(/^## /mu)
const changelogPreamble = (firstSectionAt === -1 ? changelogText : changelogText.slice(0, firstSectionAt)).trimEnd()
const preambleLines = changelogPreamble.split(/\r?\n/u).filter(line => line.trim() !== '')
if (preambleLines[0] !== '# 变更日志' || preambleLines.length !== 3 || !changelogPreamble.includes('自动维护')) {
  failures.push('CHANGELOG.md: 首个版本节前存在游离内容或自动维护头被改写（重跑 changelog.mjs 归一）')
}

// 8. 台账状态一致性：更新 feed 已由发布流程投递时，brand-surfaces 不能仍写 pending。
const surfacesPath = join(REPO_ROOT, 'product', 'gates', 'brand-surfaces.json')
const surfaceRegistry = JSON.parse(readFileSync(surfacesPath, 'utf8'))
const updateFeed = (surfaceRegistry.surfaces ?? []).find(surface => surface?.id === 'update-feed')
const publishCnbSource = readFileSync(join(REPO_ROOT, 'product', 'release', 'publish-cnb.mjs'), 'utf8')
if (updateFeed?.status === 'pending' && /bootstrapStable|feedName/u.test(publishCnbSource)) {
  failures.push('brand-surfaces.json: update-feed 仍为 pending，但发布流程已投递 feed（先改台账再改文档）')
}

// 9. 全量扫描"活文档 + 活代码"里的写死门禁计数。
//    只查 CHECKED_DOCS 会漏掉 ci.md / remote/README.md / 脚本注释里的漂移（2026-11-25 实测漏了 8 处）。
//    product/notes/ 是历史记录，刻意排除。
const SCAN_ROOTS = ['product']
const SCAN_SKIP_DIRS = new Set(['node_modules', 'lib', 'dist', 'notes'])
const SCAN_EXTENSIONS = /\.(?:md|mjs|ya?ml)$/u

/**
 * 递归扫描一个目录，收集写死门禁计数的位置。
 * @param {string} dir 绝对目录。
 * @returns {void}
 */
function scanCounts(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SCAN_SKIP_DIRS.has(entry.name)) scanCounts(path)
      continue
    }
    if (!SCAN_EXTENSIONS.test(entry.name)) continue
    if (path === fileURLToPath(import.meta.url)) continue // 本文件含正则字面量
    const lines = readFileSync(path, 'utf8').split(/\r?\n/u)
    lines.forEach((line, index) => {
      if (STALE_COUNT.test(line)) {
        failures.push(`${path.replace(`${REPO_ROOT}\\`, '').replace(`${REPO_ROOT}/`, '')}:${String(index + 1)} 写死了门禁计数（用"全量门禁/快速门禁"表述）`)
      }
    })
  }
}
for (const root of SCAN_ROOTS) scanCounts(resolve(REPO_ROOT, root))

if (failures.length > 0) {
  console.error(`verify-docs: ${String(failures.length)} 处文档不一致`)
  for (const failure of failures.slice(0, 40)) console.error(`  ${failure}`)
  if (failures.length > 40) console.error(`  … 其余 ${String(failures.length - 40)} 处省略`)
  console.error('  处理方式：文档只写规则、不写易变数字；门禁清单以 run-all.mjs 为准并同步交接卡。')
  process.exit(1)
}

console.log(`verify-docs: 通过（${String(docs.length)} 份文档与 ${String(gates.length)} 个门禁一致；无写死数量、引用均存在）`)
