import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import type { BrowserPreviewMountResult } from '../../../shared/types/browser-preview'

interface Lease {
  ownerKey: string
  threadId: string
  tabId: string
  mounted: Promise<BrowserPreviewMountResult>
}

// Only a navigation away from an opted-in conversation can retain its active page.
// Main still owns the grant and restricts which operations may run in the background.
const retained = new Map<string, () => void>()
const maxRetained = 4
const idleMs = 10 * 60_000

export function reclaimPreview(ownerKey: string): void {
  retained.get(ownerKey)?.()
}

function isAway(threadId: string): boolean {
  const state = useThreadStore.getState()
  return Boolean(state.selectedId && state.selectedId !== threadId && state.secondaryId !== threadId &&
    state.threads.some(thread => thread.id === threadId && !thread.archived) &&
    useThreadWorkbenchStore.getState().views[threadId]?.panel === 'preview')
}

export function retainPreview({ ownerKey, threadId, tabId, mounted }: Lease, nextSequence: () => number): boolean {
  if (ownerKey !== 'thread:' + threadId || !isAway(threadId)) return false
  reclaimPreview(ownerKey)
  if (retained.size >= maxRetained) retained.values().next().value?.()
  const release = (): void => {
    if (retained.get(ownerKey) !== release) return
    retained.delete(ownerKey)
    clearTimeout(timer)
    offThread()
    offPanel()
    window.removeEventListener('pagehide', release)
    void mounted.then(({ lease }) => window.oxe.browserPreview.close({ ownerKey, tabId, lease })).catch(() => {})
  }
  const check = (): void => { if (!isAway(threadId)) release() }
  const offThread = useThreadStore.subscribe((next, prev) => {
    if (next.threads !== prev.threads || next.selectedId !== prev.selectedId || next.secondaryId !== prev.secondaryId) check()
  })
  const offPanel = useThreadWorkbenchStore.subscribe((next, prev) => {
    if (next.views[threadId]?.panel !== prev.views[threadId]?.panel) check()
  })
  const timer = setTimeout(release, idleMs)
  retained.set(ownerKey, release)
  window.addEventListener('pagehide', release)
  void mounted.then(() => {
    if (retained.get(ownerKey) !== release) return
    return window.oxe.browserPreview.bounds({ ownerKey, tabId, sequence: nextSequence(), x: 0, y: 0, width: 0, height: 0,
      visible: false, backgroundActive: true })
  }).catch(release)
  return true
}
