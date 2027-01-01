import type { DesignGrabPayload } from './design-mode'

export interface BrowserPreviewMount {
  ownerKey: string
  workspaceId: string
  threadId?: string
  tabId: string
  url: string
  allowExternal: boolean
  agentAccess: boolean
}

export interface BrowserPreviewMountResult { lease: string }

export interface BrowserPreviewBounds {
  sequence?: number
  ownerKey: string
  tabId: string
  x: number
  y: number
  width: number
  height: number
  visible: boolean
  /** True when the preview is hidden only because the user switched to another workspace/view in parallel (not covered by a modal or closed). */
  backgroundActive?: boolean
}

export interface BrowserPreviewTabState {
  id: string
  url: string | null
  title: string
  loading: boolean
  error: string | null
  canGoBack: boolean
  canGoForward: boolean
}

export interface BrowserPreviewSessionState {
  ownerKey: string
  qaProfile?: boolean
  networkMode?: 'offline'|'slow'
  savedProfile?: boolean
  profileSlot?: BrowserProfileSlot
  routineSites?: { origin: string; expiresAt: number }[]
  savedOrigins?: string[]
  observeBackground?: boolean
  /** Separate, local-only permission for a bound text input. Absent means disabled. */
  allowBackgroundFill?: boolean
  mode?: 'assisted' | 'autonomous'
  paused?: boolean
  sessionId: string
  activeTabId: string
  tabs: BrowserPreviewTabState[]
  /** Authoritative main-process agent access grant for this owner (T43). */
  agentAccess?: boolean
  /** Per-owner External preview opt-in remembered while the window stays open. */
  allowExternal?: boolean
  /** Per-owner Auto-verify preference when explicitly configured. */
  autoVerify?: boolean
  /** Per-owner zoom percentage (50–150). */
  zoom?: number
  /** Per-owner emulated device preset id, or null for desktop. */
  deviceId?: string | null
  /** Per-owner device rotation state. */
  rotated?: boolean
}

export interface BrowserPreviewGrant {
  previewSessionId: string
  origin: string
  scope: 'session' | 'action'
  grantedAt: number
}

export interface BrowserPreviewAgentAction {
  id: string
  kind: 'click' | 'hover' | 'fill' | 'navigate' | 'scroll' | 'pressKey' | 'uploadFile'
  label: string
  value?: string
  at: number
}

export interface BrowserPreviewConsoleRow {
  level: 'error' | 'warning' | 'info'
  message: string
  source: string
  line: number
}

export interface BrowserPreviewNetworkRow {
  method: string
  url: string
  status: number | null
  type: string
  ms: number | null
  failed?: 'canceled' | 'error'
  errorText?: string
}

export interface BrowserPreviewDownload {
  id: string
  filename: string
  savePath: string
  url: string
  mimeType: string
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startedAt: number
  completedAt: number | null
}

export interface BrowserPreviewEvent {
  ownerKey: string
  tabId: string
  /** `page-error`: an error the page wrote to its console (a failed request is one), heard without an agent attached; `row` is a console row. */
  type: 'popup' | 'login' | 'ready' | 'navigation' | 'loading' | 'title' | 'failed' | 'grab' | 'cancel' | 'session' | 'access' | 'grant' | 'automation' | 'agent-action' | 'console' | 'network' | 'broker' | 'page-error' | 'download'
  session?: BrowserPreviewSessionState
  url?: string
  title?: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  message?: string
  payload?: DesignGrabPayload
  screenshot?: string | null
  /** `access`: main turned agent access off (T43); the window shows it and asks the person again to turn it on. */
  agentAccess?: boolean
  grant?: BrowserPreviewGrant | null
  automation?: {action:'mediaState'|'mediaPlay'|'mediaPause'|'mediaSeek'|'locate'|'waitFor'|'selectOption'|'scrollElement'|'drag'|'focus'|'doubleClick'|'typeText'|'check'|'uncheck'|'diagnostics';approvalMs?:number;executionMs?:number;state:'waiting'|'running'|'verified'|'interrupted';elapsedMs:number}
  phase?: 'before' | 'after'
  action?: BrowserPreviewAgentAction
  result?: 'ok' | 'denied' | 'failed'
  row?: BrowserPreviewConsoleRow | BrowserPreviewNetworkRow
  download?: BrowserPreviewDownload
  at?: number
  attached?: boolean
  devToolsOpen?: boolean
}

