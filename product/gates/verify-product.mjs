#!/usr/bin/env node
/**
 * 门禁二：产物品牌守卫。
 *
 * 三层扫描已打包的桌面产物，命中禁用词（product-policy.json forbid）即失败，
 * 用来发现「上游更新把官方内容带回来了」：
 *
 * 一、全量面：resources 下的散装文本文件，以及 app.asar 内除 node_modules
 *     之外的所有文本文件（上游 MIT 包内部标识不属产品露出面）。
 * 二、UI 编译产物面（0.1.36 新增）：app.asar 的 node_modules 豁免区内，
 *     ui-* 包的 lib/ 编译 bundle 与 dsh-web-app 的文本资产——浏览器/渲染进程
 *     真正加载的用户可见字符串在这里。此面在 0.1.36 前被 node_modules 豁免
 *     整体跳过，welcome 弹窗（0.1.14）、运行状态文案（0.1.26）、插件安全
 *     提示与 Office 预览错误（0.1.36）四起泄漏同源。
 * 三、原生二进制面（2026-12-21 新增）：随包交付的 PE/ELF/Mach-O（CUA helper、
 *     animator、.node 原生模块与调试符号）按 forbid 规则的 binaryTokens 做
 *     ASCII/UTF-16LE 字节检索——.NET 程序集把缓存路径等品牌串编进 UTF-16 用户串，
 *     文本扫描完全看不到。
 *
 * 第二层命中的处置：确实不可达的惰性文案逐条登记在 product-policy.json 的
 * acceptedHits（文件路径+规则+理由+责任人+复核日期），已接受命中只报告不拦截；
 * 未登记命中即失败。登记册因此成为审计面——上游每新增一条未登记命中，门禁
 * 即拦截复核；reviewBy 到期未复核同样失败，豁免不允许永久静默存在。
 *
 * 登记只接受文件级路径（目录前缀等于整包豁免，会绕过逐条复核）；上游改名时
 * 旧条目不再命中、新路径变成未登记违规（fail-closed）。反过来，文件仍在扫描
 * 面内却已无命中即「陈旧豁免」：不阻塞，但打印出来供维护者按 removalCondition
 * 删除，避免台账只增不减。
 *
 * 品牌治理校验（2026-11-24 新增）：本门禁同时校验 brand-surfaces.json 的露出面
 * 通道台账（自动化通道必须映射到已登记扫描器，人工/待接入通道必须有明确标记），
 * 并检查 reviewBy 生命周期。`--policy-only` 只做策略/台账校验、不扫描产物，
 * 供月度豁免复核与发布摘要使用。
 *
 * 用法：node product/gates/verify-product.mjs [产物目录] [--policy-only]
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, extname, join, resolve, sep } from 'node:path'

import { isFilePrefix, matchAcceptedHits, staleWaivers } from './waiver-match.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const policy = JSON.parse(readFileSync(join(GATE_DIR, 'product-policy.json'), 'utf8'))
const surfaceRegistry = JSON.parse(readFileSync(join(GATE_DIR, 'brand-surfaces.json'), 'utf8'))
const policyOnly = process.argv.includes('--policy-only')
const TODAY = process.env.FRONDOVA_TODAY ?? new Date().toISOString().slice(0, 10)
const WAIVER_DATE = /^\d{4}-\d{2}-\d{2}$/
const GUARD_KINDS = new Set(['disabled-row', 'welcome-ack', 'product-title', 'internal-identifier'])
const SURFACE_STATUSES = new Set(['automated', 'manual', 'pending'])
const AUTOMATED_SCANNERS = new Set([
  'verify-product:tier1',
  'verify-product:uiSurface',
  'verify-product:nativeBinaries',
  'verify-product:forbid',
  'verify-build:network',
  'verify-runtime:composition',
  'verify-runtime:cli-web',
  'verify-update-feed:origin',
  'postflight:outward-brand',
  'postflight:repo-brand',
  'smoke-windows-installer:brand',
  'verify-runtime:logs',
])

/**
 * 校验复核日期：必须是真实存在的 YYYY-MM-DD。
 * @param value - 条目里的 reviewBy。
 * @returns 是否合法。
 */
