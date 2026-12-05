#!/usr/bin/env node
/**
 * Electron 安全配置门禁：桌面主进程源码里不得出现显式不安全的 webPreferences
 * 开关。防止未来改动把「隔离/沙箱/同源」关掉而无人察觉。
 *
 * 判据（命中即红）：nodeIntegration: true / contextIsolation: false /
 * sandbox: false / webSecurity: false / allowRunningInsecureContent: true /
 * enableRemoteModule: true / nodeIntegrationInWorker: true /
 * nodeIntegrationInSubFrames: true。
 *
 * 用法：node product/gates/verify-electron-config.mjs
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FORBIDDEN = [
  /\bnodeIntegration\s*:\s*true\b/u,
  /\bcontextIsolation\s*:\s*false\b/u,
  /\bsandbox\s*:\s*false\b/u,
  /\bwebSecurity\s*:\s*false\b/u,
  /\ballowRunningInsecureContent\s*:\s*true\b/u,
  /\benableRemoteModule\s*:\s*true\b/u,
  /\bnodeIntegrationInWorker\s*:\s*true\b/u,
  /\bnodeIntegrationInSubFrames\s*:\s*true\b/u,
]

const files = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '-z', 'apps/desktop/src'], { encoding: 'utf8', maxBuffer: 33554432 }).split('\0').filter(Boolean)
const hits = []
for (const file of files) {
  if (!/\.(?:ts|mjs|js)$/u.test(file)) continue
  const content = readFileSync(join(REPO_ROOT, file), 'utf8')
  const lines = content.split('\n')
  lines.forEach((line, index) => {
    // 跳过纯注释行（// 或 * 开头），避免把文档/说明里的反面示例判红。
    if (/^\s*(?:\/\/|\*)/u.test(line)) return
    for (const pattern of FORBIDDEN) {
      if (pattern.test(line)) hits.push(`${file}:${String(index + 1)} ${line.trim().slice(0, 90)}`)
    }
  })
}

if (hits.length > 0) {
  console.error(`verify-electron-config: ${hits.length} 处不安全的 Electron webPreferences 开关，拒绝：`)
  for (const hit of hits.slice(0, 40)) console.error(`  ${hit}`)
  process.exit(1)
}
console.log(`verify-electron-config: 通过（${files.length} 个桌面源码文件，无显式不安全 webPreferences）`)
