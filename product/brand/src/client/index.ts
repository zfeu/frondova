/**
 * 元多叶品牌插件的浏览器半边：占用宿主声明的三个单一品牌插槽，
 * 分别是侧栏标识、侧栏品牌名与空白会话首页的主视觉标识。
 * 三个插槽都由 ui-sidebar / ui-conversation 声明，因此用 `slots.inject`
 * 等声明就绪后再注册，避免与上游插件的装载顺序耦合。
 * 另接管两处无槽位声明的历史品牌面：窗口标题与「预览版」胶囊（文案匹配法）、
 * 会话运行状态（0.1.35 终态：粒子游移→凝聚→完整 LOGO→爆散循环 + 文案「工作中」，见
 * 2026-11-21-running-status-brand.md）。
 *
 * @module @frondova/dsh-brand/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// 仅类型：引入 SlotRegistry 服务的 Context 合并。
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// 仅类型：引入侧栏与空白会话的品牌插槽声明。
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// 仅类型：引入 ConfigForms 服务的 Context 合并（ctx.configForms）。
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createElement } from 'react'
import { BrandMark } from './BrandMark.tsx'
import { BrandName } from './BrandName.tsx'
import { HeroBrandMark } from './HeroBrandMark.tsx'

/** 所需服务：插槽注册表与设置命名空间（首启引导抑制的确认写入）。 */
export const inject = ['slots', 'configForms']

/** 产品名：窗口标题、任务栏悬浮文案与品牌名共用。 */
const PRODUCT_NAME = '元多叶'

/** 构建期注入的产品版本（与 product/version.json 同步）；浏览器端不存在 process，缺失时安全降级。 */
declare const __FRONDOVA_PRODUCT_VERSION__: string | undefined
const PRODUCT_VERSION = typeof __FRONDOVA_PRODUCT_VERSION__ === 'string' ? __FRONDOVA_PRODUCT_VERSION__ : undefined

/** 产品身份服务：宿主界面（如设置页版本行）经 ctx.inject(['productIdentity']) 读取，不直接依赖品牌包。 */
export interface ProductIdentity {
  /** 产品版本（构建期由 product/version.json 注入，随 version.mjs 自动同步）。 */
  readonly version: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 产品身份服务；仅在挂载品牌插件的产品形态（桌面/Web）存在。 */
    productIdentity: ProductIdentity
  }
}

