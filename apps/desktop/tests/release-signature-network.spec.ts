import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifyReleaseSignature } from '../src/updates/release-signature.ts'

// End-to-end over real HTTP: sign a feed with a real Ed25519 key, serve it from a
// loopback server, fetch it back, and verify — plus the tampered-feed rejection.
// This exercises the actual network bytes, not an in-memory buffer.

const installer = Buffer.from('FRONDOVA-FAKE-INSTALLER-BYTES 0.1.50')
const installerSha512 = createHash('sha512').update(installer).digest('base64')

function feedText(version: string): string {
  return [
    `version: ${version}`,
    'files:',
    '  - url: Frondova-fake-win-x64.exe',
    `    sha512: ${installerSha512}`,
    `    size: ${installer.length}`,
    'path: Frondova-fake-win-x64.exe',
    `sha512: ${installerSha512}`,
    "releaseDate: '2026-11-28T00:00:00.000Z'",
    '',
  ].join('\n')
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

let server: Server
let baseUrl: string
// Signed once over the genuine bytes; the `.sig` endpoint always returns this signature,
// so tampering only the served feed must fail verification.
let signedSignature: string
let servedFeed: Buffer

beforeAll(async () => {
  servedFeed = Buffer.from(feedText('0.1.50'), 'utf8')
  signedSignature = sign(null, servedFeed, privateKey).toString('base64')
  server = createServer((request, response) => {
    const url = request.url ?? ''
    if (url.endsWith('nightly.yml.sig')) { response.writeHead(200); response.end(`${signedSignature}\n`); return }
    if (url.endsWith('nightly.yml')) { response.writeHead(200); response.end(servedFeed); return }
    if (url.endsWith('.exe')) { response.writeHead(200); response.end(installer); return }
    response.writeHead(404); response.end()
  })
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => { resolveListen() }))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(async () => { await new Promise<void>(resolveClose => server.close(() => { resolveClose() })) })

async function get(path: string): Promise<Buffer> {
  const response = await fetch(`${baseUrl}${path}`)
  expect(response.status).toBe(200)
  return Buffer.from(await response.arrayBuffer())
}

describe('release signature over a real HTTP feed', () => {
  it('accepts the served feed and confirms the installer matches the signed sha512', async () => {
    const feed = await get('nightly.yml')
    const signature = (await get('nightly.yml.sig')).toString('utf8').trim()
    expect(verifyReleaseSignature(feed, signature, publicKeyPem)).toBe(true)
    const exe = await get('Frondova-fake-win-x64.exe')
    expect(createHash('sha512').update(exe).digest('base64')).toBe(installerSha512)
    expect(feed.toString('utf8')).toContain(`sha512: ${installerSha512}`)
  })

  it('rejects a tampered served feed while the signature is unchanged', async () => {
    const genuine = servedFeed
    servedFeed = Buffer.from(feedText('0.9.99'), 'utf8') // different bytes; same version->signature mismatch
    try {
      const feed = await get('nightly.yml')
      const signature = (await get('nightly.yml.sig')).toString('utf8').trim()
      expect(verifyReleaseSignature(feed, signature, publicKeyPem)).toBe(false)
    } finally {
      servedFeed = genuine
    }
  })
})
