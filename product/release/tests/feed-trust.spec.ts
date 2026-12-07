import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyReleaseFeed } from '../feed-trust.mjs'

function keypair(): { publicKey: string; sign: (bytes: Buffer) => string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: bytes => sign(null, bytes, privateKey).toString('base64'),
  }
}

describe('verifyReleaseFeed', () => {
  const feed = Buffer.from('version: 0.1.86\npath: Frondova-0.1.86-win-x64.exe\n', 'utf8')

  it('accepts only bytes signed by the release key', () => {
    const keys = keypair()
    expect(verifyReleaseFeed(feed, keys.sign(feed), keys.publicKey)).toBe(true)
    expect(verifyReleaseFeed(Buffer.from(`${feed.toString('utf8')}releaseDate: '2026-12-06'\n`, 'utf8'), keys.sign(feed), keys.publicKey)).toBe(false)
    expect(verifyReleaseFeed(feed, undefined, keys.publicKey)).toBe(false)
    expect(verifyReleaseFeed(feed, '', keys.publicKey)).toBe(false)
    expect(verifyReleaseFeed(feed, 'not-base64', keys.publicKey)).toBe(false)
  })

  it('rejects a signature from a different key', () => {
    const keys = keypair()
    const other = keypair()
    expect(verifyReleaseFeed(feed, other.sign(feed), keys.publicKey)).toBe(false)
  })
})
