#!/usr/bin/env node
/**
 * 门禁四：运行态组合校验（生效态，而非文件扫描）。
 *
 * 用**已打包的运行时**在临时数据根里做三步断言：
 * 1. `--dump-config`：自有品牌行在，官方品牌占位与官方账号/模型/遥测行被显式关闭；
 * 2. 真起一次 Web 宿主：浏览器启动图里必须出现 @frondova/dsh-brand 的客户端模块。
 * 3. 随附 CLI `--help`：品牌文案由 DSH_CLIENT_TITLE 驱动（apps/cli/src/brand.ts），
 *    交付态必须显示产品名且不含上游品牌字样。
 * 第 2、3 步覆盖第 1 步的盲区——行在配置里但宿主导入失败时，配置导出仍然
 * 「看起来正确」。
 *
 * 前提：先执行 apps/desktop 的 Windows 打包。
 * 用法：node product/gates/verify-runtime.mjs [win-unpacked 目录]
 */

import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const appDir = resolve(process.argv[2] ?? join(
  REPO_ROOT, 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts', 'win-unpacked',
))
// 系统标识层为 ASCII：exe 名跟随 electron-builder 的 productName（Frondova），
// 与 apps/desktop/scripts/electron-builder-config.mjs 保持一致。
const executable = join(appDir, 'Frondova.exe')
const cli = join(appDir, 'resources', 'app.asar', 'dsh', 'node_modules',
  '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')

/**
 * 产品组合：前两项来自上游 web profile 模板（PROFILE_TEMPLATES.web），后两项为
 * 自有产品层（apps/desktop/src/project-manager.ts 的 PRODUCT_BUNDLES 只列自有项）。
 * 上游若改 web profile 组合，此处需随步；漂移会被下方的断言以门禁失败暴露。
 */
const BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@frondova/dsh-composition',
  '@frondova/dsh-brand',
]

/**
 * 必须处于关闭态的官方专属行。
 * 与 product/composition/cordis.patch.yml 的关闭清单逐行对齐（16 行全量断言，
 * 不留「组合里关了、门禁没查」的盲区）。
 */
const DISABLED_ROWS = [
  'ui-brand-official', 'deepseek-account', 'llm-deepseek-account',
  'ui-settings-account', 'ui-account-notifications',
  'llm-deepseek', 'deepseek-llm-api-extensions',
  'web-search-deepseek', 'web-deepseek-api',
  'otel', 'session-telemetry-otel', 'session-log-deepseek',
  'plugin-package-inventory-deepseek',
  'desktop-product-telemetry', 'product-analytics',
  'harness-dev-context',
]

/** 运行时子进程共用的环境：不触碰用户配置或网络。 */
const hostEnvironment = home => ({
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  DSH_HOME: home,
  DSH_DESKTOP_DEV_APP: '0',
})

/** 上游完整品牌名；内部包路径/标识符不在此列。 */
const UPSTREAM_BRAND = /DeepSeek\s+Harness/u

/**
 * 收集临时数据根下的文本日志。
 * @param root - 数据根。
 * @param out - 结果累加数组。
 * @returns 日志文件路径。
 */
function logFiles(root, out = []) {
  if (statSync(root, { throwIfNoEntry: false }) === undefined) return out
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) logFiles(path, out)
    else if (entry.isFile() && path.endsWith('.log')) out.push(path)
  }
  return out
}

/**
 * 扫描运行时日志中的完整上游品牌。
 * @param home - 临时数据根。
 * @returns 命中描述列表。
 */
function logBrandHits(home) {
  const hits = []
  for (const file of logFiles(home)) {
    const text = readFileSync(file, 'utf8')
    if (UPSTREAM_BRAND.test(text)) hits.push(file.slice(home.length + 1))
  }
  return hits
}

/**
 * 通过父 IPC 通道完成桌面宿主认证，并等待就绪地址。
 *
 * 上游 0.3 起，桌面宿主在启动前强制经私有 IPC 收到一次性凭据
 * （`{ type: 'desktop-auth', secret }`，secret 为 32 字节 base64url）；无 IPC 通道
 * 或未收到凭据时以 0 静默退出，不再在 stdout 打印带 `?token=` 的地址。就绪地址改由
 * IPC `{ type: 'ready', url }` 报告，页面访问需 cookie `dsh-desktop-session=<secret>`。
 * @param child - 已启动（stdio 含 'ipc'）的宿主进程。
 * @param secret - 本次生成的 base64url 凭据。
 * @param stderr - 收集到的标准错误。
 * @returns 宿主报告的页面地址。
 */
