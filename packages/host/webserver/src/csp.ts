/**
 * Content-Security-Policy for the product's main document.
 *
 * This module is imported by product plugins and by the Desktop shell through
 * the package's own compiled entry points only. It is intentionally NOT
 * exported from the plugin entry (`index.ts`): the Loader loads that entry, and
 * the package-surface rule allows a plugin entry to export only what the Loader
 * consumes. Shipping a `.ts` file under `node_modules` also breaks the packaged
 * runtime (Node refuses type stripping inside node_modules), so the values here
 * reach consumers as compiled `lib/` output.
 */

import { randomBytes } from 'node:crypto'

/**
 * Generate one unguessable nonce for one index response.
 * @returns base64 nonce with 128 bits of randomness.
 */
export function createCspNonce(): string {
  return randomBytes(16).toString('base64')
}

/**
 * Build the CSP header value for one index response.
 * @param nonce - the nonce carried by every inline boot script of that response.
 * @returns the Content-Security-Policy header value.
 */
export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-eval' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' dsh-app: ws: wss: blob: data:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data: about:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}
