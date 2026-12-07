import { memo, useCallback, useLayoutEffect, useMemo, useRef, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { observeElementResize } from './sharedResizeObserver'
import { useThreadVirtualizer, type ThreadVirtualItem } from './useThreadVirtualizer'

// SCROLL-PERF-FIX: memoize mounted virtual rows so shifting the scroll window by 1 row never re-reconciles
// the other 15+ already-mounted Markdown/code/table rows. Receiving renderRow directly (not via ref) guarantees
// that ThreadView state updates (e.g. account reconnect / onResend, copied state) re-render mounted rows immediately,
// while pure scroll updates inside ThreadTimelineWindow keep the same renderRow reference and skip reconciliation.
const MeasuredTimelineRow = memo(function MeasuredTimelineRow<T>({
  item,
  row,
  onMeasure,
  renderRow
}: {
  item: ThreadVirtualItem
  row: T
  onMeasure: (key: string, index: number, size: number, sync?: boolean) => void
  renderRow: (row: T, index: number) => ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    onMeasure(item.key, item.index, node.getBoundingClientRect().height, true)
    const onResize = (entry: ResizeObserverEntry) => {
      const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize
      const height = box?.blockSize ?? entry.contentRect?.height ?? node.getBoundingClientRect().height
      onMeasure(item.key, item.index, height, false)
    }
    return observeElementResize(node, onResize)
  }, [item.index, item.key, onMeasure])
  return <div ref={ref} className="thread-virtual-row" data-thread-row={item.key} data-row-index={item.index}>{renderRow(row, item.index)}</div>
}) as <T>(props: {
  item: ThreadVirtualItem
  row: T
  onMeasure: (key: string, index: number, size: number, sync?: boolean) => void
  renderRow: (row: T, index: number) => ReactNode
}) => ReactNode

export function ThreadTimelineWindow<T extends { key: string }>({ rows, scrollRef, followingRef, onViewportUpdateRef, scrollToRef, estimateRowSize, children }: {
  rows: T[]
  scrollRef: RefObject<HTMLElement | null>
  followingRef: MutableRefObject<boolean>
  onViewportUpdateRef?: MutableRefObject<(() => void) | null>
  /** Receives a function that scrolls a row index into view. */
  scrollToRef?: MutableRefObject<((index: number) => void) | null>
  /** SCROLL-PERF-FIX: optional content-aware row height estimator to reduce initial layout compensation churn. */
  estimateRowSize?: (row: T) => number
  children: (row: T, index: number) => ReactNode
}) {
  const keysRef = useRef<string[]>([])
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const keys = useMemo(() => {
    const prev = keysRef.current
    if (prev.length === rows.length && rows.every((row, index) => row.key === prev[index])) return prev
    const next = rows.map(row => row.key)
    keysRef.current = next
    return next
  }, [rows])
  const estimateAt = useCallback((index: number) => {
    const row = rowsRef.current[index]
    return row && estimateRowSize ? estimateRowSize(row) : 132
  }, [estimateRowSize])
  const virtual = useThreadVirtualizer(keys, scrollRef, followingRef, estimateRowSize ? estimateAt : 132, !onViewportUpdateRef)
  useLayoutEffect(() => {
    if (!onViewportUpdateRef) return
    onViewportUpdateRef.current = virtual.scheduleViewportUpdate
    return () => { onViewportUpdateRef.current = null }
  }, [onViewportUpdateRef, virtual.scheduleViewportUpdate])
  useLayoutEffect(() => {
    if (!scrollToRef) return
    scrollToRef.current = virtual.scrollToIndex
    return () => { scrollToRef.current = null }
  }, [scrollToRef, virtual.scrollToIndex])
  return <div ref={virtual.spaceRef} className="thread-virtual-space" style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }} data-mounted-rows={virtual.mountedCount} data-total-rows={rows.length}>
    {virtual.items.map(item => <MeasuredTimelineRow key={item.key} item={item} row={rows[item.index]} onMeasure={virtual.measure} renderRow={children} />)}
  </div>
}
