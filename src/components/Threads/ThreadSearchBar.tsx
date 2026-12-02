import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadEvent } from '../../../shared/types/thread'
import { cx, IconButton } from '../../ui'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { findRows, textRanges } from './threadFind'
import styles from './ThreadSearchBar.module.css'

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void }
const highlights = (): Highlights | undefined => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights
const highlightCtor = () => (globalThis.CSS && (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight) || undefined
const MOUNT_FRAMES = 30

export interface ThreadSearchMatch {
  rowIndex: number
  rowKey: string
  eventId: string | null
}

export interface ThreadSearchBarProps {
  /** Virtualized timeline rows when hosted inside ThreadView. */
  rows?: ThreadTimelineItem[]
  /** Raw conversation events (used directly when `rows` is omitted). */
  events?: readonly ThreadEvent[]
  /** Scroll container holding rendered rows/messages. */
  scrollRoot: RefObject<HTMLElement | null>
  /** Optional virtualizer jump callback by row index. */
  scrollTo?: (index: number) => void
  /** Incremented by parent when Ctrl+F is pressed again while already open to refocus input. */
  focusToken?: number
  onClose: () => void
}

function eventSearchText(event: ThreadEvent): string {
  switch (event.type) {
    case 'message': return event.text
    case 'tool': return `${event.name} ${event.detail ?? ''}`
    case 'plan': return [event.explanation ?? '', ...event.steps.map(step => step.label)].join('\n')
    case 'request': return [event.request.title, event.request.detail ?? '', event.request.command ?? ''].join('\n')
    case 'approval': return `${event.title}\n${event.detail}`
    case 'completed': return event.failure ? `${event.failure.message}\n${event.failure.detail ?? ''}` : event.error ?? ''
    default: return ''
  }
}

function eventIdOfRow(row: ThreadTimelineItem): string | null {
  const event = row.event
  if ('id' in event && typeof event.id === 'string') return event.id
  return null
}

/** Pure helper returning ordered transcript matches for a query across timeline rows or raw events. */
export function searchThreadTranscript(
  query: string,
  source: { rows?: ThreadTimelineItem[]; events?: readonly ThreadEvent[] }
): ThreadSearchMatch[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return []
  if (source.rows) {
    return findRows(source.rows, query).map(index => ({
      rowIndex: index,
      rowKey: source.rows![index].key,
      eventId: eventIdOfRow(source.rows![index])
    }))
  }
  const events = source.events ?? []
  const matches: ThreadSearchMatch[] = []
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    if (eventSearchText(event).toLocaleLowerCase().includes(needle)) {
      const eventId = 'id' in event && typeof event.id === 'string' ? event.id : null
      matches.push({ rowIndex: index, rowKey: eventId ?? `event-${index}`, eventId })
    }
  }
  return matches
}

function escapeAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

function clearActiveHighlight(root: HTMLElement | null): void {
  if (!root) return
  for (const node of root.querySelectorAll('[data-search-match="active"]')) {
    node.removeAttribute('data-search-match')
  }
}

function locateMatchElement(root: HTMLElement, match: ThreadSearchMatch): Element | null {
  if (match.rowKey) {
    const byRow = root.querySelector(`[data-thread-row="${escapeAttr(match.rowKey)}"]`)
    if (byRow) return byRow
  }
  if (match.eventId) {
    const byEvent = root.querySelector(`[data-event-id="${escapeAttr(match.eventId)}"]`)
    if (byEvent) return byEvent
  }
  return root.querySelector(`[data-row-index="${match.rowIndex}"]`)
}

/**
 * Floating in-conversation search bar toggled via Ctrl+F / Cmd+F inside OxeChat.
 * Searches rendered messages and tool summaries, displays `current / total` (or `0`),
 * navigates with ↑/↓ or Enter/Shift+Enter, and smoothly scrolls the active match into view.
 */
