import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import type { ThreadSyncCursor } from '../../../shared/types/thread'

const LazyMediaLightbox = lazy(() => import('./MediaLightbox').then(mod => ({ default: mod.MediaLightbox })))

export interface ThreadMediaGalleryContextValue {
  threadId: string
  items: readonly ThreadMediaGalleryItem[]
  openAt: (index: number, customItems?: readonly ThreadMediaGalleryItem[]) => void
  openItem: (item: ThreadMediaGalleryItem) => void
  refresh: () => void
}

const ThreadMediaGalleryContext = createContext<ThreadMediaGalleryContextValue | null>(null)

export function useThreadMediaGallery(): ThreadMediaGalleryContextValue | null {
  return useContext(ThreadMediaGalleryContext)
}

interface ActiveLightboxState {
  items: readonly ThreadMediaGalleryItem[]
  index: number
}

export function ThreadMediaGalleryProvider({
  threadId,
  eventCount,
  sync,
  workspaceId,
  rootPath,
  children
}: {
  threadId: string
  eventCount: number
  sync?: ThreadSyncCursor
  workspaceId?: string
  rootPath?: string
  children: ReactNode
}): ReactElement {
  const [items, setItems] = useState<ThreadMediaGalleryItem[]>([])
  const [lightbox, setLightbox] = useState<ActiveLightboxState | null>(null)
  const seqRef = useRef(0)
  const scope = JSON.stringify([threadId, workspaceId, rootPath, sync?.epoch])
  const [previousScope, setPreviousScope] = useState(scope)
  if (scope !== previousScope) {
    setPreviousScope(scope)
    setItems([])
    setLightbox(null)
  }

  const refresh = useCallback(() => {
    const api = window.oxe?.media?.threadGallery
    if (!threadId || typeof api !== 'function') {
      setItems([])
      return
    }
    const seq = ++seqRef.current
    void api(threadId).then(
      next => {
        if (seq === seqRef.current && Array.isArray(next)) {
          setItems(current => !current.length && !next.length ? current : next)
        }
      },
      () => {
        if (seq === seqRef.current) setItems([])
      }
    )
  }, [threadId])

  useEffect(() => {
    seqRef.current++
  }, [scope])

  useEffect(() => {
    const timer = window.setTimeout(() => refresh(), 120)
    return () => window.clearTimeout(timer)
  }, [scope, eventCount, sync?.revision, refresh])

  const openAt = useCallback((index: number, customItems?: readonly ThreadMediaGalleryItem[]) => {
    const list = customItems && customItems.length > 0 ? customItems : items
    if (list.length === 0) return
    const clamped = Math.max(0, Math.min(list.length - 1, index))
    setLightbox({ items: list, index: clamped })
  }, [items])

  const openItem = useCallback((target: ThreadMediaGalleryItem) => {
    const existingIdx = items.findIndex(
      entry =>
        entry.id === target.id ||
        (target.fullPath && entry.fullPath === target.fullPath) ||
        entry.mediaUrl === target.mediaUrl
    )
    if (existingIdx >= 0) {
      setLightbox({ items, index: existingIdx })
    } else {
      setLightbox({ items: [target], index: 0 })
    }
  }, [items])

  const value = useMemo<ThreadMediaGalleryContextValue>(
    () => ({ threadId, items, openAt, openItem, refresh }),
    [threadId, items, openAt, openItem, refresh]
  )

  return (
    <ThreadMediaGalleryContext.Provider value={value}>
      {children}
      {lightbox && lightbox.items.length > 0 && (
        <Suspense fallback={null}>
          <LazyMediaLightbox
            items={lightbox.items}
            initialIndex={lightbox.index}
            kind={lightbox.items[lightbox.index].kind}
            mediaUrl={lightbox.items[lightbox.index].mediaUrl}
            name={lightbox.items[lightbox.index].name}
            fullPath={lightbox.items[lightbox.index].fullPath ?? ''}
            sizeBytes={lightbox.items[lightbox.index].sizeBytes}
            onClose={() => setLightbox(null)}
          />
        </Suspense>
      )}
    </ThreadMediaGalleryContext.Provider>
  )
}
