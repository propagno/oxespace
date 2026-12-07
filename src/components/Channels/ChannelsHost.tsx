import { lazy, Suspense, useEffect, useState, type ReactElement } from 'react'
import { Hash } from 'lucide-react'
import { commandText } from '../../commands/commandText'
import { i18n } from '../../i18n'
import { registerCommands } from '../../utils/commandRegistry'

const ChannelsDialog = lazy(() => import('./ChannelsDialog').then(module => ({ default: module.ChannelsDialog })))

/** Event the palette sends to open Channels. */
export const OPEN_CHANNELS_EVENT = 'oxe:open-channels'

/**
 * C6 · Channels (beta). Nothing shows, not even the palette command, unless the beta is on in this app
 * (`channelsBeta` in experimental.json or OXESPACE_EXPERIMENTAL_CHANNELS=1). The dialog's code loads when opened.
 */
export function ChannelsHost(): ReactElement | null {
  const [enabled, setEnabled] = useState(false)
  const [open, setOpen] = useState(false)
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
    // Again in the new language when it changes, like the other palette sources.
    const register = (): void => {
      unregister()
      unregister = registerCommands('channels', [{ id: 'thread.channels', icon: Hash, ...commandText('OxeChat', 'thread.channels', { keywords: ['channels', 'canais', 'team', 'equipe', 'agents', 'agentes', 'room', 'sala'] }),
        run: () => { requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(OPEN_CHANNELS_EVENT))) } }])
    }
    register()
    i18n.on('languageChanged', register)
    const show = (): void => setOpen(true)
    window.addEventListener(OPEN_CHANNELS_EVENT, show)
    return () => { window.removeEventListener(OPEN_CHANNELS_EVENT, show); i18n.off('languageChanged', register); unregister() }
  }, [enabled])
  if (!enabled || !open) return null
  return <Suspense fallback={null}><ChannelsDialog onClose={() => setOpen(false)} /></Suspense>
}
