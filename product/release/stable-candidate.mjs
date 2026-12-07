/**
 * stable 自动提升的候选选择：纯函数，不做网络、环境或 CLI 读写。
 *
 * 规则与 `.github/workflows/promote.yml` 的每日执行器一致：
 *
 *   - 只排除 GitHub Release 的 `draft`；本项目所有发布都标记 `prerelease`，
 *     过滤 `prerelease` 会导致永远没有候选；
 *   - tag 必须是 `v<major>.<minor>.<patch>`，不含后缀；
 *   - `published_at` 必须是合法日期且已满 `minAgeDays`；
 *   - 不得在 hold 清单中；
 *   - 必须高于当前 stable（若已定义）；
 *   - 多个版本同时满足门槛时，取版本号最高者。
 *
 * hold 由调用方传入（单一来源仍是 `stable-hold.mjs`），本模块不复制清单。
 */

/**
 * 比较两个版本号：按 `-` 截断预发布后缀，按 `.` 取前 3 段做数值比较，
 * 缺失段按 0 处理。
 *
 * @param {string} left 左版本号。
 * @param {string} right 右版本号。
 * @returns {number} 负数表示 left < right；0 表示相同；正数表示 left > right。
 */
export function compareVersions(left, right) {
  const a = left.split('-')[0].split('.').map(Number)
  const b = right.split('-')[0].split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0)
  }
  return 0
}

/**
 * 判断一个发布日期是否已满观察期。非法日期按未成熟处理（失败闭合）。
 *
 * @param {string} publishedAt 发布日期字符串。
 * @param {number} minAgeDays 观察期天数。
 * @param {number} [now] 当前时间毫秒值，便于测试固定时钟。
 * @returns {boolean} 是否已满观察期。
 */
export function isMature(publishedAt, minAgeDays, now = Date.now()) {
  const published = Date.parse(publishedAt)
  if (Number.isNaN(published)) return false
  return (now - published) / 86_400_000 >= minAgeDays
}

/**
 * 从 GitHub Releases 中选出可提升到 stable 的最高成熟版本。
 *
 * @param {object} options 选择参数。
 * @param {unknown[]} options.releases GitHub Releases 列表；非数组按空列表处理。
 * @param {string} [options.stableVersion] 当前 stable 版本；未定义表示尚未初始化。
 * @param {number} options.minAgeDays 观察期天数。
 * @param {ReadonlySet<string>} options.hold 禁止进入 stable 的版本号。
 * @param {number} [options.now] 当前时间毫秒值，便于测试固定时钟。
 * @returns {{ version: string, releaseDate: string, source: 'github-release' } | undefined}
 *   候选；没有满足条件的版本时返回 undefined。
 */
export function selectStableCandidate({ releases, stableVersion, minAgeDays, hold, now = Date.now() }) {
  return (Array.isArray(releases) ? releases : [])
    .filter(release => release?.draft !== true
      && typeof release?.tag_name === 'string'
      && /^v\d+\.\d+\.\d+$/u.test(release.tag_name)
      && typeof release?.published_at === 'string'
      && isMature(release.published_at, minAgeDays, now)
      && !hold.has(release.tag_name.slice(1))
      && (stableVersion === undefined || compareVersions(release.tag_name.slice(1), stableVersion) > 0))
    .map(release => ({ version: release.tag_name.slice(1), releaseDate: release.published_at, source: 'github-release' }))
    .sort((left, right) => compareVersions(right.version, left.version))[0]
}
