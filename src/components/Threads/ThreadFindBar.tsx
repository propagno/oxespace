import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { findRows, textRanges } from './threadFind'
import { IconButton, TextField } from '../../ui'

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void }
const highlights = (): Highlights | undefined => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights
const highlightCtor = () => (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
/** How many frames a jump waits for its row to be mounted by the virtualizer. */
const MOUNT_FRAMES = 30

/**
 * Find in the conversation. Searches the whole timeline model, not only the
 * rows the virtualizer has mounted, scrolls to each match and highlights it.
 * OXE-560: the highlight follows the row's nodes (a row that mounts late, or whose Markdown is drawn again, gets its
 * ranges again; a range over removed nodes collapses to nothing); a query with no match leaves the reading where the
 * last chosen match put it; closing without choosing a match goes back to where the search was opened.
 */
export function ThreadFindBar({ rows, scrollRoot, scrollTo, onClose }: {
  rows: ThreadTimelineItem[]
  scrollRoot: RefObject<HTMLElement | null>
  scrollTo: (index: number) => void
  onClose: () => void
}) {
  const { t } = useTranslation('thread')
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const matches = useMemo(() => findRows(rows, query), [rows, query])
  const active = matches.length ? matches[Math.min(current, matches.length - 1)] : -1
  // Latest values without re-running the scroll when new events arrive mid-search.
  const latest = useRef({ rows, scrollTo })
  latest.current = { rows, scrollTo }
  const activeKey = active >= 0 ? rows[active].key : null
  // Where the reading was when the search opened, where the last chosen match left it, and whether one was chosen.
  const openedAt = useRef<number | null>(null), settledAt = useRef<number | null>(null)
  const chosen = useRef(false), settleNext = useRef(false)
  useEffect(() => {
    const top = scrollRoot.current?.scrollTop
    openedAt.current = settledAt.current = typeof top === 'number' ? top : null
  }, [scrollRoot])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { setCurrent(0); settleNext.current = false }, [query])
  useEffect(() => {
    if (!activeKey) {
      highlights()?.delete('thread-find')
      // No match: the reading stays where the last chosen match (or the opening) put it, never at the top.
      const root = scrollRoot.current
      if (query.trim() && root && settledAt.current !== null && root.scrollTop !== settledAt.current) root.scrollTop = settledAt.current
      return
    }
    const index = latest.current.rows.findIndex(row => row.key === activeKey)
    if (index < 0) return
    latest.current.scrollTo(index)
    // The virtualizer mounts the row a few frames later, more on a slow machine: wait for it (up to about half a
    // second), then place it exactly, since the heights of rows never mounted are only estimates.
    let frame = 0, waited = 0, redraw = 0
    let observer: MutationObserver | undefined
    const rowOf = () => scrollRoot.current?.querySelector(`[data-thread-row="${CSS.escape(activeKey)}"]`)
    const paint = () => {
      redraw = 0
      const row = rowOf(), registry = highlights(), HighlightCtor = highlightCtor()
      if (!row || !registry || !HighlightCtor) return
      const ranges = textRanges(row, query)
      if (ranges.length) registry.set('thread-find', new HighlightCtor(...ranges))
      else registry.delete('thread-find')
    }
    const place = () => {
      const row = rowOf()
      if (!row) { if (++waited < MOUNT_FRAMES) frame = requestAnimationFrame(place); return }
      row.scrollIntoView?.({ block: 'center' })
      if (settleNext.current && scrollRoot.current) { settledAt.current = scrollRoot.current.scrollTop; settleNext.current = false }
      paint()
      // The row's text nodes can be replaced after this (its Markdown drawn again, the row remounted by the
      // virtualizer): the ranges are rebuilt on the next frame after any change in the conversation.
      if (scrollRoot.current && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(() => { if (!redraw) redraw = requestAnimationFrame(paint) })
        observer.observe(scrollRoot.current, { childList: true, subtree: true, characterData: true })
      }
    }
    // One frame first: the row's content lays out after it mounts.
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place) })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(redraw); observer?.disconnect() }
  }, [activeKey, query, scrollRoot])
  useEffect(() => () => highlights()?.delete('thread-find'), [])
  const step = (delta: number) => {
    if (!matches.length) return
    // A match the person steps to is chosen: the reading stays there, and a later query without a match returns to it.
    const from = Math.min(current, matches.length - 1), next = (from + delta + matches.length) % matches.length
    chosen.current = true
    if (scrollRoot.current) settledAt.current = scrollRoot.current.scrollTop
    // Stepping to another row settles where that row is placed; stepping onto the same one settles here.
    settleNext.current = matches[next] !== matches[from]
    setCurrent(next)
  }
  const close = () => {
    const root = scrollRoot.current, top = chosen.current ? null : openedAt.current
    onClose()
    // Closed without choosing a match: back to where the search was opened (once the conversation folds again).
    if (root && top !== null) requestAnimationFrame(() => { root.scrollTop = top })
  }
  return <div className="thread-find" role="search" aria-label={t('find.label')}>
    <TextField ref={input} type="search" aria-label={t('find.label')} placeholder={t('find.label')} value={query} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1) }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
      }} />
    <span role="status" aria-live="polite">{query.trim() ? matches.length ? t('find.position', { current: Math.min(current, matches.length - 1) + 1, total: matches.length }) : t('find.none') : ''}</span>
    <IconButton size="sm" label={t('find.previous')} title={t('find.previousTitle')} disabled={!matches.length} icon={<ChevronUp size={14} aria-hidden="true" />} onClick={() => step(-1)} />
    <IconButton size="sm" label={t('find.next')} title={t('find.nextTitle')} disabled={!matches.length} icon={<ChevronDown size={14} aria-hidden="true" />} onClick={() => step(1)} />
    <IconButton size="sm" label={t('find.close')} title={t('find.closeTitle')} icon={<X size={14} aria-hidden="true" />} onClick={close} />
  </div>
}
