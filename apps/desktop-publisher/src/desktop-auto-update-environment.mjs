/** Resolve the Desktop auto-update channel and its Tencent COS destination. */

import { valid } from 'semver'

/** Environment variable that selects the Desktop update deployment. */
export const DESKTOP_AUTO_UPDATE_ENV = 'DSH_DESKTOP_AUTO_UPDATE_ENV'

/**
 * Resolve the channel embedded in the installer; omitted local settings default to stable.
 * @param {NodeJS.ProcessEnv} env Packaging or upload settings.
 * @returns {'nightly' | 'stable' | 'develop'} Validated channel.
 */
export function resolveDesktopUpdateChannel(env) {
  const channel = env.DSH_DESKTOP_UPDATE_CHANNEL || 'stable'
  if (channel !== 'nightly' && channel !== 'stable' && channel !== 'develop') throw new Error('desktop auto-update: invalid update channel')
  return channel
}

const UPDATE_ENVIRONMENTS = {
  test: {
    originEnvName: 'DOWNLOAD_TEST_ORIGIN',
    fixedOrigin: undefined,
    bucketEnvName: 'DOWNLOAD_TEST_COS_BUCKET',
    secretIdEnvName: 'DOWNLOAD_TEST_COS_SECRET_ID',
    secretKeyEnvName: 'DOWNLOAD_TEST_COS_SECRET_KEY',
  },
  production: {
    // 产品更新源由部署方提供，不再指向上游域名。`DOWNLOAD_PROD_ORIGIN` 是唯一真源；
    // 未配置时明确失败，避免任何回落到上游地址的路径（去化硬要求）。
    originEnvName: 'DOWNLOAD_PROD_ORIGIN',
    fixedOrigin: undefined,
    bucketEnvName: 'DOWNLOAD_PROD_COS_BUCKET',
    secretIdEnvName: 'DOWNLOAD_PROD_COS_SECRET_ID',
    secretKeyEnvName: 'DOWNLOAD_PROD_COS_SECRET_KEY',
  },
}

const UPDATE_TARGETS = new Set(['mac-arm64', 'mac-x64', 'win-x64'])

/**
 * Name the fixed installer object shared by uploading and cache refresh.
 * @param {'mac-arm64' | 'mac-x64' | 'win-x64'} target Supported Desktop target.
 * @returns {string} Fixed download filename.
 */
export function desktopLatestInstallerFilename(target) {
  if (!UPDATE_TARGETS.has(target)) throw new Error(`desktop upload: unsupported target ${target}`)
  const windows = target === 'win-x64'
  return `dsh-latest-${windows ? 'windows' : 'macos'}-${target === 'mac-arm64' ? 'arm64' : 'x64'}.${windows ? 'exe' : 'dmg'}`
}

/**
 * Resolve the production website installer URL shared by approval, upload and purge.
 * @param {'mac-arm64' | 'mac-x64' | 'win-x64'} target Supported Desktop target.
 * @returns {string} Fixed production download URL.
 */
export function desktopWebsiteInstallerUrl(target, env = process.env) {
  const { origin, basePath } = httpsBase(requiredEnvironmentValue(env, UPDATE_ENVIRONMENTS.production.originEnvName), UPDATE_ENVIRONMENTS.production.originEnvName)
  return `${origin}${basePath}/desktop/${desktopLatestInstallerFilename(target)}`
}

/**
 * Resolve the update deployment, defaulting local release work to test.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @returns {'test' | 'production'} Validated deployment name.
 */
export function resolveDesktopAutoUpdateEnvironment(env) {
  const value = env[DESKTOP_AUTO_UPDATE_ENV]?.trim() || 'test'
  if (value !== 'test' && value !== 'production') {
    throw new Error(`desktop auto-update: ${DESKTOP_AUTO_UPDATE_ENV} must be "test" or "production"`)
  }
  return value
}

/**
 * Resolve one supported platform and architecture to its update directory.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {'mac-arm64' | 'mac-x64' | 'win-x64' | 'linux-x64'} Update target directory.
 */
export function resolveDesktopAutoUpdateTarget(platform, arch) {
  const os = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : platform
  const target = `${os}-${arch}`
  if (target !== 'linux-x64' && !UPDATE_TARGETS.has(target)) {
    throw new Error(`desktop auto-update: unsupported target ${target}`)
  }
  return target
}

