// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildThreadCodeLaunch, openThreadInCode } from '../../src/app/openThreadInCode'
import { onThreadOpenInCode, requestThreadOpenInCode } from '../../src/components/Threads/threadMoreActions'
import { useAgentStore } from '../../src/store/agent.store'
import { usePaneLayoutStore } from '../../src/store/pane-layout.store'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import type { AgentProfile } from '../../shared/types/agent'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'

const CLAUDE_SESSION = '11111111-2222-4333-8444-555555555555'
const CODEX_SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const AGY_SESSION = '99999999-8888-4777-8666-555555555555'

function makePane(overrides: Partial<WorkspacePane> = {}): WorkspacePane {
  return {
    id: 'pane-1',
    workspaceId: 'ws-1',
    type: 'terminal',
    rowIndex: 0,
    columnIndex: 0,
    shellProfileId: 'builtin-powershell',
    status: 'idle',
    agentProfileId: null,
    agentName: null,
    displayName: null,
    rootPath: null,
    originPaneId: null,
    ...overrides
  }
}

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  const id = overrides.id ?? 'ws-1'
  return {
    id,
    name: 'oxespace',
    rootPath: 'C:\\repo\\oxespace',
    layout: '1x1',
    layoutPreset: 1,
    themeId: 'midnight',
    fontSize: 13,
    autoStart: true,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    panes: [makePane({ id: `${id}-pane-1`, workspaceId: id })],
    ...overrides
  }
}

const BUILTIN_PROFILES: AgentProfile[] = [
  { agentProfileId: 'builtin-claude', name: 'Claude Code', provider: 'claude', command: 'claude', isBuiltin: true, createdAt: 0, updatedAt: 0 },
  { agentProfileId: 'builtin-codex', name: 'Codex', provider: 'codex', command: 'codex', isBuiltin: true, createdAt: 0, updatedAt: 0 },
  { agentProfileId: 'builtin-agy', name: 'Antigravity', provider: 'antigravity', command: 'agy', isBuiltin: true, createdAt: 0, updatedAt: 0 }
]

describe('buildThreadCodeLaunch', () => {
  it('builds exact native resume commands for Claude, Codex and Antigravity', () => {
    expect(buildThreadCodeLaunch('claude', CLAUDE_SESSION)).toEqual({
      provider: 'claude',
      command: `claude --resume ${CLAUDE_SESSION}`,
      sessionId: CLAUDE_SESSION
    })
    expect(buildThreadCodeLaunch('codex', CODEX_SESSION)).toEqual({
      provider: 'codex',
      command: `codex resume ${CODEX_SESSION} --no-alt-screen`,
      sessionId: CODEX_SESSION
    })
    expect(buildThreadCodeLaunch('antigravity', AGY_SESSION)).toEqual({
      provider: 'antigravity',
      command: `agy --resume ${AGY_SESSION}`,
      sessionId: AGY_SESSION
    })
  })

  it('falls back to starting the provider CLI cleanly when nativeSessionId is missing or non-UUID', () => {
    expect(buildThreadCodeLaunch('claude', null)).toEqual({ provider: 'claude', command: 'claude', sessionId: null })
    expect(buildThreadCodeLaunch('antigravity', 'not-a-uuid')).toEqual({ provider: 'antigravity', command: 'agy', sessionId: null })
    expect(buildThreadCodeLaunch(undefined, CLAUDE_SESSION)).toBeNull()
  })
})

