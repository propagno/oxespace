import { useId, useLayoutEffect, useRef } from 'react'
import { navigateTabs } from '../../ui/navigateTabs'

/** A connection owns a panel per tab. SQL tabs reuse one editor panel, preserving the workbench. */
export function useQueryTabs(activeIndex: number, sharedPanel = false) {
  const prefix = useId()
  const list = useRef<HTMLDivElement>(null)
  const fallback = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const tabId = (index: number): string => prefix + '-tab-' + index
  const panelId = (index: number): string => sharedPanel ? prefix + '-editor' : prefix + '-panel-' + index

  useLayoutEffect(() => {
    if (!restoreFocus.current) return
    restoreFocus.current = false
    const active = list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    ;(active ?? fallback.current)?.focus()
  })

  useLayoutEffect(() => {
    const bar = list.current
    if (!bar) return
    const reveal = () => {
      const tab = bar.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.parentElement
      if (!tab || !bar.clientWidth) return
      const bounds = bar.getBoundingClientRect()
      const item = tab.getBoundingClientRect()
      if (item.left < bounds.left) bar.scrollLeft += item.left - bounds.left
      else if (item.right > bounds.right) bar.scrollLeft += item.right - bounds.right
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [activeIndex])

  return {
    list, fallback,
    onKeyDown: navigateTabs,
    focusAfterClose: () => { restoreFocus.current = true },
    tab: (index: number) => ({
      role: 'tab', id: tabId(index), 'aria-controls': panelId(index),
      'aria-selected': index === activeIndex, tabIndex: index === activeIndex ? 0 : -1
    }),
    panel: (index = activeIndex) => ({
      role: 'tabpanel', id: panelId(index), 'aria-labelledby': tabId(index)
    })
  }
}