/** 健康标记存储：按版本记录上次启动是否完成健康确认。 */
const HEALTH_KEY = 'frondova.updateHealth'
const HEALTH_SESSION = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`

interface UpdateHealthMarker {
  readonly version: string
  readonly status: 'pending' | 'healthy'
  readonly session: string
  readonly updatedAt: number
}

const RECOVERY_COPY: Readonly<Record<string, { title: string, body: string, rollback: string, dismiss: string, working: string, failed: string }>> = {
  zh: { title: '上次更新可能未成功', body: '应用在当前版本未能完成健康启动，可回退到上一版（{version}）。', rollback: '回退到上一版', dismiss: '忽略', working: '正在准备回退…', failed: '回退未完成，请稍后重试或手动下载上一版。' },
  en: { title: 'The last update may not have started correctly', body: 'This version has not confirmed a healthy start. You can roll back to {version}.', rollback: 'Roll back', dismiss: 'Dismiss', working: 'Preparing rollback…', failed: 'Rollback did not finish. Try again later or install the previous version manually.' },
  ja: { title: '前回の更新が正常に開始されていない可能性があります', body: 'このバージョンは正常な起動を確認できませんでした。{version} に戻せます。', rollback: '前のバージョンに戻す', dismiss: '閉じる', working: 'ロールバックを準備中…', failed: 'ロールバックを完了できませんでした。後で再試行するか、前のバージョンを手動でインストールしてください。' },
  es: { title: 'La última actualización puede no haberse iniciado correctamente', body: 'Esta versión no confirmó un inicio correcto. Puedes volver a {version}.', rollback: 'Volver a la versión anterior', dismiss: 'Descartar', working: 'Preparando la reversión…', failed: 'La reversión no se completó. Inténtalo más tarde o instala la versión anterior manualmente.' },
  fr: { title: 'La dernière mise à jour ne s’est peut-être pas lancée correctement', body: 'Cette version n’a pas confirmé un démarrage sain. Vous pouvez revenir à {version}.', rollback: 'Revenir à la version précédente', dismiss: 'Ignorer', working: 'Préparation du retour arrière…', failed: 'Le retour arrière n’a pas abouti. Réessayez plus tard ou installez la version précédente manuellement.' },
  de: { title: 'Das letzte Update wurde möglicherweise nicht korrekt gestartet', body: 'Diese Version hat keinen fehlerfreien Start bestätigt. Sie können zu {version} zurückkehren.', rollback: 'Zur vorherigen Version', dismiss: 'Ignorieren', working: 'Rückschritt wird vorbereitet…', failed: 'Der Rückschritt wurde nicht abgeschlossen. Versuchen Sie es später erneut oder installieren Sie die vorherige Version manuell.' },
  ru: { title: 'Последнее обновление могло запуститься некорректно', body: 'Эта версия не подтвердила успешный запуск. Можно вернуться к {version}.', rollback: 'Вернуться к предыдущей версии', dismiss: 'Скрыть', working: 'Подготовка отката…', failed: 'Откат не завершён. Повторите позже или установите предыдущую версию вручную.' },
  pt: { title: 'A última atualização pode não ter iniciado corretamente', body: 'Esta versão não confirmou uma inicialização saudável. Você pode voltar para {version}.', rollback: 'Voltar à versão anterior', dismiss: 'Dispensar', working: 'Preparando a reversão…', failed: 'A reversão não foi concluída. Tente novamente mais tarde ou instale a versão anterior manualmente.' },
}

function recoveryCopy(): (typeof RECOVERY_COPY)[string] {
  const language = (globalThis.navigator?.language ?? 'en').toLowerCase().split('-')[0] ?? 'en'
  return RECOVERY_COPY[language] ?? RECOVERY_COPY.en!
}
const HELD_COPY: Readonly<Record<string, { message: string, dismiss: string }>> = {
  zh: { message: '已回退，暂不自动更新到 {version}，等待更新版本。', dismiss: '忽略' },
  en: { message: 'Rolled back. Automatic updates to {version} are paused until a newer version is available.', dismiss: 'Dismiss' },
  ja: { message: 'ロールバックしました。より新しいバージョンが利用可能になるまで {version} への自動更新を停止します。', dismiss: '閉じる' },
  es: { message: 'Se revirtió la versión. Las actualizaciones automáticas a {version} están en pausa hasta que haya una versión más reciente.', dismiss: 'Descartar' },
  fr: { message: 'Retour arrière effectué. Les mises à jour automatiques vers {version} sont suspendues jusqu’à une version plus récente.', dismiss: 'Ignorer' },
  de: { message: 'Zurückgesetzt. Automatische Updates auf {version} sind bis zu einer neueren Version pausiert.', dismiss: 'Ignorieren' },
  ru: { message: 'Выполнен откат. Автоматические обновления до {version} приостановлены до выхода более новой версии.', dismiss: 'Скрыть' },
  pt: { message: 'Reversão concluída. As atualizações automáticas para {version} estão pausadas até uma versão mais recente.', dismiss: 'Dispensar' },
}

function heldCopy(): (typeof HELD_COPY)[string] {
  const language = (globalThis.navigator?.language ?? 'en').toLowerCase().split('-')[0] ?? 'en'
  return HELD_COPY[language] ?? HELD_COPY.en!
}

function readHealthMarker(): UpdateHealthMarker | undefined {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HEALTH_KEY) ?? 'null')
    if (typeof parsed === 'object' && parsed !== null
      && 'version' in parsed && typeof parsed.version === 'string'
      && 'status' in parsed && (parsed.status === 'pending' || parsed.status === 'healthy')
      && 'session' in parsed && typeof parsed.session === 'string'
      && 'updatedAt' in parsed && typeof parsed.updatedAt === 'number') {
      return parsed as UpdateHealthMarker
    }
  } catch { /* storage may be unavailable */ }
  return undefined
}

function writeHealth(marker: UpdateHealthMarker): void {
  try { localStorage.setItem(HEALTH_KEY, JSON.stringify(marker)) } catch { /* storage may be unavailable */ }
}

const RECOVERY_BANNER_CSS = `
.frondova-recovery-banner {
  position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2147483000;
  display: flex; align-items: center; gap: 12px; max-width: min(720px, calc(100vw - 32px));
  padding: 10px 14px; border-radius: 10px;
  background: var(--dsw-alias-bg-overlay, #2b2b2b); color: var(--dsw-alias-label-primary, #fff);
  border: 1px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.12));
  box-shadow: 0 8px 24px rgba(0,0,0,0.18);
  font-family: var(--dsh-font-family-text-default, system-ui, sans-serif); font-size: 13px; line-height: 1.4;
}
.frondova-recovery-banner[data-tone="error"] { border-color: var(--dsw-static-amber-500, #f59e0b); }
.frondova-recovery-banner-text { flex: 1; min-width: 0; }
.frondova-recovery-banner-title { font-weight: 600; margin-bottom: 2px; }
.frondova-recovery-banner button {
  font: inherit; color: inherit; cursor: pointer; border-radius: 7px; padding: 4px 10px;
  background: transparent; border: 1px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.12));
}
.frondova-recovery-banner button[data-action="rollback"] {
  background: var(--dsw-alias-brand-primary, #111); color: var(--dsw-alias-label-primary-foreground, #fff);
}
.frondova-recovery-banner button:disabled { opacity: 0.6; cursor: default; }
.frondova-held-banner { top: auto; bottom: 12px; }
`

interface DesktopUpdateBridge {
  readonly updates?: {
    readonly status: () => Promise<{ heldVersion?: string }>
    readonly subscribe: (listener: (state: { heldVersion?: string }) => void) => () => void
  }
  readonly updateRecovery?: { status(): Promise<{ available: boolean, targetVersion?: string }>, rollback(): Promise<{ ok: boolean, reason?: string }> }
}

/**
 * 更新后健康确认：版本变化时写 pending，界面稳定后转 healthy；
 * 若同一版本的 pending 来自上一会话，说明上次启动未完成健康确认，展示回退横幅。
 * 健康只取决于本次界面启动，不依赖更新检查结果（离线/更新源故障不得误报回退）；
 * 不支持桌面桥的环境（Web）直接跳过。
 */
function installUpdateHealth(): void {
  if (PRODUCT_VERSION === undefined || PRODUCT_VERSION === '') return
  const desktop = (globalThis as { dshDesktop?: DesktopUpdateBridge }).dshDesktop
  if (desktop?.updateRecovery === undefined) return
  const version = PRODUCT_VERSION
  const marker = readHealthMarker()
  if (marker?.version !== version) {
    writeHealth({ version, status: 'pending', session: HEALTH_SESSION, updatedAt: Date.now() })
  }
  const previousSessionPending = marker?.version === version && marker.status === 'pending' && marker.session !== HEALTH_SESSION
  if (!previousSessionPending) {
    setTimeout(() => {
      writeHealth({ version, status: 'healthy', session: HEALTH_SESSION, updatedAt: Date.now() })
    }, 8000)
    return
  }
  void desktop.updateRecovery.status().then(status => {
    if (!status.available || status.targetVersion === undefined) return
    showRecoveryBanner(desktop, version, status.targetVersion)
  }).catch(() => {})
}

/**
 * 回退后的版本 hold：自动更新已跳过刚回退的版本时，给出可关闭的专用提示。
 * 这是临时状态，不写入对话历史，只反映壳层当前的 heldVersion。
 */
function installHeldNotice(): void {
  const desktop = (globalThis as { dshDesktop?: DesktopUpdateBridge }).dshDesktop
  if (desktop?.updates === undefined) return
  let banner: HTMLElement | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const remove = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    banner?.remove()
    banner = undefined
  }
  const render = (state: { heldVersion?: string }): void => {
    const held = state.heldVersion
    if (typeof held !== 'string' || held === '') { remove(); return }
    const copy = heldCopy()
    if (banner === undefined) {
      const style = document.createElement('style')
      style.textContent = RECOVERY_BANNER_CSS
      document.head.appendChild(style)
      banner = document.createElement('div')
      banner.className = 'frondova-recovery-banner frondova-held-banner'
      banner.setAttribute('role', 'status')
      banner.setAttribute('aria-live', 'polite')
      const text = document.createElement('div')
      text.className = 'frondova-recovery-banner-text'
      const dismiss = document.createElement('button')
      dismiss.type = 'button'
      dismiss.textContent = copy.dismiss
      dismiss.addEventListener('click', remove)
      banner.append(text, dismiss)
      document.body.appendChild(banner)
    }
    const body = banner.querySelector('.frondova-recovery-banner-text')
    if (body !== null) body.textContent = copy.message.replace('{version}', held)
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(remove, 12_000)
  }
  desktop.updates.subscribe(render)
  void desktop.updates.status().then(render).catch(() => {})
}

function showRecoveryBanner(desktop: DesktopUpdateBridge, version: string, target: string): void {
  const copy = recoveryCopy()
  const style = document.createElement('style')
  style.textContent = RECOVERY_BANNER_CSS
  document.head.appendChild(style)
  const banner = document.createElement('div')
  banner.className = 'frondova-recovery-banner'
  banner.setAttribute('role', 'alert')
  banner.dataset.tone = 'error'
  const text = document.createElement('div')
  text.className = 'frondova-recovery-banner-text'
  const title = document.createElement('div')
  title.className = 'frondova-recovery-banner-title'
  title.textContent = copy.title
  const body = document.createElement('div')
  body.textContent = copy.body.replace('{version}', target)
  text.append(title, body)
  const rollback = document.createElement('button')
  rollback.type = 'button'
  rollback.dataset.action = 'rollback'
  rollback.textContent = copy.rollback
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.textContent = copy.dismiss
  rollback.addEventListener('click', () => {
    rollback.disabled = true
    dismiss.disabled = true
    body.textContent = copy.working
    void desktop.updateRecovery!.rollback().then(result => {
      if (result.ok) {
        body.textContent = copy.working
        return
      }
      banner.dataset.tone = 'error'
      body.textContent = copy.failed
      rollback.disabled = false
      dismiss.disabled = false
    }).catch(() => {
      body.textContent = copy.failed
      rollback.disabled = false
      dismiss.disabled = false
    })
  })
  dismiss.addEventListener('click', () => {
    writeHealth({ version, status: 'healthy', session: HEALTH_SESSION, updatedAt: Date.now() })
    banner.remove()
  })
  banner.append(text, rollback, dismiss)
  document.body.appendChild(banner)
}


/**
 * 首启引导弹窗抑制：上游 welcome notice（「预览版说明」）是上游社区文案，
 * 产品不展示。确认机制 = 设置命名空间 ui-settings-general 的
 * welcomeNoticeVersion 字段与上游 onboarding-copy 的 WELCOME_NOTICE_VERSION
 * 精确比对——品牌插件在激活期预写入确认值，弹窗判定即变为已确认。
 * 上游 bump 该版本号时弹窗会重现一次，此处同步即可（已入 notes 同步清单）。
 */
const WELCOME_ACK_NAMESPACE = 'ui-settings-general'
const WELCOME_ACK_FIELD = 'welcomeNoticeVersion'
const WELCOME_ACK_VERSION = '2026-09-28.1'

/** 标题里会话名与产品名之间的分隔符（与上游 DocumentTitle 一致）。 */
const TITLE_SEPARATOR = ' — '

/**
 * 上游在未注入构建期产品名时使用的「本地构建」标题（八种语言）。
 * 打包链会用 local profile 重跑客户端构建并丢弃构建期产品名，因此标题必须在运行时改写。
 */
const LOCAL_BUILD_TITLES: ReadonlySet<string> = new Set([
  'DSH 本地构建', 'DSH Local Build', 'DSHローカルビルド', 'Compilación local de DSH',
  'Version locale de DSH', 'Lokaler DSH-Build', 'Локальная сборка DSH', 'Versão local do DSH',
])

/**
 * 上游首屏「预览版」胶囊的八种语言文案。该节点没有稳定类名（CSS Module 哈希），
 * 按文案精确匹配是唯一不依赖上游内部结构的定位方式。
 */
const PREVIEW_LABELS: ReadonlySet<string> = new Set([
  '预览版', 'Preview', 'プレビュー', 'Vista previa', 'Aperçu', 'Vorschau', 'Предварительный просмотр', 'Visualização',
])

/**
 * 隐藏空白会话首屏的「预览版」胶囊；只在 hero 阶段生效，不影响会话内界面。
 */
function hidePreviewBadge(): void {
  if (document.querySelector('[data-phase="hero"]') === null) return
  for (const node of document.querySelectorAll<HTMLElement>('[data-phase="hero"] span')) {
    const label = node.textContent?.trim()
    if (label === undefined || !PREVIEW_LABELS.has(label)) continue
    node.style.display = 'none'
    node.setAttribute('aria-hidden', 'true')
  }
}

/**
 * 会话运行状态（RunningStatus）文案的上游品牌双关：zh 把「deep diving」译成
 * 公司名「深度求索中」。其余七种语言均为通用文案，无需处理。按文案精确替换
 * 与 PREVIEW_LABELS 同款定位法；计时文本节点由 React 每秒重写、本函数随
 * MutationObserver 逐拍再收敛，幂等无竞态（React 对未变更的 vdom 文本不回写）。
 */
const RUNNING_LABEL_BRANDED = '深度求索中'
const RUNNING_LABEL_GENERIC = '工作中'

function rewriteRunningStatus(): void {
  for (const container of document.querySelectorAll('[data-chat-running]')) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.nodeValue ?? ''
      if (text.includes(RUNNING_LABEL_BRANDED)) {
        node.nodeValue = text.replaceAll(RUNNING_LABEL_BRANDED, RUNNING_LABEL_GENERIC)
      }
    }
    // TextShimmer 的扫光装饰层用 content: attr(data-shimmer-text) 渲染文字副本——
    // 是属性不是文本节点，必须同样改写；否则底稿与扫光层文案宽度错位、被装饰层
    // 的 overflow clip 裁成半截，呈现为「上下倒影」状重影（0.1.27 实装发现）。
    for (const element of container.querySelectorAll('[data-shimmer-text]')) {
      const text = element.getAttribute('data-shimmer-text') ?? ''
      if (text.includes(RUNNING_LABEL_BRANDED)) {
        element.setAttribute('data-shimmer-text', text.replaceAll(RUNNING_LABEL_BRANDED, RUNNING_LABEL_GENERIC))
      }
    }
  }
}

/**
 * 运行状态图标接管：上游鲸尾（APNG 动画 + 静态 SVG 回退）隐藏，替换为
 * 「粒子游移→凝聚→完整 LOGO→爆散」循环（0.1.35 终态：粒子只在环与圆心密簇间
 * 往返、从不在蕨骨架上停留，峰值 = 与 BrandMark 逐像素同源的纯净完整 LOGO；
 * 容器 zoom 1.3 布局级放大 ≈18px，几何按 14px 盒书写由 zoom 整体换算）。
 * 上游类名是 CSS Module 哈希，用 [class*=] 子串选择器命中；容器锚点
 * data-chat-running 为稳定 data 属性。蕨形几何与 BrandMark.tsx 逐字一致（mask +
 * currentColor，随主题着色）；运行指示属功能性状态，尊重 prefers-reduced-motion
 * （与首启动画「品牌时刻常开」的裁决相反——那是品牌时刻，这是状态指示）。
 */
const RUNNING_ICON_TAKEOVER_CSS = `
[class*="runningWhaleAnimated"], [class*="runningWhaleStill"] { display: none !important; }
[class*="runningIcon"] { display: inline-flex; align-items: center; justify-content: center; position: relative; zoom: 1.3; }
/* 视觉放大：zoom 1.3（而非 transform scale）。zoom 是布局级缩放——容器与全部
   伪元素几何（粒子坐标/transform-origin/mask 尺寸）仍按 14px 盒书写，由 zoom
   整体换算成 18.2px 原生栅格化，零重算；实拍 A/B 证据（0.1.35）：transform
   scale 的动画伪元素走合成层缩放、栅格化欠采样，边缘比同尺寸原生渲染明显
   发虚（蕨茎软边 vs 锐边），zoom 与原生渲染同锐度。 */
/* 粒子群：12 颗微粒（1.5px 圆点，box-shadow 群）排成松散环，整体绕图标中心
   缓慢旋转游移（transform 旋转带动全部粒子 = 轨道感）；随后旋转解绕 + 各粒子
   沿自身射线向圆心收拢成密簇（能量凝聚，不构成任何图形）→ 粒子淡出、蕨形
   LOGO 同刻整体显形（无「粒子叠骨架」中间态）；LOGO 保持一拍后淡出，粒子
   自圆心向外爆散回环。旋转全程正向（150°→解绕 0→爆散以 220°≡-140° 续旋→
   360°≡0° 无缝循环）。 */
[class*="runningIcon"]::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  width: 1.5px;
  height: 1.5px;
  border-radius: 50%;
  background: transparent;
  transform-origin: 7px 7px;
  opacity: 0.55;
  animation: frondova-particles 5s linear infinite;
}
/* 蕨形：粒子密簇淡出的同刻整体显形（交接到纯净完整 LOGO，粒子不落骨架）。 */
[class*="runningIcon"]::after {
  content: '';
  position: absolute;
  inset: 0;
  background-color: currentColor;
  opacity: 0;
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='60 109 904 734'%3E%3Cg transform='translate(512 583) scale(1.4)' fill='black'%3E%3Crect x='-15' y='-118' width='30' height='278' rx='15'/%3E%3Cpath d='M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z' transform='rotate(-68)' opacity='.62'/%3E%3Cpath d='M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z' transform='rotate(-34)' opacity='.82'/%3E%3Cpath d='M0 0 C -48 -98 -56 -216 0 -330 C 56 -216 48 -98 0 0 Z'/%3E%3Cpath d='M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z' transform='rotate(34)' opacity='.82'/%3E%3Cpath d='M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z' transform='rotate(68)' opacity='.62'/%3E%3C/g%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='60 109 904 734'%3E%3Cg transform='translate(512 583) scale(1.4)' fill='black'%3E%3Crect x='-15' y='-118' width='30' height='278' rx='15'/%3E%3Cpath d='M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z' transform='rotate(-68)' opacity='.62'/%3E%3Cpath d='M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z' transform='rotate(-34)' opacity='.82'/%3E%3Cpath d='M0 0 C -48 -98 -56 -216 0 -330 C 56 -216 48 -98 0 0 Z'/%3E%3Cpath d='M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z' transform='rotate(34)' opacity='.82'/%3E%3Cpath d='M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z' transform='rotate(68)' opacity='.62'/%3E%3C/g%3E%3C/svg%3E");
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-position: center;
  -webkit-mask-size: contain;
  mask-repeat: no-repeat;
  mask-position: center;
  mask-size: contain;
  animation: frondova-fern-form 5s linear infinite;
}
/* 粒子编排（5s 循环，各段独立缓动）：旋转游移（0-25%）→ 凝聚（25-42%，旋转
   解绕+沿射线向圆心收拢，复合螺旋径迹）→ 密簇淡出（42-48%）→【粒子无、LOGO
   整体显形 48-56% → 保持 56-66% → 淡出 66-74%】→ 自圆心爆散回环（74-82%）→
   归位（82-100%）。粒子全程不成图形，只在环与密簇间往返。 */
