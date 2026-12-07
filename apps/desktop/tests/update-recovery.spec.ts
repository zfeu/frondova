import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopUpdateRecovery, compareVersions, restoreUpdateSnapshot } from '../src/update-recovery.ts'

const directories: string[] = []

function keypair(): { publicKeyPem: string; sign: (bytes: Buffer) => string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: bytes => cryptoSign(null, bytes, privateKey).toString('base64'),
  }
}

function body(bytes: Buffer): ArrayBuffer {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'update-recovery-'))
  directories.push(directory)
  return directory
}

function manifest(version: string, sha256: string): Buffer {
  return Buffer.from(`${JSON.stringify({
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    versions: [{ version, fileName: `Frondova-${version}-win-x64.exe`, sha256, releasedAt: new Date().toISOString() }],
  }, null, 2)}\n`)
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('compareVersions', () => {
  it('orders plain versions and ignores prerelease suffixes', () => {
    expect(compareVersions('0.1.57', '0.1.58')).toBe(-1)
    expect(compareVersions('0.1.58', '0.1.58')).toBe(0)
    expect(compareVersions('0.2.0', '0.1.99')).toBe(1)
    expect(compareVersions('0.1.58-rc.1', '0.1.58')).toBe(0)
  })
})

describe('DesktopUpdateRecovery', () => {
  it('records startup transitions and exposes the previous version', () => {
    const stateDirectory = workspace()
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.57', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: 'key', installerDirectory: 'C:\\Apps\\Frondova' })
    expect(recovery.status()).toEqual({ available: true, targetVersion: '0.1.57' })
  })

  it('holds the version it was rolled back from so updates cannot reinstall it', () => {
    const stateDirectory = workspace()
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.83', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    const rolledBack = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.82', installerDirectory: 'C:\\Apps\\Frondova' })
    rolledBack.recordStartup()
    expect(rolledBack.avoidVersion()).toBe('0.1.83')
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.84', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    const upgraded = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.84', installerDirectory: 'C:\\Apps\\Frondova' })
    expect(upgraded.avoidVersion()).toBeUndefined()
  })

  it('keeps the held version when an intermediate version is installed manually', () => {
    const stateDirectory = workspace()
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.86', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.84', installerDirectory: 'C:\\Apps\\Frondova' }).recordStartup()
    const intermediate = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.85', installerDirectory: 'C:\\Apps\\Frondova' })
    intermediate.recordStartup()
    expect(intermediate.avoidVersion()).toBe('0.1.86')
    const above = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.87', installerDirectory: 'C:\\Apps\\Frondova' })
    above.recordStartup()
    expect(above.avoidVersion()).toBeUndefined()
  })

  it('backs up a corrupt recovery state and rewrites a valid one', () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), '{not-json')
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', installerDirectory: 'C:\\Apps' })
    recovery.recordStartup()
    expect(JSON.parse(readFileSync(join(stateDirectory, 'update-recovery.json'), 'utf8'))).toMatchObject({ schemaVersion: 1, lastRunVersion: '0.1.58' })
    expect(readdirSync(stateDirectory).some(name => name.startsWith('update-recovery.json.corrupt-'))).toBe(true)
  })

  it('reports unavailable without a target or trusted feed', () => {
    const stateDirectory = workspace()
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', installerDirectory: 'C:\\Apps' })
    expect(recovery.status()).toEqual({ available: false, reason: 'unavailable' })
    expect(recovery.status()).toEqual({ available: false, reason: 'unavailable' })
    expect((new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', installerDirectory: 'C:\\Apps' })).status())
      .toEqual({ available: false, reason: 'unavailable' })
  })

  it('rejects a target that is not strictly older', async () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), JSON.stringify({ schemaVersion: 1, lastRunVersion: '0.1.58', previousVersion: '0.1.58' }))
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: 'key', installerDirectory: 'C:\\Apps' })
    expect(await recovery.rollback()).toEqual({ ok: false, reason: 'no-target' })
  })

  it('downloads a signed history entry, verifies the installer hash, and launches it without caller input', async () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), JSON.stringify({ schemaVersion: 1, lastRunVersion: '0.1.58', previousVersion: '0.1.57' }))
    const keys = keypair()
    const installer = Buffer.from('verified-installer-bytes')
    const sha256 = createHash('sha256').update(installer).digest('hex')
    const signed = manifest('0.1.57', sha256)
    const spawns: Array<{ file: string; args: readonly string[] }> = []
    const quits: number[] = []
    const fetch = (async (input: string | URL): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('versions.json')) return new Response(body(signed))
      if (url.endsWith('versions.json.sig')) return new Response(keys.sign(signed))
      if (url.endsWith('Frondova-0.1.57-win-x64.exe')) return new Response(body(installer))
      return new Response('missing', { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const recovery = new DesktopUpdateRecovery({
      stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: keys.publicKeyPem,
      installerDirectory: 'C:\\Apps\\Frondova', fetch, spawn: (file, args) => { spawns.push({ file, args }) }, quit: () => { quits.push(1) },
    })
    expect(await recovery.rollback()).toEqual({ ok: true })
    expect(spawns).toHaveLength(1)
    expect(spawns[0]!.args).toEqual(['/S', '--updated', '--force-run', '/D=C:\\Apps\\Frondova'])
    expect(readFileSync(spawns[0]!.file).equals(installer)).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(quits).toHaveLength(1)
  })

  it('reports launch-failed when the installer process emits an asynchronous error', async () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), JSON.stringify({ schemaVersion: 1, lastRunVersion: '0.1.58', previousVersion: '0.1.57' }))
    const keys = keypair()
    const installer = Buffer.from('verified-installer-bytes')
    const signed = manifest('0.1.57', createHash('sha256').update(installer).digest('hex'))
    const fetch = (async (input: string | URL): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('versions.json')) return new Response(body(signed))
      if (url.endsWith('versions.json.sig')) return new Response(keys.sign(signed))
      if (url.endsWith('Frondova-0.1.57-win-x64.exe')) return new Response(body(installer))
      return new Response('missing', { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const child = {
      once(event: string, listener: (...args: unknown[]) => void) {
        if (event === 'error') setTimeout(() => { listener(new Error('blocked by policy')) }, 0)
        return child
      },
      unref() {},
    }
    const recovery = new DesktopUpdateRecovery({
      stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: keys.publicKeyPem,
      installerDirectory: 'C:\\Apps\\Frondova', fetch,
      spawn: () => child, quit: () => {},
    })
    expect(await recovery.rollback()).toEqual({ ok: false, reason: 'launch-failed' })
  })

  it('refuses a manifest with an invalid signature', async () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), JSON.stringify({ schemaVersion: 1, lastRunVersion: '0.1.58', previousVersion: '0.1.57' }))
    const keys = keypair()
    const other = keypair()
    const signed = manifest('0.1.57', 'a'.repeat(64))
    const spawns: string[] = []
    const fetch = (async (input: string | URL): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('versions.json')) return new Response(body(signed))
      if (url.endsWith('versions.json.sig')) return new Response(other.sign(signed))
      return new Response('missing', { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const recovery = new DesktopUpdateRecovery({
      stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: keys.publicKeyPem,
      installerDirectory: 'C:\\Apps', fetch, spawn: (file) => { spawns.push(file) },
    })
    expect(await recovery.rollback()).toEqual({ ok: false, reason: 'verify-failed' })
    expect(spawns).toHaveLength(0)
  })

  it('refuses an installer whose bytes do not match the signed hash', async () => {
    const stateDirectory = workspace()
    writeFileSync(join(stateDirectory, 'update-recovery.json'), JSON.stringify({ schemaVersion: 1, lastRunVersion: '0.1.58', previousVersion: '0.1.57' }))
    const keys = keypair()
    const signed = manifest('0.1.57', 'b'.repeat(64))
    const spawns: string[] = []
    const fetch = (async (input: string | URL): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('versions.json')) return new Response(body(signed))
      if (url.endsWith('versions.json.sig')) return new Response(keys.sign(signed))
      if (url.endsWith('.exe')) return new Response(body(Buffer.from('tampered-installer')))
      return new Response('missing', { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const recovery = new DesktopUpdateRecovery({
      stateDirectory, currentVersion: '0.1.58', feedBaseUrl: 'https://feed.example/', publicKey: keys.publicKeyPem,
      installerDirectory: 'C:\\Apps', fetch, spawn: (file) => { spawns.push(file) },
    })
    expect(await recovery.rollback()).toEqual({ ok: false, reason: 'verify-failed' })
    expect(spawns).toHaveLength(0)
  })
})

