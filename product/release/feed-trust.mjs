/**
 * 发布 feed 的信任门：stable 提升只能使用已由发布公钥认证的 feed 字节。
 *
 * 这里的签名对象是 feed 的原始字节；任何缺失、空值、格式错误或篡改都返回
 * false，调用方必须 fail-closed，不能把未认证的远端回读字节重新签成 stable。
 */

import { verifyBytes } from './release-signature.mjs'

/**
 * 校验一份 feed 与其分离签名。
 * @param {Buffer | Uint8Array} feedBytes feed 原始字节。
 * @param {string | undefined} signatureBase64 `.sig` 文本。
 * @param {string | import('node:crypto').KeyObject} publicKey 发布公钥。
 * @returns {boolean} 是否由该公钥认证。
 */
export function verifyReleaseFeed(feedBytes, signatureBase64, publicKey) {
  if (typeof signatureBase64 !== 'string' || signatureBase64.trim() === '') return false
  return verifyBytes(feedBytes, signatureBase64.trim(), publicKey)
}