export interface BrowserPreviewSessionArtifact {
  id: string
  sessionId: string
  ownerKey: string
  workspaceId: string
  threadId?: string
  fileName: string
  path: string
  metadataPath: string
  url: string
  title: string
  viewport: { width: number; height: number }
  capturedAt: number
  bytes: number
}

export interface BrowserPreviewApi {
  /** Read existing pages without opening a session or changing agent access. */
  listTabs(input: { ownerKey: string }): Promise<Array<{ id: string; url: string }>>
  session(input: SavedSiteInput | {ownerKey:string;action:'routineSite';tabId:string;origin:string;enabled:boolean} | {ownerKey:string;action:'network';tabId:string;mode:'normal'|'offline'|'slow'} | {ownerKey:string;action:'profile';tabId:string;workspaceId:string;choice:'saved'|'temporary'|'clear'|'qa';slot?:BrowserProfileSlot} | {ownerKey:string;action:'open'|'new'|'select'|'close'|'navigate';agentDisabled?:boolean;tabId?:string;url?:string;fromDevServer?:boolean;allowExternal?:boolean}): Promise<BrowserPreviewSessionState>
  mount(input: BrowserPreviewMount): Promise<BrowserPreviewMountResult>
  bounds(input: BrowserPreviewBounds): Promise<void>
  /** `grant` only when the person confirms access (T43): without it, main can keep or lower agent access but never raise it. */
  /** `autoVerify`: with access on, the agent is told with each message to check this page after it edits; false turns that off. */
  setAccess(input: {observeBackground?:boolean;allowBackgroundFill?:boolean;mode?:'assisted'|'autonomous';paused?:boolean;ownerKey:string;tabId:string;agentAccess:boolean;allowExternal:boolean;grant?:boolean;autoVerify?:boolean}): Promise<{agentAccess:boolean}>
  /** `keep`: the picker stays on after each pick, for several elements in a row. */
  designMode(input: {ownerKey:string;tabId:string;enabled:boolean;keep?:boolean}): Promise<void>
  setZoom(input: {ownerKey:string;tabId:string;zoom:number}): Promise<void>
  reload(input: {ownerKey:string;tabId:string}): Promise<void>
  back(input: {ownerKey:string;tabId:string}): Promise<void>
  forward(input: {ownerKey:string;tabId:string}): Promise<void>
  captureElement(input: {ownerKey:string;tabId:string;rect:{x:number;y:number;width:number;height:number}}): Promise<string | null>
  /** The same capture, also saved under the app's private capture folder so an agent can be given its path. `path` is null when it could not be saved. */
  captureElementFile(input: {ownerKey:string;tabId:string;rect:{x:number;y:number;width:number;height:number}}): Promise<{dataUrl:string;path:string|null} | null>
  captureClipboard(input: {ownerKey:string;tabId:string}): Promise<void>
  /** Captures the active visible preview page as a persisted PNG + JSON metadata session artifact. */
  captureSessionArtifact(input: {ownerKey:string;tabId:string}): Promise<BrowserPreviewSessionArtifact>
  close(input: {ownerKey:string;tabId:string;lease?:string}): Promise<void>
  revokeGrant(input: { ownerKey: string; tabId: string }): Promise<void>
  setDevice(input: { ownerKey: string; tabId: string; deviceId: string | null; rotated: boolean }): Promise<void>
  onEvent(listener: (event: BrowserPreviewEvent) => void): () => void
}
export interface SavedSiteInput {
  ownerKey: string
  action: 'savedSite'
  tabId: string
  origin: string
  operation: 'save' | 'forget' | 'reopen'
}

export type BrowserProfileSlot = 'default' | 'admin' | 'reseller' | 'customer'
