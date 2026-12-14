import { memo, useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { formatStickyPrompt, promptRowIndexes } from './ThreadPromptNavigator'
import styles from './ThreadTurnMinimap.module.css'

const MAX_MINIMAP_TICKS = 22

/**
 * Whisper-quiet vertical Turn Minimap rail on the right margin of long conversations (>= 3 turns).
 * SCROLL-PERF-FIX: receives activeTurnId from ThreadPromptNavigator's single rAF scroll observer instead of
 * registering a duplicate scroll listener. When a thread exceeds MAX_MINIMAP_TICKS, condenses evenly while
 * always preserving the first turn, the active turn, and the final turn so long chats never clip Turn N / N.
 */
export const ThreadTurnMinimap = memo(function ThreadTurnMinimap({
  rows,
  activeTurnId,
  scrollTo
}: {
  rows: ThreadTimelineItem[]
  activeTurnId: string | null
  scrollTo: (index: number) => void
}): ReactElement | null {
  const { t } = useTranslation('thread')
  const indexes = useMemo(() => promptRowIndexes(rows), [rows])
  const resolvedActive = activeTurnId ?? (indexes.length ? rows[indexes[indexes.length - 1]].turnId : null)
  // Pick the ticks before parsing Markdown. A streamed update may replace rows
  // many times per second, even when thousands of earlier prompts are unchanged.
  const visibleItems = useMemo(() => {
    const last = indexes.length - 1
    const picked = new Set<number>()
    if (last >= MAX_MINIMAP_TICKS) {
      const step = last / (MAX_MINIMAP_TICKS - 1)
      for (let i = 0; i < MAX_MINIMAP_TICKS; i++) picked.add(Math.round(i * step))
      const active = indexes.findIndex(index => rows[index].turnId === resolvedActive)
      if (active >= 0) picked.add(active)
    } else {
      indexes.forEach((_, i) => picked.add(i))
    }
    return [...picked].sort((a, b) => a - b).map(turnIndex => {
      const rowIndex = indexes[turnIndex]
      const { event, turnId } = rows[rowIndex]
      const text = event.type === 'message' ? formatStickyPrompt(event.text) : ''
      return { rowIndex, turnId, turnIndex, label: text || String(turnIndex + 1) }
    })
  }, [indexes, rows, resolvedActive])

  if (indexes.length < 3) return null

  return (
    <nav
      className={styles.rail}
      aria-label={t('minimap.navLabel')}
      data-ui="turn-minimap"
    >
      {visibleItems.map(item => {
        const isActive = item.turnId === resolvedActive
        return (
          <Button
            key={item.rowIndex}
            size="sm"
            variant="ghost"
            className={styles.tickBtn}
            data-active={isActive ? 'true' : undefined}
            aria-current={isActive ? 'step' : undefined}
            onClick={() => scrollTo(item.rowIndex)}
            title={`${item.turnIndex + 1} / ${indexes.length} · ${item.label}`}
            aria-label={t('minimap.jumpTo', { turn: item.turnIndex + 1, label: item.label })}
          >
            <span className={styles.tick} aria-hidden="true" />
          </Button>
        )
      })}
    </nav>
  )
})
