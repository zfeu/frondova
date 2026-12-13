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

  it('does not scan the unpacked disk copy a second time', async () => {
    // app.asar.unpacked 是归档内条目的磁盘副本；再扫一遍会让同一处文案报两次，
    // 且磁盘路径与任何豁免前缀都不匹配，真实产物会因此误报失败。
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const asar = require(require.resolve('@electron/asar', { paths: [repoRoot] })) as {
      createPackageWithOptions: (source: string, target: string, options: { unpack: string }) => Promise<void>
    }
    const root = mkdtempSync(join(tmpdir(), 'vp-unpacked-dup-'))
    try {
      const dir = join(root, 'app/dsh')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'help.js'), 'export const t = "DeepSeek Harness"\n')
      mkdirSync(join(root, 'artifact/resources'), { recursive: true })
      await asar.createPackageWithOptions(join(root, 'app'), join(root, 'artifact/resources/app.asar'), { unpack: '**/*.js' })
      const result = runGate(join(root, 'artifact'))
      expect(result.status).toBe(1)
      expect(result.output.match(/DeepSeek Harness/gu) ?? []).toHaveLength(1)
      expect(result.output).not.toContain('app.asar.unpacked')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/**
 * verify-product 的注释豁免必须只豁免「纯注释」。
 *
 * 压缩 bundle 常把许可注释和代码写在同一行；整行跳过会把同一行的真实品牌文案
 * 一起藏起来（2026-12-08 实测：`/*! (c) upstream *\/var x="DeepSeek Harness"` 被
 * 报告「通过」）。这里钉住三个方向：行内注释后的代码要扫、纯注释行不扫、
 * 跨行块注释不误报。
 */
describe('verify-product comment handling', () => {
  const gate = fileURLToPath(new URL('../../gates/verify-product.mjs', import.meta.url))
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

  /** 打包一个 UI bundle 并返回门禁退出码与输出。 */
  async function scan(body: string): Promise<{ status: number; output: string }> {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const asar = require(require.resolve('@electron/asar', { paths: [repoRoot] })) as {
      createPackage: (source: string, target: string) => Promise<void>
    }
    const root = mkdtempSync(join(tmpdir(), 'vp-comment-'))
    try {
      const lib = join(root, 'app/dsh/node_modules/@deepseek-ai/dsh-client-ui-foo/lib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(join(lib, 'client.js'), body)
      mkdirSync(join(root, 'artifact/resources'), { recursive: true })
      await asar.createPackage(join(root, 'app'), join(root, 'artifact/resources/app.asar'))
      const result = spawnSync(process.execPath, [gate, join(root, 'artifact')], { encoding: 'utf8' })
      return { status: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('scans code that follows an inline license comment', async () => {
    const result = await scan('/*! (c) upstream */var x="DeepSeek Harness";\n')
    expect(result.status).toBe(1)
    expect(result.output).toContain('登记册未收录')
  })

  it('still skips pure comments, including multi-line block comments', async () => {
    expect((await scan('/* DeepSeek Harness is upstream */\n')).status).toBe(0)
    expect((await scan('// DeepSeek Harness\n')).status).toBe(0)
    expect((await scan('/*\n * DeepSeek Harness\n */\n')).status).toBe(0)
  })

  it('parses the asar header by its declared JSON length, not brace matching', async () => {
    // 回归：旧实现用 indexOf('{')/lastIndexOf('}') 在 [12, 8+headerSize) 区间猜 JSON 边界。
    // 头部 JSON 之后若出现 '}'（对齐填充/后续字段），猜出的区间越过真实 JSON 末尾，
    // JSON.parse 报错并把整段（rc.1 产物上兆字节）头部倾倒到 stderr，撑爆 CI 侧
    // spawnSync 缓冲（ENOBUFS）。asar 的权威布局是 u32@12 = JSON 字节数、JSON 精确位于
    // [16, 16+jsonLength)。这里手工构造一个 JSON 之后带尾随 '}' 的合法归档：
    // 按长度解析能正确扫描，靠大括号猜边界则会把尾随 '}' 纳入而解析失败。
    const root = mkdtempSync(join(tmpdir(), 'vp-header-'))
    try {
      const body = 'export const t = "DeepSeek Harness"\n'
      const header = { files: { dsh: { files: { 'node_modules': { files: { '@deepseek-ai': { files: {
        'dsh-client-ui-foo': { files: { lib: { files: { 'client.js': { size: Buffer.byteLength(body), offset: '0' } } } } },
      } } } } } } } }
      const json = Buffer.from(JSON.stringify(header), 'utf8')
      const aligned = json.length + ((4 - (json.length % 4)) % 4)
      const headerLength = 8 + aligned + 1 // 8 字节内层头 + 对齐 JSON + 1 字节尾随 '}'
      const archive = Buffer.alloc(8 + headerLength + Buffer.byteLength(body))
      archive.writeUInt32LE(4, 0) // 外层 size pickle：payload 长度
      archive.writeUInt32LE(headerLength, 4) // 外层 payload：headerBuf 长度
      archive.writeUInt32LE(headerLength - 4, 8) // 内层 pickle payload 长度
      archive.writeUInt32LE(json.length, 12) // JSON 字节数（权威字段）
      json.copy(archive, 16)
      archive.write('}', 8 + headerLength - 1) // 尾随 '}'：旧的大括号猜测会误纳
      archive.write(body, 8 + headerLength)
      mkdirSync(join(root, 'artifact/resources'), { recursive: true })
      writeFileSync(join(root, 'artifact/resources/app.asar'), archive)
      const result = spawnSync(process.execPath, [gate, join(root, 'artifact')], { encoding: 'utf8' })
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
      expect(result.status).toBe(1)
      expect(output).toContain('dsh-client-ui-foo/lib/client.js')
      expect(output).toContain('登记册未收录')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