describe('data snapshot and restore', () => {
  it('snapshots the data directory with a manifest and rotates the previous snapshot', () => {
    const stateDirectory = workspace()
    const dataDirectory = join(workspace(), 'home')
    mkdirSync(join(dataDirectory, 'profiles'), { recursive: true })
    writeFileSync(join(dataDirectory, 'settings.json'), '{"a":1}')
    writeFileSync(join(dataDirectory, 'profiles', 'lock'), 'lock-v1')
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.60', installerDirectory: 'C:\Apps' })
    const first = recovery.createSnapshot(dataDirectory)
    expect(first.ok).toBe(true)
    if (first.ok) {
      expect(first.manifest.fileCount).toBe(2)
      expect(first.manifest.version).toBe('0.1.60')
    }
    writeFileSync(join(dataDirectory, 'settings.json'), '{"a":2}')
    const second = recovery.createSnapshot(dataDirectory)
    expect(second.ok).toBe(true)
    const restored = restoreUpdateSnapshot(stateDirectory, dataDirectory, '0.1.60')
    expect(restored).toBe('none')
  })

  it('restores a pending snapshot atomically and keeps the pre-restore copy', () => {
    const stateDirectory = workspace()
    const dataDirectory = join(workspace(), 'home')
    mkdirSync(dataDirectory, { recursive: true })
    writeFileSync(join(dataDirectory, 'settings.json'), 'old-data')
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.59', installerDirectory: 'C:\Apps' })
    expect(recovery.createSnapshot(dataDirectory).ok).toBe(true)
    writeFileSync(join(dataDirectory, 'settings.json'), 'new-data')
    expect(recovery.requestRestore('0.1.59')).toBe(true)
    expect(restoreUpdateSnapshot(stateDirectory, dataDirectory, '0.1.59')).toBe('restored')
    expect(readFileSync(join(dataDirectory, 'settings.json'), 'utf8')).toBe('old-data')
    const recoveryFiles = readdirSync(join(stateDirectory, 'update-recovery'))
    expect(recoveryFiles.some((name: string) => name.startsWith('data.pre-restore-'))).toBe(true)
    expect(recoveryFiles.includes('restore-pending.json')).toBe(false)
  })

  it('refuses a tampered snapshot and keeps the restore marker', () => {
    const stateDirectory = workspace()
    const dataDirectory = join(workspace(), 'home')
    mkdirSync(dataDirectory, { recursive: true })
    writeFileSync(join(dataDirectory, 'settings.json'), 'old-data')
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.59', installerDirectory: 'C:\Apps' })
    expect(recovery.createSnapshot(dataDirectory).ok).toBe(true)
    writeFileSync(join(stateDirectory, 'update-recovery', 'snapshot-v1', 'settings.json'), 'tampered')
    expect(recovery.requestRestore('0.1.59')).toBe(true)
    expect(restoreUpdateSnapshot(stateDirectory, dataDirectory, '0.1.59')).toBe('failed')
    expect(readFileSync(join(stateDirectory, 'update-recovery', 'restore-pending.json'), 'utf8')).toContain('0.1.59')
    expect(existsSync(join(stateDirectory, 'update-recovery', 'snapshot-v1'))).toBe(true)
  })

  it('refuses to restore without a snapshot and keeps the marker', () => {
    const stateDirectory = workspace()
    const dataDirectory = join(workspace(), 'home')
    mkdirSync(join(stateDirectory, 'update-recovery'), { recursive: true })
    writeFileSync(join(stateDirectory, 'update-recovery', 'restore-pending.json'), JSON.stringify({ schemaVersion: 1, targetVersion: '0.1.58' }))
    expect(restoreUpdateSnapshot(stateDirectory, dataDirectory, '0.1.58')).toBe('failed')
  })

  it('fails snapshot creation when the source directory is missing', () => {
    const recovery = new DesktopUpdateRecovery({ stateDirectory: workspace(), currentVersion: '0.1.60', installerDirectory: 'C:\Apps' })
    expect(recovery.createSnapshot(join(workspace(), 'missing'))).toEqual({ ok: false })
  })
})

describe('restore version guard', () => {
  it('does not restore data when the running version is not the rollback target', () => {
    const stateDirectory = workspace()
    const dataDirectory = join(workspace(), 'home')
    mkdirSync(dataDirectory, { recursive: true })
    writeFileSync(join(dataDirectory, 'settings.json'), 'new-data')
    const recovery = new DesktopUpdateRecovery({ stateDirectory, currentVersion: '0.1.62', installerDirectory: 'C:\Apps' })
    expect(recovery.createSnapshot(dataDirectory).ok).toBe(true)
    expect(recovery.requestRestore('0.1.61')).toBe(true)
    expect(restoreUpdateSnapshot(stateDirectory, dataDirectory, '0.1.62')).toBe('none')
    expect(readFileSync(join(dataDirectory, 'settings.json'), 'utf8')).toBe('new-data')
  })
})