function validWaiverDate(value) {
  if (typeof value !== 'string' || !WAIVER_DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

/**
 * 读取取证文件；文件被上游改名或删除时返回 undefined，由调用方给出策略错误，
 * 而不是抛出 ENOENT 堆栈——「豁免前提无法取证」本身就是 fail-closed 条件。
 * @param parts - 相对仓库根的路径段。
 * @returns 文件内容，或 undefined。
 */
function readEvidence(...parts) {
  const path = join(REPO_ROOT, ...parts)
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * 校验豁免的可达性守卫：只允许已知类型，且组合/欢迎抑制证据必须仍成立。
 * @param entry - acceptedHits 条目。
 * @param label - 错误标签。
 * @param problems - 错误累加数组。
 */
function guardProblems(entry, label, problems) {
  const guard = entry?.guard
  if (typeof guard !== 'object' || guard === null || !GUARD_KINDS.has(guard.kind)) {
    problems.push(`${label}：guard 必须是 ${[...GUARD_KINDS].join('/')} 之一`)
    return
  }
  if (guard.kind === 'disabled-row') {
    if (typeof guard.id !== 'string' || guard.id === '') {
      problems.push(`${label}：disabled-row guard 缺 id`)
      return
    }
    // UI 专属官方行由 brand 层关闭、core 官方行由 composition 关闭；守卫须同时看
    // 两个产品补丁，否则行搬家后会把「仍被关闭」误判成「豁免失效」。
    const patches = [
      readEvidence('product', 'composition', 'cordis.patch.yml'),
      readEvidence('product', 'brand', 'cordis.patch.yml'),
    ]
    const disabled = patches.some(patch => patch !== undefined
      && new RegExp(`-\\s*id:\\s*${guard.id}\\s*\\n\\s*disabled:\\s*true`, 'u').test(patch))
    if (!disabled) problems.push(`${label}：对应官方行 ${guard.id} 已不再处于 disabled 状态，豁免必须失效`)
  }
  if (guard.kind === 'welcome-ack') {
    const brand = readEvidence('product', 'brand', 'src', 'client', 'index.ts')
    const noticeFile = readEvidence('packages', 'client', 'ui-settings-models', 'src', 'onboarding-copy.ts')
    const notice = noticeFile === undefined ? undefined : /WELCOME_NOTICE_VERSION\s*=\s*'([^']+)'/u.exec(noticeFile)?.[1]
    const ack = brand === undefined ? undefined : /WELCOME_ACK_VERSION\s*=\s*'([^']+)'/u.exec(brand)?.[1]
    if (notice === undefined || ack === undefined || notice !== ack) {
      problems.push(`${label}：welcome-ack 版本未同步（NOTICE=${String(notice)} ACK=${String(ack)}），弹窗会重新可见`)
    }
  }
  // product-title：豁免的前提是桌面壳把产品标题注入引擎；注入一旦被删，
  // 上游回退文案就变成用户可见，豁免必须失效。
  if (guard.kind === 'product-title') {
    const main = readEvidence('apps', 'desktop', 'src', 'main.ts')
    if (main === undefined || !/DSH_CLIENT_TITLE:\s*app\.getName\(\)/u.test(main)) {
      problems.push(`${label}：桌面壳不再注入 DSH_CLIENT_TITLE，上游回退文案会直接可见，豁免必须失效`)
    }
  }
  // internal-identifier：豁免的前提是携带该标识符的官方行仍被产品层关闭；
  // 行被重新启用后 serviceName 会真的发给遥测端点，豁免必须失效。该行属 UI 形态，
  // 由 brand 层关闭；守卫同时看 composition 与 brand，避免行搬家后误判。
  if (guard.kind === 'internal-identifier') {
    const patches = [
      readEvidence('product', 'composition', 'cordis.patch.yml'),
      readEvidence('product', 'brand', 'cordis.patch.yml'),
    ]
    const disabled = patches.some(patch => patch !== undefined
      && /-\s*id:\s*desktop-product-telemetry\s*\n\s*disabled:\s*true/u.test(patch))
    if (!disabled) {
      problems.push(`${label}：desktop-product-telemetry 行未处于 disabled 状态，serviceName 会随遥测发出，豁免必须失效`)
    }
  }
}

/**
 * 校验产品策略与露出面台账的结构、豁免生命周期和扫描面覆盖。
 * 结构问题直接失败；任何 reviewBy 已过期也失败——豁免与通道都不允许永久静默。
 * @returns 错误描述列表。
 */
