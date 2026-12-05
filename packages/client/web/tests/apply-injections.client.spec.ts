// @vitest-environment jsdom
/** Desktop page-side injection installs the launch nonce on inline scripts. */
import { afterEach, expect, it } from 'vitest'
import { applyIndexInjections } from '../src/apply-injections.ts'

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__DSH_CSP_NONCE__
  document.head.replaceChildren()
  document.body.replaceChildren()
})

it('stamps the launch nonce on inline script injections', async () => {
  ;(globalThis as Record<string, unknown>).__DSH_CSP_NONCE__ = 'launch-nonce'
  await applyIndexInjections([
    { kind: 'script', placement: 'head', text: 'globalThis.__HEAD__ = true' },
    { kind: 'script', placement: 'body', text: 'globalThis.__BODY__ = true' },
  ], async () => {})
  const scripts = [...document.querySelectorAll('script')]
  expect(scripts.map(script => script.getAttribute('nonce'))).toEqual(['launch-nonce', 'launch-nonce'])
  expect(scripts.map(script => script.textContent)).toEqual([
    'globalThis.__HEAD__ = true', 'globalThis.__BODY__ = true',
  ])
})

it('leaves the nonce absent when the page is not CSP-scoped', async () => {
  await applyIndexInjections([{ kind: 'script', placement: 'head', text: '1' }], async () => {})
  expect(document.querySelector('script')?.hasAttribute('nonce')).toBe(false)
})
