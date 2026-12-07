import type { IpcRendererEvent } from 'electron'
import packageJson from '../../package.json'
import {
  IPC_CHANNELS,
  type AgentProfile,
  type AgentReadiness,
  type OxeApi,
  type TerminalActivityEvent,
  type TerminalBranchChangedEvent,
  type TerminalSizeLease,
  type TerminalSizeLeaseEvent,
  type TerminalDataEvent,
  type TerminalExitEvent
} from '../../shared/types/ipc'
import { HTTP_AUDIT_CHANGED_CHANNEL } from '../../shared/types/http-audit'
import { createAgentsApi } from './agents'
import { createTerminalPortBridge } from './terminalPortBridge'
import { THREAD_TEXT_TYPED } from '../../shared/threadTextTyped'

export interface PreloadIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: IpcRendererEvent, payload: unknown) => void): void
  removeListener(channel: string, listener: (event: IpcRendererEvent, payload: unknown) => void): void
}

export function createOxeApi(
  ipc: PreloadIpc,
  getPathForFile?: (file: File) => string,
  options: { listenPortChannel?: boolean } = {}
): OxeApi {
  const terminalBridge = createTerminalPortBridge(ipc, options)
  const terminalExit = createPaneSubscriber<TerminalExitEvent>(ipc, IPC_CHANNELS.terminal.onExit)
  const terminalActivity = createPaneSubscriber<TerminalActivityEvent>(ipc, IPC_CHANNELS.terminal.onActivity)
  const terminalBranch = createPaneSubscriber<TerminalBranchChangedEvent>(ipc, IPC_CHANNELS.terminal.branchChanged)
  const terminalSizeLease = createPaneSubscriber<TerminalSizeLeaseEvent>(ipc, IPC_CHANNELS.terminal.sizeLeaseChanged)
  const argvValue = (prefix: string): string | undefined =>
    process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  const inv = <T>(channel: string): T =>
    ((...args: unknown[]) => ipc.invoke(channel, ...args)) as unknown as T
  const sub = <T>(channel: string) =>
    (listener: (payload: T) => void): (() => void) => subscribe(ipc, channel, listener)
  const bind = <T>(channels: Record<string, string>, overrides?: Record<string, unknown>): T => {
    const out: Record<string, unknown> = {}
    for (const [key, ch] of Object.entries(channels)) out[key] = inv(ch)
    return Object.assign(out, overrides) as T
  }

  return {
    agentAccount: {
      read: inv(IPC_CHANNELS.agentAccount.read),
      login: inv(IPC_CHANNELS.agentAccount.login),
      logout: inv(IPC_CHANNELS.agentAccount.logout),
      cancel: inv(IPC_CHANNELS.agentAccount.cancel),
      submitCode: inv(IPC_CHANNELS.agentAccount.code),
      openBrowser: inv(IPC_CHANNELS.agentAccount.browser),
      onChanged: listener => subscribe(ipc, IPC_CHANNELS.agentAccount.changed, listener),
      listAccounts: inv(IPC_CHANNELS.agentAccount.listAccounts),
      createAccount: inv(IPC_CHANNELS.agentAccount.createAccount),
      renameAccount: inv(IPC_CHANNELS.agentAccount.renameAccount),
      deleteAccount: inv(IPC_CHANNELS.agentAccount.deleteAccount),
      setDefaultAccount: inv(IPC_CHANNELS.agentAccount.setDefaultAccount),
      continueThread: inv(IPC_CHANNELS.agentAccount.continueThread)
    },
    thread: {
      projectDiff: id => ipc.invoke(IPC_CHANNELS.thread.projectDiff, id) as Promise<import('../../shared/types/git').GitDiff>,
      artifact: (id, artifactId) => ipc.invoke(IPC_CHANNELS.thread.artifact, id, artifactId) as Promise<import('../../shared/types/thread').ThreadArtifact>,
      exportPortable: id => ipc.invoke(IPC_CHANNELS.thread.exportPortable, id) as Promise<string | null>,
      importPortable: id => ipc.invoke(IPC_CHANNELS.thread.importPortable, id) as Promise<import('../../shared/types/thread').ThreadSnapshot | null>,
      models: (id, refresh) => ipc.invoke(IPC_CHANNELS.thread.models, id, refresh) as Promise<import('../../shared/types/thread').ThreadModelCatalog>,
      providerModels: (provider, rootPath, refresh) => ipc.invoke(IPC_CHANNELS.thread.providerModels, provider, rootPath, refresh) as Promise<import('../../shared/types/thread').ThreadModelCatalog>,
      configure: (id, configuration, revision) => ipc.invoke(IPC_CHANNELS.thread.configure, id, configuration, revision) as Promise<import('../../shared/types/thread').ThreadSnapshot>,
      setBackupModels: (id, backups) => ipc.invoke(IPC_CHANNELS.thread.setBackupModels, id, backups) as Promise<import('../../shared/types/thread').ThreadSnapshot>,
      command: (id, text) => ipc.invoke(IPC_CHANNELS.thread.command, id, text) as Promise<import('../../shared/types/thread').ThreadCommandResult>,
      observe: id => ipc.invoke(IPC_CHANNELS.thread.observe, id) as Promise<import('../../shared/types/thread').ThreadProviderObservation>,
      recover: id => ipc.invoke(IPC_CHANNELS.thread.recover, id) as Promise<void>,
      commands: (id, forceRefresh) => ipc.invoke(IPC_CHANNELS.thread.commands, id, forceRefresh) as ReturnType<import('../../shared/types/thread').ThreadApi['commands']>,
      listCustomAgents: rootPath => ipc.invoke(IPC_CHANNELS.thread.listCustomAgents, rootPath) as Promise<import('../../shared/types/custom-agents').CustomAgentDefinition[]>,
      projects: () => ipc.invoke(IPC_CHANNELS.thread.projects) as ReturnType<import('../../shared/types/thread').ThreadApi['projects']>,
      addProject: rootPath => ipc.invoke(IPC_CHANNELS.thread.addProject, rootPath) as ReturnType<import('../../shared/types/thread').ThreadApi['addProject']>,
      relinkProject: (projectId, rootPath) => ipc.invoke(IPC_CHANNELS.thread.relinkProject, projectId, rootPath) as ReturnType<import('../../shared/types/thread').ThreadApi['relinkProject']>,
      setProjectHidden: (projectId, hidden) => ipc.invoke(IPC_CHANNELS.thread.setProjectHidden, projectId, hidden) as ReturnType<import('../../shared/types/thread').ThreadApi['setProjectHidden']>,
      list: () => ipc.invoke(IPC_CHANNELS.thread.list) as ReturnType<import('../../shared/types/thread').ThreadApi['list']>,
      pendingRequestsAll: () => ipc.invoke(IPC_CHANNELS.thread.pendingRequestsAll) as ReturnType<NonNullable<import('../../shared/types/thread').ThreadApi['pendingRequestsAll']>>,
      sideOpen: (id, options) => (options !== undefined ? ipc.invoke(IPC_CHANNELS.thread.sideOpen, id, options) : ipc.invoke(IPC_CHANNELS.thread.sideOpen, id)) as ReturnType<NonNullable<import('../../shared/types/thread').ThreadApi['sideOpen']>>,
      sideSend: (sideId, text) => ipc.invoke(IPC_CHANNELS.thread.sideSend, sideId, text) as Promise<void>,
      sideClose: sideId => ipc.invoke(IPC_CHANNELS.thread.sideClose, sideId) as Promise<void>,
      onSideEvent: listener => subscribe<import('../../shared/types/thread').ThreadSideEvent>(ipc, IPC_CHANNELS.thread.onSideEvent, listener),
      respondPending: input => ipc.invoke(IPC_CHANNELS.thread.respondPending, input) as ReturnType<NonNullable<import('../../shared/types/thread').ThreadApi['respondPending']>>,
      create: input => ipc.invoke(IPC_CHANNELS.thread.create, input) as ReturnType<import('../../shared/types/thread').ThreadApi['create']>,
      read: id => ipc.invoke(IPC_CHANNELS.thread.read, id) as ReturnType<import('../../shared/types/thread').ThreadApi['read']>,
      retryTurn: (id, turnId, options) => ipc.invoke(IPC_CHANNELS.thread.retryTurn, id, turnId, options) as Promise<{ restoredFiles: number }>,
      editPrompt: (id, turnId, text, options) => ipc.invoke(IPC_CHANNELS.thread.editPrompt, id, turnId, text, options) as Promise<{ restoredFiles: number }>,
      executePlan: (id, turnId) => ipc.invoke(IPC_CHANNELS.thread.executePlan, id, turnId) as Promise<void>,
      readSince: (id, cursor) => ipc.invoke(IPC_CHANNELS.thread.readSince, id, cursor) as Promise<import('../../shared/types/thread').ThreadDelta>,
      history: (id, before, limit) => ipc.invoke(IPC_CHANNELS.thread.history, id, before, limit) as Promise<import('../../shared/types/thread').ThreadHistoryPage>,
      attach: (id, input) => ipc.invoke(IPC_CHANNELS.thread.attach, id, input) as Promise<import('../../shared/types/thread').ThreadAttachment>,
      removeAttachment: (id, attachmentId) => ipc.invoke(IPC_CHANNELS.thread.removeAttachment, id, attachmentId) as Promise<void>,
      send: (id, text, attachmentIds) => ipc.invoke(IPC_CHANNELS.thread.send, id, text, attachmentIds) as Promise<void>,
      steer: (id, text, attachmentIds) => ipc.invoke(IPC_CHANNELS.thread.steer, id, text, attachmentIds) as Promise<void>,
      sendTyped: (id, text, attachmentIds) => ipc.invoke(IPC_CHANNELS.thread.send, id, text, attachmentIds, THREAD_TEXT_TYPED) as Promise<void>,
      steerTyped: (id, text, attachmentIds) => ipc.invoke(IPC_CHANNELS.thread.steer, id, text, attachmentIds, THREAD_TEXT_TYPED) as Promise<void>,
      stopTask: (id, taskId) => ipc.invoke(IPC_CHANNELS.thread.stopTask, id, taskId) as Promise<void>,
      turnFiles: (id, turnId) => ipc.invoke(IPC_CHANNELS.thread.turnFiles, id, turnId) as Promise<import('../../shared/types/thread').ThreadTurnFileStatus[]>,
      undoTurnFile: (id, turnId, path) => ipc.invoke(IPC_CHANNELS.thread.undoTurnFile, id, turnId, path) as Promise<void>,
      turnFileHunks: (id, turnId, path) => ipc.invoke(IPC_CHANNELS.thread.turnFileHunks, id, turnId, path) as Promise<import('../../shared/types/thread').ThreadFileHunk[]>,
      undoTurnHunk: (id, turnId, path, hunkId) => ipc.invoke(IPC_CHANNELS.thread.undoTurnHunk, id, turnId, path, hunkId) as Promise<void>,
      sections: workspaceId => ipc.invoke(IPC_CHANNELS.thread.sections, workspaceId) as Promise<import('../../shared/types/thread-sections').ThreadSections>,
      saveSections: (workspaceId, state) => ipc.invoke(IPC_CHANNELS.thread.saveSections, workspaceId, state) as Promise<import('../../shared/types/thread-sections').ThreadSectionsSaveResult>,
      sessions: () => ipc.invoke(IPC_CHANNELS.thread.sessions) as Promise<import('../../shared/types/thread-session').SessionView[]>,
      session: sessionId => ipc.invoke(IPC_CHANNELS.thread.session, sessionId) as Promise<import('../../shared/types/thread-session').SessionView>,
      createChat: (sessionId, input) => ipc.invoke(IPC_CHANNELS.thread.createChat, sessionId, input) as Promise<import('../../shared/types/thread').ThreadSnapshot>,
      openChat: (sessionId, chatId) => ipc.invoke(IPC_CHANNELS.thread.openChat, sessionId, chatId) as Promise<import('../../shared/types/thread-session').SessionView>,
      permissionRules: (id) => ipc.invoke(IPC_CHANNELS.thread.permissionRules, id) as Promise<import('../../shared/types/thread').ThreadPermissionRule[]>,
      addPermissionRule: (id, rule) => ipc.invoke(IPC_CHANNELS.thread.addPermissionRule, id, rule) as Promise<import('../../shared/types/thread').ThreadPermissionRule>,
      removePermissionRule: (id, ruleId) => ipc.invoke(IPC_CHANNELS.thread.removePermissionRule, id, ruleId) as Promise<void>,
      auditLog: (id, options) => ipc.invoke(IPC_CHANNELS.thread.auditLog, id, options) as Promise<import('../../shared/types/thread').ThreadAuditEntry[]>,
      autoApproveReads: () => ipc.invoke(IPC_CHANNELS.thread.autoApproveReads) as Promise<boolean>,
      setAutoApproveReads: (enabled) => ipc.invoke(IPC_CHANNELS.thread.setAutoApproveReads, enabled) as Promise<boolean>,
      idleSuspendMinutes: () => ipc.invoke(IPC_CHANNELS.thread.idleSuspendMinutes) as Promise<number>,
      setIdleSuspendMinutes: (minutes) => ipc.invoke(IPC_CHANNELS.thread.setIdleSuspendMinutes, minutes) as Promise<number>,
      accountPool: () => ipc.invoke(IPC_CHANNELS.thread.accountPool) as Promise<import('../../shared/types/thread').AccountPoolStrategy>,
      setAccountPool: (strategy) => ipc.invoke(IPC_CHANNELS.thread.setAccountPool, strategy) as Promise<import('../../shared/types/thread').AccountPoolStrategy>,
      newConversationAccess: () => ipc.invoke(IPC_CHANNELS.thread.newConversationAccess) as Promise<import('../../shared/threadAccess').ThreadAccess>,
      setNewConversationAccess: (access) => ipc.invoke(IPC_CHANNELS.thread.setNewConversationAccess, access) as Promise<import('../../shared/threadAccess').ThreadAccess>,
      shellCheck: (command) => ipc.invoke(IPC_CHANNELS.thread.shellCheck, command) as Promise<import('../../shared/types/thread').ThreadShellCheck>,
      debugEvents: (id, options) => ipc.invoke(IPC_CHANNELS.thread.debugEvents, id, options) as Promise<import('../../shared/types/thread').ThreadDebugPage>,
      usageSummary: (id, options) => ipc.invoke(IPC_CHANNELS.thread.usageSummary, id, options) as Promise<import('../../shared/types/thread').ThreadUsageSummary>,
      workRuns: (id) => ipc.invoke(IPC_CHANNELS.thread.workRuns, id) as Promise<import('../../shared/types/work').WorkRun[]>,
      cancelWork: (id, runId) => ipc.invoke(IPC_CHANNELS.thread.cancelWork, id, runId) as Promise<import('../../shared/types/work').WorkRun>,
      updateQueued: (id, itemId, text) => ipc.invoke(IPC_CHANNELS.thread.updateQueued, id, itemId, text) as Promise<void>,
        deleteQueued: (id, itemId, preserveAttachments) => ipc.invoke(IPC_CHANNELS.thread.deleteQueued, id, itemId, preserveAttachments) as Promise<void>,
      reorderQueued: (id, itemIds) => ipc.invoke(IPC_CHANNELS.thread.reorderQueued, id, itemIds) as Promise<void>,
      contextUsage: id => ipc.invoke(IPC_CHANNELS.thread.contextUsage, id) as Promise<import('../../shared/types/thread').ThreadContextReport | null>,
      resumeQueue: id => ipc.invoke(IPC_CHANNELS.thread.resumeQueue, id) as Promise<void>,
      sendQueuedNow: (id, itemId) => ipc.invoke(IPC_CHANNELS.thread.sendQueuedNow, id, itemId) as Promise<void>,
      interrupt: id => ipc.invoke(IPC_CHANNELS.thread.interrupt, id) as Promise<void>,
      approve: (id, request, decision) => ipc.invoke(IPC_CHANNELS.thread.approve, id, request, decision) as Promise<void>,
      respond: (id, request, response) => ipc.invoke(IPC_CHANNELS.thread.respond, id, request, response) as Promise<void>,
      pin: (id, pinned) => ipc.invoke(IPC_CHANNELS.thread.pin, id, pinned) as Promise<void>,
      keepAfterPr: (id, prNumber) => ipc.invoke(IPC_CHANNELS.thread.keepAfterPr, id, prNumber) as Promise<void>,
      worktreeInspect: id => ipc.invoke(IPC_CHANNELS.thread.worktreeInspect, id) as Promise<import('../../shared/threadWorktree').ThreadWorktreeInspection | null>,
      worktreeFinish: (id, action, choice) => ipc.invoke(IPC_CHANNELS.thread.worktreeFinish, id, action, choice) as Promise<import('../../shared/threadWorktree').ThreadWorktreeFinishResult>,
      places: id => ipc.invoke(IPC_CHANNELS.thread.places, id) as Promise<import('../../shared/types/thread-places').ThreadPlaces>,
      placeDiff: (id, placeId) => ipc.invoke(IPC_CHANNELS.thread.placeDiff, id, placeId) as Promise<import('../../shared/types/thread-places').ThreadPlaceDiff>,
      placeRead: (id, placeId, relativePath) => ipc.invoke(IPC_CHANNELS.thread.placeRead, id, placeId, relativePath) as Promise<import('../../shared/types/thread-places').ThreadPlaceReadResult>,
      resolvePath: (id, raw, at) => ipc.invoke(IPC_CHANNELS.thread.resolvePath, id, raw, at) as Promise<import('../../shared/types/thread-places').ThreadPathResolution>,
      placeDriftAnswer: (id, placeId, answer) => ipc.invoke(IPC_CHANNELS.thread.placeDriftAnswer, id, placeId, answer) as ReturnType<NonNullable<import('../../shared/types/thread').ThreadApi['placeDriftAnswer']>>,
      placeUndo: (id, placeId, input) => ipc.invoke(IPC_CHANNELS.thread.placeUndo, id, placeId, input) as Promise<import('../../shared/types/thread-places').ThreadPlaceUndoResult>,
      placeRestore: (id, restoreToken) => ipc.invoke(IPC_CHANNELS.thread.placeRestore, id, restoreToken) as Promise<import('../../shared/types/thread-places').ThreadPlaceActionResult>,
      placeDiscard: (id, placeId, input) => ipc.invoke(IPC_CHANNELS.thread.placeDiscard, id, placeId, input) as Promise<import('../../shared/types/thread-places').ThreadPlaceActionResult>,
      panes: id => ipc.invoke(IPC_CHANNELS.thread.panes, id) as Promise<import('../../shared/types/thread-places').ThreadPane[]>,
      collisions: id => ipc.invoke(IPC_CHANNELS.thread.collisions, id) as Promise<import('../../shared/types/thread-places').ThreadCollision[]>,
      activeWriters: rootPath => ipc.invoke(IPC_CHANNELS.thread.activeWriters, rootPath) as Promise<import('../../shared/types/thread-places').ThreadActiveWriter[]>,
      agentSummary: id => ipc.invoke(IPC_CHANNELS.thread.agentSummary, id) as Promise<import('../../shared/types/thread-places').ThreadAgentSummary | null>,
      onPlacesChanged: listener => subscribe<{ threadId: string }>(ipc, IPC_CHANNELS.thread.placesChanged, listener),
      steerQueued: (id, itemId) => ipc.invoke(IPC_CHANNELS.thread.steerQueued, id, itemId) as Promise<void>,
      toolTabs: id => ipc.invoke(IPC_CHANNELS.thread.toolTabs, id) as Promise<import('../../shared/types/ipc').ThreadToolTabEntry[]>,
      background: id => ipc.invoke(IPC_CHANNELS.thread.background, id) as Promise<import('../../shared/types/ipc').ThreadBackgroundShell[]>,
      onToolTabsChanged: listener => subscribe<{ threadId: string }>(ipc, IPC_CHANNELS.thread.toolTabsChanged, listener),
      onBackgroundChanged: listener => subscribe<{ threadId: string }>(ipc, IPC_CHANNELS.thread.backgroundChanged, listener),
      onStream: listener => subscribe<import('../../shared/types/thread').ThreadStreamEvent>(ipc, IPC_CHANNELS.thread.onStream, listener),
      onChanged: listener => {
        const handler = (_event: IpcRendererEvent, payload: unknown): void => listener(payload as { threadId: string })
        ipc.on(IPC_CHANNELS.thread.changed, handler)
        return () => ipc.removeListener(IPC_CHANNELS.thread.changed, handler)
      }
    },
    delegation: {
      create: (ws, origin, input) => ipc.invoke(IPC_CHANNELS.delegation.create, ws, origin, input) as ReturnType<OxeApi['delegation']['create']>,
      configureTarget: (ws, path, enabled, evidence) => ipc.invoke(IPC_CHANNELS.delegation.configureTarget, ws, path, enabled, evidence) as Promise<void>,
      adopt: (ws, task, pane) => ipc.invoke(IPC_CHANNELS.delegation.adopt, ws, task, pane) as Promise<void>,
      status: (id, cursor, limit) => ipc.invoke(IPC_CHANNELS.delegation.status, id, cursor, limit) as ReturnType<OxeApi['delegation']['status']>,
      preview: (id, objective, branchIntent) => ipc.invoke(IPC_CHANNELS.delegation.preview, id, objective, branchIntent) as ReturnType<OxeApi['delegation']['preview']>,
      configure: (id, enabled) => ipc.invoke(IPC_CHANNELS.delegation.configure, id, enabled) as Promise<void>,
      control: (ws, task, action) => ipc.invoke(IPC_CHANNELS.delegation.control, ws, task, action) as Promise<void>,
      message: (ws, task, text) => ipc.invoke(IPC_CHANNELS.delegation.message, ws, task, text) as Promise<void>,
      details: (ws, task) => ipc.invoke(IPC_CHANNELS.delegation.details, ws, task) as ReturnType<OxeApi['delegation']['details']>,
      onChanged: (listener) => {
        const handler = (_event: IpcRendererEvent, value: unknown): void => listener(value as { workspaceId: string; taskId: string })
        ipc.on(IPC_CHANNELS.delegation.changed, handler)
        return () => ipc.removeListener(IPC_CHANNELS.delegation.changed, handler)
      },
      onOpenCreateDialog: (listener) => {
        const handler = (_event: IpcRendererEvent, value: unknown): void => listener(value as import('../../shared/types/delegation').DelegationCreateDraft)
        ipc.on(IPC_CHANNELS.delegation.onOpenCreateDialog, handler)
        return () => ipc.removeListener(IPC_CHANNELS.delegation.onOpenCreateDialog, handler)
      }
    },
    app: {
      version: packageJson.version,
      // Sandboxed preloads still get Electron's polyfilled `process`, so the
      // renderer can branch on the host OS (script commands, path separators)
      // without an IPC round-trip.
      platform: process.platform,
      windowsBuildNumber: process.platform === 'win32' ? Number(argvValue('--oxe-win-build=')) || undefined : undefined,
      // The main process passes app.getLocale() as an argument: a sandboxed preload cannot call app APIs.
      locale: argvValue('--oxe-locale=') ?? '',
      // OXE-411 · OXESPACE_TERM_LEVERS when it is set (shared/terminal-levers.ts); absent, the renderer uses the default.
      termLevers: argvValue('--oxe-term-levers='),
      startupFailure: () => ipc.invoke(IPC_CHANNELS.app.startupFailure) as Promise<import('../../shared/types/app').StartupFailure | null>,
      openBackupsFolder: () => ipc.invoke(IPC_CHANNELS.app.openBackupsFolder) as Promise<void>,
      quitAfterStartupFailure: () => ipc.invoke(IPC_CHANNELS.app.quitAfterStartupFailure) as Promise<void>,
      relaunchAfterStartupFailure: () => ipc.invoke(IPC_CHANNELS.app.relaunchAfterStartupFailure) as Promise<void>,
      getUpdateState: () => ipc.invoke(IPC_CHANNELS.app.getUpdateState) as Promise<import('../../shared/types/updater').AppUpdateState>,
      setAppearance: (mode) => ipc.invoke(IPC_CHANNELS.app.setAppearance, mode) as Promise<'light' | 'dark'>,
      setLanguage: (language) => ipc.invoke(IPC_CHANNELS.app.setLanguage, language) as Promise<void>,
      setUiScale: (factor) => ipc.invoke(IPC_CHANNELS.app.setUiScale, factor) as Promise<number>,
      checkForUpdates: () => ipc.invoke(IPC_CHANNELS.app.checkForUpdates) as Promise<import('../../shared/types/updater').AppUpdateState>,
      quitAndInstall: () => ipc.invoke(IPC_CHANNELS.app.quitAndInstall) as Promise<boolean>,
      downloadUpdate: () => ipc.invoke(IPC_CHANNELS.app.downloadUpdate) as Promise<import('../../shared/types/updater').AppUpdateState>,
      setUpdatePreferences: (preferences) => ipc.invoke(IPC_CHANNELS.app.setUpdatePreferences, preferences) as Promise<import('../../shared/types/updater').AppUpdateState>,
      onUpdateState: (listener) => subscribe(ipc, IPC_CHANNELS.app.onUpdateState, listener),
      connectivity: () => ipc.invoke(IPC_CHANNELS.app.connectivity) as Promise<import('../../shared/types/app').AppConnectivity>,
      onConnectivity: (listener) => subscribe(ipc, IPC_CHANNELS.app.onConnectivity, listener),
      about: () => ipc.invoke(IPC_CHANNELS.app.about) as Promise<import('../../shared/types/app').AppAbout>,
      onCloseRequested: (listener) => subscribe(ipc, IPC_CHANNELS.app.closeRequested, listener),
      answerClose: (input) => ipc.invoke(IPC_CHANNELS.app.closeAnswer, input) as Promise<void>,
      openExternal: (url: string) => ipc.invoke(IPC_CHANNELS.app.openExternal, url) as Promise<{ opened: boolean }>,
      openIn: (input) => ipc.invoke(IPC_CHANNELS.app.openIn, input) as Promise<void>,
      openInTargets: () => ipc.invoke(IPC_CHANNELS.app.openInTargets) as Promise<import('../../shared/types/open-in').OpenInTargets>,
      setOpenInPreference: (preference) => ipc.invoke(IPC_CHANNELS.app.setOpenInPreference, preference) as Promise<import('../../shared/types/open-in').OpenInTargets>,
      getPathForFile: (file) => getPathForFile?.(file) ?? ''
    },
    workspace: bind<OxeApi['workspace']>(IPC_CHANNELS.workspace, {
      onChanged: sub(IPC_CHANNELS.workspace.onChanged)
    }),
    terminal: bind<OxeApi['terminal']>(IPC_CHANNELS.terminal, {
      onData: terminalBridge.onData,
      ack: terminalBridge.ack,
      attach: async (input: import('../../shared/types/ipc').TerminalAttachInput) => {
        const res = await ipc.invoke(IPC_CHANNELS.terminal.attach, input) as import('../../shared/types/ipc').TerminalAttachResult
        if (res?.running && typeof res.ptyId === 'number' && typeof res.frameSeq === 'number') {
          terminalBridge.syncCursor(input.paneId, res.ptyId, res.frameSeq)
        }
        return res
      },
      stop: (input: import('../../shared/types/ipc').TerminalStopInput) => {
        terminalBridge.clearPane(input.paneId)
        return ipc.invoke(IPC_CHANNELS.terminal.stop, input) as Promise<void>
      },
      restart: (input: import('../../shared/types/ipc').TerminalStopInput) => {
        terminalBridge.clearPane(input.paneId)
        return ipc.invoke(IPC_CHANNELS.terminal.restart, input) as Promise<void>
      },
      onExit: (paneId: string, listener: (event: TerminalExitEvent) => void) =>
        terminalExit(paneId, (event) => { terminalBridge.clearPane(paneId); listener(event) }),
      onBranchChanged: terminalBranch,
      sizeLease: (paneId: string, takeBack?: boolean) => ipc.invoke(IPC_CHANNELS.terminal.sizeLease, paneId, takeBack === true) as Promise<TerminalSizeLease | null>,
      onSizeLeaseChanged: terminalSizeLease,
      onActivity: terminalActivity,
      getTransportStats: terminalBridge.getStats
    }),
    agent: {
      list: () => ipc.invoke(IPC_CHANNELS.agent.list) as Promise<AgentProfile[]>,
      create: (input) => ipc.invoke(IPC_CHANNELS.agent.create, input) as Promise<AgentProfile>,
      update: (id, input) => ipc.invoke(IPC_CHANNELS.agent.update, id, input) as Promise<AgentProfile>,
      delete: (id) => ipc.invoke(IPC_CHANNELS.agent.delete, id) as Promise<void>,
      discover: (forceRefresh) => ipc.invoke(IPC_CHANNELS.agent.discover, forceRefresh) as Promise<AgentReadiness[]>,
      getReadiness: () => ipc.invoke(IPC_CHANNELS.agent.getReadiness) as Promise<AgentReadiness[]>,
      compatibility: () => ipc.invoke(IPC_CHANNELS.agent.compatibility) as Promise<import('../../shared/providerCompatibility').ProviderCompatibility | null>
    },
    tasks: bind<OxeApi['tasks']>(IPC_CHANNELS.tasks, {
      onVerifyOutput: sub(IPC_CHANNELS.tasks.onVerifyOutput)
    }),
    fs: bind<OxeApi['fs']>(IPC_CHANNELS.fs, {
      onFileChanged: sub(IPC_CHANNELS.fs.onFileChanged)
    }),
    git: bind<OxeApi['git']>(IPC_CHANNELS.git, {
      onDiffUpdate: sub(IPC_CHANNELS.git.onDiffUpdate)
    }),
    search: {
      run: (input) => ipc.invoke(IPC_CHANNELS.search.run, input) as Promise<import('../../shared/types/search').SearchResult>,
      cancel: () => ipc.invoke(IPC_CHANNELS.search.cancel) as Promise<void>,
      listFiles: (input) => ipc.invoke(IPC_CHANNELS.search.listFiles, input) as Promise<import('../../shared/types/search').SearchFilesResult>
    },
    clipboard: {
      saveImageToTemp: () => ipc.invoke(IPC_CHANNELS.clipboard.saveImageToTemp) as Promise<string | null>,
      readText: () => ipc.invoke(IPC_CHANNELS.clipboard.readText) as Promise<string>,
      writeText: (text) => ipc.invoke(IPC_CHANNELS.clipboard.writeText, text) as Promise<boolean>,
      edit: (command) => ipc.invoke(IPC_CHANNELS.clipboard.edit, command) as Promise<boolean>
    },
    oxeQuery: {
      call: (op, input) => ipc.invoke(IPC_CHANNELS.oxeQuery.call, { op, input }) as never,
      onEvent: listener => subscribe<import('../../shared/types/oxequery').OxeQueryEvent>(ipc, IPC_CHANNELS.oxeQuery.onEvent, listener)
    },
    oxePod: {
      call: (op, input) => ipc.invoke(IPC_CHANNELS.oxePod.call, { op, input }) as never,
      onEvent: listener => subscribe<import('../../shared/types/oxepod').OxePodEvent>(ipc, IPC_CHANNELS.oxePod.onEvent, listener)
    },
    remote: {
      status: () => ipc.invoke(IPC_CHANNELS.remote.status) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      devices: () => ipc.invoke(IPC_CHANNELS.remote.devices) as Promise<import('../../shared/types/remote').RemoteDevice[]>,
      onChanged: listener => subscribe<import('../../shared/types/remote').RemoteChange>(ipc, IPC_CHANNELS.remote.changed, listener),
      onPairingFailed: listener => subscribe<import('../../shared/messages').MainMessage>(ipc, IPC_CHANNELS.remote.pairingFailed, listener),
      setEnabled: input => ipc.invoke(IPC_CHANNELS.remote.setEnabled, input) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      startPairing: input => (input ? ipc.invoke(IPC_CHANNELS.remote.startPairing, input) : ipc.invoke(IPC_CHANNELS.remote.startPairing)) as Promise<import('../../shared/types/remote').RemotePairingOffer>,
      cancelPairing: () => ipc.invoke(IPC_CHANNELS.remote.cancelPairing) as Promise<void>,
      answerPairing: input => ipc.invoke(IPC_CHANNELS.remote.answerPairing, input) as Promise<void>,
      revoke: input => ipc.invoke(IPC_CHANNELS.remote.revoke, input) as Promise<void>,
      rename: input => ipc.invoke(IPC_CHANNELS.remote.rename, input) as Promise<import('../../shared/types/remote').RemoteDevice>,
      setDesktopName: input => ipc.invoke(IPC_CHANNELS.remote.setDesktopName, input) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      setPhoneWrite: input => ipc.invoke(IPC_CHANNELS.remote.setPhoneWrite, input) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      setPhoneHidden: input => ipc.invoke(IPC_CHANNELS.remote.setPhoneHidden, input) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      setAllowVpn: input => ipc.invoke(IPC_CHANNELS.remote.setAllowVpn, input) as Promise<import('../../shared/types/remote').RemoteGatewayStatus>,
      firewallStatus: () => ipc.invoke(IPC_CHANNELS.remote.firewallStatus) as Promise<import('../../shared/types/remote').RemoteFirewallStatus>,
      firewallRepair: () => ipc.invoke(IPC_CHANNELS.remote.firewallRepair) as Promise<import('../../shared/types/remote').RemoteFirewallChange>,
      firewallUndo: () => ipc.invoke(IPC_CHANNELS.remote.firewallUndo) as Promise<import('../../shared/types/remote').RemoteFirewallChange>,
      vpnDiagnostics: () => ipc.invoke(IPC_CHANNELS.remote.vpnDiagnostics) as Promise<import('../../shared/types/remote').RemoteVpnDiagnostics>
    },
    agentHooks: {
      status: () => ipc.invoke(IPC_CHANNELS.agentHooks.status) as Promise<import('../../shared/types/agent-hooks').AgentHooksStatus[]>,
      install: (agent) => ipc.invoke(IPC_CHANNELS.agentHooks.install, agent) as Promise<import('../../shared/types/agent-hooks').AgentHooksStatus>,
      remove: (agent) => ipc.invoke(IPC_CHANNELS.agentHooks.remove, agent) as Promise<import('../../shared/types/agent-hooks').AgentHooksStatus>,
      onStatus: (listener) =>
        subscribe<import('../../shared/types/agent-hooks').AgentHookStatusEvent>(ipc, IPC_CHANNELS.agentHooks.onStatus, listener),
      onLocation: (listener) =>
        subscribe<import('../../shared/types/agent-hooks').AgentHookLocationEvent>(ipc, IPC_CHANNELS.agentHooks.onLocation, listener)
    },
    notifications: {
      notify: (payload) => ipc.invoke(IPC_CHANNELS.notifications.notify, payload) as Promise<boolean>,
      setEnabled: (enabled) => ipc.invoke(IPC_CHANNELS.notifications.setEnabled, enabled) as Promise<void>,
      onActivate: (listener) =>
        subscribe<{ paneId: string; workspaceId: string }>(ipc, IPC_CHANNELS.notifications.onActivate, listener)
    },
    approvals: {
      list: () => ipc.invoke(IPC_CHANNELS.approvals.list) as Promise<import('../../shared/types/approvals').ApprovalRequest[]>,
      respond: input => ipc.invoke(IPC_CHANNELS.approvals.respond, input) as Promise<import('../../shared/types/approvals').ApprovalCallResult>,
      ack: input => ipc.invoke(IPC_CHANNELS.approvals.ack, input) as Promise<import('../../shared/types/approvals').ApprovalCallResult>,
      unavailable: input => ipc.invoke(IPC_CHANNELS.approvals.unavailable, input) as Promise<import('../../shared/types/approvals').ApprovalCallResult>,
      history: () => ipc.invoke(IPC_CHANNELS.approvals.history) as Promise<import('../../shared/types/approvals').ApprovalHistoryEntry[]>,
      preview: requestId => ipc.invoke(IPC_CHANNELS.approvals.preview, requestId) as Promise<import('../../shared/types/approvals').ApprovalDatabasePreview>,
      alwaysAllow: requestId => ipc.invoke(IPC_CHANNELS.approvals.alwaysAllow, requestId) as Promise<import('../../shared/types/approvals').ApprovalAlwaysAllowResult>,
      onRequested: listener => subscribe<import('../../shared/types/approvals').ApprovalRequest>(ipc, IPC_CHANNELS.approvals.onRequested, listener),
      onResolved: listener => subscribe<import('../../shared/types/approvals').ApprovalResolved>(ipc, IPC_CHANNELS.approvals.onResolved, listener),
      onOpenRequest: listener => subscribe<string>(ipc, IPC_CHANNELS.approvals.openRequest, listener)
    },
    agentPermissions: {
      list: input => ipc.invoke(IPC_CHANNELS.agentPermissions.list, input) as Promise<import('../../shared/types/agent-permissions').AgentPermissionsPage>,
      revokeRule: id => ipc.invoke(IPC_CHANNELS.agentPermissions.revokeRule, id) as Promise<import('../../shared/types/agent-permissions').AgentPermissionsChange>,
      setDatabaseAccess: input => ipc.invoke(IPC_CHANNELS.agentPermissions.setDatabaseAccess, input) as Promise<import('../../shared/types/agent-permissions').AgentPermissionsChange>,
      setHostAccess: input => ipc.invoke(IPC_CHANNELS.agentPermissions.setHostAccess, input) as Promise<import('../../shared/types/agent-permissions').AgentPermissionsChange>,
      undo: token => ipc.invoke(IPC_CHANNELS.agentPermissions.undo, token) as Promise<import('../../shared/types/agent-permissions').AgentPermissionsUndo>,
      onChanged: listener => subscribe<void>(ipc, IPC_CHANNELS.agentPermissions.changed, () => listener())
    },
    activity: {
      recent: () => ipc.invoke(IPC_CHANNELS.activity.recent) as Promise<import('../../shared/types/activity').ActivityRecent>,
      record: entries => ipc.invoke(IPC_CHANNELS.activity.record, entries) as Promise<import('../../shared/types/activity').ActivityRecordResult>,
      seen: at => ipc.invoke(IPC_CHANNELS.activity.seen, at) as Promise<import('../../shared/types/activity').ActivitySeenResult>,
      resolve: input => ipc.invoke(IPC_CHANNELS.activity.resolve, input) as Promise<import('../../shared/types/activity').ActivityResolveResult>
    },
    oxe: {
      detect: (force) => ipc.invoke(IPC_CHANNELS.oxe.detect, force) as Promise<import('../../shared/types/oxe').OxeDetect>,
      status: (rootPath, force) => ipc.invoke(IPC_CHANNELS.oxe.status, rootPath, force) as Promise<import('../../shared/types/oxe').OxeStatusResult>,
      statusSummary: (rootPath, force) => ipc.invoke(IPC_CHANNELS.oxe.statusSummary, rootPath, force) as Promise<import('../../shared/types/oxe').OxeSummaryResult>,
      openDashboard: (rootPath) => ipc.invoke(IPC_CHANNELS.oxe.openDashboard, rootPath) as Promise<{ ok: boolean; error: string | null }>,
      startDashboard: (rootPath) => ipc.invoke(IPC_CHANNELS.oxe.startDashboard, rootPath) as Promise<import('../../shared/types/oxe').OxeDashboardHandle>,
      stopDashboard: (rootPath) => ipc.invoke(IPC_CHANNELS.oxe.stopDashboard, rootPath) as Promise<{ ok: boolean }>,
      watchEvents: (rootPath) => ipc.invoke(IPC_CHANNELS.oxe.watchEvents, rootPath) as Promise<{ ok: boolean }>,
      unwatchEvents: (rootPath) => ipc.invoke(IPC_CHANNELS.oxe.unwatchEvents, rootPath) as Promise<{ ok: boolean }>,
      onEventsChanged: (listener) => subscribe<{ rootPath: string }>(ipc, IPC_CHANNELS.oxe.onEventsChanged, listener)
    },
    copilot: {
      credits: (force) => ipc.invoke(IPC_CHANNELS.copilot.credits, force) as Promise<import('../../shared/types/copilot').CopilotCredits>
    },
    agentCredits: {
      get: (input) => ipc.invoke(IPC_CHANNELS.agentCredits.get, input) as Promise<import('../../shared/types/agentCredits').AgentCreditsSnapshot>
    },
    contextUsage: {
      get: (input) => ipc.invoke(IPC_CHANNELS.contextUsage.get, input) as Promise<import('../../shared/types/contextUsage').ContextUsageChip>
    },
    github: bind<OxeApi['github']>(IPC_CHANNELS.github, {
      listWorktreesPanel: inv(IPC_CHANNELS.worktreesPanel.list),
      removeWorktreePanel: inv(IPC_CHANNELS.worktreesPanel.remove)
    }),
    pullRequest: {
      state: (input) => ipc.invoke(IPC_CHANNELS.pullRequest.state, input) as Promise<import('../../shared/types/pull-request').PullRequestState>
    },
    worktreesPanel: {
      list: (input) =>
        ipc.invoke(IPC_CHANNELS.worktreesPanel.list, input) as Promise<import('../main/services/github/worktrees-panel').WorktreesPanelRow[]>,
      remove: (input) =>
        ipc.invoke(IPC_CHANNELS.worktreesPanel.remove, input) as Promise<import('../main/services/github/worktrees-panel').WorktreesPanelRemoveResult>
    },
    integration: {
      listGroups: (input) => ipc.invoke(IPC_CHANNELS.integration.listGroups, input ?? {}) as Promise<import('../../shared/types/integration').IntegrationGroup[]>,
      createGroup: (input) => ipc.invoke(IPC_CHANNELS.integration.createGroup, input) as Promise<import('../../shared/types/integration').IntegrationGroup>,
      updateGroup: (input) => ipc.invoke(IPC_CHANNELS.integration.updateGroup, input) as Promise<import('../../shared/types/integration').IntegrationGroup>,
      deleteGroup: (groupId) => ipc.invoke(IPC_CHANNELS.integration.deleteGroup, groupId) as Promise<void>,
      addMember: (input) => ipc.invoke(IPC_CHANNELS.integration.addMember, input) as Promise<import('../../shared/types/integration').IntegrationGroup>,
      updateMember: (input) => ipc.invoke(IPC_CHANNELS.integration.updateMember, input) as Promise<import('../../shared/types/integration').IntegrationGroup>,
      removeMember: (memberId) => ipc.invoke(IPC_CHANNELS.integration.removeMember, memberId) as Promise<import('../../shared/types/integration').IntegrationGroup>,
      attachSession: (input) => ipc.invoke(IPC_CHANNELS.integration.attachSession, input) as Promise<import('../../shared/types/integration').IntegrationSession>,
      listHandoffs: (groupId) => ipc.invoke(IPC_CHANNELS.integration.listHandoffs, groupId) as Promise<import('../../shared/types/integration').IntegrationHandoff[]>,
      createHandoff: (input) => ipc.invoke(IPC_CHANNELS.integration.createHandoff, input) as Promise<import('../../shared/types/integration').IntegrationHandoff>,
      updateHandoff: (input) => ipc.invoke(IPC_CHANNELS.integration.updateHandoff, input) as Promise<import('../../shared/types/integration').IntegrationHandoff>,
      buildContext: (input) => ipc.invoke(IPC_CHANNELS.integration.buildContext, input) as Promise<import('../../shared/types/integration').IntegrationContextResult>
    },
    background: {
      list: (workspaceId) => ipc.invoke(IPC_CHANNELS.background.list, workspaceId) as Promise<import('../../shared/types/background').BackgroundJob[]>,
      start: (input) => ipc.invoke(IPC_CHANNELS.background.start, input) as Promise<import('../../shared/types/background').BackgroundJob>,
      stop: (jobId) => ipc.invoke(IPC_CHANNELS.background.stop, jobId) as Promise<void>,
      remove: (jobId) => ipc.invoke(IPC_CHANNELS.background.remove, jobId) as Promise<void>,
      getOutput: (jobId) => ipc.invoke(IPC_CHANNELS.background.getOutput, jobId) as Promise<import('../../shared/types/background').BackgroundJobOutputChunk>,
      onOutput: (listener) => subscribe<import('../../shared/types/background').BackgroundJobOutputEvent>(ipc, IPC_CHANNELS.background.onOutput, listener),
      onUpdate: (listener) => subscribe<import('../../shared/types/background').BackgroundJobUpdateEvent>(ipc, IPC_CHANNELS.background.onUpdate, listener)
    },
    session: {
      list: (input) => ipc.invoke(IPC_CHANNELS.session.list, input) as Promise<import('../../shared/types/session').SessionSummary[]>,
      onPartial: (listener) => subscribe<import('../../shared/types/session').SessionListPartialEvent>(ipc, IPC_CHANNELS.session.onPartial, listener),
      fork: (input) => ipc.invoke(IPC_CHANNELS.session.fork, input) as Promise<import('../../shared/types/session').ForkSessionResult>,
      delete: (input) => ipc.invoke(IPC_CHANNELS.session.delete, input) as Promise<boolean>,
      cleanup: (input) => ipc.invoke(IPC_CHANNELS.session.cleanup, input) as Promise<number>,
      search: (input) => ipc.invoke(IPC_CHANNELS.session.search, input) as Promise<import('../../shared/types/session-search').SessionSearchResult>
    },
    skill: {
      list: (input) => ipc.invoke(IPC_CHANNELS.skill.list, input ?? {}) as Promise<import('../../shared/types/skill').SkillDefinition[]>,
      get: (name) => ipc.invoke(IPC_CHANNELS.skill.get, name) as Promise<import('../../shared/types/skill').SkillDefinition | null>,
      invoke: (input) => ipc.invoke(IPC_CHANNELS.skill.invoke, input) as Promise<void>,
      create: (input) => ipc.invoke(IPC_CHANNELS.skill.create, input) as Promise<import('../../shared/types/skill').SkillDefinition>,
      onChange: (listener) => subscribe<void>(ipc, IPC_CHANNELS.skill.onChange, () => listener())
    },
    mcp: {
      list: (workspaceId) => ipc.invoke(IPC_CHANNELS.mcp.list, workspaceId) as Promise<import('../../shared/types/mcp').McpServer[]>,
      create: (input) => ipc.invoke(IPC_CHANNELS.mcp.create, input) as Promise<import('../../shared/types/mcp').McpServer>,
      update: (input) => ipc.invoke(IPC_CHANNELS.mcp.update, input) as Promise<import('../../shared/types/mcp').McpServer>,
      delete: (id) => ipc.invoke(IPC_CHANNELS.mcp.delete, id) as Promise<void>,
      start: (id) => ipc.invoke(IPC_CHANNELS.mcp.start, id) as Promise<import('../../shared/types/mcp').McpToolDescriptor[]>,
      test: (id) => ipc.invoke(IPC_CHANNELS.mcp.test, id) as Promise<import('../../shared/types/mcp').McpServer>,
      diagnose: (id) => ipc.invoke(IPC_CHANNELS.mcp.diagnose, id) as Promise<import('../../shared/types/mcp').McpDiagnosis>,
      stop: (id) => ipc.invoke(IPC_CHANNELS.mcp.stop, id) as Promise<void>,
      openSignIn: (id) => ipc.invoke(IPC_CHANNELS.mcp.openSignIn, id) as Promise<boolean>,
      discover: (workspaceId) => ipc.invoke(IPC_CHANNELS.mcp.discover, workspaceId) as Promise<import('../../shared/types/mcp').McpDiscoverySource[]>,
      importDiscovered: (input) => ipc.invoke(IPC_CHANNELS.mcp.importDiscovered, input) as Promise<import('../../shared/types/mcp').McpImportResult>,
      callTool: (input) => ipc.invoke(IPC_CHANNELS.mcp.callTool, input) as Promise<import('../../shared/types/mcp').McpCallToolResult>,
      listResources: (serverId) => ipc.invoke(IPC_CHANNELS.mcp.listResources, serverId) as Promise<import('../../shared/types/mcp').McpResourceDescriptor[]>,
      readResource: (input) => ipc.invoke(IPC_CHANNELS.mcp.readResource, input) as Promise<import('../../shared/types/mcp').McpReadResourceResult>,
      connectOAuth: (serverId) => ipc.invoke(IPC_CHANNELS.mcp.connectOAuth, serverId) as Promise<import('../../shared/types/mcp').McpOAuthConnectResult>,
      disconnectOAuth: (serverId) => ipc.invoke(IPC_CHANNELS.mcp.disconnectOAuth, serverId) as Promise<import('../../shared/types/mcp').McpOAuthStatus>,
      oauthStatus: (serverId) => ipc.invoke(IPC_CHANNELS.mcp.oauthStatus, serverId) as Promise<import('../../shared/types/mcp').McpOAuthStatus>,
      onHealth: (listener) => subscribe<import('../../shared/types/mcp').McpServerHealthEvent>(ipc, IPC_CHANNELS.mcp.onHealth, listener)
    },
    agents: createAgentsApi(ipc),
    agentState: {
      list: (workspaceId) => ipc.invoke(IPC_CHANNELS.agentState.list, workspaceId) as Promise<import('../../shared/types/agent-state').PaneAgentState[]>,
      markSeen: (paneId) => ipc.invoke(IPC_CHANNELS.agentState.markSeen, paneId) as Promise<void>,
      explain: (paneId) => ipc.invoke(IPC_CHANNELS.agentState.explain, paneId) as Promise<unknown>,
      onChanged: (listener) => subscribe<import('../../shared/types/agent-state').PaneAgentStateEvent>(ipc, IPC_CHANNELS.agentState.onChanged, listener)
    },
    mcpInternal: {
      toolGroups: (input) => ipc.invoke(IPC_CHANNELS.mcpInternal.toolGroups, input) as Promise<import('../../shared/types/mcp-tools').McpToolGroupsReport>,
      toolRules: (input) => ipc.invoke(IPC_CHANNELS.mcpInternal.toolRules, input) as Promise<import('../../shared/types/mcp-tools').McpToolRule[]>,
      setToolRule: (input) => ipc.invoke(IPC_CHANNELS.mcpInternal.setToolRule, input) as Promise<import('../../shared/types/mcp-tools').McpToolRule[]>,
      setToolGroupMode: (input) => ipc.invoke(IPC_CHANNELS.mcpInternal.setToolGroupMode, input) as Promise<import('../../shared/types/mcp-tools').McpToolGroupsReport>,
      getStatus: () => ipc.invoke(IPC_CHANNELS.mcpInternal.getStatus) as Promise<import('../../shared/types/mcp-internal').InternalMcpStatus>,
      regenerateToken: () => ipc.invoke(IPC_CHANNELS.mcpInternal.regenerateToken) as Promise<import('../../shared/types/mcp-internal').InternalMcpStatus>,
      onWebPreview: (listener) => subscribe<import('../../shared/types/mcp-internal').InternalMcpWebPreviewEvent>(ipc, IPC_CHANNELS.mcpInternal.onWebPreview, listener),
      onWorktreeChanged: (listener) => subscribe<import('../../shared/types/mcp-internal').InternalMcpWorktreeChangedEvent>(ipc, IPC_CHANNELS.mcpInternal.onWorktreeChanged, listener),
      actionAudit: (limit) => ipc.invoke(IPC_CHANNELS.mcpInternal.actionAudit, limit) as Promise<import('../../shared/types/mcp-internal').AgentActionEntry[]>,
      exportAudit: () => ipc.invoke(IPC_CHANNELS.mcpInternal.exportAudit) as Promise<string | null>
    },
    // R0b: no argument crosses: main picks the newest export file itself.
    dataExport: bind<OxeApi['dataExport']>(IPC_CHANNELS.dataExport),
    browserPreview: bind<OxeApi['browserPreview']>(IPC_CHANNELS.browserPreview, {
      onEvent: sub(IPC_CHANNELS.browserPreview.onEvent)
    }),
    oxeContext: {
      buildPaneManifest: (input) => ipc.invoke(IPC_CHANNELS.oxeContext.buildPaneManifest, input) as Promise<string>
    },
    diagnostics: {
      getSnapshot: () => ipc.invoke(IPC_CHANNELS.diagnostics.getSnapshot) as Promise<import('../../shared/types/diagnostics').DiagnosticsSnapshot>,
      exportReport: () => ipc.invoke(IPC_CHANNELS.diagnostics.exportReport) as Promise<string | null>,
      reportInteractive: () => ipc.invoke(IPC_CHANNELS.diagnostics.reportInteractive) as Promise<void>,
      buildIssueReport: () => ipc.invoke(IPC_CHANNELS.diagnostics.buildIssueReport) as Promise<import('../../shared/issue-report').IssueReport>,
      recordFirstAnswer: (input) => ipc.invoke(IPC_CHANNELS.diagnostics.recordFirstAnswer, input) as Promise<void>,
      watch: (input) => ipc.invoke(IPC_CHANNELS.diagnostics.watch, input ?? {}) as Promise<{ subscriptionId: string }>,
      unwatch: (input) => ipc.invoke(IPC_CHANNELS.diagnostics.unwatch, input) as Promise<void>,
      onMetrics: (listener) => subscribe<import('../../shared/types/diagnostics').DiagnosticsMetrics>(ipc, IPC_CHANNELS.diagnostics.onMetrics, listener),
      incidents: (input) => ipc.invoke(IPC_CHANNELS.diagnostics.incidents, input ?? {}) as Promise<import('../../shared/types/diagnostics').DiagnosticsIncident[]>,
      clearIncidents: () => ipc.invoke(IPC_CHANNELS.diagnostics.clearIncidents) as Promise<void>,
      onIncidentsChanged: (listener) => subscribe<{ count: number }>(ipc, IPC_CHANNELS.diagnostics.onIncidentsChanged, listener),
      previewBundle: () => ipc.invoke(IPC_CHANNELS.diagnostics.previewBundle) as Promise<import('../../shared/types/diagnostics').DiagnosticsBundlePreview>,
      exportBundle: () => ipc.invoke(IPC_CHANNELS.diagnostics.exportBundle) as Promise<string | null>,
      analysisSummary: () => ipc.invoke(IPC_CHANNELS.diagnostics.analysisSummary) as Promise<string>,
      reportPerf: (batch) => ipc.invoke(IPC_CHANNELS.diagnostics.reportPerf, batch) as Promise<void>,
      reportRendererError: (input) => ipc.invoke(IPC_CHANNELS.diagnostics.reportRendererError, input) as Promise<void>,
      agentProcesses: inv(IPC_CHANNELS.diagnostics.agentProcesses)
    },
    policy: {
      get: (workspaceId) => ipc.invoke(IPC_CHANNELS.policy.get, workspaceId ?? null) as Promise<import('../../shared/policy').PolicyView>,
      acceptChange: input => ipc.invoke(IPC_CHANNELS.policy.acceptChange, input) as Promise<import('../../shared/policy').PolicyView>,
      reviewChange: input => ipc.invoke(IPC_CHANNELS.policy.reviewChange, input) as Promise<import('../../shared/policy').PolicyView>,
      onChanged: listener => subscribe<import('../../shared/policy').PolicyChangedEvent>(ipc, IPC_CHANNELS.policy.onChanged, listener)
    },
    httpAudit: {
      list: (query) => ipc.invoke(IPC_CHANNELS.httpAudit.list, query) as Promise<import('../../shared/types/http-audit').HttpAuditPage>,
      onChanged: (listener) => subscribe<{ workspaceId: string }>(ipc, HTTP_AUDIT_CHANGED_CHANNEL, listener)
    },
    android: {
      status: () => ipc.invoke(IPC_CHANNELS.android.status) as Promise<import('../../shared/types/ipc').AndroidMirrorStatus>,
      connect: (input) => ipc.invoke(IPC_CHANNELS.android.connect, input) as Promise<{ ok: boolean } | void>,
      disconnect: (input) => ipc.invoke(IPC_CHANNELS.android.disconnect, input) as Promise<void>,
      tap: (input) => ipc.invoke(IPC_CHANNELS.android.tap, input) as Promise<void>,
      swipe: (input) => ipc.invoke(IPC_CHANNELS.android.swipe, input) as Promise<void>,
      key: (input) => ipc.invoke(IPC_CHANNELS.android.key, input) as Promise<void>,
      rotate: (input) => ipc.invoke(IPC_CHANNELS.android.rotate, input) as Promise<void>,
      screenshot: (input) => ipc.invoke(IPC_CHANNELS.android.screenshot, input) as Promise<{ path: string; name: string }>,
      setAgentsCanSee: (input) => ipc.invoke(IPC_CHANNELS.android.setAgentsCanSee, input) as Promise<void>,
      startEmulator: (avd, options) => ipc.invoke(IPC_CHANNELS.android.startEmulator, avd, options) as Promise<void>,
      pickApk: (input) => ipc.invoke(IPC_CHANNELS.androidActions.pickApk, input) as Promise<import('../../shared/types/ipc').AndroidApkPick | null>,
      installApk: (input) => ipc.invoke(IPC_CHANNELS.androidActions.installApk, input) as Promise<import('../../shared/types/ipc').AndroidActionOutcome>,
      openLink: (input) => ipc.invoke(IPC_CHANNELS.androidActions.openLink, input) as Promise<import('../../shared/types/ipc').AndroidActionOutcome>,
      pair: (input) => ipc.invoke(IPC_CHANNELS.androidActions.pair, input) as Promise<import('../../shared/types/ipc').AndroidActionOutcome>,
      stopEmulator: (input) => ipc.invoke(IPC_CHANNELS.androidActions.stopEmulator, input) as Promise<import('../../shared/types/ipc').AndroidActionOutcome>,
      onChanged: (listener) => subscribe<import('../../shared/types/ipc').AndroidMirrorStatus | undefined>(ipc, IPC_CHANNELS.android.changed, listener),
      onFrame: (listener) => subscribe<import('../../shared/types/ipc').AndroidMirrorFrame>(ipc, IPC_CHANNELS.android.frame, listener),
      onOpenPanel: (listener) => subscribe<import('../../shared/types/android').AndroidOpenPanelRequest>(ipc, IPC_CHANNELS.android.openPanel, listener)
    },
    schedules: bind<OxeApi['schedules']>(IPC_CHANNELS.schedules, {
      onChanged: sub(IPC_CHANNELS.schedules.changed)
    }),
    agentActivity: {
      list: (query) => ipc.invoke(IPC_CHANNELS.agentActivity.list, query) as Promise<import('../../shared/types/agent-activity').AgentActivityPage>,
      detail: (id) => ipc.invoke(IPC_CHANNELS.agentActivity.detail, id) as Promise<Record<string, unknown> | null>,
      badge: (query) => ipc.invoke(IPC_CHANNELS.agentActivity.badge, query) as Promise<import('../../shared/types/agent-activity').AgentActivityBadge>,
      onChanged: listener => subscribe<import('../../shared/types/agent-activity').AgentActivityChange>(ipc, IPC_CHANNELS.agentActivity.changed, listener)
    },
    paneConversation: {
      has: paneId => ipc.invoke(IPC_CHANNELS.paneConversation.has, paneId) as Promise<boolean>,
      page: input => ipc.invoke(IPC_CHANNELS.paneConversation.page, input) as Promise<import('../../shared/types/ipc').PaneConversationPageResult>,
      watch: paneId => ipc.invoke(IPC_CHANNELS.paneConversation.watch, paneId) as Promise<void>,
      unwatch: paneId => ipc.invoke(IPC_CHANNELS.paneConversation.unwatch, paneId) as Promise<void>,
      onChanged: listener => subscribe<{ paneId: string }>(ipc, IPC_CHANNELS.paneConversation.changed, listener)
    },
    featureUsage: {
      state: () => ipc.invoke(IPC_CHANNELS.featureUsage.state) as Promise<import('../../shared/feature-usage').FeatureUsageStatus>,
      setEnabled: input => ipc.invoke(IPC_CHANNELS.featureUsage.setEnabled, input) as Promise<import('../../shared/feature-usage').FeatureUsageStatus>,
      export: () => ipc.invoke(IPC_CHANNELS.featureUsage.export) as Promise<{ path: string } | null>,
      clear: () => ipc.invoke(IPC_CHANNELS.featureUsage.clear) as Promise<import('../../shared/feature-usage').FeatureUsageStatus>,
      record: feature => ipc.invoke(IPC_CHANNELS.featureUsage.record, feature) as Promise<void>,
      onChanged: listener => subscribe<import('../../shared/feature-usage').FeatureUsageStatus>(ipc, IPC_CHANNELS.featureUsage.changed, listener)
    },
    hostsProxy: bind<OxeApi['hostsProxy']>(IPC_CHANNELS.hostsProxy, {
      onChanged: sub(IPC_CHANNELS.hostsProxy.changed)
    }),
    repository: bind<OxeApi['repository']>(IPC_CHANNELS.repository),
    remoteHosts: {
      call: (op, input) => ipc.invoke(IPC_CHANNELS.remoteHosts.call, { op, input }) as never,
      onChanged: listener => subscribe<void>(ipc, IPC_CHANNELS.remoteHosts.changed, () => listener())
    },
    oxeAgents: bind<NonNullable<OxeApi['oxeAgents']>>(IPC_CHANNELS.oxeAgents, {
      onOpenAgent: sub<import('../../shared/types/oxe-agents').OxeAgentOpenRequest>(IPC_CHANNELS.oxeAgents.onOpenAgent)
    }),
    channel: bind<NonNullable<OxeApi['channel']>>(IPC_CHANNELS.channel, {
      onChanged: sub<string>(IPC_CHANNELS.channel.changed)
    })
  }
}

