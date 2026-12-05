#!/usr/bin/env node
/**
 * 门禁五：版本一致性。
 *
 * 产品版本只在 `product/version.json` 维护，打包链要求根、桌面外壳、CLI 与
 * 桌面宿主四份清单完全一致。本门禁把「唯一源 ↔ 清单 ↔ 上游基线」的漂移
 * 变成可执行检查，避免应用内版本、安装包名与更新通道各自为政。
 *
 * 用法：node product/gates/verify-version.mjs
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from './git.mjs'
import { assertVersions, readVersionRecord } from '../release/version.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GIT = resolveGit()

function git(args) {
  if (GIT === undefined) throw new Error('找不到 git；请安装 Git、设置 GIT_EXE，或把 git 加入 PATH')
  return execFileSync(GIT, args, { cwd: repoRoot, encoding: 'utf8' }).trim()
}

/**
 * 上游基线绑定：记录的 tag 必须仍指向记录的 commit，且该 commit 必须是
 * 当前 HEAD 的祖先。前者防 tag 被篡改或移动，后者防误切分支后仍通过校验。
 */
function assertUpstreamBaseline(record) {
  const { tag, commit } = record.upstream ?? {}
  if (!tag || !commit) {
    throw new Error('version.json 缺少 upstream.tag 或 upstream.commit')
  }
  if (!existsSync(join(repoRoot, '.git'))) {
    // fail-closed：没有 git 就无法证明「HEAD 包含基线」，门禁不能假装通过。
    // 确需在非 git 环境构建（如源码归档）时显式豁免，留痕可查。
    if (process.env.DSH_ALLOW_NON_GIT_BASELINE !== '1') {
      throw new Error('非 git 工作区无法校验上游基线绑定；确需跳过时显式设置 DSH_ALLOW_NON_GIT_BASELINE=1')
    }
    console.warn('verify-version: 非 git 工作区，已显式豁免上游基线绑定校验（DSH_ALLOW_NON_GIT_BASELINE=1）')
    return
  }
  let tagCommit
  try {
    tagCommit = git(['rev-parse', `${tag}^{commit}`])
  } catch {
    throw new Error(`上游标签 ${tag} 不存在于本地仓库；先执行 git fetch upstream tag ${tag} 再复验`)
  }
  if (tagCommit !== commit) {
    throw new Error(`上游标签 ${tag} 指向 ${tagCommit}，与记录的 ${commit} 不一致`)
  }
  try {
    git(['merge-base', '--is-ancestor', commit, 'HEAD'])
  } catch {
    throw new Error(`当前 HEAD 未包含上游基线 ${commit}`)
  }
}

try {
  assertVersions()
  const record = readVersionRecord()
  assertUpstreamBaseline(record)
  console.log(`verify-version: 通过（产品 ${record.version}，引擎 ${record.engine}，上游 ${record.upstream.tag}@${record.upstream.commit.slice(0, 7)}）`)
} catch (error) {
  console.error('verify-version: 版本不一致')
  console.error(`  ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
