import type { BrowserPreviewTabState } from '../../../shared/types/browser-preview'

export type PreviewTab = Omit<BrowserPreviewTabState, 'title'> & { draftUrl: string }
const DEFAULT_URL = 'http://localhost:3000'
export const NO_TAB: PreviewTab = { id: '', draftUrl: DEFAULT_URL, url: null, loading: false, error: null, canGoBack: false, canGoForward: false }

function samePage(previous: PreviewTab, next: Omit<BrowserPreviewTabState, 'title'>): boolean {
  return previous.id === next.id && previous.url === next.url && previous.error === next.error &&
    previous.loading === next.loading && previous.canGoBack === next.canGoBack && previous.canGoForward === next.canGoForward
}

// A native event may repeat a snapshot or arrive after its tab has closed.
export function updatePreviewTab(current: PreviewTab[], id: string, update: (tab: PreviewTab) => PreviewTab): PreviewTab[] {
  const index = current.findIndex(tab => tab.id === id)
  if (index < 0) return current
  const previous = current[index]
  const next = update(previous)
  if (previous.draftUrl === next.draftUrl && samePage(previous, next)) return current
  const tabs = current.slice()
  tabs[index] = next
  return tabs
}

export function reconcileTabs(current: PreviewTab[], incoming: BrowserPreviewTabState[]): PreviewTab[] {
  const byId = new Map(current.map(tab => [tab.id, tab]))
  const next = incoming.map(tab => {
    const previous = byId.get(tab.id)
    if (previous && samePage(previous, tab)) return previous
    const draftUrl = tab.error !== 'renderer_gone' && previous && previous.draftUrl !== (previous.url ?? DEFAULT_URL)
      ? previous.draftUrl : tab.url ?? DEFAULT_URL
    return { id: tab.id, url: tab.url, draftUrl, loading: tab.loading, error: tab.error, canGoBack: tab.canGoBack, canGoForward: tab.canGoForward }
  })
  return next.length === current.length && next.every((tab, index) => tab === current[index]) ? current : next
}