/**
 * Return the local completion record filename for one packaged target.
 * @param {'mac-arm64' | 'mac-x64' | 'win-x64' | 'linux-x64'} target - Supported release target.
 * @returns {string} Filename stored beside electron-builder artifacts.
 */
export function desktopBuildRecordFilename(target) {
  if (target !== 'linux-x64' && !UPDATE_TARGETS.has(target)) {
    throw new Error(`desktop auto-update: unsupported target ${target}`)
  }
  return `${target}-release.json`
}

/**
 * Return the electron-builder channel metadata filename for an application version.
 * @param {string} version - Desktop semantic version.
 * @param {NodeJS.Platform} platform - Target platform.
 * @param {'nightly' | 'stable' | 'develop'} channel - Selected channel; omitted means stable.
 * @returns {string} Channel metadata filename emitted for the target.
 */
export function desktopUpdateMetadataFilename(version, platform, channel = 'stable') {
  if (valid(version) === null) {
    throw new Error(`desktop auto-update: invalid Desktop version ${JSON.stringify(version)}`)
  }
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
    throw new Error(`desktop auto-update: unsupported metadata platform ${platform}`)
  }
  resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: channel })
  return `${channel}${{ darwin: '-mac', linux: '-linux', win32: '' }[platform]}.yml`
}

/**
 * Read one required release setting without accepting whitespace-only values.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @param {string} name - Environment variable to read.
 * @returns {string} Trimmed setting.
 */
export function requiredEnvironmentValue(env, name) {
  const value = env[name]?.trim()
  if (value === undefined || value === '') {
    throw new Error(`desktop auto-update: ${name} must be set to a non-empty value`)
  }
  return value
}

/**
 * Normalize an HTTPS base URL into origin + path.
 *
 * 两种合法形态：
 *   - **裸 origin**（`https://cdn.example.com`）→ COS 风格，feed 走
 *     `<origin>/<prefix>/<channel>.yml`，对象 key 分目录。
 *   - **带路径的基址**（`https://cnb.cool/<组>/<仓>/-/releases/download/latest`）→
 *     平铺风格：Release 附件名不能含 `/`，因此 feed 直接是 `<base>/<channel>.yml`。
 *
 * 凭据、查询串、片段一律拒绝（更新器按固定路径拼接，任何动态参数都会破坏缓存与
 * 差分下载）；结尾斜杠归一化。
 * @param {string} value - Candidate base URL.
 * @param {string} name - Environment variable used in diagnostics.
 * @returns {{ origin: string, basePath: string }} Normalized origin and path ('' for a bare origin).
 */
export function httpsBase(value, name) {
  let parsed
  try {
    parsed = new URL(value)
  }
  catch {
    throw new Error(`desktop auto-update: ${name} must be an absolute HTTPS URL`)
  }
  if (parsed.protocol !== 'https:'
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== '') {
    throw new Error(`desktop auto-update: ${name} must be an absolute HTTPS URL without credentials, query, or fragment`)
  }
  const basePath = parsed.pathname.replace(/\/+$/u, '')
  return { origin: parsed.origin, basePath: basePath === '/' ? '' : basePath }
}

/**
 * Whether this build should enable the in-app updater.
 *
 * 更新源与签名解耦，但**不强制**：只有同时满足两条才启用，否则返回 false
 * （publish 变 null，不生成 latest.yml）——这样"打包但不配更新源"仍是合法场景。
 *
 *   1. `DSH_DESKTOP_AUTO_UPDATE_FEED` 不是 '0'（显式关闭开关）；
 *   2. 所选部署的 origin 环境变量已配置（test → DOWNLOAD_TEST_ORIGIN，
 *      production → DOWNLOAD_PROD_ORIGIN）。
 *
 * 显式把开关设为 '1' 时，即使 origin 未配置也启用，让配置错误以"缺少 origin"
 * 的明确报错暴露，而不是静默不生成 feed。
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {boolean} 是否启用应用内自动更新。
 */
