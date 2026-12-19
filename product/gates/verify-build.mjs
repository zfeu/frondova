#!/usr/bin/env node
/**
 * 门禁三：组合一致性校验。
 *
 * 产品层的组合补丁全部按「行 id」覆盖上游，所以上游一旦改名或删行，我们的
 * 禁用就会静默失效——这是跟随升级时最危险的失效方式。本门禁把这件事变成
 * 可执行检查：
 *
 *   1. 产品组合层禁用的每个 id，必须仍存在于上游 base / web-app 组合里；
 *   2. 每个自有 bundle 的 patch 文件必须存在且被桌面 profile 列出；
 *   3. 自有客户端插件必须声明 dsh.client 并产出浏览器半边；
 *   4. brand 匹配器按上游文案精确匹配（窗口标题、预览胶囊），上游当前文案
 *      必须全部落在匹配器集合内——上游改文案即红，杜绝静默失效。
 *
 * 用法：node product/gates/verify-build.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { createContext, runInContext } from 'node:vm'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

/**
 * 在无 Node 全局的沙箱里真实加载客户端插件浏览器半边并执行模块工厂。
 * 只检查“加载期”错误（process/Buffer/Node 内置等），不模拟 DOM。
 * @param source - 构建产物 client.js 文本。
 * @param name - 包名，用于失败信息。
 * @returns 失败原因；通过返回 undefined。
 */
