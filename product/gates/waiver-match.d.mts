/**
 * 品牌豁免匹配与陈旧检测的类型声明。
 */
export interface AcceptedHit {
  prefix: string
  rule: string
  reason?: string
  owner?: string
  reviewBy?: string
  [key: string]: unknown
}

export interface ScanHit {
  name: string
  rule: string
  [key: string]: unknown
}

export function isFilePrefix(prefix: string): boolean

export function matchAcceptedHits(
  hits: readonly ScanHit[],
  entries: readonly AcceptedHit[],
): { accepted: { hit: ScanHit; entry: AcceptedHit }[]; violations: ScanHit[]; used: Set<number> }

export function staleWaivers(
  entries: readonly AcceptedHit[],
  used: ReadonlySet<number>,
  sourceNames: Iterable<string>,
): AcceptedHit[]
