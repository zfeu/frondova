import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * 常见安装位置（由环境变量拼装的标准目录，不写死机器路径）。
 * @returns 候选路径列表。
 */
function installLocations() {
  const locations = []
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (typeof base === 'string' && base !== '') locations.push(join(base, 'Git', 'cmd', 'git.exe'))
  }
  if (typeof process.env.LOCALAPPDATA === 'string' && process.env.LOCALAPPDATA !== '') {
    locations.push(join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe'))
  }
  return locations
}

/**
 * 解析 git 可执行文件：env → PATH → 常见安装位置。
 *
 * 本机 git 常不在系统 PATH（MinGit 安装），门禁与 CI 脚本必须自己找到它，
 * 否则直接调用时会以 ENOENT 崩掉，用户看到的是堆栈而不是判定结果。
 * 候选目录一律由环境变量拼装——已提交文件里出现本机绝对路径本身就是泄露。
 *
 * @returns git 路径；找不到时为 undefined。
 */
export function resolveGit() {
  const candidates = [process.env.GIT_EXE, 'git', ...installLocations()]
    .filter(candidate => typeof candidate === 'string' && candidate !== '')
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' })
    if (probe.status === 0) return candidate
  }
  return undefined
}
