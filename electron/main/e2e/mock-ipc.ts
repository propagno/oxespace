/**
 * IPC handlers that stand in for every native subsystem during E2E runs.
 *
 * This module exists so the mocks are NOT in the production main bundle. They
 * used to live in index.ts, which meant ~475 lines of test doubles were
 * compiled into out/main/index.js and shipped, guarded only by a runtime env
 * check. index.ts now reaches them through a dynamic import inside that same
 * guard, so rollup emits them as a separate chunk that a normal launch never
 * loads or parses.
 *
 * Everything here is deliberately in-memory: no SQLite, no PTY, no gh. That is
 * what lets the E2E suite run on a machine with no native modules built, and
 * what makes the perf benchmark measure the renderer rather than the shell.
 */
import { registerEditCommandIpc } from '../ipc/clipboard.ipc'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { GitService } from '../services/git.service'
import { changedFilesCounterFor, parseChangedCountInput } from '../ipc/git.ipc'
import { defaultSplitShellProfileId, fallbackShellProfiles } from '../services/shell-profile.defaults'
// The one real service the mocks keep: file reads are what the editor and
// preview specs actually assert on, and faking a filesystem would test the fake.
import { FileSystemService } from '../services/file-system.service'
import { checkWorkspaceRoot, normalizeWorkspaceRoot } from '../services/workspace-root'
import { worktreeOrWorkspaceRoot } from '../ipc/file-system.ipc'
import { registerTerminalRestartMock } from './terminal-restart-mock'
import { parseWorktreePorcelain } from '../services/github/parsers'
import { registerOxeQueryMock } from './oxequery-mock'
import { mockContainers, registerOxePodMock } from './oxepod-mock'
import { registerMcpToolsMock } from './mcp-tools-mock'
import { registerDiagnosticsMock } from './diagnostics-mock'
import { registerRemoteMock } from './remote-mock'
import { registerActivityMock } from './activity-mock'
import { registerAgentsMock } from './agents-mock'
import { registerThreadSectionsMock } from './thread-sections-mock'
import { registerOpenExternalMock } from './open-external-mock'
import { registerAgentHooksMock } from './agent-hooks-mock'
import { registerOpenInMock } from './open-in-mock'
import { installMcpFixture } from './mcp-fixture'
import { registerApprovalsMock } from './approvals-mock'
import { registerApprovalsIpc } from '../ipc/approvals.ipc'
import { approvalCenter } from '../services/approvals'
import { registerCloseGuardMock } from './close-guard-mock'
import { installE2eAgentStateHook } from './agent-state-hook'
import { loadManifests } from '../services/agent-state/manifest'
import { BUNDLED_MANIFESTS } from '../services/agent-state/bundled-manifests'
import { broadcastAgentState, registerAgentStateIpc } from '../ipc/agent-state.ipc'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { ShellProfile, Workspace, WorkspaceLayout, WorkspaceLayoutPreset } from '../../../shared/types/workspace'
import type { GitCompareMode } from '../../../shared/types/git'
import type { PaneAgentResume } from '../../../shared/types/ipc'
import { planSplit } from '../../../shared/workspace-split'
import type { AppAbout, AppConnectivity } from '../../../shared/types/app'
import type { ThreadPendingRefusal, ThreadPendingRequestSummary, ThreadPendingResponseInput, ThreadPendingResponseResult, ThreadProjectCatalog } from '../../../shared/types/thread'
import { version as packageVersion } from '../../../package.json'
import { mainMessage } from '../../../shared/messages'
import { MainRefusal } from '../services/main-refusal'
import { requestOutcome } from '../../../shared/threadRequestOutcome'
import { registerE2eSideChat } from './side-chat-mock'

