/** Negative controls for the platform version gate. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installedVersions, versionFailures } from './versions.mjs'

test('accepts only a matching complete record for the requested platform', () => {
  const installed = installedVersions()
  assert.deepEqual(versionFailures({ windows: installed, macos: null }, installed, 'windows'), [])
  assert.deepEqual(versionFailures({ windows: installed, macos: null }, installed, 'macos'), ['macos'])
  assert.deepEqual(versionFailures({ windows: null, macos: installed }, installed, 'windows'), ['windows'])
  assert.deepEqual(versionFailures({}, installed, 'windows'), ['windows'])
  for (const name of Object.keys(installed)) {
    assert.deepEqual(versionFailures({ windows: { ...installed, [name]: '0.0.0' }, macos: installed }, installed, 'windows'), ['windows'])
    const missing = { ...installed }
    delete missing[name]
    assert.deepEqual(versionFailures({ windows: missing, macos: installed }, installed, 'windows'), ['windows'])
  }
  assert.deepEqual(versionFailures({ windows: { ...installed, obsolete: '1' }, macos: installed }, installed, 'windows'), ['windows'])
})
