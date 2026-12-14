import { describe, expect, it } from 'vitest'
import {
  desktopBuildRecordFilename,
  desktopWebsiteInstallerUrl,
  desktopUpdateMetadataFilename,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopAutoUpdateEnvironment,
  resolveDesktopAutoUpdateTarget,
  resolveDesktopUploadConfig,
} from '../src/desktop-auto-update-environment.mjs'

const RELEASE_ID = '0123456789abcdef0123456789abcdef'

describe('desktop auto-update environment', () => {
  it.each([undefined, 'test'])('requires a release ID for deployment %s', (deployment) => {
    const environment = { DSH_DESKTOP_AUTO_UPDATE_ENV: deployment, DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_COS_BUCKET: 'test-bucket' }
    expect(() => resolveDesktopAutoUpdateConfig(environment, 'win32', 'x64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
    expect(() => resolveDesktopUploadConfig(environment, 'win32', 'x64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
  })

  it.each(['', ' ', 'release-1', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32),
    '../feeds', '01234567-89ab-cdef-0123-456789abcdef', `${RELEASE_ID}/bin`])('rejects invalid test release ID %j', (id) => {
    const environment = { DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com', DOWNLOAD_TEST_RELEASE_ID: id }
    expect(() => resolveDesktopAutoUpdateConfig(environment, 'darwin', 'arm64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
  })

  it.each([['darwin', 'arm64', 'mac-arm64'], ['darwin', 'x64', 'mac-x64'], ['win32', 'x64', 'win-x64']] as const)
  ('uses one test release directory for %s %s feeds and binaries', (platform, arch, target) => {
    expect(resolveDesktopAutoUpdateConfig({ DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID }, platform, arch)).toMatchObject({
      publicUrl: `https://updates.example.com/dsh-desk/${RELEASE_ID}/feeds/${target}/`,
      keyPrefix: `dsh-desk/${RELEASE_ID}/feeds/${target}`,
      binaryKeyPrefix: `dsh-desk/${RELEASE_ID}/bin/${target}/stable`,
    })
  })

  it('defaults packages and uploads to the test deployment and stable channel', () => {
    expect(resolveDesktopAutoUpdateEnvironment({})).toBe('test')
    expect(resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64')).toEqual({
      environment: 'test', channel: 'stable',
      target: 'mac-arm64',
      origin: 'https://desktop-updates.example.com',
      basePath: '',
      flat: false,
      publicUrl: `https://desktop-updates.example.com/dsh-desk/${RELEASE_ID}/feeds/mac-arm64/`,
      keyPrefix: `dsh-desk/${RELEASE_ID}/feeds/mac-arm64`,
      binaryKeyPrefix: `dsh-desk/${RELEASE_ID}/bin/mac-arm64/stable`,
    })
    expect(resolveDesktopUploadConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
      DOWNLOAD_TEST_COS_BUCKET: 'test-download-bucket',
    }, 'darwin', 'arm64')).toMatchObject({
      bucket: 'test-download-bucket',
      secretIdEnvName: 'DOWNLOAD_TEST_COS_SECRET_ID',
      secretKeyEnvName: 'DOWNLOAD_TEST_COS_SECRET_KEY',
    })
  })

  it.each([undefined, RELEASE_ID, 'unused-test-value'])('keeps production paths independent of test release ID %s', (id) => {
    expect(resolveDesktopAutoUpdateConfig({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
      DOWNLOAD_PROD_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: id,
    }, 'win32', 'x64')).toMatchObject({
      environment: 'production',
      target: 'win-x64',
      publicUrl: 'https://updates.example.com/dsh-desk/feeds/win-x64/',
      binaryKeyPrefix: 'dsh-desk/bin/win-x64/stable',
    })
    expect(resolveDesktopUploadConfig({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
      DOWNLOAD_PROD_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_PROD_COS_BUCKET: 'production-download-bucket',
    }, 'win32', 'x64')).toMatchObject({
      bucket: 'production-download-bucket',
      secretIdEnvName: 'DOWNLOAD_PROD_COS_SECRET_ID',
      secretKeyEnvName: 'DOWNLOAD_PROD_COS_SECRET_KEY',
    })
  })

  it('requires the selected deployment origin for packages and bucket only for uploads', () => {
    expect(() => resolveDesktopAutoUpdateConfig({}, 'darwin', 'arm64'))
      .toThrow(/DOWNLOAD_TEST_ORIGIN/u)
    expect(resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64').publicUrl).toContain('/mac-arm64/')
    expect(() => resolveDesktopUploadConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64')).toThrow(/DOWNLOAD_TEST_COS_BUCKET/u)
    // production 未配置 origin 时先报 origin 缺失（origin 是唯一真源，无回落路径）。
    expect(() => resolveDesktopUploadConfig({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    }, 'win32', 'x64')).toThrow(/DOWNLOAD_PROD_ORIGIN/u)
    expect(() => resolveDesktopUploadConfig({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
      DOWNLOAD_PROD_ORIGIN: 'https://updates.example.com',
    }, 'win32', 'x64')).toThrow(/DOWNLOAD_PROD_COS_BUCKET/u)
  })

  it('rejects non-HTTPS or parameterized base URLs', () => {
    expect(() => resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'http://desktop-updates.example.com',
    }, 'darwin', 'arm64')).toThrow(/absolute HTTPS URL/u)
    expect(() => resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/x?token=1',
    }, 'darwin', 'arm64')).toThrow(/without credentials, query, or fragment/u)
  })

  it('uses a flat feed when the base URL carries a path', () => {
    const environment = {
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
      DOWNLOAD_PROD_ORIGIN: 'https://cnb.cool/frondova/desktop-releases/-/releases/download/latest',
    }
    const config = resolveDesktopAutoUpdateConfig(environment, 'win32', 'x64')
    expect(config.flat).toBe(true)
    expect(config.basePath).toBe('/frondova/desktop-releases/-/releases/download/latest')
    expect(config.keyPrefix).toBe('')
    expect(config.publicUrl).toBe('https://cnb.cool/frondova/desktop-releases/-/releases/download/latest/')
    // 平铺模式没有 COS 对象前缀：COS 上传必须显式拒绝，而不是产出错误的对象 key。
    expect(() => resolveDesktopUploadConfig({
      ...environment,
      DOWNLOAD_PROD_COS_BUCKET: 'bucket-1',
    }, 'win32', 'x64')).toThrow(/flat \(non-COS\) feed/u)
  })

  it('rejects unknown deployments and targets', () => {
    expect(() => resolveDesktopAutoUpdateEnvironment({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'staging',
    })).toThrow(/test.*production/u)
    // linux-x64 is a supported target in this product; only truly unknown platforms throw.
    expect(resolveDesktopAutoUpdateTarget('linux', 'x64')).toBe('linux-x64')
    expect(() => resolveDesktopAutoUpdateTarget('freebsd', 'x64')).toThrow(/unsupported target/u)
    expect(desktopBuildRecordFilename('linux-x64')).toBe('linux-x64-release.json')
    expect(() => desktopBuildRecordFilename('freebsd-x64' as 'mac-arm64')).toThrow(/unsupported target/u)
  })

  it('uses Stable metadata by default and Nightly only when selected', () => {
    expect(desktopUpdateMetadataFilename('1.2.3', 'darwin')).toBe('stable-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3-alpha.4', 'darwin')).toBe('stable-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3-beta.2', 'win32')).toBe('stable.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'darwin', 'nightly')).toBe('nightly-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3-beta.2', 'win32', 'nightly')).toBe('nightly.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux')).toBe('stable-linux.yml')
    expect(() => desktopUpdateMetadataFilename('not-semver', 'darwin')).toThrow(/invalid Desktop version/u)
    expect(() => desktopUpdateMetadataFilename('1.2.3', 'freebsd' as 'darwin')).toThrow(/unsupported metadata platform/u)
  })
})

