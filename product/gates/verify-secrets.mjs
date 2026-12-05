#!/usr/bin/env node
/**
 * 持续密钥 / 内部路径门禁：已跟踪源码与文档里不得出现——真实密钥/令牌，或
 * 构建机的仓库根、用户 home、用户名（本地环境路径在远端文档里是垃圾也是泄露）。
 *
 * 排除：测试/基准/夹具/快照（故意含假值）、`ui-secret-mask`（掩码功能字面量）、
 * `.agents/notes` 与内部冻结笔记（按纪律不改）、锁文件；并允许
 * 已知假占位（keyless-installed-*）。
 *
 * 用法：node product/gates/verify-secrets.mjs
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAYER_FILE, WINDOWS_ABSOLUTE } from './leak-patterns.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BENIGN = /(?:^|\/)(?:tests?|__tests__|benchmarks?|fixtures?|snapshots?)\/|ui-secret-mask|\.agents\/notes|product\/notes|\.spec\.|\.test\.|pnpm-lock\.yaml|package-lock\.json|\.i18n\.yaml/u
const TEXT_EXT = /\.(?:ts|tsx|js|mjs|cjs|json|ya?ml|md|env|sh|ps1|pem|key|txt|cfg|ini|toml)$/u
const ALLOWED = ['keyless-installed-web-no-call', 'keyless-installed-tui-no-call', 'ghp_exampletoken']

/** 构建机内部路径：仓库根（CI 与本机都足够具体、不会误报）；Windows 本机额外查用户 home（本机是泄漏源头）。用户名裸词太通用（CI 上是 runner，遍布工作流）故不单查，避免误报。 */
const INTERNAL = [REPO_ROOT, ...(process.platform === 'win32' ? [homedir()] : [])]
  .filter(value => typeof value === 'string' && value.length > 4)


const PATTERNS = [
  ['github-token', /gh[pousr]_[A-Za-z0-9]{36,}/gu],
  ['github-pat', /github_pat_[A-Za-z0-9_]{50,}/gu],
  ['aws-akid', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu],
  ['google-api', /AIza[0-9A-Za-z_-]{35}/gu],
  ['slack', /xox[baprs]-[A-Za-z0-9-]{10,}/gu],
  ['stripe-openai', /sk-(?:live|test|proj)-[A-Za-z0-9]{20,}/gu],
  ['gitlab-pat', /glpat-[A-Za-z0-9_-]{20,}/gu],
  ['aliyun', /\bLTAI[0-9A-Za-z]{12,}/gu],
  ['tencent', /\bAKID[A-Za-z0-9]{13,}/gu],
  ['jwt', /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu],
  ['private-key-body', /-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/\s=]{40,}/gu],
  ['assigned-secret', /(?:api[_-]?key|secret|access[_-]?token|auth[_-]?token|password)["']?\s*[:=]\s*["'][A-Za-z0-9+/_\-]{28,}["']/giu],
]

const files = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 268435456 }).split('\0').filter(Boolean)
const hits = []
for (const file of files) {
  if (BENIGN.test(file) || !TEXT_EXT.test(file)) continue
  let stat
  try { stat = statSync(join(REPO_ROOT, file)) } catch { continue }
  if (stat.size > 1024 * 1024) continue
  let content
  try { content = readFileSync(join(REPO_ROOT, file), 'utf8') } catch { continue }
  if (content.includes('\0')) continue
  for (const [name, pattern] of PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(content)) !== null) {
      if (ALLOWED.some(allowed => match[0].includes(allowed))) continue
      hits.push(`${file}: [${name}] ${match[0].slice(0, 40).replace(/[\r\n]+/gu, ' ')}`)
      break
    }
  }
  if (INTERNAL.some(internal => content.includes(internal))) {
    hits.push(`${file}: [内部路径/标识] 含构建机仓库根、用户 home 或用户名`)
  }
  if (LAYER_FILE.test(file)) {
    for (const [name, pattern] of WINDOWS_ABSOLUTE) {
      const match = pattern.exec(content)
      if (match !== null) {
        const snippet = content.slice(Math.max(0, match.index - 20), match.index + 40).replace(/[\r\n]+/gu, ' ')
        hits.push(`${file}: [${name}] 本机盘符绝对路径（…${snippet}…）`)
      }
    }
  }
}

if (hits.length > 0) {
  console.error(`verify-secrets: ${hits.length} 处疑似真实密钥/令牌/内部路径（已排除测试/示例/历史 note），拒绝：`)
  for (const hit of hits.slice(0, 40)) console.error(`  ${hit}`)
  process.exit(1)
}
console.log(`verify-secrets: 通过（${files.length} 个已跟踪文件，无真实密钥/令牌/内部路径）`)
