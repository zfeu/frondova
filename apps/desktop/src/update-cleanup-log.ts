/** Durable, best-effort diagnostics for obsolete update files that could not be removed. */
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The log records failure events only; past the cap the next event starts a fresh page. */
const UPDATE_CLEANUP_LOG_MAX_BYTES = 1024 * 1024

/** Filesystem operation on a retired target; not evidence that a future download will fail. */
export interface UpdateCleanupFailure {
  readonly operation: 'list' | 'remove'
  readonly path: string
  readonly error: unknown
}

/**
 * Flush one cleanup warning to disk; diagnostic failure falls back to stderr without reviving a target.
 * @param directory - Shell-owned log directory, outside the update cache.
 * @param failure - Failed cleanup operation; no update URL or settings contents.
 */
export function recordUpdateCleanupFailure(directory: string, failure: UpdateCleanupFailure): void {
  const error = failure.error
  const entry = { time: new Date().toISOString(), event: 'update-cache-cleanup-failed',
    operation: failure.operation, path: failure.path,
    code: error instanceof Error && 'code' in error ? String(error.code) : null,
    reason: error instanceof Error ? error.message : String(error) }
  try {
    mkdirSync(directory, { recursive: true })
    const file = join(directory, 'update-cleanup.jsonl')
    let oversized = false
    try { oversized = statSync(file).size > UPDATE_CLEANUP_LOG_MAX_BYTES } catch { /* first entry creates the file */ }
    if (oversized) writeFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600, flush: true })
    else appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600, flush: true })
  } catch (logError) {
    console.error('desktop update: could not persist cleanup warning', entry, logError)
  }
}
