import type { KeyboardEvent } from 'react'

/** Automatic activation for horizontal tablists. Keep nested groups and auxiliary actions independent. */
export function navigateTabs(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const list = event.currentTarget
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]:not(:disabled):not([aria-disabled="true"])')]
    .filter(tab => tab.closest('[role="tablist"]') === list && !tab.closest('[hidden], [inert]'))
  const current = tabs.findIndex(tab => tab === event.target)
  if (current < 0) return
  event.preventDefault()
  event.stopPropagation()
  const step = event.key === 'ArrowRight' ? 1 : -1
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + step + tabs.length) % tabs.length
  tabs[index].focus()
  if (index !== current) tabs[index].click()
}
