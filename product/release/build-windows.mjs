#!/usr/bin/env node
/**
 * Windows 打包唯一入口：node product/release/build-windows.mjs
 *
 * 固化六项环境适配，使打包在任何机器、任何仓库位置、任何启动 shell 都可复现：
 * 1. pnpm 经 corepack 锁定为 packageManager 指定的版本（本仓库 11.28.5）。
 *    上游脚本经 npm_execpath 解析 pnpm，若用全局低版本（如 9.x）启动，
 *    `pnpm pack --recursive --workspace-concurrency` 不被识别，打包直接失败。
 * 2. TEMP 跨卷检测：用户目录被 junction 重定向到其他卷时，venv 与 pnpm
 *    junction 会间歇性失败；检测到跨卷即改用与仓库同卷的构建临时目录。
 * 3. tar 解析：上游按 PATH 裸调 tar；GNU tar 把盘符冒号当远程主机名，对
 *    Windows 绝对路径必然失败。检测到非 bsdtar 时前置 System32。
 * 4. DSH_CLIENT_TITLE 产品标题构建期注入（打包链 env 全量继承）。
 * 5. Electron 下载镜像默认 npmmirror，未显式设置时不直连 GitHub。
 * 6. git 解析：构建溯源（desktop-build-commit.mjs）与门禁按 PATH 裸调 git；
 *    入口自动解析 GIT_EXE / PATH / MinGit 常见位置并前置 PATH，找不到才失败。
 *
 * 所有路径由脚本自身位置推导，仓库整体迁移后无需修改。
 * 注意：primary-runtime 的锁定归档（node/python/wheels）走 nodejs.org、GitHub
 * releases 与 PyPI，网络受限时可把 sha256 命名的归档预热进
 * `.desktop-build/downloads/` 缓存，构建即离线完成（内容寻址，hash 锁定）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { delimiter, dirname, join, parse as parsePath, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopArtifactOutput, desktopTargetBuildPaths, resolveDesktopBuildTarget } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { resolveGit } from '../gates/git.mjs'
import { runPnpm } from '../gates/corepack.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const DESKTOP_DIR = join(REPO_ROOT, 'apps', 'desktop')
// pnpm 经 corepack 解析（单一真源 product/gates/corepack.mjs：本机与托管 runner 通用）。

// git 解析：desktop-build-commit.mjs 与各门禁按 PATH 裸调 git；本机 MinGit 常不在 PATH。
const git = resolveGit()
if (git === undefined) {
  console.error('build-windows: 找不到 git——构建溯源与门禁需要 git；请安装 Git、设置 GIT_EXE，或把 git 加入 PATH 后重试。')
  process.exit(2)
}
if (git.includes(sep) || git.includes('/')) {
  // Windows 环境变量键通常是 Path 而非 PATH；大小写不敏感但 Node 原样传递，
  // 直接新增 PATH 会留下两个同名变量、旧值生效（与 ci-local 同源）。
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  process.env[pathKey] = `${dirname(git)}${delimiter}${process.env[pathKey] ?? ''}`
  console.log(`build-windows: git 不在 PATH，已前置 ${dirname(git)}`)
}

// TEMP 同卷检测：跨卷 junction 是 EBUSY / venv 超时的根因。
let tempNow = ''
try {
  tempNow = realpathSync(process.env.TEMP ?? process.env.TMP ?? '')
} catch {
  tempNow = ''
}
const repoVolume = parsePath(realpathSync(REPO_ROOT)).root
if (tempNow !== '' && parsePath(tempNow).root !== repoVolume) {
  const buildTemp = join(REPO_ROOT, '..', 'frondova-e2e-artifacts', 'tmp')
  mkdirSync(buildTemp, { recursive: true })
  process.env.TEMP = buildTemp
  process.env.TMP = buildTemp
  console.log(`build-windows: TEMP 跨卷（${tempNow}），已改用同卷目录 ${buildTemp}`)
}

// tar 解析：上游脚本按 PATH 裸调 tar 展开 tarball（scripts/release/process.ts）。
// GNU tar（Git Bash /usr/bin/tar 等）把盘符路径的冒号当远程主机名（rsh 语义），
// 对 Windows 绝对路径必然失败——「Cannot connect to E: resolve failed」；
// Windows 自带的 bsdtar（System32\tar.exe）按本地路径处理。检测到 PATH 解析到的
// tar 不是 System32 的 bsdtar 时，前置 System32 固化之。
const windowsTar = process.env.SystemRoot === undefined ? undefined : join(process.env.SystemRoot, 'System32', 'tar.exe')
if (windowsTar !== undefined && existsSync(windowsTar)) {
  const whereTar = spawnSync('where', ['tar'], { encoding: 'utf8', windowsHide: true })
  const firstTar = (whereTar.stdout ?? '').split(/\r?\n/u).find(line => line.trim() !== '')
  if (firstTar !== undefined && firstTar.trim().toLowerCase() !== windowsTar.toLowerCase()) {
    process.env.PATH = `${dirname(windowsTar)}${delimiter}${process.env.PATH ?? ''}`
    console.log(`build-windows: PATH 中的 tar 是 ${firstTar.trim()}（GNU tar 不认 Windows 盘符），已前置 System32 改用 bsdtar`)
  }
}

// Electron 镜像：默认 npmmirror。
if (!process.env.ELECTRON_MIRROR) {
  process.env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
  console.log('build-windows: ELECTRON_MIRROR 未设置，默认指向 npmmirror')
}

// 产品标题：DSH_CLIENT_TITLE 部分构建面会消费；但 unsigned 打包链走 local profile
// 会丢弃该覆盖。最终可见标题来自 apps/web/index.html 的静态 <title> + 品牌插件，
// 引擎会话身份由主进程 app.getName() 注入。这里保留注入用于非打包构建/兼容，
// 不要把它当作唯一标题来源。
if (!process.env.DSH_CLIENT_TITLE) {
  process.env.DSH_CLIENT_TITLE = '元多叶'
  console.log('build-windows: DSH_CLIENT_TITLE 未设置，注入「元多叶」（打包链会丢弃，仅兼容非打包构建）')
}

// 更新渠道：产品安装包默认走公开的 develop（开发版）渠道（上游 rc.1+ 三渠道模型）。
// 发布流水线已显式注入 develop；本地直接运行本入口时也补齐默认，避免产出的包内
// app-update.yml 回落到 stable 而与产品发布策略不一致。
if (!process.env.DSH_DESKTOP_UPDATE_CHANNEL) {
  process.env.DSH_DESKTOP_UPDATE_CHANNEL = 'develop'
  console.log('build-windows: DSH_DESKTOP_UPDATE_CHANNEL 未设置，默认注入 develop（开发版渠道）')
}

// electron-builder 不清理输出目录：版本提升后旧版 Frondova-*.exe/blockmap 会残留，
// publish 的命名纪律会把整批产物一并拒绝。构建前先清可分发旧件，builder 重新产出。
const buildPaths = desktopTargetBuildPaths(resolveDesktopBuildTarget())
const artifactsOutput = desktopArtifactOutput(buildPaths, { unsigned: true, skipNotarization: false }).directory
if (existsSync(artifactsOutput)) {
  for (const file of readdirSync(artifactsOutput)) {
    if (/^Frondova-.*\.(?:exe|exe\.blockmap)$/u.test(file)) {
      rmSync(join(artifactsOutput, file), { force: true })
      console.log(`build-windows: 已清除旧版产物 ${file}`)
    }
  }
}

// 锁定 pnpm 版本展示 + 启动打包。
const pinned = runPnpm(['--version'], { cwd: REPO_ROOT, encoding: 'utf8' })
if (pinned.error !== undefined || pinned.status !== 0) {
  console.error(`build-windows: corepack 解析锁定 pnpm 失败：${pinned.error === undefined ? (pinned.stderr?.trim() ?? '') : String(pinned.error)}`)
  process.exit(2)
}
console.log(`build-windows: 使用锁定 pnpm ${pinned.stdout.trim()}（packageManager）`)

const result = runPnpm(['run', 'package:win:x64:unsigned'], {
  cwd: DESKTOP_DIR,
  stdio: 'inherit',
})
if (result.error !== undefined) {
  console.error(`build-windows: 无法启动 pnpm（${String(result.error)}）`)
  process.exit(2)
}
process.exit(result.status ?? 1)
