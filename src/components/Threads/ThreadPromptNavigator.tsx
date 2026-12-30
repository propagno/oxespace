import { CornerUpLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { isPrompt, threadPromptIndex } from './threadPromptIndex'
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
    if (isPrompt(event)) indexes.push(index)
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
  // A pasted file can contain thousands of lines. Stop at the first
  // nonempty line outside the fence markers, keeping a fence-only fallback.
  let first = ''
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start)
    const line = text.slice(start, end < 0 ? text.length : end).trim()
    if (line) {
      if (!/^(`{3,}|~{3,})/.test(line)) { first = line; break }
      first ||= line
    }
    if (end < 0) break
    start = end + 1
  }
  if (!first) return ''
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
  // Keep the pressed target stable until the click, even when the virtual
  // window is replaced by a measurement between pointerdown and pointerup.
  const [pressed, setPressed] = useState<string | null>(null)
  const onActiveTurnChangeRef = useRef(onActiveTurnChange)
  // Keep handlers on the committed view, even if React abandons a streamed render.
  useLayoutEffect(() => { onActiveTurnChangeRef.current = onActiveTurnChange }, [onActiveTurnChange])
  const { turnsKey, indexes: prompts, position } = useMemo(() => threadPromptIndex(rows), [rows])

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
      // The scroller rounds to whole pixels while row measurements retain fractions.
      const line = top + READING_LINE_PX + 1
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
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    resize?.observe(scroller)
    const column = scroller.querySelector('.thread-reading-column')
    if (column) resize?.observe(column)
    return () => {
      resize?.disconnect()
      scroller.removeEventListener('scroll', schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [scrollRef, turnsKey])

  useEffect(() => {
    if (!pressed) return
    let frame = 0
    const release = () => setPressed(null)
    const afterClick = () => { if (!frame) frame = requestAnimationFrame(release) }
    window.addEventListener('pointerup', afterClick, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', release)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('pointerup', afterClick, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', release)
    }
  }, [pressed])
  const target = pressed ?? inView?.turnId
  const turnPos = target ? position.get(target) ?? -1 : -1
  const current = prompts[turnPos] ?? -1
  // A second shortcut can arrive before the scroll observer publishes the first
  // jump. Only reuse that target while the viewport and destination still match.
  const lastJump = useRef<{ turnId: string; top: number; index: number } | null>(null)
  const keyNavRef = useRef({ prompts, current, scrollTo, rows })
  useLayoutEffect(() => { keyNavRef.current = { prompts, current, scrollTo, rows } }, [prompts, current, scrollTo, rows])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      if (!ownsPromptKeys(document.activeElement) || !scrollRef.current?.closest('.thread-workbench')?.contains(document.activeElement)) return
      const { prompts: activePrompts, current: activeCurrent, scrollTo: jump, rows: activeRows } = keyNavRef.current
      const previous = lastJump.current
      const from = previous && previous.top === scrollRef.current.scrollTop &&
        activeRows[previous.index]?.turnId === previous.turnId && activePrompts.includes(previous.index)
        ? previous.index : activeCurrent
      const target = adjacentPrompt(activePrompts, from < 0 ? undefined : from, event.key === 'ArrowUp' ? -1 : 1)
      if (target === undefined) return
      event.preventDefault()
      const scroller = scrollRef.current
      jump(target)
      lastJump.current = { turnId: activeRows[target].turnId, top: scroller.scrollTop, index: target }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scrollRef])

  const prompt = current >= 0 ? rows[current].event : undefined
  if ((!pressed && !inView?.hidden) || !target || prompt?.type !== 'message') return null
  return (
    <div className="thread-sticky-prompt-bar" data-ui="sticky-prompt-bar">
      <Button
        variant="ghost"
        size="sm"
        className="thread-sticky-prompt"
        data-testid="thread-sticky-prompt"
        onPointerDown={event => { if (event.button === 0) setPressed(target) }}
        onClick={() => { setPressed(null); scrollTo(current) }}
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
