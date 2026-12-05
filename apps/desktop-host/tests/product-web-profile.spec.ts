import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureProductWebProfile, PRODUCT_WEB_BUNDLES } from '../src/cli.ts'

interface ProfileManifest {
  dsh?: { profile?: { bundles?: string[] } }
  dependencies?: Record<string, unknown>
}

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function home(): string {
  const directory = mkdtempSync(join(tmpdir(), 'frondova-product-web-'))
  homes.push(directory)
  process.env.DSH_HOME = directory
  return directory
}

describe('ensureProductWebProfile', () => {
  it('creates a product Web profile when the CLI has none', () => {
    const directory = home()
    ensureProductWebProfile()
    const manifest = JSON.parse(readFileSync(join(directory, 'profiles', 'web', 'package.json'), 'utf8')) as ProfileManifest
    expect(manifest.dsh?.profile?.bundles).toEqual([...PRODUCT_WEB_BUNDLES])
  })

  it('appends only missing product bundles to an existing Web profile', () => {
    const directory = home()
    const profile = join(directory, 'profiles', 'web')
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'user-bundle'] } },
    }, null, 2))
    ensureProductWebProfile()
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
    expect(manifest.dsh?.profile?.bundles).toEqual([
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'user-bundle',
      '@frondova/dsh-composition', '@frondova/dsh-brand',
    ])
    expect(manifest.dependencies).toEqual({})
  })
})
