/**
 * 西语「运行中」文案回归守卫。
 *
 * 上游把 `running` 译成了西班牙语里表示「正在跑动」的 `corriendo`，在进程/任务
 * 语境下应是 `en ejecución`。这条修正登记在 allowlist 的 defect 类里；上游同步
 * 若覆盖这些 locale 文件，文案会静默回退，而普通断言不会发现。本测试直接扫描
 * 源码，回退即红。
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const CLIENT_ROOT = fileURLToPath(new URL('../../../packages/client/', import.meta.url))

/** 递归收集 client 插件里的 locale 源文件。 */
function localeFiles(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'lib') continue
      found.push(...localeFiles(path))
      continue
    }
    if (/^locale(s)?\.tsx?$/u.test(entry.name)) found.push(path)
  }
  return found
}

describe('Spanish running copy', () => {
  it('uses "en ejecución" instead of the motion verb "corriendo"', () => {
    const files = localeFiles(CLIENT_ROOT)
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.filter(path => statSync(path).isFile() && /corriendo/u.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('keeps at least one Spanish running string so the scan cannot pass vacuously', () => {
    const files = localeFiles(CLIENT_ROOT)
    const hits = files.filter(path => /en ejecución/u.test(readFileSync(path, 'utf8')))
    expect(hits.length).toBeGreaterThan(0)
  })
})

/**
 * verify-product 的 asar 读取必须覆盖解包条目。
 *
 * Windows 上 asarUnpack 会把 PE 与 LibreOffice 整目录移出归档；若门禁跳过没有
 * offset 的条目，上游只要把一个 UI 包解包，品牌文案就整体离开扫描面。2026-12-08
 * 审查实测：含 `DeepSeek Harness` 的解包产物被报告“扫描 0 个文件、通过”。
 */
describe('verify-product asar coverage', () => {
  const gate = fileURLToPath(new URL('../../gates/verify-product.mjs', import.meta.url))
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

  /** 调用门禁并返回退出码与输出。 */
  function runGate(artifact: string): { status: number; output: string } {
    const result = spawnSync(process.execPath, [gate, artifact], { encoding: 'utf8' })
    return { status: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
  }

  it('scans an unpacked UI bundle instead of skipping it', async () => {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const asar = require(require.resolve('@electron/asar', { paths: [repoRoot] })) as {
      createPackageWithOptions: (source: string, target: string, options: { unpack: string }) => Promise<void>
    }
    const root = mkdtempSync(join(tmpdir(), 'vp-unpacked-'))
    try {
      const lib = join(root, 'app/dsh/node_modules/@deepseek-ai/dsh-client-ui-foo/lib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(join(lib, 'client.js'), 'export const t = "DeepSeek Harness"\n')
      mkdirSync(join(root, 'artifact/resources'), { recursive: true })
      const archive = join(root, 'artifact/resources/app.asar')
      await asar.createPackageWithOptions(join(root, 'app'), archive, { unpack: '**/*.js' })
      const result = runGate(join(root, 'artifact'))
      expect(result.status).toBe(1)
      expect(result.output).toContain('dsh-client-ui-foo/lib/client.js')
      expect(result.output).toContain('登记册未收录')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
