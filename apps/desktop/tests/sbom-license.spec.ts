import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sbomScript = fileURLToPath(new URL('../../../product/release/sbom.mjs', import.meta.url))

it('fails closed on a non-string license input', () => {
  const root = mkdtempSync(join(tmpdir(), 'frondova-sbom-invalid-'))
  try {
    const descriptor = join(root, 'desktop-packages.json')
    const output = join(root, 'SBOM.cdx.json')
    writeFileSync(descriptor, JSON.stringify({
      schemaVersion: 1,
      packages: [{ name: 'pkg-invalid', version: '1.0.0', file: 'invalid.tgz', bytes: 1, integrity: 'sha512-AAAA', license: 42 }],
    }))
    expect(() => execFileSync(process.execPath, [sbomScript, '--out', output, '--package-set', descriptor], { stdio: 'pipe' }))
      .toThrow(/非法 license/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('exports SPDX ids, preserves non-SPDX names, and marks missing licenses', () => {
  const root = mkdtempSync(join(tmpdir(), 'frondova-sbom-license-'))
  try {
    const descriptor = join(root, 'desktop-packages.json')
    const output = join(root, 'SBOM.cdx.json')
    writeFileSync(descriptor, JSON.stringify({
      schemaVersion: 1,
      packages: [
        { name: '@deepseek-ai/dsh', version: '0.1.83', file: 'dsh.tgz', bytes: 1, integrity: 'sha512-AAAA', license: 'MIT' },
        { name: 'pkg-custom', version: '1.0.0', file: 'custom.tgz', bytes: 1, integrity: 'sha512-AAAA', license: 'Custom License' },
        { name: 'pkg-missing', version: '1.0.0', file: 'missing.tgz', bytes: 1, integrity: 'sha512-AAAA' },
      ],
    }))
    execFileSync(process.execPath, [sbomScript, '--out', output, '--package-set', descriptor], {
      env: { ...process.env, SOURCE_DATE_EPOCH: '0' },
      stdio: 'pipe',
    })
    const sbom = JSON.parse(readFileSync(output, 'utf8')) as {
      components: { name: string; licenses?: { license: { id?: string; name?: string } }[] }[]
    }
    expect(sbom.components.every(component => (component.licenses?.length ?? 0) > 0)).toBe(true)
    expect(sbom.components.find(component => component.name === '@deepseek-ai/dsh')?.licenses)
      .toEqual([{ license: { id: 'MIT' } }])
    expect(sbom.components.find(component => component.name === 'pkg-custom')?.licenses)
      .toEqual([{ license: { name: 'Custom License' } }])
    expect(sbom.components.find(component => component.name === 'pkg-missing')?.licenses)
      .toEqual([{ license: { name: 'UNKNOWN' } }])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
