/**
 * corepack 定位的单一真源：构建 / 打包 / 门禁共用。
 *
 * 为什么：本机 corepack 位于 node 同级的 node_modules（MinGit 式安装的 Node 也常见），
 * 而 GitHub 托管 runner 只有 PATH 上的 corepack shim——写死前者会让脚本在云端直接崩
 * （2026-12-01 云端周检首跑实证：build-product 写死路径 → 根构建失败）。
 *
 * 策略一：本机 corepack.js 直调（node 执行，无需 shell）；
 * 策略二：PATH corepack（托管 runner 由 `corepack enable` 提供；Windows 下是 .cmd 需 shell）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 依次尝试的调用方式。
 * @returns {{ command: string, prefix: string[], shell: boolean }[]} 调用策略列表。
 */
export function corepackStrategies() {
  const legacy = join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'corepack.js')
  return [
    ...(existsSync(legacy) ? [{ command: process.execPath, prefix: [legacy], shell: false }] : []),
    { command: 'corepack', prefix: [], shell: process.platform === 'win32' },
  ]
}

/**
 * 以 packageManager 锁定的 pnpm 运行一次命令。
 * @param args - 传给 pnpm 的参数（不含 "pnpm" 本身）。
 * @param options - spawnSync 选项（cwd/env/stdio/encoding 等；shell 由策略决定）。
 * @returns spawnSync 结果；全部策略都无法启动时返回 { error, status: null }。
 */
export function runPnpm(args, options = {}) {
  let lastError
  for (const strategy of corepackStrategies()) {
    const result = spawnSync(strategy.command, [...strategy.prefix, 'pnpm', ...args], {
      ...options,
      shell: strategy.shell,
    })
    if (result.error === undefined) return result
    lastError = result.error
  }
  return { error: lastError ?? new Error('找不到 corepack/pnpm'), status: null }
}
