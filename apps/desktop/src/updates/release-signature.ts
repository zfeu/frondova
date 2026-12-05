/** Publisher-key signature checks for the update feed and the installer it references. */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'

/**
 * Read the release public key embedded in the packaged manifest at build time.
 * @param manifest - Parsed `package.json` of the packaged application.
 * @returns PEM public key, or undefined when this build embedded none (unsigned).
 */
export function readReleasePublicKey(manifest: unknown): string | undefined {
  if (typeof manifest !== 'object' || manifest === null || !('dshReleasePublicKey' in manifest)) return undefined
  const value = (manifest as { dshReleasePublicKey?: unknown }).dshReleasePublicKey
  return typeof value === 'string' && value.includes('-----BEGIN') ? value : undefined
}

/**
 * Verify a detached Ed25519 signature (base64) over the exact published bytes.
 *
 * Payload and signature come from the network, so a decode or key error is a rejection,
 * never a thrown exception: callers treat any non-true result as "do not trust".
 * @param payload - Bytes exactly as published (the feed or its referenced installer).
 * @param signatureBase64 - Detached signature in base64.
 * @param publicKeyPem - Embedded publisher public key (PEM).
 * @returns true only for a valid signature from the matching key.
 */
export function verifyReleaseSignature(payload: Uint8Array, signatureBase64: string, publicKeyPem: string): boolean {
  try {
    return cryptoVerify(null, Buffer.from(payload), createPublicKey(publicKeyPem), Buffer.from(signatureBase64, 'base64'))
  } catch {
    return false
  }
}
