import { useLayoutEffect, useMemo, useRef, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { observeElementResize } from './sharedResizeObserver'
import { useThreadVirtualizer, type ThreadVirtualItem } from './useThreadVirtualizer'

function MeasuredTimelineRow({ item, onMeasure, children }: { item: ThreadVirtualItem; onMeasure: (key: string, index: number, size: number) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () => onMeasure(item.key, item.index, node.getBoundingClientRect().height)
    measure()
    return observeElementResize(node, measure)
  }, [item.index, item.key, onMeasure])
  return <div ref={ref} className="thread-virtual-row" data-thread-row={item.key} data-row-index={item.index}>{children}</div>
}

export function ThreadTimelineWindow<T extends { key: string }>({ rows, scrollRef, followingRef, onViewportUpdateRef, scrollToRef, children }: {
  rows: T[]
  scrollRef: RefObject<HTMLElement | null>
  followingRef: MutableRefObject<boolean>
  onViewportUpdateRef?: MutableRefObject<(() => void) | null>
  /** Receives a function that scrolls a row index into view. */
  scrollToRef?: MutableRefObject<((index: number) => void) | null>
  children: (row: T, index: number) => ReactNode
}) {
  const keysRef = useRef<string[]>([])
  const keys = useMemo(() => {
    const prev = keysRef.current
    if (prev.length === rows.length && rows.every((row, index) => row.key === prev[index])) return prev
    const next = rows.map(row => row.key)
    keysRef.current = next
    return next
  }, [rows])
  const virtual = useThreadVirtualizer(keys, scrollRef, followingRef, undefined, !onViewportUpdateRef)
  useLayoutEffect(() => {
    if (!onViewportUpdateRef) return
    onViewportUpdateRef.current = virtual.updateViewport
    return () => { onViewportUpdateRef.current = null }
  }, [onViewportUpdateRef, virtual.updateViewport])
  useLayoutEffect(() => {
    if (!scrollToRef) return
    scrollToRef.current = virtual.scrollToIndex
    return () => { scrollToRef.current = null }
  }, [scrollToRef, virtual.scrollToIndex])
  return <div ref={virtual.spaceRef} className="thread-virtual-space" style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }} data-mounted-rows={virtual.mountedCount} data-total-rows={rows.length}>
    {virtual.items.map(item => <MeasuredTimelineRow key={item.key} item={item} onMeasure={virtual.measure}>{children(rows[item.index], item.index)}</MeasuredTimelineRow>)}
  </div>
}
