import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/**
 * OXE-559: the side panel's tab strip never cuts a tab in the middle of a word. It measures the strip and its tabs;
 * the tabs that do not fit whole (in order, the selected one always kept) are returned, so the panel menu can offer
 * them and the strip can take them out of view (still laid out, so still measured). `watch` changes
 * when a tab's text does (its counter), so the strip is measured again.
 */
export function useAuxTabOverflow<T extends string>(order: readonly T[], selected: T, watch: string): { listRef: RefObject<HTMLDivElement | null>; overflow: T[] } {
  const listRef = useRef<HTMLDivElement | null>(null)
  const widths = useRef(new Map<string, number>())
  const [overflow, setOverflow] = useState<T[]>([])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      for (const tab of list.querySelectorAll<HTMLElement>('[data-panel]')) {
        const width = tab.offsetWidth
        if (width > 0) widths.current.set(tab.dataset.panel ?? '', width)
      }
      const room = list.clientWidth
      // Nothing measured (no layout, as in a test without one): every tab stays.
      if (room <= 0) { setOverflow(current => current.length ? [] : current); return }
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0
      let used = widths.current.get(selected) ?? 0
      let full = false
      const hidden: T[] = []
      for (const panel of order) {
        if (panel === selected) continue
        const width = (widths.current.get(panel) ?? 0) + gap
        if (!full && used + width <= room) used += width
        else { full = true; hidden.push(panel) }
      }
      setOverflow(current => current.length === hidden.length && current.every((panel, index) => panel === hidden[index]) ? current : hidden)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [selected, order, watch])
  return { listRef, overflow }
}
