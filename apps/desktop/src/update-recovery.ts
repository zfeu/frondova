/**
 * 更新回退执行器：唯一允许启动旧版安装包的壳层模块。
 *
 * 安全不变量（与 ADR 一致）：
 * - 渲染进程不能传入版本、URL 或安装授权；本模块只接受“执行回退”这一动作。
 * - 回退目标来自本地记录的上一版本；历史哈希来自发布侧签名清单 versions.json。
 * - 先验清单签名，再验安装包 SHA-256，任一失败都不启动安装器。
 */

import { spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { verifyReleaseSignature } from './updates/release-signature.ts'

const STATE_FILE = 'update-recovery.json'
const MANIFEST = 'versions.json'
const SNAPSHOT_DIR = 'snapshot-v1'
const SNAPSHOT_MANIFEST = 'snapshot-manifest.json'
const RESTORE_MARKER = 'restore-pending.json'
const HEX64 = /^[a-f0-9]{64}$/u
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

export type UpdateRecoveryFailure =
  | 'no-target'
  | 'unavailable'
  | 'manifest-unavailable'
  | 'verify-failed'
  | 'download-failed'
  | 'launch-failed'
  | 'snapshot-failed'
  | 'busy'

export interface UpdateRecoveryStatus {
  readonly available: boolean
  readonly targetVersion?: string
  readonly reason?: 'no-target' | 'unavailable'
}

export interface UpdateRecoveryResult {
  readonly ok: boolean
  readonly reason?: UpdateRecoveryFailure
}

interface RecoveryState {
  readonly schemaVersion: 1
  readonly lastRunVersion: string
  readonly previousVersion?: string
  /** 被回退掉的故障版本；独立持久化，避免中间版本手装把它从 previousVersion 挤掉。 */
  readonly heldVersion?: string
}

interface HistoryEntry {
  readonly version: string
  readonly fileName: string
  readonly sha256: string
  readonly releasedAt: string
}

export interface SnapshotFile {
  readonly path: string
  readonly size: number
  readonly sha256: string
}

export interface SnapshotManifest {
  readonly schemaVersion: 1
  readonly version: string
  readonly createdAt: string
  readonly fileCount: number
  readonly totalBytes: number
  /** 新快照的逐文件内容校验；旧快照没有此字段。 */
  readonly files?: readonly SnapshotFile[]
}

function measureDirectory(directory: string, prefix = ''): { fileCount: number; totalBytes: number; files: SnapshotFile[] } {
  let fileCount = 0
  let totalBytes = 0
  const files: SnapshotFile[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      const nested = measureDirectory(path, relative)
      fileCount += nested.fileCount
      totalBytes += nested.totalBytes
      files.push(...nested.files)
      continue
    }
    if (!entry.isFile()) continue
    try {
      const bytes = readFileSync(path)
      fileCount += 1
      totalBytes += bytes.length
      files.push({ path: relative.replaceAll('\\', '/'), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    } catch { /* files can disappear between listing and read */ }
  }
  return { fileCount, totalBytes, files }
}

/** 校验快照内容与清单一致；拒绝路径逃逸、缺失/篡改文件。 */
function verifySnapshotFiles(directory: string, files: readonly SnapshotFile[]): boolean {
  for (const file of files) {
    const normalized = file.path.replaceAll('\\', '/')
    if (normalized.startsWith('/') || normalized.split('/').includes('..') || file.sha256.length !== 64) return false
    const path = join(directory, ...normalized.split('/'))
    try {
      if (!lstatSync(path).isFile()) return false
      const bytes = readFileSync(path)
      if (bytes.length !== file.size) return false
      if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) return false
    } catch {
      return false
    }
  }
  return true
}

function moveDirectory(source: string, destination: string): void {
  try {
    renameSync(source, destination)
  } catch {
    cpSync(source, destination, { recursive: true, force: true })
    rmSync(source, { recursive: true, force: true })
  }
}

/**
 * 启动前恢复回退快照：必须在读取任何产品数据之前调用。
 * 数据目录与快照同卷时走原子重命名；跨卷时复制后删除。
 * @returns restored=已恢复；none=无待恢复；failed=恢复失败（保留标记与快照以便重试）。
 */
export function restoreUpdateSnapshot(stateDirectory: string, dataDirectory: string, currentVersion: string): 'restored' | 'none' | 'failed' {
  const directory = join(stateDirectory, 'update-recovery')
  const marker = join(directory, RESTORE_MARKER)
  const snapshot = join(directory, SNAPSHOT_DIR)
  const manifest = join(directory, SNAPSHOT_MANIFEST)
  if (!existsSync(marker)) return 'none'
  if (!existsSync(snapshot) || !existsSync(manifest) || dataDirectory === '') return 'failed'
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || !('schemaVersion' in parsed) || parsed.schemaVersion !== 1
      || !('targetVersion' in parsed) || typeof parsed.targetVersion !== 'string') return 'failed'
    // 只有程序确实已回退到目标旧版时才恢复数据；否则“仅恢复数据”会和当前程序错配。
    if (parsed.targetVersion !== currentVersion) return 'none'
    const manifestData: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
    if (typeof manifestData !== 'object' || manifestData === null
      || !('schemaVersion' in manifestData) || manifestData.schemaVersion !== 1) return 'failed'
    if ('files' in manifestData) {
      if (!Array.isArray(manifestData.files)) return 'failed'
      if (!verifySnapshotFiles(snapshot, manifestData.files as SnapshotFile[])) return 'failed'
    }
  } catch {
    return 'failed'
  }
  const previous = join(directory, `data.pre-restore-${Date.now()}`)
  try {
    if (existsSync(dataDirectory)) moveDirectory(dataDirectory, previous)
    moveDirectory(snapshot, dataDirectory)
    rmSync(marker, { force: true })
    rmSync(manifest, { force: true })
    for (const name of readdirSync(directory)) {
      if (name.startsWith('data.pre-restore-') && join(directory, name) !== previous) {
        rmSync(join(directory, name), { recursive: true, force: true })
      }
    }
    return 'restored'
  } catch {
    if (!existsSync(dataDirectory) && existsSync(previous)) {
      try { moveDirectory(previous, dataDirectory) } catch { /* keep marker for retry */ }
    }
    return 'failed'
  }
}