function waitForReady(child, secret, stderr) {
  return new Promise((resolveUrl, reject) => {
    const timer = setTimeout(() => { reject(new Error(`等待宿主就绪超时\n${stderr()}`)) }, 120_000)
    const settle = (error) => { clearTimeout(timer); reject(error) }
    child.on('message', message => {
      if (typeof message !== 'object' || message === null || !('type' in message)) return
      if (message.type === 'starting') {
        // 凭据在宿主宣布启动后交付；交付失败即认证握手失败。
        child.send({ type: 'desktop-auth', secret }, error => { if (error !== null) settle(new Error(`凭据交付失败：${error.message}`)) })
        return
      }
      if (message.type === 'ready' && typeof message.url === 'string') {
        clearTimeout(timer)
        resolveUrl(message.url)
        return
      }
      if (message.type === 'fatal') settle(new Error(`宿主报告致命错误：${String(message.message)}`))
    })
    child.on('exit', code => { settle(new Error(`宿主提前退出 ${String(code)}\n${stderr()}`)) })
  })
}

/**
 * 等待随附 CLI 的 Web 命令在 stdout 打印带 token 的登录地址。
 * @param child - 已启动的 CLI Web 进程。
 * @param stderr - 收集到的标准错误。
 * @returns 带 token 的页面地址。
 */
function waitForUrl(child, stderr) {
  return new Promise((resolveUrl, reject) => {
    let stdout = ''
    const timer = setTimeout(() => { reject(new Error(`等待宿主地址超时\n${stdout}\n${stderr()}`)) }, 120_000)
    const settle = (error) => { clearTimeout(timer); reject(error) }
    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
      const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/u)
      if (match !== null) { clearTimeout(timer); resolveUrl(match[0]) }
    })
    child.on('exit', code => { settle(new Error(`宿主提前退出 ${String(code)}\n${stdout}\n${stderr()}`)) })
  })
}

/**
 * 启动一次 Web 宿主，取回浏览器启动图。
 * 走桌面真实入口（dsh-desktop-host/lib/index.js）：它用运行时根清单做安装锚点，
 * 与 apps/desktop-host/src/index.ts 保持一致。
 * @param home - 临时数据根。
 * @returns 页面 HTML 与宿主标准错误。
 */