function browserBundleFailure(source, name) {
  let captured
  const stub = new Proxy(function () {}, {
    get: (_target, key) => key === Symbol.toPrimitive ? () => '' : stub,
    apply: () => stub,
    construct: () => stub,
  })
  const sandbox = {
    window: { __ModuleLoader__: { load: spec => { captured = spec } } },
    console: { warn() {}, error() {}, log() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { language: 'en' },
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
  }
  try {
    runInContext(source, createContext(sandbox), { timeout: 5000 })
  } catch (error) {
    return `${name} 浏览器半边加载抛错：${error instanceof Error ? error.message : String(error)}`
  }
  if (captured === undefined || typeof captured.factory !== 'function') {
    return `${name} 浏览器半边未注册模块加载器工厂`
  }
  try {
    captured.factory(() => stub)
  } catch (error) {
    return `${name} 浏览器半边工厂执行抛错：${error instanceof Error ? error.message : String(error)}`
  }
  return undefined
}

/**
 * 健康确认不得依赖更新检查桥：只有 updateRecovery 桥（更新源离线/不可达）时，
 * 界面稳定后仍必须写 healthy；否则下次启动会误报“上次更新未成功”并给出回退。
 * @param source - 品牌插件浏览器半边构建产物。
 * @param name - 包名，用于失败信息。
 * @returns 失败原因；通过返回 undefined。
 */
function desktopHealthFailure(source, name) {
  let captured
  const stub = new Proxy(function () {}, {
    get: (_target, key) => key === Symbol.toPrimitive ? () => '' : stub,
    apply: () => stub,
    construct: () => stub,
  })
  const stored = new Map()
  const storage = {
    getItem: key => stored.has(key) ? stored.get(key) : null,
    setItem: (key, value) => { stored.set(key, String(value)) },
    removeItem: key => { stored.delete(key) },
  }
  const element = () => ({
    textContent: '', dataset: {}, className: '',
    setAttribute() {}, append() {}, addEventListener() {}, remove() {},
  })
  const sandbox = {
    window: { __ModuleLoader__: { load: spec => { captured = spec } } },
    document: {
      title: '', head: { appendChild() {} }, body: { appendChild() {} },
      documentElement: {},
      createElement: element,
    },
    console: { warn() {}, error() {}, log() {} },
    setTimeout: callback => { callback(); return 0 },
    clearTimeout() {},
    setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: storage,
    navigator: { language: 'en' },
    crypto: { randomUUID: () => 'gate-session' },
    dshDesktop: {
      updateRecovery: {
        status: async () => ({ available: true, targetVersion: '0.1.0' }),
        rollback: async () => ({ ok: true }),
      },
    },
  }
  try {
    runInContext(source, createContext(sandbox), { timeout: 5000 })
    const exports = captured.factory(() => stub)
    exports.apply({
      configForms: { get: () => ({ set: () => Promise.resolve() }) },
      slots: { inject() {}, register() {} },
      reflect: { provide: () => () => {} },
      effect: () => () => {},
    })
  } catch (error) {
    return `${name} 健康确认执行抛错：${error instanceof Error ? error.message : String(error)}`
  }
  let marker
  try { marker = JSON.parse(storage.getItem('frondova.updateHealth') ?? 'null') } catch { /* 非法 JSON 按失败处理 */ }
  if (marker?.status !== 'healthy') {
    return `${name} 在更新源不可达/仅有 updateRecovery 桥时未完成健康确认（健康不得依赖更新检查）`
  }
  return undefined
}

/** 从组合补丁中提取全部行 id。 */
const ROW_ID = /^\s*-\s*id:\s*([^\s#]+)/gmu

/**
 * 读取一个 YAML 补丁里的行 id 集合。
 * @param path - 补丁文件绝对路径。
 * @returns 行 id 集合。
 */
function rowIds(path) {
  const text = readFileSync(path, 'utf8')
  const ids = new Set()
  for (const match of text.matchAll(ROW_ID)) ids.add(match[1])
  return ids
}

const basePatchPath = join(REPO_ROOT, 'packages', 'bundle', 'base', 'cordis.patch.yml')
const webAppPatchPath = join(REPO_ROOT, 'packages', 'bundle', 'web-app', 'cordis.patch.yml')
const upstreamIds = new Set([...rowIds(basePatchPath), ...rowIds(webAppPatchPath)])

const compositionPatch = join(REPO_ROOT, 'product', 'composition', 'cordis.patch.yml')
const failures = []

for (const id of rowIds(compositionPatch)) {
  if (!upstreamIds.has(id)) {
    failures.push(`产品组合层禁用了不存在的行 id：${id}（上游可能已改名或删除，需要同步）`)
  }
}

/**
 * 加载带 `!!js` 标签的 patch YAML（与 verify-integrity 同款 schema）。
 * @param path - 补丁文件绝对路径。
 * @returns 行数组。
 */
function patchRows(path) {
  const require = createRequire(join(REPO_ROOT, 'apps', 'desktop', 'package.json'))
  const yaml = require('js-yaml')
  const jsType = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: value => value })
  const schema = yaml.DEFAULT_SCHEMA.extend([jsType])
  const rows = yaml.load(readFileSync(path, 'utf8'), { schema })
  return Array.isArray(rows) ? rows : []
}

// 整块替换语义：上游行新增 config 键时，产品覆盖必须显式重述，否则该键会被静默
// 丢弃（例如上游日后给 system-prompt 增加 personaSuffix/toolOrder）。
const compositionRows = patchRows(compositionPatch)
const upstreamById = new Map([
  ...patchRows(basePatchPath),
  ...patchRows(webAppPatchPath),
].filter(row => typeof row?.id === 'string').map(row => [row.id, row]))
for (const row of compositionRows) {
  if (typeof row?.id !== 'string' || row.disabled === true || row.config === undefined) continue
  const upstreamConfig = upstreamById.get(row.id)?.config
  if (upstreamConfig === undefined || upstreamConfig === null || typeof upstreamConfig !== 'object') continue
  for (const key of Object.keys(upstreamConfig)) {
    if (!(key in row.config)) {
      failures.push(`product/composition 覆盖 ${row.id} 时丢弃了上游 config 键 ${key}（整块替换语义；必须显式重述）`)
    }
  }
}

// 网络露出面：web_fetch 的 User-Agent 不能带上游品牌/仓库地址。
const compositionText = readFileSync(compositionPatch, 'utf8')
const webFetchBlock = compositionText.split(/- id:\s*web-fetch-http\s*/u)[1]?.split(/\n- id:/u)[0] ?? ''
if (webFetchBlock === '') {
  failures.push('产品组合层缺少 web-fetch-http 的 User-Agent 覆盖')
} else {
  if (!/userAgent:\s*['"]?Frondova/u.test(webFetchBlock)) {
    failures.push('web-fetch-http 的 User-Agent 未设置为中性产品名 Frondova')
  }
  if (/deepseek|github\.com\/deepseek-ai/iu.test(webFetchBlock)) {
    failures.push('web-fetch-http 的 User-Agent 仍携带上游品牌/仓库地址')
  }
}

// CSP：主文档策略必须由响应头 + nonce 提供，禁止退回静态 meta/hash。
const indexHtml = readFileSync(join(REPO_ROOT, 'apps', 'web', 'index.html'), 'utf8')
if (/http-equiv=["']?Content-Security-Policy/iu.test(indexHtml)) {
  failures.push('apps/web/index.html 仍包含静态 CSP meta（应由响应头统一下发）')
}
if (indexHtml.includes('sha256-')) failures.push('apps/web/index.html 仍包含静态 sha256')

const cspSource = readFileSync(join(REPO_ROOT, 'packages', 'host', 'webserver', 'src', 'csp.ts'), 'utf8')
const scriptSrcLine = cspSource.split('\n').find(line => line.includes('script-src')) ?? ''
if (!cspSource.includes("'nonce-${nonce}'")) failures.push('CSP 策略缺少 per-response nonce')
if (scriptSrcLine.includes('unsafe-inline')) failures.push('CSP script-src 不得包含 unsafe-inline')

for (const [file, needles] of [
  ['packages/host/frontend-static/src/index.ts', ['createIndexNonce', 'contentSecurityPolicy']],
  ['apps/desktop/src/web-document.ts', ['contentSecurityPolicy', 'createCspNonce', '__DSH_CSP_NONCE__']],
  ['packages/client/web/src/apply-injections.ts', ['__DSH_CSP_NONCE__', "setAttribute('nonce'"]],
]) {
  const source = readFileSync(join(REPO_ROOT, file), 'utf8')
  for (const needle of needles) {
    if (!source.includes(needle)) failures.push(`${file} 缺少 CSP 接线：${needle}`)
  }
}

// 策略在两处各写一份（宿主 webserver 与桌面 dsh-app://）：跨包导入会打穿打包，
// 只能复制；这里逐项比对指令集，防止一边改了另一边漂移。
const directiveList = (source, label) => {
  const start = source.indexOf('function contentSecurityPolicy')
  const end = start < 0 ? -1 : source.indexOf(".join('; ')", start)
  if (start < 0 || end < 0) return undefined
  const body = source.slice(start, end)
  return [...body.matchAll(/"([^"]+)"|`([^`]+)`/gu)]
    .map(match => (match[1] ?? match[2]).replace(/\s+/gu, ' ').trim())
    .filter(value => value !== '')
}
const hostPolicy = directiveList(cspSource, 'host')
const shellPolicy = directiveList(readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'src', 'web-document.ts'), 'utf8'), 'shell')
if (hostPolicy === undefined || shellPolicy === undefined) {
  failures.push('CSP 策略函数缺失（host csp.ts 或 desktop web-document.ts）')
} else if (hostPolicy.join('; ') !== shellPolicy.join('; ')) {
  failures.push(`CSP 策略在两处不一致：host=${hostPolicy.join('; ')} / shell=${shellPolicy.join('; ')}`)
}

/** 扫描 product/ 下的 bundle 包，核对补丁文件与桌面 profile 挂载情况。 */
const productDir = join(REPO_ROOT, 'product')
const bundles = []
for (const entry of readdirSync(productDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const manifestPath = join(productDir, entry.name, 'package.json')
  if (!existsSync(manifestPath)) continue
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.dsh?.bundle === undefined) continue
  bundles.push({ dir: entry.name, name: manifest.name, patches: manifest.dsh.bundle.patch })
}

const projectManager = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'src', 'project-manager.ts'), 'utf8')
for (const bundle of bundles) {
  for (const patch of bundle.patches) {
    const path = join(productDir, bundle.dir, patch)
    if (!existsSync(path) || statSync(path).size === 0) failures.push(`bundle ${bundle.name} 的补丁缺失：${patch}`)
  }
  if (!projectManager.includes(`'${bundle.name}'`)) {
    failures.push(`bundle ${bundle.name} 没有被桌面 profile 挂载（apps/desktop/src/project-manager.ts）`)
  }
}

