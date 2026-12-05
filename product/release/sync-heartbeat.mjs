#!/usr/bin/env node
/**
 * 同步流水线心跳判定（纯决策器：不碰网络，输入 GitHub workflow runs JSON）。
 *
 * 为什么：云端不再做每日重复预演（frondova-upstream-sync 已覆盖合并与失败告警），
 * 看守只回答一个问题——**流水线还活着吗**：定时任务可能被 GitHub 在仓库 60 天
 * 无活动后自动禁用、被误停、或持续失败。健康=安静；失联=告警；工具故障=红。
 *
 * 判定：工作流状态必须 active；且最近 window 小时（默认 26h）内至少有一次
 * conclusion=success 的运行。
 *
 * 用法：
 *   gh api ".../runs?per_page=20" | node product/release/sync-heartbeat.mjs --state <active|disabled_…>
 *   [--window-hours 26] [--now <ISO>] [--label <工作流名>]（--now 供单测，--label 供多工作流共用时区分）
 * 输出：stdout 单行 `OK …` 或 `BEHIND …`；exit 0=健康，2=失联，1=工具错误。
 */

import { readFileSync } from 'node:fs'

/**
 * 读取 --key value 参数。
 * @param key 参数名。
 * @returns 参数值；缺省为 undefined。
 */
function flagValue(key) {
  const index = process.argv.indexOf(key)
  return index !== -1 ? process.argv[index + 1] : undefined
}

const state = flagValue('--state')
const windowHours = Number(flagValue('--window-hours') ?? '26')
const nowText = flagValue('--now')
const label = flagValue('--label')
const prefix = label === undefined ? '' : `${label} `

if (state === undefined) {
  console.error('用法：node product/release/sync-heartbeat.mjs --state <workflow 状态> [--window-hours 26] [--now ISO]')
  process.exit(1)
}
if (!Number.isFinite(windowHours) || windowHours <= 0) {
  console.error(`sync-heartbeat: --window-hours 非法：${String(windowHours)}`)
  process.exit(1)
}
const now = nowText === undefined ? Date.now() : Date.parse(nowText)
if (!Number.isFinite(now)) {
  console.error(`sync-heartbeat: --now 非法：${String(nowText)}`)
  process.exit(1)
}

let payload
try {
  payload = JSON.parse(readFileSync(0, 'utf8'))
} catch (error) {
  console.error(`sync-heartbeat: stdin 不是合法 JSON（${String(error).slice(0, 120)}）`)
  process.exit(1)
}
const runs = payload?.workflow_runs
if (!Array.isArray(runs)) {
  console.error('sync-heartbeat: JSON 缺少 workflow_runs 数组——无法判定（工具错误，不是健康）')
  process.exit(1)
}

if (state !== 'active') {
  console.log(`BEHIND ${prefix}工作流状态为 ${state}（非 active：可能被禁用/误停）`)
  process.exit(2)
}

const successes = runs
  .filter(run => run?.conclusion === 'success' && typeof run?.created_at === 'string')
  .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
if (successes.length === 0) {
  console.log(`BEHIND ${prefix}最近 ${String(runs.length)} 次运行中没有成功记录`)
  process.exit(2)
}

const latest = successes[0]
const ageHours = (now - Date.parse(latest.created_at)) / 3_600_000
if (!Number.isFinite(ageHours) || ageHours > windowHours) {
  console.log(`BEHIND ${prefix}最近成功运行于 ${latest.created_at}（${ageHours.toFixed(1)}h 前 > ${String(windowHours)}h 窗口）`)
  process.exit(2)
}

const newest = runs[0]
console.log(`OK ${prefix}最近成功运行 ${latest.created_at}（${ageHours.toFixed(1)}h 前）；最新一次结论 ${String(newest?.conclusion ?? 'none')} @ ${String(newest?.created_at ?? '?')}`)
process.exit(0)
