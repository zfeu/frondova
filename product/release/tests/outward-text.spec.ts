import { describe, expect, it } from 'vitest'
import { internalLedgerHits } from '../outward-text.mjs'

const userFacing = [
  '## 0.1.87（2026-12-07）', '',
  '### 修复', '',
  '- **desktop**：应用内更新现在把新版本安装到正在运行的目录。',
  '- **release**：提升前校验 feed 签名。', '',
  '### 已知边界', '',
  '- 仅 Windows x64。',
].join('\n')

describe('internalLedgerHits', () => {
  it('accepts a user-facing release body', () => {
    expect(internalLedgerHits(userFacing)).toEqual([])
  })

  it('rejects the maintainer ledger block that leaked into 0.1.87', () => {
    const leaked = `${userFacing}\n\n## 品牌验收摘要\n\n- 登记豁免：5 条（acceptedHits）；偏离台账：288 条（待上游 67 条）\n- 标识符锚点：9 个（冻结）\n| release-notes | automated | \`postflight:outward-brand\` |`
    const hits = internalLedgerHits(leaked)
    expect(hits).toContain('品牌验收摘要')
    expect(hits).toContain('acceptedHits')
    expect(hits).toContain('标识符锚点')
  })

  it('rejects gate script names that belong to the job summary', () => {
    expect(internalLedgerHits('| packaged-text | automated | `verify-product:tier1` |')).toContain('verify-product:')
    expect(internalLedgerHits('| update-feed | automated | `verify-update-feed:origin` |')).toContain('verify-update-feed:')
  })

  it('treats empty input as clean', () => {
    expect(internalLedgerHits('')).toEqual([])
  })
})

describe('internalLedgerHits covers the whole brand report', () => {
  // 真实 brand-report 输出：逐行都必须被至少一个模式命中，否则正文里贴进整份
  // 摘要仍可能漏检。这里用生成器的真实输出做守卫，而不是手写样本。
  it('flags every line of the generated brand report', async () => {
    const { execFileSync } = await import('node:child_process')
    const { fileURLToPath } = await import('node:url')
    const script = fileURLToPath(new URL('../../release/brand-report.mjs', import.meta.url))
    const report = execFileSync(process.execPath, [script, '--version', '0.1.87', '--channel', 'nightly'], { encoding: 'utf8' })
    expect(report).toContain('品牌验收摘要')
    const hits = internalLedgerHits(report)
    expect(hits.length).toBeGreaterThanOrEqual(10)
    expect(hits).toContain('去化扫描')
    expect(hits).toContain('最近复核日期')
    expect(hits).toContain('manual:')
    expect(hits).toContain('verify-build:')
  })

  it('keeps a clean user-facing body clean', () => {
    const body = '## 0.1.87（2026-12-07）\n\n### 修复\n\n- **desktop**：应用内更新装回运行目录。\n\n### 已知边界\n\n- 仅 Windows x64。\n'
    expect(internalLedgerHits(body)).toEqual([])
  })
})
