import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../../release/verify-release-notes.mjs', import.meta.url))

// 固定一组分组，让门禁不依赖宿主仓库的真实 tag/历史（CI 默认浅克隆无 tag）。
// 这样「漏掉分组」检查在本地与 CI 都确定性地生效。
const SCOPES = 'desktop,release,gates'

/** Run the gate against a temporary changelog and return its exit status and output. */
function run(section: string): { status: number; output: string } {
  const directory = mkdtempSync(join(tmpdir(), 'release-notes-'))
  const changelog = join(directory, 'CHANGELOG.md')
  writeFileSync(changelog, section)
  try {
    const result = spawnSync(process.execPath, [script, '--version', '0.1.87', '--changelog', changelog, '--scopes', SCOPES], { encoding: 'utf8' })
    return { status: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const known = '### 已知边界\n\n- 仅 Windows x64。\n'

describe('verify-release-notes', () => {
  it('rejects a section copied from PR titles', () => {
    const result = run(`## 0.1.87（2026-12-07）\n\n### 修复\n\n- **desktop**：install in-app updates into the running directory (#31)\n\n${known}`)
    expect(result.status).toBe(1)
    expect(result.output).toContain('PR 编号')
  })

  it('rejects a section without the known-boundaries part', () => {
    const result = run('## 0.1.87（2026-12-07）\n\n### 修复\n\n- **desktop**：应用内更新装回运行目录。\n')
    expect(result.status).toBe(1)
    expect(result.output).toContain('已知边界')
  })

  it('rejects a section that drops a user-facing group', () => {
    const result = run(`## 0.1.87（2026-12-07）\n\n### 修复\n\n- **desktop**：应用内更新装回运行目录。\n\n${known}`)
    expect(result.status).toBe(1)
    expect(result.output).toContain('漏掉变更分组')
  })

  it('accepts a rewritten section that covers every group', () => {
    const result = run([
      '## 0.1.87（2026-12-07）', '',
      '### 修复', '',
      '- **desktop**：应用内更新装回正在运行的目录。',
      '- **release**：提升前校验 feed 签名。',
      '- **gates**：支持带注释的 JSONC 配置。', '',
      known,
    ].join('\n'))
    expect(result.status).toBe(0)
  })
})
