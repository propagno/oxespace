import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Workspace } from '../../shared/types/workspace'
import { App } from '../../src/App'
import { useEditorStore } from '../../src/store/editor.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { usePaneLayoutStore } from '../../src/store/pane-layout.store'
import { useUIStore } from '../../src/store/ui.store'

vi.mock('../../src/components/Sidebar/Sidebar', () => ({
  Sidebar: ({ onCloseWorkspace }: { onCloseWorkspace: (workspaceId: string) => void }) => (
    <aside data-testid="sidebar">
      <button type="button" onClick={() => onCloseWorkspace('workspace-1')}>
        close workspace
      </button>
    </aside>
  )
}))

// The empty-state mascot (OxeChat, OxeQuery, OxeAgents, no workspace) loads with lazy views; its CSS module could
// still be importing after the environment was torn down (EnvironmentTeardownError on Windows CI). It is decoration here.
vi.mock('../../src/components/Branding/SergipeModeStage', () => ({ SergipeModeStage: () => null }))

vi.mock('../../src/components/Workspace/WorkspaceSurface', () => ({
  WorkspaceSurface: ({ onClosePane }: { onClosePane: (paneId: string) => void }) => (
    <button type="button" onClick={() => onClosePane('pane-1')}>
      close terminal pane
    </button>
  )
}))

vi.mock('../../src/components/Workspace/NewWorkspaceModal', () => ({
  NewWorkspaceModal: () => null
}))

vi.mock('../../src/components/Settings/SettingsModal', () => ({
  SettingsContent: () => null
}))

vi.mock('../../src/components/Agents/AgentConfigModal', () => ({
  AgentConfigModal: () => null
}))

