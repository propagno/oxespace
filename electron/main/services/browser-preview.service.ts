import { guestCanGoBack, guestCanGoForward, guestGoBack, guestGoForward } from './browser-preview/guest-history'
import { BrowserProfiles } from './browser-preview/browser-profiles'
import { LoginWatch, loginChallenge, markGuestLost } from './browser-preview/session-login'
import { previewOperations as ops } from './browser-preview/preview-operations'
import { app, BrowserWindow, clipboard, ClipboardItem, WebContentsView, type Session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import { designSourceProbeScript, sanitizeDesignProbe } from '../../../shared/design-source'
import { savePreviewCapture, savePreviewSessionArtifact } from './browser-preview/preview-capture-store'
import { previewVerifyNote } from '../../../shared/preview-problems'
import { redactSecrets } from '../../../shared/secrets'
import { isInternalElectronConsoleMessage, maskPreviewUrl } from './browser-preview/preview-observe'
import { setPreviewNoteSource } from './conversation/preview-note'
import { DESIGN_MODE_CHANNELS, type DesignGrabPayload } from '../../../shared/types/design-mode'
import type { SavedSiteInput, BrowserPreviewBounds, BrowserPreviewDownload, BrowserPreviewEvent, BrowserPreviewMount, BrowserPreviewMountResult, BrowserPreviewSessionArtifact, BrowserPreviewSessionState } from '../../../shared/types/browser-preview'
import type { ExecutionOwner } from './execution-registry'
import { guestProbeWebPreferences, previewSessionFor, securePreviewGuest, onPreviewPopup } from './browser-preview-security'
import { setPreviewDownloadObserver } from './browser-preview/preview-downloads'
import { trustPreviewGuest } from '../ipc/ipc-sender-guard'
import { mainMessage } from '../../../shared/messages'
import { approvalCenter } from './approvals'
import { previewDraft } from './approvals/drafts'
import { requesterFor } from './approvals/requester'
import { brokerForGuest } from './browser-preview/debugger-broker'
import { mayFill, parkDocument, setBackgroundPermission } from './browser-preview/background-access'
import { ParkedTabs, disposeGuest, isPresented, watchPresentation, type BrowserTab } from './browser-preview/guest-lifetime'
import { checkedUrl, judgePreviewUrl, previewGrants, type PreviewNavigationCause } from './browser-preview/preview-grants'
import { emulationFor, PREVIEW_DEVICES } from '../../../shared/preview-devices'
import { readConsoleMessage } from '../utils/console-message'

interface BrowserOwnerSettings {
  mode?: 'assisted' | 'autonomous'
  allowExternal: boolean
  autoVerify?: boolean
  zoom?: number
  deviceId?: string | null
  rotated?: boolean
}

const MAX_BOUNDS_COORD = 32_768

/** Main-process owner of the embedded Chromium views and their live opt-in state. */
export class BrowserPreviewService {
  private tabs = new Map<string, BrowserTab>()
  private readonly parked = new ParkedTabs(this.tabs, tab => {
    this.close(tab.window, { ownerKey: tab.ownerKey, tabId: tab.tabId })
  }, owner => previewGrants.endSession(this.sessionId(owner)))
  private sessions = new Map<string, string>()
  private readonly profiles = new BrowserProfiles()
  // Tab-scoped hint for a dynamic port printed by the integrated dev server.
  // It confers no permissions. Only an already visible and authorized guest can be reused.
  private serverOrigins = new WeakMap<object, string>()
  isServerTab(window: BrowserWindow, ownerKey: string, tabId: string, href: string): boolean {
    const state = this.tabSessions.get(this.ownerKey(window, ownerKey))
    const tab = state?.tabs.find(item => item.id === tabId)
    return !!tab && state?.activeTabId === tabId && this.serverOrigins.has(tab) &&
      this.serverOrigins.get(tab) === URL.parse(href)?.origin
  }
  private tabSessions = new Map<string, BrowserPreviewSessionState>()
  private readonly watchedWindows = new WeakSet<BrowserWindow>()
  private watchWindow(window: BrowserWindow): void {
    if (this.watchedWindows.has(window)) return
    this.watchedWindows.add(window)
    watchPresentation(window, this.tabs)
    const prefix = this.ownerKey(window, '')
    const release = (closed: boolean): void => {
      // A WebContentsView can outlive its window. No renderer cleanup or
      // contentView access is possible once the native window is gone.
      for (const [key, tab] of this.tabs) {
        if (tab.window !== window) continue
        this.parked.cancel(key)
        this.tabs.delete(key)
        try { disposeGuest(tab, closed) } catch { /* Continue teardown of the remaining guests. */ }
      }
      const remaining = new Set<string>()
      for (const [key, state] of this.tabSessions) if (!key.startsWith(prefix)) remaining.add(state.ownerKey)
      for (const [key, state] of this.tabSessions) {
        if (!key.startsWith(prefix)) continue
        this.agentGrants.delete(key)
        previewGrants.endSession(state.sessionId)
        try { this.resetNetwork(state) } catch { /* The session may already be destroyed. */ }
        if (!closed) {
          // Preserve the tab list for explicit recovery, never replay the URL or restore a grant.
          delete state.observeBackground
          for (const meta of state.tabs) if (meta.url) markGuestLost(meta)
          continue
        }
        this.tabSessions.delete(key)
        this.ownerSettings.delete(key)
        if (!remaining.has(state.ownerKey)) {
          this.sessions.delete(state.ownerKey)
          this.downloadsByOwner.delete(state.ownerKey)
        }
      }
    }
    window.webContents.on?.('render-process-gone', () => release(window.isDestroyed()))
    window.once('closed', () => release(true))
  }
  private watchedSessions = new WeakSet<Session>()
  /** The agent access main lets each owner have (T43); a tab follows its owner. */
  private agentGrants = new Map<string, {granted: boolean; ownerKey: string; workspaceId?: string}>()
  /** Safe downloads captured from preview sessions, keyed by ownerKey (bounded ring buffer). */
  private downloadsByOwner = new Map<string, BrowserPreviewDownload[]>()
  /** Per-owner preview preferences preserved across tab close / chat switches while the window stays open (OXE-442). */
  private ownerSettings = new Map<string, BrowserOwnerSettings>()
  recordDownload(ownerWebContentsId: number | undefined, record: BrowserPreviewDownload): void {
    const tab = this.findByWebContentsId(ownerWebContentsId)
    if (!tab) return
    const list = this.downloadsByOwner.get(tab.ownerKey) ?? []
    const existingIndex = list.findIndex(item => item.id === record.id)
    if (existingIndex >= 0) list[existingIndex] = record
    else {
      list.push(record)
      if (list.length > 50) list.shift()
    }
    this.downloadsByOwner.set(tab.ownerKey, list)
    this.emit(tab, { type: 'download', download: record, at: Date.now() })
  }
  downloadsFor(ownerKey: string): BrowserPreviewDownload[] {
    return (this.downloadsByOwner.get(ownerKey) ?? []).map(item => ({ ...item }))
  }
  private key(window: BrowserWindow, ownerKey: string, tabId: string): string { return `${window.id}:${ownerKey}:${tabId}` }
  private ownerKey(window: BrowserWindow, ownerKey: string): string { return `${window.id}:${ownerKey}` }
  private settingsFor(window: BrowserWindow, ownerKey: string): BrowserOwnerSettings {
    const key = this.ownerKey(window, ownerKey)
    let settings = this.ownerSettings.get(key)
    if (!settings) {
      settings = { allowExternal: false }
      this.ownerSettings.set(key, settings)
    }
    return settings
  }
  private find(window: BrowserWindow, ownerKey: string, tabId: string): BrowserTab {
    const tab = this.tabs.get(this.key(window, ownerKey, tabId))
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('Browser tab is no longer open')
    return tab
  }
  private findByWebContentsId(webContentsId: number | undefined): BrowserTab | undefined {
    if (typeof webContentsId !== 'number') return undefined
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed() && tab.view.webContents.id === webContentsId) return tab
    }
    return undefined
  }
  private requireLogin(tab: BrowserTab): void {
    if (!tab.agentAccess || this.tabSessions.get(this.ownerKey(tab.window,tab.ownerKey))?.activeTabId !== tab.tabId) return
    this.applyAgentAccess(tab.window,tab.ownerKey,false,false,tab.workspaceId)
    this.emit(tab,{type:'access',agentAccess:false})
    this.emit(tab,{type:'login'})
  }
  private watchSessionNetwork(previewSession: Session | undefined): void {
    // The view's own partition session. Electron's always has webRequest; test doubles of it may not.
    const web = previewSession?.webRequest
    if (!previewSession || typeof web?.onCompleted !== 'function' || typeof web.onErrorOccurred !== 'function') return
    if (this.watchedSessions.has(previewSession)) return
    this.watchedSessions.add(previewSession)
    previewSession.webRequest.onCompleted(details => {
      if (details.statusCode < 400) return
      const tab = this.findByWebContentsId(details.webContentsId)
      if (!tab) return
      if (tab.agentAccess && tab.view.webContents.session === previewSession &&
          loginChallenge(details, tab.view.webContents, this.tabSessions.get(this.ownerKey(tab.window,tab.ownerKey))?.savedProfile)) this.requireLogin(tab)
      this.emit(tab, {
        type: 'network',
        row: { method: details.method || 'GET', url: maskPreviewUrl(details.url), status: details.statusCode, type: details.resourceType || 'other', ms: null },
        at: Date.now()
      })
    })
    previewSession.webRequest.onErrorOccurred(details => {
      const errorText = typeof details.error === 'string' ? details.error.trim() : ''
      // ERR_CACHE_MISS is a benign Chromium cache-lookup probe (common for external webfonts like fonts.gstatic.com
      // on reload/revalidation), not a broken application request.
      if (!errorText || errorText === 'net::ERR_ABORTED' || errorText === 'net::ERR_BLOCKED_BY_CLIENT' || errorText === 'net::ERR_CACHE_MISS') return
      const tab = this.findByWebContentsId(details.webContentsId)
      if (!tab) return
      this.emit(tab, {
        type: 'network',
        row: { method: details.method || 'GET', url: maskPreviewUrl(details.url), status: null, type: details.resourceType || 'other', ms: null, failed: 'error', errorText },
        at: Date.now()
      })
    })
  }
  sessionId(ownerKey: string): string {
    let id = this.sessions.get(ownerKey)
    if (!id) { id = randomUUID(); this.sessions.set(ownerKey, id) }
    return id
  }
  prefersRoutine(window: BrowserWindow, ownerKey: string, origin: string): boolean {
    const state = this.tabSessions.get(this.ownerKey(window,ownerKey))
    return !!state?.savedProfile && !!this.profiles.get(state)?.sites?.allows(origin)
  }
  async routineSite(window: BrowserWindow, input: {ownerKey:string;tabId:string;origin:string;enabled:boolean}) {
    const {ownerKey, tabId, origin, enabled} = input
    const state = this.tabSessions.get(this.ownerKey(window, ownerKey))
    const sites = state && this.profiles.get(state)?.sites
    const tab = this.tabs.get(this.key(window,ownerKey,tabId))
    if (!state?.savedProfile || !sites || state.activeTabId !== tabId || this.profiles.busy.has(ownerKey) ||
        typeof enabled !== 'boolean' || typeof origin !== 'string' || (enabled && (!tab?.agentAccess ||
        tab.view.webContents.isDestroyed() || tab.view.webContents.isLoading() || state.paused ||
        this.isAssisted(window,ownerKey) || new URL(tab.view.webContents.getURL()).origin !== origin)))
      throw Error('Invalid Browser site')
    if (!enabled) this.revokeGrant(window, input)
    this.profiles.busy.add(ownerKey)
    try { await sites.update(origin,enabled) } finally { this.profiles.busy.delete(ownerKey) }
    return this.snapshot(window,state)
  }
  /** Network simulation belongs to one disposable guest and is never available over MCP. */
  network(window:BrowserWindow,input:{ownerKey:string;tabId:string;mode:'normal'|'slow'|'offline'}) {
    const state=this.tabSessions.get(this.ownerKey(window,input.ownerKey))
    const tab=this.tabs.get(this.key(window,input.ownerKey,input.tabId))
    if (!state?.qaProfile || state.savedProfile || state.activeTabId!==input.tabId || !tab ||
        !['normal','slow','offline'].includes(input.mode)) throw Error('Disposable Browser required')
    const guest=tab.view.webContents
    if (guest.isDestroyed() || guest.session.isPersistent()) throw Error('Invalid disposable Browser')
    this.resetNetwork(state)
    if(input.mode!=='normal') {
      // Session emulation alone can still let loopback fetches through. This partition
      // is unique to the disposable tab. Leave the security header hook in place.
      const requests = guest.session.webRequest
      const waiting = new Map<NodeJS.Timeout, () => void>()
      requests.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, done) => {
        if (input.mode === 'offline' || waiting.size >= 128) return done({ cancel: true })
        const timer = setTimeout(() => {
          waiting.delete(timer)
          done({ cancel: false })
        }, 500)
        waiting.set(timer, () => done({ cancel: true }))
      })
      state.networkMode = input.mode
      this.simulations.set(state, () => {
        for (const [timer, cancel] of waiting) {
          clearTimeout(timer)
          cancel()
        }
        waiting.clear()
        requests.onBeforeRequest(null)
      })
    }
    return this.snapshot(window,state)
  }
  private readonly simulations = new WeakMap<BrowserPreviewSessionState,() => void>()
  private resetNetwork(state?: BrowserPreviewSessionState) {
    if(!state || !this.simulations.has(state))return
    this.simulations.get(state)?.()
    this.simulations.delete(state)
    delete state.networkMode
  }
  /** Keep the panel toggle, never carry origin consent or outstanding operations between profiles. */
  private resetSiteConsent(window: BrowserWindow, ownerKey: string): void {
    for (const tab of this.tabs.values()) if (tab.window === window && tab.ownerKey === ownerKey) ops.invalidate(tab.view.webContents)
    previewGrants.endSession(this.sessionId(ownerKey))
  }
  async profile(window:BrowserWindow,input:{ownerKey:string;workspaceId:string;tabId:string;choice:'saved'|'temporary'|'clear'|'qa';slot?:BrowserPreviewSessionState['profileSlot']}):Promise<BrowserPreviewSessionState> {
    const {ownerKey,workspaceId,tabId,choice}=input
    const state=this.tabSessions.get(this.ownerKey(window,ownerKey))
    if (!state || state.tabs.length!==1 || state.activeTabId!==tabId || state.tabs[0].url ||
        this.tabs.has(this.key(window,ownerKey,tabId)) || !workspaceId || (!ownerKey.startsWith('thread:') && workspaceId!==ownerKey) ||
        !['temporary','saved','clear','qa'].includes(choice) || this.profiles.busy.has(ownerKey)) throw Error('Profile requires one empty tab')
    if ([...this.tabSessions.values()].some(other=>other!==state && other.ownerKey===ownerKey && other.savedProfile))
      throw Error('Profile already in use')
    this.resetSiteConsent(window,ownerKey)
    await this.profiles.change(state, workspaceId, choice, input.slot)
    return this.snapshot(window,state)
  }
  async savedSite(window: BrowserWindow, input: SavedSiteInput) {
    const { ownerKey, tabId, operation, origin } = input
    const state = this.tabSessions.get(this.ownerKey(window,ownerKey))
    if (!state) throw Error('Browser session closed')
    const guest = this.tabs.get(this.key(window,ownerKey,tabId))?.view.webContents
    const { sites, workspaceId } = this.profiles.validate(state, input, guest)
    if (operation === 'reopen') {
      const { allowExternal } = this.settingsFor(window,ownerKey)
      const url = checkedUrl(origin, allowExternal)
      this.resetSiteConsent(window,ownerKey)
      const target = state.tabs.find(tab => tab.id === tabId)?.url
        ? this.session(window, {ownerKey,action:'new'}, 'panel').activeTabId : tabId
      return this.session(window, {ownerKey,action:'navigate',tabId:target,url,allowExternal}, 'panel')
    }
    this.profiles.busy.add(ownerKey)
    try { await sites.saveOrigin(origin, operation === 'save') }
    finally { this.profiles.busy.delete(ownerKey) }
    return this.snapshot(window,state)
  }
  session(window: BrowserWindow, input: {ownerKey:string;action:'open'|'new'|'select'|'close'|'navigate';agentDisabled?:boolean;tabId?:string;url?:string;fromDevServer?:boolean;allowExternal?:boolean}, source: 'panel' | 'internal' = 'internal'): BrowserPreviewSessionState {
    if (!input || typeof input.ownerKey !== 'string' || !input.ownerKey || !['open','new','select','close','navigate'].includes(input.action)) throw new Error('Invalid browser session action')
    const key = this.ownerKey(window,input.ownerKey)
    let state = this.tabSessions.get(key)
    if (!state) {
      const id = randomUUID()
      state = {ownerKey:input.ownerKey,sessionId:this.sessionId(input.ownerKey),activeTabId:id,tabs:[{id,url:null,title:'New tab',loading:false,error:null,canGoBack:false,canGoForward:false}]}
      // Only the UI opening a new owner initializes access. MCP tab operations, focus, mount and
      // renderer synchronization cannot restore a revoked grant or opt into autonomous actions.
      if (source === 'panel' && input.action === 'open') {
        if (!this.ownerSettings.has(key)) this.settingsFor(window, input.ownerKey).allowExternal = true
        if (!this.agentGrants.has(key)) {
          this.agentGrants.set(key, {
            ownerKey: input.ownerKey, granted: input.agentDisabled !== true,
            workspaceId: input.ownerKey.startsWith('thread:') ? undefined : input.ownerKey
          })
        }
      }
      this.tabSessions.set(key,state)
      this.watchWindow(window)
    }
    const previous = state.activeTabId
    if (input.action === 'new') {
      const id = randomUUID()
      state.tabs.push({id,url:null,title:'New tab',loading:false,error:null,canGoBack:false,canGoForward:false})
      state.activeTabId = id
    } else if (input.action === 'navigate') {
      const meta = state.tabs.find(tab => tab.id === input.tabId && tab.id === state.activeTabId)
      if (!meta || typeof input.url !== 'string') throw new Error('Browser tab changed; select it before navigating')
      const nextUrl = checkedUrl(input.url,input.allowExternal === true)
      if (typeof input.allowExternal === 'boolean') this.settingsFor(window, input.ownerKey).allowExternal = input.allowExternal
      // Give replacement guests a fresh ID to isolate late failure events.
      if (source === 'panel' && input.fromDevServer === true && judgePreviewUrl(nextUrl).kind === 'loopback') {
        this.serverOrigins.set(meta, new URL(nextUrl).origin)
      } else this.serverOrigins.delete(meta)
      if (meta.error) {
        this.close(window,{ownerKey:input.ownerKey,tabId:meta.id})
        meta.id = randomUUID()
        state.activeTabId = meta.id
      }
      const destination = this.tabs.get(this.key(window,input.ownerKey,meta.id))
      if (destination) destination.requestedUrl = nextUrl
      meta.url = nextUrl
      meta.error = null
    } else if (input.action === 'select' || input.action === 'close') {
      const index = state.tabs.findIndex(tab => tab.id === input.tabId)
      if (index < 0) throw new Error('Browser tab is no longer open')
      if (input.action === 'select') state.activeTabId = state.tabs[index].id
      else {
        this.close(window,{ownerKey:input.ownerKey,tabId:state.tabs[index].id})
        state.tabs.splice(index,1)
        if (state.tabs.length === 0) state.tabs.push({id:randomUUID(),url:null,title:'New tab',loading:false,error:null,canGoBack:false,canGoForward:false})
        if (!state.tabs.some(tab => tab.id === state.activeTabId)) state.activeTabId = state.tabs[Math.min(index,state.tabs.length-1)].id
      }
    }
    if(previous!==state.activeTabId)this.resetNetwork(state)
    for (const tab of this.tabs.values()) {
      if (tab.window === window && tab.ownerKey === input.ownerKey && previous !== state.activeTabId) {
        ops.invalidate(tab.view.webContents)
        tab.backgroundActive = false
        tab.loginWatch?.enable(tab.agentAccess && tab.tabId === state.activeTabId)
      }
      if (tab.window === window && tab.ownerKey === input.ownerKey && tab.tabId !== state.activeTabId && tab.visible) {
        tab.visible = false
        tab.view.setVisible(false)
      }
    }
    const snapshot = this.snapshot(window,state)
    window.webContents.send(IPC_CHANNELS.browserPreview.onEvent,{ownerKey:input.ownerKey,tabId:state.activeTabId,type:'session',session:snapshot} satisfies BrowserPreviewEvent)
    return snapshot
  }
  private snapshot(window: BrowserWindow, state: BrowserPreviewSessionState): BrowserPreviewSessionState {
    const settings = this.ownerSettings.get(this.ownerKey(window, state.ownerKey))
    return {
      ...state,
      allowBackgroundFill: mayFill(this.tabs.get(this.key(window,state.ownerKey,state.activeTabId))?.view.webContents),
      ...(state.savedProfile ? { routineSites: this.profiles.get(state)?.sites.list() ?? [], savedOrigins: this.profiles.get(state)?.sites.saved() ?? [] } : {}),
      agentAccess: this.hasAgentAccess(window, state.ownerKey),
      ...(settings?.mode ? {mode:settings.mode} : {}),
      allowExternal: settings?.allowExternal ?? false,
      ...(settings?.autoVerify !== undefined ? { autoVerify: settings.autoVerify } : {}),
      ...(settings?.zoom !== undefined ? { zoom: settings.zoom } : {}),
      ...(settings?.deviceId !== undefined ? { deviceId: settings.deviceId, rotated: settings.rotated === true } : {}),
      tabs: state.tabs.map(meta => {
        const tab = this.tabs.get(this.key(window,state.ownerKey,meta.id))
        if (!tab || meta.error || tab.view.webContents.isDestroyed()) return {...meta}
        const guest = tab.view.webContents
        return {...meta,url:meta.url ?? guest.getURL(),title:guest.getTitle().slice(0,100) || meta.title,loading:guest.isLoading(),canGoBack:guestCanGoBack(guest),canGoForward:guestCanGoForward(guest)}
      })
    }
  }
  private emit(tab: BrowserTab, event: Omit<BrowserPreviewEvent,'ownerKey'|'tabId'>): void {
    if (!tab.window.isDestroyed()) tab.window.webContents.send(IPC_CHANNELS.browserPreview.onEvent, {ownerKey:tab.ownerKey,tabId:tab.tabId,...event})
  }
  emitToTab(window: BrowserWindow, ownerKey: string, tabId: string, event: Omit<BrowserPreviewEvent,'ownerKey'|'tabId'>): void {
    if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.browserPreview.onEvent, {ownerKey,tabId,...event})
  }
  async mount(window: BrowserWindow, input: BrowserPreviewMount): Promise<BrowserPreviewMountResult> {
    if (!input || typeof input.ownerKey !== 'string' || typeof input.workspaceId !== 'string' || typeof input.tabId !== 'string' || !/^[a-f\d-]{36}$/i.test(input.tabId)) throw new Error('Invalid browser mount')
    if (input.threadId && input.ownerKey !== `thread:${input.threadId}`) throw new Error('Browser Thread owner mismatch')
    if (!input.threadId && input.ownerKey !== input.workspaceId) throw new Error('Browser Code owner mismatch')
    const url = checkedUrl(input.url, input.allowExternal === true)
    const key = this.key(window, input.ownerKey, input.tabId)
    const state = this.tabSessions.get(this.ownerKey(window,input.ownerKey))
    const meta = state?.tabs.find(tab => tab.id === input.tabId)
    if (!meta || !state) throw new Error('Browser tab is no longer open')
    if (this.profiles.busy.has(input.ownerKey) || (state.savedProfile && this.profiles.get(state)?.workspaceId!==input.workspaceId))
      throw Error('Browser profile unavailable')
    // A late access or zoom update must never restart a crashed document.
    if (meta.error === 'renderer_gone') throw Error('Browser recovery requires an explicit navigation')
    const existing = this.tabs.get(key)
    const project = this.agentGrants.get(this.ownerKey(window,input.ownerKey))?.workspaceId
    if ((project && project !== input.workspaceId) || (existing && existing.workspaceId !== input.workspaceId)) throw Error('Browser workspace mismatch')
    // React mirrors browser navigation events into mount props. Only a new guest
    // or a navigation requested through session() may load a document.
    if (existing && meta.url !== url) return {lease:existing.lease}
    this.parked.cancel(key)
    const navigate = !existing || existing.requestedUrl === url
    meta.url = url
    const settings = this.settingsFor(window, input.ownerKey)
    settings.allowExternal = input.allowExternal === true
    let tab = this.tabs.get(key)
    if (!tab) {
      const view = new WebContentsView({webPreferences:{session:state.qaProfile ? previewSessionFor('qa:'+randomUUID()) : previewSessionFor(this.profiles.get(state)?.partitionOwner ?? input.ownerKey,this.profiles.get(state)?.workspaceId),preload:join(app.getAppPath(),'out','preload','design-guest.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,defaultEncoding:'UTF-8',...guestProbeWebPreferences()}})
      this.watchSessionNetwork(view.webContents.session)
      view.setBackgroundColor('#07080e')
      if (settings.zoom !== undefined && typeof view.webContents.setZoomFactor === 'function') view.webContents.setZoomFactor(settings.zoom / 100)
      tab = {window,view,ownerKey:input.ownerKey,workspaceId:input.workspaceId,threadId:input.threadId,tabId:input.tabId,allowExternal:input.allowExternal === true,agentAccess:false,autoVerify:settings.autoVerify ?? true,visible:false,lease:randomUUID()}
      this.tabs.set(key,tab)
      window.contentView.addChildView(view)
      view.setVisible(false)
      securePreviewGuest(view.webContents)
      trustPreviewGuest(view.webContents) // its design-guest preload may send the Design Mode channels, and only those
      const current = tab
      const isCurrent = (): boolean => meta.error !== 'renderer_gone' && this.tabs.get(key) === current && !view.webContents.isDestroyed()
      current.loginWatch = new LoginWatch(view.webContents, () => { if (isCurrent()) this.requireLogin(current) })
      let lastPopup=0
      if (typeof view.webContents.setWindowOpenHandler === 'function') onPreviewPopup(view.webContents, url=>{
        if(!isCurrent() || !isPresented(current) || state.activeTabId!==current.tabId || Date.now()-lastPopup<2000) return
        lastPopup=Date.now()
        this.emit(current,{type:'popup',url,at:lastPopup})
      })
      const guardPageMove = (event: { preventDefault(): void }, next: string, cause: PreviewNavigationCause): void => {
        try { checkedUrl(next, current.allowExternal) } catch { event.preventDefault(); return }
        if (current.backgroundActive && !current.visible && current.agentAccess) { event.preventDefault(); return }
        const prev = view.webContents.getURL()
        const sid = this.sessionId(current.ownerKey)
        if (!current.agentAccess || !previewGrants.navigationNeedsAsk({ previewSessionId: sid, from: prev, to: next })) return
        event.preventDefault()
        const requester = current.threadId ? requesterFor({ kind: 'thread', id: current.threadId }) : { kind: 'agent' as const, id: `workspace:${current.workspaceId}`, label: mainMessage('approvals.requester.preview', {}) }
        const generation = ops.signal(view.webContents)
        void previewGrants.checkNavigation({
          previewSessionId: sid, from: prev, to: next, cause,
          ask: async req => (await approvalCenter.ask(previewDraft({ requester, action: 'navigate', page: prev, text: req.url }), generation)).intent === 'allow'
        }).then(allowed => {
          if (allowed && !generation.aborted && isCurrent() && current.agentAccess && view.webContents.getURL() === prev)
            void view.webContents.loadURL(next).catch(() => {})
        })
      }
      view.webContents.on('will-navigate', (event, next) => guardPageMove(event, next, 'script'))
      view.webContents.on('will-redirect', (event, next) => guardPageMove(event, next, 'redirect'))
      view.webContents.on('did-redirect-navigation', (_event, next, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace || !isCurrent()) return
        const prev = meta.url ?? ''
        const sid = this.sessionId(current.ownerKey)
        if (current.agentAccess && previewGrants.navigationNeedsAsk({ previewSessionId: sid, from: prev, to: next })) view.webContents.stop()
      })

      const emitNavigation = (next: string): void => {
        if (!isCurrent()) return
        meta.url = next
        meta.canGoBack = guestCanGoBack(view.webContents)
        meta.canGoForward = guestCanGoForward(view.webContents)
        this.emit(current,{type:'navigation',url:next,canGoBack:meta.canGoBack,canGoForward:meta.canGoForward})
      }
      // A same-document navigation (a #hash, history.pushState) keeps the page that was ready: Chromium reports it as a
      // load (did-start-loading) but never a new dom-ready, so the window would think the page is still loading and
      // keep design mode off (#243 CI). Say it is ready again once that load stops.
      view.webContents.on('render-process-gone', () => {
        if (!isCurrent()) return
        current.visible = false
        current.backgroundActive = false
        current.view.setVisible(false)
        this.applyAgentAccess(window,current.ownerKey,false,false,current.workspaceId)
        markGuestLost(meta)
        // Publish access and failure together so a React remount cannot replay the URL.
        this.emit(current,{type:'session',session:this.snapshot(window,state)})
      })
      let inPage = false
      view.webContents.on('did-navigate', (_event,next) => {
        if (!isCurrent()) return
        inPage = false
        current.loginWatch?.navigation()
        ops.invalidate(view.webContents,true)
        if (this.serverOrigins.get(meta) !== URL.parse(next)?.origin) this.serverOrigins.delete(meta)
        if (meta.url && URL.parse(next)?.origin !== URL.parse(meta.url)?.origin) previewGrants.endSession(this.sessionId(current.ownerKey))
        emitNavigation(next)
        if (isCurrent()) {
          const sid = this.sessionId(current.ownerKey)
          const grant = previewGrants.list(sid).find(item => { try { return item.origin === new URL(next).origin } catch { return false } }) ?? null
          this.emit(current, { type: 'grant', grant })
        }
      })
      view.webContents.on('did-navigate-in-page', (_event, next, isMainFrame) => {
        // Publishing a child frame URL makes the renderer remount it as the whole tab.
        if (!isMainFrame || !isCurrent()) return
        inPage = true
        ops.invalidate(view.webContents)
        emitNavigation(next)
        if (!view.webContents.isLoading()) this.emit(current, { type: 'ready' })
      })
      // What the page writes to its console: stream all levels to the Browser's Console drawer even without an agent
      // CDP observer attached (avoiding duplicates when CDP `observe` is active), and still report errors as
      // `page-error` for the problem counter. Electron hands the level as a word in an event object; the listener
      // takes that one parameter, since declaring the old positional ones is deprecated.
      view.webContents.on('console-message', (event: unknown) => {
        if (!isCurrent()) return
        const details = readConsoleMessage(event)
        if (isInternalElectronConsoleMessage(details.sourceId, details.message)) return
        const text = redactSecrets(details.message).slice(0, 500)
        if (!text) return
        const level = details.level === 3 ? 'error' : details.level === 2 ? 'warning' : 'info'
        const row = { level, message: text, source: maskPreviewUrl(details.sourceId), line: details.lineNumber } as const
        const at = Date.now()
        const brokerState = view.webContents.debugger ? brokerForGuest(view.webContents).state() : null
        const cdpObserving = Boolean(brokerState?.attached && brokerState.users.includes('observe'))
        if (!cdpObserving) this.emit(current, { type: 'console', row, at })
        if (details.level === 3) this.emit(current, { type: 'page-error', row, at })
      })
      view.webContents.on('page-title-updated', (_event,title) => { if (!isCurrent()) return; meta.title = title.slice(0,100); this.emit(current,{type:'title',title:meta.title}) })
      view.webContents.on('did-start-loading', () => { if (!isCurrent()) return; meta.loading = true; meta.error = null; this.emit(current,{type:'loading',loading:true}) })
      view.webContents.on('did-stop-loading', () => { if (!isCurrent()) return; meta.loading = false; this.emit(current,{type:'loading',loading:false}); if (inPage) { inPage = false; this.emit(current,{type:'ready'}) } })
      view.webContents.on('did-fail-load', (_event, code, description, failedUrl, isMainFrame) => {
        if (!isCurrent() || code === -3 || code === -400) return
        const errorText = typeof description === 'string' ? description.trim() : ''
        this.emit(current, {
          type: 'network',
          row: { method: 'GET', url: maskPreviewUrl(failedUrl || meta.url || ''), status: null, type: isMainFrame ? 'document' : 'subFrame', ms: null, failed: 'error', ...(errorText ? { errorText } : {}) },
          at: Date.now()
        })
        if (isMainFrame) {
          meta.loading = false
          meta.error = description.slice(0, 200)
          this.emit(current, { type: 'failed', message: meta.error })
        }
      })
      view.webContents.on('dom-ready', () => {
        if (!isCurrent()) return
        this.emit(current,{type:'ready'})
        current.loginWatch?.documentReady(current.agentAccess && state.activeTabId === current.tabId)
      })
      if (view.webContents.debugger) {
        const broker = brokerForGuest(view.webContents)
        const emitBroker = (): void => { if (isCurrent()) { const s = broker.state(); this.emit(current,{type:'broker',attached:s.attached,devToolsOpen:s.devToolsOpen}) } }
        const offBroker = broker.onStateChange(emitBroker)
        view.webContents.on('devtools-opened', emitBroker)
        view.webContents.on('devtools-closed', emitBroker)
        view.webContents.once('destroyed', offBroker)
      }
      view.webContents.once('destroyed', () => { ops.invalidate(view.webContents,true); current.emulationLease?.release(); current.emulationLease = undefined; if (this.tabs.get(key) === current) { this.parked.cancel(key); this.tabs.delete(key) } })
    }
    tab.allowExternal = input.allowExternal === true
    tab.autoVerify = settings.autoVerify ?? tab.autoVerify
    const reuse = state.savedProfile && settings.mode !== 'assisted' && !state.paused && this.hasAgentAccess(window,input.ownerKey)
    this.applyAgentAccess(window,input.ownerKey,reuse || input.agentAccess === true,false,input.workspaceId)
    const lease = randomUUID()
    tab.lease = lease
    tab.requestedUrl = undefined
    if (navigate && (tab.view.webContents.getURL() !== url || meta.error)) {
      // The renderer needs its lease to close even a page that never finishes
      // loading. Readiness is reported separately by the navigation events.
      const target = tab
      const failed = (error: unknown): void => {
        if (this.tabs.get(key) !== target || target.lease !== lease || meta.error) return
        meta.loading = false
        meta.error = error instanceof Error ? error.message.slice(0,200) : 'The page could not be loaded.'
        this.emit(target,{type:'failed',message:meta.error})
      }
      try { void target.view.webContents.loadURL(url).catch(failed) } catch (error) { failed(error) }
    }
    return {lease}
  }
  bounds(window: BrowserWindow, input: BrowserPreviewBounds): void {
    const tab = this.find(window, input.ownerKey, input.tabId)
    const state = this.tabSessions.get(this.ownerKey(window, input.ownerKey))
    if (this.parked.has(this.key(window, input.ownerKey, input.tabId))) return
    if (state?.activeTabId !== tab.tabId || state.tabs.find(item => item.id === tab.tabId)?.error === 'renderer_gone') return
    if (input.sequence !== undefined) {
      if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) throw Error('Invalid preview bounds sequence')
      if (tab.sequence !== undefined && tab.sequence >= input.sequence) return
      tab.sequence = input.sequence
    }
    if (input.visible === false) {
      // A temporary approval sheet covers the page without switching workspaces.
      if (!!tab.backgroundActive !== !!input.backgroundActive) parkDocument(tab)
      tab.visible = false
      tab.backgroundActive = input.backgroundActive === true
      if (tab.view.webContents.isFocused?.()) window.webContents.focus?.()
      tab.view.setVisible(false)
      return
    }
    if (tab.backgroundActive) parkDocument(tab)
    tab.backgroundActive = false
    const { width: windowWidth, height: windowHeight } = window.getContentBounds()
    const rawZoom = typeof window.webContents?.getZoomFactor === 'function' ? window.webContents.getZoomFactor() : 1
    const zoomFactor = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1
    const { x, y, width, height } = input
    if (
      ![x, y, width, height].every(Number.isFinite) ||
      x < 0 || y < 0 || width < 0 || height < 0 ||
      x > MAX_BOUNDS_COORD || y > MAX_BOUNDS_COORD || width > MAX_BOUNDS_COORD || height > MAX_BOUNDS_COORD
    ) {
      throw new Error('Invalid browser bounds')
    }
    // `getBoundingClientRect()` in the renderer reports CSS pixels scaled by the window's UI zoom factor, while
    // `WebContentsView.setBounds` operates in DIP coordinates relative to `window.getContentBounds()`.
    // Clamp transient resize/DPI/zoom frames into the window content area rather than rejecting them.
    const safeWindowWidth = Math.max(0, Math.round(windowWidth))
    const safeWindowHeight = Math.max(0, Math.round(windowHeight))
    const dipX = Math.round(x * zoomFactor)
    const dipY = Math.round(y * zoomFactor)
    const dipWidth = Math.round(width * zoomFactor)
    const dipHeight = Math.round(height * zoomFactor)
    const clampedX = Math.min(dipX, safeWindowWidth)
    const clampedY = Math.min(dipY, safeWindowHeight)
    const clampedWidth = Math.min(dipWidth, Math.max(0, safeWindowWidth - clampedX))
    const clampedHeight = Math.min(dipHeight, Math.max(0, safeWindowHeight - clampedY))
    tab.visible = input.visible === true && clampedWidth >= 1 && clampedHeight >= 1
    if (tab.visible) {
      // An older IPC must not cover a newer guest from a different conversation.
      // Non-overlapping split views remain independent.
      const overlaps = (other: BrowserTab): boolean => {
        if (other.ownerKey === tab.ownerKey) return true
        const box = other.view.getBounds?.()
        return !!box && box.x < clampedX + clampedWidth && box.x + box.width > clampedX &&
          box.y < clampedY + clampedHeight && box.y + box.height > clampedY
      }
      const visible = [...this.tabs.values()].filter(other =>
        other !== tab && other.window === window && other.visible && overlaps(other))
      if (input.sequence !== undefined && visible.some(other => (other.sequence ?? 0) > input.sequence!)) {
        tab.visible = false
        tab.view.setVisible(false)
        return
      }
      for (const other of visible) {
        ops.invalidate(other.view.webContents)
        other.visible = false
        other.view.setVisible(false)
      }
      tab.view.setBounds({ x: clampedX, y: clampedY, width: clampedWidth, height: clampedHeight })
    }
    tab.view.setVisible(tab.visible)
  }
  tabsFor(window: BrowserWindow, ownerKey: string): Array<{id:string;active:boolean;url:string;title:string;loading:boolean}> {
    const state = this.tabSessions.get(this.ownerKey(window,ownerKey))
    if (!state) return []
    return this.snapshot(window,state).tabs.map(tab => ({id:tab.id,active:tab.id === state.activeTabId,url:tab.url ?? '',title:tab.title,loading:tab.loading}))
  }
  // Only a deliberate panel grant may re-enable access after revocation.
  setAccess(window: BrowserWindow, input: {observeBackground?:boolean;allowBackgroundFill?:boolean;mode?:'assisted'|'autonomous';paused?:boolean;ownerKey:string;tabId:string;agentAccess:boolean;allowExternal:boolean;grant?:boolean;autoVerify?:boolean}): {agentAccess:boolean} {
    if (!input || typeof input.ownerKey !== 'string' || typeof input.tabId !== 'string') throw new Error('Invalid browser access')
    const ownerSession = this.tabSessions.get(this.ownerKey(window, input.ownerKey))
    const tab = this.tabs.get(this.key(window,input.ownerKey,input.tabId))
    if (input.observeBackground !== undefined || input.allowBackgroundFill !== undefined) {
      if (!ownerSession || !tab) throw Error('Invalid background observation')
      setBackgroundPermission(tab,ownerSession,input,this.hasAgentAccess(window,input.ownerKey),this.isAssisted(window,input.ownerKey),isPresented(tab))
      this.emit(tab,{type:'session',session:this.snapshot(window,ownerSession)})
      return {agentAccess:true}
    }
    if (ownerSession && !input.agentAccess) delete ownerSession.observeBackground
    if (input.mode !== undefined && (!['assisted','autonomous'].includes(input.mode) || !input.agentAccess ||
        input.paused !== undefined || (!input.grant && (!this.hasAgentAccess(window,input.ownerKey) || ownerSession?.activeTabId!==input.tabId)))) throw Error('Invalid browser mode')
    if (input.paused !== undefined) {
      if (!ownerSession || !tab || typeof input.paused !== 'boolean' || ownerSession.activeTabId!==input.tabId ||
          !this.hasAgentAccess(window,input.ownerKey) || input.grant) throw Error('Invalid browser pause')
      if(input.paused)this.resetNetwork(ownerSession)
      ownerSession.paused = input.paused
      for (const candidate of this.tabs.values()) {
        if(candidate.window===window && candidate.ownerKey===input.ownerKey) ops.invalidate(candidate.view.webContents)
      }
      this.emit(tab,{type:'session',session:this.snapshot(window,ownerSession)})
      return {agentAccess:true}
    }
    if (!tab && input.grant !== true && !ownerSession) this.find(window,input.ownerKey,input.tabId)
    const settings = this.settingsFor(window, input.ownerKey)
    if (input.mode && input.mode !== settings.mode) {
      settings.mode = input.mode
      previewGrants.endSession(this.sessionId(input.ownerKey))
      for (const candidate of this.tabs.values()) {
        if (candidate.window === window && candidate.ownerKey === input.ownerKey) ops.invalidate(candidate.view.webContents)
      }
    }
    settings.allowExternal = input.allowExternal === true
    if (typeof input.autoVerify === 'boolean') settings.autoVerify = input.autoVerify
    for (const candidate of this.tabs.values()) {
      if (candidate.window === window && candidate.ownerKey === input.ownerKey) {
        if(candidate.allowExternal!==settings.allowExternal) ops.invalidate(candidate.view.webContents)
        candidate.allowExternal = settings.allowExternal
        if (typeof input.autoVerify === 'boolean') candidate.autoVerify = input.autoVerify
      }
    }
    if (tab) tab.allowExternal = settings.allowExternal
    if (tab && typeof input.autoVerify === 'boolean') tab.autoVerify = input.autoVerify
    return {agentAccess:this.applyAgentAccess(window,input.ownerKey,input.agentAccess === true,input.grant === true,tab?.workspaceId)}
  }
  /** Load state only. Do not reveal page contents or the destination of a redirect. */
  loadState(ownerKey: string, url: string): 'loaded' | 'failed' | 'loading' | null {
    let found: 'failed' | 'loading' | null = null
    for (const [key,state] of this.tabSessions) {
      if (state.ownerKey !== ownerKey) continue
      if (this.ownerSettings.get(key)?.allowExternal === false && judgePreviewUrl(url).kind !== 'loopback') {
        found ??= 'failed'
        continue
      }
      const meta = state.tabs.find(tab => tab.id === state.activeTabId)
      if (meta?.url !== url) continue
      if (meta.error) { found ??= 'failed'; continue }
      const guest = this.tabs.get(`${key}:${meta.id}`)?.view.webContents
      // The tab takes the URL before its guest does: until the guest is on it and idle, it is still loading.
      if (guest && !guest.isDestroyed() && !guest.isLoading() && guest.getURL() === url) return 'loaded'
      found = 'loading'
    }
    return found
  }
  /** Whether main lets agents drive this owner's preview in this window (T43). */
  allowsBackground(window: BrowserWindow, ownerKey:string): boolean {
    return this.tabSessions.get(this.ownerKey(window,ownerKey))?.observeBackground === true && this.hasAgentAccess(window,ownerKey)
  }
  profileSlot(window: BrowserWindow, ownerKey: string) { return this.tabSessions.get(this.ownerKey(window,ownerKey))?.profileSlot }
  isPaused(window: BrowserWindow,ownerKey:string):boolean { return this.tabSessions.get(this.ownerKey(window,ownerKey))?.paused === true }
  isAssisted(window: BrowserWindow, ownerKey: string): boolean {
    return this.ownerSettings.get(this.ownerKey(window,ownerKey))?.mode === 'assisted'
  }
  hasAgentAccess(window: BrowserWindow, ownerKey: string): boolean { return this.agentGrants.get(this.ownerKey(window,ownerKey))?.granted === true }
  /**
   * Main takes agent access away (an approval that blocks the window, a policy): it holds until the person grants it
   * again. It clears the grants of owners with no open tab too, so reopening the panel does not bring access back; a
   * grant whose workspace is not known yet (no tab ever mounted) is cleared by any workspace revoke, failing closed.
   */
  revokeAgentAccess(match: {workspaceId?: string; ownerKey?: string} = {}): number {
    let revoked = 0
    for (const grant of this.agentGrants.values()) {
      if (match.ownerKey !== undefined && grant.ownerKey !== match.ownerKey) continue
      if (match.workspaceId !== undefined && grant.workspaceId !== undefined && grant.workspaceId !== match.workspaceId) continue
      if (grant.granted) {
        for (const state of this.tabSessions.values()) if (state.ownerKey === grant.ownerKey) delete state.observeBackground
        grant.granted = false; revoked += 1; previewGrants.endSession(this.sessionId(grant.ownerKey)) }
    }
    for (const tab of this.tabs.values()) {
      if (!tab.agentAccess || this.hasAgentAccess(tab.window,tab.ownerKey)) continue
      ops.invalidate(tab.view.webContents)
      tab.agentAccess = false
      tab.loginWatch?.enable(false)
      this.emit(tab,{type:'access',agentAccess:false})
    }
    return revoked
  }
  private applyAgentAccess(window: BrowserWindow, ownerKey: string, requested: boolean, grant: boolean, workspaceId?: string): boolean {
    const key = this.ownerKey(window,ownerKey)
    const known = this.agentGrants.get(key)
    const next = requested && (grant || known?.granted === true)
    const resolvedWorkspaceId = workspaceId ?? known?.workspaceId ?? (ownerKey.startsWith('thread:') ? undefined : ownerKey)
    this.agentGrants.set(key,{granted:next,ownerKey,workspaceId:resolvedWorkspaceId})
    for (const tab of this.tabs.values()) if (tab.window === window && tab.ownerKey === ownerKey) {
      const granted = next && (!this.parked.has(this.key(window, ownerKey, tab.tabId)) || (tab.agentAccess && tab.backgroundActive === true))
      if (!granted) ops.invalidate(tab.view.webContents)
      if (tab.agentAccess !== granted) tab.loginWatch?.enable(granted && this.tabSessions.get(key)?.activeTabId === tab.tabId)
      tab.agentAccess = granted
    }
    if (!next) {
      const session = this.tabSessions.get(key)
      this.resetNetwork(session)
      if(session) {session.paused=false; delete session.observeBackground}
      previewGrants.endSession(this.sessionId(ownerKey))
    }
    return next
  }
  revokeGrant(window: BrowserWindow, input: {ownerKey:string;tabId:string}): void {
    if (!input || typeof input.ownerKey !== 'string' || typeof input.tabId !== 'string') throw new Error('Invalid browser grant revoke')
    for(const tab of this.tabs.values()) if(tab.window===window && tab.ownerKey===input.ownerKey) ops.invalidate(tab.view.webContents)
    previewGrants.revoke(this.sessionId(input.ownerKey))
    this.emitToTab(window, input.ownerKey, input.tabId, { type: 'grant', grant: null })
  }
  async setDevice(window: BrowserWindow, input: {ownerKey:string;tabId:string;deviceId:string|null;rotated:boolean}): Promise<void> {
    if (!input || typeof input.ownerKey !== 'string' || typeof input.tabId !== 'string' || (input.deviceId !== null && typeof input.deviceId !== 'string') || typeof input.rotated !== 'boolean') {
      throw new Error('Invalid browser device emulation')
    }
    const preset = PREVIEW_DEVICES.find(item => item.id === (input.deviceId ?? 'desktop'))
    if (!preset) throw new Error('Unknown preview device')
    const ownerSession = this.tabSessions.get(this.ownerKey(window, input.ownerKey))
    const tab = this.tabs.get(this.key(window, input.ownerKey, input.tabId))
    if (!tab && !ownerSession) this.find(window, input.ownerKey, input.tabId)
    const settings = this.settingsFor(window, input.ownerKey)
    settings.deviceId = input.deviceId
    settings.rotated = input.deviceId === null ? false : input.rotated
    if (!tab || tab.view.webContents.isDestroyed()) return
    const guest = tab.view.webContents
    tab.defaultUserAgent ??= guest.getUserAgent()
    const emulation = emulationFor(preset, input.rotated)
    if (!emulation) {
      guest.disableDeviceEmulation()
      guest.setUserAgent(tab.defaultUserAgent)
      if (tab.emulationLease && guest.debugger) {
        await brokerForGuest(guest).sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {})
        tab.emulationLease.release()
        tab.emulationLease = undefined
      }
      return
    }
    guest.enableDeviceEmulation(emulation.deviceEmulation)
    guest.setUserAgent(emulation.userAgent)
    if (guest.debugger) {
      const broker = brokerForGuest(guest)
      tab.emulationLease ??= broker.acquire('emulation')
      await broker.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: emulation.touch, maxTouchPoints: emulation.touch ? 5 : 0 }).catch(() => {})
    }
  }
  designMode(window: BrowserWindow, input: {ownerKey:string;tabId:string;enabled:boolean;keep?:boolean}): void {
    const tab = this.find(window,input.ownerKey,input.tabId)
    tab.view.webContents.send(DESIGN_MODE_CHANNELS.setEnabled,input.enabled === true,input.enabled === true && input.keep === true)
  }
  setZoom(window: BrowserWindow, input: {ownerKey:string;tabId:string;zoom:number}): void {
    if (!Number.isFinite(input.zoom) || input.zoom < 50 || input.zoom > 150) throw new Error('Invalid browser zoom')
    const ownerSession = this.tabSessions.get(this.ownerKey(window, input.ownerKey))
    const tab = this.tabs.get(this.key(window, input.ownerKey, input.tabId))
    if (!tab && !ownerSession) this.find(window, input.ownerKey, input.tabId)
    this.settingsFor(window, input.ownerKey).zoom = input.zoom
    if (tab && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(input.zoom / 100)
  }
  async reload(window: BrowserWindow, input: {ownerKey:string;tabId:string}): Promise<void> {
    this.find(window,input.ownerKey,input.tabId).view.webContents.reload()
  }
  back(window: BrowserWindow, input: {ownerKey:string;tabId:string}): void {
    const guest = this.find(window,input.ownerKey,input.tabId).view.webContents
    if (guestCanGoBack(guest)) guestGoBack(guest)
  }
  forward(window: BrowserWindow, input: {ownerKey:string;tabId:string}): void {
    const guest = this.find(window,input.ownerKey,input.tabId).view.webContents
    if (guestCanGoForward(guest)) guestGoForward(guest)
  }
  private readonly capturing = new WeakSet<BrowserTab>()
  private async captureVisible(tab: BrowserTab, rect?: Electron.Rectangle) {
    if (!isPresented(tab) || this.capturing.has(tab)) throw Error('Preview unavailable or busy')
    const guest = tab.view.webContents
    const generation = ops.signal(guest)
    const url = guest.getURL()
    this.capturing.add(tab)
    try {
      const image = await guest.capturePage(rect)
      if (generation.aborted || !isPresented(tab) || guest.isDestroyed() || guest.getURL() !== url ||
          this.tabs.get(this.key(tab.window,tab.ownerKey,tab.tabId)) !== tab) {
        throw Error('Preview changed during capture')
      }
      return image
    } finally {
      this.capturing.delete(tab)
    }
  }
  async captureElement(window: BrowserWindow, input: {ownerKey:string;tabId:string;rect:{x:number;y:number;width:number;height:number}}): Promise<string | null> {
    const tab = this.find(window,input.ownerKey,input.tabId)
    const {x,y,width,height} = input.rect
    if (![x,y,width,height].every(Number.isFinite) || width < 1 || height < 1 || width * height > 4_000_000) throw new Error('Invalid element capture bounds')
    return (await this.captureVisible(tab,{x:Math.max(0,Math.round(x)),y:Math.max(0,Math.round(y)),width:Math.round(width),height:Math.round(height)})).toDataURL()
  }
  /** The element's capture for the confirmation sheet, also saved to the app's capture folder: an agent in a terminal is given the path. */
  async captureElementFile(window: BrowserWindow, input: {ownerKey:string;tabId:string;rect:{x:number;y:number;width:number;height:number}}): Promise<{dataUrl:string;path:string|null} | null> {
    const tab = this.find(window,input.ownerKey,input.tabId)
    const {x,y,width,height} = input.rect
    if (![x,y,width,height].every(Number.isFinite) || width < 1 || height < 1 || width * height > 4_000_000) throw new Error('Invalid element capture bounds')
    const image = await this.captureVisible(tab,{x:Math.max(0,Math.round(x)),y:Math.max(0,Math.round(y)),width:Math.round(width),height:Math.round(height)})
    if (image.isEmpty()) return null
    const owner = tab.threadId ?? tab.workspaceId
    const saved = await savePreviewCapture(join(app.getPath('userData'),'web-preview-captures'), owner, `element-${Date.now().toString(36)}-${randomUUID().slice(0,8)}.png`, image.toPNG()).catch(() => null)
    return {dataUrl:image.toDataURL(),path:saved?.path ?? null}
  }
  async captureClipboard(window: BrowserWindow, input: {ownerKey:string;tabId:string}): Promise<void> {
    const tab = this.find(window,input.ownerKey,input.tabId)
    if (!isPresented(tab)) throw new Error('Open a visible browser tab before capturing it')
    const image = await this.captureVisible(tab)
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })])
  }
  /** Captures the active visible preview page via WebContentsView.capturePage() and persists it as a PNG + JSON session artifact. */
  async captureSessionArtifact(window: BrowserWindow, input: {ownerKey:string;tabId:string}): Promise<BrowserPreviewSessionArtifact> {
    const tab = this.find(window, input.ownerKey, input.tabId)
    if (!isPresented(tab)) throw new Error('Open a visible browser tab before capturing it')
    const image = await this.captureVisible(tab)
    if (image.isEmpty()) throw new Error('Preview capture returned an empty image')
    const png = image.toPNG()
    const bounds = typeof tab.view.getBounds === 'function' ? tab.view.getBounds() : null
    const imageSize = typeof image.getSize === 'function' ? image.getSize() : null
    const viewport = bounds && bounds.width > 0 && bounds.height > 0
      ? { width: bounds.width, height: bounds.height }
      : { width: imageSize?.width ?? 0, height: imageSize?.height ?? 0 }
    const id = `artifact-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    const sessionId = this.sessionId(tab.ownerKey)
    const capturedAt = Date.now()
    const fileName = `${id}.png`
    const url = tab.view.webContents.getURL()
    const title = tab.view.webContents.getTitle().slice(0, 200)
    const owner = tab.threadId ?? tab.workspaceId
    const metadata = {
      id,
      sessionId,
      ownerKey: tab.ownerKey,
      workspaceId: tab.workspaceId,
      ...(tab.threadId ? { threadId: tab.threadId } : {}),
      fileName,
      url,
      title,
      viewport,
      capturedAt,
      bytes: png.length
    }
    const saved = await savePreviewSessionArtifact(join(app.getPath('userData'), 'web-preview-captures'), owner, id, png, metadata)
    return { ...metadata, path: saved.path, metadataPath: saved.metadataPath }
  }
  close(window: BrowserWindow, input: {ownerKey:string;tabId:string;lease?:string}): void {
    const key = this.key(window,input.ownerKey,input.tabId)
    const tab = this.tabs.get(key)
    if (!tab) return
    if (input.lease && input.lease !== tab.lease) return
    const owner=this.tabSessions.get(this.ownerKey(window,input.ownerKey))
    const observe = owner?.activeTabId === tab.tabId && !owner.paused && this.allowsBackground(window, input.ownerKey)
    if (this.parked.release(key, tab, input.lease, observe)) return
    this.tabs.delete(key)
    if (![...this.tabs.values()].some(other => other.ownerKey === tab.ownerKey)) previewGrants.endSession(this.sessionId(tab.ownerKey))
    try { if (owner?.activeTabId === tab.tabId) this.resetNetwork(owner) }
    finally { disposeGuest(tab, window.isDestroyed()) }
  }
  /** No page data is returned when the requesting execution lacks an actionable target. */
  automationAvailability(workspaceId: string, owner: ExecutionOwner): 'closed' | 'access_required' | 'paused' | 'covered' | 'ambiguous' | 'background' | 'loading' | 'ready' {
    const active = this.activeFor(workspaceId, owner)
    if (active) {
      if (!active.visible && !this.allowsBackground(active.window, active.ownerKey)) return 'background'
      const url = active.guest.getURL()
      return !url || url === 'about:blank' ? 'loading' : active.visible ? 'ready' : 'background'
    }
    const threadId = owner.kind === 'thread' ? owner.id : undefined
    const key = threadId ? `thread:${threadId}` : workspaceId
    const candidates = [...this.tabs.values()].filter(tab =>
      tab.workspaceId === workspaceId && tab.ownerKey === key && tab.threadId === threadId &&
      this.tabSessions.get(this.ownerKey(tab.window, key))?.activeTabId === tab.tabId &&
      !tab.view.webContents.isDestroyed()
    )
    if (candidates.length === 0) return 'closed'
    if (candidates.length > 1) return 'ambiguous'
    const [tab] = candidates
    if (!tab.agentAccess) return 'access_required'
    return this.isPaused(tab.window, key) ? 'paused' : 'covered'
  }
  /** The owner's tabs the agent may use: one owner, workspace and thread, access on, not destroyed (the one access rule). */
  private agentTabs(workspaceId: string, owner?: ExecutionOwner): { ownerKey: string; tabs: BrowserTab[] } {
    const ownerKey = owner?.kind === 'thread' ? `thread:${owner.id}` : workspaceId
    return { ownerKey, tabs: [...this.tabs.values()].filter(tab => tab.ownerKey === ownerKey && tab.workspaceId === workspaceId && tab.threadId === (owner?.kind === 'thread' ? owner.id : undefined) && tab.agentAccess && !this.tabSessions.get(this.ownerKey(tab.window,tab.ownerKey))?.paused && !tab.view.webContents.isDestroyed()) }
  }
  coveredWithAccess(workspaceId: string, owner?: ExecutionOwner): boolean {
    // Only the owner's active tab: a background tab is never visible and is not "covered" (#243 security review L2).
    return this.agentTabs(workspaceId, owner).tabs.some(tab => !tab.visible && this.tabSessions.get(this.ownerKey(tab.window, tab.ownerKey))?.activeTabId === tab.tabId)
  }
  activeFor(workspaceId: string, owner?: ExecutionOwner): {visible:boolean;guest:WebContents;window:BrowserWindow;external:boolean;tabId:string;sessionId:string;ownerKey:string} | null {
    const { ownerKey, tabs } = this.agentTabs(workspaceId, owner)
    const visibleMatches = tabs.filter(isPresented)
    if (visibleMatches.length === 1) {
      const tab = visibleMatches[0]
      return {visible:tab.visible,guest:tab.view.webContents,window:tab.window,external:tab.allowExternal,tabId:tab.tabId,sessionId:this.sessionId(ownerKey),ownerKey}
    }
    if (visibleMatches.length > 1) return null
    // Only opted-in active tabs, never arbitrary covered documents.
    const backgroundMatches = tabs.filter(
      tab => (tab.backgroundActive === true || tab.visible) && !tab.window.isDestroyed?.() && this.tabSessions.get(this.ownerKey(tab.window, tab.ownerKey))?.activeTabId === tab.tabId
    )
    if (backgroundMatches.length !== 1) return null
    const tab = backgroundMatches[0]
    return {visible:false,guest:tab.view.webContents,window:tab.window,external:tab.allowExternal,tabId:tab.tabId,sessionId:this.sessionId(ownerKey),ownerKey}
  }

  /**
   * What a conversation's agent is told with a message while it can see the conversation's preview and Auto-verify is
   * on: the page's address and how to check a change. Null when there is no such page: no access, Auto-verify off, the
   * Browser closed or covered, or a page that is not on this machine.
   */
  autoVerifyNote(threadId: string): string | null {
    const ownerKey = `thread:${threadId}`
    const tab = [...this.tabs.values()].find(item => item.ownerKey === ownerKey && item.threadId === threadId && item.agentAccess && !this.isPaused(item.window, ownerKey) && item.autoVerify && isPresented(item) && !item.view.webContents.isDestroyed() && this.hasAgentAccess(item.window, ownerKey))
    if (!tab) return null
    try { return previewVerifyNote(checkedUrl(tab.view.webContents.getURL(), false)) } catch { return null }
  }
  handleDesignMessage(sender: WebContents, type: 'grab'|'cancel', payload?: DesignGrabPayload): void {
    const tab = [...this.tabs.values()].find(item => item.view.webContents === sender)
    if (!tab || !isPresented(tab)) return
    if (type !== 'grab' || !payload) { this.emit(tab,{type:'cancel'}); return }
    // Where the element is written is asked in the page's own world (the guest preload cannot see what the frameworks
    // hang on elements). The page is not trusted: only bounded strings and numbers come back, and the window keeps a
    // file only when it exists in the project. A page that does not answer in time sends the grab without it.
    const point = payload.point
    const { probe: _fromGuest, ...grab } = payload
    void _fromGuest
    const asked = point && Number.isFinite(point.x) && Number.isFinite(point.y)
      ? Promise.race([sender.executeJavaScript(designSourceProbeScript(point.x, point.y)).then(sanitizeDesignProbe, () => null), new Promise<null>(resolve => setTimeout(() => resolve(null), DESIGN_PROBE_TIMEOUT_MS))])
      : Promise.resolve(null)
    void asked.then(probe => { if (this.tabs.get(this.key(tab.window, tab.ownerKey, tab.tabId)) === tab && isPresented(tab)) this.emit(tab,{type:'grab',payload:{...grab,probe}}) })
  }
}

/** How long the page has to say where an element is written before the grab goes without it. */
const DESIGN_PROBE_TIMEOUT_MS = 800

export const browserPreviewService = new BrowserPreviewService()
setPreviewDownloadObserver((webContentsId, record) => {
  browserPreviewService.recordDownload(webContentsId, record)
})
// The conversation asks this once the Browser has been used; before that there is no page to check.
setPreviewNoteSource(threadId => browserPreviewService.autoVerifyNote(threadId))