export function registerE2eMockIpcHandlers(): void {
  // Not a double: the Edit menu's commands act on the real window here too.
  registerEditCommandIpc()
  const shellProfiles: ShellProfile[] = fallbackShellProfiles()
  const workspaces: Workspace[] = []
  registerOxeQueryMock()
  registerOxePodMock()
  extendOxePodPanelMock(ipcMain)
  registerMcpToolsMock()
  registerDiagnosticsMock()
  registerRemoteMock()
  registerActivityMock()
  registerAgentsMock()
  registerThreadSectionsMock(id => workspaces.some(workspace => workspace.id === id))
  registerOpenExternalMock()
  ipcMain.handle(IPC_CHANNELS.dataExport.state, () => ({
    upgrade: false,
    file: null,
    exportedAt: null,
    shownNotice: true,
    error: null,
    removed: []
  }))
  ipcMain.handle(IPC_CHANNELS.dataExport.markNoticeShown, () => undefined)
  ipcMain.handle(IPC_CHANNELS.dataExport.exportAgain, () => ({ file: null }))
  ipcMain.handle(IPC_CHANNELS.dataExport.open, () => undefined)
  ipcMain.handle(IPC_CHANNELS.dataExport.reveal, () => undefined)
  registerAgentHooksMock()
  // Never in a packaged build: the gate is inside, on app.isPackaged (see mcp-fixture.ts).
  installMcpFixture(ipcMain, process.env, app.isPackaged)
  // The preview spec drives the real PreviewAutomation, which asks the real approval center: the window must answer
  // that center (B10), not the double, or its modal can neither ack nor answer and main asks natively too (#243).
  if (process.env.OXESPACE_E2E_PREVIEW_SERVICE) registerApprovalsIpc(approvalCenter)
  else registerApprovalsMock()
  // F26: the real close guard is not installed here, so app.close() never waits; specs ask through this double.
  registerCloseGuardMock(app.isPackaged, (channel, request) => {
    const windows = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed())
    for (const window of windows) window.webContents.send(channel, request)
    return windows.length > 0
  })
  // Never in a packaged build, and only when a spec asks for it: the gate is inside (see agent-state-hook.ts).
  let agentManifests: ReturnType<typeof loadManifests>['manifests'] | undefined
  installE2eAgentStateHook(globalThis, process.env, app.isPackaged, {
    findPane: paneId => workspaces.flatMap(workspace => workspace.panes).find(pane => pane.id === paneId) ?? null,
    manifests: () => (agentManifests ??= loadManifests(BUNDLED_MANIFESTS).manifests),
    emit: broadcastAgentState,
    sendHookStatus: event => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.agentHooks.onStatus, event) },
    registerIpc: registerAgentStateIpc
  })

  ipcMain.handle(IPC_CHANNELS.workspace.list, () => workspaces)
  ipcMain.handle(IPC_CHANNELS.workspace.shellProfiles, () => shellProfiles)
  ipcMain.handle(IPC_CHANNELS.workspace.create, (_event: IpcMainInvokeEvent, input: { rootPath: string; layout?: WorkspaceLayout; layoutPreset?: WorkspaceLayoutPreset; defaultShellProfileId?: string; autoStart?: boolean }) => {
    // The same refusal as the real handler: E2E runs create workspaces on real temporary folders.
    const rootPath = normalizeWorkspaceRoot(input.rootPath)
    const root = checkWorkspaceRoot(rootPath)
    if (!root.ok) return root
    const layout = input.layout ?? presetToLayout(input.layoutPreset ?? 4)
    const workspace: Workspace = {
      id: randomUUID(),
      name: rootPath.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? 'workspace',
      rootPath,
      layout,
      layoutPreset: input.layoutPreset ?? layoutToPreset(layout),
      themeId: 'midnight',
      uiDensity: 'default',
      defaultShellProfileId: input.defaultShellProfileId ?? 'builtin-claude',
      autoStart: input.autoStart !== false,
      isActive: true,
      editorVisible: false,
      editorExpanded: false,
      editorWidthPercent: 40,
      reviewPanelVisible: false,
      reviewPanelExpanded: false,
      reviewPanelWidthPercent: 40,
      githubPanelVisible: false,
      githubPanelExpanded: false,
      githubPanelWidthPercent: 40,
      githubActiveTab: 'status',
      backgroundPanelVisible: false,
      backgroundPanelExpanded: false,
      backgroundPanelWidthPercent: 28,
      worktreePanelVisible: false,
      worktreePanelExpanded: false,
      worktreePanelWidthPercent: 36, color: null,
      panes: []
    }
    workspace.panes = createMockPanes(workspace.id, layout)

    for (const item of workspaces) item.isActive = false
    workspaces.unshift(workspace)
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.setActive, (_event: IpcMainInvokeEvent, id: string) => {
    const workspace = workspaces.find((item) => item.id === id)
    if (!workspace) throw new Error(`Workspace ${id} not found`)
    for (const item of workspaces) item.isActive = item.id === id
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.delete, (_event: IpcMainInvokeEvent, id: string) => {
    const index = workspaces.findIndex((item) => item.id === id)
    if (index >= 0) workspaces.splice(index, 1)
  })
  ipcMain.handle(IPC_CHANNELS.workspace.closePane, (_event: IpcMainInvokeEvent, paneId: string) => {
    for (const workspace of workspaces) {
      const before = workspace.panes.length
      workspace.panes = workspace.panes.filter((pane) => pane.id !== paneId)
      if (workspace.panes.length !== before) return workspace
    }
    return null
  })
  ipcMain.handle(IPC_CHANNELS.workspace.splitPane, (_event: IpcMainInvokeEvent, input: { paneId: string; direction?: 'vertical' | 'horizontal' }) => {
    const workspace = workspaces.find((item) => item.panes.some((pane) => pane.id === input.paneId))
    if (!workspace) throw new Error(`Pane ${input.paneId} not found`)
    const source = workspace.panes.find((pane) => pane.id === input.paneId)
    if (!source) throw new Error(`Pane ${input.paneId} not found`)
    // The real rule (WorkspaceService.splitPane): the next preset, or a refusal; never a layout the grid has no preset for.
    const direction = input.direction === 'horizontal' ? 'horizontal' : 'vertical'
    const plan = planSplit(workspace.layout, workspace.panes, source, direction)
    if (!plan.ok) throw new Error(plan.reason === 'occupied' ? 'Target slot is already occupied' : `Cannot split ${direction}ly: layout limit reached`)
    const { layout: nextLayout, rowIndex: targetRow, columnIndex: targetColumn } = plan
    workspace.layout = nextLayout
    workspace.layoutPreset = layoutToPreset(nextLayout)
    workspace.panes.push({
      id: randomUUID(),
      workspaceId: workspace.id,
      type: 'terminal',
      rowIndex: targetRow,
      columnIndex: targetColumn,
      shellProfileId: defaultSplitShellProfileId(),
      status: 'idle',
      agentProfileId: null,
      agentName: null,
      displayName: null,
      createdAt: null,
      rootPath: null
    })
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.createPane, (_event: IpcMainInvokeEvent, input: { workspaceId: string }) => {
    const workspace = workspaces.find(w => w.id === input.workspaceId)
    if (!workspace) throw new Error('Workspace not found')
    const paneId = randomUUID()
    workspace.panes.push({ ...workspace.panes[0], id: paneId, rowIndex: 0,
      columnIndex: Math.max(...workspace.panes.map(p => p.columnIndex)) + 1, status: 'idle' })
    return { workspace, paneId }
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updatePaneType, (_event: IpcMainInvokeEvent, input: { paneId: string; type: Workspace['panes'][number]['type'] }) => {
    for (const workspace of workspaces) {
      const pane = workspace.panes.find((item) => item.id === input.paneId)
      if (pane) {
        pane.type = input.type
        pane.status = 'idle'
        return workspace
      }
    }
    throw new Error(`Pane ${input.paneId} not found`)
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateEditorState, (_event: IpcMainInvokeEvent, input: { workspaceId: string; editorVisible?: boolean; editorExpanded?: boolean; editorWidthPercent?: number }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.editorVisible = input.editorVisible ?? workspace.editorVisible
    workspace.editorExpanded = input.editorExpanded ?? workspace.editorExpanded
    workspace.editorWidthPercent = input.editorWidthPercent ?? workspace.editorWidthPercent
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateReviewState, (_event: IpcMainInvokeEvent, input: { workspaceId: string; reviewPanelVisible?: boolean; reviewPanelExpanded?: boolean; reviewPanelWidthPercent?: number }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.reviewPanelVisible = input.reviewPanelVisible ?? workspace.reviewPanelVisible
    workspace.reviewPanelExpanded = input.reviewPanelExpanded ?? workspace.reviewPanelExpanded
    workspace.reviewPanelWidthPercent = input.reviewPanelWidthPercent ?? workspace.reviewPanelWidthPercent
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateGitHubState, (_event: IpcMainInvokeEvent, input: { workspaceId: string; githubPanelVisible?: boolean; githubPanelExpanded?: boolean; githubPanelWidthPercent?: number; githubActiveTab?: Workspace['githubActiveTab'] }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.githubPanelVisible = input.githubPanelVisible ?? workspace.githubPanelVisible
    workspace.githubPanelExpanded = input.githubPanelExpanded ?? workspace.githubPanelExpanded
    workspace.githubPanelWidthPercent = input.githubPanelWidthPercent ?? workspace.githubPanelWidthPercent
    workspace.githubActiveTab = input.githubActiveTab ?? workspace.githubActiveTab
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateBackgroundState, (_event: IpcMainInvokeEvent, input: { workspaceId: string; backgroundPanelVisible?: boolean; backgroundPanelExpanded?: boolean; backgroundPanelWidthPercent?: number }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.backgroundPanelVisible = input.backgroundPanelVisible ?? workspace.backgroundPanelVisible
    workspace.backgroundPanelExpanded = input.backgroundPanelExpanded ?? workspace.backgroundPanelExpanded
    workspace.backgroundPanelWidthPercent = input.backgroundPanelWidthPercent ?? workspace.backgroundPanelWidthPercent
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateWorktreeState, (_event: IpcMainInvokeEvent, input: { workspaceId: string; worktreePanelVisible?: boolean; worktreePanelExpanded?: boolean; worktreePanelWidthPercent?: number }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.worktreePanelVisible = input.worktreePanelVisible ?? workspace.worktreePanelVisible
    workspace.worktreePanelExpanded = input.worktreePanelExpanded ?? workspace.worktreePanelExpanded
    workspace.worktreePanelWidthPercent = input.worktreePanelWidthPercent ?? workspace.worktreePanelWidthPercent
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.updateSettings, (_event: IpcMainInvokeEvent, input: { workspaceId: string; name?: string; themeId?: Workspace['themeId']; uiDensity?: Workspace['uiDensity']; defaultShellProfileId?: string; layoutPreset?: WorkspaceLayoutPreset; color?: number | null; accessCeiling?: Workspace['accessCeiling'] }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    // Same rules as WorkspaceService.updateSettings: an empty name keeps the old one; `color` null clears it (A8). Without
    // these the store's reconcile put the old values back in E2E (FL-19: a picked workspace color never stuck).
    if (input.name !== undefined) workspace.name = input.name.trim() || workspace.name
    if (input.color !== undefined) workspace.color = input.color
    if (input.accessCeiling !== undefined) workspace.accessCeiling = input.accessCeiling
    workspace.themeId = input.themeId ?? workspace.themeId
    workspace.uiDensity = input.uiDensity ?? workspace.uiDensity
    workspace.defaultShellProfileId = input.defaultShellProfileId ?? workspace.defaultShellProfileId
    if (input.layoutPreset) {
      workspace.layoutPreset = input.layoutPreset
      workspace.layout = presetToLayout(input.layoutPreset)
      workspace.panes = createMockPanes(workspace.id, workspace.layout)
    }
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.workspace.setPaneAgent, (_event: IpcMainInvokeEvent, input: { paneId: string; agentProfileId: string | null }) => {
    for (const workspace of workspaces) {
      const pane = workspace.panes.find((item) => item.id === input.paneId)
      if (!pane) continue
      pane.agentProfileId = input.agentProfileId
      pane.agentName = input.agentProfileId === 'agent-copilot' ? 'Copilot' : input.agentProfileId === 'agent-claude' ? 'Claude' : null
      return workspace
    }
    throw new Error(`Pane ${input.paneId} not found`)
  })
  ipcMain.handle(IPC_CHANNELS.workspace.pickFolder, () => null)
  // OXE-367: the mock's folders are always there; relinking points the workspace at the given folder.
  ipcMain.handle(IPC_CHANNELS.workspace.rootStatus, () => ({ available: true }))
  ipcMain.handle(IPC_CHANNELS.workspace.relink, (_event, input: { workspaceId: string; rootPath: string }) => {
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`)
    workspace.rootPath = normalizeWorkspaceRoot(input.rootPath)
    return workspace
  })
  ipcMain.handle(IPC_CHANNELS.diagnostics.getSnapshot, () => ({
    generatedAt: Date.now(), appVersion: packageVersion, platform: process.platform, arch: process.arch,
    nodeVersion: process.versions.node, electronVersion: process.versions.electron ?? 'unknown', workspaceCount: workspaces.length,
    checks: [
      { id: 'database', label: 'SQLite', tone: 'ok', detail: 'E2E mock' },
      { id: 'mcp', label: 'Internal MCP', tone: 'warning', detail: 'E2E mock' },
      { id: 'sandbox', label: 'Renderer sandbox', tone: 'ok', detail: 'enabled' }
    ]
  }))
  ipcMain.handle(IPC_CHANNELS.diagnostics.exportReport, () => null)
  ipcMain.handle(IPC_CHANNELS.diagnostics.buildIssueReport, () => ({ title: '[Bug] ', diagnosticLines: 2, body: ['## What happened', '', '## Environment', '', '- OXESpace: ' + packageVersion, '- System: E2E mock', ''].join('\n') }))
  ipcMain.handle(IPC_CHANNELS.diagnostics.recordFirstAnswer, () => undefined)
  ipcMain.handle(IPC_CHANNELS.policy.get, () => ({ sources: [], problems: [], locations: [{ layer: 'user', path: 'policy.json' }], changes: [] }))
  // B7.4: nothing is pending in the mock, so an answer finds no change (the window shows the C3 refusal).
  ipcMain.handle(IPC_CHANNELS.policy.acceptChange, () => { throw new Error('policy.change.notPending') })
  ipcMain.handle(IPC_CHANNELS.policy.reviewChange, () => { throw new Error('policy.change.notPending') })
  ipcMain.handle(IPC_CHANNELS.terminal.start, (_event: IpcMainInvokeEvent, input: { paneId: string }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC_CHANNELS.terminal.onData, { paneId: input.paneId, data: 'PS> ' })
    }
  })
  ipcMain.handle(IPC_CHANNELS.terminal.write, (_event: IpcMainInvokeEvent, input: { paneId: string; data: string }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC_CHANNELS.terminal.onData, { paneId: input.paneId, data: input.data })
    }
  })
  ipcMain.handle(IPC_CHANNELS.terminal.resize, () => undefined)
  ipcMain.handle(IPC_CHANNELS.terminal.stop, () => undefined)
  // B17: every valid restart is recorded with its resume flag on `globalThis.__oxeTerminalRestarts` for the specs.
  registerTerminalRestartMock(globalThis as unknown as Record<string, unknown>)
  // The mock never keeps a session, so a mounting view is told to start fresh
  // rather than waiting for a replay that will not come.
  ipcMain.handle(IPC_CHANNELS.terminal.attach, () => ({
    running: false, seq: 0, prologue: '', replay: '', truncated: false, altScreen: false
  }))
  ipcMain.handle(IPC_CHANNELS.terminal.detach, () => undefined)
  // B17: a spec shows a pane's resume outcome with `globalThis.__oxeAgentResume = { [paneId]: PaneAgentResume }`.
  ipcMain.handle(IPC_CHANNELS.terminal.status, (_event: IpcMainInvokeEvent, paneId: unknown) => {
    const seeded = (globalThis as { __oxeAgentResume?: Record<string, PaneAgentResume> }).__oxeAgentResume?.[String(paneId)]
    return { running: false, seq: 0, altScreen: false, ...(seeded ? { agentResume: seeded } : {}) }
  })
  let mockQuitBehavior: 'detach' | 'kill' = 'kill'
  ipcMain.handle(IPC_CHANNELS.terminal.quitBehavior, () => mockQuitBehavior)
  ipcMain.handle(IPC_CHANNELS.terminal.setQuitBehavior, (_event: IpcMainInvokeEvent, mode: 'detach' | 'kill') => {
    mockQuitBehavior = mode === 'detach' ? 'detach' : 'kill'
    return mockQuitBehavior
  })
  ipcMain.handle(IPC_CHANNELS.remoteHosts.call, (_event: IpcMainInvokeEvent, req: { op?: string }) => {
    if (req?.op === 'hosts.list' || req?.op === 'hosts.panes') return { ok: true, data: [] }
    return { ok: true, data: null }
  })
  ipcMain.handle(IPC_CHANNELS.notifications.notify, () => false)
  // Offline is opted into per run, so a spec can check the offline state without unplugging the runner.
  ipcMain.handle(IPC_CHANNELS.app.connectivity, (): AppConnectivity => process.env.OXESPACE_E2E_OFFLINE === '1'
    ? { state: 'offline', checkedAt: Date.now(), reason: mainMessage('app.connectivity.offline', {}) }
    : { state: 'online', checkedAt: Date.now() })
  ipcMain.handle(IPC_CHANNELS.app.about, (): AppAbout => ({
    // package.json's version: unpackaged, app.getVersion() is Electron's own.
    name: 'OXESpace', version: packageVersion, channel: 'dev', commit: 'e2e0000', builtAt: null,
    versions: { electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', node: process.versions.node, v8: process.versions.v8 },
    platform: process.platform, arch: process.arch, osRelease: 'e2e', license: 'MIT', repositoryUrl: 'https://github.com/propagno/oxespace'
  }))
  // Pending requests across conversations, seeded per run with a JSON list of summaries. An answer is accepted once,
  // for the listed generation, exactly as the registry does.
  // A new profile has no conversation projects yet; the real catalog answers an empty one, never nothing.
  // T87: the window asks before it renders; under the mocks the start never failed.
  ipcMain.handle(IPC_CHANNELS.app.startupFailure, () => null)
  ipcMain.handle(IPC_CHANNELS.thread.projects, (): ThreadProjectCatalog => ({ projects: [], unavailable: [] }))
  ipcMain.handle(IPC_CHANNELS.thread.toolTabs, () => [{ tab: 'conversation' as const, count: null }])
  ipcMain.handle(IPC_CHANNELS.thread.background, () => [])
  // OXE-535: an image pasted into a fixture conversation becomes an attachment, as in production (thread-orchestrator attach):
  // the catch-all below answered null, which no production path does.
  let attachments = 0
  ipcMain.handle(IPC_CHANNELS.thread.attach, (_event: IpcMainInvokeEvent, _id: unknown, input: { name?: unknown; mimeType?: unknown; data?: unknown }) => {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(input?.mimeType))) throw Error('Unsupported attachment type')
    const data = input.data as ArrayBuffer | ArrayBufferView | undefined
    return { id: `e2e-attachment-${++attachments}`, name: String(input.name ?? 'image'), mimeType: input.mimeType, bytes: data ? data.byteLength : 0 }
  })
  ipcMain.handle(IPC_CHANNELS.thread.steerQueued, () => { throw new MainRefusal('thread.steer.unavailable', {}) })
  const pendingRequests: ThreadPendingRequestSummary[] = JSON.parse(process.env.OXESPACE_E2E_PENDING_REQUESTS || '[]')
  ipcMain.handle(IPC_CHANNELS.thread.pendingRequestsAll, () => pendingRequests)
  // B1.2: the real side chat service over a provider stand-in (see side-chat-mock.ts).
  registerE2eSideChat(ipcMain)
  ipcMain.handle(IPC_CHANNELS.thread.respondPending, (_event: IpcMainInvokeEvent, input: ThreadPendingResponseInput): ThreadPendingResponseResult => {
    const index = pendingRequests.findIndex(request => request.threadId === input.threadId && request.requestId === input.requestId)
    const refuse = (refusal: ThreadPendingRefusal): ThreadPendingResponseResult => ({ ok: false, refusal, message: mainMessage(`thread.request.${refusal}`, {}) })
    if (index < 0) return refuse('notPending')
    if (pendingRequests[index].generation !== input.generation) return refuse('staleGeneration')
    const [request] = pendingRequests.splice(index, 1)
    return { ok: true, threadId: input.threadId, requestId: input.requestId, resolution: requestOutcome(request.kind, input.response).resolution }
  })
  ipcMain.handle(IPC_CHANNELS.oxe.detect, () => ({ installed: false, version: null }))
  ipcMain.handle(IPC_CHANNELS.oxe.status, () => ({ installed: false, version: null, isOxeProject: false, status: null, error: null }))
  ipcMain.handle(IPC_CHANNELS.oxe.openDashboard, () => ({ ok: false, error: null }))
  ipcMain.handle(IPC_CHANNELS.agent.list, () => [])
  ipcMain.handle(IPC_CHANNELS.agent.discover, () => [])
  ipcMain.handle(IPC_CHANNELS.agent.getReadiness, () => [])
  ipcMain.handle(IPC_CHANNELS.agent.create, () => undefined)
  ipcMain.handle(IPC_CHANNELS.agent.update, () => undefined)
  ipcMain.handle(IPC_CHANNELS.agent.delete, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.list, () => [])
  ipcMain.handle(IPC_CHANNELS.tasks.create, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.update, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.delete, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.reorder, () => [])
  ipcMain.handle(IPC_CHANNELS.tasks.run, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.verify, () => undefined)
  ipcMain.handle(IPC_CHANNELS.tasks.executions, () => [])
  // The file system service needs no native module, so e2e gets the real one —
  // that is what makes the editor, file browser and rich previews testable.
  const mockWorkspaceRoot = (workspaceId: string, requestedRoot: string): string | null => {
    const root = workspaces.find((workspace) => workspace.id === workspaceId)?.rootPath
    return root ? worktreeOrWorkspaceRoot(root, requestedRoot) : null
  }
  const mockFileSystemService = new FileSystemService(mockWorkspaceRoot)
  // B18: the real path checks against the same roots, with fake editors that record what main would start.
  registerOpenInMock(mockWorkspaceRoot)
  ipcMain.handle(IPC_CHANNELS.fs.listTree, (_event: IpcMainInvokeEvent, input: unknown) =>
    mockFileSystemService.listTree(input as Parameters<FileSystemService['listTree']>[0])
  )
  ipcMain.handle(IPC_CHANNELS.fs.probePaths, (_event: IpcMainInvokeEvent, input: unknown) =>
    mockFileSystemService.probePaths(input as Parameters<FileSystemService['probePaths']>[0])
  )
  ipcMain.handle(IPC_CHANNELS.fs.readFile, (_event: IpcMainInvokeEvent, input: unknown) =>
    mockFileSystemService.readFile(input as Parameters<FileSystemService['readFile']>[0])
  )
  ipcMain.handle(IPC_CHANNELS.fs.readBinary, (_event: IpcMainInvokeEvent, input: unknown) =>
    mockFileSystemService.readBinary(input as Parameters<FileSystemService['readBinary']>[0])
  )
  ipcMain.handle(IPC_CHANNELS.fs.watchFile, (event: IpcMainInvokeEvent, input: unknown) =>
    mockFileSystemService.watchFile(input as Parameters<FileSystemService['watchFile']>[0], (payload) => {
      event.sender.send(IPC_CHANNELS.fs.onFileChanged, payload)
    })
  )
  ipcMain.handle(IPC_CHANNELS.fs.unwatchFile, (_event: IpcMainInvokeEvent, input: { watchId: string }) => {
    mockFileSystemService.unwatchFile(input.watchId)
  })
  // Fixed by default so screenshots do not depend on the branch; a spec that checks branches asks for real git.
  ipcMain.handle(IPC_CHANNELS.git.getBranch, (_event: IpcMainInvokeEvent, input: { rootPath: string }) =>
    process.env.OXESPACE_E2E_REAL_GIT_BRANCH === '1' ? new GitService().getBranch(input.rootPath)
      : { branch: null, detached: false, shortSha: null, error: 'E2E mock mode' })
  ipcMain.handle(IPC_CHANNELS.search.run, () => ({ files: [], totalMatches: 0, totalFiles: 0, truncated: false, elapsedMs: 0 }))
  ipcMain.handle(IPC_CHANNELS.search.listFiles, () => ({ files: [], truncated: false }))
  ipcMain.handle(IPC_CHANNELS.search.cancel, () => undefined)
  ipcMain.handle(IPC_CHANNELS.github.getCliStatus, () => ({ available: false, authenticated: false, user: null, host: null, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.getWorkspaceStatus, (_event: IpcMainInvokeEvent, input: { workspaceId: string; rootPath: string }) => ({
    cli: { available: false, authenticated: false, user: null, host: null, message: 'E2E mock mode' },
    repository: { owner: null, name: null, fullName: null, url: null, isPrivate: null, defaultBranch: null, remoteName: null, remoteUrl: null, detected: false },
    isGitRepository: false,
    branch: null,
    lastCommit: null,
    lastCommitRelative: null,
    lastPushRelative: null,
    staged: 0,
    modified: 0,
    untracked: 0,
    ahead: 0,
    behind: 0,
    hasUncommittedChanges: false,
    changes: [],
    workspaceId: input.workspaceId,
    rootPath: input.rootPath
  }))
  ipcMain.handle(IPC_CHANNELS.github.stageFile, () => ({ ok: true, message: 'E2E mock staged' }))
  ipcMain.handle(IPC_CHANNELS.github.unstageFile, () => ({ ok: true, message: 'E2E mock unstaged' }))
  // Changes panel: real read-only git so the e2e can drive a repository it created.
  const gitService = new GitService()
  ipcMain.handle(IPC_CHANNELS.git.getDiffSummary, (_event: IpcMainInvokeEvent, input: { rootPath: string; base: string; includeUncommitted?: boolean; head?: string; mode?: GitCompareMode }) =>
    gitService.getDiffSummary(input.rootPath, input.base, input.includeUncommitted ?? true, input.head, input.mode))
  ipcMain.handle(IPC_CHANNELS.git.getFileOriginal, (_event: IpcMainInvokeEvent, input: { rootPath: string; base: string; path: string; oldPath?: string; head?: string; mode?: GitCompareMode }) =>
    gitService.getFileOriginal(input.rootPath, input.base, input.path, input.oldPath, input.head, input.mode))
  ipcMain.handle(IPC_CHANNELS.git.getDiff, (_event: IpcMainInvokeEvent, input: { rootPath: string; base: string; includeUncommitted?: boolean; head?: string; mode?: GitCompareMode }) =>
    gitService.buildDiff(input.rootPath, input.base, input.includeUncommitted ?? true, input.head, input.mode))
  ipcMain.handle(IPC_CHANNELS.git.getFileAtRef, (_event: IpcMainInvokeEvent, input: { rootPath: string; ref: string; path: string }) =>
    gitService.getFileAtRef(input.rootPath, input.ref, input.path))
  // OXE-185: the changed-files count reads the same real git as the Changes panel, through main's one counter.
  const changedFiles = changedFilesCounterFor(gitService)
  ipcMain.handle(IPC_CHANNELS.git.changedCount, (_event: IpcMainInvokeEvent, input: unknown) =>
    changedFiles.count(parseChangedCountInput(input).rootPath))
  ipcMain.handle(IPC_CHANNELS.github.resolveWorktreeBase, () => ({ baseRef: 'main', remoteName: null, isRemote: false }))
  ipcMain.handle(IPC_CHANNELS.github.listBranches, (_event: IpcMainInvokeEvent, input: { rootPath: string }) => {
    return new Promise(resolve => execFile('git', ['branch', '--format=%(refname:short)'], { cwd: input.rootPath }, (error, stdout) => {
      resolve(error ? [] : stdout.split(/\r?\n/).map(name => name.trim()).filter(Boolean).map(name => ({ name, current: false, remote: false })))
    }))
  })
  ipcMain.handle(IPC_CHANNELS.github.listWorktrees, (_event: IpcMainInvokeEvent, input: { rootPath: string }) => {
    return new Promise(resolve => execFile('git', ['worktree', 'list', '--porcelain'], { cwd: input.rootPath }, (error, stdout) => {
      resolve(error ? [] : parseWorktreePorcelain(stdout, input.rootPath))
    }))
  })
  ipcMain.handle(IPC_CHANNELS.github.listPullRequests, () => [])
  ipcMain.handle(IPC_CHANNELS.github.getPullRequestStatus, () => null)
  // FE-P9: the Pull request tab reads main's provider state; the E2E double has no remote, so no provider and no CLI call.
  ipcMain.handle(IPC_CHANNELS.pullRequest.state, () => ({ provider: 'none', cli: 'ok' }))
  ipcMain.handle(IPC_CHANNELS.github.setPullRequestAutoMerge, () => ({ ok: true, message: 'Auto-merge enabled.' }))
  ipcMain.handle(IPC_CHANNELS.github.listCommits, () => [])
  ipcMain.handle(IPC_CHANNELS.github.listReleases, () => [])
  ipcMain.handle(IPC_CHANNELS.github.listWorkflows, () => [])
  ipcMain.handle(IPC_CHANNELS.github.listWorkflowRuns, () => [])
  ipcMain.handle(IPC_CHANNELS.github.getWorkflowRunDetails, (_event: IpcMainInvokeEvent, input: { runId: number }) => ({
    databaseId: input.runId,
    name: 'E2E mock workflow',
    displayTitle: 'E2E mock workflow',
    status: 'completed',
    conclusion: 'success',
    event: 'workflow_dispatch',
    branch: 'main',
    actor: null,
    url: null,
    createdAt: new Date().toISOString(),
    jobs: []
  }))
  ipcMain.handle(IPC_CHANNELS.github.listCheckpoints, () => [])
  ipcMain.handle(IPC_CHANNELS.github.listConnectedRepositories, () => [])
  ipcMain.handle(IPC_CHANNELS.github.fetch, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.pullFfOnly, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.unstageAll, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.stageAll, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.commit, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.push, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.commitAndPush, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.createBranch, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.checkoutBranch, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.createPullRequest, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.createRelease, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.runWorkflow, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.createCheckpoint, (_event: IpcMainInvokeEvent, input: { workspaceId: string; name: string; description?: string }) => ({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    name: input.name,
    description: input.description ?? null,
    branch: null,
    baseCommit: null,
    patch: '',
    untrackedFiles: [],
    createdAt: Date.now()
  }))
  ipcMain.handle(IPC_CHANNELS.github.restoreCheckpoint, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.deleteCheckpoint, () => ({ ok: true, message: 'E2E mock mode' }))
  ipcMain.handle(IPC_CHANNELS.github.connectRepository, (_event: IpcMainInvokeEvent, input: { workspaceId: string; fullName: string; url?: string | null }) => ({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    fullName: input.fullName,
    url: input.url ?? null,
    createdAt: Date.now()
  }))
  const integrationGroups: Array<import('../../../shared/types/integration').IntegrationGroup> = []
  const integrationHandoffs: Record<string, import('../../../shared/types/integration').IntegrationHandoff[]> = {}
  ipcMain.handle(IPC_CHANNELS.integration.listGroups, () => integrationGroups)
  ipcMain.handle(IPC_CHANNELS.integration.createGroup, (_event: IpcMainInvokeEvent, input: { name: string; goal: string; description?: string | null; activeWorkspaceId?: string | null }) => {
    const now = Date.now()
    const group: import('../../../shared/types/integration').IntegrationGroup = {
      id: randomUUID(),
      name: input.name,
      goal: input.goal,
      description: input.description ?? null,
      status: 'active',
      activeWorkspaceId: input.activeWorkspaceId ?? null,
      createdAt: now,
      updatedAt: now,
      members: []
    }
    integrationGroups.unshift(group)
    return group
  })
  ipcMain.handle(IPC_CHANNELS.integration.addMember, (_event: IpcMainInvokeEvent, input: { groupId: string; workspaceId: string; role: import('../../../shared/types/integration').IntegrationRole; alias?: string | null; paneId?: string | null; rootPath?: string | null }) => {
    const group = integrationGroups.find((item) => item.id === input.groupId)
    if (!group) throw new Error('Integration group not found')
    const workspace = workspaces.find((item) => item.id === input.workspaceId)
    if (!workspace) throw new Error('Workspace not found')
    group.members.push({
      id: randomUUID(),
      groupId: group.id,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      workspaceRootPath: workspace.rootPath,
      paneId: input.paneId ?? null,
      rootPath: input.rootPath ?? workspace.rootPath,
      role: input.role,
      alias: input.alias ?? input.role.toUpperCase(),
      branch: 'main',
      activeProvider: null,
      activeSessionId: null,
      lastIntent: null,
      lastResult: null,
      blockers: null,
      updatedAt: Date.now()
    })
    return group
  })
  ipcMain.handle(IPC_CHANNELS.integration.updateGroup, () => integrationGroups[0])
  ipcMain.handle(IPC_CHANNELS.integration.deleteGroup, () => undefined)
  ipcMain.handle(IPC_CHANNELS.integration.updateMember, () => integrationGroups[0])
  ipcMain.handle(IPC_CHANNELS.integration.removeMember, () => integrationGroups[0])
  ipcMain.handle(IPC_CHANNELS.integration.attachSession, () => ({ id: randomUUID(), updatedAt: Date.now() }))
  ipcMain.handle(IPC_CHANNELS.integration.listHandoffs, (_event: IpcMainInvokeEvent, groupId: string) => integrationHandoffs[groupId] ?? [])
  ipcMain.handle(IPC_CHANNELS.integration.createHandoff, (_event: IpcMainInvokeEvent, input: { groupId: string; fromMemberId: string; toMemberId: string; title: string; content: string; status?: 'draft' | 'sent' | 'saved' }) => {
    const handoff = { id: randomUUID(), groupId: input.groupId, fromMemberId: input.fromMemberId, toMemberId: input.toMemberId, title: input.title, content: input.content, status: input.status ?? 'draft', createdAt: Date.now() }
    integrationHandoffs[input.groupId] = [handoff, ...(integrationHandoffs[input.groupId] ?? [])]
    return handoff
  })
  ipcMain.handle(IPC_CHANNELS.integration.buildContext, (_event: IpcMainInvokeEvent, input: { groupId: string }) => {
    const group = integrationGroups.find((item) => item.id === input.groupId)
    return { groupId: input.groupId, text: group ? `# Integration context: ${group.name}\n\nGoal: ${group.goal}` : '' }
  })

  ipcMain.handle(IPC_CHANNELS.agentActivity.list, () => ({ rows: [], cursor: null, failedSources: [] }))
  ipcMain.handle(IPC_CHANNELS.agentActivity.detail, () => null)
  ipcMain.handle(IPC_CHANNELS.agentActivity.badge, () => ({ today: 0, waiting: false }))
  ipcMain.handle(IPC_CHANNELS.thread.agentSummary, () => ({
    files: 0,
    databases: 0,
    http: 0,
    httpProduction: 0,
    containers: 0,
    approvals: 0,
    failedSources: []
  }))
  ipcMain.handle(IPC_CHANNELS.httpAudit.list, () => ({ rows: [], cursor: null, hosts: [] }))
  ipcMain.handle(IPC_CHANNELS.android.status, () => ({ adb: 'missing', devices: [], avds: [] }))
  ipcMain.handle(IPC_CHANNELS.android.connect, () => ({ ok: true }))
  ipcMain.handle(IPC_CHANNELS.android.screenshot, () => ({ path: '/tmp/screenshot.png', name: 'screenshot.png' }))
  ipcMain.handle(IPC_CHANNELS.schedules.state, () => ({ paused: false, maxConcurrent: 2, reviewPendingCount: 0, schedules: [] }))
  ipcMain.handle(IPC_CHANNELS.schedules.runs, () => [])
  ipcMain.handle(IPC_CHANNELS.schedules.save, () => ({ ok: false, refusal: 'project' }))
  ipcMain.handle(IPC_CHANNELS.schedules.remove, () => undefined)
  ipcMain.handle(IPC_CHANNELS.schedules.setEnabled, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.schedules.setPaused, () => undefined)
  ipcMain.handle(IPC_CHANNELS.schedules.setMaxConcurrent, (_event, value: number) => ({ ok: true, value: value || 2 }))
  ipcMain.handle(IPC_CHANNELS.schedules.runNow, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.schedules.reviewQueue, () => ({ count: 0, items: [] }))
  ipcMain.handle(IPC_CHANNELS.schedules.reviewDiff, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.schedules.createPrFromRun, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.schedules.applyRunToCheckout, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.schedules.discardRun, () => ({ ok: false, refusal: 'unknown' }))
  ipcMain.handle(IPC_CHANNELS.androidActions.pickApk, () => null)
  ipcMain.handle(IPC_CHANNELS.androidActions.installApk, () => ({ ok: false, reason: 'no device' }))
  ipcMain.handle(IPC_CHANNELS.androidActions.openLink, () => ({ ok: false, reason: 'no device' }))
  ipcMain.handle(IPC_CHANNELS.androidActions.pair, () => ({ ok: false, reason: 'no device' }))
  ipcMain.handle(IPC_CHANNELS.androidActions.stopEmulator, () => ({ ok: false, reason: 'android.avd.notOwned' }))
  ipcMain.handle(IPC_CHANNELS.paneConversation.has, () => false)
  ipcMain.handle(IPC_CHANNELS.paneConversation.page, () => ({ error: 'no-conversation' }))
  ipcMain.handle(IPC_CHANNELS.paneConversation.watch, () => undefined)
  ipcMain.handle(IPC_CHANNELS.paneConversation.unwatch, () => undefined)
  ipcMain.handle(IPC_CHANNELS.agentPermissions.list, () => ({ rules: [], databases: [], hosts: [], policy: [] }))
  ipcMain.handle(IPC_CHANNELS.agentPermissions.revokeRule, () => ({ ok: true as const, undoToken: 'mock-undo' }))
  ipcMain.handle(IPC_CHANNELS.agentPermissions.setDatabaseAccess, () => ({ ok: true as const, undoToken: 'mock-undo' }))
  ipcMain.handle(IPC_CHANNELS.agentPermissions.setHostAccess, () => ({ ok: true as const, undoToken: 'mock-undo' }))
  ipcMain.handle(IPC_CHANNELS.agentPermissions.undo, () => ({ ok: true as const }))
  let mockUsage = { enabled: false, since: null as number | null, rows: [] as Array<{ feature: string; uses: number; lastUsed: number }> }
  ipcMain.handle(IPC_CHANNELS.featureUsage.state, () => mockUsage)
  ipcMain.handle(IPC_CHANNELS.featureUsage.setEnabled, (_event, input: { enabled: boolean; clear?: boolean }) => {
    mockUsage = { enabled: Boolean(input?.enabled), since: input?.enabled ? (mockUsage.since ?? Date.now()) : null, rows: input?.clear || !input?.enabled ? [] : mockUsage.rows }
    return mockUsage
  })
  ipcMain.handle(IPC_CHANNELS.featureUsage.export, () => ({ path: '/tmp/oxespace-feature-usage.json' }))
  ipcMain.handle(IPC_CHANNELS.featureUsage.clear, () => { mockUsage = { ...mockUsage, rows: [] }; return mockUsage })
  ipcMain.handle(IPC_CHANNELS.featureUsage.record, () => undefined)
  let mockHostsProxy = { enabled: false, state: 'stopped' as 'running' | 'stopped' | 'failed', hosts: [] as Array<{ host: string; port: number; count: number; lastSeen: number; firstSeen: number }> }
  ipcMain.handle(IPC_CHANNELS.hostsProxy.state, () => mockHostsProxy)
  ipcMain.handle(IPC_CHANNELS.hostsProxy.setEnabled, (_event, enabled: boolean) => { mockHostsProxy = { ...mockHostsProxy, enabled: Boolean(enabled), state: enabled ? 'running' : 'stopped' }; return mockHostsProxy })
  ipcMain.handle(IPC_CHANNELS.hostsProxy.clear, () => { mockHostsProxy = { ...mockHostsProxy, hosts: [] }; return mockHostsProxy })
  ipcMain.handle(IPC_CHANNELS.hostsProxy.retry, () => mockHostsProxy)

  // ── Catch-all safety net (E2E) ──────────────────────────────────────────────
  // Any IPC channel NOT explicitly mocked above gets a safe, shaped empty default
  // so an unstubbed feature (Worktrees, Background jobs, Scripts, Web Preview, …)
  // can't crash the app under test by invoking a handler that doesn't exist.
  // Shapes satisfy the common consumers: lists do .map(), outputs read .lines,
  // statuses read props. ipcMain.handle throws on a duplicate channel, so the
  // try/catch lets the explicit mocks above win and only fills the gaps.
  const channelDefault = (channel: string): unknown => {
    if (channel === IPC_CHANNELS.delegation.status) return { enabled: false, tasks: [] }
    if (channel === IPC_CHANNELS.delegation.preview) return { targetWorkspaceId: 'workspace-1', targetName: 'Workspace', ready: false, reason: 'PROJECT_OPT_IN_REQUIRED', effects: [], checkout: { strategy: 'create', branch: 'feature/preview', baseRef: 'main', baseSha: '0000000000000000000000000000000000000000', path: '/tmp/preview', createBranch: true, reuseExistingWorktree: false, fetchBase: false, resolvedAt: Date.now() } }
    if (/get-output/i.test(channel)) return { jobId: '', startSequence: 0, lines: [] }
    if (/(^|:|-)list|executions|get-ready|profiles|branches|worktrees|releases|commits|workflows|checkpoints|repositories|groups|handoffs|logs/i.test(channel)) return []
    if (/status|usage|credits|summary|detect|get-state|getStatus/i.test(channel)) return {}
    if (/manifest|build-pane/i.test(channel)) return ''
    return null
  }
  const flattenChannels = (obj: Record<string, unknown>): string[] =>
    Object.values(obj).flatMap((v) => (typeof v === 'string' ? [v] : flattenChannels(v as Record<string, unknown>)))
  for (const channel of flattenChannels(IPC_CHANNELS as unknown as Record<string, unknown>)) {
    try {
      ipcMain.handle(channel, () => channelDefault(channel))
    } catch {
      // Already registered by an explicit mock above — keep that one.
    }
  }
}

function extendOxePodPanelMock(target: unknown): void {
  const buildPanel = () => process.env.OXE_MOCK_ENGINE === 'stopped'
    ? { engine: { state: 'stopped' as const, engine: 'docker' as const }, rows: [] }
    : {
        engine: { state: 'ready' as const, engine: 'docker' as const },
        rows: mockContainers.map(c => ({
          id: c.id, name: c.name, image: c.image, status: c.state, ports: c.ports,
          stack: c.labels?.['com.docker.compose.project'] ?? null,
          upSince: c.state === 'running' ? Date.UTC(2026, 9, 14, 10, 0, 0) : null,
          isDatabase: /postgres|mysql|mariadb|mongo|redis/i.test(c.image),
          startedBy: c.id === 'c1' ? { kind: 'person' as const } : null
        }))
      }
  if (IPC_CHANNELS.oxePod['containers.panel'] !== IPC_CHANNELS.oxePod.call) {
    ipcMain.handle(IPC_CHANNELS.oxePod['containers.panel'], () => ({ ok: true as const, value: buildPanel() }))
  }
  const bus = target as { _invokeHandlers?: Map<string, (e: unknown, r: unknown) => unknown>; handlers?: Map<string, (e: unknown, r: unknown) => unknown> }
  const prev = (bus._invokeHandlers ?? bus.handlers)?.get(IPC_CHANNELS.oxePod.call)
  if (prev) {
    ipcMain.removeHandler(IPC_CHANNELS.oxePod.call)
    ipcMain.handle(IPC_CHANNELS.oxePod.call, (event, req: { op?: string; input?: unknown }) =>
      req?.op === 'containers.panel' ? { ok: true as const, value: buildPanel() } : prev(event, req))
  }
}

function createMockPanes(workspaceId: string, layout: WorkspaceLayout): Workspace['panes'] {
  const [rows, columns] = layout.split('x').map(Number)
  return Array.from({ length: rows * columns }, (_, index) => {
    const rowIndex = Math.floor(index / columns)
    const columnIndex = index % columns
    return {
      id: randomUUID(),
      workspaceId,
      type: 'terminal',
      rowIndex,
      columnIndex,
      shellProfileId: 'builtin-claude',
      status: 'idle',
      agentProfileId: null,
      agentName: null,
      displayName: null,
      createdAt: null,
      rootPath: null
    }
  })
}

function presetToLayout(preset: WorkspaceLayoutPreset): WorkspaceLayout {
  const layouts: Record<WorkspaceLayoutPreset, WorkspaceLayout> = {
    1: '1x1',
    2: '1x2',
    4: '2x2',
    6: '2x3',
    8: '2x4',
    10: '2x5',
    12: '3x4',
    14: '2x7',
    16: '4x4'
  }
  return layouts[preset]
}

function layoutToPreset(layout: WorkspaceLayout): WorkspaceLayoutPreset {
  const preset = Object.entries({
    1: '1x1',
    2: '1x2',
    4: '2x2',
    6: '2x3',
    8: '2x4',
    10: '2x5',
    12: '3x4',
    14: '2x7',
    16: '4x4'
  }).find(([, value]) => value === layout)?.[0]
  return (Number(preset ?? 4) as WorkspaceLayoutPreset)
}
