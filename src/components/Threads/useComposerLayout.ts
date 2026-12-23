import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

// Measure only in the compact layout. Measuring the wider expanded textarea
// would collapse it on the very next keystroke. Never replace the live input.
export function useComposerLayout(input: RefObject<HTMLTextAreaElement | null>, draft: string): boolean {
  const [expanded, setExpanded] = useState(false)
  const previous = useRef('')
  const measure = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const el = input.current
    const row = el?.parentElement
    if (!el || !row) return
    const check = (): void => {
      if (!el.value || el.value.includes('\n')) {
        setExpanded(Boolean(el.value))
        return
      }
      if (!row.clientWidth) return
      const wasExpanded = row.classList.contains('is-multiline')
      const scroll = el.scrollTop
      if (wasExpanded) row.classList.remove('is-multiline')
      const style = getComputedStyle(el)
      const line = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      const limit = Math.max(parseFloat(style.minHeight) || 0, line)
      const wraps = el.scrollHeight > Math.ceil(limit)
      if (wasExpanded) {
        row.classList.add('is-multiline')
        el.scrollTop = scroll
      }
      setExpanded(wraps)
    }
    measure.current = check
    if (typeof ResizeObserver === 'undefined') return
    let width = row.clientWidth
    const actions = row.querySelector('.thread-composer-actions')
    let controls = actions?.clientWidth
    const observer = new ResizeObserver(() => {
      if (width === row.clientWidth && controls === actions?.clientWidth) return
      width = row.clientWidth
      controls = actions?.clientWidth
      check()
    })
    observer.observe(row)
    if (actions) observer.observe(actions)
    return () => observer.disconnect()
  }, [input])

  useLayoutEffect(() => {
    const last = previous.current
    previous.current = draft
    if (expanded && last && draft.length > last.length && draft.startsWith(last)) return
    measure.current()
  }, [draft, expanded])
  return expanded
}
