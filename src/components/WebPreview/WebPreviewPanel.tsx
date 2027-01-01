import { DockPanelHeader } from '../../ui/DockPanel'
import { PreviewAddress } from './PreviewAddress'
import { RoutineSiteOptions } from './RoutineSiteOptions'
import { SavedSites } from './SavedSites'
import { useBrowserActivity } from '../../store/browser-activity.store'
import { AlertCircle, ArrowLeft, ArrowRight, Camera, ExternalLink, ImagePlus, MousePointerClick, Minus, MonitorPlay, MoreHorizontal, Plus, RotateCw, X } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactElement } from 'react'
import { ConfirmDialog, ToolPanel, Button, IconButton, Menu, EmptyState, ErrorState, Spinner, type MenuEntry, type MenuRadioOption } from '../../ui'
import { formatDesignGrab, formatDesignGrabs, previewElementLabel, type DesignGrabContext, type PreviewElementRef } from '../../../shared/types/design-mode'
import type { DesignGrabSource } from '../../../shared/design-source'
import type { BrowserProfileSlot, BrowserPreviewEvent, BrowserPreviewSessionState } from '../../../shared/types/browser-preview'
import type { Workspace } from '../../../shared/types/workspace'
import { usePreviewPaste } from './usePreviewPaste'
import { openExternalLink } from '../../lib/externalLinks'
import { useUIStore } from '../../store/ui.store'
import { useEditorStore } from '../../store/editor.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { DesignGrabSheet, type DesignGrabItem } from './DesignGrabSheet'
import { NO_TAB, reconcileTabs, updatePreviewTab, type PreviewTab } from './previewTabs'
import { locateDesignSource } from './designSource'
import { buildDevServerMenuItems, DevServerMenu, useDevServers } from './DevServerMenu'
import { agentOptOut, rememberAgentChoice, readKeptSettings, writeKeptSettings, type PreviewDeviceChoice, type PreviewOwnerSettings } from './previewOwnerSettings'
export { resetKeptPreviewSettings, type PreviewDeviceChoice, type PreviewOwnerSettings } from './previewOwnerSettings'
import { useSessionRevision } from './useSessionRevision'
import type { DevServerConfig } from '../../../shared/dev-server'
import { addPreviewProblem, formatPreviewProblems, NO_PREVIEW_PROBLEMS, previewProblemCount, type PreviewProblems } from '../../../shared/preview-problems'
import { NativePreviewHost } from './NativePreviewHost'
import { AgentBrowserChrome } from './AgentBrowserChrome'
import { PreviewEmptyState } from './PreviewEmptyState'
import { PREVIEW_DEVICES } from '../../../shared/preview-devices'
import { DeviceMenu, fitDeviceFrame } from './DeviceMenu'
import { PreviewApprovalInline } from './PreviewApprovalInline'
import { humanizeError } from '../../utils/humanizeError'
import { useTranslation } from 'react-i18next'
import { useKeybindings } from '../../keyboard/keybindings'
import { i18n } from '../../i18n'
const tc = i18n.getFixedT(null, 'code')
interface WebPreviewPanelProps {
  workspace: Workspace
  threadId?: string
  threadAgent?: string
  /** No longer used: the panel starts the project's dev server itself, as a background job. Kept so callers need no change. */
  onRunCommand?: (command: string) => void
  onClose: () => void
  embedded?: boolean
  /** The conversation's draft, in OxeChat. Picked elements travel as structured removable chips. */
  onSendToAgent?: (prompt: string, extra?: { images?: PreviewAttachment[]; elements?: PreviewElementRef[] }) => void | Promise<void>
  /** Shows a file of the project (where a picked element is written). Without it the Files panel of OxeCode opens. */
  onOpenFile?: (relativePath: string, line?: number) => void
}

/** A capture handed to the conversation with a Design Mode selection. */
export interface PreviewAttachment { name: string; dataUrl: string }

