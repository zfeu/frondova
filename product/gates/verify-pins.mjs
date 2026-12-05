#!/usr/bin/env node
/**
 * 门禁八：供应链与产品层钉死校验。
 *
 * `pins.json` 逐条声明「必须保持的值」：JSON 文件按键路径读取后与 expect
 * 严格比较，YAML 等文本文件按行级正则匹配。上游同步的自动合并会静默把
 * 已升级的依赖覆盖回旧版（0.1.14 实战：undici 8.12.2 被 merge 回 8.10.2），
 * 这类回退不产生冲突、测试也不一定立刻失败——本门禁把它变成确定性失败。
 * 同时校验 Dependabot 版本更新保持关闭（open-pull-requests-limit: 0）。
 *
 * 用法：node product/gates/verify-pins.mjs
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const manifest = JSON.parse(readFileSync(join(GATE_DIR, 'pins.json'), 'utf8'))

/**
 * 逐层读取 JSON 键路径。
 * @param value - 当前层值。
 * @param path - 剩余键路径。
 * @returns 命中的值，缺失时为 undefined。
 */
function walk(value, path) {
  let current = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

const failures = []
for (const pin of manifest.pins) {
  const file = join(REPO_ROOT, pin.file)
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch (error) {
    failures.push(`${pin.file}: 不可读（${error instanceof Error ? error.message : String(error)}）——${pin.reason}`)
    continue
  }
  if (Array.isArray(pin.path)) {
    let parsed
    try {
      parsed = JSON.parse(content)
    } catch (error) {
      failures.push(`${pin.file}: JSON 解析失败（${error instanceof Error ? error.message : String(error)}）——${pin.reason}`)
      continue
    }
    const actual = walk(parsed, pin.path)
    if (String(actual) !== pin.expect) {
      failures.push(`${pin.file} ${pin.path.join('.')}: 期望 ${pin.expect}，实际 ${String(actual)}——${pin.reason}`)
    }
    continue
  }
  if (typeof pin.pattern === 'string') {
    if (!new RegExp(pin.pattern, 'm').test(content)) {
      failures.push(`${pin.file}: 未匹配 ${pin.pattern}——${pin.reason}`)
    }
    continue
  }
  failures.push(`${pin.file}: 条目既无 path 也无 pattern`)
}

// Dependabot 版本更新必须保持关闭：空 updates 列表在 GitHub 上无效（2026-11-26
// 实测仍开 PR），唯一可靠的写法是每个生态 open-pull-requests-limit: 0。
const dependabotPath = join(REPO_ROOT, '.github', 'dependabot.yml')
try {
  const dependabot = readFileSync(dependabotPath, 'utf8')
  if (/^\s*updates:\s*\[\s*\]\s*$/mu.test(dependabot)) {
    failures.push('.github/dependabot.yml: updates: [] 不会关闭 Dependabot（改用 open-pull-requests-limit: 0）')
  }
  const zeroLimits = [...dependabot.matchAll(/^\s*open-pull-requests-limit:\s*0\s*$/gmu)].length
  if (zeroLimits < 3) {
    failures.push(`.github/dependabot.yml: 至少 npm/uv/github-actions 三个生态需要 open-pull-requests-limit: 0（实际 ${String(zeroLimits)} 个）`)
  }
} catch (error) {
  failures.push(`.github/dependabot.yml: 不可读（${error instanceof Error ? error.message : String(error)}）`)
}

if (failures.length > 0) {
  console.error(`verify-pins: ${String(failures.length)} 条钉死失守`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log(`verify-pins: 通过（${String(manifest.pins.length)} 条钉死全部在位）`)
