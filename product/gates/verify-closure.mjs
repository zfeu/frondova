#!/usr/bin/env node
/**
 * 门禁十二：产品层闭包。
 *
 * 上游的 verify-product-use / verify-runtime-closure 只扫 `packages/*\/*` 与
 * `vendor/*`，**看不到 `product/*`**——我们的自有包对它们是不可见的。产品层闭包
 * 因此只能靠本门禁，否则新增自有包时漏挂载、漏声明、漏产物都不会有人发现。
 *
 * 检查项：
 *   1. `product/<name>/package.json` 必须是合法 JSON，name 必须带 `@frondova/` 前缀；
 *   2. 声明 `dsh.bundle.patch` 的包，patch 文件必须存在且非空；
 *   3. 每个 bundle 包必须被桌面 profile 列出（apps/desktop/src/project-manager.ts）；
 *   4. 产品包版本必须与 `product/version.json` 的产品版本一致；
 *   5. `product/` 下不得出现 `dist`、`*.log` 等残留；
 *   6. `--require-artifacts` 时的构建产物检查（默认跳过，因为快速门禁跑在构建前）：
 *      - 声明 `dsh.client` 的包必须产出 `lib/client.js` 且为模块加载器闭包格式；
 *      - `exports` 目标文件必须存在。
 *   7. 组合层接管行仍然有效：`system-prompt` 行由产品组合层用上游公开配置项接管
 *      会话身份开场白（includeHarnessIdentity/personaPrefix）。上游改名删行或本层
 *      漏配都会让品牌开场白静默消失——上游对未命中的 patch 只打印 stderr 警告。
 *
 * 为什么分档：`lib/` 是 gitignored 构建产物，CI 的快速门禁在 `pnpm install` 后
 * 直接跑、没有构建，此时要求产物存在必然误报。需要产物时显式加 `--require-artifacts`
 * （run-all 与发布链使用）。
 *
 * 用法：node product/gates/verify-closure.mjs [--require-artifacts]
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')
const PRODUCT_DIR = join(REPO_ROOT, 'product')
const version = JSON.parse(readFileSync(join(PRODUCT_DIR, 'version.json'), 'utf8'))
const projectManager = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'src', 'project-manager.ts'), 'utf8')

const failures = []
const notes = []
/** 构建产物检查默认关闭：快速门禁跑在构建之前，lib/ 尚未生成。 */
const requireArtifacts = process.argv.includes('--require-artifacts')

/** 允许出现在 product/ 下的非包目录。 */
const NON_PACKAGE_DIRS = new Set([
  'branding', 'ci', 'composition', 'docs', 'gates', 'notes', 'release',
])

/**
 * 判断一个导出目标是否是文件（支持通配前缀）。
 * @param packageDir - 包目录绝对路径。
 * @param target - exports 里的目标路径。
 * @returns 是否存在。
 */
function exportTargetExists(packageDir, target) {
  if (!target.startsWith('./')) return true // 非本地目标不校验
  const absolute = join(packageDir, target)
  if (!target.includes('*')) return existsSync(absolute)
  // 通配目标：检查其前缀目录里至少有一个文件。
  const prefix = absolute.slice(0, absolute.indexOf('*'))
  const directory = dirname(prefix)
  return existsSync(directory) && readdirSync(directory).length > 0
}

/**
 * 收集 exports 里的全部目标字符串。
 * @param exports - package.json 的 exports 字段。
 * @returns 目标路径列表。
 */
function exportTargets(exports) {
  const targets = []
  const walk = value => {
    if (typeof value === 'string') { targets.push(value); return }
    if (value === null || typeof value !== 'object') return
    for (const nested of Object.values(value)) walk(nested)
  }
  walk(exports)
  return targets
}

const bundles = []
for (const entry of readdirSync(PRODUCT_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const manifestPath = join(PRODUCT_DIR, entry.name, 'package.json')
  if (!existsSync(manifestPath)) {
    if (!NON_PACKAGE_DIRS.has(entry.name)) {
      notes.push(`product/${entry.name}/ 不是包（无 package.json），已按非包目录跳过`)
    }
    continue
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    failures.push(`product/${entry.name}/package.json 无法解析：${error instanceof Error ? error.message : String(error)}`)
    continue
  }

  const label = `product/${entry.name}`
  if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@frondova/')) {
    failures.push(`${label}: name 必须是 @frondova/* 作用域（实际 ${String(manifest.name)}）`)
  }
  if (manifest.version !== version.version) {
    failures.push(`${label}: version ${String(manifest.version)} 与产品版本 ${version.version} 不一致（跑 version.mjs --check 复核）`)
  }

  // 1. bundle patch
  const patches = manifest.dsh?.bundle?.patch
  if (patches !== undefined) {
    const list = Array.isArray(patches) ? patches : [patches]
    if (list.length === 0) failures.push(`${label}: dsh.bundle.patch 为空数组`)
    for (const patch of list) {
      const path = join(PRODUCT_DIR, entry.name, patch)
      if (!existsSync(path)) failures.push(`${label}: bundle patch 缺失 ${patch}`)
      else if (statSync(path).size === 0) failures.push(`${label}: bundle patch 为空 ${patch}`)
    }
    bundles.push({ dir: entry.name, name: manifest.name })
  }

  // 2. client half（仅 --require-artifacts）
  if (requireArtifacts && manifest.dsh?.client !== undefined) {
    if (typeof manifest.dsh.client.platform !== 'string') failures.push(`${label}: dsh.client.platform 缺失`)
    const clientArtifact = join(PRODUCT_DIR, entry.name, 'lib', 'client.js')
    if (!existsSync(clientArtifact)) failures.push(`${label}: 缺少浏览器半边 lib/client.js（先构建 product 包）`)
    else if (!readFileSync(clientArtifact, 'utf8').includes('window.__ModuleLoader__.load(')) {
      failures.push(`${label}: lib/client.js 不是模块加载器闭包工厂格式`)
    }
  } else if (manifest.dsh?.client !== undefined && typeof manifest.dsh.client.platform !== 'string') {
    failures.push(`${label}: dsh.client.platform 缺失`)
  }

  // 3. exports 目标存在（仅 --require-artifacts：目标都是 lib/ 构建产物）
  if (requireArtifacts) {
    const packageDir = join(PRODUCT_DIR, entry.name)
    for (const target of exportTargets(manifest.exports)) {
      if (!exportTargetExists(packageDir, target)) failures.push(`${label}: exports 目标不存在 ${target}`)
    }
  }
}

