/** ZIP extraction with explicit path, link, and entry-type checks. */

import { chmodSync, createWriteStream, lstatSync, mkdirSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl, { type Entry, type ZipFile } from 'yauzl'

/** Unix file-type bits stored in a ZIP entry's high external attributes. */
const UNIX_TYPE_MASK = 0o170000
/** Unix file types that this extractor may materialize. */
const UNIX_DIRECTORY = 0o040000
const UNIX_REGULAR = 0o100000
const UNIX_SYMLINK = 0o120000
/** ZIP host ids that carry Unix permission and file-type bits. */
const UNIX_HOSTS = new Set([3, 19])
/** Symlink targets are paths, not payloads; reject oversized entries before reading them. */
const MAX_SYMLINK_BYTES = 4096

/** Receives every accepted entry before its bytes are written or its link is created. */
export interface SafeUnzipOptions {
  /**
   * Inspect one entry before extraction.
   * @param entry - ZIP entry metadata.
   * @param normalizedPath - Entry path with separators normalized to `/` and empty/dot segments removed.
   * @throws To reject the archive and stop extraction.
   */
  onEntry?: (entry: Entry, normalizedPath: string) => void
}

/**
 * Read Unix mode bits only when the archive declares a Unix host.
 * @param entry - ZIP entry metadata.
 * @returns Unix mode including file type, or undefined for non-Unix archives.
 */
function unixMode(entry: Entry): number | undefined {
  const host = entry.versionMadeBy >>> 8
  if (!UNIX_HOSTS.has(host)) return undefined
  return (entry.externalFileAttributes >>> 16) & 0o177777
}

/**
 * Normalize an entry name and reject names that could escape the destination.
 *
 * ZIP names are POSIX by specification, but Windows-produced archives may use
 * backslashes. Absolute paths, drive-relative paths, NUL bytes, and any `..`
 * segment are rejected before a filesystem path is built.
 * @param entry - ZIP entry metadata.
 * @returns Normalized relative path without empty or dot segments.
 * @throws When the entry name is empty or could escape the extraction root.
 */
function normalizedEntryName(entry: Entry): string {
  const raw = entry.fileName.replaceAll('\\', '/')
  if (raw.includes('\0')) throw new Error(`safe-unzip: entry name contains NUL: ${JSON.stringify(entry.fileName)}`)
  if (raw.startsWith('/') || /^[A-Za-z]:/u.test(raw)) {
    throw new Error(`safe-unzip: absolute entry path rejected: ${entry.fileName}`)
  }
  const parts = raw.split('/').filter(part => part !== '' && part !== '.')
  if (parts.some(part => part === '..')) throw new Error(`safe-unzip: parent traversal rejected: ${entry.fileName}`)
  return parts.join('/')
}

/**
 * Convert a normalized entry name to a path inside the destination.
 * @param normalized - Normalized relative path.
 * @param destination - Absolute extraction root.
 * @returns Absolute target path, or undefined for a root-level directory marker.
 */
function entryTarget(normalized: string, destination: string): string | undefined {
  if (normalized === '') return undefined
  const target = resolve(destination, ...normalized.split('/'))
  if (target !== destination && !target.startsWith(`${destination}${sep}`)) {
    throw new Error(`safe-unzip: entry escapes destination: ${normalized}`)
  }
  return target
}

/**
 * Read a symlink target from an entry stream.
 * @param stream - Entry content stream.
 * @param name - Entry name used in errors.
 * @returns UTF-8 link target.
 */
function readLinkTarget(stream: NodeJS.ReadableStream, name: string): Promise<string> {
  return new Promise((resolveTarget, rejectTarget) => {
    const chunks: Buffer[] = []
    let length = 0
    stream.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > MAX_SYMLINK_BYTES) {
        rejectTarget(new Error(`safe-unzip: symlink target is too large: ${name}`))
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', rejectTarget)
    stream.on('end', () => {
      const target = Buffer.concat(chunks).toString('utf8')
      if (target.length === 0 || target.includes('\0')) {
        rejectTarget(new Error(`safe-unzip: invalid symlink target: ${name}`))
        return
      }
      resolveTarget(target)
    })
  })
}

/**
 * Validate a symlink target and resolve it relative to the link's directory.
 *
 * The target must remain inside the extraction root. Relative parent segments
 * are allowed only when the resolved path does not escape that root.
 * @param linkPath - Absolute path of the link entry.
 * @param rawTarget - Link target read from the entry.
 * @param root - Absolute extraction root.
 * @returns Normalized link target and its resolved destination path.
 */
function validateLinkTarget(linkPath: string, rawTarget: string, root: string): { linkTarget: string; resolvedTarget: string } {
  const linkTarget = rawTarget.replaceAll('\\', '/')
  if (linkTarget.startsWith('/') || /^[A-Za-z]:/u.test(linkTarget)) {
    throw new Error(`safe-unzip: absolute symlink target rejected: ${linkPath}`)
  }
  const resolvedTarget = resolve(dirname(linkPath), linkTarget)
  if (resolvedTarget !== root && !resolvedTarget.startsWith(`${root}${sep}`)) {
    throw new Error(`safe-unzip: symlink target escapes destination: ${linkPath}`)
  }
  return { linkTarget, resolvedTarget }
}

/**
 * Reject a path that already exists, preventing duplicate files and link replacement.
 * @param path - Absolute path.
 * @param name - Entry name used in errors.
 */
function assertPathAbsent(path: string, name: string): void {
  try {
    lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw new Error(`safe-unzip: duplicate entry rejected: ${name}`)
}

/**
 * Create pending symlinks after every regular file and directory is written.
 *
 * Links are created last so no later entry can follow a link out of the root.
 * Their targets are validated against the extraction root and links may not be
 * ancestors of other links.
 * @param root - Absolute extraction root.
 * @param links - Validated links collected from the archive.
 */
function createPendingLinks(root: string, links: readonly { target: string; linkTarget: string; resolvedTarget: string }[]): void {
  const created = new Set<string>()
  for (const link of links) {
    let ancestor = dirname(link.target)
    while (ancestor !== root) {
      if (!ancestor.startsWith(`${root}${sep}`)) {
        throw new Error(`safe-unzip: symlink escapes destination: ${link.target}`)
      }
      if (created.has(ancestor)) throw new Error(`safe-unzip: nested symlink rejected: ${link.target}`)
      ancestor = dirname(ancestor)
    }
    assertPathAbsent(link.target, link.target)
    mkdirSync(dirname(link.target), { recursive: true })
    let type: 'file' | 'dir' = 'file'
    try {
      type = statSync(link.resolvedTarget).isDirectory() ? 'dir' : 'file'
    } catch {
      // The target may be another pending link; its type is resolved by the OS.
    }
    symlinkSync(link.linkTarget, link.target, type)
    created.add(link.target)
  }
}

/**
 * Extract a ZIP archive into an empty destination.
 *
 * Absolute or parent-traversing names fail the extraction. `__MACOSX` metadata
 * is skipped, symbolic links are created only after regular entries and only
 * when their targets stay inside the destination, other special Unix file types
 * are rejected, duplicate file names are rejected, and Unix permission bits are
 * preserved.
 * @param archive - ZIP archive path.
 * @param destination - Directory that will receive the extracted tree.
 * @param options - Optional entry inspection hook.
 * @returns Resolves after every accepted entry has been written.
 */
export async function extractZipArchive(archive: string, destination: string, options: SafeUnzipOptions = {}): Promise<void> {
  mkdirSync(destination, { recursive: true })
  const root = realpathSync(destination)
  const links: { target: string; linkTarget: string; resolvedTarget: string }[] = []
  await new Promise<void>((resolvePromise, rejectPromise) => {
    yauzl.open(archive, { lazyEntries: true, validateEntrySizes: true }, (openError, zip: ZipFile) => {
      if (openError !== null) { rejectPromise(openError); return }
      let settled = false
      const finish = (error?: unknown): void => {
        if (settled) return
        settled = true
        if (error === undefined) resolvePromise()
        else {
          try { zip.close() } catch { /* The archive is already closed or unusable. */ }
          rejectPromise(error instanceof Error ? error : new Error('ZIP extraction failed'))
        }
      }
      zip.on('error', finish)
      zip.on('end', () => {
        try {
          createPendingLinks(root, links)
          finish()
        } catch (error) {
          finish(error)
        }
      })
      zip.on('entry', (entry: Entry) => {
        void (async () => {
          const normalized = normalizedEntryName(entry)
          if (normalized.split('/')[0] === '__MACOSX') { zip.readEntry(); return }
          const target = entryTarget(normalized, root)
          options.onEntry?.(entry, normalized)
          if (target === undefined) { zip.readEntry(); return }
          const mode = unixMode(entry)
          const type = mode === undefined ? undefined : mode & UNIX_TYPE_MASK
          if (type !== undefined && type !== UNIX_DIRECTORY && type !== UNIX_REGULAR && type !== UNIX_SYMLINK && type !== 0) {
            throw new Error(`safe-unzip: unsupported special entry: ${entry.fileName}`)
          }
          if (type === UNIX_DIRECTORY || entry.fileName.replaceAll('\\', '/').endsWith('/')) {
            mkdirSync(target, { recursive: true })
            if (mode !== undefined && (mode & 0o777) !== 0) chmodSync(target, mode & 0o777)
            zip.readEntry()
            return
          }
          if (entry.isEncrypted()) throw new Error(`safe-unzip: encrypted entry rejected: ${entry.fileName}`)
          const input = await new Promise<NodeJS.ReadableStream>((resolveStream, rejectStream) => {
            zip.openReadStream(entry, (streamError, stream) => {
              if (streamError !== null) rejectStream(streamError)
              else resolveStream(stream)
            })
          })
          if (type === UNIX_SYMLINK) {
            const rawTarget = await readLinkTarget(input, entry.fileName)
            links.push({ target, ...validateLinkTarget(target, rawTarget, root) })
            zip.readEntry()
            return
          }
          assertPathAbsent(target, normalized)
          mkdirSync(dirname(target), { recursive: true })
          try {
            await pipeline(input, createWriteStream(target, { flags: 'wx', mode: 0o666 }))
          } catch (error) {
            rmSync(target, { force: true })
            throw error
          }
          if (mode !== undefined && (mode & 0o777) !== 0) chmodSync(target, mode & 0o777)
          zip.readEntry()
        })().catch(finish)
      })
      zip.readEntry()
    })
  })
}
