// OXE-503 · A pane back from the visited workspaces' eviction (detached, shell still running) mounts its terminal view
// after the switch has painted and one view per task, not inside the click that opened its workspace. Behavioural: the
// real TerminalPane and terminal store, the view replaced by a marker that records when it mounted.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { WorkspacePane } from '../shared/types/workspace'
import { TerminalPane } from '../src/components/Panes/TerminalPane'
import { useAgentStore } from '../src/store/agent.store'
import { useTerminalStore } from '../src/store/terminal.store'
import { useWorkspaceStore } from '../src/store/workspace.store'

const mounted = vi.hoisted(() => [] as string[])
vi.mock('../src/components/Terminal/TerminalView', async () => {
  const { useEffect } = await import('react')
  return {
    TerminalView: ({ paneId }: { paneId: string }) => {
      useEffect(() => { mounted.push(paneId) }, [paneId])
      return <div data-testid={`terminal-view-${paneId}`} />
    }
  }
})

const pane = (id: string, columnIndex = 0): WorkspacePane => ({
  id, workspaceId: 'workspace-1', type: 'terminal', rowIndex: 0, columnIndex, shellProfileId: 'builtin-powershell', status: 'idle',
  agentProfileId: null, agentName: null, displayName: null, createdAt: null, rootPath: null
})

/** Frames run only when the test says so. */
let frames: FrameRequestCallback[] = []
const runFrame = (): void => { const batch = frames; frames = []; for (const cb of batch) cb(performance.now()) }

/** The pane's shell kept running while its workspace was unmounted (App's eviction marks it detached). */
function detachedRunning(id: string): void {
  useTerminalStore.getState().setStatus(id, 'running')
  useTerminalStore.getState().markDetached(id)
}

beforeEach(() => {
  mounted.length = 0
  frames = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length })
  useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
  useAgentStore.setState({ profiles: [], allProfiles: [], readiness: [], isLoading: false, isDiscovering: false, lastHealthCheckAt: null, error: null })
  useWorkspaceStore.setState({
    workspaces: [{ id: 'workspace-1', name: 'repo', rootPath: 'C:/repo', layout: '1x2', layoutPreset: 2, themeId: 'dracula', uiDensity: 'compact',
      defaultShellProfileId: 'builtin-powershell', autoStart: false, isActive: true, panes: [pane('pane-a'), pane('pane-b', 1)] }],
    shellProfiles: [{ id: 'builtin-powershell', name: 'PowerShell', executable: 'powershell.exe', args: [], isBuiltin: true }],
    activeWorkspaceId: 'workspace-1', isLoading: false, error: null
  } as never)
  window.oxe = {
    app: { version: '0.1.0' },
    workspace: { setPaneAgent: vi.fn().mockResolvedValue({ id: 'workspace-1', panes: [] }) },
    terminal: {
      start: vi.fn().mockResolvedValue(undefined), write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined),
      status: vi.fn().mockResolvedValue({ running: true, seq: 1, altScreen: false }), onData: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
      onActivity: vi.fn(() => vi.fn())
    },
    git: { getBranch: vi.fn().mockResolvedValue({ branch: 'main', detached: false, shortSha: null }), onDiffUpdate: vi.fn(() => vi.fn()) }
  } as unknown as typeof window.oxe
})

afterEach(() => {
  // Whatever is still queued runs, so the next test starts with an empty queue.
  act(() => { runFrame(); vi.runOnlyPendingTimers(); vi.runOnlyPendingTimers(); vi.runOnlyPendingTimers() })
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const renderPane = (id: string, columnIndex = 0): void => {
  render(<TerminalPane pane={pane(id, columnIndex)} workspaceId="workspace-1" workspaceRootPath="C:/repo" autoStart={false} />)
}

describe('OXE-503 · terminals that come back mount after the click', () => {
  test('um pane que volta da expulsão monta o terminal depois do clique', () => {
    detachedRunning('pane-a')
    act(() => { renderPane('pane-a') })
    // The pane and its frame are on screen in the click's commit; the terminal is not mounted yet.
    expect(screen.getByTestId('terminal-pane')).toBeInTheDocument()
    expect(screen.queryByTestId('terminal-view-pane-a')).toBeNull()
    expect(mounted).toEqual([])
    // Still not within the same task, even once the frame has been drawn.
    act(() => { runFrame() })
    expect(mounted).toEqual([])
    act(() => { vi.advanceTimersToNextTimer() })
    expect(mounted).toEqual(['pane-a'])
    expect(screen.getByTestId('terminal-view-pane-a')).toBeInTheDocument()
  })

  test('os terminais que voltam montam um por tarefa', () => {
    detachedRunning('pane-a')
    detachedRunning('pane-b')
    act(() => {
      render(<>
        <TerminalPane pane={pane('pane-a')} workspaceId="workspace-1" workspaceRootPath="C:/repo" autoStart={false} />
        <TerminalPane pane={pane('pane-b', 1)} workspaceId="workspace-1" workspaceRootPath="C:/repo" autoStart={false} />
      </>)
    })
    act(() => { runFrame() })
    expect(mounted).toEqual([])
    act(() => { vi.advanceTimersToNextTimer() })
    expect(mounted).toEqual(['pane-a'])
    act(() => { vi.advanceTimersToNextTimer() })
    expect(mounted).toEqual(['pane-a', 'pane-b'])
  })

  test('um pane que nunca foi desmontado monta o terminal na hora', () => {
    useTerminalStore.getState().setStatus('pane-a', 'running')
    act(() => { renderPane('pane-a') })
    expect(mounted).toEqual(['pane-a'])
    expect(screen.getByTestId('terminal-view-pane-a')).toBeInTheDocument()
  })

  test('a pane closed before its turn never mounts its terminal', () => {
    detachedRunning('pane-a')
    act(() => { renderPane('pane-a') })
    cleanup()
    act(() => { runFrame(); vi.runOnlyPendingTimers(); vi.runOnlyPendingTimers() })
    expect(mounted).toEqual([])
  })
})
