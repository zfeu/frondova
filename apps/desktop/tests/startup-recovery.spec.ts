import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopStartupRecovery } from '../src/startup-recovery.ts'

const directories: string[] = []

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'startup-recovery-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('DesktopStartupRecovery', () => {
  it('offers recovery after two consecutive failed startups', () => {
    const stateDirectory = workspace()
    const recovery = new DesktopStartupRecovery(stateDirectory)
    expect(recovery.shouldOffer()).toBe(false)
    expect(recovery.recordAttempt()).toBe(1)
    expect(recovery.shouldOffer()).toBe(false)
    expect(recovery.recordAttempt()).toBe(2)
    expect(recovery.shouldOffer()).toBe(true)
  })

  it('resets attempts after a successful boot', () => {
    const stateDirectory = workspace()
    const recovery = new DesktopStartupRecovery(stateDirectory)
    recovery.recordAttempt()
    recovery.recordAttempt()
    recovery.markReady()
    expect(recovery.shouldOffer()).toBe(false)
    expect(recovery.recordAttempt()).toBe(1)
  })

  it('resets attempts when the user continues without recovery', () => {
    const stateDirectory = workspace()
    const recovery = new DesktopStartupRecovery(stateDirectory)
    recovery.recordAttempt()
    recovery.recordAttempt()
    recovery.resetAttempts()
    expect(recovery.shouldOffer()).toBe(false)
  })

  it('starts from zero when the state file is malformed', () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'startup-recovery.json'), '{not-json')
    const recovery = new DesktopStartupRecovery(stateDirectory)
    expect(recovery.shouldOffer()).toBe(false)
    expect(recovery.recordAttempt()).toBe(1)
  })
})