function policyProblems() {
  const problems = []
  if (typeof policy.defaultTarget !== 'string' || policy.defaultTarget === '') problems.push('defaultTarget 缺失')
  if (!Array.isArray(policy.forbid) || policy.forbid.length === 0) problems.push('forbid 规则为空')
  const ruleIds = new Set()
  for (const [index, rule] of (policy.forbid ?? []).entries()) {
    if (typeof rule?.id !== 'string' || rule.id === '') problems.push(`forbid #${String(index)}：缺 id`)
    else if (ruleIds.has(rule.id)) problems.push(`forbid #${String(index)}：id 重复（${rule.id}）`)
    else ruleIds.add(rule.id)
    if (typeof rule?.pattern !== 'string' || rule.pattern === '') problems.push(`forbid #${String(index)}：缺 pattern`)
    else {
      try {
        new RegExp(rule.pattern, 'u')
      } catch {
        problems.push(`forbid #${String(index)}：正则非法（${rule.id}）`)
      }
    }
    if (!Array.isArray(rule?.binaryTokens) || rule.binaryTokens.length === 0
      || rule.binaryTokens.some(token => typeof token !== 'string' || token === '')) {
      problems.push(`forbid #${String(index)}：binaryTokens 必须是非空字符串数组（原生二进制面按它做字节检索）`)
    }
  }
  if (!Array.isArray(policy.uiSurface?.include) || policy.uiSurface.include.length === 0) problems.push('uiSurface.include 为空')
  for (const [index, rule] of (policy.uiSurface?.include ?? []).entries()) {
    if (typeof rule?.prefix !== 'string' || rule.prefix === '') problems.push(`uiSurface.include #${String(index)}：缺 prefix`)
    if (rule?.segment !== undefined && typeof rule.segment !== 'string') problems.push(`uiSurface.include #${String(index)}：segment 必须是字符串`)
  }
  if (!Array.isArray(policy.uiSurface?.excludeExtensions)) problems.push('uiSurface.excludeExtensions 必须是数组')
  if (!Array.isArray(policy.acceptedHits)) problems.push('acceptedHits 必须是数组')
  const acceptedKeys = new Set()
  for (const [index, entry] of (policy.acceptedHits ?? []).entries()) {
    const label = `acceptedHits #${String(index)}`
    if (typeof entry?.prefix !== 'string' || entry.prefix === '') problems.push(`${label}：缺 prefix`)
    // 目录前缀等于整包豁免：一次登记放过整个包的后续所有文案，审计面失效。
    else if (!isFilePrefix(entry.prefix)) problems.push(`${label}：prefix 必须指向具体文件（末段含扩展名，且不以 / 结尾）`)
    if (typeof entry?.rule !== 'string' || !ruleIds.has(entry.rule)) problems.push(`${label}：rule 未在 forbid 中定义`)
    if (typeof entry?.reason !== 'string' || entry.reason === '') problems.push(`${label}：缺 reason`)
    if (typeof entry?.owner !== 'string' || entry.owner.trim() === '') problems.push(`${label}：缺 owner`)
    if (!validWaiverDate(entry?.reviewBy)) problems.push(`${label}：reviewBy 必须是真实存在的 YYYY-MM-DD`)
    guardProblems(entry, label, problems)
    const key = `${String(entry?.prefix)}|${String(entry?.rule)}`
    if (acceptedKeys.has(key)) problems.push(`${label}：prefix+rule 重复`)
    acceptedKeys.add(key)
  }

  if (!Array.isArray(surfaceRegistry.surfaces) || surfaceRegistry.surfaces.length === 0) problems.push('brand-surfaces.json 没有 surfaces')
  const surfaceIds = new Set()
  for (const [index, surface] of (surfaceRegistry.surfaces ?? []).entries()) {
    const label = `surfaces #${String(index)}`
    if (typeof surface?.id !== 'string' || surface.id === '') problems.push(`${label}：缺 id`)
    else if (surfaceIds.has(surface.id)) problems.push(`${label}：id 重复（${surface.id}）`)
    else surfaceIds.add(surface.id)
    if (typeof surface?.description !== 'string' || surface.description === '') problems.push(`${label}：缺 description`)
    if (typeof surface?.owner !== 'string' || surface.owner.trim() === '') problems.push(`${label}：缺 owner`)
    if (!validWaiverDate(surface?.reviewBy)) problems.push(`${label}：reviewBy 必须是真实存在的 YYYY-MM-DD`)
    if (!SURFACE_STATUSES.has(surface?.status)) problems.push(`${label}：status 必须是 ${[...SURFACE_STATUSES].join('/')}`)
    if (typeof surface?.scan !== 'string' || surface.scan === '') problems.push(`${label}：缺 scan`)
    else if (surface.status === 'automated' && !AUTOMATED_SCANNERS.has(surface.scan)) problems.push(`${label}：automated 通道必须映射到已登记扫描器（${surface.scan}）`)
    else if (surface.status === 'manual' && !surface.scan.startsWith('manual:')) problems.push(`${label}：manual 通道的 scan 必须以 manual: 开头`)
    else if (surface.status === 'pending' && !surface.scan.startsWith('pending:')) problems.push(`${label}：pending 通道的 scan 必须以 pending: 开头`)
  }
  if (!(surfaceRegistry.surfaces ?? []).some(surface => surface?.scan === 'verify-product:uiSurface')) {
    problems.push('brand-surfaces.json 缺少 verify-product:uiSurface 通道')
  }
  return problems
}