export function ThreadSearchBar({
  rows,
  events,
  scrollRoot,
  scrollTo,
  focusToken = 0,
  onClose
}: ThreadSearchBarProps): ReactElement {
  const { t } = useTranslation('thread')
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const matches = useMemo(
    () => searchThreadTranscript(query, { rows, events }),
    [query, rows, events]
  )
  const safeCurrent = matches.length ? Math.min(current, matches.length - 1) : -1
  const activeMatch = safeCurrent >= 0 ? matches[safeCurrent] : null
  const activeMatchKey = activeMatch ? `${activeMatch.rowIndex}:${activeMatch.rowKey}:${activeMatch.eventId ?? ''}` : null

  const latest = useRef({ scrollTo, activeMatch })
  latest.current = { scrollTo, activeMatch }

  const openedAt = useRef<number | null>(null)
  const settledAt = useRef<number | null>(null)
  const chosen = useRef(false)
  const settleNext = useRef(false)

  useEffect(() => {
    const top = scrollRoot.current?.scrollTop
    openedAt.current = settledAt.current = typeof top === 'number' ? top : null
  }, [scrollRoot])

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusToken])

  useEffect(() => {
    setCurrent(0)
    settleNext.current = false
  }, [query])

  useEffect(() => {
    const root = scrollRoot.current
    clearActiveHighlight(root)
    const match = latest.current.activeMatch
    if (!activeMatchKey || !match) {
      highlights()?.delete('thread-find')
      if (query.trim() && root && settledAt.current !== null && root.scrollTop !== settledAt.current) {
        root.scrollTop = settledAt.current
      }
      return
    }

    latest.current.scrollTo?.(match.rowIndex)

    let frame = 0
    let settleFrame = 0
    let waited = 0
    let redraw = 0
    let observer: MutationObserver | undefined

    const paint = (): void => {
      redraw = 0
      const container = scrollRoot.current
      if (!container) return
      const target = locateMatchElement(container, match)
      if (!target) return
      const registry = highlights()
      const HighlightCtor = highlightCtor()
      if (!registry || !HighlightCtor) return
      const ranges = textRanges(target, query)
      if (ranges.length) registry.set('thread-find', new HighlightCtor(...ranges))
      else registry.delete('thread-find')
    }

    const ensureInView = (remaining: number): void => {
      const container = scrollRoot.current
      if (!container) return
      const target = locateMatchElement(container, match)
      if (!target) return
      const rootRect = container.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      if (rootRect.height > 0 && (rect.bottom <= rootRect.top || rect.top >= rootRect.bottom)) {
        target.scrollIntoView?.({ block: 'center' })
        if (remaining > 1) {
          settleFrame = requestAnimationFrame(() => ensureInView(remaining - 1))
          return
        }
      }
      if (settleNext.current) {
        settledAt.current = container.scrollTop
        settleNext.current = false
      }
    }

    const place = (): void => {
      const container = scrollRoot.current
      if (!container) return
      const target = locateMatchElement(container, match)
      if (!target) {
        if (++waited < MOUNT_FRAMES) frame = requestAnimationFrame(place)
        return
      }
      clearActiveHighlight(container)
      target.setAttribute('data-search-match', 'active')
      target.scrollIntoView?.({ block: 'center' })
      if (settleNext.current) {
        settledAt.current = container.scrollTop
        settleNext.current = false
      }
      paint()
      if (rows && typeof requestAnimationFrame !== 'undefined') {
        settleFrame = requestAnimationFrame(() => {
          settleFrame = requestAnimationFrame(() => ensureInView(3))
        })
      }
      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(() => {
          if (!redraw) redraw = requestAnimationFrame(paint)
        })
        observer.observe(container, { childList: true, subtree: true, characterData: true })
      }
    }

    // Immediate attempt for non-virtualized DOM, with rAF fallback while virtualizer mounts.
    const immediate = !rows && root ? locateMatchElement(root, match) : null
    if (immediate) {
      place()
    } else {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place) })
    }

    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(settleFrame)
      cancelAnimationFrame(redraw)
      observer?.disconnect()
    }
  }, [activeMatchKey, query, scrollRoot])

  useEffect(() => () => {
    clearActiveHighlight(scrollRoot.current)
    highlights()?.delete('thread-find')
  }, [scrollRoot])

  const step = (delta: number): void => {
    if (!matches.length) return
    const from = Math.min(current, matches.length - 1)
    const next = (from + delta + matches.length) % matches.length
    chosen.current = true
    if (scrollRoot.current) settledAt.current = scrollRoot.current.scrollTop
    settleNext.current = matches[next].rowIndex !== matches[from].rowIndex
    setCurrent(next)
  }

  const close = (): void => {
    const root = scrollRoot.current
    const top = chosen.current ? null : openedAt.current
    clearActiveHighlight(root)
    highlights()?.delete('thread-find')
    onClose()
    if (root && top !== null) requestAnimationFrame(() => { root.scrollTop = top })
  }

  const hasQuery = query.trim().length > 0
  const countLabel = hasQuery
    ? (matches.length > 0 ? `${safeCurrent + 1} / ${matches.length}` : '0')
    : ''

  return (
    <div className={styles.anchor}>
      <div
        className={styles.bar}
        role="search"
        data-ui="thread-search-bar"
        aria-label={t('find.label')}
      >
        <Search size={14} aria-hidden="true" className={styles.icon} />
        <input
          ref={inputRef}
          type="search"
          className={styles.input}
          aria-label={t('find.label')}
          placeholder={t('find.label')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              step(event.shiftKey ? -1 : 1)
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              step(1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              step(-1)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              close()
            }
          }}
        />
        <span
          role="status"
          aria-live="polite"
          data-ui="thread-search-count"
          aria-label={hasQuery && matches.length === 0 ? t('find.none') : undefined}
          className={cx(styles.count, hasQuery && matches.length === 0 && styles.countEmpty)}
        >
          {countLabel}
        </span>
        <div className={styles.actions}>
          <IconButton
            size="sm"
            variant="ghost"
            label={t('find.previous')}
            title={t('find.previousTitle')}
            disabled={!matches.length}
            icon={<ChevronUp size={14} aria-hidden="true" />}
            onClick={() => step(-1)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={t('find.next')}
            title={t('find.nextTitle')}
            disabled={!matches.length}
            icon={<ChevronDown size={14} aria-hidden="true" />}
            onClick={() => step(1)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={t('find.close')}
            title={t('find.closeTitle')}
            icon={<X size={14} aria-hidden="true" />}
            onClick={close}
          />
        </div>
      </div>
    </div>
  )
}