export function resolveDesktopAutoUpdateEnabled(env) {
  const flag = env.DSH_DESKTOP_AUTO_UPDATE_FEED?.trim()
  if (flag !== undefined && flag !== '' && !['0', '1'].includes(flag)) {
    throw new Error('desktop auto-update: DSH_DESKTOP_AUTO_UPDATE_FEED must be 0 or 1')
  }
  if (flag === '0') return false
  if (flag === '1') return true
  // 未显式指定：配置了 origin 才启用。
  const environment = resolveDesktopAutoUpdateEnvironment(env)
  const originEnvName = UPDATE_ENVIRONMENTS[environment].originEnvName
  return typeof env[originEnvName] === 'string' && env[originEnvName].trim() !== ''
}

/**
 * Resolve the public updater URL and object prefixes for one release target.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {{ environment: 'test' | 'production', channel: 'nightly' | 'stable' | 'develop', target: 'mac-arm64' | 'mac-x64' | 'win-x64' | 'linux-x64', origin: string, publicUrl: string, keyPrefix: string, binaryKeyPrefix: string }} Resolved updater configuration.
 * @throws {Error} When the test deployment lacks a valid HTTPS origin or a 32-character lowercase hexadecimal release ID.
 */
export function resolveDesktopAutoUpdateConfig(env, platform, arch) {
  const channel = resolveDesktopUpdateChannel(env)
  const environment = resolveDesktopAutoUpdateEnvironment(env)
  const target = resolveDesktopAutoUpdateTarget(platform, arch)
  const deployment = UPDATE_ENVIRONMENTS[environment]
  const { originEnvName } = deployment
  if (originEnvName === undefined) throw new Error('desktop auto-update: selected deployment has no origin')
  const { origin, basePath } = httpsBase(requiredEnvironmentValue(env, originEnvName), originEnvName)
  // 带路径的基址 = 平铺模式（如 CNB Release 附件）：附件名不能含 '/'，因此不拼目录前缀。
  const flat = basePath !== ''
  let releasePrefix = 'dsh-desk'
  if (environment === 'test') {
    const releaseId = requiredEnvironmentValue(env, 'DOWNLOAD_TEST_RELEASE_ID')
    if (!/^[a-f0-9]{32}$/u.test(releaseId)) {
      throw new Error('desktop auto-update: DOWNLOAD_TEST_RELEASE_ID must contain 32 lowercase hexadecimal characters')
    }
    releasePrefix += `/${releaseId}`
  }
  const keyPrefix = flat ? '' : `${releasePrefix}/feeds/${target}`
  return {
    environment,
    channel,
    target,
    origin,
    basePath,
    flat,
    keyPrefix,
    binaryKeyPrefix: flat ? '' : `${releasePrefix}/bin/${target}${channel === 'nightly' ? '' : `/${channel}`}`,
    publicUrl: flat ? `${origin}${basePath}/` : `${origin}/${keyPrefix}/`,
  }
}

/**
 * Resolve the public updater URL and private COS destination for one upload target.
 * @param {NodeJS.ProcessEnv} env - Upload environment.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {{ environment: 'test' | 'production', channel: 'nightly' | 'stable' | 'develop', target: 'mac-arm64' | 'mac-x64' | 'win-x64' | 'linux-x64', origin: string, publicUrl: string, keyPrefix: string, binaryKeyPrefix: string, bucket: string, secretIdEnvName: string, secretKeyEnvName: string }} Resolved upload configuration.
 * @throws {Error} When the selected deployment lacks a bucket or valid updater configuration.
 */
export function resolveDesktopUploadConfig(env, platform, arch) {
  const update = resolveDesktopAutoUpdateConfig(env, platform, arch)
  if (update.target === 'linux-x64' && (update.channel !== 'nightly' || update.environment !== 'test')) throw /* plain-error: The packaging CLI reports invalid publication settings and exits. */ new Error(`desktop upload: unsupported target ${update.target} outside the test nightly feed`)
  if (update.flat) {
    throw new Error('desktop auto-update: COS upload requires a bare HTTPS origin; a base URL with a path is a flat (non-COS) feed')
  }
  const deployment = UPDATE_ENVIRONMENTS[update.environment]
  return {
    ...update,
    bucket: requiredEnvironmentValue(env, deployment.bucketEnvName),
    secretIdEnvName: deployment.secretIdEnvName,
    secretKeyEnvName: deployment.secretKeyEnvName,
  }
}