const policyIssues = policyProblems()
if (policyIssues.length > 0) {
  console.error(`verify-product: 策略/台账结构非法（${String(policyIssues.length)} 处）`)
  for (const issue of policyIssues) console.error(`  ${issue}`)
  process.exit(1)
}

const expiredWaivers = [
  ...(policy.acceptedHits ?? []).map(entry => ({ label: `acceptedHits ${entry.prefix}`, ...entry })),
  ...(surfaceRegistry.surfaces ?? []).map(surface => ({ label: `surfaces ${surface.id}`, ...surface })),
].filter(entry => entry.reviewBy < TODAY)
if (expiredWaivers.length > 0) {
  console.error(`verify-product: ${String(expiredWaivers.length)} 条品牌豁免/通道已到期（今天 ${TODAY}）`)
  for (const entry of expiredWaivers.slice(0, 20)) console.error(`  已到期: ${entry.label}（owner ${entry.owner}，reviewBy ${entry.reviewBy}）`)
  if (expiredWaivers.length > 20) console.error(`  … 其余 ${String(expiredWaivers.length - 20)} 条省略`)
  console.error('  处理方式：重新复核后更新 reviewBy；不再需要则删除条目。')
  process.exit(1)
}

const surfaceCounts = { automated: 0, manual: 0, pending: 0 }
for (const surface of surfaceRegistry.surfaces) surfaceCounts[surface.status] += 1
const policySummary = `禁用规则 ${String(policy.forbid.length)}，UI 扫描面 ${String(policy.uiSurface.include.length)}，`
  + `登记豁免 ${String(policy.acceptedHits.length)}，露出面通道 ${String(surfaceRegistry.surfaces.length)}`
  + `（自动 ${String(surfaceCounts.automated)}/人工 ${String(surfaceCounts.manual)}/待接入 ${String(surfaceCounts.pending)}）`

if (policyOnly) {
  console.log(`verify-product: 策略通过（${policySummary}）`)
  process.exit(0)
}

// 默认目标必须锚定仓库根：策略里的相对路径若按 process.cwd() 解析，
// 从仓库根之外调用门禁就会指向不存在的目录（0.1.20 复审发现）。
const target = resolve(process.argv[2] ?? join(REPO_ROOT, policy.defaultTarget))

if (statSync(target, { throwIfNoEntry: false }) === undefined) {
  console.error(`verify-product: 产物目录不存在：${target}`)
  process.exit(1)
}

/** 参与扫描的文本类扩展名。 */
const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.txt', '.yml', '.yaml', '.svg', '.md', '.h', '.nsh',
])

/** 参与字节检索的原生二进制扩展名（PE/ELF/Mach-O 可执行文件、原生模块与调试符号）。 */
const BINARY_EXTENSIONS = new Set(['.exe', '.dll', '.node', '.so', '.dylib', '.pdb'])

/**
 * 递归收集原生二进制：包含 app.asar.unpacked 与 resources/runtime 下的副本，
 * 这些文件不进 asar 文本面，但会随安装包交付并被进程加载或展示。
 * @param root - 起始目录。
 * @param out - 结果累加数组。
 * @returns 文件绝对路径列表。
 */
