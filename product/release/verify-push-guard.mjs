#!/usr/bin/env node
/**
 * pre-push 快进守卫（本地第一道）。
 *
 * git 通过 stdin 传入待推送 ref：`<local ref> <local sha> <remote ref> <remote sha>`。
 * 规则（fail-closed）：
 *  - refs/heads/main|master：非快进更新与删除一律拒绝（历史只许追加）。
 *  - refs/tags/v<数字>：移动 / 重建 / 删除一律拒绝（发布 tag 不可变）。
 *  - 正当重写（如一次性历史清理）必须显式 FRONDOVA_ALLOW_FORCE=1 放行，
 *    并在内部决策记录中登记原因；远端发布门禁另有一次「强推留红」审计。
 *
 * 为什么在本地：远端门禁对强推只能事后留红，本地守卫把事故挡在推送发生之前；
 * 绕过通道只有环境变量一个（--no-verify 属违反门禁纪律，不允许使用）。
 *
 * 用法：由 lefthook pre-push 调用（use_stdin: true）。手动自测：
 *   printf 'refs/heads/main <old> refs/heads/main <new>\n' | node product/release/verify-push-guard.mjs
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const ZERO = /^0{40,64}$/u
const PROTECTED_BRANCH = /^refs\/heads\/(?:main|master)$/u
const RELEASE_TAG = /^refs\/tags\/v\d+\./u

/** remote 提交是否已是 local 的祖先（即这次更新是快进）。 */
function isFastForward(remoteSha, localSha) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', remoteSha, localSha], { stdio: 'ignore' })
  return result.status === 0
}

const allowForce = process.env.FRONDOVA_ALLOW_FORCE === '1'
const violations = []

for (const line of readFileSync(0, 'utf8').split(/\r?\n/u)) {
  const trimmed = line.trim()
  if (trimmed === '') continue
  const fields = trimmed.split(/\s+/u)
  if (fields.length < 4) continue
  const [, localSha, remoteRef, remoteSha] = fields
  const deleting = ZERO.test(localSha)

  if (PROTECTED_BRANCH.test(remoteRef)) {
    if (deleting) violations.push(`删除受保护分支 ${remoteRef}`)
    else if (!ZERO.test(remoteSha) && !isFastForward(remoteSha, localSha)) {
      violations.push(`${remoteRef} 非快进更新（${remoteSha.slice(0, 10)} → ${localSha.slice(0, 10)}）`)
    }
    continue
  }

  if (RELEASE_TAG.test(remoteRef)) {
    if (deleting) violations.push(`删除发布 tag ${remoteRef}`)
    else if (!ZERO.test(remoteSha) && localSha !== remoteSha) {
      violations.push(`移动/重建发布 tag ${remoteRef}（${remoteSha.slice(0, 10)} → ${localSha.slice(0, 10)}）`)
    }
  }
}

if (violations.length === 0) process.exit(0)

if (allowForce) {
  console.error('verify-push-guard: FRONDOVA_ALLOW_FORCE=1 已显式放行以下受保护更新：')
  for (const violation of violations) console.error(`  - ${violation}`)
  console.error('  请确认这是经批准的必要时重写，并在内部决策记录中登记原因。')
  process.exit(0)
}

console.error('verify-push-guard: 推送被拒绝——受保护引用不允许非快进/移动/删除')
for (const violation of violations) console.error(`  - ${violation}`)
console.error('  规则：main/master 只许追加历史；发布 tag 不可变（失败即升 PATCH，不复用）。')
console.error('  若确属经批准的必要时重写：用 FRONDOVA_ALLOW_FORCE=1 显式放行并记录原因。')
process.exit(1)
