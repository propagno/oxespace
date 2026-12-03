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
  const items = useMemo(() => {
    const indexes = promptRowIndexes(rows)
    return indexes.map((rowIndex, turnIndex) => {
      const row = rows[rowIndex]
      const ev = row?.event
      const text = ev?.type === 'message' ? formatStickyPrompt(ev.text) : ''
      return { rowIndex, turnId: row?.turnId ?? String(rowIndex), turnIndex, label: text || `${turnIndex + 1}` }
    })
  }, [rows])

  const resolvedActive = activeTurnId ?? items[items.length - 1]?.turnId

  const visibleItems = useMemo(() => {
    if (items.length <= MAX_MINIMAP_TICKS) return items
    const lastIdx = items.length - 1
    const picked = new Set<number>([0, lastIdx])
    const activeIdx = items.findIndex(item => item.turnId === resolvedActive)
    if (activeIdx >= 0) picked.add(activeIdx)
    const step = lastIdx / (MAX_MINIMAP_TICKS - 1)
    for (let i = 1; i < MAX_MINIMAP_TICKS - 1; i++) {
      picked.add(Math.round(i * step))
    }
    return Array.from(picked)
      .sort((a, b) => a - b)
      .map(idx => items[idx])
  }, [items, resolvedActive])

  if (items.length < 3) return null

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
            title={`${item.turnIndex + 1} / ${items.length} · ${item.label}`}
            aria-label={t('minimap.jumpTo', { turn: item.turnIndex + 1, label: item.label })}
          >
            <span className={styles.tick} aria-hidden="true" />
          </Button>
        )
      })}
    </nav>
  )
})
