import type { WebContents } from 'electron'
import type { BrowserPreviewSessionState } from '../../../../shared/types/browser-preview'
import type { BrowserTab } from './guest-lifetime'
import { previewOperations as ops } from './preview-operations'
import { judgePreviewUrl } from './preview-grants'
import { routineContext } from './preview-dom'

// A visible human choice, scoped to one local document. Never derive write
// access from the background reading checkbox or from an MCP argument.
const grants = new WeakMap<WebContents, { url: string; life: AbortSignal }>()

export function mayFill(guest?: WebContents): boolean {
  const grant = guest && grants.get(guest)
  return !!guest && !!grant && !grant.life.aborted && !guest.isDestroyed() && guest.getURL() === grant.url
}

export function setBackgroundPermission(tab: BrowserTab | undefined, session: BrowserPreviewSessionState | undefined,
  input: {agentAccess: boolean; observeBackground?: boolean; allowBackgroundFill?: boolean; grant?: boolean; mode?: string; paused?: boolean},
  granted: boolean, assisted: boolean, presented: boolean): void {
  const {observeBackground: read, allowBackgroundFill: fill} = input
  if (!tab || !session || session.activeTabId !== tab.tabId || !granted || !input.agentAccess || input.grant ||
      input.mode || input.paused !== undefined || (read !== undefined && fill !== undefined) ||
      (read !== undefined && typeof read !== 'boolean') || (fill !== undefined && typeof fill !== 'boolean') ||
      ((read || fill) && (!presented || session.paused || !tab.agentAccess))) throw Error('Invalid background observation')
  const guest = tab.view.webContents
  if (fill && (!tab.threadId || assisted || !session.observeBackground || guest.isLoading() ||
      judgePreviewUrl(guest.getURL()).kind !== 'loopback')) throw Error('Background fill requires an authorized local page')
  if (read !== undefined) session.observeBackground = read
  ops.invalidate(guest)
  grants.delete(guest)
  if (fill) grants.set(guest, {url:guest.getURL(), life:ops.signal(guest)})
}

// A lease release ends all previous tool bindings. Only the explicit document
// permission can follow the page into its parked state.
export function parkDocument(tab: BrowserTab): void {
  const guest = tab.view.webContents
  const grant = tab.backgroundActive && mayFill(guest) && grants.get(guest)
  ops.invalidate(guest)
  if (grant) grants.set(guest, {...grant,life:ops.signal(guest)})
}

export function backgroundFillScript(token: string, ref: string, text: string): string {
  if (!/^e[1-9]\d{0,4}$/.test(ref) || typeof text !== 'string' || text.length > 2000) throw Error('Invalid background fill')
  return `
    const {token, index, text} = ${JSON.stringify({token,index:Number(ref.slice(1))-1,text})}
    const bound = globalThis.__oxeBound
    const el = bound?.nonce === token && bound.items[index]?.deref()
    if (!(el instanceof HTMLInputElement) || !['text','search'].includes(el.type) ||
        el.disabled || el.readOnly || !el.isConnected || !el.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
        !(${routineContext})(el) || !['','off'].includes(el.autocomplete) ||
        /secret|token|password|senha|passcode|otp|credit|card|cvv|cvc|pin|api.key|credential|login|user|email|e-mail|auth/i.test(
          [el.name,el.id,el.placeholder,el.title,el.getAttribute('aria-label'),...[...el.labels].map(l=>l.textContent)].join(' ')))
      throw Error('Unsupported background input')
    const box = el.getBoundingClientRect()
    if (document.elementFromPoint(box.x+box.width/2,box.y+box.height/2) !== el) throw Error('Input obscured')
    el.value = text
    el.dispatchEvent(new Event('input',{bubbles:true}))
    return el.isConnected && el.value === text
  `
}
