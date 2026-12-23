import { useSyncExternalStore } from 'react'
import type { AppView } from '../keyboard/keybindings'

/**
 * The application view on screen. Views stay mounted while hidden (their state survives a switch), so a part that
 * must only act while it is seen reads this instead of its own mount (T40: leaving OxeChat withdraws the archive
 * offer). App sets it with each committed view.
 */
let shown: AppView = 'code'
/** When OxeCode was last shown again after another view (performance.now()), or null. */
let codeReturnedAt: number | null = null
const listeners = new Set<() => void>()

export function setShownView(view: AppView): void {
  if (shown === view) return
  if (view === 'code') codeReturnedAt = performance.now()
  shown = view
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

export function useShownView(): AppView {
  return useSyncExternalStore(subscribe, () => shown, () => shown)
}

/**
 * OXE-504 · Whether OxeCode came back on screen from another view in the last `withinMs`: its terminals, shown again
 * together, then create their WebGL contexts after the switch has painted (webglPool, `load(true)`).
 */
export function returnedToCodeWithin(withinMs = 1_500): boolean {
  return codeReturnedAt !== null && performance.now() - codeReturnedAt <= withinMs
}
