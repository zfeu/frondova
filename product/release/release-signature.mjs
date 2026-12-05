#!/usr/bin/env node
/**
 * 发布物签名的核心：用 Ed25519 对发布文件做「分离签名」。
 *
 * 只依赖 Node 内置 `node:crypto`，零三方依赖。私钥由调用方从受保护环境注入，
 * 本模块不生成或持久化生产私钥。签名对象是文件**字节本身**（非规范化文本），
 * 因此「验签通过」等价于「字节与该私钥授权过的完全一致」。
 *
 * 用法（库）：
 *   import { signFile, verifyFile } from './release-signature.mjs'
 *   await signFile('nightly.yml', privateKeyPem)      // 写出 nightly.yml.sig
 *   await verifyFile('nightly.yml', publicKeyPem)     // 读 nightly.yml.sig 校验
 *
 * 签名文件格式：单行 base64（Ed25519 raw 签名，64 字节）。附 `.sig` 后缀。
 */

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const PEM_MARKER = '-----BEGIN'

/**
 * 生成一对 Ed25519 密钥（PKCS#8 私钥 / SPKI 公钥 PEM）。
 * 仅用于运维初始化或测试；生产私钥应由受保护的密钥工具生成并保管。
 * @returns {{ privateKeyPem: string, publicKeyPem: string }} PEM 文本。
 */
export function generateEd25519Keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

/**
 * 把 PEM 文本或 KeyObject 归一为私钥对象。
 * @param {string | import('node:crypto').KeyObject} key PEM 文本（含 BEGIN 标记）或私钥对象。
 * @returns {import('node:crypto').KeyObject} 私钥对象。
 */
function asPrivateKey(key) {
  return typeof key === 'string' && key.includes(PEM_MARKER) ? createPrivateKey(key) : key
}

/**
 * 把 PEM 文本或 KeyObject 归一为公钥对象。
 * @param {string | import('node:crypto').KeyObject} key PEM 文本（含 BEGIN 标记）或公钥对象。
 * @returns {import('node:crypto').KeyObject} 公钥对象。
 */
function asPublicKey(key) {
  return typeof key === 'string' && key.includes(PEM_MARKER) ? createPublicKey(key) : key
}

/**
 * 对一段字节做 Ed25519 分离签名。
 * @param {Buffer | Uint8Array} bytes 待签名字节。
 * @param {string | import('node:crypto').KeyObject} privateKey 私钥。
 * @returns {string} base64 编码的 64 字节签名。
 */
export function signBytes(bytes, privateKey) {
  return cryptoSign(null, Buffer.from(bytes), asPrivateKey(privateKey)).toString('base64')
}

/**
 * 校验一段字节的 Ed25519 分离签名。
 * 任何解码/类型异常一律视为「不通过」，绝不向上抛并伪装成功。
 * @param {Buffer | Uint8Array} bytes 原文。
 * @param {string} signatureBase64 base64 签名。
 * @param {string | import('node:crypto').KeyObject} publicKey 公钥。
 * @returns {boolean} 是否有效。
 */
export function verifyBytes(bytes, signatureBase64, publicKey) {
  try {
    return cryptoVerify(null, Buffer.from(bytes), asPublicKey(publicKey), Buffer.from(signatureBase64, 'base64'))
  } catch {
    return false
  }
}

/** 约定：文件 F 的签名写在同一路径加 `.sig` 后缀。 */
export function fileSignaturePath(path) {
  return `${path}.sig`
}

/**
 * 签名一个磁盘文件，写出 `<path>.sig`（单行 base64）。
 * @param {string} path 待签名文件。
 * @param {string | import('node:crypto').KeyObject} privateKey 私钥。
 * @returns {string} 写出的 .sig 路径。
 */
export function signFile(path, privateKey) {
  const signature = signBytes(readFileSync(path), privateKey)
  const target = fileSignaturePath(path)
  writeFileSync(target, `${signature}\n`, 'utf8')
  return target
}

/**
 * 校验一个磁盘文件与其 `.sig`。签名缺失或任一读取异常返回 false。
 * @param {string} path 原文文件。
 * @param {string | import('node:crypto').KeyObject} publicKey 公钥。
 * @returns {boolean} 是否有效。
 */
export function verifyFile(path, publicKey) {
  try {
    const signature = readFileSync(fileSignaturePath(path), 'utf8').trim()
    return verifyBytes(readFileSync(path), signature, publicKey)
  } catch {
    return false
  }
}
