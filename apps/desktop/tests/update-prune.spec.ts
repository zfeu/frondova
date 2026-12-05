import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { pruneStaleUpdateCache } from '../src/updates/electron-updater/prune.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(fileName?: string): Promise<{ cacheRoot: string; cacheDirName: string; logs: string; root: string }> {
  const base = await mkdtemp(join(tmpdir(), 'update-prune-'))
  roots.push(base)
  const cacheRoot = join(base, 'cache')
  const cacheDirName = 'frondova-updater'
  const root = join(cacheRoot, cacheDirName)
  const logs = join(base, 'logs')
  await mkdir(join(root, 'pending'), { recursive: true })
  await mkdir(join(root, 'installer-logs'), { recursive: true })
  await writeFile(join(root, 'installer-logs', 'keep.log'), 'keep')
  await writeFile(join(root, 'installer.exe'), 'installer')
  await writeFile(join(root, 'current.blockmap'), 'blockmap')
  if (fileName !== undefined) {
    await writeFile(join(root, 'pending', fileName), 'package')
    await writeFile(join(root, 'pending', 'update-info.json'), JSON.stringify({ fileName }))
  } else {
    await writeFile(join(root, 'pending', 'partial'), 'partial')
  }
  return { cacheRoot, cacheDirName, logs, root }
}

it('removes a cached installer whose version is not newer than the running app', async () => {
  const f = await fixture('Frondova-0.1.46-win-x64.exe')
  await pruneStaleUpdateCache({ cacheRoot: f.cacheRoot, cacheDirName: f.cacheDirName, currentVersion: '0.1.46', logDirectory: f.logs })
  expect(existsSync(join(f.root, 'pending'))).toBe(false)
  expect(existsSync(join(f.root, 'installer.exe'))).toBe(false)
  expect(existsSync(join(f.root, 'current.blockmap'))).toBe(false)
  expect(await readFile(join(f.root, 'installer-logs', 'keep.log'), 'utf8')).toBe('keep')
})

it('keeps a downloaded update for a version newer than the running app', async () => {
  const f = await fixture('Frondova-0.1.47-win-x64.exe')
  await pruneStaleUpdateCache({ cacheRoot: f.cacheRoot, cacheDirName: f.cacheDirName, currentVersion: '0.1.46', logDirectory: f.logs })
  expect(existsSync(join(f.root, 'pending', 'Frondova-0.1.47-win-x64.exe'))).toBe(true)
  expect(existsSync(join(f.root, 'installer.exe'))).toBe(true)
})

it('cleans a handoff executable when no pending metadata exists', async () => {
  const f = await fixture()
  await pruneStaleUpdateCache({ cacheRoot: f.cacheRoot, cacheDirName: f.cacheDirName, currentVersion: '0.1.46', logDirectory: f.logs })
  expect(existsSync(join(f.root, 'pending'))).toBe(false)
  expect(existsSync(join(f.root, 'installer.exe'))).toBe(false)
  expect(existsSync(join(f.root, 'current.blockmap'))).toBe(false)
  expect(existsSync(join(f.root, 'installer-logs', 'keep.log'))).toBe(true)
})

it('leaves an unparseable pending package for the updater to validate', async () => {
  const f = await fixture('unexpected-name.bin')
  await pruneStaleUpdateCache({ cacheRoot: f.cacheRoot, cacheDirName: f.cacheDirName, currentVersion: '0.1.46', logDirectory: f.logs })
  expect(existsSync(join(f.root, 'pending', 'unexpected-name.bin'))).toBe(true)
  expect(existsSync(join(f.root, 'installer.exe'))).toBe(true)
})