/** 自有客户端插件必须有 dsh.client 声明与构建产物。 */
for (const entry of readdirSync(productDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const manifestPath = join(productDir, entry.name, 'package.json')
  if (!existsSync(manifestPath)) continue
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.dsh?.client === undefined) continue
  if (typeof manifest.dsh.client.platform !== 'string') {
    failures.push(`${manifest.name} 的 dsh.client.platform 缺失`)
  }
  const clientArtifact = join(productDir, entry.name, 'lib', 'client.js')
  if (!existsSync(clientArtifact)) {
    failures.push(`${manifest.name} 缺少浏览器半边产物 lib/client.js（先运行 product/brand 的构建）`)
  } else {
    const clientSource = readFileSync(clientArtifact, 'utf8')
    if (!clientSource.includes('window.__ModuleLoader__.load(')) {
      failures.push(`${manifest.name} 的 lib/client.js 不是模块加载器闭包工厂格式`)
    }
    // 浏览器端没有 process；引用 `process.` 会让整个插件在加载时抛 ReferenceError，品牌面静默回潮。
    for (const forbidden of ['process.', 'Buffer.', '__dirname', '__filename']) {
      if (clientSource.includes(forbidden)) {
        failures.push(`${manifest.name} 的浏览器半边引用了 Node 专用符号 ${forbidden}（浏览器不存在；改用构建期常量或 typeof 守卫）`)
      }
    }
    const runtimeFailure = browserBundleFailure(clientSource, manifest.name)
    if (runtimeFailure !== undefined) failures.push(runtimeFailure)
    if (manifest.name === '@frondova/dsh-brand') {
      const healthFailure = desktopHealthFailure(clientSource, manifest.name)
      if (healthFailure !== undefined) failures.push(healthFailure)
    }
  }
}

