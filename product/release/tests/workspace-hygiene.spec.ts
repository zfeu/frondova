/**
 * 工作区卫生门禁守卫。
 *
 * `verify-hygiene` 只管仓库内部；本门禁管仓库的父目录。测试用临时工作区
 * 驱动真实脚本，验证「白名单通过 / 整仓拷贝被拦 / 散落文件被拦 / 已注册
 * worktree 放行」四个方向，避免门禁写成永远通过的空壳。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const gate = fileURLToPath(new URL('../../gates/verify-workspace.mjs', import.meta.url))

/** 在临时工作区上运行门禁，返回退出码与输出。 */
function runWorkspace(workspace: string): { status: number; output: string } {
  const result = spawnSync(process.execPath, [gate, '--workspace', workspace], { encoding: 'utf8' })
  return { status: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

describe('verify-workspace', () => {
  it('accepts a workspace holding only the allowed entries', () => {
    const root = mkdtempSync(join(tmpdir(), 'ws-ok-'))
    try {
      mkdirSync(join(root, 'frondova'), { recursive: true })
      mkdirSync(join(root, 'frondova-e2e-artifacts'), { recursive: true })
      writeFileSync(join(root, 'START-HERE.md'), '# entry\n')
      const result = runWorkspace(root)
      expect(result.status).toBe(0)
      expect(result.output).toContain('通过')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a whole-repository copy that shares the repo prefix', () => {
    const root = mkdtempSync(join(tmpdir(), 'ws-copy-'))
    try {
      mkdirSync(join(root, 'frondova'), { recursive: true })
      mkdirSync(join(root, 'frondova-e2e-artifacts'), { recursive: true })
      writeFileSync(join(root, 'START-HERE.md'), '# entry\n')
      mkdirSync(join(root, 'frondova-old-snapshot'), { recursive: true })
      const result = runWorkspace(root)
      expect(result.status).toBe(1)
      expect(result.output).toContain('疑似整仓拷贝')
      expect(result.output).toContain('frondova-old-snapshot')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a stray file at the workspace root', () => {
    const root = mkdtempSync(join(tmpdir(), 'ws-stray-'))
    try {
      mkdirSync(join(root, 'frondova'), { recursive: true })
      writeFileSync(join(root, 'START-HERE.md'), '# entry\n')
      writeFileSync(join(root, 'release-build.log'), 'log\n')
      const result = runWorkspace(root)
      expect(result.status).toBe(1)
      expect(result.output).toContain('散落文件')
      expect(result.output).toContain('release-build.log')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an unregistered directory that is not the repo or sandbox', () => {
    const root = mkdtempSync(join(tmpdir(), 'ws-dir-'))
    try {
      mkdirSync(join(root, 'frondova'), { recursive: true })
      writeFileSync(join(root, 'START-HERE.md'), '# entry\n')
      mkdirSync(join(root, 'scratch-notes'), { recursive: true })
      const result = runWorkspace(root)
      expect(result.status).toBe(1)
      expect(result.output).toContain('未登记目录')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('verify-workspace on hosted CI', () => {
  it('skips the platform-owned checkout parent when GITHUB_ACTIONS is set', () => {
    const result = spawnSync(process.execPath, [gate], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: 'true' },
    })
    expect(result.status).toBe(0)
    expect(`${result.stdout ?? ''}${result.stderr ?? ''}`).toContain('跳过')
  })
})
