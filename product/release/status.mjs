#!/usr/bin/env node
/**
 * 项目状态速览：给「新会话 / 新贡献者 / 换工具」的第一条命令。
 *
 * 所有数字都从仓库里的权威文件现场读取，不依赖记忆，也不会像文档那样过期。
 * 它回答四个问题：
 *   1. 这是什么产品、钉在哪个上游基线；
 *   2. 现在有哪些门禁与工作流；
 *   3. 工作区有哪些未提交改动（有没有半成品）；
 *   4. 该读哪几份文档、下一步做什么。
 *
 * 用法：node product/release/status.mjs
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from '../gates/git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const GATE_DIR = join(REPO_ROOT, 'product', 'gates')

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const version = readJson(join(REPO_ROOT, 'product', 'version.json'))
const allowlist = readJson(join(GATE_DIR, 'allowlist.json'))
const identifiers = readJson(join(GATE_DIR, 'identifiers.json'))

/**
 * 从 run-all.mjs 现场解析门禁清单，避免手写数字过期。
 * @returns {{number: string, script: string}[]} 门禁列表。
 */
function gateList() {
  const text = readFileSync(join(GATE_DIR, 'run-all.mjs'), 'utf8')
  const entries = []
  for (const match of text.matchAll(/\{ number: '([^']+)', script: '([^']+)'/gu)) {
    entries.push({ number: match[1], script: match[2] })
  }
  return entries
}

/**
 * 列出公开工作流；公开仓库只应包含本仓库自有的发布/维护流水线。
 * @returns {string[]} 工作流文件名。
 */
function workflowList() {
  const dir = join(REPO_ROOT, '.github', 'workflows')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => name.endsWith('.yml') || name.endsWith('.yaml')).sort()
}

const GIT = resolveGit()
/**
 * 运行 git 并返回按行输出。
 * @param args - git 参数。
 * @param trim - 是否去掉行首尾空白（porcelain 状态码带前导空格，必须保留）。
 * @returns 非空行；git 不可用时为空数组。
 */
function gitLines(args, trim = true) {
  if (GIT === undefined) return []
  const result = spawnSync(GIT, ['-c', 'core.quotepath=false', ...args], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const lines = (result.stdout ?? '').split('\n').filter(line => line !== '')
  return trim ? lines.map(line => line.trim()).filter(line => line !== '') : lines
}

const gates = gateList()
const status = gitLines(['status', '--porcelain'], false)
const modified = status.filter(line => line.startsWith(' M')).length
const untracked = status.filter(line => line.startsWith('??')).length
const pending = allowlist.allow.filter(entry => typeof entry === 'object' && entry.upstreamStatus === 'pending').length
const today = new Date().toISOString().slice(0, 10)
const reviewDates = allowlist.allow
  .filter(entry => typeof entry === 'object' && typeof entry.reviewBy === 'string')
  .map(entry => entry.reviewBy)
  .sort()
const nextReview = reviewDates[0] ?? 'n/a'
const expired = reviewDates.filter(date => date < today).length
const markerPath = join(REPO_ROOT, '.frondova-public-export.json')
const marker = existsSync(markerPath) ? readJson(markerPath) : undefined
const workflows = workflowList()

const DOCS = [
  ['README.md', '产品自述、构建与运行、发布与安全边界'],
  ['product/docs/maintenance.md', '公开维护：本地检查、发布流程、更新源与已知限制'],
  ['SECURITY.md', '安全边界与漏洞报告渠道'],
  ['VERSIONING.md', '版本、渠道与更新语义'],
  ['product/docs/public-snapshot.md', '公开源码树的历史与边界说明'],
]

console.log('元多叶 / Frondova —— 产品状态速览')
console.log('='.repeat(60))
console.log(`产品版本：${version.version}（引擎 ${version.engine}）`)
console.log(`上游基线：${version.upstream.tag} @ ${version.upstream.commit.slice(0, 7)}`)
if (marker !== undefined) console.log(`公开树标记：${typeof marker.format === 'string' ? marker.format : 'unknown'}（.frondova-public-export.json）`)
console.log('')
console.log(`门禁：共 ${gates.length} 个（run-all 编排）`)
for (const gate of gates) console.log(`  门禁${gate.number}  ${gate.script}`)
console.log(`工作流：${workflows.length === 0 ? '未找到' : workflows.join(' / ')}`)
console.log('')
console.log(`偏离台账：${allowlist.allow.length} 条（待上游 ${pending} 条）`)
console.log(`标识符锚点：${identifiers.anchors.length} 个（冻结）`)
console.log(`豁免复核：最近 ${nextReview}，已到期 ${expired} 条`)
console.log('')
console.log(`工作区：已修改 ${modified} 个，未跟踪 ${untracked} 个`)
if (modified + untracked > 0) console.log('  ⚠ 有未提交改动——先跑门禁确认没有半成品')
console.log('')
console.log('先读这些文档（按顺序）：')
for (const [path, note] of DOCS) {
  const exists = existsSync(join(REPO_ROOT, path))
  console.log(`  ${exists ? '✓' : '✗'} ${path}  —  ${note}`)
}
console.log('')
console.log('下一步：')
console.log('  1) node product/release/ci-local.mjs gates --public   # 公开检查（不依赖开发历史/产物）')
console.log('  2) pnpm run typecheck                                  # 安装依赖后检查 TypeScript')
console.log('  3) node product/release/status.mjs                    # 回到本速览')
console.log('')
console.log('发版时（按顺序）：')
console.log('  1) node product/release/version.mjs <版本>              # 版本唯一源，并提交版本变更')
console.log('  2) node product/release/preflight-release.mjs --version <版本>   # 发布前检查')
console.log('  3) git tag v<版本> && git push origin main v<版本>       # release.yml：构建→门禁→签名→CNB→GitHub Release→postflight')
console.log('  4) node product/release/postflight-release.mjs --version <版本>   # 三处一致性复核')
console.log('  5) 满 7 天后由 promote.yml（或手动 promote-stable.mjs）提升 stable')
console.log('')
console.log('硬规则（不要做）：')
console.log('  · 不改上游包名/CLI 名/协议路由/配置键/环境变量（identifiers.json 会拦）')
console.log('  · 不改插件运行时/加载器/API；新能力=新插件注册到既有 seam')
console.log('  · 不批量改名去化；去化只动露出层字符串与资源')
console.log('  · 发布 tag 一经推送不得移动/重建；失败后升 PATCH 版本重新发布')
console.log('  · 凭据只从环境变量/仓库 Secret 读取，不写入工作树、日志或产物')
