import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { TerminalManager } from '../../electron/main/services/terminal.service'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { PaneContainer } from '../../src/components/Grid/PaneContainer'
import { createPtyResizeDebouncer } from '../../src/components/Terminal/resizeDebounce'
import { COLS_REFLOW_DEBOUNCE_MS, createTerminalFitController } from '../../src/components/Terminal/terminalReflowDebouncer'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'

vi.mock('../../src/hooks/useGitBranch', () => ({
  useGitBranch: () => ({ branch: 'feat/long-branch-name', detached: false, shortSha: null, error: null })
}))
vi.mock('../../src/components/Panes/PaneContent', () => ({
  PaneContent: () => <div data-testid="pane-content" />
}))

const ROOT = process.cwd()

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
})

describe('C4 · ConPTY unchanged-size skip & pre-fit anchor / desync guard', () => {
  test('TerminalManager.resize skips pty.resize when dimensions are unchanged and no redraw nudge is pending', async () => {
    const db = openInMemoryDatabase()
    const workspace = new WorkspaceService(db).create({ rootPath: 'C:/repo-c4', layout: '1x1', autoStart: false })
    const fakePty = {
      pid: 1234,
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      onData: vi.fn(() => ({ dispose: vi.fn() })),
      onExit: vi.fn(() => ({ dispose: vi.fn() }))
    }
    const manager = new TerminalManager(db, {
      pty: { spawn: vi.fn(() => fakePty as never) },
      platform: 'win32'
    })
    const paneId = workspace.panes[0]!.id
    try {
      await manager.start({ workspaceId: workspace.id, paneId, cols: 120, rows: 32 })
      fakePty.resize.mockClear()

      // Same-size resize with no pending redraw nudge must NOT call ConPTY resize.
      manager.resize({ paneId, cols: 120, rows: 32 })
      expect(fakePty.resize).not.toHaveBeenCalled()

      // Changed dimensions still forward once.
      manager.resize({ paneId, cols: 90, rows: 32 })
      expect(fakePty.resize).toHaveBeenCalledTimes(1)
      expect(fakePty.resize).toHaveBeenLastCalledWith(90, 32)

      // Repeating the new size is skipped again.
      manager.resize({ paneId, cols: 90, rows: 32 })
      expect(fakePty.resize).toHaveBeenCalledTimes(1)
    } finally {
      manager.stopAll()
      db.close()
    }
  })

  test('fit controller invokes onBeforeFit before fitAddon.fit mutates cols/rows and resyncs PTY after deferred cols cancellation', () => {
    vi.useFakeTimers()
    const events: string[] = []
    const proposed = { cols: 120, rows: 32 }
    const terminal = {
      cols: 120,
      rows: 32,
      buffer: { active: { type: 'normal', viewportY: 400, baseY: 400, length: 500 }, normal: { length: 500 } },
      resize: vi.fn((cols: number, rows: number) => {
        terminal.cols = cols
        terminal.rows = rows
      }),
      refresh: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn()
    }
    const fitAddon = {
      proposeDimensions: vi.fn(() => ({ ...proposed })),
      fit: vi.fn(() => {
        events.push(`fit:${terminal.cols}->${proposed.cols}`)
        terminal.cols = proposed.cols
        terminal.rows = proposed.rows
      })
    }
    const emitted: Array<[number, number]> = []
    const resizeDebouncer = createPtyResizeDebouncer({
      onEmit: (cols, rows) => emitted.push([cols, rows])
    })
    const notified = { cols: 0, rows: 0 }
    const controller = createTerminalFitController({
      terminal: terminal as unknown as Terminal,
      fitAddon: fitAddon as unknown as FitAddon,
      notified,
      resizeDebouncer,
      getFixedSize: () => null,
      isHidden: () => false,
      isDisposed: () => false,
      reportResize: (cols, rows) => {
        resizeDebouncer.report(cols, rows)
      },
      onBeforeFit: () => {
        events.push(`before:${terminal.cols}`)
      }
    })

    // Initial mount fit
    controller.fit()
    expect(emitted).toEqual([[120, 32]])
    events.length = 0

    // Quiet period -> leading-cols fit to 105 captures anchor BEFORE fitAddon.fit alters cols.
    vi.advanceTimersByTime(500)
    proposed.cols = 105
    controller.fit()
    expect(events).toEqual(['before:120', 'fit:120->105'])

    // Multi-frame panel transition: frame 2 shrinks to 88 (debounced-cols cancels pending PTY 105),
    // frame 3 settles back at 105 (matches xterm's 105, but PTY is still 120!).
    vi.advanceTimersByTime(16)
    proposed.cols = 88
    controller.fit()

    vi.advanceTimersByTime(16)
    proposed.cols = 105
    controller.fit()

    // After PTY debounce settles, PTY MUST receive 105x32 instead of staying stuck at 120x32.
    vi.advanceTimersByTime(COLS_REFLOW_DEBOUNCE_MS + 50)
    expect(emitted.at(-1)).toEqual([105, 32])
    controller.dispose()
  })
})