/** 安装器子进程的最小表面：默认 spawn 提供 unref/事件，测试替身可只提供 unref。 */
interface SpawnedInstaller {
  unref?: () => void
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown
}

export interface UpdateRecoveryOptions {
  readonly stateDirectory: string
  readonly currentVersion: string
  readonly feedBaseUrl?: string | undefined
  readonly publicKey?: string | undefined
  readonly installerDirectory: string
  readonly fetch?: typeof fetch | undefined
  readonly spawn?: ((file: string, args: readonly string[]) => SpawnedInstaller | undefined) | undefined
  readonly quit?: (() => void) | undefined
}

/** 比较数字版本；忽略预发布后缀（回退只接受严格更低的数字版本）。 */
export function compareVersions(left: string, right: string): number {
  const parts = (value: string): number[] => (value.split('-')[0] ?? '').split('.').map(part => Number(part))
  const a = parts(left)
  const b = parts(right)
  for (let index = 0; index < 3; index += 1) {
    const leftPart = a[index] ?? 0
    const rightPart = b[index] ?? 0
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1
  }
  return 0
}

/** 等待 spawn 事件或异步 error；不支持事件的测试替身视为已启动。 */
async function waitForSpawn(child: SpawnedInstaller | undefined): Promise<boolean> {
  if (child === undefined || child.once === undefined) return true
  return await new Promise<boolean>((resolve) => {
    let settled = false
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    child.once?.('spawn', () => { done(true) })
    child.once?.('error', () => { done(false) })
    setTimeout(() => { done(true) }, 2_000)
  })
}

export class DesktopUpdateRecovery {
  private state: RecoveryState
  private busy = false

  constructor(private readonly options: UpdateRecoveryOptions) {
    this.state = this.readState()
  }

  private get statePath(): string {
    return join(this.options.stateDirectory, STATE_FILE)
  }