/** 品牌匹配器一致性：上游当前文案 ⊆ brand 匹配器集合（product/brand/src/client/index.ts）。 */
const brandClientSource = readFileSync(join(REPO_ROOT, 'product', 'brand', 'src', 'client', 'index.ts'), 'utf8')

for (const language of ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']) {
  const text = readFileSync(join(REPO_ROOT, 'packages', 'client', 'locale', 'src', 'locales', `${language}.ts`), 'utf8')
  const match = text.match(/'brand\.localBuild':\s*'((?:[^'\\]|\\.)*)'/u)
  if (match === null || match[1] === undefined) {
    failures.push(`locale ${language}.ts 缺少 brand.localBuild 键（上游结构变化，brand 匹配器需同步）`)
    continue
  }
  if (!brandClientSource.includes(match[1])) {
    failures.push(`locale ${language}.ts 的标题文案「${match[1]}」不在 brand 匹配器集合内（brand/src/client/index.ts 需同步）`)
  }
}

const conversationLocales = readFileSync(join(REPO_ROOT, 'packages', 'client', 'ui-conversation', 'src', 'client', 'locales.ts'), 'utf8')
const previewMatches = [...conversationLocales.matchAll(/'hero\.preview':\s*'((?:[^'\\]|\\.)*)'/gu)]
if (previewMatches.length === 0) {
  failures.push('ui-conversation/locales.ts 缺少 hero.preview 键（上游结构变化，brand 匹配器需同步）')
}
for (const match of previewMatches) {
  if (!brandClientSource.includes(match[1])) {
    failures.push(`hero 预览胶囊文案「${match[1]}」不在 brand 匹配器集合内（brand/src/client/index.ts 需同步）`)
  }
}

/**
 * 品牌插槽：品牌插件按名字占用上游 single slot；上游改名会让品牌 UI 静默消失
 * （模块仍加载，启动图仍含包名），所以名字必须仍在声明面内。
 */
