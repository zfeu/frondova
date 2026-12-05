/** Always-on, redacted local log of update state changes for self-diagnosis. */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DesktopUpdateState } from './ipc.ts'
import { desktopUpdateJournalState } from './update-journal.ts'

const MAX_BYTES = 512 * 1024

/**
 * Append redacted update state transitions to a stable `update.log` under the logs directory.
 *
 * Only the whitelisted journal fields (phase / target version / floored percent / failed operation /
 * fixed error code) are written; raw error text, URLs, filesystem paths, and request data are never
 * recorded. Consecutive identical states are skipped, the file is capped with one rotation, and any
 * write failure is swallowed so diagnostics never disturb the update flow itself.
 */
export class DesktopUpdateLog {
  private lastEncoded: string | undefined

  /**
   * @param directory Absolute logs directory (e.g. `app.getPath('logs')`).
   * @param version Installed application version, not a feed-supplied version.
   */
  constructor(private readonly directory: string, private readonly version: string) {
    try { mkdirSync(directory, { recursive: true }) } catch { /* logging must not break updates */ }
  }

  /**
   * Record one redacted update state transition.
   * @param state Main-process-owned update state.
   * @returns Nothing; write errors are ignored on purpose.
   */
  state(state: DesktopUpdateState): void {
    try {
      const fields = desktopUpdateJournalState(state)
      const encoded = JSON.stringify(fields)
      if (encoded === this.lastEncoded) return
      this.lastEncoded = encoded
      const path = join(this.directory, 'update.log')
      let size = 0
      try { size = statSync(path).size } catch { /* first write */ }
      if (size > MAX_BYTES) { try { renameSync(path, `${path}.1`) } catch { /* ignore rotation errors */ } }
      appendFileSync(path, `${JSON.stringify({ time: new Date().toISOString(), version: this.version, ...fields })}\n`, { flush: true })
    } catch { /* logging must not break updates */ }
  }
}
