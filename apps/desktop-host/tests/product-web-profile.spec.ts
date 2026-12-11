import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureProductProfile, PRODUCT_CORE_LAYERS, PRODUCT_PROFILES, PRODUCT_WEB_BUNDLES, requestedProductProfile } from '../src/cli.ts'

interface ProfileManifest {
  dsh?: { profile?: { bundles?: string[] } }
  dependencies?: Record<string, unknown>
}

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function home(): string {
  const directory = mkdtempSync(join(tmpdir(), 'frondova-product-profile-'))
  homes.push(directory)
  process.env.DSH_HOME = directory
  return directory
}

describe('ensureProductProfile', () => {
  it('seeds a product Web profile from the upstream template plus product layers', () => {
    const directory = home()
    ensureProductProfile('web')
    const manifest = JSON.parse(readFileSync(join(directory, 'profiles', 'web', 'package.json'), 'utf8')) as ProfileManifest
    // Upstream web template (base + web-app) followed by composition + brand.
    expect(manifest.dsh?.profile?.bundles).toEqual([...PRODUCT_WEB_BUNDLES])
  })

  it('seeds a headless profile with the core composition only (no brand, no UI)', () => {
    const directory = home()
    ensureProductProfile('headless')
    const manifest = JSON.parse(readFileSync(join(directory, 'profiles', 'headless', 'package.json'), 'utf8')) as ProfileManifest
    const bundles = manifest.dsh?.profile?.bundles ?? []
    expect(bundles).toEqual(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', ...PRODUCT_CORE_LAYERS])
    expect(bundles).not.toContain('@frondova/dsh-brand')
  })

  it('appends only missing product layers to an existing Web profile', () => {
    const directory = home()
    const profile = join(directory, 'profiles', 'web')
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'user-bundle'] } },
    }, null, 2))
    ensureProductProfile('web')
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
    expect(manifest.dsh?.profile?.bundles).toEqual([
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'user-bundle',
      '@frondova/dsh-composition', '@frondova/dsh-brand',
    ])
    expect(manifest.dependencies).toEqual({})
  })

  it('does nothing for sdk-minimal (upstream minimal example, not productized)', () => {
    const directory = home()
    ensureProductProfile('sdk-minimal')
    const profile = join(directory, 'profiles', 'sdk-minimal', 'package.json')
    expect(() => readFileSync(profile, 'utf8')).toThrow()
  })
})

describe('requestedProductProfile', () => {
  it('does not productize a bare invocation (upstream requires a profile)', () => {
    expect(requestedProductProfile([])).toBeUndefined()
    // A leading bare token is the profile name, so an unknown one is not productized.
    expect(requestedProductProfile(['some-task'])).toBeUndefined()
  })

  it('recognizes positional and --profile forms for productized profiles', () => {
    expect(requestedProductProfile(['headless', 'run'])).toBe('headless')
    expect(requestedProductProfile(['--profile', 'sdk'])).toBe('sdk')
    expect(requestedProductProfile(['--profile=acp'])).toBe('acp')
  })

  it('returns undefined for non-productized profiles and management commands', () => {
    expect(requestedProductProfile(['--profile', 'sdk-minimal'])).toBeUndefined()
    expect(requestedProductProfile(['plugin', '--profile', 'web', 'add', 'x'])).toBeUndefined()
  })

  it('lists exactly the productized profiles', () => {
    expect([...PRODUCT_PROFILES].sort()).toEqual(['acp', 'headless', 'sdk', 'web'])
  })
})
