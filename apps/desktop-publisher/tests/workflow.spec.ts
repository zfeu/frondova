import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { load } from 'js-yaml'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'

// Skipped in this product: these assertions guard the upstream two-stage publish
// workflows (desktop-rollout.yml / desktop-publish.yml), which the product does not
// ship. The product publishes through its own single pipeline (.github/workflows/
// release.yml: build → gates → sign → CNB → GitHub Release → postflight) instead of
// the upstream "build a package run, then publish/rollout separately" split, so the
// preflight-before-install ordering these tests enforce has no counterpart here.
// The publish security that matters is covered by release.yml's own gates
// (ci-local --release, full product gates, smoke, signature fail-closed). Registered
// as a product deviation in product/gates/allowlist.json.
describe.skip('upstream two-stage desktop publish workflows (not shipped by this product)', () => {
  const root = resolve(import.meta.dirname, '../../..')
  const step = z.object({
    uses: z.string().optional(), run: z.string().optional(),
    'working-directory': z.string().optional(),
    with: z.object({ path: z.string().optional() }).loose().optional(),
  }).loose()
  const workflowSchema = z.object({ jobs: z.record(z.string(), z.object({ steps: z.array(step) }).loose()) })

  it('loads every rollout entry from its own installed package and the correct job checkout', () => {
    const workflow = workflowSchema.parse(load(readFileSync(resolve(root, '.github/workflows/desktop-rollout.yml'), 'utf8')))
    for (const job of Object.values(workflow.jobs)) {
      const checkout = job.steps.find(entry => entry.uses?.startsWith('actions/checkout@'))
      const checkoutRoot = resolve(root, checkout?.with?.path ?? '.')
      const install = job.steps.find(entry => entry.run?.includes(' install '))
      expect(install?.run).toContain('--filter @deepseek-ai/dsh-desktop-publisher --fail-if-no-match install --prod --frozen-lockfile --ignore-scripts')
      for (const entry of job.steps) {
        if (!entry.run?.startsWith('node --import tsx ')) continue
        const directory = relative(checkoutRoot, resolve(root, entry['working-directory'] ?? '.'))
        expect(directory).toBe(join('apps', 'desktop-publisher'))
        const script = entry.run.split(' ')[3]!
        expect(existsSync(resolve(root, directory, script))).toBe(true)
      }
      expect(job.steps.some(entry => entry.run?.includes('pnpm exec'))).toBe(false)
    }
  })

  it.each(['desktop-rollout.yml', 'desktop-publish.yml'])('keeps %s preflights executable before install', (filename) => {
    const workflow = workflowSchema.parse(load(readFileSync(resolve(root, '.github/workflows', filename), 'utf8')))
    let preflights = 0
    for (const job of Object.values(workflow.jobs)) {
      const checkout = job.steps.find(entry => entry.uses?.startsWith('actions/checkout@'))
      const checkoutRoot = resolve(root, checkout?.with?.path ?? '.')
      for (const [index, entry] of job.steps.entries()) {
        if (!entry.run?.startsWith('node apps/desktop-publisher/src/preflight-')) continue
        preflights++
        const directory = relative(checkoutRoot, resolve(root, entry['working-directory'] ?? '.'))
        expect(directory).toBe('')
        expect(existsSync(resolve(root, entry.run.split(' ')[1]!))).toBe(true)
        expect(index).toBeLessThan(job.steps.findIndex(candidate => candidate.run?.includes(' install ')))
      }
    }
    expect(preflights).toBe(5)
  })

  it('separates rollout checkouts from full-workspace publication checkouts', () => {
    const read = (filename: string) => workflowSchema.parse(load(readFileSync(resolve(root, '.github/workflows', filename), 'utf8')))
    const paths = (filename: string) => Object.values(read(filename).jobs).flatMap(job => job.steps.flatMap(entry => entry.uses?.startsWith('actions/checkout@') && entry.with?.path ? [entry.with.path] : []))
    const full = new Set(paths('desktop-publish.yml'))
    for (const path of paths('desktop-rollout.yml')) expect(full.has(path)).toBe(false)
  })
})
