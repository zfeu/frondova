/** Installed release version in General Settings, with hidden 5-click unlock in Desktop. */
import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopChannelSource } from './desktop-channel-source.ts'
import css from './CurrentVersionRow.module.css'

const UNLOCK_CLICKS_REQUIRED = 5

/** Channel observation, product version observation, and optional Desktop unlock action injected into CurrentVersionRow. */
export interface CurrentVersionRowInjected {
  hooks: {
    channel: DesktopChannelSource['store']
    /** Product version provided by the product layer; absent in a bare upstream build. */
    product: HostObservable<string | undefined>
  }
  unlock?: () => Promise<void>
}

/** Props for CurrentVersionRow in Web (inactive channel store, no unlock) and Desktop (live channel store + unlock). */
export type CurrentVersionRowProps =
  PropsRuntime<'settings.general.group.updates.item'> &
  PropsLocale<'settings'> &
  InjectFace<CurrentVersionRowInjected>

/**
 * Render the installed version: the product version when the product layer provides it,
 * otherwise the upstream build version. Clicking 5 times in Desktop opens the unlock confirmation.
 * @param props - runtime share, localized copy, channel observation, product version observation, and optional Desktop unlock controls.
 * @returns the current release label and confirmation modal, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ t, useChannel, useProduct, unlock }: CurrentVersionRowProps) {
  const snapshot = useChannel(value => value)
  const product = useProduct(value => value)
  const [clicks, setClicks] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const dismiss = useCallback((): void => { setConfirming(false) }, [])
  const confirmUnlock = useCallback((): void => {
    setConfirming(false)
    /* v8 ignore next -- the confirmation renders only behind a channel state that carries the injected unlock */
    if (unlock === undefined) return
    void unlock()
  }, [unlock])
  const engine = process.env.DSH_CLIENT_VERSION
  const version = product ?? engine
  if (version === undefined) return null
  const label = product !== undefined && engine !== undefined
    ? t('general.currentVersionWithEngine', { version: product, engine })
    : t('general.currentVersion', { version })
  const state = snapshot.state
  const canUnlock = unlock !== undefined
    && state !== undefined
    && !state.unlocked
    && !state.changing
    && state.error === undefined
    && snapshot.pending === undefined
    && !snapshot.failed
  return (
    <>
      <div
        className={css.row}
        onClick={canUnlock ? () => {
          const next = clicks + 1
          if (next >= UNLOCK_CLICKS_REQUIRED) {
            setClicks(0)
            setConfirming(true)
          } else {
            setClicks(next)
          }
        } : undefined}
      >
        {label}
      </div>
      {canUnlock && (
        <Modal
          open={confirming}
          tone="warning"
          title={t('desktop.channel.unlock.title')}
          description={t('desktop.channel.unlock.description')}
          closeLabel={t('close')}
          onClose={dismiss}
          backdropBlur={false}
          footer={(
            <>
              <Button variant="outline" data-modal-autofocus onClick={dismiss}>
                {t('desktop.channel.unlock.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={confirmUnlock}
              >
                {t('desktop.channel.unlock.confirm')}
              </Button>
            </>
          )}
        />
      )}
    </>
  )
}