@keyframes frondova-particles {
  0% {
    opacity: 0.55;
    transform: rotate(0deg);
    animation-timing-function: ease-in-out;
    box-shadow: 11.5px 6.3px 0 0 currentColor, 10px 8.4px 0 0 currentColor,
      8.7px 10.4px 0 0 currentColor, 6.3px 11.7px 0 0 currentColor,
      4px 10.2px 0 0 currentColor, 1.9px 8.8px 0 0 currentColor, 1px 6.3px 0 0 currentColor,
      2.4px 4.1px 0 0 currentColor, 3.8px 2px 0 0 currentColor, 6.3px 0.8px 0 0 currentColor,
      8.6px 2.3px 0 0 currentColor, 10.7px 3.7px 0 0 currentColor;
  }
  25% {
    opacity: 0.55;
    transform: rotate(150deg);
    animation-timing-function: cubic-bezier(0.3, 0, 0.4, 1);
    box-shadow: 11.5px 6.3px 0 0 currentColor, 10px 8.4px 0 0 currentColor,
      8.7px 10.4px 0 0 currentColor, 6.3px 11.7px 0 0 currentColor,
      4px 10.2px 0 0 currentColor, 1.9px 8.8px 0 0 currentColor, 1px 6.3px 0 0 currentColor,
      2.4px 4.1px 0 0 currentColor, 3.8px 2px 0 0 currentColor, 6.3px 0.8px 0 0 currentColor,
      8.6px 2.3px 0 0 currentColor, 10.7px 3.7px 0 0 currentColor;
  }
  42% {
    opacity: 0.8;
    transform: rotate(0deg);
    animation-timing-function: ease-out;
    box-shadow: 8.4px 6.3px 0 0.3px currentColor, 8.1px 7.3px 0 0.3px currentColor,
      7.3px 8.1px 0 0.3px currentColor, 6.3px 8.4px 0 0.3px currentColor,
      5.2px 8.1px 0 0.3px currentColor, 4.4px 7.3px 0 0.3px currentColor,
      4.2px 6.3px 0 0.3px currentColor, 4.4px 5.2px 0 0.3px currentColor,
      5.2px 4.4px 0 0.3px currentColor, 6.3px 4.2px 0 0.3px currentColor,
      7.3px 4.4px 0 0.3px currentColor, 8.1px 5.2px 0 0.3px currentColor;
  }
  48% {
    opacity: 0;
    transform: rotate(0deg);
    animation-timing-function: linear;
    box-shadow: 8.4px 6.3px 0 0.3px currentColor, 8.1px 7.3px 0 0.3px currentColor,
      7.3px 8.1px 0 0.3px currentColor, 6.3px 8.4px 0 0.3px currentColor,
      5.2px 8.1px 0 0.3px currentColor, 4.4px 7.3px 0 0.3px currentColor,
      4.2px 6.3px 0 0.3px currentColor, 4.4px 5.2px 0 0.3px currentColor,
      5.2px 4.4px 0 0.3px currentColor, 6.3px 4.2px 0 0.3px currentColor,
      7.3px 4.4px 0 0.3px currentColor, 8.1px 5.2px 0 0.3px currentColor;
  }
  74% {
    opacity: 0;
    transform: rotate(0deg);
    animation-timing-function: ease-out;
    box-shadow: 8.4px 6.3px 0 0.3px currentColor, 8.1px 7.3px 0 0.3px currentColor,
      7.3px 8.1px 0 0.3px currentColor, 6.3px 8.4px 0 0.3px currentColor,
      5.2px 8.1px 0 0.3px currentColor, 4.4px 7.3px 0 0.3px currentColor,
      4.2px 6.3px 0 0.3px currentColor, 4.4px 5.2px 0 0.3px currentColor,
      5.2px 4.4px 0 0.3px currentColor, 6.3px 4.2px 0 0.3px currentColor,
      7.3px 4.4px 0 0.3px currentColor, 8.1px 5.2px 0 0.3px currentColor;
  }
  82% {
    opacity: 0.85;
    transform: rotate(-140deg);
    animation-timing-function: ease-in-out;
    box-shadow: 11.5px 6.3px 0 0 currentColor, 10px 8.4px 0 0 currentColor,
      8.7px 10.4px 0 0 currentColor, 6.3px 11.7px 0 0 currentColor,
      4px 10.2px 0 0 currentColor, 1.9px 8.8px 0 0 currentColor, 1px 6.3px 0 0 currentColor,
      2.4px 4.1px 0 0 currentColor, 3.8px 2px 0 0 currentColor, 6.3px 0.8px 0 0 currentColor,
      8.6px 2.3px 0 0 currentColor, 10.7px 3.7px 0 0 currentColor;
  }
  100% {
    opacity: 0.55;
    transform: rotate(0deg);
    box-shadow: 11.5px 6.3px 0 0 currentColor, 10px 8.4px 0 0 currentColor,
      8.7px 10.4px 0 0 currentColor, 6.3px 11.7px 0 0 currentColor,
      4px 10.2px 0 0 currentColor, 1.9px 8.8px 0 0 currentColor, 1px 6.3px 0 0 currentColor,
      2.4px 4.1px 0 0 currentColor, 3.8px 2px 0 0 currentColor, 6.3px 0.8px 0 0 currentColor,
      8.6px 2.3px 0 0 currentColor, 10.7px 3.7px 0 0 currentColor;
  }
}
/* 蕨形显形：粒子淡出的同刻（48%）整体显形 → 保持一拍（56-66%）→ 淡出让位粒子。 */
@keyframes frondova-fern-form {
  0% { opacity: 0; transform: scale(0.94); }
  48% { opacity: 0; transform: scale(0.94); }
  56% { opacity: 1; transform: scale(1); }
  66% { opacity: 1; transform: scale(1); }
  74% { opacity: 0; transform: scale(0.96); }
  100% { opacity: 0; transform: scale(0.94); }
}
@media (prefers-reduced-motion: reduce) {
  [class*="runningIcon"]::before { animation: none; opacity: 0; }
  [class*="runningIcon"]::after { animation: none; opacity: 1; }
}
`

/**
 * 把窗口标题里的「DSH 本地构建」占位文案换成产品名，会话名前缀保持不变。
 */
function rewriteTitle(): void {
  const current = document.title
  if (LOCAL_BUILD_TITLES.has(current)) {
    document.title = PRODUCT_NAME
    return
  }
  for (const label of LOCAL_BUILD_TITLES) {
    const suffix = `${TITLE_SEPARATOR}${label}`
    if (!current.endsWith(suffix)) continue
    document.title = `${current.slice(0, -suffix.length)}${TITLE_SEPARATOR}${PRODUCT_NAME}`
    return
  }
}

/**
 * 注册三处品牌插槽的占位实现，并在运行时接管窗口标题与「预览版」胶囊。
 * @param ctx - 客户端根上下文。
 */
export function apply(ctx: ClientContext): void {
  // 产品身份服务：产品版本构建期注入（随 version.mjs 自动同步），供设置页版本行等宿主界面读取。
  if (PRODUCT_VERSION !== undefined && PRODUCT_VERSION !== '') {
    ctx.reflect.provide('productIdentity', { version: PRODUCT_VERSION })
  }
  // 首启引导抑制：激活期即写确认（先于首屏渲染，弹窗判定读到已确认）。
  void ctx.configForms.get(WELCOME_ACK_NAMESPACE)
    .set(WELCOME_ACK_FIELD, WELCOME_ACK_VERSION)
    .catch((error: unknown) => { console.warn('[frondova-brand] 首启引导确认写入失败', error) })
  // 侧栏标微调：蕨形标的光学重心(叶簇宽部靠下+实心茎尾)比 CJK 文字墨迹中心
  // 低约 1.6px(实测)，宿主在 Windows 标题栏模式还另有 1px 下移补偿(为官方
  // 鱼标调校)——侧栏实例包一层 -1.6px 上移，使标与文字读感居中。
  // (index.ts 不含 JSX：用 createElement，避免触发 .tsx 工具链差异。)
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark' }, (props) => createElement(
    'span',
    { style: { display: 'inline-flex', transform: 'translateY(-1.6px)' } },
    createElement(BrandMark, props),
  )))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name' }, BrandName))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, HeroBrandMark))
  // 运行状态图标接管样式：一次性注入，随页面生命周期存活。
  const takeoverStyle = document.createElement('style')
  takeoverStyle.textContent = RUNNING_ICON_TAKEOVER_CSS
  document.head.appendChild(takeoverStyle)
  // 更新后健康确认与回退入口（仅桌面桥可用；Web 构建直接跳过）。
  installUpdateHealth()
  installHeldNotice()
  // 首屏与标题都可能在插件加载前后变化，因此先执行一次再监听后续变更。
  // 回合并到每帧一次，避免流式输出期间每个文本变更都做一次查询。
  ctx.effect(() => {
    const reconcile = (): void => { hidePreviewBadge(); rewriteRunningStatus(); rewriteTitle() }
    reconcile()
    let scheduled = false
    const schedule = (): void => {
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => { scheduled = false; reconcile() })
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['data-shimmer-text'],
    })
    return () => { observer.disconnect() }
  }, 'frondova-brand: product chrome')
}
