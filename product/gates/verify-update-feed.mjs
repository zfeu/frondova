#!/usr/bin/env node
/**
 * 门禁十四：更新源与自动更新配置。
 *
 * 应用内自动更新与代码签名已解耦（无证书时 electron-updater 跳过 Authenticode
 * 校验，完整性靠更新 feed 的 SHA512）。这带来两条必须守住的规则，否则要么
 * 去化回潮、要么给用户一个静默失效的更新器：
 *
 *   1. **不得回落到上游域名**：任何 `download.deepseek.com` 之类的上游下载域
 *      都不允许出现在更新源配置里（去化硬要求）。
 *   2. **更新源必须是可拼路径的 HTTPS 基址**：裸 origin 走 COS 风格嵌套目录；
 *      带路径的基址走**平铺** feed（CNB Release 附件名不能含 `/`）。凭据、查询串、
 *      片段一律禁止——网盘分享链接因此不能当更新源。
 *
 * 检查项：
 *   - `desktop-auto-update-environment.mjs` 不含上游下载域；
 *   - production 部署必须从 env 读 origin（不允许 fixedOrigin 硬编码）；
 *   - `httpsOrigin` 仍拒绝路径/查询/凭据（防止有人放宽校验）；
 *   - `electron-builder-config.mjs` 的 publish 与 DSH_DESKTOP_AUTO_UPDATE_FEED 开关一致；
 *   - `.env.windows.example` 记录了 DOWNLOAD_PROD_ORIGIN 与关闭开关；
 *   - 交付目录若存在 develop/nightly/stable/latest feed，其 version 与 product/version.json 一致，
 *     且引用的安装包与 blockmap 都在同目录（离线可核对）。
 *
 * 用法：node product/gates/verify-update-feed.mjs [--release-dir <目录>]
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/** 上游下载域：出现在更新源配置里即视为去化回潮。 */
const UPSTREAM_DOWNLOAD_DOMAIN = /download(?:-test)?\.deepseek\.com/iu

const failures = []
const notes = []

const readText = relative => readFileSync(join(REPO_ROOT, relative), 'utf8')

const RELEASE_WORKFLOW = '.github/workflows/release.yml'
const PROMOTE_WORKFLOW = '.github/workflows/promote.yml'

// 1. 更新环境解析器：不得含上游域名，production 必须走 env。
const environmentPath = 'apps/desktop-publisher/src/desktop-auto-update-environment.mjs'
const environment = readText(environmentPath)
if (UPSTREAM_DOWNLOAD_DOMAIN.test(environment)) {
  failures.push(`${environmentPath}: 仍引用上游下载域（去化回潮）`)
}
const productionBlock = environment.split('production: {')[1]?.split('},')[0] ?? ''
if (productionBlock === '') {
  failures.push(`${environmentPath}: 找不到 production 部署块`)
} else {
  if (/fixedOrigin:\s*'https?:\/\//u.test(productionBlock)) {
    failures.push(`${environmentPath}: production 仍硬编码 fixedOrigin（必须从 env 读）`)
  }
  if (!/originEnvName:\s*'DOWNLOAD_PROD_ORIGIN'/u.test(productionBlock)) {
    failures.push(`${environmentPath}: production 必须用 DOWNLOAD_PROD_ORIGIN 作为唯一 origin 来源`)
  }
}

// 2. 基址校验不得放宽：允许受控路径（平铺 feed），但必须仍拒绝凭据、查询、片段。
for (const guard of ["parsed.search !== ''", "parsed.username !== ''", "parsed.hash !== ''"]) {
  if (!environment.includes(guard)) failures.push(`${environmentPath}: httpsBase 校验被放宽（缺 ${guard}）`)
}
for (const required of ['export function httpsBase', 'const flat = basePath !== \'\'']) {
  if (!environment.includes(required)) failures.push(`${environmentPath}: 缺少平铺 feed 支持（${required}）`)
}