describe('openThreadInCode', () => {
  const host = {
    setFirstRunExited: vi.fn(),
    setApplicationView: vi.fn()
  }

  let listWorkspaces: ReturnType<typeof vi.fn>
  let createWorkspace: ReturnType<typeof vi.fn>
  let setActiveWorkspace: ReturnType<typeof vi.fn>
  let createPane: ReturnType<typeof vi.fn>
  let setPaneAgent: ReturnType<typeof vi.fn>
  let updatePaneName: ReturnType<typeof vi.fn>
  let terminalStatus: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStore.setState({ workspaces: [], shellProfiles: [], activeWorkspaceId: null, isLoading: false, error: null })
    useAgentStore.setState({ profiles: BUILTIN_PROFILES, allProfiles: BUILTIN_PROFILES })
    useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
    useUIStore.setState({ activePaneId: null })
    usePaneLayoutStore.setState({ trees: {} })

    listWorkspaces = vi.fn().mockResolvedValue([])
    createWorkspace = vi.fn()
    setActiveWorkspace = vi.fn().mockResolvedValue(undefined)
    createPane = vi.fn()
    setPaneAgent = vi.fn().mockImplementation(async ({ paneId }) => {
      const ws = useWorkspaceStore.getState().workspaces.find(w => w.panes.some(p => p.id === paneId))
      return ws
    })
    updatePaneName = vi.fn().mockImplementation(async ({ paneId }) => {
      const ws = useWorkspaceStore.getState().workspaces.find(w => w.panes.some(p => p.id === paneId))
      return ws
    })
    terminalStatus = vi.fn().mockResolvedValue({ running: false })

    ;(window as unknown as { oxe: unknown }).oxe = {
      app: { platform: 'win32' },
      workspace: {
        list: listWorkspaces,
        shellProfiles: vi.fn().mockResolvedValue([]),
        create: createWorkspace,
        setActive: setActiveWorkspace,
        createPane,
        setPaneAgent,
        updatePaneName
      },
      terminal: { status: terminalStatus },
      agent: { list: vi.fn().mockResolvedValue(BUILTIN_PROFILES) }
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates workspace with autoStart=true and queues native resume command + agent metadata', async () => {
    const created = makeWorkspace({ id: 'ws-new', rootPath: 'C:\\repo\\alpha' })
    createWorkspace.mockResolvedValue(created)

    await openThreadInCode(
      { path: 'C:\\repo\\alpha', provider: 'claude', nativeSessionId: CLAUDE_SESSION, title: 'Corrigir parser' },
      host
    )

    expect(createWorkspace).toHaveBeenCalledWith({ rootPath: 'C:\\repo\\alpha', layoutPreset: 1, autoStart: true })
    expect(useTerminalStore.getState().pendingCommands['ws-new-pane-1']).toBe(`claude --resume ${CLAUDE_SESSION}`)
    expect(useUIStore.getState().activePaneId).toBe('ws-new-pane-1')
    expect(setPaneAgent).toHaveBeenCalledWith({ paneId: 'ws-new-pane-1', agentProfileId: 'builtin-claude', preserveSession: true })
    expect(updatePaneName).toHaveBeenCalledWith({ paneId: 'ws-new-pane-1', displayName: 'Corrigir parser' })
    expect(host.setFirstRunExited).toHaveBeenCalledWith(true)
    expect(host.setApplicationView).toHaveBeenCalledWith('code')
  })

  it('focuses an already-running pane hosting the exact same native session without duplicating', async () => {
    const pane1 = makePane({ id: 'p1', workspaceId: 'ws-1', agentProfileId: 'builtin-codex' })
    const pane2 = makePane({ id: 'p2', workspaceId: 'ws-1', columnIndex: 1, agentProfileId: 'builtin-codex' })
    const ws = makeWorkspace({ id: 'ws-1', rootPath: 'C:\\repo\\oxespace', panes: [pane1, pane2] })
    listWorkspaces.mockResolvedValue([ws])
    useWorkspaceStore.setState({ workspaces: [ws], activeWorkspaceId: 'ws-1' })
    terminalStatus.mockImplementation(async (paneId: string) =>
      paneId === 'p2'
        ? { running: true, agentSession: { agent: 'codex', sessionId: CODEX_SESSION, source: 'launch' } }
        : { running: true, agentSession: { agent: 'codex', sessionId: CLAUDE_SESSION, source: 'launch' } }
    )

    await openThreadInCode(
      { path: 'c:/repo/oxespace/', provider: 'codex', nativeSessionId: CODEX_SESSION, title: 'Sessão Codex' },
      host
    )

    expect(createPane).not.toHaveBeenCalled()
    expect(useTerminalStore.getState().pendingCommands['p2']).toBeUndefined()
    expect(useUIStore.getState().activePaneId).toBe('p2')
    expect(host.setApplicationView).toHaveBeenCalledWith('code')
  })

  it('creates a new pane when all panes in the matching workspace are busy with other sessions', async () => {
    const busyPane = makePane({ id: 'p-busy', workspaceId: 'ws-1', agentProfileId: 'builtin-claude' })
    const newPane = makePane({ id: 'p-new', workspaceId: 'ws-1', columnIndex: 1 })
    const ws = makeWorkspace({ id: 'ws-1', rootPath: 'C:\\repo\\oxespace', panes: [busyPane] })
    const updatedWs = makeWorkspace({ id: 'ws-1', rootPath: 'C:\\repo\\oxespace', panes: [busyPane, newPane] })
    listWorkspaces.mockResolvedValue([ws])
    useWorkspaceStore.setState({ workspaces: [ws], activeWorkspaceId: 'ws-1' })
    terminalStatus.mockResolvedValue({ running: true, agentSession: { agent: 'claude', sessionId: CLAUDE_SESSION, source: 'hook' } })
    createPane.mockResolvedValue({ workspace: updatedWs, paneId: 'p-new' })

    await openThreadInCode(
      { path: 'C:\\repo\\oxespace', provider: 'antigravity', nativeSessionId: AGY_SESSION, title: 'Auditoria MCP' },
      host
    )

    expect(createPane).toHaveBeenCalledWith({ workspaceId: 'ws-1', sourcePaneId: busyPane.id })
    expect(useTerminalStore.getState().pendingCommands['p-new']).toBe(`agy --resume ${AGY_SESSION}`)
    expect(useUIStore.getState().activePaneId).toBe('p-new')
    expect(setPaneAgent).toHaveBeenCalledWith({ paneId: 'p-new', agentProfileId: 'builtin-agy', preserveSession: true })
  })

  it('remains backwards compatible with plain folder string requests', async () => {
    const received: unknown[] = []
    const off = onThreadOpenInCode((req) => received.push(req))
    requestThreadOpenInCode('C:\\repo\\plain')
    off()
    expect(received).toEqual([{ path: 'C:\\repo\\plain', provider: undefined, nativeSessionId: null, title: null }])
  })
})