describe('A3 · Splitting terminals preserves existing Terminal N numbering', () => {
  test('WorkspaceService.splitPane and createPane keep existing pane order so Terminal 2 is never renumbered to Terminal 3', () => {
    const db = openInMemoryDatabase()
    try {
      const service = new WorkspaceService(db)
      const ws = service.create({ rootPath: 'C:/repo-a3', layoutPreset: 4, autoStart: false })
      const originalIds = ws.panes.map((p) => p.id)
      expect(originalIds).toHaveLength(4)

      // F2 split-tree path: splitting Terminal 1 via createPane appends the new pane last.
      const { workspace: afterCreate, paneId: createdId } = service.createPane(ws.id)
      expect(afterCreate.panes.slice(0, 4).map((p) => p.id)).toEqual(originalIds)
      expect(afterCreate.panes[4]?.id).toBe(createdId)

      // Legacy grid splitPane path: in a 2-row workspace (panes at (0,0) and (1,0)), splitting (0,0) vertically
      // places the new pane at (0,1) without shifting (1,0) out of index 1.
      const ws2 = service.create({ rootPath: 'C:/repo-a3-grid', layoutPreset: 4, autoStart: false })
      const pane00 = ws2.panes.find((p) => p.rowIndex === 0 && p.columnIndex === 0)!
      const pane01 = ws2.panes.find((p) => p.rowIndex === 0 && p.columnIndex === 1)!
      const pane10 = ws2.panes.find((p) => p.rowIndex === 1 && p.columnIndex === 0)!
      const pane11 = ws2.panes.find((p) => p.rowIndex === 1 && p.columnIndex === 1)!
      db.prepare('DELETE FROM panes WHERE id IN (?, ?)').run(pane01.id, pane11.id)
      const beforeSplit = service.get(ws2.id)!
      expect(beforeSplit.panes.map((p) => p.id)).toEqual([pane00.id, pane10.id])

      const afterSplit = service.splitPane(pane00.id, 'vertical')
      expect(afterSplit.panes[0]?.id).toBe(pane00.id)
      expect(afterSplit.panes[1]?.id).toBe(pane10.id)
      expect(afterSplit.panes[2]?.rowIndex).toBe(0)
      expect(afterSplit.panes[2]?.columnIndex).toBe(1)
    } finally {
      db.close()
    }
  })

  test('PaneContainer numbers panes by creation order even when a split pane occupies an earlier grid cell', () => {
    const p1: WorkspacePane = {
      id: 'p1', workspaceId: 'ws-a3', type: 'terminal', rowIndex: 0, columnIndex: 0,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 1_000, rootPath: null
    }
    const p3: WorkspacePane = {
      id: 'p3', workspaceId: 'ws-a3', type: 'terminal', rowIndex: 0, columnIndex: 1,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 3_000, rootPath: null
    }
    const p2: WorkspacePane = {
      id: 'p2', workspaceId: 'ws-a3', type: 'terminal', rowIndex: 1, columnIndex: 0,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 2_000, rootPath: null
    }
    const workspace: Workspace = {
      id: 'ws-a3', name: 'repo', rootPath: 'C:/repo', layout: '2x2', layoutPreset: 4,
      themeId: 'midnight', uiDensity: 'compact', defaultShellProfileId: 'builtin-powershell',
      autoStart: false, isActive: true, panes: [p1, p3, p2]
    }
    useWorkspaceStore.setState({ workspaces: [workspace], shellProfiles: [] } as never)

    render(
      <>
        <PaneContainer pane={p1} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
        <PaneContainer pane={p2} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
        <PaneContainer pane={p3} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
      </>
    )

    const titles = Array.from(document.querySelectorAll('[data-ui="pane-title"]')).map((el) => el.textContent?.trim())
    expect(titles).toEqual(['Terminal 1', 'Terminal 2', 'Terminal 3'])
  })
})