const NO_CONTEXT: DesignGrabContext = { source: null, candidates: [], components: [], screenshotPath: null }
/** What was picked in each Browser, kept while the app runs: in a conversation the tool area shows one tool at a time, and opening the source in Files must not lose the selection. */
const keptGrabs = new Map<string, DesignGrabItem[]>()
const NO_GRABS: DesignGrabItem[] = []
export function WebPreviewPanel({ embedded = false, onClose, onOpenFile, onSendToAgent, workspace, threadId, threadAgent }: WebPreviewPanelProps): ReactElement {
  const agentName = (threadId ? threadAgent : workspace.panes?.find(pane => pane.agentName)?.agentName)
    ?? tc('agentBrowser.defaultAgent')
  const { t, i18n: activeI18n } = useTranslation('code')
  useEffect(() => { void window.oxe?.featureUsage?.record?.('agentBrowser') }, [])
  const previewKey = threadId ? `thread:${threadId}` : workspace.id
  const [tabs, setTabs] = useState<PreviewTab[]>([])
  const [activeTabId, setActiveTabId] = useState('')
  const [changingTab, setChangingTab] = useState(false)
  const [hydratedKey, setHydratedKey] = useState<string | null>(null)
  const tabName = (tab: PreviewTab): string => {
    if (!tab.url) return t('preview.newTab')
    const { host, pathname } = new URL(tab.url)
    return tabs.some(other => other.id !== tab.id && other.url && new URL(other.url).host === host)
      ? host + pathname : host
  }
  const activeTab = useMemo(() => tabs.find(tab => tab.id === activeTabId) ?? NO_TAB, [tabs, activeTabId])
  const { draftUrl, url, loading, error: pageError, canGoBack, canGoForward } = activeTab
  const updateTab = useCallback((id: string, update: (tab: PreviewTab) => PreviewTab): void =>
    setTabs(current => updatePreviewTab(current, id, update)), [])
  const [captureNotice, setCaptureNotice] = useState<string | null>(null)
  const [zoom, setZoomState] = useState(() => readKeptSettings(previewKey).zoom)
  const [deviceChoice, setDeviceChoiceState] = useState<PreviewDeviceChoice>(() => readKeptSettings(previewKey).deviceChoice)
  const [capturing, setCapturing] = useState(false)
  const [capturingArtifact, setCapturingArtifact] = useState(false)
  const [allowExternal, setAllowExternalState] = useState(() => readKeptSettings(previewKey).allowExternal)
  const externalPageBlocked = Boolean(url && !normalizePreviewUrl(url, allowExternal))
  const [automationPaused,setAutomationPaused] = useState(false)
  const [automationNotice,setAutomationNotice] = useState<BrowserPreviewEvent['automation']>()
  const [pauseError,setPauseError] = useState(false)
  const [agentAutomation, setAgentAutomationState] = useState(() => readKeptSettings(previewKey).agentAutomation)
  const [popup,setPopup] = useState<{tab:string;url:string;until:number}>()
  useEffect(()=>{
    if(!popup)return
    const timer=setTimeout(()=>setPopup(undefined),Math.max(0,popup.until-Date.now()))
    return ()=>clearTimeout(timer)
  },[popup])
  const [qaProfile,setQaProfile] = useState(false)
  const [network,setNetwork] = useState<'normal'|'slow'|'offline'>('normal')
  const [sites,setSites] = useState<NonNullable<BrowserPreviewSessionState['routineSites']>>([])
  const [savedOrigins,setSavedOrigins] = useState<string[]>([])
  const [profileSlot,setProfileSlot] = useState<BrowserProfileSlot>('default')
  const [savedProfile,setSavedProfile] = useState(false)
  const [clearRequested,setClearRequested] = useState(false)
  const [observeBackground,setObserveBackground] = useState(false)
  // A missing flag is never a write grant. Only a session snapshot can confirm it.
  const [backgroundFill,setBackgroundFill] = useState<boolean>()
  const [controlMode,setControlMode] = useState<'assisted'|'autonomous'>('autonomous')
  const [consentOpen, setConsentOpen] = useState(false)
  // Checking after an edit: with access on, the agent is told to look at this page after it edits (on unless turned off
  // here or by `autoVerify: false` in the project's launch file); and what broke since the page loaded is counted here.
  const [autoVerifyChoice, setAutoVerifyChoiceState] = useState<boolean | null>(() => readKeptSettings(previewKey).autoVerifyChoice)
  const [problems, setProblems] = useState<PreviewProblems>(NO_PREVIEW_PROBLEMS)
  const [designMode, setDesignMode] = useState(false)
  // Every element picked since the sheet opened: one click each, or several in a row with Shift or "Select another".
  const [grabTick, setGrabTick] = useState(0)
  // keptGrabs outlives the panel; grabTick says it changed.
  const grabs = useMemo(() => { void grabTick; return keptGrabs.get(previewKey) ?? NO_GRABS }, [previewKey, grabTick])
  const setGrabs = useCallback((update: DesignGrabItem[] | ((current: DesignGrabItem[]) => DesignGrabItem[])): void => {
    const next = typeof update === 'function' ? update(keptGrabs.get(previewKey) ?? NO_GRABS) : update
    if (next.length > 0) keptGrabs.set(previewKey, next); else keptGrabs.delete(previewKey)
    setGrabTick(value => value + 1)
  }, [previewKey])
  /** The picker stays on after a pick (asked from the sheet). */
  const [designKeep, setDesignKeep] = useState(false)
  const patchGrab = useCallback((id: string, patch: (item: DesignGrabItem) => DesignGrabItem): void => setGrabs(current => current.map(item => item.id === id ? patch(item) : item)), [setGrabs])
  // `send()` and `capturePage()` throw until the guest emits dom-ready.
  const [guestReady, setGuestReady] = useState(false)
  // OXE-306 / OXE-442: switching preview owners resets transient tab state and restores that owner's kept preferences
  // synchronously during render instead of in an effect; the effect below then opens and reconciles the session.
  const [sessionKey, setSessionKey] = useState(previewKey)
  if (sessionKey !== previewKey) {
    const restored = readKeptSettings(previewKey)
    setSessionKey(previewKey)
    setHydratedKey(null)
    setTabs([])
    setChangingTab(false)
    setActiveTabId('')
    setCaptureNotice(null)
    setZoomState(restored.zoom)
    setDeviceChoiceState(restored.deviceChoice)
    setAllowExternalState(restored.allowExternal)
    setAgentAutomationState(restored.agentAutomation)
    setPopup(undefined)
    setQaProfile(false)
    setNetwork('normal')
    setProfileSlot('default')
    setSavedProfile(false)
    setSavedOrigins([])
    setSites([])
    setClearRequested(false)
    setObserveBackground(false)
    setBackgroundFill(undefined)
    setConsentOpen(false)
    setAutoVerifyChoiceState(restored.autoVerifyChoice)
    setProblems(NO_PREVIEW_PROBLEMS)
    setDesignMode(false)
    setDesignKeep(false)
    setGuestReady(false)
  }
  const updateZoom = useCallback((next: number): void => {
    writeKeptSettings(previewKey, { zoom: next })
    setZoomState(next)
  }, [previewKey])
  const setDeviceChoice = useCallback((next: PreviewDeviceChoice): void => {
    writeKeptSettings(previewKey, { deviceChoice: next })
    setDeviceChoiceState(next)
  }, [previewKey])
  const setAllowExternal = useCallback((next: boolean): void => {
    writeKeptSettings(previewKey, { allowExternal: next })
    setAllowExternalState(next)
  }, [previewKey])
  const setAgentAutomation = useCallback((next: boolean): void => {
    writeKeptSettings(previewKey, { agentAutomation: next })
    setAgentAutomationState(next)
    if(!next) { setObserveBackground(false); setAutomationPaused(false); setAutomationNotice(undefined) }
  }, [previewKey])
  const setAutoVerifyChoice = useCallback((next: boolean | null): void => {
    writeKeptSettings(previewKey, { autoVerifyChoice: next })
    setAutoVerifyChoiceState(next)
  }, [previewKey])
  const readyTabs = useRef(new Set<string>())
  const lastAccessByTab = useRef(new Map<string, string>())
  const lastDesignMode = useRef<string | null>(null)
  const hydratedRef = useRef<string | null>(null)
  const activeOwnerRef = useRef(previewKey)
  const activeUrlRef = useRef<string | null>(url)
  const advanceSession = useSessionRevision()
  const applySession = useCallback((session: BrowserPreviewSessionState, hydrateOwner = false): void => {
    if (session.ownerKey !== previewKey) return
    advanceSession()
    setTabs(current => reconcileTabs(current, session.tabs))
    setActiveTabId(session.activeTabId ?? '')
    setPauseError(false)
    setAutomationNotice(undefined)
    setQaProfile(session.qaProfile===true)
    setNetwork(session.networkMode ?? 'normal')
    setProfileSlot(session.profileSlot ?? 'default')
    setSavedProfile(session.savedProfile === true)
    const origins = session.savedOrigins ?? []
    const sites = session.routineSites ?? []
    setSavedOrigins(previous => previous.length === origins.length && origins.every((origin, i) => origin === previous[i]) ? previous : origins)
    setSites(previous => previous.length === sites.length && sites.every((site, i) =>
      site.origin === previous[i].origin && site.expiresAt === previous[i].expiresAt) ? previous : sites)
    setClearRequested(false)
    setObserveBackground(session.observeBackground === true)
    const fill = 'allowBackgroundFill' in session ? session.allowBackgroundFill : undefined
    setBackgroundFill(typeof fill === 'boolean' ? fill : undefined)
    setControlMode(session.mode ?? 'autonomous')
    setAutomationPaused(session.paused === true)
    if (session.activeTabId && (session.paused || !session.agentAccess)) {
      useBrowserActivity.getState().clear(previewKey, session.activeTabId)
    }
    const patch: Partial<PreviewOwnerSettings> = {}
    // T43: main is authoritative for agent access whenever it reports agentAccess.
    if (typeof session.agentAccess === 'boolean') {
      patch.agentAutomation = session.agentAccess
      setAgentAutomationState(session.agentAccess)
    }
    if (hydrateOwner) {
      setHydratedKey(previewKey)
      if (typeof session.allowExternal === 'boolean') {
        patch.allowExternal = session.allowExternal
        setAllowExternalState(session.allowExternal)
      }
      if (typeof session.autoVerify === 'boolean') {
        patch.autoVerifyChoice = session.autoVerify
        setAutoVerifyChoiceState(session.autoVerify)
      }
      if (typeof session.zoom === 'number' && Number.isFinite(session.zoom)) {
        patch.zoom = session.zoom
        setZoomState(session.zoom)
      }
      if (session.deviceId !== undefined) {
        const nextDevice: PreviewDeviceChoice = {
          deviceId: session.deviceId,
          rotated: session.deviceId === null ? false : session.rotated === true
        }
        patch.deviceChoice = nextDevice
        setDeviceChoiceState(nextDevice)
      }
    }
    if (Object.keys(patch).length > 0) writeKeptSettings(previewKey, patch)
  }, [previewKey, advanceSession])
  // Main broadcasts the snapshot and also returns it from the IPC. A late
  // response must not overwrite a newer selection, grant or navigation.
  const sessionReply = useCallback(() => {
    const current = advanceSession()
    return (session: BrowserPreviewSessionState) => {
      if (current()) applySession(session)
    }
  }, [applySession, advanceSession])
  const changeProfile = (choice:'temporary'|'saved'|'clear'|'qa',slot?:BrowserProfileSlot) => {
    setClearRequested(false)
    void window.oxe.browserPreview.session({ownerKey:previewKey,workspaceId:workspace.id,tabId:activeTabId,action:'profile',choice,...(slot ? {slot} : {})})
      .then(state=>{if(activeOwnerRef.current===previewKey) applySession(state,true)})
      .catch(()=>{if(activeOwnerRef.current===previewKey) setPauseError(true)})
  }
  useEffect(() => {
    activeOwnerRef.current = previewKey
    activeUrlRef.current = null
    hydratedRef.current = null
    lastAccessByTab.current.clear()
    readyTabs.current.clear()
    lastDesignMode.current = null
    const syncSession = (): void => {
      const current = advanceSession()
      void window.oxe.browserPreview.session({ownerKey:previewKey,action:'open',...(agentOptOut(previewKey) ? {agentDisabled:true} : {})}).then(session => {
        if (!current()) return
        activeUrlRef.current = session.tabs.find(tab => tab.id === session.activeTabId)?.url ?? null
        const initial = hydratedRef.current !== previewKey
        if (initial) hydratedRef.current = previewKey
        applySession(session, initial)
      }).catch(error => { if (current()) setCaptureNotice(humanizeError(error, tc('preview.error.tabs'))) })
    }
    syncSession()
    // Reconcile authoritative main-process agentAccess whenever the window regains focus (prevents stale checked UI).
    const onFocus = (): void => { syncSession() }
    window.addEventListener('focus', onFocus)
    return () => { advanceSession(); window.removeEventListener('focus', onFocus) }
  },[previewKey, applySession, advanceSession])
  const setDraftUrl = (value: string): void => updateTab(activeTabId, tab => ({ ...tab, draftUrl: value }))
  const normalizedUrl = useMemo(() => normalizePreviewUrl(draftUrl, allowExternal), [draftUrl, allowExternal])
  const canOpen = normalizedUrl !== null
  const open = (): void => {
    if (!activeTabId || changingTab) return
    if (!normalizedUrl) {
      setCaptureNotice(allowExternal ? tc('preview.invalidUrl') : tc('preview.localOnly'))
      return
    }
    const nextUrl = normalizedUrl
    void window.oxe.browserPreview.session({ownerKey:previewKey,action:'navigate',tabId:activeTabId,url:nextUrl,allowExternal}).then(sessionReply()).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.open'))))
  }

  // The project's dev servers: started from here as background jobs; the page opens at the address the server prints.
  const dev = useDevServers(workspace, threadId)
  const autoVerify = autoVerifyChoice ?? dev.autoVerify ?? true
  const showPage = useCallback((address: string, fromDevServer = false): void => {
    const nextUrl = normalizePreviewUrl(address, allowExternal)
    if (!nextUrl || !activeTabId) return
    updateTab(activeTabId, tab => ({ ...tab, draftUrl: address }))
    void window.oxe.browserPreview.session({ownerKey:previewKey,action:'navigate',tabId:activeTabId,url:nextUrl,allowExternal,...(fromDevServer ? {fromDevServer:true} : {})}).then(sessionReply()).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.open'))))
  }, [activeTabId, allowExternal, sessionReply, previewKey, updateTab])
  const startServer = useCallback((config: DevServerConfig): void => {
    setCaptureNotice(tc('preview.devServer.starting', { name: config.name }))
    void dev.start(config).then(started => { if (!started) { setCaptureNotice(null); showPage(config.url) } })
      .catch(error => setCaptureNotice(humanizeError(error, tc('preview.devServer.startFailed', { name: config.name }))))
  }, [dev, showPage])
  const { starting, settle } = dev
  useEffect(() => {
    if (!starting) return
    // The address the server printed opens at once; a server that prints none has its expected one tried once it has
    // had time to come up. Both from a timer, so the effect itself sets no state (OXE-306).
    const printed = starting.printedUrl
    const timer = window.setTimeout(() => {
      settle()
      setCaptureNotice(printed ? null : tc('preview.devServer.noAddress', { name: starting.name, url: starting.url }))
      showPage(printed ?? starting.url, !!printed)
    }, printed ? 0 : Math.max(0, 8000 - (Date.now() - starting.since)))
    return () => window.clearTimeout(timer)
  }, [settle, showPage, starting])
  const firstServer = dev.servers.find(config => config.command && !dev.isRunning(config)) ?? null
  const pasteProblems = usePreviewPaste(workspace.id, activeTabId, url, problems)
  const pasteGrabs = usePreviewPaste(workspace.id, activeTabId, url, grabs)
  const sendProblemsToAgent = useCallback(async (): Promise<void> => {
    if (!url || previewProblemCount(problems) === 0) return
    const prompt = formatPreviewProblems(url, problems)
    if (onSendToAgent) { await onSendToAgent(prompt); setCaptureNotice(tc('preview.addedToDraft')) }
    else return pasteProblems(prompt, setCaptureNotice, () => setProblems(NO_PREVIEW_PROBLEMS))
    setProblems(current => current === problems ? NO_PREVIEW_PROBLEMS : current)
  }, [onSendToAgent, pasteProblems, problems, url])

  const goBack = (): void => {
    if (!canGoBack) return
    void window.oxe.browserPreview.back({ownerKey:previewKey,tabId:activeTabId}).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.back'))))
  }

  const goForward = (): void => {
    if (!canGoForward) return
    void window.oxe.browserPreview.forward({ownerKey:previewKey,tabId:activeTabId}).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.forward'))))
  }

  const reload = (): void => {
    if (pageError) { open(); return }
    void window.oxe.browserPreview.reload({ownerKey:previewKey,tabId:activeTabId}).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.reload'))))
  }
  useEffect(() => {
    const select = (event: Event) => applySession((event as CustomEvent<BrowserPreviewSessionState>).detail)
    window.addEventListener('oxe:preview-selected', select)
    return () => window.removeEventListener('oxe:preview-selected', select)
  }, [applySession])
  const changeTab = (action:'new'|'select'|'close',tabId?:string): void => {
    if (changingTab) return
    setChangingTab(true)
    void window.oxe.browserPreview.session({ownerKey:previewKey,action,tabId})
      .then(sessionReply())
      .catch(error => { if (activeOwnerRef.current === previewKey) setCaptureNotice(humanizeError(error, tc('preview.error.tabs'))) })
      .finally(() => { if (activeOwnerRef.current === previewKey) setChangingTab(false) })
    setDesignMode(false)
  }

  useEffect(()=>{
    return ()=>useBrowserActivity.getState().clear(previewKey,activeTabId)
  },[activeTabId,previewKey,agentAutomation])
  const togglePause = async ():Promise<void>=>{
    setPauseError(false)
    try {
      await window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:activeTabId,agentAccess:true,allowExternal,paused:!automationPaused})
      setAutomationNotice(undefined)
    } catch { setPauseError(true) }
  }

  // Native guest events arrive from the owning BrowserWindow; ignore other tabs.
  const receiveBrowserEvent = useEffectEvent((event: BrowserPreviewEvent) => {
      if (event.ownerKey !== previewKey) return
      if (hydratedRef.current === previewKey && (event.type === 'navigation' || event.type === 'access')) advanceSession()
      if(event.tabId===activeTabId) {
        if(event.type==='popup' && event.url && event.at) setPopup({tab:event.tabId,url:event.url,until:event.at+30000})
        if(event.type==='navigation') setPopup(undefined)
        if(event.type==='login') setCaptureNotice(tc('agentBrowser.login'))
      }
      if(event.tabId===activeTabId && event.type==='automation') {
        setAutomationNotice(event.automation)
        useBrowserActivity.getState().update(event)
      }
      if (event.type === 'session' && event.session) {
        activeUrlRef.current = event.session.tabs.find(tab => tab.id === event.session!.activeTabId)?.url ?? null
        const initial = hydratedRef.current !== previewKey
        if (initial) hydratedRef.current = previewKey
        applySession(event.session, initial)
        return
      }
      // Main took agent access away (T43): show it off; turning it on asks the person again.
      if (event.type === 'access') { if (event.agentAccess === false) { lastAccessByTab.current.clear(); setAgentAutomation(false) } return }
      if (event.type === 'download' && event.download) {
        if (event.download.state === 'completed') {
          setCaptureNotice(`${event.download.filename} → ${event.download.savePath}`)
        }
        return
      }
      if (event.type === 'navigation' && event.url) {
        if (event.tabId === activeTabId) activeUrlRef.current = event.url
        updateTab(event.tabId, tab => ({...tab,draftUrl:event.url!,url:event.url!,error:null,canGoBack:event.canGoBack === true,canGoForward:event.canGoForward === true}))
      }
      if (event.type === 'loading') updateTab(event.tabId, tab => ({...tab,loading:event.loading === true,error:event.loading ? null : tab.error}))
      if (event.type === 'failed') updateTab(event.tabId, tab => ({...tab,loading:false,error:event.message ?? tc('preview.pageFailed')}))
      // Hidden guests finish loading independently. Never carry readiness
      // forward to a replacement document or resurrect a closed tab.
      if (event.type === 'ready' && tabs.some(tab => tab.id === event.tabId && tab.url && !tab.error)) {
        readyTabs.current.add(event.tabId)
      }
      if (event.type === 'failed' || (event.type === 'loading' && event.loading)) readyTabs.current.delete(event.tabId)
      if (event.tabId !== activeTabId) return
      if (event.type === 'navigation' || event.type === 'failed' || (event.type === 'loading' && event.loading)) {
        setAutomationNotice(undefined)
        useBrowserActivity.getState().clear(previewKey, activeTabId)
      }
      if (event.type === 'ready' || event.type === 'failed') setGuestReady(readyTabs.current.has(event.tabId))
      if (event.type === 'loading' && event.loading) { setGuestReady(false); setProblems(NO_PREVIEW_PROBLEMS) }
      if ((event.type === 'page-error' || event.type === 'console' || event.type === 'network') && event.row) {
        setProblems(current => addPreviewProblem(current, event.row!, activeUrlRef.current ?? undefined))
        return
      }
      if (event.type === 'cancel') {
        setDesignMode(false)
        setDesignKeep(false)
        return
      }
      if (event.type !== 'grab' || !event.payload) return
      const payload = event.payload
      if (!payload.keepPicking) { setDesignMode(false); setDesignKeep(false) }
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      setGrabs(current => [...current.filter(item => item.payload.selector !== payload.selector || item.payload.pageUrl !== payload.pageUrl), { id, payload, screenshot: null, context: { ...NO_CONTEXT, components: payload.probe?.components ?? [] }, locating: true }].slice(-6))
      // The capture and the search for the code run side by side; the sheet shows each as it arrives.
      void window.oxe.browserPreview.captureElementFile({ownerKey:previewKey,tabId:activeTabId,rect:payload.rect})
        .then(capture => { if (capture) patchGrab(id, item => ({ ...item, screenshot: capture.dataUrl, context: { ...item.context, screenshotPath: capture.path } })) })
        .catch(() => {})
      void locateDesignSource(payload, { id: workspace.id, rootPath: workspace.rootPath })
        .then(found => patchGrab(id, item => ({ ...item, locating: false, context: { ...item.context, ...found } })))
        .catch(() => patchGrab(id, item => ({ ...item, locating: false })))
  })
  useEffect(() => window.oxe.browserPreview.onEvent(event => receiveBrowserEvent(event)), [])

  // A new document means a fresh guest with the picker off.
  useEffect(() => {
    activeUrlRef.current = url
    setGuestReady(readyTabs.current.has(activeTabId))
    setDesignMode(false)
  }, [url, activeTabId])

  // Keep the guest in sync with the toggle, including after a reload, without emitting redundant IPC calls.
  useEffect(() => {
    if (!guestReady) { lastDesignMode.current = null; return }
    if (lastDesignMode.current === null && !designMode && !designKeep) return
    const signature = `${previewKey}\0${activeTabId}\0${designMode}\0${designKeep}`
    if (lastDesignMode.current === signature) return
    lastDesignMode.current = signature
    void window.oxe.browserPreview.designMode({ownerKey:previewKey,tabId:activeTabId,enabled:designMode,keep:designKeep}).catch(() => {
      if (lastDesignMode.current === signature) lastDesignMode.current = null
    })
  }, [designMode, designKeep, guestReady, previewKey, activeTabId])

  useEffect(() => {
    // Wait until session('open') has hydrated this owner so remounts/chat switches never send stale false defaults.
    if (hydratedKey !== previewKey) return
    // Main answers what applies (T43): if it says off, the toggle shows off, and turning it on asks the person again.
    // Deduplicate per tab so typing in the address bar or loading/navigation events do not burst identical setAccess IPCs.
    const activeIds = new Set<string>()
    for (const tab of tabs) {
      if (!tab.url) continue
      activeIds.add(tab.id)
      const signature = `${previewKey}\0${tab.id}\0${agentAutomation}\0${allowExternal}\0${autoVerify}`
      if (lastAccessByTab.current.get(tab.id) === signature) continue
      lastAccessByTab.current.set(tab.id, signature)
      void Promise.resolve(window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:tab.id,agentAccess:agentAutomation,allowExternal,autoVerify}))
        .then(result => {
          if (agentAutomation && result?.agentAccess === false) {
            if (activeOwnerRef.current === previewKey) {
              lastAccessByTab.current.delete(tab.id)
              setAgentAutomation(false)
            } else {
              writeKeptSettings(previewKey, { agentAutomation: false })
            }
          }
        })
        .catch(() => {
          if (lastAccessByTab.current.get(tab.id) === signature) lastAccessByTab.current.delete(tab.id)
        })
    }
    for (const id of readyTabs.current) if (!activeIds.has(id)) readyTabs.current.delete(id)
    for (const id of [...lastAccessByTab.current.keys()]) {
      if (!activeIds.has(id)) lastAccessByTab.current.delete(id)
    }
  }, [tabs, previewKey, hydratedKey, agentAutomation, allowExternal, autoVerify, setAgentAutomation])

  const toggleDesignMode = useCallback((): void => {
    if (!url || !guestReady) {
      setCaptureNotice(tc('preview.designWait'))
      return
    }
    setDesignMode((value) => !value)
  }, [url, guestReady, setDesignMode])

  const closeGrabs = useCallback((): void => { setGrabs([]); setDesignMode(false); setDesignKeep(false) }, [setGrabs, setDesignMode, setDesignKeep])
  // The shortcut works wherever the Browser is on screen; with no page loaded it says what to wait for.
  useKeybindings({ 'code.designMode': toggleDesignMode, 'thread.designMode': toggleDesignMode })

  const sendGrabToAgent = useCallback(
    async (note: string): Promise<void> => {
      if (grabs.length === 0) return
      if (onSendToAgent) {
        // In a conversation, each picked element attaches as a removable structured chip rather than raw text + image.
        const elements: PreviewElementRef[] = grabs.map((item, index) => ({
          id: item.id,
          label: previewElementLabel(item.payload, item.context),
          selector: item.payload.selector,
          prompt: formatDesignGrab(item.payload, '', { ...item.context, screenshotPath: null }),
          ...(item.screenshot ? { image: { name: `element-${index + 1}.png`, dataUrl: item.screenshot } } : {})
        }))
        await onSendToAgent(note.trim(), { elements })
        closeGrabs()
        setCaptureNotice(tc('preview.addedToDraft'))
        return
      }
      const prompt = formatDesignGrabs(grabs.map(item => ({ payload: item.payload, context: item.context })), note)
      await pasteGrabs(prompt, setCaptureNotice, closeGrabs)
    },
    [closeGrabs, grabs, onSendToAgent, pasteGrabs]
  )
  const openSource = useCallback((source: DesignGrabSource): void => {
    if (onOpenFile) { void useEditorStore.getState().openFile({ workspaceId: workspace.id, rootPath: workspace.rootPath, relativePath: source.file, line: source.line ?? undefined }); onOpenFile(source.file, source.line ?? undefined); return }
    void useEditorStore.getState().openFile({ workspaceId: workspace.id, rootPath: workspace.rootPath, relativePath: source.file, line: source.line ?? undefined })
    void useWorkspaceStore.getState().updateEditorState({ workspaceId: workspace.id, editorVisible: true })
  }, [onOpenFile, workspace.id, workspace.rootPath])

  // Watch this workspace's pending preview slot — populated by App.tsx when
  // `oxespace_open_web_preview` tool was invoked. Two layers: (a) the panel
  // may be already mounted and listening live; (b) the panel may have just
  // mounted because of the auto-open in App.tsx — in either case, this hook
  // sees the new pending URL and loads it. Entries are workspace-keyed so an
  // agent opening one preview cannot overwrite another workspace's request.
  const pendingWebPreview = useUIStore((s) => s.pendingWebPreviewByWorkspace[previewKey] ?? null)
  const setPendingWebPreview = useUIStore((s) => s.setPendingWebPreview)
  // A URL request must never turn a disabled External option back on.
  const loadingPending = useRef<string | null>(null)
  const loadPending = useCallback((pending: string, tabId: string): void => {
    if (loadingPending.current === pending) return
    const nextUrl = normalizePreviewUrl(pending, true)
    if (!nextUrl) {
      setCaptureNotice(tc('preview.invalidUrl'))
      setPendingWebPreview(previewKey, null)
      return
    }
    if (!normalizePreviewUrl(pending, allowExternal)) {
      setCaptureNotice(t('preview.externalRequired'))
      setPendingWebPreview(previewKey, null)
      return
    }
    // A blank active tab is an explicit new destination, including a second copy of the same URL.
    const reuse = tabs.some(tab => tab.id === tabId && tab.url && !tab.error)
    const matches = reuse ? tabs.filter(tab => tab.url === nextUrl && !tab.error) : []
    const match = matches.find(tab => tab.id === tabId) ?? (matches.length === 1 ? matches[0] : undefined)
    if (match?.id === tabId) {
      setPendingWebPreview(previewKey, null)
      return
    }
    loadingPending.current = pending
    setCaptureNotice(null)
    if (!match) updateTab(tabId, tab => ({ ...tab, draftUrl: pending }))
    const accept = sessionReply()
    void window.oxe.browserPreview.session(match ? {ownerKey:previewKey,action:'select',tabId:match.id} :
      {ownerKey:previewKey,action:'navigate',tabId,url:nextUrl,allowExternal}).then(session => {
        accept(session)
        if (useUIStore.getState().pendingWebPreviewByWorkspace[previewKey] === pending) setPendingWebPreview(previewKey, null)
      }).catch(error => setCaptureNotice(humanizeError(error, tc('preview.error.open')))).finally(() => {
        if (loadingPending.current === pending) loadingPending.current = null
      })
  }, [previewKey, setPendingWebPreview, allowExternal, sessionReply, t, updateTab, tabs])
  useEffect(() => {
    if (hydratedKey !== previewKey || !pendingWebPreview || !activeTabId || loadingPending.current === pendingWebPreview) return
    // Taken in a microtask, so the effect itself sets no state (OXE-306); a newer request or an unmount drops it.
    let current = true
    queueMicrotask(() => { if (current) loadPending(pendingWebPreview, activeTabId) })
    return () => { current = false }
  }, [pendingWebPreview, activeTabId, loadPending, hydratedKey, previewKey])
  const approvalOwner = useMemo(() => threadId ? { threadId, paneIds: [] } : { paneIds: (workspace.panes ?? []).map(pane => pane.id) }, [threadId, workspace.panes])
  const applyZoom = (next: number): void => {
    updateZoom(next)
    if (!url && activeTabId) {
      void Promise.resolve(window.oxe?.browserPreview?.setZoom?.({ ownerKey: previewKey, tabId: activeTabId, zoom: next })).catch(() => {})
    }
  }
  const zoomOut = (): void => applyZoom(Math.max(50, zoom - 10))
  const zoomIn = (): void => applyZoom(Math.min(150, zoom + 10))
  const openExternal = (): void => { if (url) void openExternalLink(url, { source: 'preview' }) }
  const activeDevice = PREVIEW_DEVICES.find(item => item.id === (deviceChoice.deviceId ?? 'desktop')) ?? PREVIEW_DEVICES[0]
  const deviceFrame = activeDevice.id !== 'desktop' ? fitDeviceFrame(activeDevice, deviceChoice.rotated, { width: 420, height: 560 }) : null
  const handleCapture = async (): Promise<void> => {
    if (!url || capturing) return
    setCapturing(true)
    setCaptureNotice(null)
    try {
      await window.oxe.browserPreview.captureClipboard({ownerKey:previewKey,tabId:activeTabId})
      setCaptureNotice(tc('preview.copied'))
    } catch (error) {
      setCaptureNotice(humanizeError(error, tc('preview.error.capture')))
    } finally {
      setCapturing(false)
    }
  }
  const handleCaptureArtifact = async (): Promise<void> => {
    if (!url || !activeTabId || capturingArtifact) return
    setCapturingArtifact(true)
    setCaptureNotice(null)
    try {
      const artifact = await window.oxe.browserPreview.captureSessionArtifact({ownerKey:previewKey,tabId:activeTabId})
      setCaptureNotice(t('preview.artifactSaved', { fileName: artifact.fileName }))
    } catch (error) {
      setCaptureNotice(humanizeError(error, t('preview.error.captureArtifact')))
    } finally {
      setCapturingArtifact(false)
    }
  }

  const applyDeviceChoice = (nextValue: string): void => {
    const nextDeviceId = nextValue === 'desktop' ? null : nextValue
    const nextRotated = nextDeviceId === null ? false : deviceChoice.rotated
    setDeviceChoice({ deviceId: nextDeviceId, rotated: nextRotated })
    void window.oxe?.browserPreview?.setDevice?.({ ownerKey: previewKey, tabId: activeTabId, deviceId: nextDeviceId, rotated: nextRotated })
  }
  const rotateDevice = (): void => {
    if (activeDevice.id === 'desktop') return
    const nextRotated = !deviceChoice.rotated
    setDeviceChoice({ deviceId: activeDevice.id, rotated: nextRotated })
    void window.oxe?.browserPreview?.setDevice?.({ ownerKey: previewKey, tabId: activeTabId, deviceId: activeDevice.id, rotated: nextRotated })
  }
  const deviceRadioOptions = useMemo<MenuRadioOption[]>(() => PREVIEW_DEVICES.map(device =>
    device.id === 'desktop' || device.width === null || device.height === null
      ? { value: 'desktop', label: t('deviceEmulation.desktop') }
      : {
        value: device.id,
        label: device.name,
        hint: device.touch
          ? t('deviceEmulation.menuHintTouch', { width: device.width, height: device.height })
          : t('deviceEmulation.menuHintPlain', { width: device.width, height: device.height })
      }
  ), [t])
  const overflowItems: MenuEntry[] = [
    { type: 'label', label: t('preview.zoomLevel', { zoom }) },
    { label: t('preview.zoomOut'), icon: <Minus size={14} aria-hidden="true" />, keepOpen: true, onSelect: zoomOut },
    { label: t('preview.zoom') + ' · 100%', disabled: zoom === 100, keepOpen: true, onSelect: () => applyZoom(100) },
    { label: t('preview.zoomIn'), icon: <Plus size={14} aria-hidden="true" />, keepOpen: true, onSelect: zoomIn },
    { type: 'separator' },
    {
      type: 'submenu',
      label: t('deviceEmulation.menuLabel'),
      items: [
        { type: 'radio', value: activeDevice.id, options: deviceRadioOptions, onValueChange: applyDeviceChoice },
        ...(activeDevice.id !== 'desktop' ? [{ type: 'separator' as const }, { label: t('deviceEmulation.rotate'), icon: <RotateCw size={14} aria-hidden="true" />, onSelect: rotateDevice }] : [])
      ]
    },
    { type: 'submenu', label: t('preview.devServer.label'), items: buildDevServerMenuItems(dev, startServer, showPage, setCaptureNotice, t) },
    { type: 'separator' },
    { type: 'check', label: t('preview.design'), checked: designMode, disabled: !url || !guestReady, onSelect: toggleDesignMode },
    { label: t('preview.capture'), icon: <Camera size={14} aria-hidden="true" />, disabled: !url || capturing, onSelect: () => void handleCapture() },
    { label: t('preview.captureArtifact'), icon: <ImagePlus size={14} aria-hidden="true" />, disabled: !url || !activeTabId || capturingArtifact, onSelect: () => void handleCaptureArtifact() },
    { label: t('preview.openExternal'), icon: <ExternalLink size={14} aria-hidden="true" />, disabled: !url, onSelect: openExternal }
  ]

  const content = (
    <>
      {/* A plain bar, not a <header>: inside the dock the DockPanel's header is the panel's one header (BRD-15). */}
      <DockPanelHeader className="web-preview-header" icon={<MonitorPlay size={14} />}
        title={t('panels.browser')} count={<span title={workspace.name}>{workspace.name}</span>}
        close={!embedded && <IconButton size="sm" variant="ghost" label={t('preview.close')} onClick={onClose} icon={<X size={14} />} />} />

      <div className="web-preview-tabs" role="group" aria-label={t('preview.tabs')}>
        {tabs.map((tab, index) => {
          const name = tabName(tab)
          return <div className="web-preview-tab" key={tab.id} data-browser-tab-id={tab.id} data-active={tab.id === activeTabId} data-loading={tab.loading} data-error={Boolean(tab.error)}>
            {tab.loading ? <Spinner size="sm" label={t('preview.tabLoading')} /> : tab.error ? <AlertCircle size={12} role="img" aria-label={t('preview.tabFailed')} /> : null}
            <Button size="sm" variant="ghost" disabled={changingTab} className="web-preview-tab-select" aria-current={tab.id === activeTabId ? 'true' : undefined} aria-label={t('preview.tab', { index: index + 1, name })} onClick={() => changeTab('select',tab.id)}>
              <span data-truncate-tip title={name}>{name}</span>
            </Button>
            <IconButton size="sm" variant="ghost" disabled={changingTab} className="web-preview-tab-close" title={t('preview.closeTab', { index: index + 1 })} label={t('preview.closeTab', { index: index + 1 })} icon={<X size={12} aria-hidden="true" />} onClick={() => changeTab('close',tab.id)} />
          </div>
        })}
        <IconButton size="sm" variant="ghost" disabled={changingTab || !activeTabId} className="web-preview-new-tab" title={t('preview.newTabLabel')} label={t('preview.newTabLabel')} icon={<Plus size={14} aria-hidden="true" />} onClick={() => changeTab('new')} />
      </div>

      <div className="web-preview-browserbar" role="toolbar" aria-label={t('preview.toolbar')}>
        <IconButton size="sm" label={t('preview.back')} title={t('preview.back')} icon={<ArrowLeft size={14} aria-hidden="true" />} disabled={!canGoBack} onClick={goBack} />
        <IconButton size="sm" label={t('preview.forward')} title={t('preview.forward')} icon={<ArrowRight size={14} aria-hidden="true" />} disabled={!canGoForward} onClick={goForward} />
        <IconButton size="sm" label={t('preview.reload')} title={t('preview.reload')} icon={<RotateCw size={14} aria-hidden="true" />} disabled={!url} onClick={reload} />
        <PreviewAddress tabId={activeTabId} url={url} draft={draftUrl} changingTab={changingTab}
          canOpen={canOpen} onChange={setDraftUrl} onOpen={open} />
        <IconButton
          size="sm"
          className="web-preview-design-toggle"
          label={t('preview.design')}
          aria-pressed={designMode}
          title={t('preview.designTitle')}
          data-testid="design-mode-toggle"
          disabled={!url || !guestReady}
          icon={<MousePointerClick size={14} aria-hidden="true" />}
          onClick={toggleDesignMode}
        />
        <div className="web-preview-secondary-controls">
          <div className="web-preview-zoom-controls" role="group" aria-label={t('preview.zoom')}>
            <IconButton size="sm" label={t('preview.zoomOut')} title={t('preview.zoomOut')} icon={<Minus size={14} aria-hidden="true" />} onClick={zoomOut} />
            <Button size="sm" variant="ghost" aria-label={t('preview.zoom') + ' · 100%'} title={t('preview.zoom') + ' · 100%'} disabled={zoom === 100} onClick={() => applyZoom(100)}>{zoom}%</Button>
            <IconButton size="sm" label={t('preview.zoomIn')} title={t('preview.zoomIn')} icon={<Plus size={14} aria-hidden="true" />} onClick={zoomIn} />
          </div>
          <DeviceMenu ownerKey={previewKey} tabId={activeTabId} deviceId={deviceChoice.deviceId} rotated={deviceChoice.rotated} onChange={setDeviceChoice} />
          <DevServerMenu dev={dev} onStart={startServer} onOpen={showPage} onNotice={setCaptureNotice} />
          <IconButton size="sm" label={t('preview.capture')} title={t('preview.capture')} icon={<Camera size={14} aria-hidden="true" />} disabled={!url || capturing} onClick={() => void handleCapture()} />
          <IconButton size="sm" label={t('preview.captureArtifact')} title={t('preview.captureArtifact')} data-testid="web-preview-capture-artifact" icon={<ImagePlus size={14} aria-hidden="true" />} disabled={!url || !activeTabId || capturingArtifact} onClick={() => void handleCaptureArtifact()} />
          <IconButton size="sm" label={t('preview.openExternal')} title={t('preview.openExternal')} icon={<ExternalLink size={14} aria-hidden="true" />} disabled={!url} onClick={openExternal} />
        </div>
        <div className="web-preview-overflow-menu">
          <Menu
            label={t('preview.moreActions')}
            align="end"
            testId="web-preview-overflow-menu"
            trigger={
              <IconButton
                size="sm"
                label={t('preview.moreActions')}
                title={t('preview.moreActions')}
                icon={<MoreHorizontal size={14} aria-hidden="true" />}
                data-testid="web-preview-more-actions"
                onPointerDown={dev.refresh}
              />
            }
            items={overflowItems}
          />
        </div>
      </div>

      <PreviewApprovalInline owner={approvalOwner} />
      {consentOpen && <ConfirmDialog title={t('preview.access.title')} confirmLabel={t('preview.access.allow')} onCancel={() => setConsentOpen(false)}
        onConfirm={() => {
          // The one grant main accepts (T43): await main's authoritative reply so the checkbox never desyncs from the grant.
          setConsentOpen(false)
          void Promise.resolve(window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:activeTabId,agentAccess:true,allowExternal,grant:true,...(autoVerifyChoice !== null ? { autoVerify: autoVerifyChoice } : {})}))
            .then(result => {
              const granted = result ? result.agentAccess !== false : true
              if (granted) rememberAgentChoice(previewKey,true)
              setAgentAutomation(granted)
            })
            .catch(() => { setAgentAutomation(false) })
        }}
        description={t('preview.access.body')} />}
      {popup && popup.tab===activeTabId && (
        <div className="agent-browser-strip">
          <span className="agent-browser-strip-text">{tc('agentBrowser.popup',{host:new URL(popup.url).host})}</span>
          <Button size="sm" variant="secondary" onClick={()=>{
            setPopup(undefined)
            if(popup.until<Date.now() || URL.parse(activeTab.url ?? '')?.origin!==new URL(popup.url).origin) return
            const api=window.oxe.browserPreview
            void api.session({ownerKey:previewKey,action:'new'}).then(state=>{
              if(activeOwnerRef.current!==previewKey)return
              return api.session({ownerKey:previewKey,action:'navigate',tabId:state.activeTabId,url:popup.url,allowExternal})
            }).catch(()=>setCaptureNotice(tc('preview.error.open')))
          }}>{tc('agentBrowser.openPopup')}</Button>
          <Button size="sm" variant="ghost" onClick={()=>setPopup(undefined)}>{tc('agentBrowser.ignorePopup')}</Button>
        </div>
      )}
      {agentAutomation && activeTab.url && (
        <div className="agent-browser-strip" data-testid="browser-automation-bar">
          <span className="agent-browser-strip-text" role="status">
            {pauseError ? tc('agentBrowser.controlError') : automationPaused ? tc('agentBrowser.paused') :
              automationNotice ? tc(`agentBrowser.activity.${automationNotice.state}` as const, { action: tc(`agentBrowser.operations.${automationNotice.action}` as const), time: automationNotice.elapsedMs }) :
              tc('agentBrowser.readyFor', { agent:agentName })}
          </span>
          {observeBackground && !automationPaused && <small title={tc(backgroundFill ? 'agentBrowser.fillHint' : 'agentBrowser.backgroundHint')}>{tc(backgroundFill ? 'agentBrowser.localFill' : 'agentBrowser.background')}</small>}
          {automationNotice?.executionMs && !automationPaused ? <small>{tc('agentBrowser.times', {approval:automationNotice.approvalMs ?? 0,run:automationNotice.executionMs})}</small> : null}
          <span className="agent-browser-strip-spacer" />
          <Button variant="secondary" size="sm" onClick={()=>void togglePause()}>
            {automationPaused ? tc('agentBrowser.resume') : tc('agentBrowser.pause')}
          </Button>
          <Button variant="ghost" size="sm" onClick={()=>{
            void window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:activeTabId,agentAccess:false,allowExternal})
              .then(()=>{rememberAgentChoice(previewKey,false);setAgentAutomation(false);setAutomationPaused(false)}).catch(()=>setPauseError(true))
          }}>{tc('agentBrowser.stop')}</Button>
        </div>
      )}
      <div className="web-preview-agent-access" data-tooltip-side="top">
        <label className="web-preview-external-toggle" title={t('preview.access.toggleTitle')}>
          <input type="checkbox" aria-label={t('preview.access.toggleLabel')} checked={agentAutomation} onChange={event => {
            if (!event.currentTarget.checked) {
              rememberAgentChoice(previewKey,false)
              setAgentAutomation(false)
              if (activeTabId) {
                void Promise.resolve(window.oxe?.browserPreview?.setAccess?.({ownerKey:previewKey,tabId:activeTabId,agentAccess:false,allowExternal,...(autoVerifyChoice !== null ? { autoVerify: autoVerifyChoice } : {})})).catch(() => {})
              }
              return
            }
            setConsentOpen(true)
          }} />{t('preview.access.toggle')}
        </label>
        {agentAutomation ? (
          <select className="browser-mode" aria-label={tc('agentBrowser.mode')} title={controlMode === 'assisted' ? tc('agentBrowser.assistedHint') : tc('agentBrowser.autonomousHint')}
            value={controlMode} onChange={event => {
              const mode = event.currentTarget.value === 'assisted' ? 'assisted' : 'autonomous'
              void window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:activeTabId,agentAccess:true,allowExternal,mode})
                .then(result => {
                  if (activeOwnerRef.current !== previewKey) return
                  if (result.agentAccess) {setControlMode(mode); setPauseError(false)}
                  else setAgentAutomation(false)
                }).catch(() => setPauseError(true))
            }}>
            <option value="assisted">{tc('agentBrowser.assisted')}</option>
            <option value="autonomous">{tc('agentBrowser.autonomous')}</option>
          </select>
        ) : <strong>{tc('agentBrowser.manual')}</strong>}
        <span>{agentAutomation ? t('preview.access.on') : t('preview.access.off')}</span>
        <details className="browser-options">
          <summary>{tc('agentBrowser.options')}{qaProfile && (network==='normal'?' · QA':' · ' + tc(network === 'slow' ? 'agentBrowser.networkSlow' : 'agentBrowser.networkOffline'))}</summary>
          <div>
        {!savedProfile && <label className="web-preview-external-toggle" title={tc('agentBrowser.profileHint')}>
          <input type="checkbox" disabled={tabs.length!==1 || Boolean(activeTab.url)} checked={qaProfile}
            onChange={event=>changeProfile(event.currentTarget.checked?'qa':'temporary')} />{tc('agentBrowser.qa')}
        </label>}
        {qaProfile && activeTab.url && <select className="browser-mode" value={network} aria-label={tc('agentBrowser.network')} onChange={event=>{
          const mode=event.currentTarget.value as 'normal'|'slow'|'offline'
          void window.oxe.browserPreview.session({ownerKey:previewKey,tabId:activeTabId,action:'network',mode})
            .then(state=>{if(activeOwnerRef.current===previewKey && state.activeTabId===activeTabId)setNetwork(state.networkMode ?? 'normal')})
            .catch(()=>setCaptureNotice(tc('agentBrowser.controlError')))
        }}>
          <option value="normal">{tc('agentBrowser.networkNormal')}</option><option value="slow">{tc('agentBrowser.networkSlow')}</option><option value="offline">{tc('agentBrowser.networkOffline')}</option>
        </select>}
        <label className="web-preview-external-toggle" title={tc('agentBrowser.profileHint')}>
          <input type="checkbox" disabled={qaProfile || tabs.length!==1 || Boolean(activeTab.url)} checked={savedProfile}
            onChange={event=>changeProfile(event.currentTarget.checked?'saved':'temporary')} />{tc('agentBrowser.saved')}
        </label>
        {savedProfile && <label className="web-preview-external-toggle" title={tc('agentBrowser.profileHint')}>
          {tc('agentBrowser.profileSlot')}
          <select className="browser-mode" disabled={tabs.length!==1 || Boolean(activeTab.url)} value={profileSlot}
            onChange={e=>changeProfile('saved',e.currentTarget.value as BrowserProfileSlot)}>
            {(['default','admin','reseller','customer'] as const).map(slot=><option key={slot} value={slot}>{tc(`agentBrowser.profiles.${slot}`)}</option>)}
          </select>
        </label>}
        {savedProfile && <SavedSites key={previewKey} origins={savedOrigins} url={activeTab.loading ? null : activeTab.url}
          canOpen={origin => Boolean(normalizePreviewUrl(origin, allowExternal))}
          change={async (operation,origin) => {
            const accept = sessionReply()
            const state = await window.oxe.browserPreview.session({ownerKey:previewKey,action:'savedSite',tabId:activeTabId,operation,origin})
            accept(state)
          }} />}
        {savedProfile && <RoutineSiteOptions sites={sites} url={activeTab.url} canAdd={agentAutomation && !automationPaused && controlMode==='autonomous'}
          change={async (origin,enabled)=>{
            const state=await window.oxe.browserPreview.session({ownerKey:previewKey,action:'routineSite',tabId:activeTabId,origin,enabled})
            if(activeOwnerRef.current===previewKey) setSites(state.routineSites ?? [])
          }} />}
        {savedProfile && tabs.length===1 && !activeTab.url &&
          <Button size="sm" variant="ghost" onClick={()=>clearRequested?changeProfile('clear'):setClearRequested(true)}>
            {clearRequested?tc('agentBrowser.confirmClear'):tc('agentBrowser.clearProfile')}
          </Button>}
        {agentAutomation && activeTab.url && (
          <label className="web-preview-external-toggle">
            <input type="checkbox" title={tc('agentBrowser.backgroundHint')} aria-description={tc('agentBrowser.backgroundHint')} checked={observeBackground} onChange={event => {
              const next = event.currentTarget.checked
              void window.oxe.browserPreview.setAccess({ownerKey:previewKey,tabId:activeTabId,agentAccess:true,allowExternal,observeBackground:next})
                .catch(() => setPauseError(true))
            }} />{tc('agentBrowser.background')}
          </label>
        )}
        {threadId && agentAutomation && observeBackground && !automationPaused && controlMode === 'autonomous' &&
          activeTab.url && normalizePreviewUrl(activeTab.url) && (
          <label className="web-preview-external-toggle" title={tc('agentBrowser.fillHint')}>
            <input type="checkbox" checked={backgroundFill === true} disabled={activeTab.loading}
              aria-description={tc('agentBrowser.fillHint')} onChange={event => {
                const input = { ownerKey: previewKey, tabId: activeTabId, agentAccess: true, allowExternal,
                  allowBackgroundFill: event.currentTarget.checked }
                void window.oxe.browserPreview.setAccess(input).then(async () => {
                  if (activeOwnerRef.current !== previewKey || !input.allowBackgroundFill) return
                  const state = await window.oxe.browserPreview.session({ ownerKey: previewKey, action: 'open' })
                  if (activeOwnerRef.current === previewKey && state.activeTabId === input.tabId &&
                    !('allowBackgroundFill' in state && state.allowBackgroundFill === true)) setPauseError(true)
                }).catch(() => {
                  if (activeOwnerRef.current === previewKey) setPauseError(true)
                })
              }} />{tc('agentBrowser.localFill')}
          </label>
        )}
        {agentAutomation && threadId ? (
          <label className="web-preview-external-toggle" title={t('preview.verify.toggleTitle')}>
            <input type="checkbox" data-testid="preview-auto-verify" checked={autoVerify} onChange={event => {
              const next = event.currentTarget.checked
              setAutoVerifyChoice(next)
              if (!tabs.some(tab => Boolean(tab.url)) && activeTabId) {
                void Promise.resolve(window.oxe?.browserPreview?.setAccess?.({ownerKey:previewKey,tabId:activeTabId,agentAccess:agentAutomation,allowExternal,autoVerify:next})).catch(() => {})
              }
            }} />{t('preview.verify.toggle')}
          </label>
        ) : null}
        <label className="web-preview-external-toggle" title={t('preview.externalTitle')}>
          <input type="checkbox" checked={allowExternal} onChange={(event) => {
            const next = event.currentTarget.checked
            setAllowExternal(next)
            if (!tabs.some(tab => Boolean(tab.url)) && activeTabId) {
              void Promise.resolve(window.oxe?.browserPreview?.setAccess?.({ownerKey:previewKey,tabId:activeTabId,agentAccess:agentAutomation,allowExternal:next,...(autoVerifyChoice !== null ? { autoVerify: autoVerifyChoice } : {})})).catch(() => {})
            }
          }} />
          {t('preview.external')}
        </label>
          </div>
        </details>
      </div>
      {previewProblemCount(problems) > 0 ? (
        <div className="web-preview-problems" role="status" data-testid="preview-problems">
          <AlertCircle size={12} aria-hidden="true" />
          <span>{formatPreviewProblemsBanner(previewProblemCount(problems), activeI18n.language)}</span>
          <Button size="sm" variant="secondary" className="web-preview-problems-send" data-testid="preview-problems-send" onClick={() => void sendProblemsToAgent()}>{t('preview.verify.send')}</Button>
          <IconButton size="sm" variant="ghost" className="web-preview-problems-dismiss" label={t('preview.verify.dismiss')} icon={<X size={12} aria-hidden="true" />} onClick={() => setProblems(NO_PREVIEW_PROBLEMS)} />
        </div>
      ) : null}

      <AgentBrowserChrome ownerKey={previewKey} tabId={activeTabId} agentName={agentName} previewUrl={url}>
      <div className="web-preview-stage" aria-busy={loading}>
        {tabs.map(tab => tab.url && !tab.error && normalizePreviewUrl(tab.url, allowExternal) && <div className="web-preview-frame-wrap" key={tab.id} style={tab.id === activeTabId ? undefined : { display: 'none' }}>
            <div
              className={`web-preview-device viewport-${activeDevice.id === 'desktop' ? 'desktop' : activeDevice.id === 'ipad-mini' ? 'tablet' : 'mobile'}`}
              style={{
                width: deviceFrame?.width ? `${deviceFrame.width}px` : '100%',
                height: deviceFrame?.height ? `${deviceFrame.height}px` : '100%',
                maxHeight: '100%',
                borderRadius: deviceFrame ? `${deviceFrame.radius}px` : undefined
              }}
            >
              <div className="web-preview-device-bar">
                <span>{deviceFrame ? t('deviceEmulation.activeLabel', { name: activeDevice.name, width: deviceChoice.rotated ? activeDevice.height : activeDevice.width, height: deviceChoice.rotated ? activeDevice.width : activeDevice.height }) : t('deviceEmulation.desktop')}</span>
                <code>{tab.url}</code>
              </div>
              <NativePreviewHost key={tab.id} observeBackground={observeBackground && !automationPaused && backgroundFill === undefined} mount={{ownerKey:previewKey,workspaceId:workspace.id,threadId,tabId:tab.id,url:tab.url,allowExternal,agentAccess:agentAutomation}} active={tab.id === activeTabId} zoom={zoom} device={deviceChoice} />
            </div>
          </div>)}
        {(!url || externalPageBlocked || pageError) && (
          <div className="web-preview-placeholder">
            {externalPageBlocked ? <EmptyState icon={<MonitorPlay size={20} />} title={t('preview.externalRequired')}>{t('preview.externalRequiredHint')}</EmptyState>
              : pageError && pageError !== 'renderer_gone' && url && normalizePreviewUrl(url, false) ? <PreviewEmptyState kind="down" url={(() => { try { return new URL(url).host } catch { return url } })()} devScript={firstServer?.command ?? undefined} onRunDev={firstServer ? () => startServer(firstServer) : undefined} />
              : pageError ? <ErrorState title={t('preview.unavailable')} message={pageError === 'renderer_gone' ? tc('agentBrowser.crashed') : t('preview.unavailableHint')} detail={pageError === 'renderer_gone' ? undefined : pageError} onRetry={open} retryLabel={t('preview.retry')} />
              : <PreviewEmptyState kind="none" devScript={firstServer?.command ?? undefined} onRunDev={firstServer ? () => startServer(firstServer) : undefined} />}
          </div>
        )}
      </div>
      </AgentBrowserChrome>
      {designMode ? (
        <div className="web-preview-design-hint" role="status">
          {grabs.length > 0 ? t('preview.grab.pickingMore', { count: grabs.length }) : t('preview.designHint')}
          {grabs.length > 0 ? <Button size="sm" variant="secondary" className="web-preview-design-review" data-testid="design-grab-review" onClick={() => { setDesignMode(false); setDesignKeep(false) }}>{t('preview.grab.review')}</Button> : null}
        </div>
      ) : null}
      {grabs.length > 0 && !designMode ? (
        <DesignGrabSheet
          items={grabs}
          picking={designMode}
          onSend={(note) => void sendGrabToAgent(note)}
          onDismiss={closeGrabs}
          onRemove={id => setGrabs(current => current.filter(item => item.id !== id))}
          onAddAnother={() => { if (designMode) { setDesignMode(false); setDesignKeep(false) } else { setDesignKeep(true); setDesignMode(true) } }}
          onChooseSource={(id, source) => patchGrab(id, item => ({ ...item, context: { ...item.context, source, candidates: [item.context.source, ...item.context.candidates].filter((other): other is DesignGrabSource => Boolean(other) && other !== source) } }))}
          onOpenSource={openSource}
        />
      ) : null}
      {captureNotice ? <div className="web-preview-capture-notice" role="status">{captureNotice}</div> : null}
    </>
  )

  if (embedded) {
    return <div className="web-preview-panel web-preview-panel-embedded" data-browser-owner={previewKey} data-agent-automation={String(agentAutomation)}>{content}</div>
  }

  return (
    <ToolPanel className="web-preview-panel" label={t('panels.browser')} data-browser-owner={previewKey} data-agent-automation={String(agentAutomation)} onEscape={() => { if (designMode) setDesignMode(false); else onClose() }} onClose={onClose}>
      {content}
    </ToolPanel>
  )
}

/** Formats the browser problem banner with natural singular/plural wording (never "1 erro(s)"). */
export function formatPreviewProblemsBanner(count: number, language: string): string {
  const lng = language.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
  return i18n.t('agentBrowser.consoleProblems', { ns: 'code', count, lng })
}

export function normalizePreviewUrl(value: string, allowExternal = false): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if ((/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) || /^(?:javascript|data|file|about|blob):/i.test(trimmed)) return null
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const url = new URL(withProtocol)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase()
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
    return allowExternal || loopback ? url.toString() : null
  } catch {
    return null
  }
}