  private readState(): RecoveryState {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.statePath, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null
        && 'schemaVersion' in parsed && parsed.schemaVersion === 1
        && 'lastRunVersion' in parsed && typeof parsed.lastRunVersion === 'string' && VERSION.test(parsed.lastRunVersion)
        && (!('previousVersion' in parsed) || (typeof parsed.previousVersion === 'string' && VERSION.test(parsed.previousVersion)))
        && (!('heldVersion' in parsed) || (typeof parsed.heldVersion === 'string' && VERSION.test(parsed.heldVersion)))) {
        return parsed as RecoveryState
      }
    } catch { /* missing or malformed state starts fresh */ }
    if (existsSync(this.statePath)) {
      try { renameSync(this.statePath, `${this.statePath}.corrupt-${Date.now()}`) } catch { /* diagnosis must not block startup */ }
    }
    return { schemaVersion: 1, lastRunVersion: this.options.currentVersion }
  }

  private persist(): void {
    mkdirSync(this.options.stateDirectory, { recursive: true })
    writeFileSync(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 })
  }

  /** 记录启动版本；版本变化时把旧版本记为回退目标。 */
  recordStartup(): void {
    const current = this.options.currentVersion
    const previous = this.state.lastRunVersion
    if (previous === current) {
      if (!existsSync(this.statePath)) this.persist()
      return
    }
    // 版本下降说明刚从更高版本回退：被回退的版本才是故障版本，独立持久化。
    // 版本上升（正常更新或用户主动装更高版）才清除 hold。
    const held = VERSION.test(previous) && compareVersions(previous, current) > 0
      ? previous
      : this.state.heldVersion !== undefined && compareVersions(this.state.heldVersion, current) > 0
        ? this.state.heldVersion
        : undefined
    this.state = {
      schemaVersion: 1,
      lastRunVersion: current,
      ...(VERSION.test(previous) ? { previousVersion: previous } : {}),
      ...(held === undefined ? {} : { heldVersion: held }),
    }
    this.persist()
  }

  status(): UpdateRecoveryStatus {
    if (this.options.feedBaseUrl === undefined || this.options.publicKey === undefined) {
      return { available: false, reason: 'unavailable' }
    }
    const target = this.target()
    return target === undefined ? { available: false, reason: 'no-target' } : { available: true, targetVersion: target }
  }

  /**
   * 启动版本低于上次记录时，说明用户刚从该版本回退；自动更新不得再次提供它，
   * 否则故障版本会在回退后立刻被重新安装，形成更新循环。
   */
  avoidVersion(): string | undefined {
    const held = this.state.heldVersion
    if (held === undefined || !VERSION.test(held)) return undefined
    return compareVersions(held, this.options.currentVersion) > 0 ? held : undefined
  }

  private target(): string | undefined {
    const target = this.state.previousVersion
    if (target === undefined || !VERSION.test(target)) return undefined
    return compareVersions(target, this.options.currentVersion) < 0 ? target : undefined
  }

  private async readHistory(target: string): Promise<HistoryEntry | UpdateRecoveryFailure> {
    const feed = this.options.feedBaseUrl
    const publicKey = this.options.publicKey
    if (feed === undefined || publicKey === undefined || !feed.endsWith('/')) return 'manifest-unavailable'
    const request = this.options.fetch ?? fetch
    try {
      const manifestResponse = await request(`${feed}${MANIFEST}`, { signal: AbortSignal.timeout(30_000) })
      if (!manifestResponse.ok) return 'manifest-unavailable'
      const bytes = Buffer.from(await manifestResponse.arrayBuffer())
      const sigResponse = await request(`${feed}${MANIFEST}.sig`, { signal: AbortSignal.timeout(30_000) })
      if (!sigResponse.ok) return 'manifest-unavailable'
      if (!verifyReleaseSignature(bytes, (await sigResponse.text()).trim(), publicKey)) return 'verify-failed'
      const parsed: unknown = JSON.parse(bytes.toString('utf8'))
      if (typeof parsed !== 'object' || parsed === null || !('versions' in parsed) || !Array.isArray(parsed.versions)) {
        return 'manifest-unavailable'
      }
      const entry = parsed.versions.find((candidate: unknown): candidate is HistoryEntry => {
        if (typeof candidate !== 'object' || candidate === null) return false
        const value = candidate as Record<string, unknown>
        return value.version === target && value.fileName === `Frondova-${target}-win-x64.exe`
          && typeof value.sha256 === 'string' && HEX64.test(value.sha256)
          && typeof value.releasedAt === 'string' && !Number.isNaN(Date.parse(value.releasedAt))
      })
      return entry ?? 'manifest-unavailable'
    } catch {
      return 'manifest-unavailable'
    }
  }

  private async download(entry: HistoryEntry): Promise<{ installer: string } | { reason: UpdateRecoveryFailure }> {
    const feed = this.options.feedBaseUrl
    if (feed === undefined) return { reason: 'unavailable' }
    const directory = join(this.options.stateDirectory, 'update-recovery')
    mkdirSync(directory, { recursive: true })
    const destination = join(directory, entry.fileName)
    const partial = `${destination}.part`
    if (existsSync(destination)) {
      try {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(destination) as AsyncIterable<Buffer>) hash.update(chunk)
        if (hash.digest('hex') === entry.sha256) return { installer: destination }
      } catch { /* unreadable cache is replaced */ }
      rmSync(destination, { force: true })
    }
    const request = this.options.fetch ?? fetch
    try {
      const response = await request(`${feed}${entry.fileName}`, { signal: AbortSignal.timeout(600_000) })
      if (!response.ok || response.body === null) return { reason: 'download-failed' }
      rmSync(partial, { force: true })
      const hash = createHash('sha256')
      const file = createWriteStream(partial, { mode: 0o600 })
      const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]) as unknown as AsyncIterable<Uint8Array>
      for await (const chunk of stream) {
        const data = Buffer.from(chunk)
        hash.update(data)
        if (!file.write(data)) await once(file, 'drain')
      }
      file.end()
      await once(file, 'finish')
      if (hash.digest('hex') !== entry.sha256) {
        rmSync(partial, { force: true })
        return { reason: 'verify-failed' }
      }
      renameSync(partial, destination)
      return { installer: destination }
    } catch {
      rmSync(partial, { force: true })
      return { reason: 'download-failed' }
    }
  }

  private recoveryDir(): string {
    return join(this.options.stateDirectory, 'update-recovery')
  }

  /** 更新安装前快照数据目录；失败会阻止安装（fail-closed）。 */
  createSnapshot(dataDirectory: string): { ok: true; manifest: SnapshotManifest } | { ok: false } {
    if (dataDirectory === '' || !existsSync(dataDirectory)) return { ok: false }
    const directory = this.recoveryDir()
    mkdirSync(directory, { recursive: true })
    const staging = join(directory, `${SNAPSHOT_DIR}.new`)
    const target = join(directory, SNAPSHOT_DIR)
    const retired = join(directory, `${SNAPSHOT_DIR}.old`)
    try {
      rmSync(staging, { recursive: true, force: true })
      cpSync(dataDirectory, staging, { recursive: true, force: true })
      const measured = measureDirectory(staging)
      const manifest: SnapshotManifest = {
        schemaVersion: 1, version: this.options.currentVersion,
        createdAt: new Date().toISOString(), ...measured,
      }
      rmSync(retired, { recursive: true, force: true })
      if (existsSync(target)) renameSync(target, retired)
      renameSync(staging, target)
      writeFileSync(join(directory, SNAPSHOT_MANIFEST), `${JSON.stringify(manifest, null, 2)}
`, { mode: 0o600 })
      rmSync(retired, { recursive: true, force: true })
      return { ok: true, manifest }
    } catch {
      rmSync(staging, { recursive: true, force: true })
      return { ok: false }
    }
  }

  /** 回退安装前写恢复标记；下次启动由 restoreUpdateSnapshot 原子恢复。 */
  requestRestore(targetVersion: string): boolean {
    const directory = this.recoveryDir()
    const snapshot = join(directory, SNAPSHOT_DIR)
    if (!existsSync(snapshot) || !existsSync(join(directory, SNAPSHOT_MANIFEST))) return false
    writeFileSync(join(directory, RESTORE_MARKER), `${JSON.stringify({
      schemaVersion: 1, targetVersion, requestedAt: new Date().toISOString(),
    })}
`, { mode: 0o600 })
    return true
  }

  /** 执行回退；不接受任何调用方参数（安全不变量）。 */
  async rollback(): Promise<UpdateRecoveryResult> {
    if (this.busy) return { ok: false, reason: 'busy' }
    const target = this.target()
    if (target === undefined) return { ok: false, reason: 'no-target' }
    if (this.options.feedBaseUrl === undefined || this.options.publicKey === undefined) {
      return { ok: false, reason: 'unavailable' }
    }
    this.busy = true
    try {
      const entry = await this.readHistory(target)
      if (typeof entry === 'string') return { ok: false, reason: entry }
      const downloaded = await this.download(entry)
      if ('reason' in downloaded) return { ok: false, reason: downloaded.reason }
      if (existsSync(join(this.recoveryDir(), SNAPSHOT_DIR)) && !this.requestRestore(target)) {
        return { ok: false, reason: 'snapshot-failed' }
      }
      const installer = downloaded.installer
      // --updated 让旧版安装器等当前应用退出并跳过交互页；--force-run 由安装器在成功后重开应用。
      // /D 必须是 NSIS 命令行最后一个参数。
      const spawn = this.options.spawn ?? ((file, args) => nodeSpawn(file, [...args], { detached: true, stdio: 'ignore' }))
      try {
        const child = spawn(installer, ['/S', '--updated', '--force-run', `/D=${this.options.installerDirectory}`])
        if (!await waitForSpawn(child)) return { ok: false, reason: 'launch-failed' }
        child?.unref?.()
      } catch {
        return { ok: false, reason: 'launch-failed' }
      }
      setTimeout(() => { this.options.quit?.() }, 500)
      return { ok: true }
    } finally {
      this.busy = false
    }
  }
}
