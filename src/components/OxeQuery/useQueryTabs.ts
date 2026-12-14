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
    list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.parentElement
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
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
