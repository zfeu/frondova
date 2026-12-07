import { describe, expect, it } from 'vitest'
import { compareVersions, isMature, selectStableCandidate } from '../stable-candidate.mjs'
import { STABLE_HOLD } from '../stable-hold.mjs'
import type { ReleaseLike, StableCandidate } from '../stable-candidate.mjs'

/** Fixed clock so maturity boundaries never depend on the machine's current time. */
const NOW = Date.parse('2026-12-20T00:00:00.000Z')
const DAY_MS = 86_400_000

/** ISO timestamp for `days` days before the fixed clock. */
const daysAgo = (days: number): string => new Date(NOW - days * DAY_MS).toISOString()

/** Minimal GitHub Release-like record. */
const release = (version: string, publishedDaysAgo = 10, extra: Partial<ReleaseLike> = {}): ReleaseLike => ({
  tag_name: `v${version}`,
  published_at: daysAgo(publishedDaysAgo),
  draft: false,
  prerelease: true,
  ...extra,
})

/** Call the selector with the fixed clock and overridable inputs. */
const select = (overrides: {
  readonly releases?: readonly ReleaseLike[] | null
  readonly stableVersion?: string | undefined
  readonly minAgeDays?: number
  readonly hold?: ReadonlySet<string>
} = {}): StableCandidate | undefined => selectStableCandidate({
  releases: 'releases' in overrides ? overrides.releases : [],
  stableVersion: 'stableVersion' in overrides ? overrides.stableVersion : '0.1.82',
  minAgeDays: overrides.minAgeDays ?? 7,
  hold: overrides.hold ?? new Set<string>(),
  now: NOW,
})

describe('compareVersions', () => {
  it('compares numeric segments and ignores a prerelease suffix', () => {
    expect(compareVersions('0.1.86', '0.1.86')).toBe(0)
    expect(compareVersions('0.1.86-rc.1', '0.1.86')).toBe(0)
    expect(compareVersions('0.1.86', '0.1.85')).toBeGreaterThan(0)
    expect(compareVersions('0.1.85', '0.1.86')).toBeLessThan(0)
    expect(compareVersions('0.2.0', '0.1.99')).toBeGreaterThan(0)
  })
})

describe('isMature', () => {
  it('includes exactly seven days and excludes one millisecond less', () => {
    expect(isMature(daysAgo(7), 7, NOW)).toBe(true)
    expect(isMature(new Date(NOW - 7 * DAY_MS + 1).toISOString(), 7, NOW)).toBe(false)
  })

  it('treats an invalid date as immature', () => {
    expect(isMature('not-a-date', 7, NOW)).toBe(false)
  })
})

describe('selectStableCandidate', () => {
  it('picks the highest version when several are mature', () => {
    const candidate = select({
      releases: [release('0.1.85', 8), release('0.1.86', 7)],
    })
    expect(candidate).toEqual({ version: '0.1.86', releaseDate: daysAgo(7), source: 'github-release' })
  })

  it('skips held versions and falls back to the next highest', () => {
    const candidate = select({
      releases: [release('0.1.85', 8), release('0.1.86', 8)],
      hold: new Set(['0.1.86']),
    })
    expect(candidate?.version).toBe('0.1.85')
  })

  it('skips candidates at or below the current stable', () => {
    const candidate = select({
      stableVersion: '0.1.85',
      releases: [release('0.1.84', 9), release('0.1.85', 8)],
    })
    expect(candidate).toBeUndefined()
  })

  it('includes a release at exactly seven days', () => {
    const candidate = select({ releases: [release('0.1.86', 7)] })
    expect(candidate?.version).toBe('0.1.86')
  })

  it('skips a release one millisecond short of seven days', () => {
    const releases = [{ tag_name: 'v0.1.86', published_at: new Date(NOW - 7 * DAY_MS + 1).toISOString(), draft: false }]
    expect(select({ releases })).toBeUndefined()
  })

  it('skips draft releases', () => {
    const candidate = select({
      releases: [release('0.1.87', 10, { draft: true }), release('0.1.86', 10)],
    })
    expect(candidate?.version).toBe('0.1.86')
  })

  it('skips tags with suffixes or without the v prefix', () => {
    expect(select({ releases: [release('0.1.87-rc.1', 10), release('0.1.87.1', 10), { tag_name: '0.1.87', published_at: daysAgo(10), draft: false }] }))
      .toBeUndefined()
  })

  it('still selects a release marked prerelease', () => {
    const candidate = select({ releases: [release('0.1.87', 10, { prerelease: true })] })
    expect(candidate?.version).toBe('0.1.87')
    expect(candidate?.source).toBe('github-release')
  })

  it('skips releases with a missing or invalid published_at', () => {
    const releases = [
      { tag_name: 'v0.1.87', draft: false },
      { tag_name: 'v0.1.86', published_at: 'not-a-date', draft: false },
    ]
    expect(select({ releases })).toBeUndefined()
  })

  it('selects the highest version when stable is not initialized', () => {
    const candidate = select({
      stableVersion: undefined,
      releases: [release('0.1.85', 9), release('0.1.86', 8)],
    })
    expect(candidate?.version).toBe('0.1.86')
  })

  it('returns undefined when no release qualifies', () => {
    expect(select({ releases: [release('0.1.86', 6)] })).toBeUndefined()
    expect(select({ releases: [] })).toBeUndefined()
    expect(select({ releases: null })).toBeUndefined()
  })
})

describe('the shipped hold list', () => {
  // 真实发布历史（2026-12-07 核对 GitHub Releases）。0.1.84 的发布日期比 0.1.87 早一天：
  // 若不 hold，12-13 会先把缺少安装落点修复的 0.1.84 提升到 stable，稳定用户随后
  // 由旧更新器升到 0.1.87，安装落点缺陷会真实发生。这里用真实日期钉住该回归。
  const releases: ReleaseLike[] = [
    { tag_name: 'v0.1.87', published_at: '2026-12-07T14:24:08Z', draft: false, prerelease: true },
    { tag_name: 'v0.1.86', published_at: '2026-12-06T16:04:06Z', draft: false, prerelease: true },
    { tag_name: 'v0.1.85', published_at: '2026-12-06T15:01:37Z', draft: false, prerelease: true },
    { tag_name: 'v0.1.84', published_at: '2026-12-06T10:18:57Z', draft: false, prerelease: true },
    { tag_name: 'v0.1.83', published_at: '2026-12-05T19:08:23Z', draft: false, prerelease: true },
  ]
  const selectAt = (iso: string): StableCandidate | undefined => selectStableCandidate({
    releases, stableVersion: '0.1.82', minAgeDays: 7, hold: STABLE_HOLD, now: Date.parse(iso),
  })

  it('never promotes a build without the install-landing fix', () => {
    expect(selectAt('2026-12-13T12:00:00Z')).toBeUndefined()
    expect(selectAt('2026-12-14T00:00:00Z')).toBeUndefined()
  })

  it('promotes the first fixed build once it is mature', () => {
    expect(selectAt('2026-12-15T00:00:00Z')?.version).toBe('0.1.87')
  })
})