function collectBinaries(root, out = []) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) collectBinaries(path, out)
    else if (entry.isFile() && BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())) out.push(path)
  }
  return out
}

/**
 * 第二层（UI 编译产物面）的包含规则：asar 内 node_modules 豁免区中，
 * 仅命中这些前缀的文件参与扫描。segment 为真时还要求路径含该段
 * （用于把 client-ui 限制在编译产物 lib/ 而不扫其 src 文档）。
 */
const UI_SURFACE_INCLUDES = policy.uiSurface.include
const UI_SURFACE_EXCLUDED_EXTENSIONS = new Set(policy.uiSurface.excludeExtensions)

/**
 * 判断 asar 条目是否属于第二层扫描面。
 * @param path - asar 内相对路径（正斜杠）。
 * @returns 是否纳入第二层。
 */
function isUiSurface(path) {
  if (UI_SURFACE_EXCLUDED_EXTENSIONS.has(extname(path).toLowerCase())) return false
  return UI_SURFACE_INCLUDES.some(rule =>
    path.startsWith(rule.prefix) && (rule.segment === undefined || path.includes(rule.segment)))
}

/**
 * 递归收集文本文件，跳过 node_modules 与 asar 解包目录。
 *
 * `resources/app.asar.unpacked/` 是 app.asar 里解包条目的磁盘副本：readAsar 会按
 * 归档内规范路径读取同一份内容。若这里再收一遍，同一处文案会被报两次，且磁盘
 * 路径（`resources/app.asar.unpacked/...`）与任何豁免前缀都不匹配，真实产物只要
 * 有文本文件被解包就会误报失败（2026-12-08 实测复现）。
 * @param root - 起始目录。
 * @param out - 结果累加数组。
 * @returns 文件绝对路径列表。
 */
function collect(root, out = []) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.endsWith('.asar.unpacked')) continue
      collect(path, out)
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      out.push(path)
    }
  }
  return out
}

/**
 * 解析 asar 归档，返回可扫描的文本条目：第一层 = node_modules 之外全部；
 * 第二层 = node_modules 内命中 uiSurface 的文件（含包内 README 之外的面）。
 *
 * 解包条目（`unpacked: true`，Windows PE 与 LibreOffice 目录会被 asarUnpack 移出）
 * 在头部没有 offset，内容在 `<archive>.unpacked/<path>`。早期版本直接跳过它们：
 * 上游只要把某个 UI 包解包，品牌文案就会从扫描面整体消失（2026-12-08 审查实测，
 * 含 `DeepSeek Harness` 的解包产物被报告“扫描 0 个文件、通过”）。这里改为从磁盘
 * 读取解包内容，仍按原路径与层级归类。
 * @param archive - app.asar 绝对路径。
 * @returns {name, text, tier} 列表。
 */
function readAsar(archive) {
  const bytes = readFileSync(archive)
  // asar 头部是 Pickle：u32@0=4、u32@4=头部总长、u32@8=body 长、u32@12=JSON 字节数；
  // JSON 精确位于 [16, 16+jsonLength)，其后按 4 字节对齐补齐 NUL。用长度字段定界，
  // 而不是 indexOf('{')/lastIndexOf('}') 猜边界——后者在头部之后的填充或内容含 '}'
  // 时会越过真实 JSON 末尾（rc.1 产物实测：JSON.parse 报错并把整段头部倾倒到 stderr，
  // 撑爆 CI 侧 spawnSync 缓冲导致 ENOBUFS）。
  const headerSize = bytes.readUInt32LE(4)
  const jsonLength = bytes.readUInt32LE(12)
  const headerEnd = 16 + jsonLength
  if (jsonLength <= 0 || headerEnd > bytes.length) {
    throw new Error(`verify-product: ${archive} has an invalid asar header length (${String(jsonLength)})`)
  }
  let header
  try {
    header = JSON.parse(bytes.toString('utf8', 16, headerEnd))
  } catch (error) {
    // 绝不把整段头部拼进错误信息：它可能上兆字节，会撑爆调用方缓冲并淹没日志。
    const detail = error instanceof Error ? error.message.slice(0, 200) : String(error)
    throw new Error(`verify-product: ${archive} has an unparseable asar header (${detail})`)
  }
  const base = 8 + headerSize
  const unpackedRoot = `${archive}.unpacked`
  const out = []
  /**
   * 深度遍历 asar 头里的文件树。
   * @param node - 当前目录节点。
   * @param prefix - 当前相对路径前缀。
   * @param inNodeModules - 是否已进入 node_modules 子树。
   */
  const walk = (node, prefix, inNodeModules) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = prefix === '' ? name : `${prefix}/${name}`
      if (child.files !== undefined) {
        walk(child, path, inNodeModules || name === 'node_modules')
        continue
      }
      if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase())) continue
      if (inNodeModules && !isUiSurface(path)) continue
      let slice
      if (child.unpacked === true) {
        // 解包文件只存在于磁盘；缺失即失败闭合，不能把「读不到」当成「没命中」。
        const file = join(unpackedRoot, ...path.split('/'))
        if (statSync(file, { throwIfNoEntry: false }) === undefined) {
          throw new Error(`verify-product: asar 解包条目缺失：${file}（归档 ${archive}）`)
        }
        slice = readFileSync(file)
      } else {
        if (typeof child.offset !== 'string' || typeof child.size !== 'number') continue
        const start = base + Number(child.offset)
        slice = bytes.subarray(start, start + child.size)
      }
      if (slice.includes(0)) continue
      out.push({ name: path, text: slice.toString('utf8'), tier: inNodeModules ? 2 : 1 })
    }
  }
  walk(header, '', false)
  return out
}

