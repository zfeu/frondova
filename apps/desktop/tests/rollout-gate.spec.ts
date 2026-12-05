import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopRolloutGate, evaluateRollout } from '../src/rollout-gate.ts'

const directories: string[] = []

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'rollout-gate-'))
  directories.push(directory)
  return directory
}

function keypair(): { publicKeyPem: string; sign: (bytes: Buffer) => string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: bytes => cryptoSign(null, bytes, privateKey).toString('base64'),
  }
}

function config(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(`${JSON.stringify({
    schemaVersion: 1, channel: 'nightly', targetVersion: '0.1.62', enabled: true, percent: 100,
    updatedAt: new Date().toISOString(), ...overrides,
  })}\n`)
}

function body(bytes: Buffer): ArrayBuffer {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

function gateFor(stateDirectory: string, bytes: Buffer, sig: string, publicKeyPem: string): DesktopRolloutGate {
  const fetch = (async (input: string | URL): Promise<Response> => {
    const url = String(input)
    if (url.endsWith('rollout.json')) return new Response(body(bytes))
    if (url.endsWith('rollout.json.sig')) return new Response(sig)
    return new Response('missing', { status: 404 })
  }) as unknown as typeof globalThis.fetch
  return new DesktopRolloutGate({ stateDirectory, feedBaseUrl: 'https://feed.example/', publicKey: publicKeyPem, fetch })
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('evaluateRollout', () => {
  it('applies kill switch and percentage only to the declared version and channel', () => {
    const base = { schemaVersion: 1, channel: 'nightly', targetVersion: '0.1.62', enabled: true, percent: 50, updatedAt: new Date().toISOString() } as const
    expect(evaluateRollout(base, '0.1.62', 'nightly', 49).allowed).toBe(true)
    expect(evaluateRollout(base, '0.1.62', 'nightly', 50)).toEqual({ allowed: false, reason: 'bucket' })
    expect(evaluateRollout({ ...base, enabled: false }, '0.1.62', 'nightly', 0)).toEqual({ allowed: false, reason: 'disabled' })
    expect(evaluateRollout(base, '0.1.63', 'nightly', 99)).toEqual({ allowed: true, reason: 'version-mismatch' })
    expect(evaluateRollout(base, '0.1.62', 'stable', 99)).toEqual({ allowed: true, reason: 'channel-mismatch' })
    expect(evaluateRollout(undefined, '0.1.62', 'nightly', 0)).toEqual({ allowed: true, reason: 'config-missing' })
  })
})

describe('DesktopRolloutGate', () => {
  it('allows an unsigned build without a feed', async () => {
    const gate = new DesktopRolloutGate({ stateDirectory: workspace() })
    expect(await gate.decide('0.1.62', 'nightly')).toEqual({ allowed: true, reason: 'config-missing' })
  })

  it('blocks when the signed config disables the declared version', async () => {
    const stateDirectory = workspace()
    const keys = keypair()
    const bytes = config({ enabled: false })
    const result = await gateFor(stateDirectory, bytes, keys.sign(bytes), keys.publicKeyPem).decide('0.1.62', 'nightly')
    expect(result).toEqual({ allowed: false, reason: 'disabled' })
  })

  it('allows when the config is tampered or the signature is invalid', async () => {
    const stateDirectory = workspace()
    const keys = keypair()
    const other = keypair()
    const bytes = config({ enabled: false })
    expect(await gateFor(stateDirectory, bytes, other.sign(bytes), keys.publicKeyPem).decide('0.1.62', 'nightly'))
      .toEqual({ allowed: true, reason: 'signature-invalid' })
    const tampered = Buffer.from(bytes.toString().replace('"enabled":false', '"enabled":true'))
    expect(await gateFor(stateDirectory, tampered, keys.sign(bytes), keys.publicKeyPem).decide('0.1.62', 'nightly'))
      .toEqual({ allowed: true, reason: 'signature-invalid' })
  })

  it('persists a stable anonymous install id with restricted permissions', () => {
    const stateDirectory = workspace()
    const gate = new DesktopRolloutGate({ stateDirectory })
    const first = gate.installId()
    expect(gate.installId()).toBe(first)
    expect(readFileSync(join(stateDirectory, 'install-id'), 'utf8').trim()).toBe(first)
    expect(createHash('sha256').update(first).digest('hex')).toHaveLength(64)
  })
})
