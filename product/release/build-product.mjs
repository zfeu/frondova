#!/usr/bin/env node
/**
 * 产品构建入口：先注入构建期产品名，再跑上游的完整根构建。
 *
 * 客户端构建可消费 `DSH_CLIENT_TITLE`；但 unsigned 打包链走 local profile 会丢弃
 * 该覆盖，最终可见标题由 apps/web/index.html 的静态 `<title>` + 品牌插件接管，
 * 引擎身份由主进程 `app.getName()` 注入。保留此注入用于非打包构建/兼容，不要把它
 * 当作唯一标题来源；交付物前仍应经由本脚本或 build-windows 构建。
 *
 * 用法：node product/release/build-product.mjs
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveGit } from '../gates/git.mjs'
import { runPnpm } from '../gates/corepack.mjs'
import { syncEngineVersion } from './version.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
// pnpm 经 corepack 解析（单一真源 product/gates/corepack.mjs：本机与托管 runner 通用）。

// 根构建的 client-build-environment 会裸调 git 取 commit；本机 MinGit 常不在 PATH。
const git = resolveGit()
if (git === undefined) {
  console.error('build-product: 找不到 git——构建溯源需要 git；请安装 Git、设置 GIT_EXE，或把 git 加入 PATH。')
  process.exit(2)
}
if (git.includes(sep) || git.includes('/')) {
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  process.env[pathKey] = `${dirname(git)}${delimiter}${process.env[pathKey] ?? ''}`
}

/** 产品名：构建期写入客户端产物，运行时不可覆盖。 */
const PRODUCT_TITLE = '元多叶'

// 构建前先消除引擎版本漂移；产品版本由打包配置写入 extraMetadata。
const record = syncEngineVersion()
console.log(`build-product: 产品版本 ${record.version}（引擎 ${record.engine}，上游 ${record.upstream.tag}）`)

const build = runPnpm(['run', 'build'], {
  cwd: REPO_ROOT,
  env: { ...process.env, DSH_CLIENT_TITLE: PRODUCT_TITLE },
  stdio: 'inherit',
})
if (build.error !== undefined) {
  console.error(`build-product: 无法启动 pnpm（${String(build.error)}）——请确认 Node/corepack 安装完整。`)
  process.exit(2)
}
if (build.status !== 0) process.exit(build.status ?? 1)

// 上游根构建不覆盖 product/* 自有包；组合门禁与打包链需要其 lib 产物
// （如 brand 的浏览器半边），全新检出必须补建，否则周检等源面校验误报。
const productDir = join(REPO_ROOT, 'product')
for (const entry of readdirSync(productDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const manifestPath = join(productDir, entry.name, 'package.json')
  if (!existsSync(manifestPath)) continue
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.scripts?.build === undefined) continue
  if (manifest.scripts?.typecheck !== undefined) {
    console.log(`build-product: 类型检查产品层包 ${manifest.name}（product/${entry.name}）`)
    const productCheck = runPnpm(['--dir', join('product', entry.name), 'run', 'typecheck'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    })
    if (productCheck.error !== undefined) {
      console.error(`build-product: 无法启动 pnpm（${String(productCheck.error)}）——请确认 Node/corepack 安装完整。`)
      process.exit(2)
    }
    if (productCheck.status !== 0) process.exit(productCheck.status ?? 1)
  }
  console.log(`build-product: 构建产品层包 ${manifest.name}（product/${entry.name}）`)
  const productBuild = runPnpm(['--dir', join('product', entry.name), 'run', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  })
  if (productBuild.error !== undefined) {
    console.error(`build-product: 无法启动 pnpm（${String(productBuild.error)}）——请确认 Node/corepack 安装完整。`)
    process.exit(2)
  }
  if (productBuild.status !== 0) process.exit(productBuild.status ?? 1)
}

console.log(`build-product: 客户端产物已内联产品名「${PRODUCT_TITLE}」`)
