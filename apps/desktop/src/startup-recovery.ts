/**
 * 启动失败恢复状态：记录连续启动尝试，成功进入工作区后清零。
 * 连续失败达到阈值时，主进程在创建窗口/Host 之前提供“恢复快照并回退”。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STATE_FILE = 'startup-recovery.json'
const OFFER_THRESHOLD = 2

interface StartupState {
  readonly schemaVersion: 1
  readonly attempts: number
  readonly lastAttemptAt: string
  readonly lastSuccessAt?: string
}

export class DesktopStartupRecovery {
  constructor(private readonly stateDirectory: string) {}

  private get statePath(): string {
    return join(this.stateDirectory, STATE_FILE)
  }

  private read(): StartupState {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.statePath, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null
        && 'schemaVersion' in parsed && parsed.schemaVersion === 1
        && 'attempts' in parsed && typeof parsed.attempts === 'number' && Number.isInteger(parsed.attempts)
        && 'lastAttemptAt' in parsed && typeof parsed.lastAttemptAt === 'string') {
        return parsed as StartupState
      }
    } catch { /* missing or malformed state starts at zero */ }
    return { schemaVersion: 1, attempts: 0, lastAttemptAt: new Date(0).toISOString() }
  }

  private write(state: StartupState): void {
    mkdirSync(this.stateDirectory, { recursive: true })
    writeFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  }

  /** 记录一次启动尝试，返回累计次数。 */
  recordAttempt(): number {
    const state = this.read()
    const next: StartupState = {
      schemaVersion: 1,
      attempts: state.attempts + 1,
      lastAttemptAt: new Date().toISOString(),
      ...(state.lastSuccessAt === undefined ? {} : { lastSuccessAt: state.lastSuccessAt }),
    }
    this.write(next)
    return next.attempts
  }

  /** 工作区就绪：清零尝试并记录成功时间。 */
  markReady(): void {
    if (!existsSync(this.statePath)) return
    const state = this.read()
    this.write({ schemaVersion: 1, attempts: 0, lastAttemptAt: state.lastAttemptAt, lastSuccessAt: new Date().toISOString() })
  }

  /** 用户选择继续尝试后清零，避免同一故障无限弹窗；再次失败会重新累计。 */
  resetAttempts(): void {
    const state = this.read()
    this.write({
      schemaVersion: 1, attempts: 0, lastAttemptAt: state.lastAttemptAt,
      ...(state.lastSuccessAt === undefined ? {} : { lastSuccessAt: state.lastSuccessAt }),
    })
  }

  /** 是否达到连续失败阈值。 */
  shouldOffer(): boolean {
    return this.read().attempts >= OFFER_THRESHOLD
  }
}
