import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ShellProfile, Workspace } from '../../shared/types/workspace'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'

const shellProfiles: ShellProfile[] = [
  { id: 'builtin-claude', name: 'claude', executable: 'claude', args: [], isBuiltin: true }
]

const workspace: Workspace = {
  id: 'workspace-1',
  name: 'repo',
  rootPath: 'C:/projects/repo',
  layout: '2x2',
  layoutPreset: 4,
  themeId: 'midnight',
  uiDensity: 'compact',
  defaultShellProfileId: 'builtin-claude',
  autoStart: false,
  isActive: true,
  editorVisible: false,
  editorExpanded: false,
  editorWidthPercent: 40,
  panes: [
    { id: 'pane-1', workspaceId: 'workspace-1', type: 'terminal', rowIndex: 0, columnIndex: 0, shellProfileId: 'builtin-claude', status: 'idle' }
  ]
}

const workspaceTwo: Workspace = {
  ...workspace,
  id: 'workspace-2',
  name: 'repo-two',
  rootPath: 'C:/projects/repo-two',
  isActive: false,
  panes: workspace.panes.map((pane) => ({ ...pane, id: 'pane-2', workspaceId: 'workspace-2' }))
}

describe('workspace.store', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      workspaces: [],
      shellProfiles: [],
      activeWorkspaceId: null,
      isLoading: false,
      error: null
    })

    window.oxe = {
      app: { version: '0.1.0' },
      workspace: {
        list: vi.fn().mockResolvedValue([workspace]),
        shellProfiles: vi.fn().mockResolvedValue(shellProfiles),
        create: vi.fn().mockResolvedValue(workspace),
        setActive: vi.fn().mockResolvedValue(workspace),
        delete: vi.fn().mockResolvedValue(undefined),
        closePane: vi.fn().mockResolvedValue(undefined),
        splitPane: vi.fn().mockResolvedValue(workspace),
        updatePaneType: vi.fn().mockResolvedValue(workspace),
        updateEditorState: vi.fn().mockResolvedValue({ ...workspace, editorVisible: true }),
        updateReviewState: vi.fn().mockResolvedValue({ ...workspace, reviewPanelVisible: true }),
        updateGitHubState: vi.fn().mockResolvedValue({ ...workspace, githubPanelVisible: true }),
        updateBackgroundState: vi.fn().mockResolvedValue({ ...workspace, backgroundPanelVisible: true }),
        updateSettings: vi.fn().mockResolvedValue({ ...workspace, themeId: 'nord', layoutPreset: 6, layout: '2x3' }),
        pickFolder: vi.fn().mockResolvedValue(null)
      },
      terminal: {
        start: vi.fn(),
        write: vi.fn(),
        resize: vi.fn(),
        stop: vi.fn(),
        restart: vi.fn(),
        onData: vi.fn(),
        onExit: vi.fn()
      },
      agent: {} as never,
      tasks: {} as never,
      fs: {} as never
    }
  })

  test('restores the last active terminal per workspace and skips a removed terminal', async () => {
    const extra = { ...workspace.panes[0], id: 'other-terminal', columnIndex: 1 }
    const first = { ...workspace, panes: [...workspace.panes, extra] }
    useWorkspaceStore.setState({ workspaces: [first, workspaceTwo], activeWorkspaceId: first.id })
    useUIStore.getState().setActivePane(extra.id)
    const { setActiveWorkspace } = useWorkspaceStore.getState()
    await setActiveWorkspace(workspaceTwo.id)
    await setActiveWorkspace(first.id)
    expect(useUIStore.getState().activePaneId).toBe(extra.id)
    await setActiveWorkspace(workspaceTwo.id)
    useWorkspaceStore.setState({ workspaces: [workspace, workspaceTwo] })
    await setActiveWorkspace(first.id)
    expect(useUIStore.getState().activePaneId).toBe(workspace.panes[0].id)
  })

  test('omits the source when the new terminal has no split anchor', async () => {
    const createPane = vi.fn().mockResolvedValue({ workspace, paneId: 'standalone' })
    window.oxe.workspace.createPane = createPane
    await useWorkspaceStore.getState().createPane(workspace.id)
    expect(createPane.mock.calls).toStrictEqual([[{ workspaceId: workspace.id }]])
  })

  test('bootstraps workspaces and shell profiles', async () => {
    const { result } = renderHook(() => useWorkspaceStore())

    await act(async () => {
      await result.current.bootstrap()
    })

    expect(result.current.workspaces).toHaveLength(1)
    expect(result.current.shellProfiles).toEqual(shellProfiles)
    expect(result.current.activeWorkspaceId).toBe('workspace-1')
  })

  test('creates a workspace and marks it active', async () => {
    const { result } = renderHook(() => useWorkspaceStore())

    await act(async () => {
      await result.current.createWorkspace({ rootPath: 'C:/projects/repo', layout: '2x2' })
    })

    expect(window.oxe.workspace.create).toHaveBeenCalledWith({ rootPath: 'C:/projects/repo', layout: '2x2' })
    expect(result.current.activeWorkspaceId).toBe('workspace-1')
  })

  test('does not duplicate a workspace when the folder is already open', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: workspace.id })
    await useWorkspaceStore.getState().createWorkspace({ rootPath: workspace.rootPath, layoutPreset: 1 })
    expect(useWorkspaceStore.getState().workspaces.map(item => item.id)).toEqual([workspace.id])
  })

  test('switches optimistically without replacing the workspace after persistence', async () => {
    let resolveActivation: (workspace: Workspace) => void = () => undefined
    const activation = new Promise<Workspace>((resolve) => { resolveActivation = resolve })
    vi.mocked(window.oxe.workspace.setActive).mockReturnValueOnce(activation)
    useWorkspaceStore.setState({
      workspaces: [workspace, workspaceTwo],
      activeWorkspaceId: workspace.id
    })

    let pending!: Promise<void>
    act(() => {
      pending = useWorkspaceStore.getState().setActiveWorkspace(workspaceTwo.id)
    })

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(workspaceTwo.id)
    expect(useWorkspaceStore.getState().workspaces[1]).toBe(workspaceTwo)

    resolveActivation({ ...workspaceTwo, name: 'authoritative-name-not-needed-for-activation' })
    await act(async () => pending)

    expect(useWorkspaceStore.getState().workspaces.find((item) => item.id === workspaceTwo.id)?.name).toBe('repo-two')
  })

  test('rolls back an optimistic workspace switch when persistence fails', async () => {
    vi.mocked(window.oxe.workspace.setActive).mockRejectedValueOnce(new Error('database unavailable'))
    useWorkspaceStore.setState({
      workspaces: [workspace, workspaceTwo],
      activeWorkspaceId: workspace.id
    })

    await act(async () => {
      await useWorkspaceStore.getState().setActiveWorkspace(workspaceTwo.id)
    })

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(workspace.id)
    expect(useWorkspaceStore.getState().error).toBe('database unavailable')
  })

  test('persists editor layout state for a workspace', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'workspace-1' })
    const { result } = renderHook(() => useWorkspaceStore())

    await act(async () => {
      await result.current.updateEditorState({ workspaceId: 'workspace-1', editorVisible: true })
    })

    expect(window.oxe.workspace.updateEditorState).toHaveBeenCalledWith({ workspaceId: 'workspace-1', editorVisible: true })
    expect(result.current.workspaces[0]?.editorVisible).toBe(true)
  })

  test('persists background panel layout state for a workspace', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'workspace-1' })
    const { result } = renderHook(() => useWorkspaceStore())

    await act(async () => {
      await result.current.updateBackgroundState({ workspaceId: 'workspace-1', backgroundPanelVisible: true })
    })

    expect(window.oxe.workspace.updateBackgroundState).toHaveBeenCalledWith({ workspaceId: 'workspace-1', backgroundPanelVisible: true })
    expect(result.current.workspaces[0]?.backgroundPanelVisible).toBe(true)
  })

  test('persists workspace settings', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'workspace-1' })
    const { result } = renderHook(() => useWorkspaceStore())

    await act(async () => {
      await result.current.updateSettings({ workspaceId: 'workspace-1', themeId: 'nord', layoutPreset: 6 })
    })

    expect(window.oxe.workspace.updateSettings).toHaveBeenCalledWith({ workspaceId: 'workspace-1', themeId: 'nord', layoutPreset: 6 })
    expect(result.current.workspaces[0]?.themeId).toBe('nord')
    expect(result.current.workspaces[0]?.layoutPreset).toBe(6)
  })
})