const brandSlots = [...brandClientSource.matchAll(/ctx\.slots\.inject\('([^']+)'/gu)].map(match => match[1])
const slotContracts = [
  'packages/client/ui-sidebar/src/client/contract/slots.ts',
  'packages/client/ui-conversation/src/client/contract/slots.ts',
].map(relative => readFileSync(join(REPO_ROOT, relative), 'utf8')).join('\n')
for (const slot of brandSlots) {
  if (!slotContracts.includes(`'${slot}'`)) {
    failures.push(`品牌插槽 ${slot} 不再由上游客户端声明（brand/src/client/index.ts 需同步或改用新 seam）`)
  }
}

/** 首启弹窗抑制：品牌插件的确认版本必须与上游 notice 版本一致。 */
const onboardingPath = join(REPO_ROOT, 'packages', 'client', 'ui-settings-models', 'src', 'onboarding-copy.ts')
if (!existsSync(onboardingPath)) {
  failures.push('ui-settings-models/onboarding-copy.ts 缺失（首启弹窗抑制失去版本靶点）')
} else {
  const noticeVersion = /WELCOME_NOTICE_VERSION\s*=\s*'([^']+)'/u.exec(readFileSync(onboardingPath, 'utf8'))?.[1]
  const ackVersion = /WELCOME_ACK_VERSION\s*=\s*'([^']+)'/u.exec(brandClientSource)?.[1]
  if (noticeVersion === undefined || ackVersion === undefined) {
    failures.push('首启弹窗版本常量缺失（WELCOME_NOTICE_VERSION / WELCOME_ACK_VERSION）')
  } else if (noticeVersion !== ackVersion) {
    failures.push(`首启弹窗抑制失效：品牌插件 ACK ${ackVersion} ≠ 上游 NOTICE ${noticeVersion}（弹窗会重现并带上游文案）`)
  }
}

/** 运行状态文案：上游 zh 的 deep-diving 双关必须仍在品牌替换集合内。 */
const chatLocalePath = join(REPO_ROOT, 'packages', 'client', 'ui-chat', 'src', 'client', 'locale.ts')
if (existsSync(chatLocalePath)) {
  const diving = /'chat\.deepDiving':\s*'((?:[^'\\]|\\.)*)'/u.exec(readFileSync(chatLocalePath, 'utf8'))?.[1]
  if (diving !== undefined && !brandClientSource.includes(diving)) {
    failures.push(`运行状态文案「${diving}」不在品牌替换集合内（brand/src/client/index.ts 需同步）`)
  }
}

/**
 * 预设 persona：默认 Agent 预设用同名 scoped 段落遮蔽全局 persona，因此上游
 * 身份句与 `{{model}}` 模板会直接进入每个会话的系统提示词。这里把「预设不得
 * 自带上游品牌/模型占位」变成门禁，避免上游改预设时静默回潮。
 */
const presetsDir = join(REPO_ROOT, 'packages', 'bundle', 'web-app', 'presets')
for (const entry of readdirSync(presetsDir)) {
  if (!entry.endsWith('.patch.yml')) continue
  const source = readFileSync(join(presetsDir, entry), 'utf8')
  const persona = /-\s*id:\s*persona\s*\n([\s\S]*?)(?=\n\s*-\s*id:|\s*$)/u.exec(source)?.[1] ?? ''
  if (persona === '' || /disabled:\s*true/u.test(persona)) continue
  if (/DeepSeek Harness/u.test(persona)) {
    failures.push(`preset ${entry}: persona 仍含上游品牌（会话开场白会自述上游名）`)
  }
  if (/\{\{\s*model\s*\}\}/u.test(persona)) {
    failures.push(`preset ${entry}: persona 仍用 {{model}} 模板（会话开场白会带入模型 id）`)
  }
  if (['standard', 'ptc', 'cordis'].includes(entry.replace(/\.patch\.yml$/u, '')) && !persona.includes('元多叶')) {
    failures.push(`preset ${entry}: persona 未携带产品名（会话身份退回上游文案）`)
  }
}

/**
 * 安装树 ACL：安装器必须把最终目录收紧到 owner/SYSTEM/Administrators，
 * 不能保留父目录继承的 Authenticated Users 写权限（本机其他账号可替换载荷/更新配置）。
 */
const installerSource = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'scripts', 'installer.nsh'), 'utf8')
for (const needle of ['icacls.exe', 'S-1-3-4', 'S-1-5-32-544', 'dshHardenInstallDirectory']) {
  if (!installerSource.includes(needle)) failures.push(`安装器缺少目录 ACL 收紧：${needle}`)
}
const aclCommand = installerSource.split(/\r?\n/u).find(line => line.includes('icacls.exe') && line.includes('S-1-3-4'))
if (aclCommand === undefined) {
  failures.push('安装器缺少目录 ACL 收紧命令（icacls + OWNER RIGHTS SID）')
} else {
  if (!aclCommand.includes('/inheritance:r')) failures.push('安装器 ACL 命令未切断父目录继承')
  // /T 会让每个文件得到空 DACL（icacls 对文件丢弃 (OI)(CI)），安装用户随即无法读取 app.asar。
  if (/\/T\b/u.test(aclCommand)) failures.push('安装器 ACL 命令不得使用 /T（文件将得到空 DACL；应由根目录继承）')
}

