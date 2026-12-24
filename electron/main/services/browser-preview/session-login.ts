import type { WebContents } from 'electron'
import type { BrowserPreviewTabState } from '../../../../shared/types/browser-preview'

export function loginChallenge(details: {statusCode:number; resourceType:string; url:string}, guest: WebContents, saved?: boolean): boolean {
  if (details.statusCode !== 401 || !(details.resourceType === 'mainFrame' || (saved && details.resourceType === 'xhr'))) return false
  const site = URL.parse(guest.getURL())
  return !!site && ['http:', 'https:'].includes(site.protocol) && URL.parse(details.url)?.origin === site.origin
}

/** Retain a manually recoverable site only. A crash can occur midway through an OAuth redirect. */
export function markGuestLost(tab: BrowserPreviewTabState): void {
  const site = tab.url && URL.parse(tab.url)
  tab.url = site && ['https:', 'http:'].includes(site.protocol) ? site.origin + '/' : null
  tab.title = site && tab.url ? site.host : 'New tab'
  tab.loading = tab.canGoBack = tab.canGoForward = false
  tab.error = 'renderer_gone'
}

/** Fixed isolated-world code. No field value, markup or location crosses the boundary. */
export const stopLoginWatch = 'globalThis.__oxeStopLogin?.()'
export const loginWatch = `(() => {
  globalThis.__oxeStopLogin?.()
  return new Promise(resolve => {
    const selector = 'input[type="password" i],input[autocomplete~="one-time-code" i],input[autocomplete~="current-password" i]'
    let timer, closed = false, hidden = false
    function finish(login) {
      if (closed) return
      closed = true
      observer.disconnect()
      clearTimeout(timer)
      document.removeEventListener('focusin', focus, true)
      window.removeEventListener('pagehide', stop)
      delete globalThis.__oxeStopLogin
      resolve(login)
    }
    function stop() { finish(false) }
    function check() {
      timer = undefined
      hidden = false
      for (const field of document.querySelectorAll(selector)) {
        if (field.getClientRects().length && field.checkVisibility({visibilityProperty:true})) return finish(true)
        hidden = true
      }
    }
    function focus(event) {
      if (event.composedPath().some(node => node.matches?.(selector))) finish(true)
    }
    const observer = new MutationObserver(records => {
      if (timer !== undefined) return
      for (const record of records) {
        if (hidden || record.attributeName === 'type' || record.attributeName === 'autocomplete' ||
            (record.addedNodes.length && Array.from(record.addedNodes).some(node => node.nodeType === 1))) {
          timer = setTimeout(check, 120)
          return
        }
      }
    })
    globalThis.__oxeStopLogin = stop
    window.addEventListener('pagehide', stop, {once:true})
    document.addEventListener('focusin', focus, true)
    observer.observe(document, {subtree:true, childList:true, attributes:true,
      attributeFilter:['type','autocomplete','class','style','hidden','open']})
    check()
  })
})()`

/** One watch per live, authorized document. Ignore late results from a previous grant or document. */
export class LoginWatch {
  private ready = false
  private pending?: symbol
  constructor(private readonly guest: WebContents, private readonly onLogin: () => void) {}

  documentReady(enabled: boolean): void {
    this.ready = true
    this.enable(enabled)
  }

  navigation(): void {
    this.ready = false
    this.pending = undefined
  }

  enable(enabled: boolean): void {
    if (!this.ready || this.guest.isDestroyed() || !this.guest.executeJavaScriptInIsolatedWorld) return
    if (!enabled) {
      if (!this.pending) return
      this.pending = undefined
      void this.guest.executeJavaScriptInIsolatedWorld(999, [{ code: stopLoginWatch }]).catch(() => {})
      return
    }
    if (this.pending) return
    const token = this.pending = Symbol()
    void this.guest.executeJavaScriptInIsolatedWorld(999, [{ code: loginWatch }]).then(login => {
      if (this.pending !== token) return
      this.pending = undefined
      if (login === true && !this.guest.isDestroyed()) this.onLogin()
    }).catch(() => {
      if (this.pending === token) this.pending = undefined
    })
  }
}
