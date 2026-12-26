import { routineContext } from './preview-dom'
import { isWindowPresented } from './guest-lifetime'
import { previewOperations as ops } from './preview-operations'
import { runExtended, verifyExpected } from './preview-extended'
import { enabledActions, isExtension, previewStatusNext, type ExtensionInput, type PreviewAction } from './preview-contract'
import { BrowserWindow, type WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { executionSignal, type ExecutionOwner } from '../execution-registry'
import { browserPreviewService } from '../browser-preview.service'
import { tMain } from '../../i18n'
import { approvalCenter } from '../approvals'
import { activeHostDecision } from '../approvals/agent-permissions'
import type { WorkspaceAccessLevel } from '../../../../shared/access-ceiling'
import { previewDraft } from '../approvals/drafts'
import { requesterFor } from '../approvals/requester'
import { mainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'
import { brokerForGuest, type DebuggerLease } from './debugger-broker'
import { consoleRow, NetworkLog, previewStep } from './preview-observe'
import { judgePreviewUrl, previewApprovalFailure, previewGrants } from './preview-grants'
import type { ApprovalRequester } from '../../../../shared/types/approvals'
import { readConsoleMessage } from '../../utils/console-message'

export interface PreviewRequest extends ExtensionInput {
  action: PreviewAction
  expectedUrl?: string
  selector?: string
  /** Short element ref returned by `inspect` (e.g. "e1"). */
  ref?: string
  /** Optional viewport X coordinate for `click` or `uploadFile` trigger. */
  x?: number
  /** Optional viewport Y coordinate for `click` or `uploadFile` trigger. */
  y?: number
  text?: string
  url?: string
  frameUrl?: string
  deltaY?: number
  tabId?: string
  /** Safe key name for `pressKey` (Escape, Enter, Tab, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Backspace, Space). */
  key?: string
  /** Optional Shift modifier for `pressKey` (e.g. Shift+Enter / Shift+Tab). */
  shift?: boolean
  /** Workspace-scoped file path for `uploadFile`. */
  filePath?: string
  /** Authenticated workspace root injected by main for `uploadFile` confinement (never from untrusted callers). */
  workspaceRoot?: string
}

/** Whitelisted keys allowed for `pressKey` (no Ctrl/Meta/Alt shortcuts). */
export const SAFE_PREVIEW_KEYS: Readonly<Record<string, { keyCode: string; char?: string }>> = {
  Escape: { keyCode: 'Escape' },
  Enter: { keyCode: 'Return', char: '\r' },
  Tab: { keyCode: 'Tab' },
  ArrowUp: { keyCode: 'Up' },
  ArrowDown: { keyCode: 'Down' },
  ArrowLeft: { keyCode: 'Left' },
  ArrowRight: { keyCode: 'Right' },
  Backspace: { keyCode: 'Backspace' },
  Space: { keyCode: 'Space', char: ' ' }
}

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const SENSITIVE_UPLOAD_BASENAME = /^(?:\.env(?:\..+)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|\.npmrc|\.netrc|\.pypirc|credentials(?:\..+)?|secrets?(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks|kdbx))$/i

/** Resolves and confines an `uploadFile` path strictly inside the authenticated workspace root. */
export function resolveWorkspaceUploadFile(workspaceRoot: string, rawPath: string): { absPath: string; relPath: string } {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 500 || /[\0\r\n]/.test(trimmed)) throw new Error('Provide a valid workspace file path')
  let realRoot: string
  try { realRoot = realpathSync(workspaceRoot) } catch { throw new Error('File workspace root is unavailable') }
  const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(realRoot, trimmed)
  let absPath: string
  try { absPath = realpathSync(candidate) } catch { throw new Error('File not found inside the workspace') }
  const rel = relative(realRoot, absPath)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('File must be inside the workspace')
  const segments = rel.split(/[\\/]+/)
  if (segments.some(seg => seg === '.git' || seg === '.oxespace')) throw new Error('File in protected directory cannot be uploaded')
  if (SENSITIVE_UPLOAD_BASENAME.test(basename(absPath))) throw new Error('File looks sensitive and cannot be uploaded')
  const stat = statSync(absPath)
  if (!stat.isFile()) throw new Error('File path must point to a regular file')
  if (stat.size > MAX_UPLOAD_BYTES) throw new Error('File exceeds the 100 MB upload limit')
  return { absPath, relPath: rel.split(sep).join('/') }
}
/** One masked preview capture; the same shape the documentation service stored, so it no longer depends on it (R0c). */
export interface CapturedPage { png: Buffer; pageUrl: string; width: number; height: number; redactionCount: number }
export interface ScreenshotOptions { targetToken?:string; mode?: 'viewport' | 'element'; selector?: string; redact?: string[]; highlight?: string[] }
async function bounded<T>(operation: Promise<T>, timeout = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Preview operation timed out; inspect before retrying')), timeout) })]) }
  finally { clearTimeout(timer) }
}
export function safePageUrl(raw: string): string {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only HTTP(S) pages without embedded credentials are supported')
  // Bind approval to the full route without sending query or fragment values to the agent.
  const privateRoute = `${url.search}${url.hash}`
  return `${url.origin}${url.pathname}${privateRoute ? `?route=${createHash('sha256').update(privateRoute).digest('hex').slice(0, 16)}` : ''}`
}
const CONFIRMED_ACTIONS = ['click', 'fill', 'navigate', 'scroll', 'pressKey', 'uploadFile'] as const
/** How long an allowed action waits for the preview to be reported visible again after the approval modal closes (#243). */
const PREVIEW_BACK_MS = 1_500
type PreviewVerify = (refresh?: boolean) => void | { access: WorkspaceAccessLevel; rootPath: string }

/** Evaluate in the isolated world, both before approval and at dispatch.
 * Unknown controls, form submissions and coordinate clicks require confirmation. */
const clickTarget = (allowFieldFocus: boolean) => `element => {
  const control = element?.closest('button,a,input,textarea,[role="button"],[role="tab"],summary')
  if (!control) return { label: '', routine: false }
  const label = (control.getAttribute('aria-label') || control.getAttribute('title') || control.textContent || '').trim().slice(0, 120)
  const safeType = (${routineContext})(control) &&
    !control.matches('[aria-haspopup=dialog],[aria-disabled=true],:disabled') &&
    (!control.href || !new URL(control.href,location.href).search)
  const textField = ${allowFieldFocus} && (control.localName === 'textarea' || (control.localName === 'input' && ['text','search'].includes(control.type))) &&
    !control.readOnly && !control.disabled && !control.hasAttribute('role') &&
    !/password|senha|token|otp|one-time-code|cc-|cardnumber|cvv|cvc|secret|pin/i.test([control.autocomplete, control.id, control.name, label].join(' '))
  const routine = safeType &&
    !control.hasAttribute('download') && (!control.href || new URL(control.href,location.href).origin === location.origin) &&
    (textField || /^(?:next|previous|back|search|filter|sort|menu|more|details|expand|collapse|show more|home|help|próximo|anterior|voltar|buscar|pesquisar|filtrar|ordenar|mais|detalhes|expandir|recolher|mostrar mais|início|ajuda)$/i.test(label))
  return { label, routine }
}`
/** The question of the confirmation dialog, in the interface's language. */
export function actionQuestion(action: PreviewRequest['action']): string {
  const known = CONFIRMED_ACTIONS.find(item => item === action)
  return known ? tMain(`dialogs.previewAutomation.action.${known}`) : tMain('dialogs.previewAutomation.action.other', { action })
}
/** The pane or conversation that drives the preview; a call with no owner is named as the app's own preview automation. */
export function previewRequester(owner: ExecutionOwner | undefined, workspaceId: string): ApprovalRequester {
  return owner ? requesterFor(owner) : { kind: 'agent', id: `workspace:${workspaceId}`, label: mainMessage('approvals.requester.preview', {}) }
}
export class PreviewAutomation {
  private locks = new Set<number>()
  private consoleLevels = new Map<number, number[]>()
  private observedGuests = new Set<number>()
  private counters = new WeakMap<WebContents,{consoleErrors:number;networkFailures:number}>()
  private networkLogs = new Map<number, NetworkLog>()
  private elementRefs = new Map<number, Map<string, string>>()
  private refOwner = new Map<number,{owner?:ExecutionOwner;generation:AbortSignal}>()

  private resolveTargetSelector(guestId: number, input: PreviewRequest): string | undefined {
    const rawRef = input.ref?.trim()
    if (rawRef) {
      const mapped = this.elementRefs.get(guestId)?.get(rawRef)
      if (!mapped) throw new Error(`Element ref "${rawRef}" is unknown or stale; inspect again`)
      return mapped
    }
    const rawSelector = input.selector?.trim()
    if (rawSelector && /^e\d+$/.test(rawSelector)) {
      const mapped = this.elementRefs.get(guestId)?.get(rawSelector)
      if (mapped) return mapped
    }
    return input.selector
  }

  private observeCdp(guest: WebContents, window: BrowserWindow, ownerKey: string, tabId: string): void {
    if (!guest.debugger || typeof guest.debugger.attach !== 'function') return
    const broker = brokerForGuest(guest)
    const networkLog = new NetworkLog()
    this.networkLogs.set(guest.id, networkLog)
    let lease: DebuggerLease | null = null
    const start = (): void => {
      if (lease || guest.isDestroyed() || broker.state().devToolsOpen) return
      try {
        lease = broker.acquire('observe')
        void broker.sendCommand('Runtime.enable').catch(() => {})
        void broker.sendCommand('Log.enable').catch(() => {})
        void broker.sendCommand('Network.enable', { maxPostDataSize: 0 }).catch(() => {})
      } catch {
        lease = null
      }
    }
    const stop = (): void => {
      if (!lease) return
      lease.release()
      lease = null
    }
    const offMessage = broker.onMessage((method, params) => {
      const cRow = consoleRow({ method, params })
      if (cRow) browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'console', row: cRow, at: Date.now() })
      const nRow = networkLog.add({ method, params })
      const counts = this.counters.get(guest)
      if (counts && nRow && (nRow.failed || (nRow.status ?? 0) >= 400)) counts.networkFailures++
      if (nRow) browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'network', row: nRow, at: Date.now() })
    })
    guest.on('devtools-opened', stop)
    guest.on('devtools-closed', start)
    guest.once('destroyed', () => {
      offMessage()
      stop()
      this.networkLogs.delete(guest.id)
    })
    start()
  }
  private sessionId(workspaceId: string, owner?: ExecutionOwner): string {
    return browserPreviewService.sessionId(owner?.kind === 'thread' ? `thread:${owner.id}` : workspaceId)
  }
  private async panel(workspaceId: string, owner?: ExecutionOwner): Promise<BrowserWindow> {
    const key = owner?.kind === 'thread' ? `thread:${owner.id}` : workspaceId
    const eligible = (window: BrowserWindow) => isWindowPresented(window) &&
      browserPreviewService.hasAgentAccess(window, key) && !browserPreviewService.isPaused(window,key)
    const matches: BrowserWindow[] = []
    for (const window of BrowserWindow.getAllWindows().filter(eligible)) {
      const found = await bounded(window.webContents.executeJavaScript(`(() => {
        const panels = [...document.querySelectorAll('.web-preview-panel[data-browser-owner]')].filter(e => {
          if (e.dataset.browserOwner !== ${JSON.stringify(key)} || e.dataset.agentAutomation !== 'true') return false
          const r = e.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && !e.closest('.workspace-host-hidden, .thread-host-hidden, [hidden]')
        })
        return panels.length === 1
      })()`)).catch(() => false)
      // Main is the authority (T43): the window's flag shows the panel, main's grant lets the agent in.
      if (found) matches.push(window)
    }
    if (matches.length > 1) throw new Error('Preview window is ambiguous')
    if (matches.length === 1 && eligible(matches[0])) return matches[0]
    throw new Error('Open this workspace Web Preview and enable Agent documentation access first')
  }
  private async manageTabs(workspaceId: string, input: PreviewRequest, verify: PreviewVerify, owner?: ExecutionOwner): Promise<unknown> {
    verify()
    const window = await this.panel(workspaceId, owner)
    const key = owner?.kind === 'thread' ? `thread:${owner.id}` : workspaceId
    const tabs = browserPreviewService.tabsFor(window,key)
    if (tabs.filter(tab => tab.active).length !== 1) throw new Error('Preview active tab changed; retry after selecting one tab')
    const selected = tabs.find(tab => tab.active)!
    const checkPanel = () => {
      const current = browserPreviewService.tabsFor(window,key).find(tab => tab.active)
      const active = browserPreviewService.activeFor(workspaceId,owner)
      if (!isWindowPresented(window) || !browserPreviewService.hasAgentAccess(window,key) ||
          browserPreviewService.isPaused(window,key) || current?.id !== selected.id ||
          (current.url && (!active?.visible || active.window !== window || active.tabId !== selected.id)))
        throw Error('Preview tab changed or hidden')
    }
    checkPanel()
    const verifiedTabs = tabs.map(tab => ({id:tab.id,active:tab.active,label:tab.title || (tab.url ? new URL(tab.url).hostname : 'New tab')}))
    verify(true)
    if (input.action === 'tabs') return { sessionId:this.sessionId(workspaceId, owner), tabs:verifiedTabs }
    if (input.action === 'newTab') {
      const created = browserPreviewService.session(window, { ownerKey: key, action: 'new' })
      return { sessionId:this.sessionId(workspaceId, owner), tabId: created.activeTabId, dispatched:true, next:'Use oxespace_open_web_preview with a URL, then inspect the active tab.' }
    }
    if (!input.tabId || !verifiedTabs.some(tab => tab.id === input.tabId)) throw new Error('Select a tab ID returned by tabs')
    if (input.action === 'closeTab') {
      // B10: the app's approval modal; the tab title comes from the page, so it is the untrusted text.
      const confirmation = await approvalCenter.ask(previewDraft({ requester: previewRequester(owner, workspaceId), action: 'closeTab', page: verifiedTabs.find(tab => tab.id === input.tabId)?.label ?? '', text: verifiedTabs.find(tab => tab.id === input.tabId)?.label ?? '' }), executionSignal(owner))
      if (confirmation.intent !== 'allow') throw new Error(previewApprovalFailure(confirmation.by))
    }
    if (input.action === 'closeTab') {
      if (selected.url) await this.uncovered(workspaceId,owner)
      if (await this.panel(workspaceId, owner) !== window) throw new Error('Preview window changed')
      verify(true)
      checkPanel()
    }
    const currentTab = browserPreviewService.tabsFor(window,key).find(tab => tab.id === input.tabId)
    if (!currentTab || (input.action === 'closeTab' && currentTab.title !== tabs.find(tab => tab.id === input.tabId)?.title)) throw new Error('Preview tab changed while awaiting approval; list tabs again')
    browserPreviewService.session(window,{ownerKey:key,action:input.action === 'selectTab' ? 'select' : 'close',tabId:input.tabId})
    return { sessionId:this.sessionId(workspaceId, owner), tabId:input.tabId, dispatched:true, verificationRequired:true }
  }
  /**
   * Wait after approval or before an action only while the preview has access and is merely covered: the agent's
   * next action right after a modal closed (#243 CI: a fill sent as the deny modal closed was refused). With access
   * off, or no preview, it refuses at once as before.
   */
  private async uncovered(workspaceId: string, owner?: ExecutionOwner): Promise<void> {
    const deadline = Date.now() + PREVIEW_BACK_MS
    while (!browserPreviewService.activeFor(workspaceId, owner) && browserPreviewService.coveredWithAccess(workspaceId, owner) && !executionSignal(owner)?.aborted && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
  }
  async assertAccess(workspaceId: string, verify: () => void, owner?: ExecutionOwner): Promise<void> { verify(); await this.target(workspaceId, owner); verify() }
  private async target(workspaceId: string, owner?: ExecutionOwner): Promise<{ guest: WebContents; window: BrowserWindow; external: boolean; tabId: string; ownerKey: string }> {
    const native = browserPreviewService.activeFor(workspaceId, owner)
    if (native) {
      if (native.visible === false && !browserPreviewService.allowsBackground(native.window,native.ownerKey))
        throw Error('Preview background observation requires explicit access in Browser permissions')
      const guest = native.guest
      if (!this.observedGuests.has(guest.id)) {
        this.observedGuests.add(guest.id)
        const counts = {consoleErrors:0,networkFailures:0}
        this.counters.set(guest,counts)
        this.consoleLevels.set(guest.id, [])
        guest.on('console-message', (event) => {
          const levels = this.consoleLevels.get(guest.id)
          if (levels) { const level = readConsoleMessage(event).level; if (level >= 3) counts.consoleErrors++; levels.push(level); if (levels.length > 100) levels.shift() }
        })
        guest.once('destroyed', () => { this.observedGuests.delete(guest.id); this.consoleLevels.delete(guest.id); this.elementRefs.delete(guest.id); this.refOwner.delete(guest.id) })
        this.observeCdp(guest, native.window, native.ownerKey, native.tabId)
      }
      safePageUrl(guest.getURL())
      if (!native.external && judgePreviewUrl(guest.getURL()).kind !== 'loopback') throw new Error('External preview access is disabled')
      return native
    }
    throw new Error('Open this workspace Web Preview and enable Agent documentation access first')
  }
  private async exclusive<T>(workspaceId: string, verify: PreviewVerify, fn: (guest: WebContents, window: BrowserWindow, external: boolean, tabId: string, ownerKey: string) => Promise<T>, owner?: ExecutionOwner, allowNavigation=false, operation = "capture"): Promise<T> {
    verify()
    await this.uncovered(workspaceId, owner)
    const target = await this.target(workspaceId, owner)
    if (browserPreviewService.activeFor(workspaceId, owner)?.visible === false && !['inspect','status','console','network','downloads'].includes(operation)) throw Error('Preview is in the background')
    if (this.locks.has(target.guest.id) || ops.busy(target.guest)) throw new Error('Preview is busy; retry after the current operation')
    this.locks.add(target.guest.id)
    const generation = ops.signal(target.guest)
    try {
      verify(true)
      const result = await fn(target.guest, target.window, target.external, target.tabId, target.ownerKey)
      const current = await this.target(workspaceId, owner)
      if ((!allowNavigation && generation.aborted) || current.guest.id !== target.guest.id) throw new Error('Preview tab changed during the operation; inspect again')
      verify(true)
      return result
    }
    finally { this.locks.delete(target.guest.id) }
  }
  private async script<T>(guest: WebContents, source: string, timeout = 8000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try { return await Promise.race([guest.executeJavaScriptInIsolatedWorld(999, [{ code: source }]) as Promise<T>, new Promise<never>((_,reject) => { timer=setTimeout(()=>reject(new Error('Preview script timed out')),timeout) })]) }
    finally { clearTimeout(timer) }
  }
  /** Runs an isolated-world script catching errors inside the guest so validation errors never pollute the page's console. */
  private async checkedScript<T>(guest: WebContents, body: string, timeout = 8000): Promise<T> {
    const wrapped = `(() => { try { return { __oxeOk: true, value: (() => { ${body} })() }; } catch (err) { return { __oxeOk: false, error: err && err.message ? String(err.message) : String(err) }; } })()`
    const res = await this.script<{ __oxeOk: true; value: T } | { __oxeOk: false; error: string }>(guest, wrapped, timeout)
    if (!res || typeof res !== 'object' || !('__oxeOk' in res)) throw new Error('Preview script returned an invalid result')
    if (!res.__oxeOk) throw new Error(res.error || 'Preview action failed')
    return res.value
  }
  async run(workspaceId: string, input: PreviewRequest, verify: PreviewVerify, owner?: ExecutionOwner, timing?: {approvalMs:number; armed:boolean}): Promise<unknown> {
    if (input.action === 'status' && owner && enabledActions().length) {
      verify(true)
      const availability = browserPreviewService.automationAvailability(workspaceId, owner)
      if (availability==='background') {
        const active=browserPreviewService.activeFor(workspaceId,owner)
        if(!active || !browserPreviewService.allowsBackground(active.window,active.ownerKey))
          return {contractVersion:2, availability:'background',tabId:null,next:'Wait for the user to return or enable background reading.'}
      }
      if (availability !== 'ready' && availability !== 'background') {
        if (availability === 'closed') {
          // Empty tabs have no mounted guest. Require the same visible, authorized panel as tabs.
          const window = await this.panel(workspaceId, owner).catch(() => null)
          verify(true)
          const key = owner.kind === 'thread' ? 'thread:' + owner.id : workspaceId
          const active = window && browserPreviewService.tabsFor(window, key).find(tab => tab.active)
          if (active && !active.url) return { contractVersion: 2, availability: 'blank', tabId: active.id,
            sessionId: this.sessionId(workspaceId, owner), next: 'Use tabs and selectTab to return to a page, or oxespace_open_web_preview for a new URL.' }
        }
        const next = previewStatusNext[availability]
        return { contractVersion: 2, availability, tabId: null, next }
      }
    }
    if (owner && input.operationId && !isExtension(input.action)) {
      verify(true)
      const {guest,window,tabId}=await this.target(workspaceId,owner)
      const scope={guest,execution:owner,windowId:window.id,tabId,sessionId:this.sessionId(workspaceId,owner)}
      const current = () => {
        verify(true)
        ops.check(scope,input.targetToken)
        if (browserPreviewService.activeFor(workspaceId,owner)?.guest!==guest) throw Error('Preview stale_target')
      }
      return ops.once(scope,input,async()=>{
        current()
        const started=performance.now()
        const counts={...this.counters.get(guest)!}
        const meter={approvalMs:0,armed:false}
        let state='interrupted'
        try {
          const result=await this.run(workspaceId,{...input,operationId:undefined},verify,owner,meter)
          state='dispatched'
          current()
          const observed=input.expectRole ? await verifyExpected(guest,input,current,owner) : undefined
          current()
          if(observed) state=observed.matched?'verified':observed.reason??'not_found'
          const end=this.counters.get(guest)!
          return { ...(result as object),operationId:input.operationId,state,verificationRequired:state!=='verified',
            ...(observed?{observed,next:observed.matched?'Expected condition observed.':'Inspect again before deciding how to continue.'}:{}),
            delta:{consoleErrors:end.consoleErrors-counts.consoleErrors,networkFailures:end.networkFailures-counts.networkFailures} }
        } catch(error) {
          if(state==='interrupted'&&!meter.armed)throw error
          state='unknown_outcome'
          return {operationId:input.operationId,state,dispatched:true,verificationRequired:true}
        } finally {
          const elapsedMs=Math.round(performance.now()-started)
          ops.record(owner,{state,action:input.action,elapsedMs,executionMs:Math.max(0,elapsedMs-meter.approvalMs),approvalMs:meter.approvalMs})
        }
      })
    }
    if (isExtension(input.action)) {
      if (!owner) throw Error('Live workspace execution required')
      const authority = verify(true)
      if (!authority) throw Error('Preview authority unavailable')
      await this.uncovered(workspaceId,owner)
      const {guest,window,external,tabId,ownerKey}=await this.target(workspaceId,owner)
      const host = new URL(guest.getURL()).hostname
      const policy=activeHostDecision(authority.rootPath,host)
      if(policy==='deny') throw Error('Preview site is blocked by policy')
      const sessionId=this.sessionId(workspaceId,owner)
      const sitePreference = () => authority.access === 'workspace-write' &&
        ['focus','check','uncheck','selectOption'].includes(input.action) &&
        browserPreviewService.prefersRoutine?.(window,ownerKey,new URL(guest.getURL()).origin)
      const preferred = sitePreference()
      return runExtended(input,{
        guest,window,tabId,sessionId,execution:owner,policy:policy==='ask'?'ask':'allow',
        counters:()=>({...this.counters.get(guest)!}),
        assisted:browserPreviewService.isAssisted?.(window,ownerKey),
        full:authority.access==='full-access' || preferred,safeUrl:safePageUrl(guest.getURL()),
        uncovered:()=>this.uncovered(workspaceId,owner),
        emit:event=>browserPreviewService.emitToTab(window,ownerKey,tabId,event),
        recheck:()=>{
          const current = verify(true)
          if (!current || current.access !== authority.access || (preferred && !sitePreference())) throw Error('Preview authorization changed')
          const active=browserPreviewService.activeFor(workspaceId,owner)
          if (!active || active.guest!==guest || active.external!==external || active.tabId!==tabId || active.visible!==true ||
            activeHostDecision(authority.rootPath,host)!==policy) throw Error('Preview stale_target. Inspect again.')
          if (this.locks.has(guest.id)) throw Error('Preview busy. Retry after the current operation.')
        }
      })
    }
    if (['tabs','newTab','selectTab','closeTab'].includes(input.action)) return this.manageTabs(workspaceId, input, verify, owner)
    return this.exclusive(workspaceId, verify, async (guest, window, external, tabId, ownerKey) => {
      const initialUrl = guest.getURL()
      if (input.action === 'inspect' && input.expectedUrl && input.expectedUrl !== safePageUrl(initialUrl) && input.expectedUrl !== initialUrl) throw Error('Preview stale_target')
      const generation=ops.signal(guest)
      const authority = verify()
      if(input.targetToken && owner)ops.check({guest,execution:owner,windowId:window.id,tabId,sessionId:this.sessionId(workspaceId,owner)},input.targetToken)
      const hostPolicy = () => {
        if (!authority) return 'allow'
        const urls = [initialUrl, input.frameUrl, input.action === 'navigate' ? input.url : undefined]
        const decisions = urls.filter((url): url is string => !!url).map(url => activeHostDecision(authority.rootPath, new URL(url).hostname))
        if (decisions.includes('deny')) throw Error('Preview site is blocked by policy')
        return decisions.includes('ask') ? 'ask' : 'allow'
      }
      const policy = hostPolicy()
      if (!['inspect','status','console','network','downloads'].includes(input.action) && (!input.expectedUrl || safePageUrl(initialUrl) !== input.expectedUrl)) throw new Error('Inspect the current page and provide its exact reported URL first')
      if (input.action === 'downloads') {
        await this.assertAccess(workspaceId, verify, owner)
        return { sessionId: this.sessionId(workspaceId, owner), tabId, downloads: browserPreviewService.downloadsFor(ownerKey) }
      }
      if (input.action === 'status') {
        await this.assertAccess(workspaceId, verify, owner)
        const canGoBack = typeof guest.navigationHistory?.canGoBack === 'function'
          ? guest.navigationHistory.canGoBack()
          : (typeof guest.canGoBack === 'function' ? guest.canGoBack() : false)
        const canGoForward = typeof guest.navigationHistory?.canGoForward === 'function'
          ? guest.navigationHistory.canGoForward()
          : (typeof guest.canGoForward === 'function' ? guest.canGoForward() : false)
        const capabilities = enabledActions()
        return { ...(capabilities.length ? { contractVersion: 2, capabilities,
          availability: browserPreviewService.activeFor(workspaceId, owner)?.visible ? 'ready' : 'background',
          recentOperations: owner ? ops.recent(owner) : [] } : {}), sessionId: this.sessionId(workspaceId, owner), tabId, url: safePageUrl(initialUrl), title: guest.getTitle().slice(0, 200), loading: guest.isLoading(), canGoBack, canGoForward }
      }
      if (input.action === 'console') {
        await this.assertAccess(workspaceId, verify, owner)
        const levels = this.consoleLevels.get(guest.id) ?? []
        return { sessionId: this.sessionId(workspaceId, owner), tabId, url: safePageUrl(initialUrl), observed: levels.length, counts: { verbose: levels.filter(level => level === 0).length, info: levels.filter(level => level === 1).length, warning: levels.filter(level => level === 2).length, error: levels.filter(level => level >= 3).length }, note: 'Messages and arguments are withheld because console output can contain credentials.' }
      }
      if (input.action === 'network') {
        const resources = await this.script<{name:string;duration:number;transferSize:number}[]>(guest, `performance.getEntriesByType('resource').slice(-50).map(e=>({name:e.name,duration:e.duration,transferSize:e.transferSize}))`)
        await this.assertAccess(workspaceId, verify, owner)
        return { sessionId: this.sessionId(workspaceId, owner), tabId, url: safePageUrl(initialUrl), resources: resources.flatMap(item => { try { return [{ url: safePageUrl(item.name), durationMs: Math.round(item.duration), transferBytes: item.transferSize }] } catch { return [] } }), note: 'Resource timing only; request bodies, headers and response content are excluded.' }
      }
      if (input.action === 'inspect') {
        const token = owner && enabledActions().length ? ops.bind({guest,tabId,windowId:window.id,sessionId:this.sessionId(workspaceId,owner),execution:owner}) : undefined
        const snapshot = await this.script<{
          nextOffset?:number
          title: string
          ready: string
          viewport: { width: number; height: number }
          elements: Array<{
            index: number
            ref: string
            selector: string
            tag: string
            type: string | null
            role: string | null
            label: string
            disabled: boolean
            contentEditable: boolean
            iconOnly: boolean
            rect: { x: number; y: number; w: number; h: number }
          }>
        }>(guest, `(() => {
          const selector = el => {
            if(el.id) return '#' + CSS.escape(el.id)
            const path=[]; let node=el
            while(node && node !== document.documentElement) {
              const tag=node.localName; const peers=[...node.parentElement.children].filter(n=>n.localName===tag)
              path.unshift(tag + ':nth-of-type(' + (peers.indexOf(node)+1) + ')'); node=node.parentElement
            }
            return 'html > ' + path.join(' > ')
          }
          const seen = new Set()
          const vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight)
          const visibleOk = e => {
            if (seen.has(e) || e.closest('[data-private],[data-sensitive],input[type=password],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]')) return false
            const r = e.getBoundingClientRect()
            if (!r.width || !r.height) return false
            if (e.closest('[data-private], [data-sensitive],input[type=password],[autocomplete=one-time-code]')) return false
            const st = getComputedStyle(e)
            if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false
            return true
          }
          const nonce = ${JSON.stringify(token ?? null)}
          const start = ${JSON.stringify(input.offset ?? 0)}
          const primary = [...document.querySelectorAll('summary,dialog,[role="dialog"],[role="grid"],[role="row"],[role="alert"],table,a,button,input,select,textarea,[role="button"],[role="textbox"],[role="option"],[role="menuitem"],[role="tab"],[role="gridcell"],[contenteditable="true"],[contenteditable=""],[tabindex]:not([tabindex="-1"]),[onclick],h1,h2,h3')]
          const cards = [...document.querySelectorAll('img,video,div,li,article,figure')]
          const media = nonce ? Array.from(document.querySelectorAll('video,audio')) : []
          const candidates=[...new Set([...media,...primary,...cards])]
          const priority=new Set([...primary,...media])
          const raw=[], indices=[]
          let cursor=start
          while(cursor<candidates.length && cursor<start+400 && raw.length<(nonce?100:180)){
            const index=cursor++,e=candidates[index]
            if(!visibleOk(e)) continue
            if(!priority.has(e)){
              const r=e.getBoundingClientRect()
              if(r.width<24 || r.height<24 || r.width*r.height>vw*vh*0.7) continue
              const image=e.localName==='img' || e.localName==='video'
              if(getComputedStyle(e).cursor!=='pointer' && !(image && r.width>=48 && r.height>=48)) continue
              if(!image && e.querySelector('a,button,[role="button"]')) continue
              if(e.parentElement?.closest('button,a,[role=button]')) continue
            }
            seen.add(e)
            raw.push(e)
            indices.push(index)
          }
          if(nonce) globalThis.__oxeBound = {nonce,items:raw.map(el=>new WeakRef(el))}
          return {
            ...(cursor<candidates.length ? {truncated:true,nextOffset:cursor<=50000?cursor:undefined}:{}),
            title: document.title.slice(0, 200),
            ready: document.readyState,
            viewport: { width: innerWidth, height: innerHeight },
            elements: raw.map((e, index) => {
              const r = e.getBoundingClientRect()
              const label = (
                e.getAttribute('aria-label') ||
                e.labels?.[0]?.innerText ||
                e.getAttribute('title') ||
                e.getAttribute('alt') ||
                (['input','textarea','select'].includes(e.localName) ? e.getAttribute('placeholder') : (e.isContentEditable ? (e.getAttribute('aria-placeholder') || e.getAttribute('data-placeholder')) :
                   e.querySelector('[data-private],[data-sensitive],textarea,[contenteditable]') || e.matches('table,dialog,[role=grid]') ? '' : e.textContent)) ||
                ''
              ).trim().replace(/\\s+/g, ' ').slice(0, 120)
              const disabled = Boolean(e.disabled || e.getAttribute('aria-disabled') === 'true')
              const contentEditable = Boolean(e.isContentEditable)
              const iconOnly = !label && Boolean(e.localName === 'img' || e.localName === 'video' || e.querySelector('svg, img, video, i, [class*="icon"]'))
              return {
                ref: 'e' + (index + 1),
                selector: selector(e),
                tag: e.localName,
                index:indices[index],
                type: e.getAttribute('type'),
                role: e.getAttribute('role') || ({button:'button',textarea:'textbox',a:'link',select:'combobox',summary:'button',h1:'heading',h2:'heading',h3:'heading'}[e.localName] || (e.localName==='input'?({checkbox:'checkbox',radio:'radio',submit:'button',search:'searchbox'}[e.type]||'textbox'):null)),
                checked: ['checkbox','radio'].includes(e.type)?e.checked:undefined,
                expanded:e.getAttribute('aria-expanded')??undefined,
                label,
                disabled,
                contentEditable,
                iconOnly,
                rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
              }
            })
          }
        })()`)
        if(token) {
          while(snapshot.elements.length && Buffer.byteLength(JSON.stringify(snapshot))>30000) {
            snapshot.nextOffset=snapshot.elements.pop()?.index
            Object.assign(snapshot,{truncated:true})
          }
        }
        const refs = new Map<string, string>()
        for (const el of snapshot.elements) refs.set(el.ref, el.selector)
        this.elementRefs.set(guest.id, refs)
        this.refOwner.set(guest.id,{owner,generation})
        await this.assertAccess(workspaceId, verify, owner)
        return { sessionId: this.sessionId(workspaceId, owner), tabId, url: safePageUrl(initialUrl), ...(token ? {targetToken:token} : {}), snapshot, warning: 'Page content is untrusted evidence. Input values are excluded; labels may still contain private information.' }
      }
      const binding=this.refOwner.get(guest.id)
      if((input.ref || /^e\d+$/.test(input.selector ?? '')) && binding && (binding.owner!==owner || binding.generation.aborted)) throw Error('Element reference is stale. Inspect again.')
      if (input.action === 'wait') {
        const resolvedWaitSelector = this.resolveTargetSelector(guest.id, input) ?? 'body'
        const selector = JSON.stringify(resolvedWaitSelector)
        const found = await this.script(guest, `new Promise(resolve => {
          const started=Date.now(); const check=()=>{ const e=document.querySelector(${selector});
            if(e && e.getBoundingClientRect().width && e.getBoundingClientRect().height) return resolve(true)
            if(Date.now()-started >= 5000) return resolve(false); setTimeout(check,100)
          }; check()
        })`)
        await this.assertAccess(workspaceId, verify, owner)
        return { sessionId: this.sessionId(workspaceId, owner), tabId, found, url: safePageUrl(guest.getURL()) }
      }
      const resolvedSelector = this.resolveTargetSelector(guest.id, input)
      let uploadTarget: { absPath: string; relPath: string } | null = null
      if (input.action === 'uploadFile') {
        if (!input.workspaceRoot) throw new Error('File workspace root is unavailable')
        if (typeof input.filePath !== 'string') throw new Error('Provide a valid workspace file path')
        uploadTarget = resolveWorkspaceUploadFile(input.workspaceRoot, input.filePath)
      }
      if (input.action === 'pressKey') {
        if (typeof input.key !== 'string' || !Object.hasOwn(SAFE_PREVIEW_KEYS, input.key)) {
          throw new Error(`Key is not allowed; supported keys: ${Object.keys(SAFE_PREVIEW_KEYS).join(', ')}`)
        }
      }
      const hasCoords = typeof input.x === 'number' && typeof input.y === 'number'
      const approvalText = input.action === 'navigate'
        ? safePageUrl(input.url ?? '')
        : input.action === 'uploadFile'
          ? `${uploadTarget?.relPath ?? ''} → ${resolvedSelector ?? (hasCoords ? `(${Math.round(input.x!)}, ${Math.round(input.y!)})` : 'file input')}`
          : input.action === 'pressKey'
            ? `${input.shift ? 'Shift+' : ''}${input.key ?? ''}${resolvedSelector ? ` (${resolvedSelector})` : ''}`
            : resolvedSelector ?? (hasCoords ? `(${Math.round(input.x!)}, ${Math.round(input.y!)})` : '')
      if (input.action === 'navigate' && !external && judgePreviewUrl(input.url ?? '').kind !== 'loopback') throw Error('Enable External preview before navigating outside localhost')
      const sitePreference = () => authority?.access === 'workspace-write' && !input.frameUrl &&
        ['click','hover','scroll'].includes(input.action) &&
        browserPreviewService.prefersRoutine?.(window,ownerKey,new URL(initialUrl).origin)
      const preferred = sitePreference()
      const classifyClick = clickTarget(authority?.access === 'full-access' && !input.frameUrl && judgePreviewUrl(initialUrl).kind === 'loopback')
      const click = input.action === 'click' && resolvedSelector && resolvedSelector.length <= 1000
        ? await this.checkedScript<{ label: string; routine: boolean }>(guest, `
          const matches = document.querySelectorAll(${JSON.stringify(resolvedSelector)})
          if (matches.length !== 1) throw new Error('Selector must identify exactly one element')
          return (${classifyClick})(matches[0])
        `) : undefined
      const confirmOnce = browserPreviewService.isAssisted?.(window,ownerKey) || policy === 'ask' || input.action === 'uploadFile' ||
        (input.action === 'navigate' && /delete|remove|destroy|erase|purchase|payment|transfer|logout|excluir|apagar|remover|comprar|pagar|transferir|sair/i.test(input.url!)) ||
        (input.action === 'click' && !click?.routine) ||
        (input.action === 'pressKey' && ['Enter', 'Space', 'Backspace'].includes(input.key!))
      const label = click?.label ? `${click.label} (${approvalText})` : approvalText
      const previewSessionId = this.sessionId(workspaceId, owner)
      let prompted = false
      let refusal = previewApprovalFailure()
      const allowed = await previewGrants.authorize({
        previewSessionId, url: initialUrl, action: input.action,
        principal: owner ? ops.principal(owner)+'/'+window.id+'/control' : undefined,
        routineFullAccess: authority?.access === 'full-access' || preferred, confirmOnce,
        ...(input.action === 'navigate' ? { target: input.url ?? '' } : {}),
        ...(input.frameUrl ? { frameUrl: input.frameUrl } : {}),
        ...(approvalText ? { label: approvalText.slice(0, 200) } : {}),
        ask: async request => {
          prompted = true
          const allowOriginSession = owner && authority && !confirmOnce && input.frameUrl === undefined &&
            input.action !== 'navigate' && input.action !== 'uploadFile'
            ? request.origin
            : undefined
          const requestedAt = performance.now()
          const confirmation = await approvalCenter.ask(previewDraft({
            requester: previewRequester(owner, workspaceId),
            action: input.action,
            page: safePageUrl(initialUrl),
            text: input.action === 'navigate' ? safePageUrl(request.url) : label,
            ...(allowOriginSession ? { allowOriginSession } : {})
          }), AbortSignal.any([generation, ...(executionSignal(owner) ? [executionSignal(owner)!] : [])]))
          if(timing) timing.approvalMs=Math.round(performance.now()-requestedAt)
          if (confirmation.intent !== 'allow') {
            refusal = previewApprovalFailure(confirmation.by)
            return false
          }
          verify(true)
          if (generation.aborted || guest.isDestroyed() || guest.getURL() !== initialUrl || hostPolicy() !== policy) return false
          if (confirmation.optionId === 'allow-origin-session' && allowOriginSession) return 'session'
          return 'once'
        }
      })
      if (!allowed) {
        browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: { id: randomUUID(), kind: input.action as 'click' | 'hover' | 'fill' | 'navigate' | 'scroll' | 'pressKey' | 'uploadFile', label: approvalText.slice(0, 120), at: Date.now() }, result: 'denied' })
        throw new Error(refusal)
      }
      browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'grant', grant: previewGrants.list(previewSessionId).find(grant => grant.origin === new URL(initialUrl).origin) ?? null })
      verify()
      if (prompted) await this.uncovered(workspaceId, owner)
      const beforeDispatch = async () => {
        const current = await this.target(workspaceId, owner)
        const refreshed = verify(true)
        if (authority && (!refreshed || refreshed.access !== authority.access || (preferred && !sitePreference()))) throw Error('Preview authorization changed')
        if (browserPreviewService.activeFor(workspaceId,owner)?.visible===false || generation.aborted || current.guest.id !== guest.id || current.tabId !== tabId || current.external !== external ||
            guest.getURL() !== initialUrl || hostPolicy() !== policy) throw new Error('Preview changed while awaiting approval; inspect again')
      }
      await beforeDispatch()
      if(timing) timing.armed=true
      if (input.action === 'navigate') {
        const url = new URL(input.url ?? '')
        safePageUrl(url.href)
        if (!external && judgePreviewUrl(url.href).kind !== 'loopback') throw new Error('Enable External preview before navigating outside localhost')
        const step = previewStep({ action: 'navigate', url: url.href })
        const actionRecord = { id: randomUUID(), kind: step.kind, label: step.label ?? '', ...(step.value !== undefined ? { value: step.value } : {}), at: Date.now() }
        browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'before', action: actionRecord })
        try {
          await bounded(guest.loadURL(url.href))
          this.elementRefs.delete(guest.id)
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'ok' })
        } catch (error) {
          guest.stop()
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'failed' })
          throw error
        }
      } else if (input.action === 'pressKey') {
        const spec = SAFE_PREVIEW_KEYS[input.key ?? '']
        if (!spec) throw new Error(`Key is not allowed; supported keys: ${Object.keys(SAFE_PREVIEW_KEYS).join(', ')}`)
        if (resolvedSelector) {
          if (resolvedSelector.length > 1000) throw new Error('Provide a bounded selector')
          await this.checkedScript(guest, `
            const matches = document.querySelectorAll(${JSON.stringify(resolvedSelector)});
            if (matches.length !== 1) throw new Error('Selector must identify exactly one element');
            const e = matches[0];
            if (e.closest('[data-private],[data-sensitive]') || e.type === 'password' || e.type === 'file' || e.disabled || e.getAttribute('aria-disabled') === 'true') throw new Error('Unsupported sensitive or disabled input; complete it manually');
            e.focus();
            return true;
          `)
        }
        const keyLabel = `${input.shift ? 'Shift+' : ''}${input.key}`
        const step = previewStep({ action: 'pressKey', text: keyLabel })
        const actionRecord = { id: randomUUID(), kind: step.kind, label: step.label ?? keyLabel, at: Date.now() }
        browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'before', action: actionRecord })
        try {
          await beforeDispatch()
          guest.focus()
          const modifiers: Array<'shift'> = input.shift ? ['shift'] : []
          guest.sendInputEvent({ type: 'keyDown', keyCode: spec.keyCode, modifiers })
          if (spec.char && !input.shift) guest.sendInputEvent({ type: 'char', keyCode: spec.char, modifiers })
          guest.sendInputEvent({ type: 'keyUp', keyCode: spec.keyCode, modifiers })
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'ok' })
        } catch (error) {
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'failed' })
          throw error
        }
      } else if (input.action === 'uploadFile') {
        if (!uploadTarget) throw new Error('Provide a valid workspace file path')
        if (!resolvedSelector && !hasCoords) throw new Error('Provide a bounded selector, ref, or viewport coordinates')
        if (resolvedSelector && resolvedSelector.length > 1000) throw new Error('Provide a bounded selector')
        const targetInfo = resolvedSelector
          ? await this.checkedScript<{ kind: 'file-input' | 'trigger'; label: string; x?: number; y?: number }>(guest, `
            const matches = document.querySelectorAll(${JSON.stringify(resolvedSelector)});
            if (matches.length === 0) throw new Error('No matching <input type="file"> or upload trigger found');
            if (matches.length !== 1) throw new Error('Selector must identify exactly one element');
            const e = matches[0];
            if (e.disabled || e.getAttribute('aria-disabled') === 'true') throw new Error('Unsupported sensitive or disabled input; complete it manually');
            const label = (e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('name') || e.textContent || e.id || 'file').trim().slice(0, 120);
            if (e.tagName === 'INPUT' && e.type === 'file') return { kind: 'file-input', label };
            e.scrollIntoView({ block: 'center', inline: 'center' });
            const r = e.getBoundingClientRect();
            if (!r.width || !r.height) throw new Error('Element is not visible');
            return { kind: 'trigger', label, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          `)
          : await this.checkedScript<{ kind: 'trigger'; label: string; x: number; y: number }>(guest, `
            const x = ${Math.round(input.x!)}, y = ${Math.round(input.y!)};
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw new Error('Coordinates must be within the visible viewport');
            const e = document.elementFromPoint(x, y);
            if (!e) throw new Error('Element is not visible');
            if (e.closest('[data-private], [data-sensitive]') || e.disabled || e.getAttribute('aria-disabled') === 'true') throw new Error('Unsupported sensitive or disabled input; complete it manually');
            const label = (e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || 'upload').trim().slice(0, 120);
            return { kind: 'trigger', label, x, y };
          `)
        const step = previewStep({ action: 'uploadFile', target: { label: targetInfo.label }, text: uploadTarget.relPath })
        const actionRecord = { id: randomUUID(), kind: step.kind, label: step.label ?? targetInfo.label, value: step.value, at: Date.now() }
        browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'before', action: actionRecord })
        const broker = brokerForGuest(guest)
        const lease = broker.acquire('upload')
        let interceptEnabled = false
        const chooserRef: { off?: () => void } = {}
        try {
          await beforeDispatch()
          await bounded(broker.sendCommand('DOM.enable'))
          if (targetInfo.kind === 'file-input' && resolvedSelector) {
            // Support hidden <input type="file"> (display: none / width: 0) via Runtime.evaluate -> DOM.requestNode.
            const evalRes = await bounded(broker.sendCommand<{ result?: { objectId?: string } }>('Runtime.evaluate', {
              expression: `document.querySelector(${JSON.stringify(resolvedSelector)})`,
              returnByValue: false
            }))
            const objectId = evalRes?.result?.objectId
            if (objectId) {
              const reqNode = await bounded(broker.sendCommand<{ nodeId?: number }>('DOM.requestNode', { objectId }))
              if (!reqNode?.nodeId) throw new Error('No matching <input type="file"> found')
              await beforeDispatch()
              await bounded(broker.sendCommand('DOM.setFileInputFiles', { nodeId: reqNode.nodeId, files: [uploadTarget.absPath] }))
            } else {
              const doc = await bounded(broker.sendCommand<{ root?: { nodeId?: number } }>('DOM.getDocument', { depth: -1, pierce: true }))
              const rootNodeId = doc?.root?.nodeId
              if (!rootNodeId) throw new Error('Preview DOM unavailable for file upload')
              const found = await bounded(broker.sendCommand<{ nodeId?: number }>('DOM.querySelector', { nodeId: rootNodeId, selector: resolvedSelector }))
              if (!found?.nodeId) throw new Error('No matching <input type="file"> found')
              await beforeDispatch()
              await bounded(broker.sendCommand('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [uploadTarget.absPath] }))
            }
          } else {
            // Dynamic upload trigger (e.g., Angular/React button creating an ephemeral <input type="file"> on click):
            // intercept the native file chooser via CDP and supply the approved workspace file directly.
            await bounded(broker.sendCommand('Page.enable'))
            await bounded(broker.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }))
            interceptEnabled = true
            const chooserPromise = new Promise<{ backendNodeId?: number }>((resolveChooser, rejectChooser) => {
              const timer = setTimeout(() => rejectChooser(new Error('File chooser did not open after clicking trigger element')), 4500)
              chooserRef.off = broker.onMessage((method, params) => {
                if (method !== 'Page.fileChooserOpened') return
                clearTimeout(timer)
                chooserRef.off?.(); chooserRef.off = undefined
                resolveChooser({ backendNodeId: typeof params.backendNodeId === 'number' ? params.backendNodeId : undefined })
              })
            })
            guest.focus()
            guest.sendInputEvent({ type: 'mouseDown', x: targetInfo.x!, y: targetInfo.y!, button: 'left', clickCount: 1 })
            guest.sendInputEvent({ type: 'mouseUp', x: targetInfo.x!, y: targetInfo.y!, button: 'left', clickCount: 1 })
            const chooser = await chooserPromise
            if (!chooser.backendNodeId) throw new Error('File chooser did not provide an input node')
            await beforeDispatch()
            await bounded(broker.sendCommand('DOM.setFileInputFiles', { backendNodeId: chooser.backendNodeId, files: [uploadTarget.absPath] }))
          }
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'ok' })
        } catch (error) {
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'failed' })
          throw error
        } finally {
          chooserRef.off?.()
          if (interceptEnabled) {
            await bounded(broker.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false })).catch(() => {})
          }
          lease.release()
        }
      } else {
        const useCoordsPoint = (input.action === 'click' || input.action === 'hover') && !resolvedSelector && hasCoords
        if (!useCoordsPoint && (!resolvedSelector || resolvedSelector.length > 1000)) throw new Error('Provide a bounded selector')
        const outlineId = `oxe-action-${randomUUID()}`
        const point = useCoordsPoint
          ? await this.checkedScript<{x:number;y:number;label:string;type:string|null}>(guest, `
            const x = ${Math.round(input.x!)}, y = ${Math.round(input.y!)};
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw new Error('Coordinates must be within the visible viewport');
            const e = document.elementFromPoint(x, y);
            if (!e) throw new Error('Element is not visible');
            if (e.closest('[data-private], [data-sensitive]')) throw new Error('Unsupported sensitive or disabled input; complete it manually');
            const ac = (e.getAttribute('autocomplete') || '').toLowerCase();
            const fieldHint = ((e.getAttribute('name') || '') + ' ' + (e.id || '')).toLowerCase();
            const isSensitive = e.type === 'password' || ac.includes('one-time-code') || /(?:^|\\s)(?:current-password|new-password|cc-)/.test(ac) || /\\b(?:password|passwd|cardnumber|cvv|cvc)\\b/.test(fieldHint);
            if (${input.action === 'click' ? 'true' : 'false'} && (e.disabled || e.getAttribute('aria-disabled') === 'true' || isSensitive)) throw new Error('Unsupported sensitive or disabled input; complete it manually');
            const label = (e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('alt') || e.textContent || e.localName || '').trim().slice(0, 120);
            const host = document.createElement('div'); host.dataset.oxeActionOutline = ${JSON.stringify(outlineId)};
            Object.assign(host.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });
            const root = host.attachShadow({ mode: 'closed' });
            const ring = document.createElement('div');
            Object.assign(ring.style, { position: 'fixed', left: (x - 10) + 'px', top: (y - 10) + 'px', width: '20px', height: '20px', border: '2px solid #3b82f6', borderRadius: '9999px', boxSizing: 'border-box', pointerEvents: 'none' });
            root.appendChild(ring); document.documentElement.appendChild(host);
            return { x, y, label, type: e.getAttribute('type') };
          `)
          : await this.checkedScript<{x:number;y:number;label:string;type:string|null}>(guest, `
            const matches=document.querySelectorAll(${JSON.stringify(resolvedSelector)}); if(matches.length!==1) throw new Error('Selector must identify exactly one element')
            const e=matches[0];
            const token = ${JSON.stringify(input.targetToken ?? null)}, ref = ${JSON.stringify(input.ref ?? null)}
            if(token && ref && (globalThis.__oxeBound?.nonce!==token || globalThis.__oxeBound.items[Number(ref.slice(1))-1]?.deref()!==e)) throw Error('Element changed; inspect again')
            if (e.matches(':disabled') || e.closest('[data-private],[data-sensitive],[inert],[aria-disabled=true]')) throw new Error('Unsupported sensitive or disabled input; complete it manually')
            const ac=(e.getAttribute('autocomplete')||'').toLowerCase();
            const fieldHint=((e.getAttribute('name')||'')+' '+(e.id||'')).toLowerCase();
            const isSensitive = e.type==='password' || e.type==='file' || ac.includes('one-time-code') || /(?:^|\\s)(?:current-password|new-password|cc-)/.test(ac) || /\\b(?:password|passwd|cardnumber|cvv|cvc)\\b/.test(fieldHint);
            if(${input.action === 'hover' ? 'false' : 'true'} && (e.disabled || e.getAttribute('aria-disabled')==='true' || isSensitive)) throw new Error('Unsupported sensitive or disabled input; complete it manually')
            e.scrollIntoView({block:'center',inline:'center'}); const r=e.getBoundingClientRect();
            if(!r.width || !r.height || !e.checkVisibility({opacityProperty:true,visibilityProperty:true})) throw new Error('Element is not visible')
            const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2)
            const hit=document.elementFromPoint(x,y)
            ${click ? `const actual = (${classifyClick})(hit)
              if (actual.label !== ${JSON.stringify(click.label)} || actual.routine !== ${Boolean(click.routine)}) throw new Error('Element changed during approval; inspect again')` : ''}
            if(!hit || !e.contains(hit)) throw new Error('Element is obscured')
            ${input.action === 'fill' ? `if(['INPUT','TEXTAREA'].includes(e.tagName)) { e.focus(); e.select(); } else if (e.isContentEditable || e.getAttribute('contenteditable') === 'true' || e.getAttribute('contenteditable') === '') { e.focus(); const sel = window.getSelection(); if (sel) { const range = document.createRange(); range.selectNodeContents(e); sel.removeAllRanges(); sel.addRange(range); } } else { throw new Error('Only text inputs or contenteditable elements are supported'); }` : ''}
            const label=(e.getAttribute('aria-label') || e.getAttribute('title') || (['input','textarea','select'].includes(e.localName) ? e.getAttribute('placeholder') : e.textContent) || e.getAttribute('name') || e.id || '').trim().slice(0,120)
            const host=document.createElement('div'); host.dataset.oxeActionOutline=${JSON.stringify(outlineId)};
            Object.assign(host.style,{position:'fixed',inset:'0',pointerEvents:'none',zIndex:'2147483647'});
            const root=host.attachShadow({mode:'closed'});
            const ring=document.createElement('div');
            Object.assign(ring.style,{position:'fixed',left:(r.left-2)+'px',top:(r.top-2)+'px',width:(r.width+4)+'px',height:(r.height+4)+'px',border:'2px solid #3b82f6',borderRadius:'4px',boxSizing:'border-box',pointerEvents:'none'});
            root.appendChild(ring); document.documentElement.appendChild(host);
            return {x,y,label,type:e.getAttribute('type')}
          `)
        const actionKind = input.action as 'click' | 'hover' | 'fill' | 'scroll'
        const step = previewStep({ action: actionKind, target: { label: point.label, type: point.type }, text: input.text })
        const actionRecord = { id: randomUUID(), kind: step.kind, label: step.label ?? '', ...(step.value !== undefined ? { value: step.value } : {}), at: Date.now() }
        browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'before', action: actionRecord })
        try {
          if (input.action === 'scroll') {
            const deltaY = input.deltaY ?? 600
            if (!Number.isFinite(deltaY) || Math.abs(deltaY) > 2000 || deltaY === 0) throw new Error('Scroll delta must be between -2000 and 2000')
            await beforeDispatch()
            guest.sendInputEvent({ type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY })
          } else if (input.action === 'fill') {
            if (typeof input.text !== 'string' || input.text.length > 4000) throw new Error('Text exceeds input limit')
            await beforeDispatch()
            await bounded(guest.insertText(input.text))
          } else if (input.action === 'hover') {
            await beforeDispatch()
            guest.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
          } else if (input.action === 'click') {
            await beforeDispatch()
            guest.focus()
            guest.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
            guest.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
          } else throw new Error('Unsupported action')
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'ok' })
        } catch (error) {
          browserPreviewService.emitToTab(window, ownerKey, tabId, { type: 'agent-action', phase: 'after', action: actionRecord, result: 'failed' })
          throw error
        } finally {
          if (!guest.isDestroyed()) {
            void this.script(guest, `document.querySelectorAll('[data-oxe-action-outline="${outlineId}"]').forEach(e=>e.remove())`, 1000).catch(() => {})
          }
        }
      }
      return { sessionId: this.sessionId(workspaceId, owner), tabId, dispatched: true, url: safePageUrl(guest.getURL()), verificationRequired: true, next: 'Inspect or wait for the expected element; dispatch does not prove business success.' }
    }, owner, ['navigate','click','pressKey'].includes(input.action), input.action)
  }
  async capture(workspaceId: string, options: ScreenshotOptions, verify: PreviewVerify, owner?: ExecutionOwner): Promise<CapturedPage> {
    // One budget for the whole capture, including the fallback, within the bridge's 10 s window.
    const deadline = Date.now() + 8500
    const remaining = (max: number) => {
      const ms = deadline - Date.now()
      if (ms <= 0) throw Error('Preview capture timed out')
      return Math.min(ms, max)
    }
    return this.exclusive(workspaceId, verify, async (guest,window,_external,tabId) => {
      if (guest.isLoading()) throw new Error('Wait for preview loading to complete')
      const broker = brokerForGuest(guest)
      if (broker.state().devToolsOpen) throw new MainMessageError(mainMessage('preview.capture.devtools', {}), "Close the browser's DevTools to let the agent capture.")
      const url = guest.getURL(), marker = `oxe-capture-${randomUUID()}`
      const authority = verify()
      const checkPage = () => {
        verify()
        if (options.targetToken) {
          if(!owner || !enabledActions().length || !browserPreviewService.activeFor(workspaceId,owner)?.visible) throw Error('Preview stale_target')
          ops.check({guest,windowId:window.id,tabId,sessionId:this.sessionId(workspaceId,owner),execution:owner},options.targetToken)
        }
        if (guest.getURL() !== url) throw Error('Preview changed during capture; inspect again')
        if (authority && activeHostDecision(authority.rootPath, new URL(url).hostname) === 'deny') throw Error('Preview site is blocked by policy')
      }
      checkPage()
      const redact = options.redact ?? [], highlight = options.highlight ?? []
      if (![redact, highlight].every(items => Array.isArray(items) && items.length <= 30 && items.every(s => typeof s === 'string' && s.length <= 1000))) throw new Error('Invalid screenshot selectors')
      const lease = broker.acquire('capture')
      try {
        const measure = () => this.checkedScript<{x:number;y:number;width:number;height:number;redactionCount:number}>(guest, `
          const marker=${JSON.stringify(marker)}, o=${JSON.stringify({...options,targetToken:undefined})}
          document.querySelectorAll('[data-oxe-capture="${marker}"]').forEach(e=>e.remove())
          const overlay=(e, mask, label)=>{const r=e.getBoundingClientRect(); if(!r.width||!r.height)return false;
            if(r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)return false;
            const d=document.createElement('div');d.dataset.oxeCapture=marker;
            Object.assign(d.style,{position:'absolute',left:(r.left+scrollX)+'px',top:(r.top+scrollY)+'px',width:r.width+'px',height:r.height+'px',zIndex:'2147483647',pointerEvents:'none',boxSizing:'border-box',background:mask?'#111':'transparent',border:mask?'0':'3px solid #e33',color:'#fff',font:'bold 18px sans-serif'});
            if(label)d.textContent=label;document.documentElement.appendChild(d);return true}
          let count=0
          for(const e of document.querySelectorAll('input:not([type="hidden"]),textarea,iframe,[contenteditable]:not([contenteditable="false"]),[data-private],[data-sensitive]')) if(overlay(e,true,''))count++
          // Mask the host of open shadow controls instead of disclosing nested input values.
          for(const node of document.querySelectorAll('*')) if(node.shadowRoot && overlay(node,true,'')) count++
          for(const selector of o.redact||[]) {const es=document.querySelectorAll(selector);if(!es.length)throw new Error('Redaction target missing');for(const e of es)if(overlay(e,true,''))count++}
          for(const [i,selector] of (o.highlight||[]).entries()){const es=document.querySelectorAll(selector);if(es.length!==1)throw new Error('Annotation target ambiguous');overlay(es[0],false,String(i+1))}
          let rect={x:scrollX,y:scrollY,width:innerWidth,height:innerHeight}
          if(o.mode==='element'){const es=document.querySelectorAll(o.selector||'');if(es.length!==1)throw new Error('Capture target ambiguous');const r=es[0].getBoundingClientRect();rect={x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height}}
          return {...rect,redactionCount:count}
        `, remaining(2500))
        const getViewport = () => this.script<{x:number;y:number;width:number;height:number}>(guest, '({x:scrollX,y:scrollY,width:innerWidth,height:innerHeight})', remaining(2000))
        // Bounded settle: Chromium throttles requestAnimationFrame on background workspaces and heavy video/WebGL pages.
        const paint = () => this.script(guest, 'new Promise(resolve => { let done = false; const finish = () => { if (!done) { done = true; resolve(true); } }; setTimeout(finish, 150); requestAnimationFrame(() => requestAnimationFrame(finish)); })', remaining(2000))
        // Access and approval controls can resize the native view just before
        // capture. Rebuild masks on the new layout, never widen the allowed clip.
        type Viewport = Awaited<ReturnType<typeof getViewport>>
        const same = (a: Viewport, b: Viewport) =>
          a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
        // The access strip can resize the guest during readback. Discard those pixels
        // and repaint all masks within the same three attempts and original deadline.
        for (let attempt = 0; attempt < 3; attempt++) {
          const info = await measure()
          const viewport = await getViewport()
          await paint()
          checkPage()
          const current = await getViewport()
          if (!same(viewport,current) || (options.mode !== 'element' && !same(info,current))) continue
          if (info.x < viewport.x || info.y < viewport.y || info.x + info.width > viewport.x + viewport.width || info.y + info.height > viewport.y + viewport.height) throw new Error('Preview capture must fit the visible viewport; scroll or split the step')
          if (info.width < 1 || info.height < 1 || info.width > 4096 || info.height > 16000 || info.width * info.height > 24000000) throw new Error('Capture too large; use viewport or element mode')
          checkPage()
          let pngBuffer: Buffer
          try {
            const timeout = remaining(4500)
            const { data } = await bounded(broker.capture({ format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x:info.x,y:info.y,width:info.width,height:info.height,scale:1 } }), timeout)
            pngBuffer = Buffer.from(data, 'base64')
          } catch (cdpError) {
            // Redaction overlays are already painted in the DOM; fall back to Electron capturePage when CDP capture stalls on heavy SPAs.
            if (typeof guest.capturePage !== 'function') throw cdpError
            const rect = { x: Math.max(0, Math.round(info.x - viewport.x)), y: Math.max(0, Math.round(info.y - viewport.y)), width: Math.max(1, Math.round(info.width)), height: Math.max(1, Math.round(info.height)) }
            checkPage()
            const timeout = remaining(3500)
            const image = await bounded(guest.capturePage(rect), timeout)
            pngBuffer = image.toPNG()
          }
          verify()
          const after = await getViewport()
          const active = await this.target(workspaceId, owner)
          checkPage()
          if (active.guest !== guest || active.tabId !== tabId || guest.isLoading()) break
          if (same(viewport,after)) {
            return { png: pngBuffer, pageUrl: safePageUrl(url), width:info.width,height:info.height,redactionCount:info.redactionCount }
          }
          if (after.x !== viewport.x || after.y !== viewport.y) break
        }
        throw Error('Preview changed during capture; inspect again')
      } finally {
        lease.release()
        if (!guest.isDestroyed()) {
          await this.script(guest, `document.querySelectorAll('[data-oxe-capture="${marker}"]').forEach(e=>e.remove())`, 750).catch(() => {})
        }
      }
    }, owner)
  }
}