/**
 * 安装器 smoke：发布流水线必须真实安装、校验版本/更新配置/ACL 并静默卸载。
 * 只检查脚本存在不够——被移出 workflow 或去掉 ACL/超时保护都会让门禁重新失效。
 */
const smokeScriptPath = join(REPO_ROOT, 'product', 'release', 'smoke-windows-installer.ps1')
if (!existsSync(smokeScriptPath)) {
  failures.push('安装器 smoke 脚本缺失（product/release/smoke-windows-installer.ps1）')
} else {
  const smokeScript = readFileSync(smokeScriptPath, 'utf8')
  for (const [label, needle] of [
    ['真实静默安装', "'/S'"],
    ['更新配置校验', 'app-update.yml'],
    ['ACL 校验', 'Get-Acl'],
    ['Authenticated Users 校验', 'Authenticated Users'],
    ['安装超时有界等待', 'WaitForExit('],
    ['卸载验证', 'Uninstall Frondova.exe'],
  ]) {
    if (!smokeScript.includes(needle)) failures.push(`安装器 smoke 缺少${label}：${needle}`)
  }
  const releaseWorkflowRelative = '.github/workflows/release.yml'
  const releaseWorkflowPath = join(REPO_ROOT, releaseWorkflowRelative)
  if (!existsSync(releaseWorkflowPath)) {
    failures.push(`发布流水线缺失（${releaseWorkflowRelative}）`)
  } else {
    const releaseWorkflow = readFileSync(releaseWorkflowPath, 'utf8')
    const smokeIndex = releaseWorkflow.indexOf('smoke-windows-installer.ps1')
    const uploadIndex = releaseWorkflow.indexOf('node product/release/publish-cnb.mjs --from')
    if (smokeIndex === -1) failures.push(`发布流水线未执行安装器 smoke（${releaseWorkflowRelative}）`)
    else if (uploadIndex !== -1 && smokeIndex > uploadIndex) failures.push('安装器 smoke 必须在 CNB 上传之前执行')
  }
}

/**
 * 归因层存在性：去化不能去归因。MIT 许可证、第三方清单与 vendor 许可文件
 * 必须随仓库保留；缺失即失败，避免「品牌化」误删法律义务。
 */
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const path = join(REPO_ROOT, file)
  if (!existsSync(path) || statSync(path).size === 0) failures.push(`归因文件缺失或为空：${file}`)
}
const vendorRoot = join(REPO_ROOT, 'vendor')
let vendorLicenseCount = 0
if (existsSync(vendorRoot)) {
  for (const entry of readdirSync(vendorRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const directory = join(vendorRoot, entry.name)
    const hasLicense = names => names.some(name => /^LICENSE(?:\..+)?$/iu.test(name))
    if (hasLicense(readdirSync(directory))) { vendorLicenseCount += 1; continue }
    // 容器目录（如上游 0.3 的 vendor/im）：顶层不直接放 LICENSE，而是由各子包各自携带。
    // 只要存在带 LICENSE 的子目录即视为归因完整，避免把合法的多包布局误判为缺失。
    const subdirs = readdirSync(directory, { withFileTypes: true }).filter(item => item.isDirectory())
    const licensedSubdirs = subdirs.filter(item => hasLicense(readdirSync(join(directory, item.name))))
    if (licensedSubdirs.length > 0) { vendorLicenseCount += 1; continue }
    failures.push(`vendor/${entry.name} 缺少 LICENSE（上游 MIT 归因）`)
  }
}

if (failures.length > 0) {
  console.error(`verify-build: ${failures.length} 处组合问题`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(`verify-build: 通过（上游行 ${upstreamIds.size} 个；自有 bundle ${bundles.length} 个；归因文件 2 个 + vendor 许可 ${String(vendorLicenseCount)} 个；组合、产物与品牌匹配器一致）`)
