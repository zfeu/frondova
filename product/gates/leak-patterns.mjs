/**
 * 泄漏检测模式的单一真源：verify-secrets / verify-commits / audit-deep 共用。
 *
 * 为什么集中：同一类模式（提交消息路径、产品层盘符路径）曾在多个门禁里各写一份，
 * 任何一份漏改都会形成盲区——2026-11-30 的 MinGit 硬编码漏网正是「检测面定义太窄」。
 *
 * 模式设计原则（来自实测假阳性教训）：
 * - 只用强信号：泛「盘符 + 冒号」正则会把 URL 的协议冒号（https 等）命中；
 *   用负向后顾（前一字符不是字母/数字等）排除，URL/正则字面量零误报。
 * - 动态字面值（仓库根、用户 home）单独比对，并生成反斜杠/正斜杠/git-bash 小写盘符
 *   三种常见书写变体。
 */

import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根（本模块位于 product/gates/，向上两级）。 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 提交消息里的本机绝对路径模式（强信号；泛盘符会命中 URL 的协议冒号，不采用）。 */
export const MESSAGE_PATH_PATTERNS = [
  /[A-Za-z]:[\\/][Uu]sers[\\/]/u,
  /\/Users\/[^/\s]+\//u,
  /\/home\/[^/\s]+\//u,
]

/**
 * CI Windows runner 使用通用用户名；上游测试夹具会合法包含这些 home 字面值，
 * 不能当作本机路径泄漏。开发机 home 仍参与比对。
 */
const CI_HOME_USERS = new Set(['runneradmin', 'runner', 'RUNNER~1', 'ubuntu', 'build', 'user', 'RUNNER'])
const home = homedir()
const homeUser = home.split(/[\\/]/u).pop()

/** 本机真实路径字面值（win32 才比对 home；CI 的通用 runner home 不参与）。 */
export const MESSAGE_PATH_LITERALS = [REPO_ROOT, ...(process.platform === 'win32' && !CI_HOME_USERS.has(homeUser) ? [home] : [])]
  .filter(value => typeof value === 'string' && value.length > 4)

/**
 * 字面值的常见书写变体（反斜杠 / 正斜杠 / git-bash 的 /e/… 小写盘符）。
 * @param literal - 动态取得的路径字面值。
 * @returns 字符串变体集合。
 */
export function literalVariants(literal) {
  const variants = new Set([literal, literal.replaceAll('\\', '/')])
  const drive = /^([A-Za-z]):[\\/](.*)$/u.exec(literal)
  if (drive !== null) variants.add(`/${drive[1].toLowerCase()}/${drive[2].replaceAll('\\', '/')}`)
  return [...variants]
}

/**
 * 校验提交消息是否携带本机绝对路径。
 * @param text - 完整提交消息（含正文；注释行须由调用方先剔除）。
 * @returns 违规说明列表（空数组表示合规）。
 */
export function checkMessagePaths(text) {
  const problems = new Set()
  for (const pattern of MESSAGE_PATH_PATTERNS) {
    const hit = pattern.exec(text)
    if (hit !== null) problems.add(`提交消息包含绝对路径（${hit[0].slice(0, 40)}）——消息进入远端历史，请改写`)
  }
  for (const literal of MESSAGE_PATH_LITERALS) {
    for (const variant of literalVariants(literal)) {
      if (text.includes(variant)) problems.add('提交消息包含本机路径字面值——请改写')
    }
  }
  return [...problems]
}

/** 我方可编辑面：product/、.github/、仓库根文件（上游 packages/ scripts/ 夹具不在此列）。 */
export const LAYER_FILE = /^(?:product\/|\.github\/|[^/]+$)/u

/**
 * 个人 home 绝对路径（公开源码审计用）。负向后顾只排除字母数字，避免把
 * URL / dsh-resource URI 里的 `/Users`、`/home` 误当成本机路径；反引号、
 * 引号、括号等 Markdown 前后文均可命中。
 */
export const PERSONAL_HOME_PATHS = /(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]{1,2}[Uu]sers[\\/]{1,2}|\/(?:Users|home)\/)([^\\/\s"'`]+)/gu

/**
 * 用户凭据目录的常见写法（`~` / `%USERPROFILE%` / `$HOME` / Windows 用户目录）。
 * 只匹配 `.frondova` 凭据目录，不把普通 `%USERPROFILE%` 示例当泄漏。
 */
export const CREDENTIAL_HOME_PATHS = [
  ['credential-tilde', /~[\\/]\.frondova/gu],
  ['credential-userprofile', /%USERPROFILE%[\\/]\.frondova/giu],
  ['credential-home-env', /\$(?:HOME|USERPROFILE)[\\/]\.frondova/gu],
  ['credential-windows-home', /[A-Za-z]:[\\/]{1,2}[Uu]sers[\\/]{1,2}[^\\/\s"'`]+[\\/]\.frondova/gu],
]

/** 产品层盘符绝对路径模式（反斜杠形与单斜杠形；负向后顾排除 URL 协议）。 */
export const WINDOWS_ABSOLUTE = [
  ['windows-abs', /(?<![A-Za-z0-9+._-])[A-Za-z]:\\/u],
  ['windows-abs-slash', /(?<![A-Za-z0-9+._-])[A-Za-z]:\/(?!\/)/u],
]
