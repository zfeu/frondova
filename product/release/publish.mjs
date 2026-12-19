#!/usr/bin/env node
/**
 * 交付发布：把构建产物从构建缓存复制进交付目录，并生成校验和、SBOM 与构建来源清单。
 *
 * 开发目录只保留构建缓存，交付目录只保留可分发文件。本脚本是两者之间唯一
 * 的通道，避免安装包散落在开发目录里。每批交付同时生成 CycloneDX SBOM 与
 * BUILD-INFO，并把它们纳入 SHA256SUMS——依赖清单、构建来源与安装包一起校验、一起留档。
 *
 * 交付目录按渠道分：`preview/<版本>` 收未签名构建，`stable/<版本>` 只收已签名
 * 的正式构建。渠道必须显式给出，默认 preview——未签名产物不能冒充正式版。
 *
 * 版本唯一源：版本号取自 product/version.json，不再人工另报。`--version` 仍可
 * 显式传入，但必须与唯一源一致（防手误），否则拒绝交付。
 *
 * 命名纪律：安装包必须叫 `Frondova-<版本>-<os>-<arch>.exe`（及配套
 * `.exe.blockmap`），与 electron-builder 的 artifactName 一致；旧命名链
 * （如 `yuanduoye-<engine>`、带 `-unsigned` 后缀）一律拒绝入交付区。
 *
 * 用法：node product/release/publish.mjs --from <产物目录> [--version <版本号>] [--channel preview|stable] [--update-channel develop|nightly|stable] [--package-set <desktop-packages.json>]
 *
 * 更新元数据：打包侧用 `--publish never`，electron-builder 不写 `latest.yml`；
 * 本步骤按实际安装包重算 size/sha512 生成 `<更新渠道>.yml`，并纳入 SHA256SUMS。
 * 交付渠道（preview/stable）与更新渠道（develop/nightly/stable）互相独立。
 *
 * 渠道对齐上游三渠道模型（rc.1+）：`develop` 是公开的开发版渠道（每次发布的主 feed）；
 * `nightly` 是隐藏的每日构建渠道（连点五次解锁）；`stable` 是正式版（7 天成熟提升）。
 * 写 develop 时同时写一份同字节的 `nightly.yml`（兼容已解锁 nightly 的用户）。
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')

/** 交付目录：与开发目录同级（三目录纪律），随仓库位置自动推导；环境变量仅用于测试隔离。 */
const RELEASE_ROOT = process.env.FRONDOVA_RELEASE_ROOT !== undefined
  ? resolve(process.env.FRONDOVA_RELEASE_ROOT)
  : join(REPO_ROOT, '..', 'frondova-release')

/** 产品版本唯一源。 */
const PRODUCT_VERSION = JSON.parse(
  readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8'),
).version

/**
 * 读取 `--name value` 形式的命令行参数。
 * @param name - 参数名（含前缀）。
 * @returns 参数值；缺省时返回 undefined。
 */
function arg(name) {
  const index = process.argv.indexOf(name)
  if (index === -1 || process.argv[index + 1] === undefined) return undefined
  return process.argv[index + 1]
}

const fromArg = arg('--from')
if (fromArg === undefined) {
  console.error('publish: 缺少 --from <产物目录>；用法：node product/release/publish.mjs --from <产物目录> [--version <版本号>] [--channel preview|stable]')
  process.exit(1)
}
const from = resolve(fromArg)
const packageSetArg = arg('--package-set')
const requestedVersion = arg('--version')
const channel = process.argv.includes('--channel') ? arg('--channel') : 'preview'
if (channel !== 'preview' && channel !== 'stable') {
  console.error(`publish: 未知渠道 ${channel}；只接受 preview 或 stable`)
  process.exit(1)
}
if (requestedVersion !== undefined && requestedVersion !== PRODUCT_VERSION) {
  console.error(`publish: --version ${requestedVersion} 与版本唯一源 product/version.json（${PRODUCT_VERSION}）不一致`)
  process.exit(1)
}
const version = PRODUCT_VERSION
const destination = join(RELEASE_ROOT, channel, version)

/** 更新渠道：写入 feed 文件名（`develop.yml` / `nightly.yml` / `stable.yml`）。交付渠道与更新渠道是两件事。 */
const updateChannel = arg('--update-channel') ?? 'develop'
if (updateChannel !== 'develop' && updateChannel !== 'nightly' && updateChannel !== 'stable') {
  console.error(`publish: 未知更新渠道 ${updateChannel}；只接受 develop、nightly 或 stable`)
  process.exit(1)
}

