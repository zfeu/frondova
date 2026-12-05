#!/usr/bin/env node
/**
 * 发布品牌验收摘要。
 *
 * 读取去化策略、露出面通道台账、偏离台账与标识符锚点，生成一段可直接写进
 * GitHub Actions job summary / Release notes 的 markdown。它只汇总台账事实，
 * 不替代门禁结果——门禁由发布流水线在构建后强制执行，失败即停。
 *
 * 用法：node product/release/brand-report.mjs [--version <v>] [--channel <preview|stable>] [--out <file>]
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const GATE_DIR = join(REPO_ROOT, 'product', 'gates')

const flagValue = flag => {
  const index = process.argv.indexOf(flag)
  return index !== -1 ? process.argv[index + 1] : undefined
}

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const policy = readJson(join(GATE_DIR, 'product-policy.json'))
const surfaces = readJson(join(GATE_DIR, 'brand-surfaces.json'))
const allowlist = readJson(join(GATE_DIR, 'allowlist.json'))
const identifiers = readJson(join(GATE_DIR, 'identifiers.json'))
const version = readJson(join(REPO_ROOT, 'product', 'version.json'))

const versionArg = flagValue('--version') ?? version.version
const channelArg = flagValue('--channel') ?? 'preview'
const outArg = flagValue('--out')
const today = process.env.FRONDOVA_TODAY ?? new Date().toISOString().slice(0, 10)

const counts = { automated: 0, manual: 0, pending: 0 }
for (const surface of surfaces.surfaces) counts[surface.status] += 1
const pendingEntries = allowlist.allow.filter(entry => typeof entry === 'object' && entry.upstreamStatus === 'pending')
const reviewDates = [
  ...policy.acceptedHits.map(entry => entry.reviewBy),
  ...allowlist.allow.filter(entry => typeof entry === 'object').map(entry => entry.reviewBy),
  ...surfaces.surfaces.map(surface => surface.reviewBy),
].filter(value => typeof value === 'string').sort()
const nextReview = reviewDates[0] ?? 'n/a'
const expired = [
  ...policy.acceptedHits.map(entry => ({ label: `acceptedHits ${entry.prefix}`, reviewBy: entry.reviewBy })),
  ...allowlist.allow.filter(entry => typeof entry === 'object').map(entry => ({ label: `allowlist ${entry.path}`, reviewBy: entry.reviewBy })),
  ...surfaces.surfaces.map(surface => ({ label: `surface ${surface.id}`, reviewBy: surface.reviewBy })),
].filter(entry => entry.reviewBy < today)

const lines = [
  '## 品牌验收摘要',
  '',
  `- 产品版本：\`${versionArg}\`（引擎 \`${version.engine}\`，上游基线 \`${version.upstream.tag}\`）`,
  `- 渠道：\`${channelArg}\``,
  `- 去化扫描：${String(policy.forbid.length)} 条禁用规则，${String(policy.uiSurface.include.length)} 类 UI 扫描面`,
  `- 露出面通道：${String(surfaces.surfaces.length)} 个（自动 ${String(counts.automated)} / 人工 ${String(counts.manual)} / 待接入 ${String(counts.pending)}）`,
  `- 标识符锚点：${String(identifiers.anchors.length)} 个（冻结）`,
  `- 登记豁免：${String(policy.acceptedHits.length)} 条（acceptedHits）；偏离台账：${String(allowlist.allow.length)} 条（待上游 ${String(pendingEntries.length)} 条）`,
  `- 最近复核日期：${nextReview}；已到期：${String(expired.length)} 条`,
  `- 归因：LICENSE + THIRD_PARTY_NOTICES.md 保留（去化不涉及归因层）`,
  '- 交付物：安装包 + blockmap + `SBOM.cdx.json` + `BUILD-INFO.json` + `SHA256SUMS.txt`',
  '',
  '| 露出面通道 | 状态 | 扫描方式 |',
  '| --- | --- | --- |',
  ...surfaces.surfaces.map(surface => `| ${surface.id} | ${surface.status} | \`${surface.scan}\` |`),
  '',
  '门禁结果以发布流水线的 `run-all` 步骤为准；本摘要只证明「扫描面与豁免台账已登记、未过期」。',
]

if (expired.length > 0) {
  lines.push('', '> 警告：存在已到期豁免，门禁应已失败；请复核后更新 reviewBy 或删除条目。')
}

const markdown = `${lines.join('\n')}\n`
if (outArg !== undefined) {
  writeFileSync(resolve(outArg), markdown)
  console.log(`brand-report: 已写入 ${resolve(outArg)}`)
} else {
  process.stdout.write(markdown)
}