describe('A2 & A4 · Terminal search bounds and PaneHeader title floor', () => {
  test('PaneHeader.module.css enforces minimum title width and higher branch shrink priority', () => {
    const css = readFileSync(join(ROOT, 'src/ui/PaneHeader.module.css'), 'utf8')
    expect(css).toMatch(/\.title\s*\{[^}]*min-width:\s*56px/)
    expect(css).toMatch(/\.title\s*\{[^}]*flex:\s*1 1 72px/)
    expect(css).toMatch(/\.branch\s*\{[^}]*flex:\s*0 2 auto/)
    expect(css).toMatch(/\.branch\s*\{[^}]*max-width:\s*40%/)
    expect(css).toMatch(/@container\s*\(max-width:\s*\d+px\)\s*\{[^}]*\.branch\s*\{\s*display:\s*none/)
  })

  test('terminal.css constrains .terminal-search inside narrow panes and flexes .terminal-search-input', () => {
    const css = readFileSync(join(ROOT, 'src/styles/features/terminal.css'), 'utf8')
    expect(css).toMatch(/\.terminal-search\s*\{[^}]*max-width:\s*calc\(100% - var\(--space-4\)\)/)
    expect(css).toMatch(/\.terminal-search\s*\{[^}]*box-sizing:\s*border-box/)
    expect(css).toMatch(/\.terminal-search-input\s*\{[^}]*flex:\s*1 1 160px/)
    expect(css).toMatch(/\.terminal-search-input\s*\{[^}]*min-width:\s*60px/)
    expect(css).toMatch(/\.terminal-search-input\s*\{[^}]*width:\s*auto/)
  })
})

describe('M6-pane · Pane ⋯ menu surfaces Rename at top-level within BRD-16 <= 8 item cap', () => {
  test.each([
    { label: 'plain shell with Arrange + Close', shellProfileId: 'builtin-powershell' },
    { label: 'resumable agent with Arrange + Close', shellProfileId: 'builtin-claude' }
  ])('$label keeps Rename top-level and <= 8 top-level items with Close alone in last group', async ({ shellProfileId }) => {
    const pane: WorkspacePane = {
      id: 'p-menu', workspaceId: 'ws-menu', type: 'terminal', rowIndex: 0, columnIndex: 0,
      shellProfileId, status: 'running', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 1_000, rootPath: null
    }
    const workspace: Workspace = {
      id: 'ws-menu', name: 'repo', rootPath: 'C:/repo', layout: '1x2', layoutPreset: 2,
      themeId: 'midnight', uiDensity: 'compact', defaultShellProfileId: shellProfileId,
      autoStart: false, isActive: true, panes: [pane]
    }
    useWorkspaceStore.setState({ workspaces: [workspace], shellProfiles: [] } as never)
    useTerminalStore.setState({ panes: { 'p-menu': { status: 'running', error: null } }, activePaneId: 'p-menu' } as never)

    const user = userEvent.setup()
    render(
      <PaneContainer
        pane={pane}
        workspace={workspace}
        agentProfile={null}
        autoStart={false}
        isMaximized={false}
        onToggleMaximize={() => undefined}
        onArrange={() => undefined}
        onClose={() => undefined}
        onSplitVertical={() => undefined}
        onSplitHorizontal={() => undefined}
      />
    )

    await user.click(screen.getByRole('button', { name: 'More pane actions' }))
    const menu = await screen.findByTestId('pane-actions-menu')
    const ownRows = [...menu.querySelectorAll<HTMLElement>('[role]')].filter((el) => el.closest('[role="menu"]') === menu)
    const topItems = ownRows.filter((el) => /^(menuitem|menuitemcheckbox|menuitemradio)$/.test(el.getAttribute('role') ?? ''))
    const names = topItems.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim())

    expect(topItems.length, names.join(' | ')).toBeLessThanOrEqual(8)
    expect(names).toContain('Rename pane')
    expect(topItems.every((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true')).toBe(true)

    const lastSepIndex = ownRows.map((el) => el.getAttribute('role')).lastIndexOf('separator')
    expect(lastSepIndex).toBeGreaterThan(-1)
    const lastGroup = ownRows
      .slice(lastSepIndex + 1)
      .filter((el) => /^(menuitem|menuitemcheckbox|menuitemradio)$/.test(el.getAttribute('role') ?? ''))
      .map((el) => (el.textContent ?? '').trim())
    expect(lastGroup).toEqual(['Close pane'])
  })
})
