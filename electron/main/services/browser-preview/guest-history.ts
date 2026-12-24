import type { WebContents } from 'electron'

export function guestCanGoBack(guest: WebContents): boolean {
  const history = guest.navigationHistory
  if (history && typeof history.canGoBack === 'function') return history.canGoBack()
  return typeof guest.canGoBack === 'function' ? guest.canGoBack() : false
}

export function guestCanGoForward(guest: WebContents): boolean {
  const history = guest.navigationHistory
  if (history && typeof history.canGoForward === 'function') return history.canGoForward()
  return typeof guest.canGoForward === 'function' ? guest.canGoForward() : false
}

export function guestGoBack(guest: WebContents): void {
  const history = guest.navigationHistory
  if (history && typeof history.goBack === 'function') { history.goBack(); return }
  guest.goBack?.()
}

export function guestGoForward(guest: WebContents): void {
  const history = guest.navigationHistory
  if (history && typeof history.goForward === 'function') { history.goForward(); return }
  guest.goForward?.()
}
