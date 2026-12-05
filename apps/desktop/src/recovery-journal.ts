/**
 * 本机恢复日志：记录更新恢复链路的关键事件（不含路径、URL、用户内容）。
 * 用于故障后自助诊断与回退演练取证；超过上限轮转一次，最多保留两份。
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'recovery-journal.jsonl'
const MAX_BYTES = 128 * 1024

export type RecoveryEvent =
  | 'startup-attempt'
  | 'startup-ready'
  | 'startup-recovery-offered'
  | 'startup-recovery-continue'
  | 'snapshot-created'
  | 'snapshot-failed'
  | 'rollout-allowed'
  | 'rollout-blocked'
  | 'rollback-requested'
  | 'rollback-succeeded'
  | 'rollback-failed'
  | 'snapshot-restored'
  | 'snapshot-restore-failed'

export interface RecoveryJournalOptions {
  readonly directory: string
  readonly maxBytes?: number
}

export interface RecoveryFields {
  readonly version?: string | undefined
  readonly reason?: string | undefined
  readonly attempts?: number | undefined
}

export class DesktopRecoveryJournal {
  private readonly maxBytes: number

  constructor(private readonly options: RecoveryJournalOptions) {
    this.maxBytes = options.maxBytes ?? MAX_BYTES
  }

  private get path(): string {
    return join(this.options.directory, FILE)
  }

  /** 追加一条事件；只接受白名单字段，调用方不得传入原始错误文本/路径。 */
  append(event: RecoveryEvent, fields: RecoveryFields = {}): void {
    try {
      mkdirSync(this.options.directory, { recursive: true })
      if (existsSync(this.path) && statSync(this.path).size >= this.maxBytes) {
        renameSync(this.path, `${this.path}.1`)
      }
      const record: Record<string, unknown> = { at: new Date().toISOString(), event }
      if (fields.version !== undefined) record.version = fields.version
      if (fields.reason !== undefined) record.reason = fields.reason
      if (fields.attempts !== undefined) record.attempts = fields.attempts
      appendFileSync(this.path, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    } catch { /* diagnostics must never block startup or rollback */ }
  }

  /** 测试/运维：确保文件存在且权限正确（不写内容）。 */
  ensure(): void {
    try {
      mkdirSync(this.options.directory, { recursive: true })
      if (!existsSync(this.path)) writeFileSync(this.path, '', { mode: 0o600 })
    } catch { /* optional */ }
  }
}
