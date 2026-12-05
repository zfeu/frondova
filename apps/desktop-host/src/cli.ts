/** Public dsh commands using the immutable runtime carried by the Desktop installation. */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { initProfile, resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

/** Product layers appended to the ordinary Web profile used by the shipped CLI. */
export const PRODUCT_WEB_BUNDLES: readonly string[] = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@frondova/dsh-composition',
  '@frondova/dsh-brand',
]

/**
 * Locate the archive containing a packaged runtime.
 * @param runtimeDir - Prepared or ASAR-contained runtime directory.
 * @returns Parent archive path, or undefined for a prepared directory.
 */
export function runtimeArchivePath(runtimeDir: string): string | undefined {
  const parent = dirname(runtimeDir)
  return basename(parent) === 'app.asar' ? parent : undefined
}

/** Resolve the CLI data root without depending on a package outside the Desktop runtime. */
function dshHome(): string {
  const configured = process.env.DSH_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.dsh') : configured
}

/** Return whether this invocation boots the `web` profile. */
function requestsWebProfile(args: readonly string[]): boolean {
  return args[0] === 'web'
    || args.some((arg, index) => arg === '--profile=web' || arg === '--profile' && args[index + 1] === 'web')
}

/**
 * Ensure the shipped CLI's ordinary `web` profile carries the product layers.
 * A first run creates the normal profile; an existing upstream profile keeps
 * its bundles and gains only the missing product layers.
 */
export function ensureProductWebProfile(): void {
  const dir = resolveProfileDir('web', dshHome())
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) {
    initProfile(dir, PRODUCT_WEB_BUNDLES)
    return
  }
  let manifest: { dsh?: { profile?: { bundles?: unknown } } }
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } } } catch { return }
  const bundles = manifest.dsh?.profile?.bundles
  if (!Array.isArray(bundles)) return
  const missing = PRODUCT_WEB_BUNDLES.filter(name => !bundles.includes(name))
  if (missing.length === 0) return
  bundles.push(...missing)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
}

/** Resolve the Desktop runtime manifest when the CLI runs from a packaged app. */
function packagedInstallAnchor(supportDir: string): string | undefined {
  const candidates = [
    join(supportDir, '..', 'app.asar', 'dsh', 'package.json'),
    join(import.meta.dirname, '..', '..', '..', '..', 'package.json'),
  ]
  return candidates.find(path => existsSync(path))
}

/**
 * Run the ordinary CLI with Desktop's bundled package manager and reserved-profile plugin access.
 * @param supportDir - Physical Desktop runtime directory containing the primary-runtime payload and Node launchers.
 * @returns Completion of the selected CLI command; profile plugins own their process lifetime.
 */
export async function runDesktopCli(supportDir: string): Promise<void> {
  const installAnchor = packagedInstallAnchor(supportDir)
  if (installAnchor !== undefined && process.env.FRONDOVA_INSTALL_ANCHOR === undefined) {
    process.env.FRONDOVA_INSTALL_ANCHOR = installAnchor
  }
  if (requestsWebProfile(process.argv.slice(2))) ensureProductWebProfile()
  await runCli({
    manageDesktopProfile: true,
    packageManager: {
      command: process.execPath,
      args: ['--expose-internals', join(supportDir, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        PATH: `${join(supportDir, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
      },
    },
  })
}

if (import.meta.main) {
  if (process.platform === 'win32') {
    const { installWindowsCliSignals } = await import('./windows-cli-signals.ts')
    await installWindowsCliSignals()
  }
  const runtimeDir = resolve(import.meta.dirname, '../../../..')
  await runDesktopCli(join(dirname(runtimeArchivePath(runtimeDir) ?? runtimeDir), 'runtime'))
}
