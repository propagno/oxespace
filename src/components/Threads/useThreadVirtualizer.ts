import { startTransition, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import { observeElementResize } from './sharedResizeObserver'

export interface ThreadVirtualItem {
  index: number
  key: string
  start: number
  size: number
}

export interface ThreadVirtualRange {
  start: number
  end: number
  visibleStart: number
}

/** Rows mounted beyond each edge of the viewport once a conversation has opened. */
export const THREAD_OVERSCAN = 6
/**
 * Kill switch for the OXE-551 opening window (localStorage `oxe.thread.window` = 'classic'): the first window starts at
 * the first screen with the full overscan, as before. Read once, when the conversation's chunk loads.
 */
/**
 * The OXE-551 opening window is for long conversations: one with at most this many rows opens as before (its classic
 * first window, six rows on screen plus six of overscan, already mounts most of it).
 */
export const OPENING_WINDOW_MIN_ROWS = 4 * THREAD_OVERSCAN
const CLASSIC_WINDOW = (() => { try { return globalThis.localStorage?.getItem('oxe.thread.window') === 'classic' } catch { return false } })()

export function computeThreadVirtualRange(offsets: number[], sizes: number[], viewportStart: number, viewportSize: number, overscan = THREAD_OVERSCAN, maxMounted = 80): ThreadVirtualRange {
  const count = sizes.length
  if (!count) return { start: 0, end: 0, visibleStart: 0 }
  const lowerBound = (value: number) => {
    let low = 0, high = count
    while (low < high) {
      const middle = (low + high) >>> 1
      if (offsets[middle] + sizes[middle] < value) low = middle + 1
      else high = middle
    }
    return Math.min(low, count - 1)
  }
  const visibleStart = lowerBound(Math.max(0, viewportStart))
  const visibleEnd = Math.min(count, lowerBound(Math.max(0, viewportStart) + Math.max(1, viewportSize)) + 1)
  let start = Math.max(0, visibleStart - overscan)
  let end = Math.min(count, visibleEnd + overscan)
  if (end - start > maxMounted) {
    start = Math.max(0, Math.min(start, visibleStart))
    end = Math.min(count, start + maxMounted)
    if (end < visibleEnd) { end = visibleEnd; start = Math.max(0, end - maxMounted) }
  }
  return { start, end, visibleStart }
}

export function useThreadVirtualizer(
  keys: string[],
  scrollRef: RefObject<HTMLElement | null>,
  followingRef: MutableRefObject<boolean>,
  estimateSize: number | ((index: number) => number) = 132,
  listenToScroll = true,
  // A row estimator is stable across different index bindings after an append.
  estimatorIdentity: unknown = estimateSize,
  // TimelineWindow consumes padding and row keys only. Consumers needing
  // exact totalSize or item.size on every resize keep eager measurements.
  deferTailGrowth = false
) {
  const spaceRef = useRef<HTMLDivElement>(null)
  const sizesRef = useRef(new Map<string, number>())
  const estimatesRef = useRef(new Map<string, number>())
  const estimateSizeRef = useRef(estimatorIdentity)
  if (estimateSizeRef.current !== estimatorIdentity) {
    estimateSizeRef.current = estimatorIdentity
    estimatesRef.current.clear()
  }
  const measurementFrame = useRef<number | null>(null)
  const deferredTail = useRef(false)
  // SCROLL-PERF-FIX: coalesce bursty wheel/trackpad scroll events into one viewport check per animation frame.
  const scrollFrame = useRef<number | null>(null)
  const pendingCompensationRef = useRef(0)
  const prependAnchor = useRef<{ index: number; scrollTop: number; offset: number } | null>(null)
  const firstVisibleRef = useRef(0)
  const [measurementVersion, setMeasurementVersion] = useState(0)
  const [viewport, setViewport] = useState({ start: 0, size: 720 })
  const estimateAt = useCallback((index: number, key?: string) => {
    if (typeof estimateSize !== 'function') return estimateSize
    if (key !== undefined) {
      const cached = estimatesRef.current.get(key)
      if (cached !== undefined) return cached
      const computed = estimateSize(index)
      estimatesRef.current.set(key, computed)
      return computed
    }
    return estimateSize(index)
  }, [estimateSize])
  const dirty = useRef(new Set<number>())
  const committed = useRef<{
    keys: string[]; offsets: number[]; sizes: number[]; estimate: unknown; top: number
  } | null>(null)
  const geometry = useMemo(() => {
    // Measurement of a growing tail keeps the prefix unchanged. Copy numeric buffers,
    // but avoid a map lookup and estimate for every historical row each frame.
    const prior = committed.current
    const reuse = prior && prior.estimate === estimatorIdentity &&
      (prior.keys === keys || (prior.keys.length < keys.length && prior.keys.every((key, i) => key === keys[i]))) ? prior : null
    const offsets = reuse ? reuse.offsets.slice() : new Array<number>(keys.length)
    const sizes = reuse ? reuse.sizes.slice() : new Array<number>(keys.length)
    let start = reuse?.keys.length ?? 0
    for (const index of dirty.current) start = Math.min(start, index)
    let total = start ? offsets[start - 1] + sizes[start - 1] : 0
    for (let index = start; index < keys.length; index++) {
      offsets[index] = total
      const key = keys[index]
      sizes[index] = sizesRef.current.get(key) ?? estimateAt(index, key)
      total += sizes[index]
    }
    return { offsets, sizes, total, appended: Boolean(reuse && reuse.keys !== keys) }
  // Sizes live in a ref; this version invalidates their cached geometry.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, estimateAt, measurementVersion, estimatorIdentity])
  // OXE-551: a long conversation opens at its end. Its first window used to be the first screen of rows (viewport 0): those
  // rendered (and parsed their Markdown) for nothing in the opening commit, then the scroll to the end rendered the last
  // ones. Following, the first rows that arrive are windowed from the end instead; a restored position moves it later.
  const [anchored, setAnchored] = useState(CLASSIC_WINDOW)
  const long = keys.length > OPENING_WINDOW_MIN_ROWS
  if (!anchored && keys.length > 0) {
    setAnchored(true)
    if (long && followingRef.current && viewport.start === 0 && geometry.total > viewport.size) setViewport({ start: geometry.total - viewport.size, size: viewport.size })
  }
  // OXE-551: a long conversation's opening commit mounts only the rows on screen. Rows are tall (an answer is often taller than the
  // window), so six overscan rows above it were most of that commit's Markdown parse and layout, all off screen; they
  // join in a transition once the opening frame has painted.
  const [opened, setOpened] = useState(CLASSIC_WINDOW)
  const overscan = opened || !long ? THREAD_OVERSCAN : 0
  const overscanRef = useRef(overscan)
  overscanRef.current = overscan
  const hasRows = keys.length > 0
  useEffect(() => {
    if (opened || !hasRows) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => { timer = setTimeout(() => startTransition(() => setOpened(true)), 0) })
    return () => { cancelAnimationFrame(frame); if (timer !== undefined) clearTimeout(timer) }
  }, [opened, hasRows])
  const range = useMemo(() => computeThreadVirtualRange(geometry.offsets, geometry.sizes, viewport.start, viewport.size, overscan), [geometry, viewport, overscan])
  const geometryRef = useRef(geometry)
  geometryRef.current = geometry
  // Measurements from overscan rows above the viewport must also compensate
  // scrollTop. Using the mounted range start here lets those rows move the
  // reader's anchor while they settle from estimates to their real height.
  // Do not compensate transient overscan mounts against an old anchor. The prepend
  // commit below relocates the reader first, then the new visible rows are measured.
  const oldKeys = committed.current?.keys
  firstVisibleRef.current = oldKeys?.length && keys.length > oldKeys.length && keys[0] !== oldKeys[0]
    ? 0 : range.visibleStart
  const layoutWidth = useRef(0)
  const updateViewport = useCallback(() => {
    const scroll = scrollRef.current, space = spaceRef.current
    // display:none reports a zero viewport/scroll position. Preserve the last
    // visible window until Code switches back to Thread and layout is usable.
    if (!scroll || !space || !scroll.clientHeight) return
    // Mounted rows are observed independently. Discard only offscreen
    // heights on reflow and compensate the reader by the lost prefix.
    const width = space.clientWidth || scroll.clientWidth
    const prior = committed.current
    if (width && layoutWidth.current && width !== layoutWidth.current && prior) {
      const mounted = new Set(Array.from(space.querySelectorAll('.thread-virtual-row'), el => el.getAttribute('data-thread-row')))
      const anchor = computeThreadVirtualRange(prior.offsets, prior.sizes, scroll.scrollTop - prior.top, scroll.clientHeight).visibleStart
      let correction = 0
      for (let index = 0; index < prior.keys.length; index++) {
        const key = prior.keys[index]
        if (mounted.has(key) || !sizesRef.current.delete(key)) continue
        dirty.current.add(index)
        if (index < anchor) correction += estimateAt(index, key) - prior.sizes[index]
      }
      if (dirty.current.size) {
        if (!followingRef.current) pendingCompensationRef.current += correction
        setMeasurementVersion(version => version + 1)
      }
    }
    if (width) layoutWidth.current = width
    if (deferredTail.current && prior) {
      const last = prior.keys.length - 1
      // Refresh before scrolling into the prefix can unmount the last row,
      // since its height would then contribute to bottom padding.
      if (!followingRef.current || scroll.scrollTop - space.offsetTop <= prior.offsets[last]) {
        deferredTail.current = false
        setMeasurementVersion(version => version + 1)
      }
    }
    setViewport(current => {
      const next = { start: Math.max(0, scroll.scrollTop - space.offsetTop), size: scroll.clientHeight || current.size }
      if (next.start === current.start && next.size === current.size) return current
      // Scrolling inside the mounted window changes nothing on screen; re-rendering every row for each
      // scroll event (markdown included) is what made the conversation stutter.
      const { offsets, sizes } = geometryRef.current
      const before = computeThreadVirtualRange(offsets, sizes, current.start, current.size, overscanRef.current)
      const after = computeThreadVirtualRange(offsets, sizes, next.start, next.size, overscanRef.current)
      return next.size === current.size && before.start === after.start && before.end === after.end && before.visibleStart === after.visibleStart ? current : next
    })
  }, [scrollRef, estimateAt, followingRef])
  // SCROLL-PERF-FIX: throttle scroll/resize DOM bursts to rAF while keeping direct updateViewport() calls synchronous.
  const scheduleViewportUpdate = useCallback(() => {
    if (typeof requestAnimationFrame === 'undefined') {
      updateViewport()
      return
    }
    if (scrollFrame.current !== null) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null
      updateViewport()
    })
  }, [updateViewport])
  // Synchronize the viewport on mount and estimator changes independently
  // from the lifetime of the scroll and resize subscriptions.
  useLayoutEffect(() => { updateViewport() }, [updateViewport, scrollRef, listenToScroll])
  const onViewportChange = useEffectEvent(scheduleViewportUpdate)
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const notify = () => onViewportChange()
    if (listenToScroll) scroll.addEventListener('scroll', notify, { passive: true })
    const unobserve = observeElementResize(scroll, notify)
    return () => {
      if (listenToScroll) scroll.removeEventListener('scroll', notify)
      unobserve()
    }
  }, [scrollRef, listenToScroll])
  useLayoutEffect(() => {
    for (const index of dirty.current) {
      if (index >= keys.length || !sizesRef.current.has(keys[index]) || geometry.sizes[index] === sizesRef.current.get(keys[index])) dirty.current.delete(index)
    }
    if (!dirty.current.size) deferredTail.current = false
    const previous = committed.current
    const scroll = scrollRef.current
    const top = spaceRef.current?.offsetTop ?? 0
    committed.current = { keys, offsets: geometry.offsets, sizes: geometry.sizes, estimate: estimatorIdentity, top }
    const anchor = prependAnchor.current
    if (anchor && previous?.offsets !== geometry.offsets) {
      prependAnchor.current = null
      // Both the transient prefix and the overscan above the relocated reader
      // were measured against estimates. Correct once with the committed sizes.
      // Leave a reader who moved during that frame in control of scrolling.
      if (scroll && !followingRef.current && previous?.keys === keys && scroll.scrollTop === anchor.scrollTop) {
        scroll.scrollTop = Math.max(0, anchor.scrollTop + geometry.offsets[anchor.index] - anchor.offset)
        updateViewport()
      }
    }
    if (!previous || previous.keys === keys) return
    // Remove heights of folded or discarded rows. Appending a delta needs no pruning.
    if (previous.keys.length && !geometry.appended) {
      const current = new Set(keys)
      for (const cache of [sizesRef.current, estimatesRef.current]) {
        for (const key of cache.keys()) if (!current.has(key)) cache.delete(key)
      }
    }
    if (!followingRef.current && scroll?.clientHeight && keys.length > previous.keys.length &&
        previous.keys.length && previous.keys[0] !== keys[0]) {
      const old = computeThreadVirtualRange(previous.offsets, previous.sizes,
        scroll.scrollTop - previous.top, scroll.clientHeight).visibleStart
      // Re-evaluate the anchor at commit time: a reader may have scrolled while IPC was pending.
      const next = keys.indexOf(previous.keys[old])
      if (next > old) {
        const offset = scroll.scrollTop - previous.top - previous.offsets[old]
        pendingCompensationRef.current = 0
        scroll.scrollTop = Math.max(0, top + geometry.offsets[next] + offset)
        if (measurementFrame.current !== null) {
          prependAnchor.current = { index: next, scrollTop: scroll.scrollTop, offset: geometry.offsets[next] }
        }
      }
    }
    updateViewport()
  }, [estimatorIdentity, geometry, keys, followingRef, scrollRef, updateViewport])
  useLayoutEffect(() => {
    // Apply deferred scrollTop compensation atomically with the geometry commit so scrollTop and
    // geometryRef.current stay in the exact same coordinate system (zero 1-frame unmount/jump).
    const pendingDelta = pendingCompensationRef.current
    pendingCompensationRef.current = 0
    if (pendingDelta === 0 || followingRef.current) return
    const scroll = scrollRef.current
    if (!scroll?.clientHeight) return
    scroll.scrollTop = Math.max(0, scroll.scrollTop + pendingDelta)
  }, [measurementVersion, followingRef, scrollRef])
  useLayoutEffect(() => {
    // OXE-494: a re-measured row, or the window moving after a scroll, commits between frames. Following the
    // bottom, pin it in that same commit, as ThreadView does for a new snapshot; leaving it to the next frame's
    // ResizeObserver showed the conversation off the bottom for one frame (e2e/thread-jitter.spec.ts).
    // The > 1.5 px deadband prevents Windows 125%/150% DPI fractional scrollHeight ping-pong.
    if (!followingRef.current) return
    const scroll = scrollRef.current
    if (!scroll?.clientHeight) return
    if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 1.5) scroll.scrollTop = scroll.scrollHeight
  }, [measurementVersion, range.start, range.end, followingRef, scrollRef])
  useLayoutEffect(() => {
    // ThreadView restores scrollTop after this child mounts. A later content
    // measurement can also change the scroll range without firing scroll.
    const frame = requestAnimationFrame(updateViewport)
    return () => cancelAnimationFrame(frame)
  }, [updateViewport, keys.length, geometry.total])
  useLayoutEffect(() => () => {
    if (measurementFrame.current !== null && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(measurementFrame.current)
    if (scrollFrame.current !== null && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(scrollFrame.current)
  }, [])
  const measure = useCallback((key: string, index: number, size: number, sync = false) => {
    // A mounted Thread stays in the DOM while Code is visible. Do not replace
    // measurements while its scroll container is hidden, but allow genuinely
    // empty protocol rows to take zero space instead of the estimate.
    if (!Number.isFinite(size)) return
    const normalized = Math.max(0, Math.round(size))
    const measured = sizesRef.current.get(key)
    const hasPrevious = measured !== undefined
    // Ignore subpixel/1px DPI rounding jitter on already-measured rows, while still recording
    // first measurements that happen to fall within 1px of estimateSize (e.g. 131-133px).
    if (hasPrevious && Math.abs(measured - normalized) <= 1) return
    const scroll = scrollRef.current
    if (!scroll?.clientHeight) return
    const previous = measured ?? estimateAt(index, key)
    sizesRef.current.set(key, normalized)
    if (!hasPrevious && normalized === previous) return
    dirty.current.add(index)
    const delta = normalized - previous
    // While following a long answer that already fills the viewport, an
    // append cannot move a prefix offset or either spacer. Keep the new size
    // dirty for the next geometry change instead of copying the full history
    // and committing a no-op React update for every streamed line.
    const prior = committed.current
    if (deferTailGrowth && !sync && hasPrevious && delta > 0 && followingRef.current &&
        !prependAnchor.current && prior && index === prior.keys.length - 1 && prior.keys[index] === key &&
        index === firstVisibleRef.current && dirty.current.size === 1 && measurementFrame.current === null) {
      deferredTail.current = true
      if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 1.5) scroll.scrollTop = scroll.scrollHeight
      return
    }
    deferredTail.current = false
    // SCROLL-PERF-FIX (anti-tremedeira): when an unmeasured row mounts above the visible viewport during upward
    // scroll, its real DOM height pushes visible rows down immediately before paint. Compensating scrollTop
    // synchronously inside mount useLayoutEffect (sync=true) prevents the 1-frame downward snap/rebound shake.
    if (prependAnchor.current && scroll.scrollTop !== prependAnchor.current.scrollTop) prependAnchor.current = null
    if (!prependAnchor.current && !followingRef.current && index < firstVisibleRef.current) {
      if (sync) {
        scroll.scrollTop = Math.max(0, scroll.scrollTop + delta)
      } else {
        pendingCompensationRef.current += delta
      }
    }
    if (measurementFrame.current === null) {
      measurementFrame.current = requestAnimationFrame(() => {
        measurementFrame.current = null
        setMeasurementVersion(value => value + 1)
      })
    }
  }, [estimateAt, followingRef, scrollRef, deferTailGrowth])
  const items = useMemo(() => keys.slice(range.start, range.end).map((key, offset) => {
    const index = range.start + offset
    return { index, key, start: geometry.offsets[index], size: geometry.sizes[index] } satisfies ThreadVirtualItem
  }), [geometry, keys, range])
  /** Brings a row into view near the top, leaving follow mode; used by find. */
  const scrollToIndex = useCallback((index: number) => {
    const scroll = scrollRef.current, space = spaceRef.current
    if (!scroll || !space || index < 0 || index >= keys.length) return
    followingRef.current = false
    pendingCompensationRef.current = 0
    // Measured against the scroller itself: offsetTop is relative to an outer positioned ancestor.
    const spaceTop = space.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop
    scroll.scrollTop = Math.max(0, spaceTop + geometry.offsets[index] - 48)
    updateViewport()
  }, [followingRef, geometry, keys.length, scrollRef, updateViewport])
  return { spaceRef, updateViewport, scheduleViewportUpdate, scrollToIndex, totalSize: geometry.total, paddingTop: geometry.offsets[range.start] ?? geometry.total,
    paddingBottom: geometry.total - (geometry.offsets[range.end] ?? geometry.total), items, measure, mountedCount: items.length }
}
