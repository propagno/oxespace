import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type UIEvent } from 'react'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { i18n } from '../../i18n'
import { useThreadStore } from '../../store/thread.store'
import { hasReleasableHistory } from '../../store/threadHistoryRetention'
import { threadError } from './threadError'

function pinIfNeeded(el: HTMLElement, height: number): void {
  const bottom = el.scrollHeight
  if (bottom - el.scrollTop - height > 1.5) el.scrollTop = bottom
}

/**
 * Keeps the conversation pinned to the latest message while the person is
 * following it, restores the saved position when a thread reopens, and loads
 * earlier history at the top without jumping. A deliberate scroll (wheel,
 * touch, keys, drag) always wins over automatic positioning.
 */
export function useThreadScrollAnchor(snapshot: ThreadSnapshot | null, selectedId: string | null | undefined, pinHistory = false) {
  const timeline = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null)
  const updateTimelineViewport = useRef<(() => void) | null>(null)
  const following = useRef(true), initialized = useRef(false), lastCount = useRef(0)
  const userScrollIntent = useRef(false)
  const pointerHeld = useRef(false)
  const lastScrollbarWidth = useRef<number | null>(null)
  const lastScrollDirection = useRef<'up' | 'down' | null>(null)
  const scrollIntentTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoreTop = useRef<number | null>(null)
  const lastTop = useRef(0)
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSave = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null)
  const historyRead = useRef<AbortController | null>(null)
  const [showEnd, setShowEnd] = useState(false), [newMessages, setNewMessages] = useState(0), [loadingEarlier, setLoadingEarlier] = useState(false)
  const [unseen, setUnseen] = useState<string | null>(null)
  const observedContent = useRef<HTMLDivElement | null>(null)
  const previousTail = useRef<ThreadSnapshot['events'][number] | undefined>(undefined)
  const [historyFeedback, setHistoryFeedback] = useState<{ id: string; text: string; error?: boolean } | null>(null)
  useEffect(() => {
    const releasePointer = () => { pointerHeld.current = false }
    window.addEventListener('pointerup', releasePointer)
    window.addEventListener('pointercancel', releasePointer)
    window.addEventListener('blur', releasePointer)
    return () => {
      window.removeEventListener('pointerup', releasePointer)
      window.removeEventListener('pointercancel', releasePointer)
      window.removeEventListener('blur', releasePointer)
      pointerHeld.current = false
      if (restoreTimer.current) clearTimeout(restoreTimer.current)
      if (scrollIntentTimer.current) clearTimeout(scrollIntentTimer.current)
      // Leaving the conversation keeps where the person was, even mid-scroll.
      if (pendingSave.current) { clearTimeout(pendingSave.current.timer); pendingSave.current.save() }
    }
  }, [])

  useLayoutEffect(() => () => {
    if (historyRead.current) {
      historyRead.current.abort()
      historyRead.current = null
      setLoadingEarlier(false)
    }
  }, [selectedId])

  const canRelease = hasReleasableHistory(snapshot)
  useEffect(() => {
    if (!canRelease || !selectedId || pinHistory || loadingEarlier || showEnd) return
    const el = timeline.current
    if (!el) return
    const release = () => {
      if (!following.current || pointerHeld.current || !el.clientHeight || restoreTop.current !== null ||
          el.scrollHeight - el.clientHeight - el.scrollTop > 1.5) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && (el.contains(selection.anchorNode) ||
          el.contains(selection.focusNode) || selection.containsNode(el, true))) return
      if (el !== document.activeElement && el.contains(document.activeElement)) return
      useThreadStore.getState().releaseEarlier(selectedId)
    }
    let timer = setTimeout(release, 250)
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(release, 250)
    }
    el.addEventListener('scroll', schedule)
    document.addEventListener('selectionchange', schedule)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('scroll', schedule)
      document.removeEventListener('selectionchange', schedule)
    }
  }, [canRelease, selectedId, pinHistory, loadingEarlier, showEnd])

  // Keyboard jumps can land in an already mounted row, bypassing the virtualizer.
  const pauseFollowing = useCallback(() => { following.current = false }, [])
  const cancelScrollRestore = (direction?: 'up' | 'down') => {
    userScrollIntent.current = true
    if (direction !== undefined) lastScrollDirection.current = direction
    // Leaving the end must take effect now: while following, every resize (rows measured as they mount,
    // a streamed message) pulled the view back down, and a small scroll up shook between the two positions.
    if (direction === 'up') following.current = false
    if (scrollIntentTimer.current) clearTimeout(scrollIntentTimer.current)
    scrollIntentTimer.current = setTimeout(() => { userScrollIntent.current = false; scrollIntentTimer.current = null }, 900)
    restoreTop.current = null
    if (restoreTimer.current) clearTimeout(restoreTimer.current)
    restoreTimer.current = null
  }
  const scrollEnd = () => {
    if (!timeline.current) return
    historyRead.current?.abort()
    historyRead.current = null
    setLoadingEarlier(false)
    cancelScrollRestore('down')
    userScrollIntent.current = false
    following.current = true
    timeline.current.scrollTop = timeline.current.scrollHeight
    setShowEnd(false)
    setUnseen(null)
    setNewMessages(0)
  }
  const loadEarlier = async () => {
    const el = timeline.current
    if (!el || !snapshot?.page?.hasMore || loadingEarlier || historyRead.current) return
    // The virtualizer anchors the visible key on prepend, excluding concurrent growth below it.
    cancelScrollRestore('up')
    userScrollIntent.current = false
    const loadingId = snapshot.thread.id
    const controller = new AbortController()
    historyRead.current = controller
    setLoadingEarlier(true)
    setHistoryFeedback(null)
    try {
      const count = await useThreadStore.getState().loadEarlier(loadingId, controller.signal)
      if (controller.signal.aborted) return
      if (!count) setHistoryFeedback({ id: loadingId, text: i18n.t('thread:timeline.noPublicMessages') })
    } catch (cause) {
      if (!controller.signal.aborted) setHistoryFeedback({ id: loadingId, text: threadError(cause), error: true })
    } finally {
      if (historyRead.current === controller) { historyRead.current = null; setLoadingEarlier(false) }
    }
  }
  useLayoutEffect(() => {
    const el = timeline.current
    if (!el || !snapshot) return
    // A prepend grows the array without adding any live messages. Count the
    // actual suffix even when its arrival coincides with an older page.
    const live = snapshot.page?.live
    const count = live ?? snapshot.events.length
    const tail = snapshot.events.at(-1)
    const prior = previousTail.current
    // A text delta to the same answer needs no new message bookkeeping. The
    // connected observer pins actual DOM changes before paint, including late
    // Markdown. Avoid forcing a synchronous layout for each React snapshot.
    if (initialized.current && following.current && observedContent.current &&
        observedContent.current === content.current && lastCount.current === count &&
        tail?.type === 'message' && tail.role === 'assistant' && prior?.type === 'message' &&
        prior.role === 'assistant' && prior.id === tail.id && prior.turnId === tail.turnId &&
        tail.text.length > prior.text.length) {
      previousTail.current = tail
      return
    }
    const height = el.clientHeight
    if (!height) return
    if (!initialized.current) {
      setUnseen(null)
      setNewMessages(0)
      previousTail.current = snapshot.events.at(-1)
      const saved = useThreadStore.getState().scrollPositions[snapshot.thread.id]
      following.current = saved?.following ?? true
      restoreTop.current = saved && !saved.following ? saved.top : null
      el.scrollTop = saved && !saved.following ? saved.top : el.scrollHeight
      if (restoreTop.current !== null) {
        if (restoreTimer.current) clearTimeout(restoreTimer.current)
        restoreTimer.current = setTimeout(() => {
          if (timeline.current) timeline.current.scrollTop = restoreTop.current ?? timeline.current.scrollTop
          restoreTop.current = null
          if (timeline.current) useThreadStore.getState().setScroll(snapshot.thread.id, timeline.current.scrollTop, false)
        }, 500)
      }
      initialized.current = true
      lastCount.current = count
    } else if (following.current && !pointerHeld.current) {
      pinIfNeeded(el, height)
    }
    const trackTail = !following.current && (live !== undefined || !loadingEarlier)
    if (trackTail && count > lastCount.current) {
      const added = snapshot.events.slice(lastCount.current - count).filter(event => event.type === 'message' && event.role === 'assistant').length
      if (added) setNewMessages(count => count + added)
    }
    if (trackTail && tail && tail !== previousTail.current && count >= lastCount.current &&
        ['message', 'tool', 'subagent', 'request', 'plan', 'completed', 'turn-diff'].includes(tail.type)) {
      setUnseen(snapshot.thread.id)
    }
    previousTail.current = tail
    lastCount.current = count
    setShowEnd(!following.current)
  }, [snapshot, loadingEarlier])
  useEffect(() => {
    const node = content.current
    if (!node) return
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const el = timeline.current
      if (!el) return
      const height = el.clientHeight
      if (!height) return
      const scrollbarWidth = el.offsetWidth - el.clientWidth
      if (restoreTop.current !== null) {
        // Estimated virtual rows can initially clamp a saved position. Retry
        // as their real heights arrive, before persisting a provisional offset.
        el.scrollTop = restoreTop.current
      } else if (following.current && !pointerHeld.current) {
        pinIfNeeded(el, height)
      }
      // Changing the composer gutter invalidates layout. Finish reading
      // scroll geometry first. A real viewport resize notifies us again.
      if (scrollbarWidth !== lastScrollbarWidth.current) {
        lastScrollbarWidth.current = scrollbarWidth
        el.closest<HTMLElement>('.thread-view')?.style.setProperty('--thread-scrollbar-width', `${scrollbarWidth}px`)
      }
    })
    observer?.observe(node)
    if (timeline.current) observer?.observe(timeline.current)
    return () => { observer?.disconnect() }
  }, [])
  useEffect(() => {
    const node = content.current
    if (!node || showEnd || typeof MutationObserver === 'undefined') return
    // OXE-494: content a row swaps in after it mounted (the markdown worker's result replacing the plain first render)
    // commits between frames, and the ResizeObserver above only pins it in the next frame: one frame showed the
    // conversation 2 px off the bottom (e2e/thread-jitter.spec.ts). Disconnected when scrolled up (showEnd=true).
    const mutations = new MutationObserver(() => {
      const el = timeline.current
      if (!el || restoreTop.current !== null || !following.current || pointerHeld.current) return
      const height = el.clientHeight
      if (height) pinIfNeeded(el, height)
    })
    mutations.observe(node, { childList: true, subtree: true, characterData: true })
    observedContent.current = node
    return () => { observedContent.current = null; mutations.disconnect() }
  }, [showEnd])

  /** Handlers for the scrolling timeline element. */
  const timelineProps = {
    onWheel: (event: { deltaY: number }) => cancelScrollRestore(event.deltaY < 0 ? 'up' : 'down'),
    onTouchStart: () => cancelScrollRestore(),
    onTouchMove: () => cancelScrollRestore(),
    onPointerDown: () => { pointerHeld.current = true; cancelScrollRestore() },
    onPointerMove: (event: { buttons: number }) => { if (event.buttons) cancelScrollRestore() },
    onKeyDown: (event: Pick<KeyboardEvent<HTMLDivElement>, 'key' | 'target' | 'currentTarget' | 'shiftKey' | 'altKey' | 'metaKey' | 'preventDefault'>) => {
      // Home and End on the conversation itself go to its start and its end at once. Left to the browser, they were a
      // smooth scroll aimed at the scroll range of the moment the key was pressed: across a virtualized conversation,
      // the rows it passes are measured on the way (estimate → real height) and move both the end and scrollTop, so the
      // animation stopped short of the end (430 px off, e2e/thread-view.spec.ts on CI) and the view stayed there,
      // not following. End now returns to follow mode, which keeps the end pinned while those rows settle.
      if ((event.key === 'End' || event.key === 'Home') && event.target === event.currentTarget && !event.shiftKey && !event.altKey && !event.metaKey) {
        event.preventDefault()
        if (event.key === 'End') scrollEnd()
        else if (timeline.current) { cancelScrollRestore('up'); timeline.current.scrollTop = 0 }
        return
      }
      cancelScrollRestore(['Home', 'PageUp', 'ArrowUp'].includes(event.key) ? 'up' : ['End', 'PageDown', 'ArrowDown'].includes(event.key) ? 'down' : undefined)
    },
    onScroll: (event: UIEvent<HTMLDivElement>) => {
      const el = event.currentTarget
      const height = el.clientHeight
      if (!height || !snapshot) return
      updateTimelineViewport.current?.()
      if (restoreTop.current !== null) return
      // Only a reader crossing the top threshold can request a page.
      // Layout corrections after prepending rows must not chain more reads.
      const top = el.scrollTop
      const distance = el.scrollHeight - top - height
      const reachedTop = lastTop.current > 32 && top <= 32
      const movedUp = top < lastTop.current - 1
      lastTop.current = top
      // Dragging the scrollbar reports no direction; read it from the movement.
      // Content that gets shorter under a view at the end (a request card after its answer, a review that closes)
      // makes the browser lower scrollTop to the new end. Within the moment after a click that looked like a scroll
      // up: the conversation stopped following and offered "Latest messages" while already showing them.
      const loweredToEnd = distance <= 1
      if (userScrollIntent.current && movedUp && !loweredToEnd) { following.current = false; lastScrollDirection.current = 'up' }
      if (reachedTop && userScrollIntent.current && snapshot.page?.hasMore && !loadingEarlier) void loadEarlier()
      const atEnd = distance <= 64
      const farFromEnd = distance > 140
      if (following.current && !atEnd && !userScrollIntent.current && !pointerHeld.current) {
        requestAnimationFrame(() => { if (following.current && !pointerHeld.current && timeline.current === el) el.scrollTop = el.scrollHeight })
        return
      }
      // Measurements can shrink a long timeline until the browser clamps its
      // scrollTop near the end. That is not an intentional return to the end.
      following.current = atEnd && !(lastScrollDirection.current === 'up' && !following.current)
      if (following.current) lastScrollDirection.current = null
      setShowEnd(!following.current && farFromEnd); if (following.current) { setUnseen(null); setNewMessages(0) }
      // Saved once the scroll settles: a store write per scroll event re-rendered its subscribers each frame.
      const threadId = snapshot.thread.id, follow = following.current
      if (pendingSave.current) clearTimeout(pendingSave.current.timer)
      const save = () => { pendingSave.current = null; useThreadStore.getState().setScroll(threadId, top, follow) }
      pendingSave.current = { timer: setTimeout(save, 150), save }
    }
  }

  return {
    timeline, content, following, pauseFollowing, updateTimelineViewport, timelineProps,
    showEnd, newMessages, newActivity: Boolean(unseen && unseen === selectedId), loadingEarlier, historyFeedback, scrollEnd, loadEarlier,
    /** Re-applies the saved position on the next render, e.g. after recovering the conversation. */
    reinitialize: () => { initialized.current = false }
  }
}
