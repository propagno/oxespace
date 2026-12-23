import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { observeWindowVisibility } from '../Threads/visibleInterval'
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

// IPC clones all rows, including unchanged media. Retain identity for gallery consumers.
function sameGallery(current: ThreadMediaGalleryItem[], next: ThreadMediaGalleryItem[]): boolean {
  return current.length === next.length && current.every((row, i) => {
    const other = next[i]
    const fields = Object.keys(row) as Array<keyof ThreadMediaGalleryItem>
    return fields.length === Object.keys(other).length && fields.every(key => row[key] === other[key])
  })
}

interface ActiveLightboxState {
  items: readonly ThreadMediaGalleryItem[]
  index: number
}

export function ThreadMediaGalleryProvider({
  threadId,
  eventCount,
  running = false,
  sync,
  workspaceId,
  rootPath,
  children
}: {
  threadId: string
  eventCount: number
  running?: boolean
  sync?: ThreadSyncCursor
  workspaceId?: string
  rootPath?: string
  children: ReactNode
}): ReactElement {
  const [items, setItems] = useState<ThreadMediaGalleryItem[]>([])
  const [lightbox, setLightbox] = useState<ActiveLightboxState | null>(null)
  const schedule = useRef<((delay: number) => void) | null>(null)
  const scope = JSON.stringify([threadId, workspaceId, rootPath, sync?.epoch])
  const [previousScope, setPreviousScope] = useState(scope)
  if (scope !== previousScope) {
    setPreviousScope(scope)
    setItems([])
    setLightbox(null)
  }

  const refresh = useCallback(() => schedule.current?.(0), [])

  // One reader per workspace/epoch. A burst during a read needs only its latest revision.
  useLayoutEffect(() => {
    const api = window.oxe?.media?.threadGallery
    if (!threadId || typeof api !== 'function') return
    const readGallery = api
    let disposed = false
    let pending = false
    let busy = false
    let visible = false
    let timer: number | undefined
    let lastRead = -Infinity
    const cancel = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
    }
    async function read() {
      timer = undefined
      if (disposed || !visible || busy || !pending) return
      busy = true
      pending = false
      lastRead = performance.now()
      try {
        const next = await readGallery(threadId)
        if (!visible) pending = true
        else if (!disposed && Array.isArray(next)) {
          setItems(current => sameGallery(current, next) ? current : next)
        }
      } catch {
        if (!visible) pending = true
        else if (!disposed) setItems(current => current.length ? [] : current)
      } finally {
        busy = false
        if (!disposed && visible && pending && timer === undefined) void read()
      }
    }
    schedule.current = delay => {
      pending = true
      if (!visible || (delay > 120 && timer !== undefined)) return
      cancel()
      if (delay === 0) void read()
      else {
        // While a provider streams, cap automatic reads at one per second. Finishing
        // the turn, changing scope and manual imports bypass this rate limit.
        const wait = Math.max(120, delay - (performance.now() - lastRead))
        timer = window.setTimeout(read, wait)
      }
    }
    const off = observeWindowVisibility(shown => {
      visible = shown
      if (!shown) cancel()
      else if (pending) void read()
    })
    return () => {
      disposed = true
      schedule.current = null
      cancel()
      off()
    }
  }, [scope, threadId])

  useEffect(() => {
    schedule.current?.(running ? 1000 : 120)
  }, [scope, eventCount, sync?.revision, running])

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
