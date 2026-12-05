#!/usr/bin/env node
/**
 * 门禁七：供应链漏洞守卫。
 *
 * 运行 `pnpm audit --prod`，对照 `audit-baseline.json` 的已接受清单：
 * - 出现基线之外的新漏洞（按 GHSA id 判定）→ 失败。处置路径：优先 overrides
 *   升级到修复版（参照 pnpm-workspace.yaml overrides 的生命周期注释）；
 *   修复需 major 升级时审阅可达性后入册基线。
 * - 基线中已消失的条目 → 提示清理（不失败；公告状态随版本解析波动）。
 * - `pnpm audit` 自身失败（如网络不可达）→ 以退出码 2 报告，不算"通过"。
 * - 公告源活性探针：2026-11-30 事故——本机代理把 npm 公告 bulk POST 响应掏空，
 *   本地 audit 返回 0 项而 CI 直连报 23 项（本地假绿）。现在审计强制绕过代理，
 *   并用已知漏洞包做探针；探针拿不到公告才允许判定"无漏洞"，否则 exit 2。
 *
 * 用法：node product/gates/verify-audit.mjs
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const baseline = JSON.parse(readFileSync(join(GATE_DIR, 'audit-baseline.json'), 'utf8'))
const acceptedIds = new Set(baseline.accepted.map(item => item.id))

/** 公告源活性探针：已知漏洞版本必须能取到公告，否则数据源不可信（代理/镜像掏空响应）。 */
async function advisorySourceLive() {
  try {
    const response = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lodash: ['4.17.20'] }),
      signal: AbortSignal.timeout(20000),
    })
    const json = await response.json()
    return Array.isArray(json?.lodash) && json.lodash.length > 0
  } catch {
    return false
  }
}

if (!(await advisorySourceLive())) {
  console.error('verify-audit: 公告源探针失败（取不到已知漏洞公告）——审计结果不可信，不判通过')
  process.exit(2)
}

// 绕过任何本机/环境代理：pnpm audit 走 .npmrc 的 proxy 时可能拿到空响应（2026-11-30 事故）。
const env = { ...process.env }
for (const key of ['npm_config_proxy', 'npm_config_https_proxy', 'npm_config_http_proxy',
  'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key]
env.npm_config_proxy = ''
env.npm_config_https_proxy = ''
env.npm_config_http_proxy = ''
env.NO_PROXY = '*'

// pnpm 调用方式必须可移植：本机 corepack 位于 node 同级 node_modules，
// 而 GitHub 托管 runner 不在该路径（2026-11-30 实测：写死路径导致 exit 2）。
// 策略一：本机 corepack.js 直调；策略二：PATH 上的 corepack（托管 runner 由
// `corepack enable` 提供；Windows 下是 .cmd 需要 shell）。
const legacyCorepack = join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'corepack.js')
const strategies = [
  ...(existsSync(legacyCorepack) ? [{ command: process.execPath, prefix: [legacyCorepack], shell: false }] : []),
  { command: 'corepack', prefix: [], shell: process.platform === 'win32' },
]

const auditArgs = ['pnpm', 'audit', '--prod', '--json', '--config.proxy=', '--config.https-proxy=']
let raw = ''
let executed = false
let lastError
for (const strategy of strategies) {
  try {
    raw = execFileSync(strategy.command, [...strategy.prefix, ...auditArgs],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000, env, shell: strategy.shell })
    executed = true
    break
  } catch (error) {
    // pnpm audit 在发现漏洞时以非零退出；JSON 仍在 stdout。真正执行失败时 stdout 为空。
    const stdout = typeof error.stdout === 'string' ? error.stdout : ''
    if (stdout.trim() !== '') { raw = stdout; executed = true; break }
    lastError = error
  }
}

if (!executed) {
  console.error('verify-audit: pnpm audit 执行失败（corepack/pnpm 不可用，或网络/registry 不可达时不算通过）')
  console.error(String(lastError?.stderr ?? lastError).slice(0, 400))
  process.exit(2)
}

const advisoryId = a => a.github_advisory_id ?? a.url?.split('/').pop()
const advisories = Object.values(JSON.parse(raw).advisories ?? {})
const novel = advisories.filter(a => !acceptedIds.has(advisoryId(a)))
const vanished = baseline.accepted.filter(item => !advisories.some(a => advisoryId(a) === item.id))

if (novel.length > 0) {
  console.error(`verify-audit: ${novel.length} 个基线之外的新供应链漏洞，需处置`)
  for (const a of novel.slice(0, 30)) {
    console.error(`  [${a.severity}] ${a.module_name} ${a.vulnerable_versions} ${advisoryId(a)} — ${a.title.slice(0, 70)}`)
  }
  if (novel.length > 30) console.error(`  … 其余 ${novel.length - 30} 项省略`)
  process.exit(1)
}

for (const item of vanished) {
  console.warn(`verify-audit: 基线条目已消失，建议清理：${item.id} ${item.module}（${item.reason}）`)
}

console.log(`verify-audit: 通过（生产依赖树 ${advisories.length} 项公告，全部在已接受基线内；基线 ${baseline.accepted.length} 条）`)