// 3. 打包配置：publish 必须由启用判定驱动，且不再按 unsigned 直接置空。
const builderPath = 'apps/desktop/scripts/electron-builder-config.mjs'
const builder = readText(builderPath)
if (!builder.includes('resolveDesktopAutoUpdateEnabled')) {
  failures.push(`${builderPath}: 未使用 resolveDesktopAutoUpdateEnabled 判定是否启用更新`)
}
if (/const update = unsigned \? undefined/u.test(builder)) {
  failures.push(`${builderPath}: 更新源仍与 unsigned 硬耦合（应解耦，靠启用判定）`)
}
if (!/publish:\s*update === undefined \? null/u.test(builder)) {
  failures.push(`${builderPath}: publish 未按 update 是否存在决定（应 update 为空时 null）`)
}

// 3b. 启用判定本身：开关语义与 origin 前置条件必须成立。
for (const guard of [
  'export function resolveDesktopAutoUpdateEnabled',
  "DSH_DESKTOP_AUTO_UPDATE_FEED must be 0 or 1",
  'if (flag === \'0\') return false',
]) {
  if (!environment.includes(guard)) failures.push(`${environmentPath}: 启用判定缺少 ${guard}`)
}

// 3c. stable 更新通道必须可切换：只在缺失时 seed，已有 stable 只能由 promote 改写。
const publishCnbPath = 'product/release/publish-cnb.mjs'
const publishCnb = readText(publishCnbPath)
if (!publishCnb.includes('async function bootstrapStable')) {
  failures.push(`${publishCnbPath}: 缺少 stable seed 逻辑（应用内切换正式版会 404）`)
} else {
  if (!/if \(exists\) return/u.test(publishCnb)) {
    failures.push(`${publishCnbPath}: stable seed 未在存在时提前返回（develop 会覆盖已有 stable）`)
  }
  if (!publishCnb.includes('await bootstrapStable(')) {
    failures.push(`${publishCnbPath}: 发布流程未调用 stable seed（首次发布正式版 switch 会 404）`)
  }
}

// 3d. stable 提升必须保留 7 天门槛与显式占位例外（VERSIONING §6）。
const promoteGatePath = 'product/release/promote.mjs'
const promoteSource = readText(promoteGatePath)
for (const needle of ["'min-age-days'", "'allow-immature'", 'ageDays < minAgeDays', 'isRollback']) {
  if (!promoteSource.includes(needle)) failures.push(`${promoteGatePath}: 缺少 7 天提升门槛（${needle}）`)
}

// 3d-2. stable 自动提升：必须存在每日执行器、7 天计算与暂停开关。
// 候选选择已抽到纯函数模块；执行器必须显式引用它，能力证据在纯函数模块里校验。
const promoteStablePath = 'product/release/promote-stable.mjs'
if (statSync(join(REPO_ROOT, promoteStablePath), { throwIfNoEntry: false })?.isFile() !== true) {
  failures.push(`${promoteStablePath}: 缺少 stable 自动提升执行器`)
} else {
  const promoteStable = readText(promoteStablePath)
  for (const needle of ['STABLE_PROMOTION_HOLD', 'releaseDate', "'min-age-days'", 'promote.mjs', "from './stable-candidate.mjs'"]) {
    if (!promoteStable.includes(needle)) failures.push(`${promoteStablePath}: 缺少自动提升能力（${needle}）`)
  }
  const stableCandidatePath = 'product/release/stable-candidate.mjs'
  if (statSync(join(REPO_ROOT, stableCandidatePath), { throwIfNoEntry: false })?.isFile() !== true) {
    failures.push(`${stableCandidatePath}: 缺少 stable 候选选择纯函数`)
  } else {
    const stableCandidate = readText(stableCandidatePath)
    for (const needle of [
      'export function compareVersions',
      'export function isMature',
      'export function selectStableCandidate',
      'published_at',
      'draft',
      'github-release',
      'tag_name',
    ]) {
      if (!stableCandidate.includes(needle)) failures.push(`${stableCandidatePath}: 缺少候选选择能力（${needle}）`)
    }
  }
}
const promoteWorkflowPath = PROMOTE_WORKFLOW
if (statSync(join(REPO_ROOT, promoteWorkflowPath), { throwIfNoEntry: false })?.isFile() !== true) {
  failures.push(`${promoteWorkflowPath}: 缺少 stable 每日提升工作流`)
} else {
  const promoteWorkflow = readText(promoteWorkflowPath)
  for (const needle of ['schedule:', 'promote-stable.mjs', 'CNB_TOKEN', 'GH_TOKEN', 'STABLE_PROMOTION_HOLD']) {
    if (!promoteWorkflow.includes(needle)) failures.push(`${promoteWorkflowPath}: 缺少 ${needle}`)
  }
}

