/** 发布 feed 的 Ed25519 分离签名校验。 */
export function verifyReleaseFeed(
  feedBytes: Buffer | Uint8Array,
  signatureBase64: string | undefined,
  publicKey: string | import('node:crypto').KeyObject,
): boolean
