import { describe, expect, it } from 'vitest'
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { readReleasePublicKey, verifyReleaseSignature } from '../src/updates/release-signature.ts'

function keypair(): { privateKey: KeyObject; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() }
}

describe('release signature verification', () => {
  const feed = Buffer.from('version: 0.1.49\npath: Frondova-0.1.49-win-x64.exe\nsha512: abc==\n')

  it('accepts a signature over the exact packed bytes', () => {
    const { privateKey, publicKeyPem } = keypair()
    const signature = sign(null, feed, privateKey).toString('base64')
    expect(verifyReleaseSignature(feed, signature, publicKeyPem)).toBe(true)
  })

  it('rejects tampered bytes', () => {
    const { privateKey, publicKeyPem } = keypair()
    const signature = sign(null, feed, privateKey).toString('base64')
    const tampered = Buffer.from(feed)
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    expect(verifyReleaseSignature(tampered, signature, publicKeyPem)).toBe(false)
  })

  it('rejects a signature made by a different key', () => {
    const signer = keypair()
    const other = keypair()
    const signature = sign(null, feed, signer.privateKey).toString('base64')
    expect(verifyReleaseSignature(feed, signature, other.publicKeyPem)).toBe(false)
  })

  it('rejects malformed signature or key without throwing', () => {
    const { publicKeyPem } = keypair()
    expect(verifyReleaseSignature(feed, 'not-base64!!', publicKeyPem)).toBe(false)
    expect(verifyReleaseSignature(feed, 'AAAA', 'not-a-key')).toBe(false)
  })

  it('reads only a well-formed embedded public key', () => {
    const { publicKeyPem } = keypair()
    expect(readReleasePublicKey({ dshReleasePublicKey: publicKeyPem })).toBe(publicKeyPem)
    expect(readReleasePublicKey({})).toBeUndefined()
    expect(readReleasePublicKey(null)).toBeUndefined()
    expect(readReleasePublicKey('manifest')).toBeUndefined()
    expect(readReleasePublicKey({ dshReleasePublicKey: 42 })).toBeUndefined()
    expect(readReleasePublicKey({ dshReleasePublicKey: 'no-pem-here' })).toBeUndefined()
  })
})
