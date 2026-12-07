/**
 * 西语「运行中」文案回归守卫。
 *
 * 上游把 `running` 译成了西班牙语里表示「正在跑动」的 `corriendo`，在进程/任务
 * 语境下应是 `en ejecución`。这条修正登记在 allowlist 的 defect 类里；上游同步
 * 若覆盖这些 locale 文件，文案会静默回退，而普通断言不会发现。本测试直接扫描
 * 源码，回退即红。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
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