async function readBootPage(home) {
  const runtimeDir = join(appDir, 'resources', 'app.asar', 'dsh')
  const hostEntry = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
  const profileDir = join(home, 'profiles', PROFILE)
  const primaryRuntime = join(appDir, 'resources', 'runtime', 'primary-runtime')
  const secret = randomBytes(32).toString('base64url')
  const child = spawn(executable, [
    '--expose-internals', hostEntry, runtimeDir, profileDir, primaryRuntime,
  ], { env: hostEnvironment(home), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  try {
    const url = await waitForReady(child, secret, () => stderr)
    // 页面访问需宿主启动凭据对应的会话 cookie。
    const page = await fetch(url, { headers: { cookie: `dsh-desktop-session=${secret}` } })
    if (page.status !== 200) throw new Error(`页面返回 ${String(page.status)}`)
    return { html: await page.text(), stderr, headers: page.headers }
  } finally {
    child.kill('SIGKILL')
    await new Promise(resolveExit => {
      if (child.exitCode !== null) { resolveExit(); return }
      child.once('exit', () => { resolveExit() })
      setTimeout(resolveExit, 10_000)
    })
    // Windows 上被杀子进程的管道句柄若悬到门禁进程退出，libuv 会触发
    // UV_HANDLE_CLOSING 断言并以 abort 码覆盖判定退出码；显式销毁流规避。
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

/**
 * 启动随附 CLI 的 Web 命令并取回启动图，验证产品 Web profile 的最终用户入口。
 * @param home - 临时数据根。
 * @returns 启动图 HTML 与宿主标准错误。
 */
async function readCliBootPage(home) {
  const child = spawn(executable, [
    '--expose-internals', cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0',
  ], {
    env: { ...hostEnvironment(home), DSH_CLIENT_TITLE: 'Frondova' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  try {
    const url = await waitForUrl(child, () => stderr)
    const auth = await fetch(url, { redirect: 'manual' })
    const cookie = (auth.headers.getSetCookie?.() ?? []).map(item => item.split(';')[0]).join('; ')
    const page = await fetch(new URL('./', url), { headers: cookie === '' ? {} : { cookie } })
    if (page.status !== 200) throw new Error(`CLI Web 页面返回 ${String(page.status)}`)
    return { html: await page.text(), stderr }
  } finally {
    child.kill('SIGKILL')
    await new Promise(resolveExit => {
      if (child.exitCode !== null) { resolveExit(); return }
      child.once('exit', () => { resolveExit() })
      setTimeout(resolveExit, 10_000)
    })
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

const home = mkdtempSync(join(tmpdir(), 'frondova-verify-'))
const PROFILE = 'verify'
try {
  const profile = join(home, 'profiles', PROFILE)
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: {},
    dsh: { profile: { bundles: BUNDLES } },
  }, undefined, 2)}\n`)

  let output
  try {
    output = execFileSync(executable, ['--expose-internals', cli, '--profile', PROFILE, '--dump-config'], {
      env: hostEnvironment(home),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 300_000,
      windowsHide: true,
    })
  } catch (error) {
    console.error('verify-runtime: 组合导出失败（先确认已执行 Windows 打包）')
    console.error(error.stdout ?? '')
    console.error(error.stderr ?? String(error))
    process.exit(1)
  }

  /**
   * 取出一条行记录：从顶层 `- id: <id>` 起到下一个顶层 `- id:` 止（无行数上限——
   * 上游行可携带深层嵌套 config，如 session-telemetry-otel 的 exporter/processor
   * 超过 17 行，固定窗口会把行尾的 disabled 截掉造成误报）。注释行不参与判定。
   * @param id - 行 id。
   * @returns 该行的文本块；不存在时返回 undefined。
   */
  const rowBlock = (id) => {
    const lines = output.split('\n')
    const start = lines.findIndex(line => new RegExp(`^- id:\\s*${id}\\s*$`, 'u').test(line))
    if (start < 0) return undefined
    const block = []
    for (let index = start; index < lines.length; index++) {
      if (index > start && /^- id:\s*/u.test(lines[index])) break
      if (!/^\s*#/u.test(lines[index])) block.push(lines[index])
    }
    return block.join('\n')
  }

  const failures = []
  if (UPSTREAM_BRAND.test(output)) failures.push('组合导出仍含上游完整品牌名')
  const brand = rowBlock('frondova-brand')
  if (brand === undefined || !brand.includes('@frondova/dsh-brand')) {
    failures.push('组合中缺少 frondova-brand / @frondova/dsh-brand（自有品牌层未生效）')
  }
  // 官方专属行允许仍存在于组合树中，但必须被显式关闭；dump 会保留 disabled 行。
  for (const id of DISABLED_ROWS) {
    const block = rowBlock(id)
    if (block === undefined) {
      failures.push(`${id} 不在组合树中（上游可能改名/移除，需同步组合补丁与本断言）`)
    } else if (!/disabled:\s*true/u.test(block)) {
      failures.push(`${id} 仍处于启用状态（官方占位或官方专属能力未关闭）`)
    }
  }

  // 会话身份开场白：由产品组合层用 system-prompt 的公开配置项接管（上游源码零改动）。
  // 读的是真实桌面组合的生效态 dump——上游改行名/字段、或产品层覆盖行丢失都在此拦截。
  const promptRow = rowBlock('system-prompt')
  if (promptRow === undefined) {
    failures.push('组合中缺少 system-prompt 行（会话身份开场白接管失去靶行）')
  } else {
    if (!/includeHarnessIdentity:\s*false/u.test(promptRow)) {
      failures.push('system-prompt 行的 includeHarnessIdentity 未关闭（上游固定身份段会回潮）')
    }
    const persona = /personaPrefix:\s*(.+)/u.exec(promptRow)?.[1] ?? ''
    if (!persona.trim().replace(/^['"]|['"]$/gu, '').includes('元多叶')) {
      failures.push('system-prompt 行的 personaPrefix 未携带产品名（会话身份会退回上游名）')
    }
  }

  // 生效态：浏览器启动图必须带上自有品牌客户端模块，且不加载官方占位。
  let boot
  try {
    boot = await readBootPage(home)
  } catch (error) {
    failures.push(`Web 宿主启动失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (boot !== undefined) {
    if (UPSTREAM_BRAND.test(boot.html)) failures.push('Web 启动图仍含上游完整品牌名')
    if (UPSTREAM_BRAND.test(boot.stderr)) failures.push('Web 宿主 stderr 仍含上游完整品牌名')
    const csp = boot.headers.get('content-security-policy')
    if (csp === null || csp === '') {
      failures.push('Web 页面缺少 Content-Security-Policy 响应头')
    } else {
      const scriptSrc = csp.split(';').map(part => part.trim()).find(part => part.startsWith('script-src')) ?? ''
      if (!/'nonce-/.test(scriptSrc)) failures.push('CSP script-src 缺少 nonce')
      if (/'unsafe-inline'/.test(scriptSrc)) failures.push('CSP script-src 仍包含 unsafe-inline')
      if (/'sha256-/.test(scriptSrc)) failures.push('CSP script-src 仍使用静态 sha256')
    }
    if (/http-equiv=["']?Content-Security-Policy/i.test(boot.html)) {
      failures.push('页面仍包含静态 CSP meta（应由响应头统一下发）')
    }
    const inlineScripts = [...boot.html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/giu)].map(match => match[0])
    for (const tag of inlineScripts) {
      if (!/\bnonce=/.test(tag)) failures.push(`内联脚本缺少 nonce：${tag.slice(0, 120)}`)
    }
    if (inlineScripts.length === 0) failures.push('页面没有可校验的内联启动脚本')

    const graph = boot.html.match(/globalThis\["__DSH_BOOT__"\]\s*=\s*(\{.*?\})\s*<\/script>/su)
    if (graph === null) {
      failures.push('页面中缺少 __DSH_BOOT__ 启动图')
    } else {
      const wire = graph[1]
      if (!wire.includes('@frondova/dsh-brand')) failures.push('启动图缺少 @frondova/dsh-brand（客户端品牌模块未加载）')
      if (wire.includes('ui-brand-official')) failures.push('启动图仍加载 ui-brand-official（官方品牌占位未关闭）')
      if (boot.stderr.includes('frondova-brand') && boot.stderr.includes('failed to import')) {
        failures.push('宿主报告 frondova-brand 导入失败（安装锚点或包集合不完整）')
      }
    }
  }

  // 生效态第三步：随附 CLI 的品牌文案。description 由 DSH_CLIENT_TITLE 驱动
  // （apps/cli/src/brand.ts），桌面随附启动器（cli/dsh、dsh.cmd）负责注入——
  // 这里以同等环境直接探针打包内 cli.js，确保注入链在交付物里真实生效。
  let cliHelp
  try {
    cliHelp = execFileSync(executable, ['--expose-internals', cli, '--help'], {
      env: { ...hostEnvironment(home), DSH_CLIENT_TITLE: '元多叶' },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    })
  } catch (error) {
    failures.push(`随附 CLI --help 探针失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
  if (cliHelp !== undefined) {
    if (!cliHelp.includes('元多叶')) failures.push('随附 CLI 帮助缺少产品品牌名（DSH_CLIENT_TITLE 注入未生效）')
    if (/DeepSeek Harness/u.test(cliHelp)) failures.push('随附 CLI 帮助仍含上游品牌字样（产品露出层未替换）')
  }

  // 随附 CLI 的 Web 子命令：帮助描述与真实启动图都必须使用产品层。
  let cliWebHelp
  try {
    cliWebHelp = execFileSync(executable, ['--expose-internals', cli, 'web', '--help'], {
      env: { ...hostEnvironment(home), DSH_CLIENT_TITLE: 'Frondova' },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
    })
  } catch (error) {
    failures.push(`随附 CLI web --help 探针失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
  if (cliWebHelp !== undefined) {
    if (!cliWebHelp.includes('元多叶')) failures.push('随附 CLI web --help 缺少产品品牌名（Web profile 未产品化）')
    if (/DeepSeek Harness/u.test(cliWebHelp)) failures.push('随附 CLI web --help 仍含上游品牌字样')
  }

  let cliBoot
  try { cliBoot = await readCliBootPage(home) } catch (error) {
    failures.push(`随附 CLI Web 启动失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
  if (cliBoot !== undefined && !cliBoot.html.includes('@frondova/dsh-brand')) {
    failures.push('随附 CLI Web 启动图缺少 @frondova/dsh-brand（Web profile 未加载品牌层）')
  }
  if (cliBoot !== undefined) {
    if (UPSTREAM_BRAND.test(cliBoot.html)) failures.push('随附 CLI Web 启动图仍含上游完整品牌名')
    if (UPSTREAM_BRAND.test(cliBoot.stderr)) failures.push('随附 CLI Web 宿主 stderr 仍含上游完整品牌名')
  }

  // 无 UI 形态（headless/sdk/acp）：随附 CLI 的注入必须把会话身份改成产品名，
  // 且官方账号/模型/遥测行关闭。这些形态没有侧栏/品牌槽，brand 层不注入，只
  // 校验 composition 的核心行。用 --dump-config 读取生效态（不启动任务，不联网）。
  const CORE_DISABLED_ROWS = [
    'deepseek-account', 'llm-deepseek-account',
    'llm-deepseek', 'deepseek-llm-api-extensions',
    'web-search-deepseek', 'web-deepseek-api',
    'otel', 'session-telemetry-otel', 'session-log-deepseek',
    'plugin-package-inventory-deepseek',
  ]
  for (const surface of ['headless', 'sdk', 'acp']) {
    let surfaceOutput
    try {
      surfaceOutput = execFileSync(executable, ['--expose-internals', cli, '--profile', surface, '--dump-config'], {
        env: { ...hostEnvironment(home), DSH_CLIENT_TITLE: '元多叶' },
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 60_000,
        windowsHide: true,
      })
    } catch (error) {
      failures.push(`随附 CLI ${surface} --dump-config 探针失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
      continue
    }
    if (UPSTREAM_BRAND.test(surfaceOutput)) failures.push(`随附 CLI ${surface} 组合仍含上游完整品牌名`)
    const surfaceRows = new Map()
    const lines = surfaceOutput.split('\n')
    for (let index = 0; index < lines.length; index++) {
      const match = /^- id:\s*(\S+)\s*$/u.exec(lines[index])
      if (match === null) continue
      const block = []
      for (let cursor = index; cursor < lines.length; cursor++) {
        if (cursor > index && /^- id:\s*/u.test(lines[cursor])) break
        if (!/^\s*#/u.test(lines[cursor])) block.push(lines[cursor])
      }
      surfaceRows.set(match[1], block.join('\n'))
    }
    const surfacePrompt = surfaceRows.get('system-prompt')
    if (surfacePrompt === undefined) {
      failures.push(`随附 CLI ${surface} 缺少 system-prompt 行（会话身份无法产品化）`)
    } else {
      const persona = /personaPrefix:\s*(.+)/u.exec(surfacePrompt)?.[1] ?? ''
      if (!persona.trim().replace(/^['"]|['"]$/gu, '').includes('元多叶')) {
        failures.push(`随附 CLI ${surface} 的 personaPrefix 未携带产品名（身份会退回上游名）`)
      }
      if (!/includeHarnessIdentity:\s*false/u.test(surfacePrompt)) {
        failures.push(`随附 CLI ${surface} 的 includeHarnessIdentity 未关闭（上游固定身份段会回潮）`)
      }
    }
    for (const id of CORE_DISABLED_ROWS) {
      const block = surfaceRows.get(id)
      if (block === undefined) {
        failures.push(`随附 CLI ${surface} 缺少 ${id} 行（上游可能改名/移除，需同步组合补丁与本断言）`)
      } else if (!/disabled:\s*true/u.test(block)) {
        failures.push(`随附 CLI ${surface} 的 ${id} 仍启用（官方能力未关闭）`)
      }
    }
  }

  // sdk-minimal 是刻意保留的极简 SDK 示例：它不挂载 dsh-base，身份由 SDK 调用方经
  // DSH_SYSTEM_PROMPT 定制。产品层不注入它（不追加 composition/brand），因此它必须
  // 保持中性——既不回潮上游完整品牌名，也不被误注入产品身份。这条断言锁住该边界：
  // 若未来有人把它纳入产品化或它回潮上游品牌，门禁即失败。
  let minimalOutput
  try {
    minimalOutput = execFileSync(executable, ['--expose-internals', cli, '--profile', 'sdk-minimal', '--dump-config'], {
      env: { ...hostEnvironment(home), DSH_CLIENT_TITLE: '元多叶' },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    })
  } catch (error) {
    failures.push(`随附 CLI sdk-minimal --dump-config 探针失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
  if (minimalOutput !== undefined) {
    if (UPSTREAM_BRAND.test(minimalOutput)) failures.push('sdk-minimal 组合仍含上游完整品牌名（极简 SDK 示例应保持中性，不得回潮上游品牌）')
    if (minimalOutput.includes('元多叶')) failures.push('sdk-minimal 组合含产品身份（极简 SDK 示例不应被注入产品层；身份由 DSH_SYSTEM_PROMPT 定制）')
  }
  const logHits = logBrandHits(home)
  if (logHits.length > 0) failures.push(`运行时日志仍含上游完整品牌名：${logHits.join(', ')}`)

  if (failures.length > 0) {
    console.error('verify-runtime: 运行态组合不符合产品定义')
    for (const failure of failures) console.error(`  ${failure}`)
    process.exit(1)
  }

  console.log(`verify-runtime: 通过（配置导出 ${output.split('\n').length} 行；`
    + '自有品牌进入浏览器启动图与随附 CLI 帮助文案，官方占位、账号、模型与遥测行均已关闭；'
    + 'headless/sdk/acp 会话身份与官方行关闭已校验；sdk-minimal 保持中性）')
} finally {
  rmSync(home, { recursive: true, force: true })
}
