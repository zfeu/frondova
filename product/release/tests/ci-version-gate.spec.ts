import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Windows CI release-safety gates', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')

  it('runs the Electron updater version check on every Windows platform job', () => {
    expect(workflow).toContain('Verify Electron updater dependency versions')
    expect(workflow).toContain('node apps/desktop/tests/updates/electron-updater/check-versions.mjs')
  })

  it('runs the update recovery and rollback suites', () => {
    for (const spec of [
      'apps/desktop/tests/update-recovery.spec.ts',
      'apps/desktop/tests/update-coordinator.spec.ts',
      'apps/desktop/tests/startup-recovery.spec.ts',
      'apps/desktop/tests/rollout-gate.spec.ts',
      'apps/desktop/tests/recovery-journal.spec.ts',
      'apps/desktop/tests/install-directory.spec.ts',
    ]) {
      expect(workflow).toContain(spec)
    }
  })

  it('runs the complete desktop suite on a native Windows runner with the lane budget', () => {
    expect(workflow).toContain('desktop-suite:')
    expect(workflow).toMatch(/desktop-suite:[\s\S]*?runs-on: windows-2022/u)
    expect(workflow).toMatch(/desktop-suite:[\s\S]*?DSH_COVERAGE_TEST_TIMEOUT_MS/u)
    expect(workflow).toMatch(/desktop-suite:[\s\S]*?vitest run apps\/desktop\/tests/u)
  })

  it('rejects a desktop run that collected no tests or had failures', () => {
    expect(workflow).toContain('Assert the desktop inventory ran')
    expect(workflow).toContain('numTotalTests')
    expect(workflow).toContain('numFailedTests')
  })

  it('typechecks the product brand plugin in the base CI job', () => {
    expect(workflow).toContain('Typecheck product packages')
    expect(workflow).toContain('corepack pnpm --dir product/brand run typecheck')
  })
})
