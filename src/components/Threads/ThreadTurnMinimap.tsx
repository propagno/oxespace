import type { TFunction } from 'i18next'
import { observeElementResize } from './sharedResizeObserver'
import { memo, useEffect, useMemo, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { threadPromptIndex } from './threadPromptIndex'
import { formatStickyPrompt } from './ThreadPromptNavigator'
import styles from './ThreadTurnMinimap.module.css'

const MAX_MINIMAP_TICKS = 22

type MinimapProps = {
  rows: ThreadTimelineItem[]
  activeTurnId: string | null
  scrollTo: (index: number) => void
}

// Observe the actual CSS query container, not the wider workbench that can
// include a dock. Leave the CSS fallback in place for the initial frame.
export const ThreadTurnMinimap = memo(function ThreadTurnMinimap({
  containerRef, ...props
}: MinimapProps & { containerRef?: RefObject<HTMLElement | null> }): ReactElement | null {
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    const container = containerRef?.current
    if (!container) return
    return observeElementResize(container, entry => {
      setHidden(entry.contentRect.width <= 960)
    })
  }, [containerRef])
  return hidden ? null : <MinimapRail {...props} />
})

/**
 * Whisper-quiet vertical Turn Minimap rail on the right margin of long conversations (>= 3 turns).
 * SCROLL-PERF-FIX: receives activeTurnId from ThreadPromptNavigator's single rAF scroll observer instead of
 * registering a duplicate scroll listener. When a thread exceeds MAX_MINIMAP_TICKS, condenses evenly while
 * always preserving the first turn, the active turn, and the final turn so long chats never clip Turn N / N.
 */
function MinimapRail({ rows, activeTurnId, scrollTo }: MinimapProps): ReactElement | null {
  const { t } = useTranslation('thread')
  const { indexes, position } = useMemo(() => threadPromptIndex(rows), [rows])
  const resolvedActive = activeTurnId ?? (indexes.length ? rows[indexes[indexes.length - 1]].turnId : null)
  // Pick the ticks before parsing Markdown. A streamed update may replace rows
  // many times per second, even when thousands of earlier prompts are unchanged.
  const visibleItems = useMemo(() => {
    if (indexes.length < 3) return []
    const last = indexes.length - 1
    const picked = new Set<number>()
    if (last >= MAX_MINIMAP_TICKS) {
      const step = last / (MAX_MINIMAP_TICKS - 1)
      for (let i = 0; i < MAX_MINIMAP_TICKS; i++) picked.add(Math.round(i * step))
      const active = resolvedActive === null ? undefined : position.get(resolvedActive)
      if (active !== undefined && active >= 0 && rows[indexes[active]].turnId === resolvedActive) picked.add(active)
    } else {
      indexes.forEach((_, i) => picked.add(i))
    }
    return [...picked].sort((a, b) => a - b).map(turnIndex => {
      const rowIndex = indexes[turnIndex]
      const { event, turnId } = rows[rowIndex]
      const text = event.type === 'message' ? event.text : ''
      return { rowIndex, turnId, turnIndex, text }
    })
  }, [indexes, position, rows, resolvedActive])

  if (indexes.length < 3) return null

  return (
    <nav
      className={styles.rail}
      aria-label={t('minimap.navLabel')}
      data-ui="turn-minimap"
    >
      {visibleItems.map(item => (
        <MinimapTick
          key={item.rowIndex}
          rowIndex={item.rowIndex}
          turn={item.turnIndex + 1}
          total={indexes.length}
          text={item.text}
          active={item.turnId === resolvedActive}
          scrollTo={scrollTo}
          t={t}
        />
      ))}
    </nav>
  )
}

// Pass only the selected prompt and scalar presentation state. Memoizing the
// entire rail against an index would pin an obsolete array of timeline rows.
const MinimapTick = memo(function MinimapTick({ rowIndex, turn, total, text, active, scrollTo, t }: {
  rowIndex: number
  turn: number
  total: number
  text: string
  active: boolean
  scrollTo: MinimapProps['scrollTo']
  t: TFunction<'thread'>
}) {
  const label = formatStickyPrompt(text) || String(turn)
  return (
    <Button
      size="sm"
      variant="ghost"
      className={styles.tickBtn}
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'step' : undefined}
      onClick={() => scrollTo(rowIndex)}
      title={`${turn} / ${total} · ${label}`}
      aria-label={t('minimap.jumpTo', { turn, label })}
    >
      <span className={styles.tick} aria-hidden="true" />
    </Button>
  )
})
