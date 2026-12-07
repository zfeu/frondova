/** Check the production signing path with one private probe before preparing release artifacts. */
import { execFile } from 'node:child_process'
import { X509Certificate, createHash } from 'node:crypto'
import { access, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createWindowsTokenSigner, scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { inspectWindowsRuntimeSignature, type WindowsRuntimeSignature } from './windows-runtime-signature.mjs'
import { failPackagingRun, recordPackagingEvent } from './packaging-run.mjs'
import { inspectWindowsTokenIdentity, windowsTokenIdentityFailure } from './windows-token-identity.ts'

const PROBE_SOURCE = 'internal static class SigningProbe { private static int Main() { return 0; } }\n'

/**
 * 探针编译预算：csc 首次启动要 JIT 并加载 .NET Framework 程序集，托管 runner 或
 * 带实时防护的机器上单次编译可能远超 30 秒（2026-12-07 CI 实测 30.1 秒超时，
 * 同 commit 重跑即通过）。默认 45 秒只拦真正的挂死；上限 50 秒必须严格小于外层
 * `preflight:windows-signing` 阶段预算（60 秒，上游测试亦断言该值），否则内层
 * 预算永远不可达，失败点会退化成笼统的阶段超时。
 * @param environment - 构建环境（只读取 DSH_DESKTOP_WINDOWS_PROBE_TIMEOUT_MS）。
 * @returns 编译子进程超时毫秒数。
 */
export function resolveProbeCompileTimeout(environment: NodeJS.ProcessEnv): number {
  const raw = environment.DSH_DESKTOP_WINDOWS_PROBE_TIMEOUT_MS?.trim()
  if (raw === undefined || raw === '') return 45_000
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1_000 || parsed > 50_000 || String(parsed) !== raw) {
    throw new Error('DSH_DESKTOP_WINDOWS_PROBE_TIMEOUT_MS must be an integer number of milliseconds between 1000 and 50000')
  }
  return parsed
}

interface SigningPreflightOptions {
  runDirectory: string
  environment: NodeJS.ProcessEnv
  stateDirectory?: string
  compile?: (compiler: string, source: string, output: string, environment: NodeJS.ProcessEnv) => Promise<void>
  sign?: ReturnType<typeof createWindowsTokenSigner>
  inspect?: (path: string) => Promise<WindowsRuntimeSignature>
  inspectIdentity?: typeof inspectWindowsTokenIdentity
}

async function compileProbe(compiler: string, source: string, output: string, environment: NodeJS.ProcessEnv): Promise<void> {
  const { NODE_OPTIONS: _options, NODE_PATH: _path, ...safeEnvironment } = scrubWindowsSigningEnvironment(environment)
  await promisify(execFile)(compiler, ['/nologo', '/target:exe', '/platform:x64', `/out:${output}`, source], {
    env: safeEnvironment, windowsHide: true, timeout: resolveProbeCompileTimeout(environment),
  })
}

/**
 * Match public container keys before signing one never-executed probe and verifying its certificate and timestamp.
 * @param options Supervised evidence directory, file-owned settings and isolated test adapters.
 * @returns Resolves after one signature and verification; failures retain evidence; timestamp attempts never repeat hardware signing.
 */
export async function preflightWindowsSigning(options: SigningPreflightOptions): Promise<void> {
  const { environment, runDirectory } = options
  const record = (event: object): void => { recordPackagingEvent(runDirectory, event) }
  const signer = createWindowsTokenSigner({
    certificateFile: environment.DSH_DESKTOP_WINDOWS_CER_FILE,
    signTool: environment.DSH_DESKTOP_WINDOWS_SIGNTOOL,
    keyContainer: environment.DSH_DESKTOP_WINDOWS_KEY_CONTAINER,
    tokenPin: environment.DSH_DESKTOP_WINDOWS_TOKEN_PIN,
    runDirectory,
    stateDirectory: options.stateDirectory,
  })
  const state = options.stateDirectory ?? join(homedir(), '.dsh-desktop-signing')
  const lock = join(state, 'attempt.json')
  const compiler = join(environment.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  await access(join(runDirectory, 'run.json'))
  for (const path of [join(runDirectory, 'fatal.json'), lock]) {
    try { await lstat(path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    throw new Error(`Windows signing preflight refused: inspect retained failure or interlock at ${path}; no automatic recovery`)
  }
  if (!(await lstat(compiler)).isFile()) throw new Error('Windows signing preflight requires the local .NET Framework C# compiler')
  const certificate = await readFile(environment.DSH_DESKTOP_WINDOWS_CER_FILE!)
  const leaf = new X509Certificate(certificate)
  if (Date.now() < Date.parse(leaf.validFrom) || Date.now() > Date.parse(leaf.validTo)) {
    throw new Error('Windows signing preflight requires a currently valid public certificate')
  }
  const thumbprint = leaf.fingerprint.replaceAll(':', '')
  const directory = join(runDirectory, 'signing-preflight')
  await mkdir(directory)
  const source = join(directory, 'probe.cs')
  const output = join(directory, 'probe.exe')
  await writeFile(source, PROBE_SOURCE, { flag: 'wx', flush: true })
  record({ type: 'signing-preflight-static', compiler,
    compilerSha256: createHash('sha256').update(await readFile(compiler)).digest('hex'),
    signToolSha256: createHash('sha256').update(await readFile(environment.DSH_DESKTOP_WINDOWS_SIGNTOOL!)).digest('hex'),
    certificateSha256: createHash('sha256').update(certificate).digest('hex') })
  const identity = await (options.inspectIdentity ?? inspectWindowsTokenIdentity)({
    certificate, container: environment.DSH_DESKTOP_WINDOWS_KEY_CONTAINER!.trim(),
    environment: scrubWindowsSigningEnvironment(environment),
  })
  record({ type: 'signing-preflight-public-identity', result: identity, pinSupplied: false })
  if (identity !== 'matched') throw new Error(windowsTokenIdentityFailure(identity))
  await (options.compile ?? compileProbe)(compiler, source, output, environment)
  const inspect = options.inspect ?? inspectWindowsRuntimeSignature
  if ((await inspect(output)).status !== 'NotSigned') throw new Error('Windows signing preflight requires a new unsigned probe')
  record({ type: 'signing-preflight-probe', path: output, sha256: createHash('sha256').update(await readFile(output)).digest('hex') })
  await (options.sign ?? signer)({ path: output, hash: 'sha256', isNest: false })
  const signature = await inspect(output)
  if (signature.status !== 'Valid' || !signature.timestamped || signature.thumbprint?.toUpperCase() !== thumbprint.toUpperCase()) {
    throw new Error('Windows signing preflight verification failed: expected the configured certificate and a valid timestamp')
  }
  record({ type: 'signing-preflight-success', ...signature,
    sha256: createHash('sha256').update(await readFile(output)).digest('hex'), probeExecuted: false })
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Windows signing preflight requires Windows')
  const runDirectory = process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
  if (!runDirectory) throw new Error('Windows signing preflight requires a supervised packaging run')
  try { await preflightWindowsSigning({ runDirectory, environment: process.env }) }
  catch (error) {
    failPackagingRun(runDirectory, 'windows-signing-preflight-failed')
    throw error
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) await main()
