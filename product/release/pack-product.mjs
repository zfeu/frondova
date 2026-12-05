#!/usr/bin/env node
/**
 * 把 `product/` 下的自有包打进桌面安装包的包集合。
 *
 * 上游的包集合只收集 `packages/*\/*`、`vendor/*` 与 landlock 三处 tarball，
 * 自有产品层不在其中。本脚本先为每个 product 包生成 tarball，再把四处输入
 * 一起交给上游的 prepare-package-set，保持上游的闭包校验逻辑不变。
 *
 * 用法：node product/release/pack-product.mjs
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { desktopTargetBuildPaths, resolveDesktopBuildTarget } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { runPnpm } from '../gates/corepack.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const PRODUCT_ROOT = join(REPO_ROOT, 'product')
const paths = desktopTargetBuildPaths(resolveDesktopBuildTarget())
const destination = join(paths.root, 'packed', 'product')

/** 需要进入运行时的自有包：声明了 bundle 补丁或可加载入口的包。 */
function productPackages() {
  const packages = []
  for (const entry of readdirSync(PRODUCT_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const manifestPath = join(PRODUCT_ROOT, entry.name, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (typeof manifest.name !== 'string' || manifest.private !== true) continue
    if (manifest.dsh?.bundle === undefined && manifest.main === undefined) continue
    packages.push({
      dir: join(PRODUCT_ROOT, entry.name),
      name: manifest.name,
      build: typeof manifest.scripts?.build === 'string',
    })
  }
  return packages
}

mkdirSync(destination, { recursive: true })
// pnpm 经 corepack 解析（单一真源 product/gates/corepack.mjs：本机与托管 runner 通用）。
for (const pkg of productPackages()) {
  // 版本提升后旧版 tarball 与本版同名（prepare-package-set 按包名查重即拒）：
  // 打包前先移除本包的历史 tarball，packed/product 由本脚本独占维护。
  const npmPrefix = `${pkg.name.replace(/^@/u, '').replace('/', '-')}-`
  for (const file of readdirSync(destination)) {
    if (file.startsWith(npmPrefix) && file.endsWith('.tgz')) {
      rmSync(join(destination, file), { force: true })
      console.log(`pack-product: 已移除旧版 ${file}`)
    }
  }
  // 构建与打包绑定：干净检出（没有 lib/）也必须一次跑通，不依赖人工先构建。
  if (pkg.build) {
    const built = runPnpm(['--dir', pkg.dir, 'run', 'build'], { cwd: REPO_ROOT, stdio: 'inherit' })
    if (built.error !== undefined || built.status !== 0) throw new Error(`pack-product: build 失败（${pkg.name}）`)
    console.log(`pack-product: build ${pkg.name}`)
  }
  const packed = runPnpm(['--dir', pkg.dir, 'pack', '--pack-destination', destination], { cwd: REPO_ROOT, stdio: 'inherit' })
  if (packed.error !== undefined || packed.status !== 0) throw new Error(`pack-product: pack 失败（${pkg.name}）`)
  console.log(`pack-product: ${pkg.name}`)
}

/**
 * 产品交付裁剪：dsh 包 tarball 里的随包文档（上游 prepack 的 stage-dsh-docs
 * 产物，自称 DeepSeek Harness 的 659 篇引擎文档）对产品不可达且构成包内上游
 * 品牌载荷——从包集合中移除。运行时无消费者（upgrade-guide 仅测试夹具引用）；
 * 源仓 docs/ 不动，只影响交付 tarball。上游合并后本函数无需改动。
 *
 * tar 必须是 bsdtar：GNU tar 把 Windows 盘符冒号当远程主机名。build-windows
 * 已把 System32 前置进 PATH；此处再按 SystemRoot 显式解析，独立运行也成立。
 */
function pruneDshDocs() {
  const systemRoot = process.env.SystemRoot
  const windowsTar = systemRoot === undefined ? undefined : join(systemRoot, 'System32', 'tar.exe')
  const tar = windowsTar !== undefined && existsSync(windowsTar) ? windowsTar : 'tar'
  for (const entry of readdirSync(paths.packedDsh, { withFileTypes: true })) {
    if (!entry.isFile() || !/^deepseek-ai-dsh-\d/u.test(entry.name) || !entry.name.endsWith('.tgz')) continue
    const tarball = join(paths.packedDsh, entry.name)
    const work = mkdtempSync(join(tmpdir(), 'pack-product-prune-'))
    try {
      execFileSync(tar, ['-xzf', tarball, '-C', work])
      const docsDir = join(work, 'package', 'docs')
      if (existsSync(docsDir)) {
        rmSync(docsDir, { recursive: true, force: true })
        const repacked = join(work, 'repacked.tgz')
        execFileSync(tar, ['-czf', repacked, '-C', work, 'package'])
        copyFileSync(repacked, tarball)
        console.log(`pack-product: 已裁剪 ${entry.name} 中的随包文档`)
      }
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
}

pruneDshDocs()

execFileSync(process.execPath, [
  join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  join(REPO_ROOT, 'apps', 'desktop', 'scripts', 'prepare-package-set.ts'),
  '--from', paths.packedDsh,
  '--from', paths.packedVendor,
  '--from', paths.packedLandlock,
  '--from', destination,
], { cwd: REPO_ROOT, stdio: 'inherit' })

console.log('pack-product: 包集合已包含自有产品层')
