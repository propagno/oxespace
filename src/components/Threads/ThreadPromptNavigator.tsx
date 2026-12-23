import { CornerUpLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { taskNotification } from '../../../shared/native-session-text'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { Button } from '../../ui'

/** Offset below the top edge where a jump places its row and where the turn being read is measured. */
const READING_LINE_PX = 48

/** True when Alt+Up/Down belong to the conversation: editors, terminals and the side panel keep their own. */
export function ownsPromptKeys(active: Element | null): boolean {
  return Boolean(active?.closest('.thread-workbench')) && !active?.closest('.xterm, .monaco-editor, .cm-editor, .thread-review-host')
}

/** Indexes of the rows that hold a person's prompt, in timeline order (skipping provider `<task-notification>` notices). */
export function promptRowIndexes(rows: Pick<ThreadTimelineItem, 'event'>[]): number[] {
  const indexes: number[] = []
  rows.forEach(({ event }, index) => {
    if (event.type === 'message' && event.role === 'user' && !taskNotification(event.text)) indexes.push(index)
  })
  return indexes
}

/** The prompt to move to from `current` (the prompt of the turn in view), in `direction`. */
export function adjacentPrompt(prompts: number[], current: number | undefined, direction: -1 | 1): number | undefined {
  if (!prompts.length) return undefined
  if (current === undefined) return direction < 0 ? prompts.at(-1) : prompts[0]
  const position = prompts.indexOf(current)
  if (position < 0) return direction < 0 ? [...prompts].reverse().find(index => index < current) : prompts.find(index => index > current)
  return prompts[position + direction]
}

/** Strips common Markdown markers from the prompt summary shown in the sticky bar. */
export function formatStickyPrompt(text: string): string {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length) return ''
  const first = lines.find(line => !/^(`{3,}|~{3,})/.test(line)) ?? lines[0]
  const cleaned = first
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:>\s*)+/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/`/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/(^|[^\w])__([^_]+)__(?=$|[^\w])/g, '$1$2')
    .replace(/(^|[^\w])__(?=$|[^\w])/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^*\w])\*(?!\s)([^*]+?)(?<!\s)\*(?=[^*\w]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || first
}

/**
 * Keeps the prompt of the turn being read in view: when that prompt has scrolled above the top of the
 * conversation, it is shown in a strip there; clicking it scrolls back to it. Alt+Up and Alt+Down move to
 * the previous or next prompt from the conversation, the composer included (see ownsPromptKeys).
 */
export function ThreadPromptNavigator({ rows, scrollRef, scrollTo, onActiveTurnChange }: {
  rows: ThreadTimelineItem[]
  scrollRef: RefObject<HTMLElement | null>
  scrollTo: (index: number) => void
  /** SCROLL-PERF-FIX: share the single rAF turn-in-view scan with ThreadTurnMinimap to eliminate duplicate DOM queries. */
  onActiveTurnChange?: (turnId: string | null) => void
}) {
  const { t } = useTranslation('thread')
  const [inView, setInView] = useState<{ turnId: string; hidden: boolean } | null>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const onActiveTurnChangeRef = useRef(onActiveTurnChange)
  onActiveTurnChangeRef.current = onActiveTurnChange
  const turnsKey = useMemo(() => {
    let signature = ''
    let lastTurnId = ''
    for (let index = 0; index < rows.length; index++) {
      const turnId = rows[index].turnId
      if (turnId !== lastTurnId) {
        signature += (signature ? '\n' : '') + turnId
        lastTurnId = turnId
      }
    }
    return signature
  }, [rows])
  const prompts = useMemo(() => promptRowIndexes(rows), [rows])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const update = (): void => {
      frame = 0
      const top = scroller.getBoundingClientRect().top
      // The turn being read is the one crossing the reading line, which sits where a jump places a prompt
      // (48 px below the edge, see useThreadVirtualizer.scrollToIndex); a sliver of the previous turn above it
      // does not count, or Alt+Down would land on the prompt already in view.
      const line = top + READING_LINE_PX
      // SCROLL-PERF-FIX: iterate NodeList directly without allocating an array via [...querySelectorAll] on every scroll frame.
      const nodes = scroller.querySelectorAll<HTMLElement>('[data-turn-id]')
      let first: HTMLElement | undefined
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].getBoundingClientRect().bottom > line) {
          first = nodes[i]
          break
        }
      }
      const turnId = first?.dataset.turnId
      onActiveTurnChangeRef.current?.(turnId ?? null)
      if (!turnId) { setInView(null); return }
      const promptNode = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"].is-turn-start`)
      const hidden = !promptNode || promptNode.getBoundingClientRect().bottom < top + 4
      setInView(current => current?.turnId === turnId && current.hidden === hidden ? current : { turnId, hidden })
    }
    const schedule = (): void => { if (!frame) frame = requestAnimationFrame(update) }
    schedule()
    scroller.addEventListener('scroll', schedule, { passive: true })
    return () => { scroller.removeEventListener('scroll', schedule); if (frame) cancelAnimationFrame(frame) }
  }, [scrollRef, turnsKey])

  const turnPrompt = inView
    ? rows.findIndex(row => row.turnId === inView.turnId && row.event.type === 'message' && row.event.role === 'user' && !taskNotification(row.event.text))
    : -1
  const turnFirst = inView && turnPrompt < 0 ? rows.findIndex(row => row.turnId === inView.turnId) : -1
  const current = turnPrompt >= 0
    ? turnPrompt
    : turnFirst >= 0
      ? ([...prompts].reverse().find(index => index < turnFirst) ?? -1)
      : -1
  const keyNavRef = useRef({ prompts, current, scrollTo })
  keyNavRef.current = { prompts, current, scrollTo }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      if (!ownsPromptKeys(document.activeElement) || !scrollRef.current?.closest('.thread-workbench')?.contains(document.activeElement)) return
      const { prompts: activePrompts, current: activeCurrent, scrollTo: jump } = keyNavRef.current
      const target = adjacentPrompt(activePrompts, activeCurrent < 0 ? undefined : activeCurrent, event.key === 'ArrowUp' ? -1 : 1)
      if (target === undefined) return
      event.preventDefault()
      jump(target)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scrollRef])

  const prompt = current >= 0 ? rows[current].event : undefined
  if (!inView?.hidden || prompt?.type !== 'message') return null
  const turnPos = prompts.indexOf(current)
  return (
    <div className="thread-sticky-prompt-bar" data-ui="sticky-prompt-bar">
      <Button
        variant="ghost"
        size="sm"
        className="thread-sticky-prompt"
        data-testid="thread-sticky-prompt"
        onClick={() => scrollTo(current)}
        title={t('navigator.back')}
        icon={<CornerUpLeft size={13} aria-hidden="true" />}
      >
        <span>{formatStickyPrompt(prompt.text)}</span>
        {turnPos >= 0 && prompts.length > 1 ? (
          <small className="thread-sticky-prompt-counter" aria-hidden="true">{turnPos + 1} / {prompts.length}</small>
        ) : null}
      </Button>
    </div>
  )
}
