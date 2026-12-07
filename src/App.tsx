import { useContributedCommands } from './utils/commandRegistry'
import { sayAddProjectFirst } from './commands/thread.events'
import type { CodeCommandContext } from './commands/code.commands'
import type { ThreadCommandContext } from './commands/thread.commands'
import { useDeferredModule } from './app/useDeferredModule'
import { firstRunGate } from './app/firstRunGate'
import { useFirstRunLaunch } from './app/useFirstRunLaunch'
import { DataHosts, DataSidebar, isDataView, NewConversationScreen, ThreadGrid, ThreadSidebar, ThreadSidebarBoundary, useModeActions, ViewSkeleton } from './components/Navigation/ModeViews'
import { useViewSwitch } from './app/viewSwitch'; import { useOpenThreadListener } from './app/openThread'
import { setShownView } from './app/shownView'
import { hasRememberedAppView, rememberAppView, startAppView } from './app/startView'
import { SettingsCenter } from './components/Settings/SettingsHost'
import { chunk, lazyFrom } from './lib/chunk'
const FirstRunHost = lazyFrom(chunk(() => import('./components/Onboarding/FirstRunHost')), m => m.FirstRunHost)
const DelegationNotice = lazyFrom(chunk(() => import('./components/Delegation/DelegationNotice')), m => m.DelegationNotice)
import { useTranslation } from 'react-i18next'
import { queueNewConversationDraft } from './components/Terminal/threadDraftBridge'
import { resolveWorkspaceSurfaceVisibility } from './components/Terminal/terminalVisibility'
import type { ToolId } from './components/Workspace/toolCatalog'
import { type WorkbenchPanelItem } from './components/Workbench/WorkbenchPanelMenu'
import { Button, cx, Toaster, TitleTooltips, TooltipProvider } from './ui'
/** The refused-split toasts, loaded when a split is refused (OXE-498 keeps the entry under its budget). */
const splitRefusal = () => import('./components/Grid/splitRefusal')
import { layoutPaneSize, paneSize, splitGridSize, splitHalf, splitHasRoom } from './components/Grid/splitRoom'
import titleBar from './components/Navigation/TitleBar.module.css'
import { ModeSwitch } from './components/Navigation/ModeSwitch'
import { NeedsYouPill } from './components/Navigation/NeedsYouPill'
const RemovedFeaturesBand = lazyFrom(chunk(() => import('./components/Updates/RemovedFeaturesBand')), m => m.RemovedFeaturesBand)
import { ActivityCenter } from './components/Activity/ActivityCenter'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { resolveAccountWorkspaceId, useAppThread, useCommandSnapshot, useThreadDraft } from './app/useAppThread'
import { useShallow } from 'zustand/react/shallow'
import type { AgentProfile } from '../shared/types/agent'
import type { DelegationTask } from '../shared/types/delegation'
import { isSameRootPath } from '../shared/utils/path'
import { OxeLogo } from './components/Brand/OxeLogo'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import { ThemeProvider } from './components/Theme/ThemeProvider'
import { humanizeError } from './utils/humanizeError'
// Modals/overlays are user-triggered and infrequent — lazy-load them so they're not in the first-paint bundle.
import { CommandBarHost, CommandMenu, loadCommandContributors, UsageModal } from './app/overlayChunks'
/** The activity center's producers, loaded after the first frame. */
const loadActivitySources = () => import('./app/ActivitySources')
const AgentConfigModal = lazyFrom(chunk(() => import('./components/Agents/AgentConfigModal')), (m) => m.AgentConfigModal)
const DesignSystemPage = lazyFrom(chunk(() => import('./components/DesignSystem/DesignSystemPage')), (m) => m.DesignSystemPage)
const DelegatedWorkDialog = lazyFrom(chunk(() => import('./components/Delegation/DelegatedWorkDialog')), m => m.DelegatedWorkDialog)
const ProviderAccountsPanel = lazyFrom(chunk(() => import('./components/Threads/ProviderAccountsPanel')), m => m.ProviderAccountsPanel)
const AddThreadProjectDialog = lazyFrom(chunk(() => import('./components/Threads/ThreadDialogs')), m => m.AddThreadProjectDialog)
const SlashOverlay = lazyFrom(chunk(() => import('./components/SlashOverlay/SlashOverlay')), m => m.SlashOverlay)
const ContainersPanel = lazyFrom(chunk(() => import('./components/Containers/ContainersPanel')), (m) => m.ContainersPanel)
import { useBackgroundStore } from './store/background.store'
import { useMcpStore } from './store/mcp.store'
import { useSkillStore } from './store/skill.store'
import { useSlashDispatcher } from './lib/useSlashDispatcher'
import { useAccountStore } from './store/account.store'
import { useThreadStore, warmThreadList } from './store/thread.store'
import { useNewConversationTarget } from './store/new-conversation-target.store'
import { openAgentPreview, type AgentPreviewApp } from './app/agentPreview'
import { useNavigationPrefs } from './store/navigation-prefs.store'
import { CODE_SIDEBAR_CHUNK, Sidebar } from './app/codeSidebar'
import type { WizardLaunchInput } from './components/Workspace/NewWorkspaceModal'
const NewWorkspaceModal = lazyFrom(chunk(() => import('./components/Workspace/NewWorkspaceModal')), (m) => m.NewWorkspaceModal)
const WORKSPACE_SURFACE_CHUNK = chunk(() => import('./components/Workspace/WorkspaceSurface'))
const WorkspaceSurface = lazyFrom(WORKSPACE_SURFACE_CHUNK, (m) => m.WorkspaceSurface)
const NO_WORKSPACE_START_CHUNK = chunk(() => import('./components/Onboarding/NoWorkspaceStart'))
const NoWorkspaceStart = lazyFrom(NO_WORKSPACE_START_CHUNK, (m) => m.NoWorkspaceStart)
// The MCP servers dialog's host is a chunk of its own, warmed after first paint together with the dialog's chunk, so
// the entry carries only these two lines (OXE-56). Both render through lazyFrom: once warmed, the dialog opens in the
// same commit (OXE-39).
const MCP_HOST_CHUNK = chunk(() => import('./components/MCP/McpHost'))
const McpPanelHost = lazyFrom(MCP_HOST_CHUNK, (m) => m.McpPanelHost)
import { AgentHooksPromptHost } from './components/AgentSessions/AgentHooksPromptHost'
import './components/Threads/ThreadView.css'
import { AppStatusBar } from './components/Workspace/AppStatusBar'
const SchedulesHost = lazyFrom(chunk(() => import('./components/Schedules/SchedulesHost')), m => m.SchedulesHost)
import { NextAttentionHost } from './components/Attention/NextAttentionHost'
import { registerAttentionSummaryLoad } from './store/activity.feed'
import { isUsageProvider } from './components/Workspace/usageProviders'
const UpdateChips = lazyFrom(chunk(() => import('./app/UpdateChips')), m => m.UpdateChips)
import { syncThreadChanges } from './app/threadChangeSync'
import { useAgentStore } from './store/agent.store'
// The editor's store is not in the entry (OXE-105): it arrives with the first editor, or right after first paint.
const EDITOR_STORE_CHUNK = chunk(() => import('./store/editor.store'))
import { useTerminalStore } from './store/terminal.store'
import { useUIStore } from './store/ui.store'
import { selectActiveWorkspace, useWorkspaceStore } from './store/workspace.store'
import { usePaneLayoutStore } from './store/pane-layout.store'
import { selectWorkspacesToEvict } from './components/Terminal/webglBudget'
import { useSettingsStore, VISITED_WORKSPACES_CAP_DEFAULT } from './store/settings.store'
import { useIntegrationStore } from './store/integration.store'
import { useWorktreeStore } from './store/worktree.store'
import { useAgentHookStatus } from './hooks/useAgentHookStatus'
import { startToolOutputCuts } from './store/tool-output-cut.store'
import { activateNotification, startNotificationPreferenceSync } from './app/desktopNotifications'
import { useThreadShortcuts } from './hooks/useThreadShortcuts'
import { onThreadOpenInCode, type OpenThreadInCodeTarget } from './components/Threads/threadMoreActions'
import { setKeyboardView, useKeybindings, type AppView } from './keyboard/keybindings'
import { useTerminalPrefsStore, TERMINAL_PREFS_DEFAULTS, FONT_SIZE_MIN, FONT_SIZE_MAX } from './store/terminal-prefs.store'
const RemotePairingHost = lazyFrom(chunk(() => import('./components/Remote/RemotePairingHost')), m => m.RemotePairingHost)
const McpUiLaunchHost = lazyFrom(chunk(() => import('./app/McpUiLaunchHost')), m => m.McpUiLaunchHost)
const AgentStudioCanvas = lazyFrom(chunk(() => import('./components/OxeAgents/AgentStudioCanvas')), m => m.AgentStudioCanvas)
/** macOS keeps its native application menu; Windows/Linux draw it in the title bar. */
// Like the palette, the menu bar waits for the command lists (T52) so it never opens short.
const AppMenuBar = lazyFrom(chunk(() => Promise.all([import('./components/Navigation/AppMenuBar'), loadCommandContributors()])), ([module]) => module.AppMenuBar)
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
export function App(): ReactElement {
  const { t } = useTranslation()
  const appVersion = window.oxe?.app?.version ?? 'dev'
  const [applicationView, setApplicationView] = useState<AppView>(startAppView)
  const [delegatedWorkOpen, setDelegatedWorkOpen] = useState(false)
  const [delegationTarget, setDelegationTarget] = useState<{ workspaceId: string; taskId: string } | null>(null)
  const [hasOpenedThread, setHasOpenedThread] = useState(() => applicationView === 'thread')
  const [firstRunExited, setFirstRunExited] = useState(false)
  const firstRunDismissed = useNavigationPrefs(state => state.firstRun.dismissed)
  const firstRunLaunch = useFirstRunLaunch()
  // The view switches when the next view is ready; until then the current one stays and the button is busy (F7.2).
  const viewSwitch = useViewSwitch(applicationView, mode => { setFirstRunExited(true); if (mode === 'thread') setHasOpenedThread(true); rememberAppView(mode); setApplicationView(mode) })
  const rawSelectMode = viewSwitch.select
  const selectMode = useCallback((mode: AppView) => {
    if (mode !== 'thread') useUIStore.getState().closeOxeAgents()
    if (mode === 'thread' && !hasOpenedThread) requestAnimationFrame(() => { setTimeout(warmThreadList, 0) })
    // Choosing the view on screen while another is still on its way cancels that switch: the latest choice wins. Returning
    // early here dropped the click, and the pending switch then committed (OxeChat then OxeCode within ~300 ms landed in
    // OxeChat; OXE-103, the e2e that kept failing on thread-view.spec.ts:310).
    if (mode === applicationView) { setFirstRunExited(true); if (mode === 'thread') setHasOpenedThread(true); rememberAppView(mode) }
    rawSelectMode(mode)
  }, [applicationView, hasOpenedThread, rawSelectMode])
  useModeActions(selectMode); useOpenThreadListener(selectMode)
  // A schedule's run opened a conversation: the way to it from the notice and from the Schedules dialog.
  const openScheduledThread = useCallback((threadId: string) => { selectMode('thread'); void useThreadStore.getState().load().then(() => useThreadStore.getState().select(threadId)) }, [selectMode])
  // A conversation's Terminal tab opens one of its panes here: OxeCode, the pane's workspace, the pane focused.
  useEffect(() => {
    const open = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId?: string; workspaceId?: string }>).detail
      if (!detail?.paneId || !detail.workspaceId) return
      const { paneId, workspaceId } = detail
      void useWorkspaceStore.getState().setActiveWorkspace(workspaceId).then(() => {
        useUIStore.getState().setMaximizedPane(null)
        useUIStore.getState().setActivePane(paneId)
        useTerminalStore.getState().setActivePaneId(paneId)
        selectMode('code')
        requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('oxe:focus-pane', { detail: { paneId } })))
      })
    }
    window.addEventListener('oxe:open-pane', open)
    return () => window.removeEventListener('oxe:open-pane', open)
  }, [selectMode])
  const [isThreadProjectOpen, setThreadProjectOpen] = useState(false)
  const appThread = useAppThread(), commandSnapshot = useCommandSnapshot(), newConversationRoot = useNewConversationTarget(state => state.rootPath)
  const threadSelection = useThreadStore(state => state.selectedId)
  const threadDraft = useThreadDraft(selectMode)
  const codeSidebarWidth = useNavigationPrefs(state => state.width)
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [containersOpen, setContainersOpen] = useState(false)
  const { activeWorkspaceId, bootstrap, closePane, closeWorkspace, createWorkspace, error, isLoading, loadShellProfiles, setActiveWorkspace, shellProfiles, splitPane, updateGitHubState, updateReviewState, updateEditorState, updateBackgroundState, updateWorktreeState, updateSettings, workspaces } = useWorkspaceStore(useShallow((state) => ({
    activeWorkspaceId: state.activeWorkspaceId, bootstrap: state.bootstrap, closePane: state.closePane, closeWorkspace: state.closeWorkspace, createWorkspace: state.createWorkspace, error: state.error, isLoading: state.isLoading, loadShellProfiles: state.loadShellProfiles, setActiveWorkspace: state.setActiveWorkspace, shellProfiles: state.shellProfiles, splitPane: state.splitPane, updateGitHubState: state.updateGitHubState, updateReviewState: state.updateReviewState, updateEditorState: state.updateEditorState, updateBackgroundState: state.updateBackgroundState, updateWorktreeState: state.updateWorktreeState, updateSettings: state.updateSettings, workspaces: state.workspaces
  })))
  useEffect(() => { void EDITOR_STORE_CHUNK.load().catch(() => undefined); void CODE_SIDEBAR_CHUNK.load().catch(() => undefined) }, [])
  const getTerminalStatus = useTerminalStore((state) => state.getStatus)
  const setPendingCommand = useTerminalStore((state) => state.setPendingCommand)
  const setActiveTerminalPaneId = useTerminalStore((state) => state.setActivePaneId)
  const removeTerminalPane = useTerminalStore((state) => state.removePane)
  const markPaneDetached = useTerminalStore((state) => state.markDetached)
  const activeWorkspace = useWorkspaceStore(selectActiveWorkspace)
  const {
    closeNewWorkspace,
    closeWorkspaceSettings,
    activePaneId,
    isCommandMenuOpen,
    openCommandMenu,
    closeCommandMenu,
    isUsageOpen,
    openUsage,
    closeUsage,
    isSettingsOpen,
    oxequerySidebarCollapsed, collapsedSidebars,
    isNewWorkspaceOpen,
    isWorkspaceSettingsOpen,
    slashOverlayPaneId,
    isMcpPanelOpen,
    webPreviewOpenByWorkspace,
    isIntegrationPanelOpen,
    openSlashOverlay,
    closeSlashOverlay,
    openMcpPanel,
    closeMcpPanel,
    isSearchPanelOpen, openSearchPanel, closeSearchPanel, isHttpCallsPanelOpen, toggleHttpCallsPanel, isAndroidPanelOpen, toggleAndroidPanel, isOxeAgentsOpen, threadSidebarTab,
    openWebPreview,
    closeWebPreview,
    openIntegrationPanel,
    closeIntegrationPanel,
    maximizedPaneId,
    setActivePane,
    openNewWorkspace,
    setMaximizedPane,
    toggleSettings,
    toggleSidebar, toggleOxeQuerySidebar
  } = useUIStore(useShallow((state) => ({
    closeNewWorkspace: state.closeNewWorkspace,
    closeWorkspaceSettings: state.closeWorkspaceSettings,
    activePaneId: state.activePaneId,
    isCommandMenuOpen: state.isCommandMenuOpen,
    openCommandMenu: state.openCommandMenu,
    closeCommandMenu: state.closeCommandMenu,
    isUsageOpen: state.isUsageOpen,
    openUsage: state.openUsage,
    closeUsage: state.closeUsage,
    isSettingsOpen: state.isSettingsOpen,
    oxequerySidebarCollapsed: state.oxequerySidebarCollapsed, collapsedSidebars: state.collapsedSidebars,
    isNewWorkspaceOpen: state.isNewWorkspaceOpen,
    isWorkspaceSettingsOpen: state.isWorkspaceSettingsOpen,
    slashOverlayPaneId: state.slashOverlayPaneId,
    isMcpPanelOpen: state.isMcpPanelOpen,
    webPreviewOpenByWorkspace: state.webPreviewOpenByWorkspace,
    isIntegrationPanelOpen: state.isIntegrationPanelOpen,
    openSlashOverlay: state.openSlashOverlay, closeSlashOverlay: state.closeSlashOverlay, openMcpPanel: state.openMcpPanel, closeMcpPanel: state.closeMcpPanel,
    isSearchPanelOpen: state.isSearchPanelOpen, openSearchPanel: state.openSearchPanel, closeSearchPanel: state.closeSearchPanel,
    isHttpCallsPanelOpen: state.isHttpCallsPanelOpen, toggleHttpCallsPanel: state.toggleHttpCallsPanel, isAndroidPanelOpen: state.isAndroidPanelOpen, toggleAndroidPanel: state.toggleAndroidPanel, isOxeAgentsOpen: state.isOxeAgentsOpen, threadSidebarTab: state.threadSidebarTab,
    openWebPreview: state.openWebPreview,
    closeWebPreview: state.closeWebPreview,
    openIntegrationPanel: state.openIntegrationPanel,
    closeIntegrationPanel: state.closeIntegrationPanel,
    maximizedPaneId: state.maximizedPaneId,
    setActivePane: state.setActivePane,
    openNewWorkspace: state.openNewWorkspace,
    setMaximizedPane: state.setMaximizedPane,
    toggleSettings: state.toggleSettings,
    toggleSidebar: state.toggleSidebar, toggleOxeQuerySidebar: state.toggleOxeQuerySidebar
  })))
  useEffect(() => { if (isNewWorkspaceOpen || activeWorkspace) { void WORKSPACE_SURFACE_CHUNK.load(); void NO_WORKSPACE_START_CHUNK.load(); void import('./components/Workspace/usageChunk').then(m => m.USAGE_CHUNK.load()) } }, [isNewWorkspaceOpen, activeWorkspace])
  const {
    allProfiles: agentProfiles,
    readiness: agentReadiness,
    isDiscovering,
    discover,
    loadProfiles,
    loadReadiness,
    updateProfile,
    createProfile,
    deleteProfile
  } = useAgentStore(useShallow((state) => ({
    allProfiles: state.allProfiles,
    readiness: state.readiness,
    isDiscovering: state.isDiscovering,
    discover: state.discover,
    loadProfiles: state.loadProfiles,
    loadReadiness: state.loadReadiness,
    updateProfile: state.updateProfile,
    createProfile: state.createProfile,
    deleteProfile: state.deleteProfile
  })))
  const visitedWorkspacesCap = useSettingsStore((s) => s.visitedWorkspacesCap)
  const integrationGroups = useIntegrationStore((state) => state.groups)
  const [configuredAgent, setConfiguredAgent] = useState<AgentProfile | null>(null)
  const [delegationNotice, setDelegationNotice] = useState<{ workspaceId: string; taskId: string } | null>(null)
  const [isDesignSystemOpen, setDesignSystemOpen] = useState(false)
  const [appNotice, setAppNotice] = useState<string | null>(null)
  const [commandBarOpen, setCommandBarOpen] = useState(false)
  const [visitedWorkspaceIds, setVisitedWorkspaceIds] = useState<string[]>([])
  const visitedWorkspaceIdsRef = useRef(visitedWorkspaceIds)
  visitedWorkspaceIdsRef.current = visitedWorkspaceIds
  const workspacesRef = useRef(workspaces)
  workspacesRef.current = workspaces
  useEffect(() => {
    if (!activeWorkspaceId) return
    const frame = window.requestAnimationFrame(() => setVisitedWorkspaceIds((prev) => {
      const without = prev.filter((id) => id !== activeWorkspaceId)
      return [...without, activeWorkspaceId]
    }))
    return () => window.cancelAnimationFrame(frame)
  }, [activeWorkspaceId])
  useEffect(() => {
    if (!activeWorkspaceId || applicationView !== 'code') return
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('oxe:workspace-activated', {
          detail: { workspaceId: activeWorkspaceId }
        }))
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [activeWorkspaceId, applicationView])
  useEffect(() => {
    const trim = (): void => {
      const current = visitedWorkspaceIdsRef.current
      const paneCountOf = (workspaceId: string): number =>
        workspacesRef.current.find((item) => item.id === workspaceId)?.panes.length ?? 0
      const evictedWorkspaceIds = selectWorkspacesToEvict(
        current,
        paneCountOf,
        activeWorkspaceId,
        Math.max(1, visitedWorkspacesCap || VISITED_WORKSPACES_CAP_DEFAULT)
      )
      if (evictedWorkspaceIds.length === 0) return
      const evicted = new Set(evictedWorkspaceIds)
      for (const workspaceId of evictedWorkspaceIds) {
        const workspace = workspacesRef.current.find((item) => item.id === workspaceId)
        for (const pane of workspace?.panes ?? []) {
          markPaneDetached(pane.id)
        }
      }
      setVisitedWorkspaceIds((prev) => prev.filter((id) => !evicted.has(id)))
    }

    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (idleWindow.requestIdleCallback) {
      const id = idleWindow.requestIdleCallback(trim, { timeout: 750 })
      return () => idleWindow.cancelIdleCallback?.(id)
    }
    const timer = window.setTimeout(trim, 250)
    return () => window.clearTimeout(timer)
  }, [activeWorkspaceId, markPaneDetached, visitedWorkspaceIds.length, visitedWorkspacesCap])

  // The MCP servers dialog (its host, then its own chunk) warms after first paint, so its first open renders at once
  // (OXE-39). Loading is remembered (src/lib/chunk.ts): a second run of this effect only finds it there.
  useEffect(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => { MCP_HOST_CHUNK.load().then(m => m.preloadMcpPanel(), () => undefined) }))
  }, [])

  const notePaneActivity = useTerminalStore((state) => state.noteBackgroundActivity)
  const setPaneShellCommand = useTerminalStore((state) => state.setShellCommand)
  useEffect(() => {
    const unsubscribes = workspaces.flatMap((workspace) =>
      workspace.panes.map((pane) =>
        window.oxe.terminal.onActivity?.(pane.id, (event) => {
          if (event.command) setPaneShellCommand(pane.id, event.command)
          if (event.bytes > 0) notePaneActivity(pane.id, event.at)
        }) ?? (() => undefined)
      )
    )
    return () => { for (const off of unsubscribes) off() }
  }, [notePaneActivity, setPaneShellCommand, workspaces])
  const activePane = activeWorkspace?.panes.find((pane) => pane.id === activePaneId) ?? activeWorkspace?.panes[0] ?? null
  const slashPane = slashOverlayPaneId ? activeWorkspace?.panes.find((pane) => pane.id === slashOverlayPaneId) ?? null : null
  const skills = useSkillStore((s) => s.skills)
  const dispatchSlashCommand = useSlashDispatcher({ workspace: activeWorkspace ?? null, pane: slashPane })

  useEffect(() => {
    registerAttentionSummaryLoad(bootstrap())
  }, [bootstrap])

  useEffect(() => {
    void loadProfiles()
    void loadReadiness()
    void useSkillStore.getState().refresh()
    void useMcpStore.getState().load(null)
    void useIntegrationStore.getState().load(null)
    if (window.oxe?.thread?.projects) void useThreadStore.getState().loadProjects()
    const unsubscribe = useBackgroundStore.getState().subscribe()
    const unsubscribeSkills = useSkillStore.getState().subscribe()
    const unsubscribeMcp = useMcpStore.getState().subscribe()
    return () => { unsubscribe(); unsubscribeSkills(); unsubscribeMcp() }
  }, [loadProfiles, loadReadiness])

  useEffect(() => {
    if (!activeWorkspace) return
    const timer = window.setTimeout(() => {
      void useSkillStore.getState().refresh(activeWorkspace.rootPath)
      void useMcpStore.getState().load(activeWorkspace.id)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [activeWorkspace?.id, activeWorkspace?.rootPath])

  useEffect(() => {
    if (!activeWorkspaceId) return
    const timer = window.setTimeout(() => {
      void useBackgroundStore.getState().loadJobs(activeWorkspaceId)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [activeWorkspaceId])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setActiveTerminalPaneId(activePane?.id ?? null))
    return () => window.cancelAnimationFrame(frame)
  }, [activePane?.id, setActiveTerminalPaneId])

  // What an agent asks for comes to the front (OXE-109): the listeners read the view and workspace on screen now.
  const agentPanelApp = useRef<AgentPreviewApp>({ view: applicationView, activeWorkspaceId, showCode: () => selectMode('code'), activateWorkspace: id => { void setActiveWorkspace(id) } })
  useEffect(() => { agentPanelApp.current = { view: applicationView, activeWorkspaceId, showCode: () => selectMode('code'), activateWorkspace: id => { void setActiveWorkspace(id) } } })
  useEffect(() => {
    const api = window.oxe?.mcpInternal
    if (!api) return
    return api.onWebPreview((event) => openAgentPreview(event, agentPanelApp.current))
  }, [])
  useEffect(() => {
    const android = window.oxe?.android
    if (!android?.onOpenPanel) return
    return android.onOpenPanel((request) => {
      const app = agentPanelApp.current
      if (app.view !== 'code') app.showCode()
      if (request.workspaceId && app.activeWorkspaceId !== request.workspaceId) app.activateWorkspace(request.workspaceId)
      useUIStore.getState().openAndroidPanel()
    })
  }, [])

  useEffect(() => {
    const api = window.oxe?.mcpInternal
    if (!api) return
    const unsubscribe = api.onWorktreeChanged((event) => {
      void useWorktreeStore.getState().refresh(event.workspaceId, event.rootPath)
    })
    return unsubscribe
  }, [])

  useEffect(() => { void import('./app/voiceRemovedNotice').then(m => m.showVoiceRemovedNotice(), () => {}) }, [])

  useEffect(() => {
    const api = window.oxe?.delegation
    const onOpenDelegations = (e: Event) => {
      const detail = (e as CustomEvent<{ workspaceId?: string; taskId?: string }>).detail
      if (detail?.workspaceId) setDelegationTarget(detail.taskId ? { workspaceId: detail.workspaceId, taskId: detail.taskId } : { workspaceId: detail.workspaceId, taskId: '' })
      setDelegatedWorkOpen(true)
    }
    window.addEventListener('oxe:open-delegations', onOpenDelegations)
    if (!api) return () => window.removeEventListener('oxe:open-delegations', onOpenDelegations)
    let revision = 0
    const off = api.onChanged(event => {
      if (event.taskId) setDelegationNotice(event)
      const requested = ++revision
      void window.oxe.workspace.list().then(workspaces => {
        if (requested === revision) useWorkspaceStore.setState({ workspaces })
      }).catch(() => {})
    })
    return () => { off(); window.removeEventListener('oxe:open-delegations', onOpenDelegations) }
  }, [])

  const activitySources = useDeferredModule(loadActivitySources, () => t('deferred.activityMissing', { ns: 'common' }))
  useAgentHookStatus()
  useEffect(() => startToolOutputCuts(), [])

  useEffect(() => {
    const api = window.oxe?.notifications
    if (!api) return
    return api.onActivate(target => activateNotification(target, {
      activeWorkspaceId: useWorkspaceStore.getState().activeWorkspaceId,
      showCode: () => selectMode('code'),
      showThread: id => { setFirstRunExited(true); setHasOpenedThread(true); setApplicationView('thread'); void useThreadStore.getState().select(id) },
      activateWorkspace: id => { void setActiveWorkspace(id) },
      setActivePane: id => { useUIStore.getState().setActivePane(id); setActiveTerminalPaneId(id) }
    }))
  }, [selectMode, setActiveWorkspace, setActiveTerminalPaneId])
  useEffect(() => startNotificationPreferenceSync(), [])

  const handleLaunch = async (input: WizardLaunchInput): Promise<void> => {
    const knownIds = new Set(useWorkspaceStore.getState().workspaces.map((workspace) => workspace.id))
    const workspace = await firstRunLaunch.create(showFirstRun, () => createWorkspace({ rootPath: input.rootPath, layoutPreset: input.layoutPreset, defaultShellProfileId: input.defaultShellProfileId, autoStart: true, agentBindings: input.agentBindings }))
    if (!knownIds.has(workspace.id)) input.agentSlots.forEach((cmd, i) => { if (cmd && workspace.panes[i]) setPendingCommand(workspace.panes[i].id, cmd) })
    if (!showFirstRun) { setFirstRunExited(true); rememberAppView('code'); setApplicationView('code') }
    window.requestAnimationFrame(() => closeNewWorkspace())
  }

  const handleClosePane = (paneId: string): void => {
    const owner = workspaces.find((ws) => ws.panes.some((pane) => pane.id === paneId))
    void closePane(paneId).then(() => {
      removeTerminalPane(paneId)
      if (owner) usePaneLayoutStore.getState().remove(owner.id, paneId)
    })
  }

  const handleCloseWorkspace = (workspaceId: string): void => {
    const workspace = workspaces.find((item) => item.id === workspaceId)
    for (const pane of workspace?.panes ?? []) removeTerminalPane(pane.id)
    // Its tabs are persisted, so they are cleared even when the store arrives only now.
    const editor = EDITOR_STORE_CHUNK.get()
    if (editor) editor.useEditorStore.getState().clearEditor(workspaceId)
    else void EDITOR_STORE_CHUNK.load().then(module => module.useEditorStore.getState().clearEditor(workspaceId), () => undefined)
    closeWebPreview(workspaceId)
    useUIStore.getState().setPendingWebPreview(workspaceId, null)
    setVisitedWorkspaceIds((prev) => prev.filter((id) => id !== workspaceId))
    void closeWorkspace(workspaceId)
  }

  const toggleEditor = (): void => {
    if (!activeWorkspace) return
    void updateEditorState({
      workspaceId: activeWorkspace.id,
      editorVisible: !activeWorkspace.editorVisible,
      editorExpanded: activeWorkspace.editorVisible ? false : activeWorkspace.editorExpanded
    })
  }

  const toggleGitHubPanel = (): void => {
    if (!activeWorkspace) return
    void updateGitHubState({
      workspaceId: activeWorkspace.id,
      githubPanelVisible: !activeWorkspace.githubPanelVisible,
      githubPanelExpanded: activeWorkspace.githubPanelVisible ? false : activeWorkspace.githubPanelExpanded
    })
  }

  const toggleReviewPanel = (): void => {
    if (!activeWorkspace) return
    void updateReviewState({
      workspaceId: activeWorkspace.id,
      reviewPanelVisible: !activeWorkspace.reviewPanelVisible,
      reviewPanelExpanded: activeWorkspace.reviewPanelVisible ? false : activeWorkspace.reviewPanelExpanded
    })
  }

  const toggleBackgroundPanel = (): void => {
    if (!activeWorkspace) return
    void updateBackgroundState({
      workspaceId: activeWorkspace.id,
      backgroundPanelVisible: !activeWorkspace.backgroundPanelVisible,
      backgroundPanelExpanded: activeWorkspace.backgroundPanelVisible ? false : activeWorkspace.backgroundPanelExpanded
    })
  }

  const toggleWorktreePanel = (): void => {
    if (!activeWorkspace) return
    void updateWorktreeState({
      workspaceId: activeWorkspace.id,
      worktreePanelVisible: !activeWorkspace.worktreePanelVisible,
      worktreePanelExpanded: activeWorkspace.worktreePanelVisible ? false : activeWorkspace.worktreePanelExpanded
    })
  }

  const toggleSearchPanel = (): void => { if (isSearchPanelOpen) closeSearchPanel(); else openSearchPanel() }

  const toggleWebPreviewPanel = (): void => {
    if (!activeWorkspaceId) return
    if (webPreviewOpenByWorkspace[activeWorkspaceId]) closeWebPreview(activeWorkspaceId)
    else openWebPreview(activeWorkspaceId)
  }

  const splitWorkspacePane = useCallback((workspaceId: string, paneId: string, direction: 'vertical' | 'horizontal'): void => {
    if (!useUIStore.getState().splitLayoutEnabled) {
      void splitPane(paneId, direction).catch(cause => { void splitRefusal().then(m => m.reportSplitRefused(cause)) })
      return
    }
    const size = layoutPaneSize(usePaneLayoutStore.getState().trees[workspaceId] ?? null, paneId, splitGridSize()) ?? paneSize(paneId)
    if (size && !splitHasRoom(size, direction)) {
      void splitRefusal().then(m => m.reportSplitTooSmall(splitHalf(size, direction)))
      return
    }

    const treeDirection = direction === 'vertical' ? 'horizontal' : 'vertical'
    usePaneLayoutStore.getState().reserveSplit(workspaceId, paneId, treeDirection)
    void useWorkspaceStore.getState().createPane(workspaceId)
      .then((newPaneId) => {
        usePaneLayoutStore.getState().split(workspaceId, paneId, newPaneId, treeDirection)
      })
      .catch((cause: unknown) => {
        usePaneLayoutStore.getState().cancelReservedSplit(workspaceId, paneId, treeDirection)
        setAppNotice(humanizeError(cause, t('app.notice.splitFailed')))
      })
  }, [splitPane, t])

  const splitActivePane = useCallback((direction: 'vertical' | 'horizontal'): void => {
    if (!activeWorkspace || !activePane) return
    splitWorkspacePane(activeWorkspace.id, activePane.id, direction)
  }, [activePane, activeWorkspace, splitWorkspacePane])

  const toggleActivePaneMaximize = (): void => {
    if (!activePane) return
    setMaximizedPane(maximizedPaneId === activePane.id ? null : activePane.id)
  }

  const runCommandInTerminal = async (command: string): Promise<void> => {
    const terminalPanes = activeWorkspace?.panes.filter((pane) => pane.type === 'terminal') ?? []
    const runningPane = terminalPanes.find((pane) => getTerminalStatus(pane.id).status === 'running') ?? null
    const targetPane = activePane?.type === 'terminal' ? activePane : runningPane ?? terminalPanes[0] ?? null
    if (!targetPane) {
      setAppNotice(t('app.notice.noTerminal'))
      return
    }
    setActivePane(targetPane.id)
    const terminalStatus = getTerminalStatus(targetPane.id).status
    if (terminalStatus !== 'running' && terminalStatus !== 'starting') {
      await window.oxe.terminal.start({ paneId: targetPane.id, workspaceId: targetPane.workspaceId })
    }
    await window.oxe.terminal.write({ paneId: targetPane.id, data: `${command}\r` })
  }

  const newWorkspaceOpenerRef = useRef<HTMLElement | null>(null)
  const openNewWorkspaceFromUI = (): void => {
    newWorkspaceOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    openNewWorkspace()
  }

  const threadProjects = useThreadStore(state => state.projects)
  const threadProjectsState = useThreadStore(state => state.projectsState)
  const threadListLoaded = useThreadStore(state => state.listLoaded)
  const hasVisibleThreads = useThreadStore(state => state.threads.some(item => !item.archived))
  const defaultNewProject = !threadSelection && threadListLoaded && !hasVisibleThreads
    ? threadProjects.find(item => !item.hidden)
    : undefined
  const activeDraftProjectId = threadDraft.projectId !== undefined ? threadDraft.projectId : defaultNewProject?.projectId
  const threadProject = threadProjects.find(project => project.projectId === appThread?.projectId)
  const accountWorkspaceId = resolveAccountWorkspaceId(threadProjects, appThread)
  // First run starts on a profile with nothing in it. Picking the folder (step 1) adds a project, so once it has
  // started it stays until the person leaves it (a mode, the first conversation): step 1's project or workspace does not end it.
  const firstRunStarted = useRef(false)
  const firstRunOpen = !firstRunDismissed && !firstRunExited && !hasRememberedAppView()
  // A restart is not an empty profile until the project catalog is read as empty (OXE-77).
  const firstRun = firstRunGate({ isLoading, firstRunOpen, hasWorkspace: workspaces.length > 0, madeInFirstRun: firstRunLaunch.kept, projectsState: threadProjectsState, projectCount: threadProjects.length, started: firstRunStarted.current })
  if (firstRun.start) firstRunStarted.current = true
  const showFirstRun = firstRun.show
  const openContainerConversation = useCallback((id: string): void => {
    setContainersOpen(false)
    setFirstRunExited(true)
    setHasOpenedThread(true)
    rememberAppView('thread')
    setApplicationView('thread')
    void useThreadStore.getState().select(id)
  }, [])

  // Code's side panels: core engineering panels in the bar; niche tools grouped under "+ Mais ferramentas".
  const panelToggles = useRef<Record<string, () => void>>({}); panelToggles.current = { changes: toggleReviewPanel, browser: toggleWebPreviewPanel, git: toggleGitHubPanel, files: toggleEditor, schedules: () => useUIStore.getState().openSchedules('review'), search: toggleSearchPanel, worktrees: toggleWorktreePanel, httpCalls: toggleHttpCallsPanel, android: toggleAndroidPanel, integration: openIntegrationPanel }
  const codePanelItems: WorkbenchPanelItem[] = useMemo(() => activeWorkspace ? [
    { id: 'changes', active: activeWorkspace.reviewPanelVisible === true, onToggle: () => panelToggles.current.changes() },
    { id: 'files', active: activeWorkspace.editorVisible === true, onToggle: () => panelToggles.current.files() },
    { id: 'browser', active: webPreviewOpenByWorkspace[activeWorkspace.id] === true, onToggle: () => panelToggles.current.browser() },
    { id: 'git', active: activeWorkspace.githubPanelVisible === true, onToggle: () => panelToggles.current.git() },
    { id: 'schedules', active: false, onToggle: () => panelToggles.current.schedules() },
    { id: 'search', active: isSearchPanelOpen, onToggle: () => panelToggles.current.search() },
    { id: 'worktrees', active: activeWorkspace.worktreePanelVisible === true, onToggle: () => panelToggles.current.worktrees() },
    { id: 'httpCalls', active: isHttpCallsPanelOpen, niche: true, onToggle: () => panelToggles.current.httpCalls() },
    { id: 'android', active: isAndroidPanelOpen, niche: true, onToggle: () => panelToggles.current.android() },
    { id: 'containers', active: containersOpen, niche: true, onToggle: () => setContainersOpen(open => !open) },
    { id: 'integration', active: isIntegrationPanelOpen, niche: true, onToggle: () => panelToggles.current.integration() }
  ] : [], [activeWorkspace, webPreviewOpenByWorkspace, isSearchPanelOpen, isHttpCallsPanelOpen, isAndroidPanelOpen, containersOpen, isIntegrationPanelOpen])

  const toolHandlers: Partial<Record<ToolId, () => void>> = {
    integration: openIntegrationPanel, github: toggleGitHubPanel, worktrees: toggleWorktreePanel, search: toggleSearchPanel,
    'web-preview': toggleWebPreviewPanel, background: toggleBackgroundPanel, mcp: openMcpPanel,
    editor: toggleEditor, review: toggleReviewPanel, 'http-calls': toggleHttpCallsPanel, android: toggleAndroidPanel, slash: () => { if (activePane) openSlashOverlay(activePane.id) }
  }

  // Palette and menu commands live in src/commands/*.commands.ts. They load after the first frame (T52): only the lazy
  // palette and menu bar read them, and shortcuts never go through them.
  const commandContributors = useDeferredModule(loadCommandContributors)
  const codeCommandContext: CodeCommandContext = { applicationView, activeWorkspace, activePane, toolHandlers, openNewWorkspace: openNewWorkspaceFromUI, showCode: () => selectMode('code'),
    openTools: { editor: activeWorkspace?.editorVisible, github: activeWorkspace?.githubPanelVisible, review: activeWorkspace?.reviewPanelVisible, background: activeWorkspace?.backgroundPanelVisible, worktrees: activeWorkspace?.worktreePanelVisible, search: isSearchPanelOpen, 'http-calls': isHttpCallsPanelOpen, android: isAndroidPanelOpen, 'web-preview': activeWorkspace ? webPreviewOpenByWorkspace[activeWorkspace.id] : false },
    splitActivePane, toggleActivePaneMaximize, openDesignSystem: () => setDesignSystemOpen(true) }
  const commandActions = useContributedCommands()
  const openThreadInCode = async (target: OpenThreadInCodeTarget): Promise<void> => {
    const { openThreadInCode: run } = await import('./app/openThreadInCode')
    await run(target, { setFirstRunExited, setApplicationView })
  }
  useEffect(() => onThreadOpenInCode(target => { void openThreadInCode(target) }))
  useEffect(() => { setKeyboardView(applicationView); setShownView(applicationView) }, [applicationView])
  const terminalPane = activePane?.type === 'terminal' ? activePane : null
  const zoomTerminal = (delta: 1 | -1 | 0): void => {
    const store = useTerminalPrefsStore.getState()
    const next = delta === 0 ? TERMINAL_PREFS_DEFAULTS.fontSize : store.global.fontSize + delta
    store.setGlobal({ fontSize: Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, next)) })
  }
  useEffect(() => { if (!isOxeAgentsOpen) return; const ui = useUIStore.getState(); if (ui.threadSidebarTab !== 'agents') ui.setThreadSidebarTab('agents'); if (applicationView !== 'thread') selectMode('thread'); ui.closeOxeAgents() }, [isOxeAgentsOpen, applicationView, selectMode])
  useKeybindings({
    'commandBar.open': () => setCommandBarOpen(true), 'palette.open': openCommandMenu, 'palette.search': openCommandMenu, 'settings.open': () => { if (!isSettingsOpen) toggleSettings() }, 'sidebar.toggle': () => { if (isDataView(applicationView)) toggleOxeQuerySidebar(); else toggleSidebar(applicationView === 'thread' ? 'thread' : 'code') },
    'code.changes': toggleReviewPanel, 'code.browser': toggleWebPreviewPanel, 'code.files': toggleEditor,
    'code.splitLayout': () => useUIStore.getState().toggleSplitLayout(),
    'code.search': () => { const ui = useUIStore.getState(); if (ui.isSearchPanelOpen) ui.closeSearchPanel(); else ui.openSearchPanel() },
    'pane.splitRight': () => splitActivePane('vertical'), 'pane.splitDown': () => splitActivePane('horizontal'), 'pane.maximize': toggleActivePaneMaximize,
    'terminal.restart': () => terminalPane ? void window.oxe.terminal.restart({ paneId: terminalPane.id }) : false,
    'terminal.slash': () => terminalPane ? openSlashOverlay(terminalPane.id) : false,
    'terminal.zoomIn': () => terminalPane ? zoomTerminal(1) : false, 'terminal.zoomOut': () => terminalPane ? zoomTerminal(-1) : false,
    'terminal.zoomReset': () => terminalPane ? zoomTerminal(0) : false
  })

  const threadRuntimeActive = hasOpenedThread
  useEffect(() => {
    if (!threadRuntimeActive) return
    void useThreadStore.getState().load()
    if (useThreadStore.getState().projects.length === 0) void useThreadStore.getState().loadProjects()
    // Batched thread:changed reads and the live thread:stream text (OXE-520).
    const stopSync = syncThreadChanges()
    const unsubscribeAccounts = window.oxe?.agentAccount?.onChanged(status => useAccountStore.getState().changed(status))
    return () => { stopSync(); unsubscribeAccounts?.() }
  }, [threadRuntimeActive])
  // A starter's prompt waits for the new conversation's composer (OXE-338); other callers may pass an event, not text.
  const newThread = (draft?: unknown) => {
    const project = threadProject ?? threadProjects.find(item => !item.hidden)
    if (!project) { setThreadProjectOpen(true); return }
    if (typeof draft === 'string') queueNewConversationDraft(project.projectId, draft)
    threadDraft.setProjectId(project.projectId)
  }
  useThreadShortcuts(applicationView === 'thread', newThread)

  // Accounts are checked inside a project; without one there is nothing to show yet.
  const openThreadAccounts = () => { if (accountWorkspaceId) setAccountsOpen(true); else sayAddProjectFirst() }
  const threadCommandContext: ThreadCommandContext = { snapshot: commandSnapshot, projects: threadProjects, showThread: () => selectMode('thread'),
    leaveDraft: threadDraft.leave, newThread, newThreadIn: threadDraft.setProjectId,
    addProject: () => setThreadProjectOpen(true), openAccounts: openThreadAccounts }
  const openDelegation = async (task: DelegationTask): Promise<boolean> => {
    const showDelegationDetails = () => {
      setDelegationTarget({ workspaceId: task.originWorkspaceId ?? task.workspaceId, taskId: task.id })
      setDelegatedWorkOpen(true)
    }
    if (task.destinationThreadId) {
      setFirstRunExited(true)
      setHasOpenedThread(true)
      setApplicationView('thread')
      setDelegatedWorkOpen(false)
      const threadApi = window.oxe.thread
      if (!threadApi) { showDelegationDetails(); return false }
      try { useThreadStore.getState().adopt(await threadApi.read(task.destinationThreadId)); return true }
      catch { showDelegationDetails(); return false }
    } else if (task.paneId) {
      try {
        const owner = workspaces.find(workspace => workspace.panes.some(pane => pane.id === task.paneId))
        const session = await window.oxe.terminal.status(task.paneId)
        if (!owner || !session.running) { showDelegationDetails(); return false }
        await setActiveWorkspace(owner.id)
        useUIStore.getState().setActivePane(task.paneId)
        setFirstRunExited(true)
        setApplicationView('code')
        setDelegatedWorkOpen(false)
        return true
      } catch { showDelegationDetails(); return false }
    } else {
      showDelegationDetails()
      return false
    }
  }

  return (
    <ThemeProvider themeId={applicationView !== 'code' ? undefined : activeWorkspace?.themeId} density={applicationView !== 'code' ? undefined : activeWorkspace?.uiDensity}>
      <TooltipProvider>
      <TitleTooltips />
      {activitySources && <activitySources.ActivitySources applicationView={applicationView} />}
      {commandContributors && <><commandContributors.CodeCommandContributor {...codeCommandContext} /><commandContributors.ThreadCommandContributor {...threadCommandContext} /></>}
      <main className={`app-shell${showFirstRun ? ' first-run-shell' : applicationView === 'thread' ? ' thread-shell' : isDataView(applicationView) ? ' oq-shell' : collapsedSidebars.code ? ' sidebar-collapsed' : ''}`} style={applicationView === 'code' ? { '--sidebar-w': `${codeSidebarWidth}px` } as CSSProperties : { '--thread-sidebar-width': `${(applicationView === 'thread' ? collapsedSidebars.thread : oxequerySidebarCollapsed) ? 48 : codeSidebarWidth}px` } as CSSProperties}>
      <header className={cx('workbench-titlebar', titleBar.bar)} aria-label={t('app.workbench')}>
        <div className={titleBar.brand}><OxeLogo size={16} />{!IS_MAC && <Suspense fallback={null}><AppMenuBar context={{ actions: commandActions, applicationView, setApplicationView: selectMode, openSettings: () => { if (!isSettingsOpen) toggleSettings() }, addThreadProject: () => setThreadProjectOpen(true), newThread, openCommandMenu, openContainers: () => setContainersOpen(v => !v), version: appVersion }} /></Suspense>}</div>
        <ModeSwitch mode={showFirstRun ? 'thread' : applicationView} allowReselect={showFirstRun} onSelect={selectMode} />
        <div className={titleBar.trailing}><NeedsYouPill /><ActivityCenter onSelectView={selectMode} />{/* No Settings button in the title bar (1.5.2, user): it is in every sidebar's footer, in the menu bar and on Ctrl+,. */}<Suspense fallback={null}><UpdateChips /></Suspense></div>
      </header>
      <Suspense fallback={null}><RemovedFeaturesBand /></Suspense>
      {delegationNotice && !delegatedWorkOpen && !isSettingsOpen && !isWorkspaceSettingsOpen && <Suspense fallback={null}><DelegationNotice onView={() => { setDelegationTarget(delegationNotice.taskId ? { workspaceId: delegationNotice.workspaceId, taskId: delegationNotice.taskId } : null); setDelegatedWorkOpen(true); setDelegationNotice(null) }} onDismiss={() => setDelegationNotice(null)} /></Suspense>}
      {delegatedWorkOpen && <Suspense fallback={null}><DelegatedWorkDialog workspaces={workspaces} workspaceId={delegationTarget?.workspaceId ?? (applicationView === 'thread' ? appThread?.workspaceId ?? activeWorkspaceId ?? '' : activeWorkspaceId ?? '')} focusTaskId={delegationTarget?.taskId}
        origin={applicationView === 'thread' ? threadSelection ? { kind: 'thread', id: threadSelection } : undefined : activePane ? { kind: 'pane', id: activePane.id } : undefined}
        onClose={() => { setDelegatedWorkOpen(false); setDelegationTarget(null) }} onOpen={openDelegation} /></Suspense>}
      {hasOpenedThread && <ThreadSidebarBoundary><ThreadSidebar active={!(showFirstRun && !isNewWorkspaceOpen) && applicationView === 'thread'} draft={threadDraft.projectId ? { projectId: threadDraft.projectId } : null} onLeaveDraft={threadDraft.leave} onCreate={threadDraft.open} onCreateParallel={threadDraft.openParallel} onAccounts={openThreadAccounts} onAddProject={() => setThreadProjectOpen(true)} onOpenInCode={openThreadInCode} /></ThreadSidebarBoundary>}
      {showFirstRun && !isNewWorkspaceOpen ? null : applicationView === 'thread' ? null : isDataView(applicationView) ? <DataSidebar view={applicationView} /> : <Sidebar
        onDelegations={() => { setDelegationTarget(null); setDelegatedWorkOpen(true) }}
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspaceId}
        appVersion={appVersion}
        onNewWorkspace={openNewWorkspaceFromUI}
        onSelectWorkspace={(id) => void setActiveWorkspace(id)}
        onCloseWorkspace={handleCloseWorkspace}
        isCollapsed={collapsedSidebars.code}
        onToggleCollapse={() => toggleSidebar('code')}
        onOpenJobs={toggleBackgroundPanel}
        onOpenSearch={openCommandMenu}
        integrationGroups={integrationGroups}
      />}
      <section className={`workspace-surface${showFirstRun ? ' thread-workspace-surface' : applicationView === 'thread' ? ' thread-workspace-surface' : isDataView(applicationView) ? ' oq-surface' : ''}`}>
        {error ? <div className="error-banner">{error}</div> : null}
        {appNotice ? (
          <div className="error-banner">
            <span>{appNotice}</span>
            <Button variant="ghost" size="sm" onClick={() => setAppNotice(null)}>{t('ui.dismiss')}</Button>
          </div>
        ) : null}
        {isLoading || firstRun.pending ? (
          <div className="empty-state">
            <h3>{t('app.loadingWorkspaces')}</h3>
          </div>
        ) : showFirstRun ? (
          <Suspense key="first-run" fallback={null}><FirstRunHost workspaceFolder={firstRunLaunch.folder} onOpenMode={selectMode} onNewWorkspace={openNewWorkspaceFromUI} onStartConversation={folder => {
            setFirstRunExited(true)
            setHasOpenedThread(true)
            selectMode('thread')
            const project = folder ? threadProjects.find(item => item.contexts.some(ctx => isSameRootPath(ctx.rootPath, folder, window.oxe.app.platform))) : threadProjects.find(item => !item.hidden)
            if (project) threadDraft.setProjectId(project.projectId)
            else if (folder) threadDraft.open(null, folder)
            else setThreadProjectOpen(true)
          }} /></Suspense>
        ) : activeWorkspace || applicationView !== 'code' ? (
          <>
            <AgentHooksPromptHost />
            {hasOpenedThread && <div className={applicationView === 'thread' ? 'thread-host' : 'thread-host thread-host-hidden'} data-view="thread" style={{ display: 'flex', flex: 1, minHeight: 0 }} aria-hidden={applicationView !== 'thread'}><ErrorBoundary id="conversations" label={t('app.boundary.conversations')} onReset={ThreadGrid.retry}><Suspense fallback={<ViewSkeleton name="OxeChat" />}>{threadSidebarTab === 'agents' ? <AgentStudioCanvas activeProjectId={threadProject?.projectId ?? activeDraftProjectId ?? threadProjects.find(item => !item.hidden)?.projectId} activeRootPath={newConversationRoot ?? appThread?.rootPath ?? threadProject?.contexts[0]?.rootPath ?? threadProjects.find(item => !item.hidden)?.contexts[0]?.rootPath ?? activeWorkspace?.rootPath} onLeaveDraft={threadDraft.leave} onOpenAddProject={() => setThreadProjectOpen(true)} onStartWorkspaceAgent={agent => { const targetProject = threadProject ?? threadProjects.find(item => !item.hidden); useUIStore.getState().setThreadSidebarTab('conversations'); void import('./store/oxe-agents.store').then(m => m.useOxeAgentsStore.getState().setComposerAgentId(agent.id)).catch(() => undefined); if (targetProject) threadDraft.setProjectId(targetProject.projectId); else setThreadProjectOpen(true) }} onOpenFileInCode={sourcePath => { const root = newConversationRoot ?? appThread?.rootPath ?? threadProject?.contexts[0]?.rootPath ?? threadProjects.find(item => !item.hidden)?.contexts[0]?.rootPath ?? activeWorkspace?.rootPath; if (!root) return; void openThreadInCode(root).then(() => { const ws = useWorkspaceStore.getState().workspaces.find(w => isSameRootPath(w.rootPath, root, window.oxe.app.platform)); if (!ws) return; const relativePath = sourcePath.replace(/^[\\/]+/, ''); void EDITOR_STORE_CHUNK.load().then(m => m.useEditorStore.getState().openFile({ workspaceId: ws.id, rootPath: ws.rootPath, relativePath })).catch(() => undefined) }) }} /> : activeDraftProjectId !== undefined ? <NewConversationScreen key={`${activeDraftProjectId ?? ''}:${threadDraft.rootPath ?? ''}:${threadDraft.parentId ?? ''}`} projectId={activeDraftProjectId ?? ''} rootPath={threadDraft.rootPath} parentThreadId={threadDraft.parentId} onAddProject={() => setThreadProjectOpen(true)} onCreated={threadDraft.leave} /> : <ThreadGrid onNewThread={newThread} onAccounts={openThreadAccounts} onDelegations={() => setDelegatedWorkOpen(true)} />}</Suspense></ErrorBoundary></div>}
            <ErrorBoundary id="mode-view" label="OxeQuery"><DataHosts view={applicationView} /></ErrorBoundary>
            {workspaces
              .filter((ws) => ws.id === activeWorkspaceId || visitedWorkspaceIds.includes(ws.id))
              .map((ws) => {
                const surfaceVis = resolveWorkspaceSurfaceVisibility({ workspaceId: ws.id, activeWorkspaceId, applicationView, paneIds: ws.panes.map((p) => p.id), maximizedPaneId, activePaneId: activePane?.id ?? null, isIntegrationPanelOpen, isSearchPanelOpen, containersOpen })
                const { isActive } = surfaceVis
                return (
                  <div
                    key={ws.id}
                    className={`workspace-host${isActive ? '' : ' workspace-host-hidden'}`} data-view={isActive ? 'code' : undefined}
                    aria-hidden={!isActive}
                  >
                    <Suspense fallback={<ViewSkeleton name="OxeCode" />}><WorkspaceSurface
                      workspace={ws}
                      isActive={isActive}
                      agentProfiles={agentProfiles}
                      maximizedPaneId={surfaceVis.maximizedPaneId}
                      onClosePane={handleClosePane}
                      onToggleMaximize={(paneId) => setMaximizedPane(maximizedPaneId === paneId ? null : paneId)}
                      onSplitPane={(paneId, dir) => splitWorkspacePane(ws.id, paneId, dir)}
                      onActivatePane={setActivePane}
                      webPreviewVisible={webPreviewOpenByWorkspace[ws.id] === true}
                      integrationVisible={surfaceVis.integrationVisible}
                      searchVisible={surfaceVis.searchVisible}
                      containersVisible={surfaceVis.containersVisible}
                      onCloseWebPreview={() => closeWebPreview(ws.id)}
                      onCloseIntegration={closeIntegrationPanel}
                      onCloseSearch={closeSearchPanel}
                      onCloseContainers={() => setContainersOpen(false)}
                      onOpenContainerConversation={openContainerConversation}
                      onSelectWorkspace={(id) => void setActiveWorkspace(id)}
                      workspaces={workspaces}
                      onUpdateEditorState={(input) => void updateEditorState(input)}
                      onUpdateReviewState={(input) => void updateReviewState(input)}
                      onUpdateGitHubState={(input) => void updateGitHubState(input)}
                      onUpdateBackgroundState={(input) => void updateBackgroundState(input)}
                      onUpdateWorktreeState={(input) => void updateWorktreeState(input)}
                      onRunCommand={(command) => void runCommandInTerminal(command)}
                      activePaneId={surfaceVis.activePaneId}
                      panels={isActive ? codePanelItems : undefined}
                    /></Suspense>
                  </div>
                )
              })}
          </>
        ) : (
          <Suspense key="no-workspace" fallback={null}><NoWorkspaceStart onNewWorkspace={openNewWorkspaceFromUI} onSelectMode={selectMode} onAddProject={() => { selectMode('thread'); setThreadProjectOpen(true) }} /></Suspense>
        )}
        {showFirstRun ? (
          <AppStatusBar docked firstRun appVersion={appVersion} workspace={null} activePaneId={null} />
        ) : applicationView === 'code' ? (
          <AppStatusBar appVersion={appVersion} workspace={activeWorkspace ?? null} activePaneId={activePane?.id ?? null} />
        ) : applicationView === 'thread' ? (
          <AppStatusBar docked appVersion={appVersion} workspace={null} activePaneId={null} rootPath={newConversationRoot ?? appThread?.rootPath} usageProvider={isUsageProvider(appThread?.provider) ? appThread.provider : null} />
        ) : (
          <AppStatusBar docked appVersion={appVersion} workspace={activeWorkspace ?? null} activePaneId={null} />
        )}
        <Suspense fallback={null}>
          {accountsOpen && accountWorkspaceId && <ProviderAccountsPanel workspaceId={accountWorkspaceId} onClose={() => setAccountsOpen(false)} />}
          {isThreadProjectOpen && <AddThreadProjectDialog onPickFolder={() => window.oxe.workspace.pickFolder()} onClose={() => setThreadProjectOpen(false)} onAdd={async rootPath => {
            await window.oxe.thread!.addProject(rootPath)
            await useThreadStore.getState().loadProjects()
          }} />}
        </Suspense>
      </section>
      <ErrorBoundary id="window" label={t('app.boundary.window')}>
      <Suspense fallback={null}>
      {isNewWorkspaceOpen ? (
        <NewWorkspaceModal
          agentProfiles={agentProfiles}
          shellProfiles={shellProfiles}
          existingWorkspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          platform={window.oxe.app.platform}
          onOpenExisting={async (id) => { setFirstRunExited(true); await setActiveWorkspace(id); closeNewWorkspace() }}
          onLaunch={handleLaunch}
          onPickFolder={() => window.oxe.workspace.pickFolder()}
          returnFocusTo={newWorkspaceOpenerRef.current}
          onClose={closeNewWorkspace}
        />
      ) : null}
      {isCommandMenuOpen && <CommandMenu
        open={isCommandMenuOpen}
        onOpenChange={(o) => (o ? openCommandMenu() : closeCommandMenu())}
        workspace={activeWorkspace ?? null}
        actions={commandActions}
        workspaces={workspaces}
        onSelectWorkspace={(id) => { setFirstRunExited(true); void setActiveWorkspace(id) }}
        onSelectPane={setActivePane}
      />}
      {isUsageOpen && <UsageModal open={isUsageOpen} onOpenChange={(o) => (o ? openUsage() : closeUsage())} />}
      <SchedulesHost onOpenThread={openScheduledThread} />
      {commandBarOpen ? <CommandBarHost open={commandBarOpen} onOpenChange={setCommandBarOpen} applicationView={applicationView} selectMode={selectMode} activeWorkspace={activeWorkspace ?? null} activePane={activePane}
        onNewTerminal={() => splitActivePane('vertical')} onNewConversation={newThread} /> : null}
      {slashPane ? (
        <SlashOverlay
          paneId={slashPane.id}
          paneLabel={slashPane.displayName?.trim() || slashPane.agentName?.trim() || t('commands.menu.terminalAt', { index: Math.max(0, activeWorkspace?.panes.filter((p) => p.type === 'terminal').findIndex((p) => p.id === slashPane.id) ?? 0) + 1 })}
          skills={skills}
          onClose={closeSlashOverlay}
          onExecute={dispatchSlashCommand}
        />
      ) : null}
      {containersOpen && !(applicationView === 'code' && activeWorkspace && !showFirstRun) ? <ContainersPanel onClose={() => setContainersOpen(false)} onOpenConversation={openContainerConversation} /> : null}
      {isSettingsOpen || (isWorkspaceSettingsOpen && applicationView === 'code') ? (
        <Suspense fallback={null}><SettingsCenter
          initialPage={useUIStore.getState().settingsInitialPage}
          initialWorkspaceId={isWorkspaceSettingsOpen && applicationView === 'code' ? activeWorkspace?.id : undefined}
          allowWorkspaceScope={applicationView === 'code'}
          workspaces={workspaces}
          shellProfiles={shellProfiles}
          onSave={updateSettings}
          agentProfiles={agentProfiles}
          agentReadiness={agentReadiness}
          isDiscoveringAgents={isDiscovering}
          onDiscoverAgents={() => void discover(true)}
          onConfigureAgent={(profile) => setConfiguredAgent(profile)}
          onNewCustomAgent={() => setConfiguredAgent({
            agentProfileId: '',
            name: '',
            provider: 'custom',
            command: '',
            commandTemplate: '',
            isBuiltin: false,
            parentProvider: 'claude',
            systemPrompt: ''
          })}
          onUseProviderInPane={async (profile) => {
            const paneId =
              activePane?.id ??
              activeWorkspace?.panes.find((p) => p.type === 'terminal')?.id ??
              null
            if (!paneId || !activeWorkspace) {
              setAppNotice(t('app.notice.needsTerminal'))
              return
            }
            try {
              await useWorkspaceStore.getState().setPaneAgent(paneId, profile.agentProfileId)
              setActivePane(paneId)
              setActiveTerminalPaneId(paneId)
              useTerminalStore.getState().setStatus(paneId, 'idle')
              try {
                await window.oxe.terminal.stop({ paneId })
              } catch {
                /* may already be stopped */
              }
              const agentCommand =
                profile.parentProvider
                  ? agentProfiles.find((p) => p.provider === profile.parentProvider)?.command
                  : profile.command
              await window.oxe.terminal.start({
                paneId,
                workspaceId: activeWorkspace.id,
                agentCommand: agentCommand || undefined,
                initialPrompt: profile.systemPrompt || undefined
              })
              useTerminalStore.getState().setStatus(paneId, 'running')
              if (isSettingsOpen) toggleSettings()
              closeWorkspaceSettings()
            } catch (err) {
              setAppNotice(humanizeError(err, t('app.notice.agentFailed')))
            }
          }}
          onClose={() => { if (isSettingsOpen) toggleSettings(); closeWorkspaceSettings() }}
        /></Suspense>
      ) : null}
      {isMcpPanelOpen ? (
        <McpPanelHost
          workspaceId={applicationView === 'thread' ? appThread?.workspaceId ?? null : activeWorkspace?.id ?? null}
          conversationServers={applicationView === 'thread' ? appThread?.mcpServers?.servers : undefined}
          onClose={closeMcpPanel}
        />
      ) : null}
      {isDesignSystemOpen ? <DesignSystemPage onClose={() => { setDesignSystemOpen(false) }} /> : null}
      {configuredAgent ? (
        <AgentConfigModal
          profile={configuredAgent}
          readiness={agentReadiness.find((r) => r.provider === configuredAgent.provider)}
          isDiscovering={isDiscovering}
          onSave={async (id, input) => {
            if (id === '') {
              await createProfile({
                name: input.name ?? configuredAgent.name,
                provider: 'custom',
                command: input.command ?? '',
                commandTemplate: input.commandTemplate ?? '',
                model: input.model,
                role: input.role,
                systemPrompt: input.systemPrompt,
                parentProvider: input.parentProvider ?? configuredAgent.parentProvider
              })
            } else {
              await updateProfile(id, input)
            }
            await loadShellProfiles()
            await discover(true)
          }}
          onDelete={deleteProfile}
          onHealthCheck={() => void discover(true)}
          onClose={() => setConfiguredAgent(null)}
        />
      ) : null}
      </Suspense>
      </ErrorBoundary>
      </main>
      <NextAttentionHost selectView={selectMode} />
      <Suspense fallback={null}><RemotePairingHost /><McpUiLaunchHost /></Suspense>
      <Toaster />
      </TooltipProvider>
    </ThemeProvider>
  )
}