/**
 * 转义正则元字符，用于把版本号嵌入命名纪律正则。
 * @param text - 待转义文本。
 * @returns 转义后的文本。
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** 安装包命名纪律：Frondova-<版本>-<os>-<arch>.exe（及其 blockmap）。 */
const artifactNamePattern = new RegExp(
  `^Frondova-${escapeRegExp(version)}-(?:win|mac|linux)-(?:x64|arm64)(?:\\.exe)?\\.(?:exe|blockmap)$`, 'u',
)

if (statSync(from, { throwIfNoEntry: false }) === undefined) {
  console.error(`publish: 产物目录不存在：${from}`)
  process.exit(1)
}
if (from.toLowerCase().startsWith(RELEASE_ROOT.toLowerCase())) {
  console.error('publish: 产物目录不能位于交付目录内')
  process.exit(1)
}

// 先全量校验，再落地复制：任何命名违规都不应产生半份交付。
const candidates = []
const violations = []
for (const entry of readdirSync(from, { withFileTypes: true })) {
  if (!entry.isFile()) continue
  if (!/\.(exe|blockmap)$/u.test(entry.name)) continue
  if (!artifactNamePattern.test(entry.name)) {
    violations.push(`${entry.name}（不符合 Frondova-${version}-<os>-<arch> 命名纪律）`)
    continue
  }
  if (entry.name.endsWith('.exe') && !existsSyncSafe(join(from, `${entry.name}.blockmap`))) {
    violations.push(`${entry.name}（缺少配套 .exe.blockmap）`)
    continue
  }
  // 反向配对：孤儿 blockmap 同样拒绝——校验和不能为不存在的安装包背书。
  if (entry.name.endsWith('.exe.blockmap') && !existsSyncSafe(join(from, entry.name.slice(0, -'.blockmap'.length)))) {
    violations.push(`${entry.name}（缺少配套 .exe）`)
    continue
  }
  candidates.push(entry.name)
}
if (violations.length > 0) {
  console.error('publish: 产物命名不符合交付纪律，拒绝交付：')
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
if (candidates.length === 0) {
  console.error(`publish: ${from} 下没有可交付的安装包`)
  process.exit(1)
}

/**
 * 存在性探测（不抛异常）。
 * @param path - 目标路径。
 * @returns 是否存在。
 */
function existsSyncSafe(path) {
  return statSync(path, { throwIfNoEntry: false }) !== undefined
}

mkdirSync(destination, { recursive: true })

// 先生成 SBOM，再复制安装包：SBOM 失败时不应留下半份交付。
// 构建产物目录的兄弟 package-set/desktop-packages.json 是载荷级包集；找到时按载荷生成，
// 找不到才退回锁文件口径并明确告警。
const siblingPackageSet = resolve(from, '..', 'package-set', 'desktop-packages.json')
const packageSetPath = packageSetArg === undefined
  ? (existsSync(siblingPackageSet) ? siblingPackageSet : undefined)
  : resolve(packageSetArg)
const sbomPath = join(destination, 'SBOM.cdx.json')
const sbomArgs = [join(HERE, 'sbom.mjs'), '--out', sbomPath]
if (packageSetPath !== undefined) sbomArgs.push('--package-set', packageSetPath)
else console.warn('publish: 未找到 desktop-packages.json；SBOM 将以 workspace-lockfile 口径生成，不冒充安装包载荷')
const sbom = spawnSync(process.execPath, sbomArgs, { stdio: 'inherit' })
if (sbom.error !== undefined) {
  console.error(`publish: 无法启动 SBOM 生成：${sbom.error.message}`)
  process.exit(1)
}
if (sbom.status !== 0) {
  console.error(`publish: SBOM 生成失败（exit ${String(sbom.status ?? 'signal')}），拒绝交付`)
  process.exit(1)
}
const sbomBytes = readFileSync(sbomPath)

/**
 * 生成 electron-updater 的更新元数据（`<更新渠道>.yml`）。
 *
 * 打包用 `--publish never`，electron-builder 因此不写更新元数据；而应用内更新必须
 * 有它。这里按**实际产物**重算 size 与 sha512 生成，元数据与安装包不会脱钩。
 *
 * 上游三渠道模型：`develop` 是公开的开发版渠道（每次发布的主 feed）；`nightly` 是
 * 隐藏的每日构建渠道（连点五次解锁后才可选）。两者是同一"每版直发"通道的公开面与
 * 隐藏面——写其中任一个时同时写另一个同字节副本，否则解锁 nightly 的用户切到
 * 「每日构建」时会 404。`stable` 是正式版，由 promote 按 7 天成熟度维护。
 * @param installerName - 交付目录中的安装包文件名。
 * @returns 生成的 feed 文件名列表。
 */
function writeUpdateFeed(installerName) {
  const bytes = readFileSync(join(destination, installerName))
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const feed = [
    `version: ${version}`,
    'files:',
    `  - url: ${installerName}`,
    `    sha512: ${sha512}`,
    `    size: ${bytes.length}`,
    `path: ${installerName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n')
  const names = updateChannel === 'stable' ? ['stable.yml'] : ['develop.yml', 'nightly.yml']
  for (const name of names) writeFileSync(join(destination, name), feed)
  return names
}

// 构建来源清单先生成再复制：它列出本批全部交付文件（候选安装包 + SBOM），
// 失败时不会留下半份安装包。BUILD-INFO 自身不进自己的清单，避免自引用。
const buildInfoPath = join(destination, 'BUILD-INFO.json')
const buildInfoArgs = [join(HERE, 'build-info.mjs'), '--out', buildInfoPath]
for (const name of candidates) buildInfoArgs.push('--extra', join(from, name))
buildInfoArgs.push('--extra', sbomPath)
const buildInfo = spawnSync(process.execPath, buildInfoArgs, { stdio: 'inherit' })
if (buildInfo.error !== undefined) {
  console.error(`publish: 无法启动构建来源清单生成：${buildInfo.error.message}`)
  process.exit(1)
}
if (buildInfo.status !== 0) {
  console.error(`publish: 构建来源清单生成失败（exit ${String(buildInfo.status ?? 'signal')}），拒绝交付`)
  process.exit(1)
}
const buildInfoBytes = readFileSync(buildInfoPath)

const published = []
for (const name of candidates) {
  const source = join(from, name)
  copyFileSync(source, join(destination, name))
  const digest = createHash('sha256').update(readFileSync(source)).digest('hex')
  published.push({ file: name, sha256: digest, bytes: statSync(source).size })
}

// feed 必须在安装包就位后生成（它引用安装包的实际字节），并纳入校验和。
// 多平台时 electron-updater 期望每个平台一份元数据；当前只交付 Windows，
// macOS 启用时需按 `latest-mac.yml` 合并 arm64+x64。
const installer = published.find(item => /\.(?:exe|dmg)$/u.test(item.file))
if (installer !== undefined) {
  for (const feedName of writeUpdateFeed(installer.file)) {
    published.push({
      file: feedName,
      sha256: createHash('sha256').update(readFileSync(join(destination, feedName))).digest('hex'),
      bytes: statSync(join(destination, feedName)).size,
    })
  }
}

// 签名历史清单（回退目标的可信哈希来源）：构建产物目录存在时随批交付并纳入校验和。
const historyName = 'versions.json'
if (existsSync(join(from, historyName))) {
  copyFileSync(join(from, historyName), join(destination, historyName))
  const historyBytes = readFileSync(join(destination, historyName))
  published.push({ file: historyName, sha256: createHash('sha256').update(historyBytes).digest('hex'), bytes: historyBytes.length })
}

// 单批交付语义（0.1.36 审计注记）：SHA256SUMS 每次全量重写为本批文件摘要；
// 若向同一版本目录分多批交付，先前批次条目会被覆盖——当前流程一个版本只交付一批。
published.push({ file: 'SBOM.cdx.json', sha256: createHash('sha256').update(sbomBytes).digest('hex'), bytes: sbomBytes.length })
published.push({ file: 'BUILD-INFO.json', sha256: createHash('sha256').update(buildInfoBytes).digest('hex'), bytes: buildInfoBytes.length })

const sums = published.map(item => `${item.sha256}  ${item.file}`).join('\n')
writeFileSync(join(destination, 'SHA256SUMS.txt'), `${sums}\n`)

console.log(`publish: 已交付 ${published.length} 个文件到 ${destination}（${channel} 渠道，产品版本 ${version}）`)
for (const item of published) console.log(`  ${item.file} (${item.bytes} bytes) ${basename(destination)}`)
