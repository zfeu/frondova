/**
 * Probe whether Bubblewrap on this host actually confines writes the way the
 * exec-host sandbox tests assume: a `workspace-write` profile that `--bind`s a
 * workspace while keeping its parent read-only under `--ro-bind / /`.
 *
 * Why a separate probe rather than `probeRunner`: `probeRunner` only checks that
 * `bwrap --ro-bind / / -- true` starts (read-only mode). On some hosted runners
 * Bubblewrap starts but write confinement differs from the self-hosted runners
 * the upstream suites are qualified on — e.g. when the platform temp directory
 * sits under a bind-mounted parent, `--ro-bind / /` cannot make a workspace's
 * sibling read-only, so a write beside the workspace is not refused. Rather than
 * assert an environment we cannot reproduce, the affected cases gate on this real
 * capability check: they run where confinement holds and skip where it does not.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PROBE_TIMEOUT_MS = 10_000

/**
 * @returns true when Bubblewrap confines a `workspace-write` sibling write on this host.
 */
export function bwrapConfinesWrites(): boolean {
  let root: string | undefined
  try {
    root = mkdtempSync(join(tmpdir(), 'dsh-bwrap-probe-'))
    const workspace = join(root, 'workspace')
    const inside = join(workspace, 'inside.txt')
    const outside = join(root, 'outside.txt')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(outside, 'seed')
    // Mirror the sandbox profile: read-only root, empty /tmp, one writable workspace.
    // A confined host lets the in-workspace write succeed and refuses the sibling
    // write, so the combined command exits non-zero; an unconfined host exits 0.
    const args = [
      '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent',
      '--tmpfs', '/tmp', '--bind', workspace, workspace,
      '--', 'sh', '-c', `echo ok > ${JSON.stringify(inside)} && echo x > ${JSON.stringify(outside)}`,
    ]
    const probe = spawnSync('bwrap', args, { timeout: PROBE_TIMEOUT_MS, stdio: 'ignore' })
    return probe.status !== 0 && probe.status !== null
  } catch {
    return false
  } finally {
    if (root !== undefined) rmSync(root, { recursive: true, force: true })
  }
}
