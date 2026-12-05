import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopRecoveryJournal } from '../src/recovery-journal.ts'

const directories: string[] = []

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'recovery-journal-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('DesktopRecoveryJournal', () => {
  it('appends sanitized events as JSON lines', () => {
    const directory = workspace()
    const journal = new DesktopRecoveryJournal({ directory })
    journal.append('startup-attempt', { version: '0.1.61', attempts: 2 })
    journal.append('rollback-failed', { version: '0.1.61', reason: 'verify-failed' })
    const lines = readFileSync(join(directory, 'recovery-journal.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ event: 'startup-attempt', version: '0.1.61', attempts: 2 })
    expect(lines[1]).toMatchObject({ event: 'rollback-failed', reason: 'verify-failed' })
    const allowed = new Set(['at', 'event', 'version', 'reason', 'attempts'])
    for (const line of lines) expect(Object.keys(line).every(key => allowed.has(key))).toBe(true)
  })

  it('rotates once at the configured size', () => {
    const directory = workspace()
    const journal = new DesktopRecoveryJournal({ directory, maxBytes: 10 })
    journal.append('startup-attempt', { version: '0.1.61' })
    journal.append('startup-ready', { version: '0.1.61' })
    expect(existsSync(join(directory, 'recovery-journal.jsonl.1'))).toBe(true)
    expect(readFileSync(join(directory, 'recovery-journal.jsonl'), 'utf8')).toContain('startup-ready')
  })

  it('never throws when the directory is unavailable', () => {
    const journal = new DesktopRecoveryJournal({ directory: join(workspace(), 'missing', 'nested') })
    expect(() => { journal.append('rollback-requested') }).not.toThrow()
  })
})