const sources = []
for (const file of collect(target)) {
  // 产物内相对路径统一用 `/`：豁免条目与 uiSurface 前缀都按正斜杠书写，
  // Windows 上 `file.slice()` 给出的 `\` 会让精确匹配永远落空（fail-closed 但静默）。
  sources.push({ name: file.slice(target.length + 1).split(sep).join('/'), text: readFileSync(file, 'utf8'), tier: 1 })
}
const asarPath = join(target, 'resources', 'app.asar')
if (statSync(asarPath, { throwIfNoEntry: false }) !== undefined) sources.push(...readAsar(asarPath))

const hits = []
for (const source of sources) {
  const lines = source.text.split('\n')
  for (const rule of policy.forbid) {
    const pattern = new RegExp(rule.pattern, 'g')
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]
      // 纯注释行来自上游包的 JSDoc，不构成产品露出面。
      if (/^\s*(?:\*|\/\/|\/\*)/u.test(line)) {
        // 压缩后的 bundle 常把许可注释与代码写在同一行
        // （`/*! (c) … */var x = "…"`）。整行跳过会把同一行的真实文案一起藏起来
        // （2026-12-08 实测：含品牌名的单行 bundle 被报告「通过」）。这里只剥掉
        // 同一行内闭合的块注释，继续扫描其后的代码；跨行块注释仍整行跳过。
        const block = /^\s*\/\*[\s\S]*?\*\//u.exec(line)
        if (block === null) continue
        const rest = line.slice(block[0].length)
        if (/^\s*(?:\*|\/\/|\/\*)/u.test(rest)) continue
        pattern.lastIndex = 0
        if (pattern.test(rest)) {
          hits.push({ name: source.name, line: index + 1, rule: rule.id, text: rest.trim().slice(0, 160), tier: source.tier })
        }
        continue
      }
      pattern.lastIndex = 0
      if (pattern.test(line)) {
        hits.push({ name: source.name, line: index + 1, rule: rule.id, text: line.trim().slice(0, 160), tier: source.tier })
      }
    }
  }
}

/**
 * 原生二进制扫描：品牌字符串可能被编译进 CUA helper、animator 等 PE/ELF/Mach-O
 * （含 .NET 程序集的 UTF-16LE 用户串）。按 forbid 规则的 binaryTokens 做字节检索，
 * 不产生整文件字符串拷贝；命中同样进入登记册判定。
 */
const binaryFiles = collectBinaries(target)
for (const file of binaryFiles) {
  const name = file.slice(target.length + 1).split(sep).join('/')
  const bytes = readFileSync(file)
  for (const rule of policy.forbid) {
    const tokens = Array.isArray(rule.binaryTokens) ? rule.binaryTokens : []
    const matched = tokens.some(token =>
      bytes.indexOf(Buffer.from(token, 'latin1')) !== -1 || bytes.indexOf(Buffer.from(token, 'utf16le')) !== -1)
    if (matched) {
      hits.push({ name, line: 1, rule: rule.id, text: '二进制命中（ASCII/UTF-16LE）', tier: 3 })
    }
  }
}