describe('App editor close guard', () => {
  // App loads the usage chip and OxeCode's sidebar right after the first paint (OXE-546): they arrive before the
  // environment goes, so no import outlives the file (an EnvironmentTeardownError otherwise).
  afterEach(async () => {
    await Promise.all([
      import('../../src/components/Workspace/usageChunk').then(module => module.USAGE_CHUNK.load()),
      import('../../src/app/codeSidebar').then(module => module.CODE_SIDEBAR_CHUNK.load()),
      import('../../src/components/Attention/NextAttentionHost'),
      import('../../src/app/UpdateChips')
    ]).catch(() => undefined)
  })
  beforeEach(() => {
    vi.restoreAllMocks()
    window.oxe = {
      app: { version: '0.1.4' },
      workspace: {
        list: vi.fn().mockResolvedValue([createWorkspace()]),
        create: vi.fn(),
        setActive: vi.fn(),
        delete: vi.fn().mockResolvedValue(undefined),
        closePane: vi.fn().mockResolvedValue(undefined),
        splitPane: vi.fn().mockResolvedValue(createWorkspace()),
        createPane: vi.fn().mockResolvedValue({ workspace: createWorkspace(), paneId: 'pane-2' }),
        updatePaneType: vi.fn(),
        updateEditorState: vi.fn(),
        pickFolder: vi.fn(),
        shellProfiles: vi.fn().mockResolvedValue([])
      },
      terminal: {} as never,
      agent: {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        discover: vi.fn().mockResolvedValue([]),
        getReadiness: vi.fn().mockResolvedValue([])
      },
      tasks: {} as never,
      background: {
        list: vi.fn().mockResolvedValue([]),
        start: vi.fn(),
        stop: vi.fn(),
        getOutput: vi.fn(),
        onOutput: vi.fn(() => vi.fn()),
        onUpdate: vi.fn(() => vi.fn())
      },
      mcp: {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        callTool: vi.fn(),
        onHealth: vi.fn(() => vi.fn())
      },
      skill: {
        list: vi.fn().mockResolvedValue([]),
        get: vi.fn(),
        invoke: vi.fn(),
        onChange: vi.fn(() => vi.fn())
      },
      fs: {
        listTree: vi.fn(),
        readFile: vi.fn(),
        watchFile: vi.fn(),
        unwatchFile: vi.fn().mockResolvedValue(undefined),
        onFileChanged: vi.fn(() => vi.fn())
      }
    }
    useWorkspaceStore.setState({
      workspaces: [createWorkspace()],
      activeWorkspaceId: 'workspace-1',
      shellProfiles: [],
      isLoading: false,
      error: null
    })
    // Since the tabs refactor the store is keyed workspace → relativePath.
    useEditorStore.setState({
      files: {
        'workspace-1': {
          'README.md': {
            workspaceId: 'workspace-1',
            rootPath: 'C:/repo',
            relativePath: 'README.md',
            content: 'dirty',
            language: 'markdown',
            watchId: 'watch-1',
            isLoading: false,
            error: null,
          }
        }
      },
      tabs: { 'workspace-1': [{ relativePath: 'README.md', pinned: false, binary: false }] },
      activePath: { 'workspace-1': 'README.md' }
    })
    usePaneLayoutStore.setState({ trees: {} })
    useUIStore.setState({ activePaneId: 'pane-1', splitLayoutEnabled: true })
  })

  test('closing a terminal pane does not prompt for a workspace editor dirty file', async () => {
    const user = userEvent.setup()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'close terminal pane' }))

    expect(window.oxe.workspace.closePane).toHaveBeenCalledWith('pane-1')
    expect(useEditorStore.getState().files['workspace-1']).toBeDefined()
  })

  test('closes workspace cleanly with read-only editor', async () => {
    const user = userEvent.setup()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'close workspace' }))

    expect(window.oxe.workspace.delete).toHaveBeenCalledWith('workspace-1')
  })

  test('closes workspace and clears clean editor state', async () => {
    const user = userEvent.setup()
    useEditorStore.setState((state) => ({
      files: {
        ...state.files,
        'workspace-1': {
          'README.md': { ...state.files['workspace-1']['README.md'], content: 'dirty',  }
        }
      }
    }))

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'close workspace' }))

    expect(window.oxe.fs.unwatchFile).toHaveBeenCalledWith({ watchId: 'watch-1' })
    expect(window.oxe.workspace.delete).toHaveBeenCalledWith('workspace-1')
    expect(useEditorStore.getState().files['workspace-1']).toBeUndefined()
  })

  test('routes the global split shortcut through the split-tree exactly once', async () => {
    const splitTree = vi.spyOn(usePaneLayoutStore.getState(), 'split')
    render(<App />)

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, shiftKey: true })

    await waitFor(() => expect(window.oxe.workspace.createPane).toHaveBeenCalledTimes(1))
    expect(window.oxe.workspace.createPane).toHaveBeenCalledWith({ workspaceId: 'workspace-1', sourcePaneId: 'pane-1' })
    expect(window.oxe.workspace.splitPane).not.toHaveBeenCalled()
    expect(splitTree).toHaveBeenCalledWith('workspace-1', 'pane-1', 'pane-2', 'horizontal')
  })

  test('keeps the legacy split route when split-tree is disabled', async () => {
    useUIStore.setState({ splitLayoutEnabled: false })
    render(<App />)

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, shiftKey: true })

    await waitFor(() => expect(window.oxe.workspace.splitPane).toHaveBeenCalledTimes(1))
    expect(window.oxe.workspace.createPane).not.toHaveBeenCalled()
  })

  test('toggles the split-tree renderer with F2', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'close terminal pane' })

    fireEvent.keyDown(window, { key: 'F2' })

    await waitFor(() => expect(useUIStore.getState().splitLayoutEnabled).toBe(false))
  })
})

function createWorkspace(): Workspace {
  return {
    id: 'workspace-1',
    name: 'repo',
    rootPath: 'C:/repo',
    layout: '1x1',
    defaultShellProfileId: 'builtin-claude',
    autoStart: false,
    isActive: true,
    editorVisible: true,
    editorExpanded: false,
    editorWidthPercent: 40,
    panes: [
      {
        id: 'pane-1',
        workspaceId: 'workspace-1',
        type: 'terminal',
        rowIndex: 0,
        columnIndex: 0,
        shellProfileId: null,
        status: 'idle'
      }
    ]
  }
}
