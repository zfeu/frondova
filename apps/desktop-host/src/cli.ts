/** Public dsh commands using the immutable runtime carried by the Desktop installation. */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { initProfile, resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

/**
 * Product layers appended to a profile. `composition` is safe for every
 * base-backed profile: it only disables official account/model/telemetry rows
 * and rewrites the system-prompt identity, all of which those profiles carry.
 * `brand` mounts the sidebar/hero client plugin and disables UI-only official
 * rows, so it is added only to surfaces that have a UI (web/desktop).
 */
export const PRODUCT_CORE_LAYERS: readonly string[] = ['@frondova/dsh-composition']
export const PRODUCT_UI_LAYERS: readonly string[] = ['@frondova/dsh-composition', '@frondova/dsh-brand']

/** Full Web bundle list (upstream web template followed by both product layers). */
export const PRODUCT_WEB_BUNDLES: readonly string[] = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  ...PRODUCT_UI_LAYERS,
]

/**
 * Profiles the shipped CLI productizes. `sdk-minimal` is intentionally excluded:
 * it is the upstream minimal SDK example that does not mount dsh-base, and the
 * composition's rows assume dsh-base, so patching it would target missing entries.
 */
export const PRODUCT_PROFILES: readonly string[] = ['web', 'headless', 'sdk', 'acp']

/**
 * Product layers to append for one shipped profile: both layers for the UI
 * surface (web), core only for UI-less surfaces (headless/sdk/acp).
 * @param profile - the shipped profile name.
 * @returns the product bundle names to append, or undefined if not productized.
 */
function productLayersFor(profile: string): readonly string[] | undefined {
  if (profile === 'web') return PRODUCT_UI_LAYERS
  if (profile === 'headless' || profile === 'sdk' || profile === 'acp') return PRODUCT_CORE_LAYERS
  return undefined
}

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

/**
 * Return the productized profile this invocation boots, or undefined when it is
 * not a productized profile. Mirrors the launcher's own argument expansion
 * (`apps/cli/src/args.ts`): a leading bare token that is not `plugin` is treated
 * as the profile name (`dsh web` == `dsh --profile web`); otherwise an explicit
 * `--profile <name>` / `--profile=<name>` selects it. `dsh plugin ...` manages a
 * profile's plugins and is never productized. A bare `dsh` (no profile) is a
 * usage error upstream, so it is not productized here either.
 * @param args - process arguments after the CLI name.
 * @returns the productized profile name, or undefined.
 */
export function requestedProductProfile(args: readonly string[]): string | undefined {
  const first = args[0]
  let name: string | undefined
  if (first !== undefined && !first.startsWith('-')) {
    // Leading positional form: the token is the profile name, unless it is the
    // plugin management subcommand (which owns its own --profile flag).
    if (first === 'plugin') return undefined
    name = first
  } else {
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index] ?? ''
      if (arg === '--profile') { name = args[index + 1]; break }
      if (arg.startsWith('--profile=')) { name = arg.slice('--profile='.length); break }
    }
  }
  return name !== undefined && PRODUCT_PROFILES.includes(name) ? name : undefined
}

/**
 * Ensure one shipped profile carries its product layers. A first run seeds the
 * profile from the shipped upstream template plus the product layers; an
 * existing profile keeps its bundles and gains only the missing product layers.
 * Only product bundles are appended, so a user's own bundles are never reordered.
 * @param profile - the shipped profile name to productize.
 */
export function ensureProductProfile(profile: string): void {
  const layers = productLayersFor(profile)
  if (layers === undefined) return
  const dir = resolveProfileDir(profile, dshHome())
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) {
    // Seed from the shipped upstream template so the profile boots correctly,
    // then append the product layers this profile's surface needs.
    const template = PROFILE_TEMPLATES[profile]
    initProfile(dir, [...(template?.bundles ?? []), ...layers])
    return
  }
  let manifest: { dsh?: { profile?: { bundles?: unknown } } }
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } } } catch { return }
  const bundles = manifest.dsh?.profile?.bundles
  if (!Array.isArray(bundles)) return
  const missing = layers.filter(name => !bundles.includes(name))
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
  const productProfile = requestedProductProfile(process.argv.slice(2))
  if (productProfile !== undefined) ensureProductProfile(productProfile)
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
