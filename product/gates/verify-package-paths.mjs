#!/usr/bin/env node
/**
 * 交付包路径卫生门禁：最终 app.asar（及 unpacked 文本）里不得出现本构建机的
 * 仓库根 / 用户 home 绝对路径。
 *
 * 为什么只 forbid 这两类根：通用盘符路径、/Users/ 与 /home/ 正则会误报——
 * 代码里本就含示例路径（如盘符加反斜杠的样本）、文档/提示里的 `/home/`；
 * 0.1.52 实测干净包里这些都存在。而「当前仓库根」与「当前用户 home」不会出现在
 * 干净产物里，命中即真实泄露（0.1.52 交付包里出现的构建机仓库根绝对路径正是这类）。
 *
 * 用法：node product/gates/verify-package-paths.mjs [win-unpacked 产物目录]
 * 省略参数时用 product-policy 默认目标；产物不存在时跳过（源码面运行）。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const artifact = process.argv[2] !== undefined && process.argv[2] !== ''
  ? resolve(process.argv[2])
  : resolve(REPO_ROOT, 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts', 'win-unpacked')
const asar = join(artifact, 'resources', 'app.asar')
const unpacked = join(artifact, 'resources', 'app.asar.unpacked')

if (!existsSync(asar)) {
  console.log(`verify-package-paths: 跳过（无产物：${asar}）`)
  process.exit(0)
}

// 禁止出现的构建机绝对路径：仓库根 + 用户 home（三形态），外加包管理器 store 与
// CI runner 的强信号形态（2026-11-30 补：pnpm 内容仓库/离线安装本身不写路径，
// 但构建工具若把 store 或 runner 目录序列化进产物，同样属于构建机信息泄露。
// 2026-12-01 修：store 只按**路径形态**匹配——上游产品文案里存在合法的裸目录名
// `.pnpm-store`（文件排除默认列表与 README），裸子串匹配会误报发布产物）。
const roots = [REPO_ROOT, homedir()].filter(root => typeof root === 'string' && root.length > 4)
const variants = new Set()
for (const root of roots) {
  for (const v of [root, root.replaceAll('\\', '/'), root.replaceAll('\\', '\\\\')]) {
    if (v.length > 4) variants.add(v)
  }
}
for (const needle of ['.pnpm-store\\', '.pnpm-store/', ':\\.pnpm-store', ':/.pnpm-store', 'pnpm/store', 'AppData\\Local\\pnpm', 'AppData/Local/pnpm', 'runneradmin', '/home/runner/']) {
  variants.add(needle)
}

const found = []
function scan(label, buf) {
  for (const variant of variants) {
    const needle = Buffer.from(variant, 'utf8')
    let index = 0, count = 0
    while ((index = buf.indexOf(needle, index)) !== -1) { count += 1; index += needle.length }
    if (count > 0) found.push(`${label}: ${JSON.stringify(variant)} ×${count}`)
  }
}

scan('app.asar', readFileSync(asar))
if (existsSync(unpacked)) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { walk(path); continue }
      let stat
      try { stat = statSync(path) } catch { continue }
      if (stat.size > 16 * 1024 * 1024) continue
      let data
      try { data = readFileSync(path) } catch { continue }
      if (data.includes(0)) continue
      scan('unpacked' + path.slice(artifact.length), data)
    }
  }
  walk(unpacked)
}

if (found.length > 0) {
  console.error('verify-package-paths: 交付包含本构建机绝对路径，拒绝：')
  for (const hit of found) console.error(`  ${hit}`)
  process.exit(1)
}
console.log('verify-package-paths: 通过（app.asar / unpacked 无构建机仓库根或 home 绝对路径）')
