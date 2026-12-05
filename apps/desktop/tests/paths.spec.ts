import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applyProductHome, resolveDesktopUserData } from '../src/paths.ts'

describe('resolveDesktopUserData', () => {
  it('keeps the product-owned directory without an override', () => {
    expect(resolveDesktopUserData('C:\\Users\\example\\AppData\\Roaming')).toBe(
      join('C:\\Users\\example\\AppData\\Roaming', 'frondova', 'desktop'),
    )
  })

  it('uses an absolute --user-data-dir override', () => {
    expect(resolveDesktopUserData('C:\\appdata', 'D:\\isolated\\profile')).toBe(resolve('D:\\isolated\\profile'))
  })

  it('resolves a relative override against the working directory', () => {
    expect(resolveDesktopUserData('C:\\appdata', 'tmp\\profile')).toBe(resolve('tmp\\profile'))
  })

  it('ignores a blank override', () => {
    expect(resolveDesktopUserData('C:\\appdata', '   ')).toBe(join('C:\\appdata', 'frondova', 'desktop'))
  })
})

describe('applyProductHome', () => {
  it('honors an explicit DSH_HOME', () => {
    vi.stubEnv('DSH_HOME', 'D:\\explicit-home')
    expect(applyProductHome('C:\\appdata')).toBe('D:\\explicit-home')
    vi.unstubAllEnvs()
  })

  it('installs the product home under appData when DSH_HOME is unset', () => {
    vi.stubEnv('DSH_HOME', '')
    const home = applyProductHome('C:\\appdata')
    expect(home).toBe(join('C:\\appdata', 'frondova', 'home'))
    expect(process.env.DSH_HOME).toBe(home)
    vi.unstubAllEnvs()
  })
})
