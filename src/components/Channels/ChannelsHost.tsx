import { lazy, Suspense, useEffect, useState, type ReactElement } from 'react'
import { Hash } from 'lucide-react'
import { commandText } from '../../commands/commandText'
import { i18n } from '../../i18n'
import { registerCommands } from '../../utils/commandRegistry'

const ChannelsDialog = lazy(() => import('./ChannelsDialog').then(module => ({ default: module.ChannelsDialog })))

/** Event the palette or sidebar sends to open Channels. */
export const OPEN_CHANNELS_EVENT = 'oxe:open-channels'

export interface OpenChannelsDetail {
  channelId?: string
  focusCreate?: boolean
}

export function dispatchOpenChannels(detail?: OpenChannelsDetail): void {
  window.dispatchEvent(new CustomEvent<OpenChannelsDetail>(OPEN_CHANNELS_EVENT, { detail }))
}

/**
 * C6 · Channels (beta). Nothing shows, not even the palette command, unless the beta is on in this app
 * (`channelsBeta` in experimental.json or OXESPACE_EXPERIMENTAL_CHANNELS=1). The dialog's code loads when opened.
 */
export function ChannelsHost(): ReactElement | null {
  const [enabled, setEnabled] = useState(false)
  const [open, setOpen] = useState(false)
  const [initialChannelId, setInitialChannelId] = useState<string | null>(null)
  const [initialFocusCreate, setInitialFocusCreate] = useState(false)

  useEffect(() => {
    const api = window.oxe?.channel
    if (!api) return
    let live = true
    api.state().then(state => { if (live) setEnabled(Boolean(state?.enabled)) }, () => {})
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!enabled) return
    let unregister = () => {}
    const register = (): void => {
      unregister()
      unregister = registerCommands('channels', [{
        id: 'thread.channels',
        icon: Hash,
        ...commandText('OxeChat', 'thread.channels', { keywords: ['channels', 'canais', 'team', 'equipe', 'agents', 'agentes', 'room', 'sala'] }),
        run: () => { requestAnimationFrame(() => dispatchOpenChannels()) }
      }])
    }
    register()
    i18n.on('languageChanged', register)
    const show = (event: Event): void => {
      const detail = (event as CustomEvent<OpenChannelsDetail | undefined>).detail
      setInitialChannelId(detail?.channelId ?? null)
      setInitialFocusCreate(Boolean(detail?.focusCreate))
      setOpen(true)
    }
    window.addEventListener(OPEN_CHANNELS_EVENT, show)
    return () => {
      window.removeEventListener(OPEN_CHANNELS_EVENT, show)
      i18n.off('languageChanged', register)
      unregister()
    }
  }, [enabled])

  if (!enabled || !open) return null
  return (
    <Suspense fallback={null}>
      <ChannelsDialog
        initialChannelId={initialChannelId}
        initialFocusCreate={initialFocusCreate}
        onClose={() => { setOpen(false); setInitialChannelId(null); setInitialFocusCreate(false) }}
      />
    </Suspense>
  )
}
