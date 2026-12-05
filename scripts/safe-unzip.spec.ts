import { lstatSync, readlinkSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { extractZipArchive } from './safe-unzip.ts'

/**
 * Mark one entry in a ZIP archive as a Unix symbolic link.
 * @param archive - ZIP bytes produced by fflate.
 * @param name - Entry name to mark.
 * @returns Copy with Unix host and symlink mode in the central directory.
 */
function markSymlink(archive: Uint8Array, name: string): Buffer {
  const zip = Buffer.from(archive)
  const expected = Buffer.from(name)
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02])
  let offset = zip.indexOf(signature)
  while (offset >= 0) {
    const nameLength = zip.readUInt16LE(offset + 28)
    if (zip.subarray(offset + 46, offset + 46 + nameLength).equals(expected)) {
      zip.writeUInt16LE((3 << 8) | 20, offset + 4)
      zip.writeUInt32LE((0o120777 << 16) >>> 0, offset + 38)
      return zip
    }
    offset = zip.indexOf(signature, offset + 4)
  }
  throw new Error(`test fixture has no central directory entry for ${name}`)
}

it('extracts nested files into the destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    const destination = join(root, 'out')
    await writeFile(archive, zipSync({ 'nested/file.txt': Buffer.from('contents\n') }))
    await extractZipArchive(archive, destination)
    expect(await readFile(join(destination, 'nested/file.txt'), 'utf8')).toBe('contents\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([
  ['../escape.txt', /invalid relative path|parent traversal/],
  ['/absolute.txt', /absolute path|absolute entry path/],
  ['C:/windows.txt', /absolute path|absolute entry path/],
])('rejects unsafe entry path %s', async (name, message) => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    await writeFile(archive, zipSync({ [name]: Buffer.from('nope\n') }))
    await expect(extractZipArchive(archive, join(root, 'out'))).rejects.toThrow(message)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('creates a safe symlink after extracting its target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    const destination = join(root, 'out')
    const zip = markSymlink(zipSync({
      'target.txt': Buffer.from('contents\n'),
      link: Buffer.from('target.txt'),
    }), 'link')
    await writeFile(archive, zip)
    await extractZipArchive(archive, destination)
    const link = join(destination, 'link')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe('target.txt')
    expect(await readFile(link, 'utf8')).toBe('contents\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('rejects symlink targets outside the destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    await writeFile(archive, markSymlink(zipSync({ link: Buffer.from('../../escape') }), 'link'))
    await expect(extractZipArchive(archive, join(root, 'out'))).rejects.toThrow(/symlink target escapes destination/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('skips __MACOSX metadata entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    const destination = join(root, 'out')
    await writeFile(archive, zipSync({ '__MACOSX/._file': Buffer.from('metadata') }))
    await extractZipArchive(archive, destination)
    await expect(readFile(join(destination, '__MACOSX/._file'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['.data\\headers\\entry.txt', '.data//headers//entry.txt'])('passes normalized entry paths to the inspection hook for %s', async (name) => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    await writeFile(archive, zipSync({ [name]: Buffer.from('contents\n') }))
    await expect(extractZipArchive(archive, join(root, 'out'), {
      onEntry: (_entry, normalizedPath) => {
        if (normalizedPath.startsWith('.data/headers/')) throw new Error(`unsupported: ${normalizedPath}`)
      },
    })).rejects.toThrow('unsupported: .data/headers/entry.txt')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects an entry inspection failure before writing its bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-unzip-'))
  try {
    const archive = join(root, 'fixture.zip')
    const destination = join(root, 'out')
    await writeFile(archive, zipSync({ 'file.txt': Buffer.from('contents\n') }))
    await expect(extractZipArchive(archive, destination, {
      onEntry: () => { throw new Error('entry rejected') },
    })).rejects.toThrow('entry rejected')
    await expect(readFile(join(destination, 'file.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
