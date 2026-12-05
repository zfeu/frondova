#!/usr/bin/env node
/**
 * 深度审计矩阵（一条命令）：按当前公开树做横向检查。
 *
 * 与常驻门禁的分工：门禁 = 每次推送/发版必跑的快检；本脚本 = 更贵、更宽的
 * 横切面（当前树全文件、提交消息、工作流配置、仓库态；有令牌时还包括远端
 * 可见性与安全告警）。**节奏：重大操作后 / 转公开前 / 每季度**。
 *
 * 与开发树审计脚本的差异：公开版本不扫描开发历史、不依赖基线 tag，也不
 * 读取任何用户目录凭据文件；远端仓库来自 GITHUB_REPOSITORY。发现新类别时，
 * 应把它固化成 product/gates/ 里的常驻门禁，而不是只留在本矩阵。
 *
 * 用法：node product/release/audit-deep.mjs
 * 退出码：0=全过（允许 SKIP，如无令牌时远端项）；1=有失败项。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMessagePaths, LAYER_FILE, PERSONAL_HOME_PATHS, WINDOWS_ABSOLUTE } from '../gates/leak-patterns.mjs'
import { loadPolicy, validatePublicMarker } from '../gates/public-export-policy.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BENIGN_HIT = /(?:^|\/)(?:tests?|__tests__|benchmarks?|fixtures?|snapshots?)\/|ui-secret-mask|\.agents\/notes|product\/notes|\.spec\.|\.test\./u
// 真实密钥形状（收紧到完整形态；宽模式会把文档/门禁里引用的「模式字样」自身当命中）。
// 走 `-e` 传模式：以 `-` 开头的模式会被 git 当成选项；POSIX ERE 不支持 `(?:…)`。
const SECRET_SHAPES = '-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|(AKIA|ASIA)[0-9A-Z]{16}|sk-(live|test|proj)-[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,}'

const rows = []
const row = (name, status, detail) => rows.push({ name, status, detail })

/** 执行外部命令（不抛异常）。 */
function run(command, args, options = {}) {
  try {
    const stdout = execFileSync(command, args, {
      cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: options.timeout ?? 300_000,
    })
    return { ok: true, out: stdout }
  } catch (error) {
    return { ok: false, out: typeof error.stdout === 'string' ? error.stdout : '', error }
  }
}

// 1) 提交消息（当前公开历史，含正文与合并提交）
{
  const log = run('git', ['log', '-100', '--pretty=format:%h%x09%B%x1e'])
  const problems = []
  for (const record of log.out.split('\x1e')) {
    const trimmed = record.trim()
    if (trimmed === '') continue
    const tab = trimmed.indexOf('\t')
    const sha = tab === -1 ? trimmed.slice(0, 10) : trimmed.slice(0, tab)
    for (const problem of checkMessagePaths(tab === -1 ? '' : trimmed.slice(tab + 1))) problems.push(`${sha} ${problem}`)
  }
  row('提交消息路径（当前历史，最近 100 条）', problems.length === 0 ? 'pass' : 'fail', problems.slice(0, 8).join('；') || '0 命中')
}

// 2) 产品层盘符绝对路径
{
  const listed = run('git', ['ls-files', '-z']).out.split('\0').filter(Boolean)
  const hits = []
  for (const file of listed) {
    if (!LAYER_FILE.test(file) || BENIGN_HIT.test(file)) continue
    const path = join(REPO_ROOT, file)
    if (!existsSync(path)) continue
    let content
    try { content = readFileSync(path, 'utf8') } catch { continue }
    if (content.includes('\0')) continue
    for (const [name, pattern] of WINDOWS_ABSOLUTE) {
      if (pattern.test(content)) { hits.push(`${file} [${name}]`); break }
    }
  }
  row('产品层盘符路径（product/.github/根）', hits.length === 0 ? 'pass' : 'fail', hits.slice(0, 8).join('；') || '0 命中')
}

// 3) 个人 home 路径（公开源码审计；允许策略登记的通用占位名）
{
  const listed = run('git', ['ls-files', '-z']).out.split('\0').filter(Boolean)
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'gates', 'public-export-policy.json'), 'utf8'))
  const allowed = new Set([...(policy.rules?.placeholderUsers ?? []), '...'])
  const hits = []
  for (const file of listed) {
    if (!LAYER_FILE.test(file) || BENIGN_HIT.test(file)) continue
    let content
    try { content = readFileSync(join(REPO_ROOT, file), 'utf8') } catch { continue }
    if (content.includes('\0')) continue
    for (const match of content.matchAll(PERSONAL_HOME_PATHS)) {
      if (!allowed.has(match[1])) { hits.push(`${file}: ${match[0]}`); break }
    }
  }
  row('个人 home 路径（公开树）', hits.length === 0 ? 'pass' : 'fail', hits.slice(0, 8).join('；') || '0 命中')
}

