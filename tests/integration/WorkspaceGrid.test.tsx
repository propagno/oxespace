import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { Workspace } from '../../shared/types/workspace'
import { PaneContainer } from '../../src/components/Grid/PaneContainer'
import { WorkspaceGrid } from '../../src/components/Grid/WorkspaceGrid'
import { useTerminalStore } from '../../src/store/terminal.store'

vi.mock('../../src/components/Panes/PaneContent', () => ({
  PaneContent: () => <div data-testid="pane-content" />
}))

describe('WorkspaceGrid', () => {
  test('shows the actual PTY session identity and launch path separately from the panel', async () => {
    const previousApi = window.oxe
    const status = vi.fn(async () => ({ running: true, seq: 1, altScreen: false, sessionId: 'pty-session-id', launchDirectory: 'C:/repo/worktree', executable: 'C:/Program Files/PowerShell/pwsh.exe', pid: 1234, startedAt: 1700000000000, agentSession: { agent: 'codex' as const, sessionId: 'native-codex-id', source: 'discovered' as const, recordedAt: 1700000000000 } }))
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { terminal: { status }, clipboard: { writeText } } })
    try {
      const workspace = createWorkspace('1x1'), user = userEvent.setup()
      render(<WorkspaceGrid workspace={workspace} maximizedPaneId={null} onToggleMaximize={() => undefined} />)
      await user.click(screen.getByLabelText('More pane actions'))
      await user.click(screen.getByRole('menuitem', { name: 'Details' }))
      expect(screen.getByText('pty-session-id')).not.toBeVisible()
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('native-codex-id'))
      expect(screen.queryByRole('button', { name: 'Find Codex or Claude sessions' })).not.toBeInTheDocument()
      await user.click(screen.getByText('Internal IDs and terminal process'))
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('pty-session-id'))
      expect(status).toHaveBeenCalledWith('pane-0-0')
      expect(screen.getByRole('dialog')).toHaveTextContent('C:/repo/worktree')
      expect(screen.getByRole('dialog')).toHaveTextContent('pane-0-0')
      expect(screen.getByRole('dialog')).toHaveTextContent('1234')
      await user.click(screen.getByTestId('terminal-provider-session-copy'))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('native-codex-id'))
      await user.keyboard('{Escape}')
    } finally { Object.defineProperty(window, 'oxe', { configurable: true, value: previousApi }) }
  })
  test('keeps keyboard controls reachable alongside chat in an arranged Codex pane', async () => {
    const workspace = createWorkspace('1x1')
    const user = userEvent.setup()
    render(<PaneContainer workspace={workspace} pane={{ ...workspace.panes[0], agentName: 'Codex' }}
      agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={vi.fn()} onArrange={vi.fn()} />)
    await user.click(screen.getByLabelText('More pane actions'))
    await user.click(screen.getByRole('menuitem', { name: 'Keys and typing' }))
    expect(screen.getByRole('menuitem', { name: 'Open session in OxeChat' })).toBeEnabled()
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Send F6 to the program' })).toBeEnabled()
  })

  test('renders all panes in a 4x4 workspace and toggles maximize', async () => {
    const user = userEvent.setup()
    const onToggleMaximize = vi.fn()
    const workspace = createWorkspace('4x4')

    render(<WorkspaceGrid workspace={workspace} maximizedPaneId={null} onToggleMaximize={onToggleMaximize} />)

    expect(screen.getAllByTestId('pane-container')).toHaveLength(16)

    await user.click(screen.getAllByLabelText('Maximize pane')[0])
    expect(onToggleMaximize).toHaveBeenCalledWith('pane-0-0')
  })

  test('keeps all panes mounted when maximized so terminals keep scroll state', () => {
    const workspace = createWorkspace('2x2')

    render(<WorkspaceGrid workspace={workspace} maximizedPaneId="pane-0-1" onToggleMaximize={() => undefined} />)

    // Still 4 pane hosts in the DOM — maximize is CSS/layout, not unmount.
    expect(screen.getAllByTestId('pane-container')).toHaveLength(4)
    expect(screen.getByLabelText('Restore pane')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-grid')).toHaveAttribute('data-maximized-pane', 'pane-0-1')
    expect(screen.getByTestId('workspace-grid').className).toContain('workspace-grid--maximized')
  })

  test('does not render editor controls inside terminal panes', () => {
    const workspace = createWorkspace('1x1')

    render(<WorkspaceGrid workspace={workspace} maximizedPaneId={null} onToggleMaximize={() => undefined} />)

    expect(screen.queryByRole('button', { name: 'Open editor in pane' })).not.toBeInTheDocument()
  })

  test('keeps only search + expand visible; secondary actions live in ⋯ menu', async () => {
    const user = userEvent.setup()
    const workspace = createWorkspace('1x1')

    render(<WorkspaceGrid workspace={workspace} maximizedPaneId={null} onToggleMaximize={() => undefined} />)

    expect(screen.getByLabelText('Search in terminal')).toBeInTheDocument()
    expect(screen.getByLabelText('Maximize pane')).toBeInTheDocument()
    expect(screen.getByLabelText('More pane actions')).toBeInTheDocument()

    // Hidden until the kebab is opened.
    expect(screen.queryByRole('menuitem', { name: /Clear terminal/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /New session/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Split pane right/i })).not.toBeInTheDocument()

    await user.click(screen.getByLabelText('More pane actions'))

    expect(screen.getByTestId('pane-actions-menu')).toBeInTheDocument()
    expect(screen.queryByText('Not started')).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Details' })).toBeEnabled()
    // BRD-16 (OXE-85): an unavailable item is hidden, not disabled; a pane that has not started cannot be cleared.
    expect(screen.queryByRole('menuitem', { name: /Clear terminal/i })).toBeNull()
    // BRD-16 (OXE-85): for an agent that can resume, New session sits in the "Agent session" submenu.
    await user.click(screen.getByRole('menuitem', { name: 'Agent session' }))
    expect(screen.getByRole('menuitem', { name: /New session/i })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: /Split pane right/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Split pane down/i })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Details' }))
    expect(screen.queryByTestId('pane-actions-menu')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Terminal details' })).toHaveTextContent('Not started')
    act(() => useTerminalStore.getState().setStatus('pane-0-0', 'running'))
    expect(screen.getByRole('dialog', { name: 'Terminal details' })).toHaveTextContent('Running')
    act(() => useTerminalStore.getState().setStatus('pane-0-0', 'error', 'Session ended unexpectedly'))
    expect(screen.getByRole('dialog', { name: 'Terminal details' })).toHaveTextContent('Session ended unexpectedly')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => useTerminalStore.getState().removePane('pane-0-0'))
  })
})

function createWorkspace(layout: Workspace['layout']): Workspace {
  const [rows, columns] = layout.split('x').map(Number)
  return {
    id: 'workspace-1',
    name: 'repo',
    rootPath: 'C:/repo',
    layout,
    layoutPreset: rows * columns === 16 ? 16 : rows * columns === 4 ? 4 : 1,
    themeId: 'midnight',
    uiDensity: 'compact',
    defaultShellProfileId: 'builtin-claude',
    autoStart: false,
    isActive: true,
    panes: Array.from({ length: rows * columns }, (_, index) => {
      const rowIndex = Math.floor(index / columns)
      const columnIndex = index % columns
      return {
        id: `pane-${rowIndex}-${columnIndex}`,
        workspaceId: 'workspace-1',
        type: 'terminal',
        rowIndex,
        columnIndex,
        shellProfileId: 'builtin-claude',
        status: 'idle'
      }
    })
  }
}