const { accepted, violations, used: acceptedUsed } = matchAcceptedHits(hits, policy.acceptedHits)
const stale = staleWaivers(policy.acceptedHits, acceptedUsed, sources.map(source => source.name))

// 多语言逐项断言：locale 目录里每个语言文件都必须进入扫描面并参与禁用词检查。
// 这防止「某个 locale 文件缺失/未被收集器扫到」时品牌文案从扫描面静默消失——
// 只有整体计数无法发现「少扫了一种语言」。要求清单由 policy.requiredLocales 给出；
// 产物里实际出现的 locale 语言必须覆盖该清单（缺失即失败），且每个都必须被收集到。
const requiredLocales = Array.isArray(policy.requiredLocales) ? policy.requiredLocales : []
const scannedLocaleLanguages = new Set()
for (const source of sources) {
  const match = /\/locale\/([a-z]{2}(?:-[A-Z]{2})?)\.json$/u.exec(source.name)
  if (match !== null) scannedLocaleLanguages.add(match[1])
}
// 仅当产物确实打包了 locale 文件时才强制覆盖清单：门禁自测会构造不含 locale 的
// 最小 asar 样例来验证 asar 读取与注释豁免，那些样例不适用 locale 完整性断言。
// 真实产物必然打包 locale（build-product 决定），因此只要出现任一语言文件，缺语言
// 仍会失败，去化覆盖不会因「少扫一种语言」而静默收窄。一个语言都没有时打印警告，
// 让维护者能察觉「整个 locale 面消失」的异常产物（而非静默通过）。
if (scannedLocaleLanguages.size === 0) {
  if (requiredLocales.length > 0) {
    console.warn('verify-product: 产物未打包任何 locale 文件，跳过 locale 完整性断言（真实产物应包含 locale；若这是发布产物请检查打包）')
  }
}
const missingLocales = scannedLocaleLanguages.size === 0
  ? []
  : requiredLocales.filter(language => !scannedLocaleLanguages.has(language))
if (missingLocales.length > 0) {
  console.error(`verify-product: ${String(missingLocales.length)} 种语言的 locale 文件未进入扫描面（${missingLocales.join(', ')}）`)
  console.error(`  产物中已扫描到的语言：${[...scannedLocaleLanguages].sort().join(', ') || '（无）'}`)
  console.error('  处理方式：确认该语言的 locale 文件被打包且落在 uiSurface 的 /locale/ 前缀内；缺语言说明去化覆盖不全。')
  process.exit(1)
}

// 已接受命中只报告不拦截：登记册条目本身成为审计面（理由随版本演进复核）。
for (const { hit, entry } of accepted) {
  console.log(`verify-product: 已接受 [${hit.rule}] ${hit.name}:${hit.line}（${entry.reason}）`)
}

// 陈旧豁免：文件仍在扫描面内却不再命中——上游清掉了文案，条目应按 removalCondition 删除。
// 只警告不阻塞（部分产物可能不含对应文件）；reviewBy 到期仍是失败，两者互补。
if (stale.length > 0) {
  console.warn(`verify-product: ${String(stale.length)} 条陈旧豁免（文件已无品牌命中，可按 removalCondition 删除）：`)
  for (const entry of stale.slice(0, 20)) console.warn(`  陈旧: ${entry.prefix} [${entry.rule}]`)
  if (stale.length > 20) console.warn(`  … 其余 ${String(stale.length - 20)} 条省略`)
}

if (violations.length > 0) {
  console.error(`verify-product: ${violations.length} 处官方品牌残留（含 UI 编译产物面与原生二进制，登记册未收录）`)
  for (const hit of violations.slice(0, 60)) {
    console.error(`  [${hit.rule}] (层${hit.tier}) ${hit.name}:${hit.line} ${hit.text}`)
  }
  if (violations.length > 60) console.error(`  … 其余 ${violations.length - 60} 处省略`)
  process.exit(1)
}

console.log(`verify-product: 通过（扫描 ${sources.length} 个文件与 ${String(binaryFiles.length)} 个原生二进制，其中 UI 编译产物面 ${sources.filter(s => s.tier === 2).length} 个；未登记命中 ${violations.length}，扫描已接受命中 ${accepted.length}；${policySummary}）`)
