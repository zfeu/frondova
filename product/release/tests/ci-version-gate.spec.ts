import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Windows CI version gate', () => {
  it('runs the Electron updater version check on every Windows platform job', () => {
    const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    expect(workflow).toContain('Verify Electron updater dependency versions')
    expect(workflow).toContain('node apps/desktop/tests/updates/electron-updater/check-versions.mjs')
  })
})
