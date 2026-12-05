// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => {
  document.body.innerHTML = ''
  delete (window as { __DSH_BOOT_GO__?: boolean }).__DSH_BOOT_GO__
  vi.useRealTimers()
})

/** Simulate the desktop shell UA; the renderer holds the entrance only there. */
function stubElectronUA(): () => void {
  const desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent')
  Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, value: 'Mozilla/5.0 Electron/44.7.0' })
  return () => { if (desc) Object.defineProperty(Navigator.prototype, 'userAgent', desc) }
}

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('draws the loading skeleton before any plugin state arrives', () => {
    const { el } = mount()
    expect(el.firstElementChild?.getAttribute('data-dsh-boot')).toBe('')
    expect(el.querySelector('[data-dsh-boot-fern]')).not.toBeNull()
    // 纯品牌时刻：整页只有双语词标文本，不混杂任何工程指示器。
    expect(el.textContent).toBe('元多叶FRONDOVA')
    expect(el.textContent).not.toContain('插件加载失败')
  })

  it('keeps a pure brand page while entries are active or loading', () => {
    const { el, page } = mount()
    page.setState('a', 'loading')
    page.setState('b', 'active')
    page.setState('c', 'failed') // mid-boot failure stays off the brand page until the sweep report
    expect(el.querySelector('[data-dsh-boot-fern]')).not.toBeNull()
    expect(el.textContent).toBe('元多叶FRONDOVA')
  })

  it('holds the entrance on desktop until the host go latch fires', () => {
    // 渲染进程无法感知真实上屏（Electron 隐藏窗口也报 visible/rAF 照跑），
    // 挂起至宿主 show() 后派发的 dsh-boot-go。
    const restore = stubElectronUA()
    try {
      const { el, page } = mount()
      expect(el.querySelector('[data-dsh-boot-hold]')).not.toBeNull()
      window.dispatchEvent(new Event('dsh-boot-go'))
      expect(el.querySelector('[data-dsh-boot-hold]')).toBeNull()
      page.dispose()
    } finally {
      restore()
    }
  })

  it('skips the hold when the host latched go before the page mounted', () => {
    const restore = stubElectronUA()
    ;(window as { __DSH_BOOT_GO__?: boolean }).__DSH_BOOT_GO__ = true
    try {
      const { el, page } = mount()
      expect(el.querySelector('[data-dsh-boot-hold]')).toBeNull()
      page.dispose()
    } finally {
      restore()
    }
  })

  it('releases the hold by the safety timer without a host signal', () => {
    vi.useFakeTimers()
    const restore = stubElectronUA()
    try {
      const { el } = mount()
      expect(el.querySelector('[data-dsh-boot-hold]')).not.toBeNull()
      vi.advanceTimersByTime(4000)
      expect(el.querySelector('[data-dsh-boot-hold]')).toBeNull()
    } finally {
      restore()
    }
  })

  it('lists failed entries in the sweep report', () => {
    const { el, page } = mount()
    page.setState('@deepseek-ai/dsh-client-ui-layout', 'failed')
    page.setState('ok', 'active')
    page.setState('@deepseek-ai/dsh-client-ui-tool', 'failed')
    page.fail('web boot: 2 entries did not activate')
    expect(el.textContent).toContain('插件加载失败')
    expect(el.textContent).toContain('@deepseek-ai/dsh-client-ui-layout')
    expect(el.textContent).toContain('@deepseek-ai/dsh-client-ui-tool')
    expect(el.textContent).toContain('web boot: 2 entries did not activate')
    expect(el.textContent).not.toContain('ok')
    expect(el.querySelector('[data-dsh-boot-fern]')).not.toBeNull()
  })

  it('shows the complete sweep report', () => {
    const { el, page } = mount()
    const report = 'web boot: 1 entry did not activate\nx: pending (waiting for service: y)'
    page.fail(report)
    page.setState('a', 'active')
    expect(el.textContent).toContain(report)
    expect(el.textContent).not.toContain('正在加载插件…')
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})
