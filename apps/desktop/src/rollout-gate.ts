/**
 * 更新投放门禁：消费发布侧签名的 rollout 配置（比例/渠道/kill switch）。
 *
 * 安全与可用性：
 * - 配置必须 Ed25519 验签；配置缺失/无效/验签失败一律放行（fail-safe），避免控制面故障阻断更新。
 * - 只对配置声明的 targetVersion 生效；其他版本（如紧急修复）不受旧配置影响。
 * - 分桶基于本机安装 ID，稳定且不包含用户身份。
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyReleaseSignature } from './updates/release-signature.ts'

const CONFIG = 'rollout.json'
const INSTALL_ID = 'install-id'
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

export interface RolloutConfig {
  readonly schemaVersion: 1
  readonly channel: string
  readonly targetVersion: string
  readonly enabled: boolean
  readonly percent: number
  readonly updatedAt: string
}

export type RolloutReason = 'disabled' | 'bucket' | 'config-missing' | 'config-invalid' | 'signature-invalid' | 'channel-mismatch' | 'version-mismatch'

export interface RolloutDecision {
  readonly allowed: boolean
  readonly reason?: RolloutReason
}

/** 纯决策：给定配置、目标版本、渠道与本机分桶值（0-99）。 */
export function evaluateRollout(
  config: RolloutConfig | undefined,
  targetVersion: string,
  channel: string,
  bucket: number,
): RolloutDecision {
  if (config === undefined) return { allowed: true, reason: 'config-missing' }
  if (config.channel !== channel) return { allowed: true, reason: 'channel-mismatch' }
  if (config.targetVersion !== targetVersion) return { allowed: true, reason: 'version-mismatch' }
  if (!config.enabled) return { allowed: false, reason: 'disabled' }
  return bucket < config.percent ? { allowed: true } : { allowed: false, reason: 'bucket' }
}

function isConfig(value: unknown): value is RolloutConfig {
  if (typeof value !== 'object' || value === null) return false
  const config = value as Record<string, unknown>
  return config.schemaVersion === 1
    && typeof config.channel === 'string' && config.channel !== ''
    && typeof config.targetVersion === 'string' && VERSION.test(config.targetVersion)
    && typeof config.enabled === 'boolean'
    && typeof config.percent === 'number' && Number.isInteger(config.percent) && config.percent >= 0 && config.percent <= 100
    && typeof config.updatedAt === 'string' && !Number.isNaN(Date.parse(config.updatedAt))
}

export interface RolloutGateOptions {
  readonly stateDirectory: string
  readonly feedBaseUrl?: string | undefined
  readonly publicKey?: string | undefined
  readonly fetch?: typeof fetch | undefined
}

export class DesktopRolloutGate {
  constructor(private readonly options: RolloutGateOptions) {}

  /** 本机安装 ID（稳定、匿名）；首次创建时权限 0600。 */
  installId(): string {
    const path = join(this.options.stateDirectory, INSTALL_ID)
    try {
      const existing = readFileSync(path, 'utf8').trim()
      if (existing !== '') return existing
    } catch { /* create below */ }
    mkdirSync(this.options.stateDirectory, { recursive: true })
    const created = randomUUID()
    writeFileSync(path, `${created}\n`, { mode: 0o600 })
    return created
  }

  /** 0-99 的稳定分桶值。 */
  bucket(targetVersion: string): number {
    const digest = createHash('sha256').update(`${this.installId()}:${targetVersion}`).digest()
    return digest.readUInt32BE(0) % 100
  }

  private async readConfig(): Promise<RolloutConfig | RolloutReason> {
    const feed = this.options.feedBaseUrl
    const publicKey = this.options.publicKey
    if (feed === undefined || publicKey === undefined || !feed.endsWith('/')) return 'config-missing'
    const request = this.options.fetch ?? fetch
    try {
      const response = await request(`${feed}${CONFIG}`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) return 'config-missing'
      const bytes = Buffer.from(await response.arrayBuffer())
      const sig = await request(`${feed}${CONFIG}.sig`, { signal: AbortSignal.timeout(10_000) })
      if (!sig.ok) return 'config-missing'
      if (!verifyReleaseSignature(bytes, (await sig.text()).trim(), publicKey)) return 'signature-invalid'
      const parsed: unknown = JSON.parse(bytes.toString('utf8'))
      return isConfig(parsed) ? parsed : 'config-invalid'
    } catch {
      return 'config-missing'
    }
  }

  /** 判断目标版本是否允许安装；配置问题一律放行（fail-safe）。 */
  async decide(targetVersion: string, channel: string): Promise<RolloutDecision> {
    const config = await this.readConfig()
    if (typeof config === 'string') return { allowed: true, reason: config }
    return evaluateRollout(config, targetVersion, channel, this.bucket(targetVersion))
  }
}