// 4) 当前树 blob 密钥特征（排除测试夹具）
{
  const found = run('git', ['grep', '-l', '-I', '-E', '-e', SECRET_SHAPES, 'HEAD', '--', 'product', '.github', 'README.md', 'AGENTS.md', 'package.json'])
  const hits = []
  let toolError = false
  if (!found.ok) {
    // git grep 退出码 1 = 无命中（正常）；其它 = 工具错误——绝不能读成"干净"。
    if (found.error?.status !== 1) toolError = true
  } else {
    for (const line of found.out.trim().split('\n')) {
      if (line.trim() === '') continue
      const file = line.slice(line.indexOf(':') + 1)
      if (!BENIGN_HIT.test(file)) hits.push(file)
    }
  }
  const detail = toolError ? 'git grep 执行失败' : (hits.slice(0, 8).join('；') || '0 命中')
  row('当前树 blob 密钥特征', hits.length === 0 && !toolError ? 'pass' : 'fail', detail)
}

// 5) 工作流配置：最小权限显式声明、actions SHA 钉死、无 write-all
{
  const dir = join(REPO_ROOT, '.github', 'workflows')
  const problems = []
  for (const name of readdirSync(dir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))) {
    const text = readFileSync(join(dir, name), 'utf8')
    if (!/^permissions:/mu.test(text)) problems.push(`${name} 缺 permissions`)
    if (/write-all/u.test(text)) problems.push(`${name} 使用 write-all`)
    for (const match of text.matchAll(/uses:\s*(\S+)/gu)) {
      if (match[1].startsWith('./')) continue
      if (!/@[0-9a-f]{40}$/u.test(match[1])) problems.push(`${name} 未钉死 ${match[1]}`)
    }
  }
  row('工作流（权限/钉死/write-all）', problems.length === 0 ? 'pass' : 'fail', problems.join('；') || '全部合规')
}

// 6) 公开树标记与自检工作流
{
  const problems = []
  const marker = join(REPO_ROOT, '.frondova-public-export.json')
  if (!existsSync(marker)) problems.push('缺少 .frondova-public-export.json')
  else {
    try {
      const record = JSON.parse(readFileSync(marker, 'utf8'))
      const policy = loadPolicy()
      problems.push(...validatePublicMarker(record, policy.schema))
    } catch (error) {
      problems.push(`marker 不可解析：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const gate = join(REPO_ROOT, '.github', 'workflows', 'public-gates.yml')
  if (!existsSync(gate)) problems.push('缺少 public-gates.yml')
  else if (!/name:\s*public-gates/mu.test(readFileSync(gate, 'utf8'))) problems.push('public-gates.yml 工作流名被改动')
  row('公开树标记与自检工作流', problems.length === 0 ? 'pass' : 'fail', problems.join('；') || '全部存在')
}

// 7) 仓库态：干净、无 stash/旧备份 ref、连通性
{
  const problems = []
  if (run('git', ['status', '--porcelain']).out.trim() !== '') problems.push('工作区不干净')
  if (run('git', ['stash', 'list']).out.trim() !== '') problems.push('存在 stash')
  if (run('git', ['for-each-ref', 'refs/original']).out.trim() !== '') problems.push('存在 refs/original 备份')
  if (!run('git', ['fsck', '--connectivity-only']).ok) problems.push('fsck 连通性失败')
  row('仓库态（干净/无残留/fsck）', problems.length === 0 ? 'pass' : 'fail', problems.join('；') || '全部正常')
}

// 8) 远端设置（需要 GitHub 令牌；无令牌时 SKIP）
{
  const token = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '').trim()
  if (token === '') {
    row('远端设置', 'skip', '无 GH_TOKEN / GITHUB_TOKEN，跳过')
  } else {
    const repo = process.env.GITHUB_REPOSITORY ?? 'zfeu/frondova'
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'frondova-audit' }
    const problems = []
    try {
      const repoResponse = await fetch(`https://api.github.com/repos/${repo}`, { headers, signal: AbortSignal.timeout(20_000) })
      if (repoResponse.status !== 200) throw new Error(`HTTP ${String(repoResponse.status)}`)
      const record = await repoResponse.json()
      if (record.private !== false) problems.push('仓库不是公开仓库')
      const text = `${record.description ?? ''} ${JSON.stringify(record.topics ?? [])}`
      if (WINDOWS_ABSOLUTE.some(([, pattern]) => pattern.test(text))) problems.push('描述/topics 含盘符路径')
      if (PERSONAL_HOME_PATHS.test(text)) problems.push('描述/topics 含个人 home 路径')
      const alerts = await fetch(`https://api.github.com/repos/${repo}/vulnerability-alerts`, { headers, signal: AbortSignal.timeout(20_000) })
      if (alerts.status !== 204) problems.push(`漏洞告警未开启（HTTP ${String(alerts.status)}）`)
      row('远端设置（可见性/告警/描述）', problems.length === 0 ? 'pass' : 'fail', problems.join('；') || 'public；全部正常')
    } catch (error) {
      row('远端设置（可见性/告警/描述）', 'skip', `网络/权限不可达，跳过（${String(error).slice(0, 80)}）`)
    }
  }
}

const width = Math.max(...rows.map(r => [...r.name].length)) + 2
let failed = 0
for (const item of rows) {
  const mark = item.status === 'pass' ? '✓' : item.status === 'skip' ? '—' : '✗'
  if (item.status === 'fail') failed += 1
  console.log(`${mark} ${item.name.padEnd(width)} ${item.detail}`)
}
console.log(failed === 0 ? '\naudit-deep: 全过（SKIP 项见上）' : `\naudit-deep: ${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
