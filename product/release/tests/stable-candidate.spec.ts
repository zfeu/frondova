import { describe, expect, it } from 'vitest'
import { compareVersions, isMature, selectStableCandidate } from '../stable-candidate.mjs'
import type { ReleaseLike, StableCandidate } from '../stable-candidate.mjs'

/** Fixed clock so maturity boundaries never depend on the machine's current time. */
const NOW = Date.parse('2026-12-20T00:00:00.000Z')
const DAY_MS = 86_400_000

/** ISO timestamp for `days` days before the fixed clock. */
const daysAgo = (days: number): string => new Date(NOW - days * DAY_MS).toISOString()

/** Minimal GitHub Release-like record. */
const release = (version: string, publishedDaysAgo = 10, extra: Record<string, unknown> = {}): ReleaseLike => ({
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
