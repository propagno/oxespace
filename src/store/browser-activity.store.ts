import { create } from 'zustand'
import type { BrowserPreviewEvent } from '../../shared/types/browser-preview'

type Running = NonNullable<BrowserPreviewEvent['automation']> & {
  ownerKey: string
  tabId: string
  since: number
}
interface ActivityState {
  active: Map<string, Running>
  update(event: BrowserPreviewEvent): void
  clear(ownerKey: string, tabId: string): void
}

/** Only in-flight operations, never page text, URL, arguments or identifiers for replay. */
export const useBrowserActivity = create<ActivityState>((set, get) => ({
  active: new Map(),
  update({ ownerKey, tabId, automation }) {
    if (!automation) return
    if (automation.state === 'interrupted' || automation.state === 'verified') {
      get().clear(ownerKey, tabId)
      return
    }
    const active = new Map(get().active)
    active.set(ownerKey, { ...automation, ownerKey, tabId, since: Date.now() - automation.elapsedMs })
    set({ active })
  },
  clear(ownerKey, tabId) {
    if (get().active.get(ownerKey)?.tabId !== tabId) return
    const active = new Map(get().active)
    active.delete(ownerKey)
    set({ active })
  }
}))
