/**
 * 原生二进制与调试符号门禁守卫。
 *
 * 2026-12-21 审计实测：CUA animator 的 .NET 可执行文件把 `%LOCALAPPDATA%\DeepSeekHarness`
 * 以 UTF-16LE 字符串编进 PE，文本扫描完全看不到；PDB 与本机路径也会随 asarUnpack 交付。
 * 这里钉住 verify-product 的字节检索（UTF-16LE / ASCII 两个方向）与 verify-artifact-clean
 * 的 .pdb 拒绝规则。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const verifyProduct = fileURLToPath(new URL('../../gates/verify-product.mjs', import.meta.url))
const artifactClean = fileURLToPath(new URL('../../gates/verify-artifact-clean.mjs', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

function runGate(script: string, artifact: string): { status: number; output: string } {
  const result = spawnSync(process.execPath, [script, artifact], { encoding: 'utf8' })
  return { status: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

describe('verify-product native binary scan', () => {
  it('flags a UTF-16LE product identity compiled into a native executable', () => {
    const root = mkdtempSync(join(tmpdir(), 'vp-native-'))
    try {
      const dir = join(root, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-cua-animations')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'dsh-cua-animator.exe'), Buffer.from('MZ\0DeepSeekHarness\0rest', 'utf16le'))
      const result = runGate(verifyProduct, root)
      expect(result.status).toBe(1)
      expect(result.output).toContain('dsh-cua-animator.exe')
      expect(result.output).toContain('registry-identity')
      expect(result.output).toContain('登记册未收录')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('flags an ASCII brand token inside a native module', () => {
    const root = mkdtempSync(join(tmpdir(), 'vp-native-ascii-'))
    try {
      const dir = join(root, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'example')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'helper.node'), 'binary\0deepseek-harness-desktop\0end')
      const result = runGate(verifyProduct, root)
      expect(result.status).toBe(1)
      expect(result.output).toContain('artifact-prefix')
      expect(result.output).toContain('helper.node')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('passes a native binary carrying only product strings', () => {
    const root = mkdtempSync(join(tmpdir(), 'vp-native-clean-'))
    try {
      const dir = join(root, 'resources', 'app.asar.unpacked', 'dsh')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'helper.exe'), Buffer.from('MZ\0Frondova\0', 'utf16le'))
      const result = runGate(verifyProduct, root)
      expect(result.status).toBe(0)
      expect(result.output).toContain('原生二进制')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('verify-artifact-clean debug symbols', () => {
  it('rejects a PDB symbol file inside app.asar', async () => {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const asar = require(require.resolve('@electron/asar', { paths: [repoRoot] })) as {
      createPackage: (source: string, target: string) => Promise<void>
    }
    const root = mkdtempSync(join(tmpdir(), 'vac-pdb-'))
    try {
      const dir = join(root, 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-cua-animations', 'native', 'bin', 'win32-x64')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'dsh-cua-animator.pdb'), 'symbols')
      mkdirSync(join(root, 'artifact', 'resources'), { recursive: true })
      await asar.createPackage(join(root, 'app'), join(root, 'artifact', 'resources', 'app.asar'))
      const result = runGate(artifactClean, join(root, 'artifact'))
      expect(result.status).toBe(1)
      expect(result.output).toContain('调试符号')
      expect(result.output).toContain('dsh-cua-animator.pdb')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
