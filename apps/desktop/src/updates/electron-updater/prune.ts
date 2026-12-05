/** Removes update artifacts left behind by a completed or abandoned installation. */

import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { gt, valid } from 'semver'
import { recordUpdateCleanupFailure } from '../../update-cleanup-log.ts'

/** Cache locations and log destination for one startup sweep. */
export interface StaleUpdateCacheOptions {
  /** Platform cache root (`%LOCALAPPDATA%` on Windows). */
  readonly cacheRoot: string
  /** `updaterCacheDirName` from the packaged `app-update.yml`. */
  readonly cacheDirName: string
  /** Running application version. */
  readonly currentVersion: string
  /** Shell-owned diagnostics directory. */
  readonly logDirectory: string
}

const PACKAGE_SUFFIX = /-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(?:win|mac|darwin|linux)-(?:x64|arm64|ia32)\.(?:exe|dmg|zip|AppImage|deb)$/u

/**
 * Platform cache root used by electron-updater for downloaded installers.
 * @returns `%LOCALAPPDATA%`, `~/Library/Caches` or `$XDG_CACHE_HOME`.
 */
export function updateCacheRoot(): string {
  if (process.platform === 'win32') return process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches')
  return process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
}

/**
 * Remove a pending installer whose version is not newer than the running app,
 * plus a plain installer executable left by a previous handoff. Installer logs
 * live under the same cache root and are deliberately preserved.
 * @param options - Startup cache roots and identity.
 * @returns Completion after all removable artifacts were attempted.
 */
export async function pruneStaleUpdateCache(options: StaleUpdateCacheOptions): Promise<void> {
  const root = join(options.cacheRoot, options.cacheDirName)
  const pending = join(root, 'pending')
  let fileName: string | undefined
  try {
    const info: unknown = JSON.parse(await readFile(join(pending, 'update-info.json'), 'utf8'))
    if (typeof info === 'object' && info !== null && 'fileName' in info && typeof info.fileName === 'string') {
      fileName = info.fileName
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      recordUpdateCleanupFailure(options.logDirectory, { operation: 'list', path: pending, error })
    }
  }
  if (fileName !== undefined) {
    const version = PACKAGE_SUFFIX.exec(fileName)?.[1]
    if (version === undefined || valid(version) === null || valid(options.currentVersion) === null) return
    if (gt(version, options.currentVersion)) return
  }
  await remove(options.logDirectory, pending)
  await remove(options.logDirectory, join(root, 'installer.exe'))
  await remove(options.logDirectory, join(root, 'current.blockmap'))
}

/**
 * Best-effort removal whose failure is logged without interrupting startup.
 * @param logDirectory - Shell-owned diagnostics directory.
 * @param path - Cache artifact to remove.
 * @returns Completion after the attempt.
 */
async function remove(logDirectory: string, path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    recordUpdateCleanupFailure(logDirectory, { operation: 'remove', path, error })
  }
}