function createPaneSubscriber<TPayload extends { paneId: string }>(
  ipc: PreloadIpc,
  channel: string
): (paneId: string, listener: (event: TPayload) => void) => () => void {
  const listeners = new Map<string, Set<(event: TPayload) => void>>()
  let wrapped: ((event: IpcRendererEvent, payload: unknown) => void) | null = null

  return (paneId, listener) => {
    let paneListeners = listeners.get(paneId)
    if (!paneListeners) {
      paneListeners = new Set()
      listeners.set(paneId, paneListeners)
    }
    paneListeners.add(listener)

    if (!wrapped) {
      wrapped = (_event, payload) => {
        const event = payload as TPayload
        for (const target of listeners.get(event.paneId) ?? []) target(event)
      }
      ipc.on(channel, wrapped)
    }

    return () => {
      const targets = listeners.get(paneId)
      if (!targets) return
      targets.delete(listener)
      if (targets.size === 0) listeners.delete(paneId)
      if (listeners.size === 0 && wrapped) {
        ipc.removeListener(channel, wrapped)
        wrapped = null
      }
    }
  }
}

function subscribe<TPayload>(
  ipc: PreloadIpc,
  channel: string,
  listener: (event: TPayload) => void
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: unknown): void => {
    listener(payload as TPayload)
  }

  ipc.on(channel, wrapped)
  return () => ipc.removeListener(channel, wrapped)
}
