/** GitHub Release 中候选选择读取或明确容忍的字段；其余字段忽略。 */
export interface ReleaseLike {
  readonly draft?: boolean
  readonly prerelease?: boolean
  readonly tag_name?: string
  readonly published_at?: string
}

/** 满足观察期且可提升到 stable 的候选版本。 */
export interface StableCandidate {
  readonly version: string
  readonly releaseDate: string
  readonly source: 'github-release'
}

/** {@link selectStableCandidate} 的输入。 */
export interface StableCandidateOptions {
  readonly releases: readonly ReleaseLike[] | null | undefined
  readonly stableVersion?: string | undefined
  readonly minAgeDays: number
  readonly hold: ReadonlySet<string>
  readonly now?: number
}

/**
 * 比较两个版本号：按 `-` 截断预发布后缀，按 `.` 取前 3 段做数值比较。
 *
 * @param left 左版本号。
 * @param right 右版本号。
 * @returns 负数表示 left < right；0 表示相同；正数表示 left > right。
 */
export function compareVersions(left: string, right: string): number

/**
 * 判断发布日期是否已满观察期；非法日期按未成熟处理。
 *
 * @param publishedAt 发布日期字符串。
 * @param minAgeDays 观察期天数。
 * @param now 当前时间毫秒值，默认 `Date.now()`。
 * @returns 是否已满观察期。
 */
export function isMature(publishedAt: string, minAgeDays: number, now?: number): boolean

/**
 * 选出可提升到 stable 的最高成熟版本；没有候选时返回 `undefined`。
 *
 * @param options 选择参数。
 * @returns 候选版本或 `undefined`。
 */
export function selectStableCandidate(options: StableCandidateOptions): StableCandidate | undefined
