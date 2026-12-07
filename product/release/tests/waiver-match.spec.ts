/**
 * 品牌豁免匹配守卫。
 *
 * 两个方向都必须 fail-closed：
 *   · 上游改名 → 豁免不再命中，新路径命中必须成为未登记违规（不能因前缀宽松而放过）；
 *   · 上游清掉文案 → 豁免留在台账里没人清理，必须被识别为陈旧。
 * 同时拒绝目录前缀：整包豁免会让「逐条复核」失效。
 */
import { describe, expect, it } from 'vitest'
import { isFilePrefix, matchAcceptedHits, staleWaivers } from '../../gates/waiver-match.mjs'

const entry = (prefix: string, rule = 'product-name', extra: object = {}) => ({ prefix, rule, reason: 'test', owner: 'test', reviewBy: '2027-01-01', ...extra })

describe('isFilePrefix', () => {
  it('accepts concrete files and rejects directories', () => {
    expect(isFilePrefix('dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js')).toBe(true)
    expect(isFilePrefix('dsh/node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml')).toBe(true)
    expect(isFilePrefix('dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-account/')).toBe(false)
    expect(isFilePrefix('dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-account')).toBe(false)
    expect(isFilePrefix('')).toBe(false)
  })
})

describe('matchAcceptedHits', () => {
  const entries = [entry('dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js')]

  it('accepts only the registered file and rule', () => {
    const hits = [
      { name: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', rule: 'product-name' },
      { name: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', rule: 'artifact-prefix' },
      { name: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', rule: 'product-name' },
    ]
    const result = matchAcceptedHits(hits, entries)
    expect(result.accepted).toHaveLength(1)
    expect(result.violations).toEqual([hits[1], hits[2]])
    expect([...result.used]).toEqual([0])
  })

  it('treats a renamed upstream file as an unregistered violation', () => {
    const hits = [{ name: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.mjs', rule: 'product-name' }]
    const result = matchAcceptedHits(hits, entries)
    expect(result.accepted).toEqual([])
    expect(result.violations).toEqual(hits)
  })

  it('does not accept a prefix that is a string prefix of another file name', () => {
    const hits = [{ name: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js.map', rule: 'product-name' }]
    const result = matchAcceptedHits(hits, entries)
    // 精确文件名后缀（.js.map 是另一文件）必须另行登记，不能顺带被 .js 条目放过。
    expect(result.violations).toHaveLength(1)
  })
})

describe('staleWaivers', () => {
  it('flags waivers whose file is scanned but produces no hit', () => {
    const entries = [
      entry('dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js'),
      entry('dsh/node_modules/@deepseek-ai/dsh-web-app/lib/cleaned.js'),
    ]
    const used = new Set([0])
    const sources = ['dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/cleaned.js']
    expect(staleWaivers(entries, used, sources)).toEqual([entries[1]])
  })

  it('does not flag waivers whose file is absent from this scan', () => {
    const entries = [entry('dsh/node_modules/@deepseek-ai/dsh-web-app/lib/absent.js')]
    expect(staleWaivers(entries, new Set(), ['dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js'])).toEqual([])
  })
})
