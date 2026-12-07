import { describe, expect, it } from 'vitest'
import { pinUpdateInstallDirectory } from '../src/updates/electron-updater/install-directory.ts'

describe('pinUpdateInstallDirectory', () => {
  it('pins the installer to the directory of the running executable', () => {
    const updater: { installDirectory?: string } = {}
    expect(pinUpdateInstallDirectory(updater, 'C:\\Temp\\frondova-084-086\\Frondova\\Frondova.exe')).toBe('C:\\Temp\\frondova-084-086\\Frondova')
    expect(updater.installDirectory).toBe('C:\\Temp\\frondova-084-086\\Frondova')
  })

  it('accepts a forward-slash executable path', () => {
    const updater: { installDirectory?: string } = {}
    expect(pinUpdateInstallDirectory(updater, 'E:/apps/Frondova/Frondova.exe')).toBe('E:/apps/Frondova')
  })

  it('refuses a path without a directory component', () => {
    expect(() => pinUpdateInstallDirectory({}, 'Frondova.exe')).toThrow(/cannot derive/u)
  })
})