it.each([
  ['mac-arm64', 'dsh-latest-macos-arm64.dmg'],
  ['mac-x64', 'dsh-latest-macos-x64.dmg'],
  ['win-x64', 'dsh-latest-windows-x64.exe'],
] as const)('uses the configured production origin for website target %s', (target, filename) => {
  expect(desktopWebsiteInstallerUrl(target, { DOWNLOAD_PROD_ORIGIN: 'https://updates.example.com' }))
    .toBe(`https://updates.example.com/desktop/${filename}`)
  // 未配置 origin 时明确失败，不回落到任何上游域名。
  expect(() => desktopWebsiteInstallerUrl(target, {})).toThrow(/DOWNLOAD_PROD_ORIGIN/u)
})

it.each([['darwin', 'arm64', 'mac-arm64', 'stable-mac.yml'], ['darwin', 'x64', 'mac-x64', 'stable-mac.yml'], ['win32', 'x64', 'win-x64', 'stable.yml']] as const)
('routes stable metadata and binaries separately for %s %s', (platform, arch, target, filename) => {
  const config = resolveDesktopAutoUpdateConfig({
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DOWNLOAD_PROD_ORIGIN: 'https://updates.example.com',
    DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
  }, platform, arch)
  expect(config.channel).toBe('stable')
  expect(config.keyPrefix).toBe(`dsh-desk/feeds/${target}`)
  expect(config.binaryKeyPrefix).toBe(`dsh-desk/bin/${target}/stable`)
  expect(desktopUpdateMetadataFilename('1.0.0', platform, config.channel)).toBe(filename)
  expect(() => resolveDesktopAutoUpdateConfig({ DSH_DESKTOP_UPDATE_CHANNEL: 'latest' }, platform, arch)).toThrow(/channel/u)
})