// 3e. 强制更新策略：生产发布不得带 .invalid/.example 占位；unsigned 必须 omit policy。
const releaseWorkflowPath = RELEASE_WORKFLOW
if (statSync(join(REPO_ROOT, releaseWorkflowPath), { throwIfNoEntry: false })?.isFile() !== true) {
  failures.push(`${releaseWorkflowPath}: 缺少发布工作流`)
} else {
  const releaseWorkflow = readText(releaseWorkflowPath)
  if (/MANDATORY_UPDATE_(?:PROD|TEST)_ORIGIN\s*=\s*https?:\/\/[^\s"']+\.(?:invalid|example)/iu.test(releaseWorkflow)) {
    failures.push(`${releaseWorkflowPath}: 生产发布不得使用 .invalid/.example 强制更新 origin`)
  }
}
const builderConfig = readText('apps/desktop/scripts/electron-builder-config.mjs')
if (!builderConfig.includes('unsigned builds must omit the mandatory update policy')) {
  failures.push('apps/desktop/scripts/electron-builder-config.mjs: 缺少 unsigned 构建必须 omit policy 的硬校验')
}
// unsigned 预览（任意平台）都必须 omit 强制更新策略：0.3 起统一写成 `unsigned ? undefined`
// 并加显式 throw 兜底，取代旧的 `(packagesMacOS || packagesWindows) && unsigned` 条件。
const omitPolicy = builderConfig.includes('const policy = unsigned ? undefined :')
  || builderConfig.includes('(packagesMacOS || packagesWindows) && unsigned')
if (!omitPolicy) {
  failures.push('apps/desktop/scripts/electron-builder-config.mjs: unsigned 尚未 omit 强制更新策略')
}

// 4. env 示例必须记录接入点与关闭开关。
const envExamplePath = 'apps/desktop/.env.windows.example'
const envExample = readText(envExamplePath)
for (const key of ['DOWNLOAD_PROD_ORIGIN', 'DSH_DESKTOP_AUTO_UPDATE_FEED']) {
  if (!envExample.includes(key)) failures.push(`${envExamplePath}: 缺少 ${key} 的说明`)
}

// 4b. CNB 投递脚本：必须流式上传、上传后回读校验、按 API 要求的字段名提交，
//     并且要引导 stable 渠道（应用设置里有「正式版」选项，缺 feed 会 404）。
const cnbPath = 'product/release/publish-cnb.mjs'
if (statSync(join(REPO_ROOT, cnbPath), { throwIfNoEntry: false })?.isFile() !== true) {
  failures.push(`${cnbPath}: 缺少 CNB 投递脚本`)
} else {
  const cnb = readText(cnbPath)
  for (const [label, needle] of [
    ['流式上传（Readable.toWeb）', 'Readable.toWeb'],
    ['API 字段 asset_name', 'asset_name'],
    ['上传后回读校验', 'verifyFeed'],
    ['is_latest 置位', 'is_latest'],
    ['stable 渠道引导', 'bootstrapStable'],
    ['同版本/降级保护', 'guardVersion'],
  ]) {
    if (!cnb.includes(needle)) failures.push(`${cnbPath}: 缺少${label}`)
  }
}

// 4b-2. 提升脚本必须存在（stable 渠道只能通过"提升同一份字节"改变指针）。
const promotePath = 'product/release/promote.mjs'
if (statSync(join(REPO_ROOT, promotePath), { throwIfNoEntry: false })?.isFile() !== true) {
  failures.push(`${promotePath}: 缺少 stable 提升脚本`)
}

// 4c. 发布工作流必须注入生产基址、前置校验令牌、并把 feed 投递到 CNB。
const workflowPath = RELEASE_WORKFLOW
const workflow = readText(workflowPath)
for (const [label, needle] of [
  ['生产基址注入', 'DOWNLOAD_PROD_ORIGIN=https://cnb.cool/frondova/desktop-releases/-/releases/download/latest'],
  ['CNB_TOKEN 前置校验', 'CNB_TOKEN: ${{ secrets.CNB_TOKEN }}'],
  ['CNB 上传步骤', 'publish-cnb.mjs'],
]) {
  if (!workflow.includes(needle)) failures.push(`${workflowPath}: 缺少${label}`)
}

// 5. 交付目录若已有更新 feed（latest/develop/nightly/stable），校验其内部一致性。
const flagIndex = process.argv.indexOf('--release-dir')
const releaseDir = flagIndex !== -1 && process.argv[flagIndex + 1] !== undefined
  ? resolve(process.argv[flagIndex + 1])
  : undefined
if (releaseDir !== undefined) {
  if (statSync(releaseDir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    failures.push(`--release-dir 不是目录：${releaseDir}`)
  } else {
    const productVersion = JSON.parse(readText('product/version.json')).version
    // 只认更新 feed；builder-debug.yml 等构建元数据不是 feed，不能按 feed 校验。
    const FEED_NAME = /^(?:latest|develop|nightly|stable)(?:-mac)?\.ya?ml$/u
    const feeds = readdirSync(releaseDir).filter(name => FEED_NAME.test(name))
    if (feeds.length === 0) {
      notes.push(`${releaseDir}: 未发现更新 feed（未启用自动更新的交付属预期）`)
    }
    for (const feed of feeds) {
      const text = readFileSync(join(releaseDir, feed), 'utf8')
      const version = /^version:\s*(.+)$/mu.exec(text)?.[1]?.trim().replace(/^['"]|['"]$/gu, '')
      if (version === undefined) failures.push(`${feed}: 缺少 version 字段`)
      else if (version !== productVersion) failures.push(`${feed}: version ${version} 与产品版本 ${productVersion} 不一致`)
      for (const field of ['path', 'sha512', 'size']) {
        // size 只出现在 files 列表项里（有缩进）；path/sha512 是顶层字段。
        const pattern = field === 'size' ? /^\s+size:/mu : new RegExp(`^${field}:`, 'mu')
        if (!pattern.test(text)) failures.push(`${feed}: 缺少 ${field} 字段`)
      }
      const artifact = /^path:\s*(.+)$/mu.exec(text)?.[1]?.trim().replace(/^['"]|['"]$/gu, '')
      if (artifact !== undefined) {
        if (!existsSync(join(releaseDir, artifact))) failures.push(`${feed}: 引用的安装包不存在 ${artifact}`)
        if (!existsSync(join(releaseDir, `${artifact}.blockmap`))) failures.push(`${feed}: 缺少差分 blockmap ${artifact}.blockmap`)
      }
    }
  }
}

if (failures.length > 0) {
  console.error(`verify-update-feed: ${String(failures.length)} 处更新源问题`)
  for (const failure of failures) console.error(`  ${failure}`)
  for (const note of notes) console.error(`  （提示）${note}`)
  process.exit(1)
}

const noteText = notes.length > 0 ? `；${notes.join('；')}` : ''
console.log(`verify-update-feed: 通过（更新源与签名解耦、无上游域名、origin 校验完整${noteText}）`)
