/** Filesystem ownership for the Electron-managed desktop installation. */

import { join, resolve } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** 产品自有数据目录名，与上游 `~/.dsh` 完全隔离，且保持 ASCII 以便命令行引用。 */
export const PRODUCT_DATA_DIRECTORY = 'frondova'

/** 产品运行时数据根目录名（profile、会话、凭据、插件均在其下）。 */
export const PRODUCT_HOME_DIRECTORY = 'home'

/**
 * Resolve Electron's device-local userData directory.
 *
 * `--user-data-dir` is the standard Electron/Chromium escape hatch for running an
 * isolated profile (parallel portable installs, packaged-UI smoke). An explicit
 * switch wins; an absent or blank switch keeps the product-owned default.
 * @param appData - Electron `appData` directory.
 * @param userDataDir - `--user-data-dir` switch value, if any.
 * @returns absolute userData directory.
 */
export function resolveDesktopUserData(appData: string, userDataDir?: string): string {
  const override = userDataDir?.trim()
  if (override !== undefined && override !== '') return resolve(override)
  return join(appData, PRODUCT_DATA_DIRECTORY, 'desktop')
}

/** Stable desktop installation paths under the product-owned home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * 把 harness 数据根指向产品自有目录；已显式配置 `DSH_HOME` 时尊重调用方。
 * 必须在解析任何 Desktop 路径、启动 Host 子进程之前调用：子进程继承同一环境。
 * @param appData - Electron 的 appData 目录（Windows 为 %APPDATA%，macOS 为 Application Support）。
 * @returns 本次进程实际使用的数据根。
 */
export function applyProductHome(appData: string): string {
  const configured = process.env.DSH_HOME?.trim()
  if (configured !== undefined && configured !== '') return configured
  const home = join(appData, PRODUCT_DATA_DIRECTORY, PRODUCT_HOME_DIRECTORY)
  process.env.DSH_HOME = home
  return home
}

/**
 * Resolve every Electron-owned path inside the product-owned home.
 * @param dshHome - Product home; defaults to the value `applyProductHome` installed.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome()): DesktopPaths {
  return {
    profile: join(dshHome, 'profiles', 'desktop'),
    lock: join(dshHome, 'profiles', 'desktop', 'lock'),
  }
}