// 4. 每个 bundle 必须被桌面 profile 挂载
for (const bundle of bundles) {
  if (!projectManager.includes(`'${bundle.name}'`)) {
    failures.push(`product/${bundle.dir}: bundle ${bundle.name} 未被桌面 profile 挂载（apps/desktop/src/project-manager.ts）`)
  }
}

// 5. product/ 下不得有残留（node_modules 是 pnpm workspace 的正常链接目录，不算残留）
const RESIDUE = /^(?:dist|\.cache)$|\.(?:log|tmp|bak|orig)$/iu
for (const entry of readdirSync(PRODUCT_DIR, { withFileTypes: true })) {
  if (RESIDUE.test(entry.name)) failures.push(`product/ 残留：${entry.name}`)
  if (!entry.isDirectory()) continue
  for (const nested of readdirSync(join(PRODUCT_DIR, entry.name), { withFileTypes: true })) {
    if (RESIDUE.test(nested.name)) failures.push(`product/${entry.name}/ 残留：${nested.name}`)
  }
}

// 7. 组合层接管行：system-prompt 的身份开场白由配置接管（上游源码零改动）
{
  const compositionPatch = readFileSync(join(PRODUCT_DIR, 'composition', 'cordis.patch.yml'), 'utf8')
  const basePatch = readFileSync(join(REPO_ROOT, 'packages', 'bundle', 'base', 'cordis.patch.yml'), 'utf8')
  const promptSource = readFileSync(
    join(REPO_ROOT, 'packages', 'core', 'system-prompt', 'src', 'index.ts'), 'utf8',
  )
  // 上游 Config 仍必须提供这两个公开开关，否则接管方式失效。
  for (const option of ['includeHarnessIdentity', 'personaPrefix']) {
    if (!new RegExp(`\\b${option}:\\s*z\\.`, 'u').test(promptSource)) {
      failures.push(`上游 system-prompt 不再提供配置项 ${option}（product/composition 的身份接管行失效，需改用新 seam）`)
    }
  }
  if (!/^\s*- id: system-prompt\s*$/mu.test(basePatch)) {
    failures.push('上游 base bundle 不再声明 system-prompt 行（产品组合层的身份接管行命中不到靶行）')
  }
  // 产品层覆盖行：整份 config 替换语义，两个字段都必须显式给出。
  const override = compositionPatch.split(/^- /mu).find(chunk => /^id: system-prompt\s*$/mu.test(chunk))
  if (override === undefined) {
    failures.push('product/composition/cordis.patch.yml 缺少 system-prompt 接管行（会话身份开场白会退回上游名）')
  } else {
    if (!/^\s+includeHarnessIdentity:\s*false\s*$/mu.test(override)) {
      failures.push('product/composition 的 system-prompt 行必须设 includeHarnessIdentity: false')
    }
    const prefix = /^\s+personaPrefix:\s*(.+?)\s*$/mu.exec(override)?.[1] ?? ''
    const text = prefix.replace(/^['"]|['"]$/gu, '')
    if (!text.includes('元多叶')) {
      failures.push('product/composition 的 system-prompt 行 personaPrefix 必须携带产品名「元多叶」')
    }
  }
}

if (failures.length > 0) {
  console.error(`verify-closure: ${String(failures.length)} 处产品层闭包问题`)
  for (const failure of failures) console.error(`  ${failure}`)
  if (notes.length > 0) for (const note of notes) console.error(`  （提示）${note}`)
  process.exit(1)
}

const modeText = requireArtifacts ? '（含构建产物）' : '（源码面，产物检查已跳过）'
const noteText = notes.length > 0 ? `；${String(notes.length)} 个非包目录已跳过` : ''
console.log(`verify-closure: 通过${modeText}（${String(bundles.length)} 个 bundle 已挂载、版本一致${noteText}）`)
