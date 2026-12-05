import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DesktopUpdateLog } from '../src/update-failure-log.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function tempDir(): string { const dir = mkdtempSync(join(tmpdir(), 'fdv-update-log-')); dirs.push(dir); return dir }
function lines(dir: string): unknown[] {
  return readFileSync(join(dir, 'update.log'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as unknown)
}

describe('desktop update log', () => {
  it('writes only whitelisted fields and never the raw message, paths, or URLs', () => {
    const dir = tempDir()
    new DesktopUpdateLog(dir, '0.1.51').state({
      phase: 'error', failedOperation: 'download',
      message: 'boom C:\\Users\\me\\secret.txt from https://host/x ERR_CONNECTION_CLOSED',
      technicalDetails: 'C:/private/a.zip',
    })
    const text = readFileSync(join(dir, 'update.log'), 'utf8')
    const record = JSON.parse(text.trim()) as { version: string; phase: string; failedOperation: string; errorCode: string }
    expect(record).toMatchObject({ version: '0.1.51', phase: 'error', failedOperation: 'download', errorCode: 'ERR_CONNECTION_CLOSED' })
    for (const leaked of ['Users', 'secret.txt', 'https://host', 'private/a.zip', 'boom']) expect(text).not.toContain(leaked)
  })

  it('records an available update target without error fields', () => {
    const dir = tempDir()
    new DesktopUpdateLog(dir, '0.1.51').state({ phase: 'available', version: '0.1.52' })
    const [record = {}] = lines(dir) as Array<Record<string, unknown>>
    expect(record).toMatchObject({ phase: 'available', targetVersion: '0.1.52' })
    expect(record.errorCode).toBeUndefined()
  })

  it('skips consecutive identical states', () => {
    const dir = tempDir()
    const log = new DesktopUpdateLog(dir, '0.1.51')
    const state = { phase: 'error', failedOperation: 'check' } as const
    log.state(state); log.state(state); log.state(state)
    expect(lines(dir)).toHaveLength(1)
  })

  it('rotates to update.log.1 once the file exceeds the cap', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'update.log'), 'x'.repeat(600 * 1024))
    new DesktopUpdateLog(dir, '0.1.51').state({ phase: 'available', version: '0.1.52' })
    expect(statSync(join(dir, 'update.log.1')).size).toBe(600 * 1024)
    expect(lines(dir)).toHaveLength(1)
  })
})
