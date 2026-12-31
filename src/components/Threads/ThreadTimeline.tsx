import { threadTiming } from '../../lib/threadTiming'
import { sameRowKeys } from '../../store/threadStreamIdentity'
import { memo, useState, useEffectEvent, useLayoutEffect, useMemo, useRef, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { observeElementResize } from './sharedResizeObserver'
import { useThreadVirtualizer } from './useThreadVirtualizer'

// SCROLL-PERF-FIX: memoize mounted virtual rows so shifting the scroll window by 1 row never re-reconciles
// the other 15+ already-mounted Markdown/code/table rows. Receiving renderRow directly (not via ref) guarantees
// that ThreadView state updates (e.g. account reconnect / onResend, copied state) re-render mounted rows immediately,
// while pure scroll updates inside ThreadTimelineWindow keep the same renderRow reference and skip reconciliation.
const MeasuredTimelineRow = memo(function MeasuredTimelineRow<T>({
  rowKey,
  index,
  row,
  followingRef,
  onMeasure,
  renderRow
}: {
  rowKey: string
  index: number
  row: T
  followingRef: MutableRefObject<boolean>
  onMeasure: (key: string, index: number, size: number, sync?: boolean) => void
  renderRow: (row: T, index: number) => ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Appending an answer rebinds the estimator and its measurement callback.
  // Keep observing the same DOM row, routing sizes to the latest committed handler.
  const measure = useEffectEvent(onMeasure)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    // At the live edge the browser already lays out the mounted rows. Their
    // first ResizeObserver entries supply border sizes without forcing layout
    // in every child effect. A reader above the tail still needs same-commit
    // scroll compensation when a new overscan row mounts above the viewport.
    if (!followingRef.current || typeof ResizeObserver !== 'function') {
      threadTiming?.count('rowMeasures')
      measure(rowKey, index, node.getBoundingClientRect().height, true)
    }
    const onResize = (entry: ResizeObserverEntry) => {
      const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize
      const height = box?.blockSize ?? entry.contentRect?.height ?? node.getBoundingClientRect().height
      threadTiming?.count('rowMeasures')
      measure(rowKey, index, height, false)
    }
    return observeElementResize(node, onResize)
  }, [followingRef, index, rowKey])
  return <div ref={ref} className="thread-virtual-row" data-thread-row={rowKey} data-row-index={index}>{renderRow(row, index)}</div>
}) as <T>(props: {
  rowKey: string
  index: number
  row: T
  followingRef: MutableRefObject<boolean>
  onMeasure: (key: string, index: number, size: number, sync?: boolean) => void
  renderRow: (row: T, index: number) => ReactNode
}) => ReactNode

// Estimates seed a key sequence once. ResizeObserver owns subsequent changes.
// Cache only derived values, never publish speculative renders through refs.
function createGeometryInputs<T extends { key: string }>() {
  let prior: { rows: T[]; estimate?: (row: T) => number; keys: string[]; estimateAt: number | ((i: number) => number) } | undefined
  return (rows: T[], estimate?: (row: T) => number) => {
    const previous = prior
    if (previous && previous.estimate === estimate && previous.keys.length === rows.length &&
        (sameRowKeys(previous.rows, rows) || rows.every((row, i) => row.key === previous.keys[i]))) return previous
    const keys = rows.map(row => row.key)
    const estimateAt = estimate ? (index: number) => rows[index] ? estimate(rows[index]) : 132 : 132
    prior = { rows, estimate, keys, estimateAt }
    return prior
  }
}

export function ThreadTimelineWindow<T extends { key: string }>({ rows, mountAlias, scrollRef, followingRef, onViewportUpdateRef, scrollToRef, estimateRowSize, children }: {
  rows: T[]
  mountAlias?: { rowKey: string; key: string }
  scrollRef: RefObject<HTMLElement | null>
  followingRef: MutableRefObject<boolean>
  onViewportUpdateRef?: MutableRefObject<(() => void) | null>
  /** Receives a function that scrolls a row index into view. */
  scrollToRef?: MutableRefObject<((index: number) => void) | null>
  /** SCROLL-PERF-FIX: optional content-aware row height estimator to reduce initial layout compensation churn. */
  estimateRowSize?: (row: T) => number
  children: (row: T, index: number) => ReactNode
}) {
  const [inputs] = useState(() => createGeometryInputs<T>())
  const { keys, estimateAt } = useMemo(() => inputs(rows, estimateRowSize), [inputs, rows, estimateRowSize])
  const virtual = useThreadVirtualizer(keys, scrollRef, followingRef, estimateAt, !onViewportUpdateRef, estimateRowSize, true)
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
    {virtual.items.map(item => <MeasuredTimelineRow key={mountAlias?.rowKey === item.key ? mountAlias.key : item.key} rowKey={item.key} index={item.index} row={rows[item.index]} followingRef={followingRef} onMeasure={virtual.measure} renderRow={children} />)}
  </div>
}
