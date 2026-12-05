#!/usr/bin/env node
/**
 * pre-push 完全由产品层包装层接管（守卫 → typecheck → 快速门禁）。
 *
 * 为什么不再让 lefthook 管 pre-push（2026-11-30 实测，三条硬证据）：
 *  1. lefthook 在"空推送文件集"（强推回退只删文件、tag 推送等）时会跳过所有
 *     未显式命中文件的 job——守卫与门禁会被静默跳过（官方示例亦承认该限制）；
 *  2. 本仓库实测连普通推送也会出现 "no matching push files" 跳过；
 *  3. lefthook 在配置变化时会重写其管理的 hook，包装层会被冲掉。
 * 因此 lefthook.yml 不再定义 pre-push；pre-push 文件归本脚本所有：
 *  postinstall（`scripts/install-lefthook.mjs` 之后）写入，`pnpm install` 幂等重装。
 *  守卫失败即拒推；之后依次跑 typecheck 与快速门禁（与旧链相同的检查面）。
 *
 * 公开树（有 `.frondova-public-export.json`）只安装公开 profile：pre-push 只跑
 * `ci-local gates --public`，不依赖私有历史、发布凭据或构建产物。
 *
 * 用法：node product/release/install-push-guard.mjs（CI 下无 hook 目录则静默跳过）
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PUBLIC_MARKER = join(REPO_ROOT, '.frondova-public-export.json')
const MARKER = 'FRONDOVA-PUSH-GUARD-WRAPPER v2'
const PUBLIC_GUARD = 'FRONDOVA-PUBLIC-PUSH-GUARD v1'

const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })

const hooksPath = git('rev-parse', '--path-format=absolute', '--git-path', 'hooks')
if (hooksPath.status !== 0) process.exit(0)
const hooksDir = hooksPath.stdout.trim()
const hookPath = `${hooksDir}/pre-push`

// 公开树只安装公开 profile：无私有历史、无发布凭据、无产物依赖。
if (existsSync(PUBLIC_MARKER)) {
  if (existsSync(`${hooksDir}/pre-push-lefthook`)) rmSync(`${hooksDir}/pre-push-lefthook`, { force: true })
  if (existsSync(`${hookPath}.old`)) rmSync(`${hookPath}.old`, { force: true })
  if (existsSync(hookPath) && readFileSync(hookPath, 'utf8').includes(PUBLIC_GUARD)) {
    console.log('install-push-guard: 已安装公开 pre-push，跳过')
    process.exit(0)
  }
  const publicWrapper = `#!/bin/sh
# ${PUBLIC_GUARD} —— 由 product/release/install-push-guard.mjs 安装，勿手改。
root="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$root" ]; then root="."; fi
cd "$root" || exit 1
node "$root/product/release/ci-local.mjs" gates --public
`
  mkdirSync(hooksDir, { recursive: true })
  writeFileSync(hookPath, publicWrapper, 'utf8')
  chmodSync(hookPath, 0o755)
  console.log('install-push-guard: 已安装公开 pre-push（只运行 ci-local gates --public）')
  process.exit(0)
}

if (!existsSync(hookPath) && !existsSync(`${hooksDir}/pre-commit`)) process.exit(0)

if (existsSync(`${hooksDir}/pre-push-lefthook`)) rmSync(`${hooksDir}/pre-push-lefthook`, { force: true })
if (existsSync(`${hookPath}.old`)) rmSync(`${hookPath}.old`, { force: true })

if (existsSync(hookPath) && readFileSync(hookPath, 'utf8').includes(MARKER)) {
  console.log('install-push-guard: 已安装 v2，跳过')
  process.exit(0)
}

const wrapper = `#!/bin/sh
# ${MARKER} —— 由 product/release/install-push-guard.mjs 安装，勿手改。
# pre-push 由本包装层接管（lefthook 的空文件集跳过与 hook 同步冲突，见安装器注释）。
tmp="$(mktemp)"
cat > "$tmp"
root="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$root" ]; then root="."; fi
status=0
if ! node "$root/product/release/verify-push-guard.mjs" < "$tmp"; then
  rm -f "$tmp"
  exit 1
fi
cd "$root" || exit 1
if command -v pnpm >/dev/null 2>&1; then
  pnpm run typecheck || status=$?
elif command -v corepack >/dev/null 2>&1; then
  corepack pnpm run typecheck || status=$?
else
  echo "install-push-guard: 找不到 pnpm/corepack，无法执行 typecheck" >&2
  status=1
fi
if [ "$status" -eq 0 ]; then
  node "$root/product/release/ci-local.mjs" gates || status=$?
fi
rm -f "$tmp"
exit $status
`
writeFileSync(hookPath, wrapper, 'utf8')
chmodSync(hookPath, 0o755)
console.log('install-push-guard: 已安装 pre-push 包装层 v2（守卫 → typecheck → 快速门禁）')
