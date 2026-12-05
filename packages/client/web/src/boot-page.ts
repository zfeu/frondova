/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 *
 * 元多叶品牌化：启动屏 = 品牌时刻——蕨形标「破土 · 展叶」入场（茎升→羽叶
 * 按序展开）+「呼吸」持续动效（加载全程可见），双语词标「元多叶 FRONDOVA」
 * 落位。编排与设计基准页（anim.html）逐帧一致。
 * 进度环与英文提示已按产品决策移除（品牌时刻不混杂工程指示器）。
 * 桌面端窗口在导航完成后才 show()（main.ts enterWorkspace），而 Electron 对
 * 从未 show 的窗口仍上报 visibilityState:'visible'、rAF 与动画时间轴在隐藏
 * 窗口照常运行（真机 CDP 实证）——渲染进程没有任何信号能感知「真实上屏」。
 * 故桌面 UA 下入场动画无条件挂起（data-dsh-boot-hold），宿主在 show() 后置
 * __DSH_BOOT_GO__ 并派发 dsh-boot-go 放行；4s 兜底释放，宁可晚播不永久定格。
 * 蕨标按部件分层（茎一层、每片羽叶一层）：boot 期主线程忙于加载应用包，
 * SVG 内部动画走主线程逐帧重绘必掉帧（实测「卡两下」）；HTML 层的
 * transform/opacity 由合成器接管，入场全程平滑。
 * @module @deepseek-ai/dsh-client-web/src/boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './boot-page.module.css'

/** Host-side go latch (main.ts sets the flag and fires the event at window.show()). */
const BOOT_GO_EVENT = 'dsh-boot-go'
const BOOT_GO_FLAG = '__DSH_BOOT_GO__'
/** Safety release: a late/missing host signal must degrade to a late entrance, never a frozen page. */
const BOOT_GO_FALLBACK_MS = 4000

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/** The product fern mark geometry: every part layer shares one viewBox, so overlaying the
 *  layer divs reproduces the single-SVG rendering exactly while keeping each animated
 *  transform on its own compositor-friendly HTML layer. */
const FERN_VIEWBOX = '60 109 904 734'
const FERN_HUB = '<g transform="translate(512 583) scale(1.4)">'

function fernLayer(inner: string): string {
  return `<svg viewBox="${FERN_VIEWBOX}" fill="none">${FERN_HUB}${inner}</g></svg>`
}

const FERN_STEM_SVG = fernLayer('<rect x="-15" y="-118" width="30" height="278" rx="15" fill="currentColor"/>')

/** Feather silhouettes with their entrance unfold delays (matching the design baseline anim.html). */
const FERN_FRONDS = [
  { angle: -68, path: 'M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z', opacity: 0.62, delay: '0.38s' },
  { angle: -34, path: 'M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z', opacity: 0.82, delay: '0.46s' },
  { angle: 0, path: 'M0 0 C -48 -98 -56 -216 0 -330 C 56 -216 48 -98 0 0 Z', opacity: 1, delay: '0.54s' },
  { angle: 34, path: 'M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z', opacity: 0.82, delay: '0.62s' },
  { angle: 68, path: 'M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z', opacity: 0.62, delay: '0.7s' },
] as const

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private readonly root: HTMLDivElement
  private readonly card: HTMLDivElement
  private readonly fern: HTMLDivElement
  private readonly wordmark: HTMLDivElement
  private readonly states = new Map<string, LoaderEntryState>()
  private goTimer: ReturnType<typeof setTimeout> | undefined
  private holdCleanup: (() => void) | undefined
  private failure: string | undefined

  /**
   * Build and attach the boot page.
   * @param container - Application mount point.
   */
  constructor(container: HTMLElement) {
    this.root = div(css.boot)
    this.root.dataset.dshBoot = ''
    this.card = div(css.card)
    this.fern = div(css.fern)
    this.fern.dataset.dshBootFern = ''
    const stemLayer = div(`${css.fernLayer} ${css.fernStem}`)
    stemLayer.innerHTML = FERN_STEM_SVG
    this.fern.append(stemLayer)
    FERN_FRONDS.forEach((frond) => {
      const layer = div(`${css.fernLayer} ${css.fernFrond}`)
      layer.style.animationDelay = frond.delay
      const path = `<path d="${frond.path}" fill="currentColor" opacity="${frond.opacity}"/>`
      layer.innerHTML = fernLayer(frond.angle === 0 ? path : `<g transform="rotate(${frond.angle})">${path}</g>`)
      this.fern.append(layer)
    })
    this.wordmark = div(css.wordmark)
    this.wordmark.append(div(css.wordmarkCn, '元多叶'), div(css.wordmarkEn, 'FRONDOVA'))
    this.card.append(this.fern, this.wordmark)
    this.root.append(this.card)
    container.append(this.root)
    // Desktop only: the entrance waits for the host go latch so the user's first
    // rendered frame is the start of 「破土 · 展叶」. Browser hosts show the page
    // immediately and never hold.
    if (/Electron/i.test(navigator.userAgent) && (globalThis as Record<string, unknown>)[BOOT_GO_FLAG] !== true) {
      this.holdUntilGo()
    }
  }

  /** Hold every animation until the host go latch; idempotent release, timer fallback. */
  private holdUntilGo(): void {
    this.root.dataset.dshBootHold = ''
    const release = (): void => { if (this.holdCleanup !== undefined) this.holdCleanup() }
    const off = (): void => {
      window.removeEventListener(BOOT_GO_EVENT, release)
      clearTimeout(this.goTimer)
      this.goTimer = undefined
      this.holdCleanup = undefined
      delete this.root.dataset.dshBootHold
    }
    this.goTimer = setTimeout(off, BOOT_GO_FALLBACK_MS)
    window.addEventListener(BOOT_GO_EVENT, release)
    this.holdCleanup = off
  }

  /**
   * Project one loader entry's fiber state.
   * @param id - Loader entry name.
   * @param state - Projected fiber state.
   */
  setState(id: string, state: LoaderEntryState): void {
    this.states.set(id, state)
  }

  /**
   * Display the boot failure report.
   * @param message - Failure report text.
   */
  fail(message: string): void {
    this.failure = message
    this.render()
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.holdCleanup?.()
    this.root.remove()
  }

  /** Redraw the state-dependent content below the wordmark. */
  private render(): void {
    const failed = [...this.states].filter(([, state]) => state === 'failed').map(([id]) => id)
    if (this.failure === undefined && failed.length === 0) return
    const report = div(css.failed)
    report.append(div(css.failedTitle, '插件加载失败'))
    for (const id of failed) report.append(div(css.failedItem, id))
    if (this.failure !== undefined) report.append(div(css.failedItem, this.failure))
    this.card.replaceChildren(this.fern, this.wordmark, report)
  }
}
