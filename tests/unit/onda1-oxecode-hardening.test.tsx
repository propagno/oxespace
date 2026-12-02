// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { consoleRow, isInternalElectronConsoleMessage } from '../../electron/main/services/browser-preview/preview-observe'
import { EditorPane } from '../../src/components/Editor/EditorPane'
import { compactTerminalPaneTitle, PaneContainer } from '../../src/components/Grid/PaneContainer'
import { createPtyResizeDebouncer, PTY_COLS_COOLDOWN_MS, PTY_NARROW_SETTLE_MS, PTY_RESIZE_DEBOUNCE_MS } from '../../src/components/Terminal/resizeDebounce'
import { COLS_REFLOW_DEBOUNCE_MS, createTerminalFitController } from '../../src/components/Terminal/terminalReflowDebouncer'
import { ProjectInstructionsRow } from '../../src/components/Workspace/ProjectInstructionsRow'
import { WorkspaceEditorPanel } from '../../src/components/Workspace/WorkspaceEditorPanel'
import { compactSideTabLabel, WorkspaceSurface } from '../../src/components/Workspace/WorkspaceSurface'
import { changeLanguage } from '../../src/i18n'
import { useEditorStore } from '../../src/store/editor.store'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'

const ROOT = process.cwd()
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

type GuestListener = (...args: unknown[]) => void
const previewViews: Array<{ webContents: { emit: (event: string, ...args: unknown[]) => void } }> = []
const sentPreviewEvents: Array<[string, Record<string, unknown>]> = []

const fakePreviewWindow = {
  id: 91,
  once: () => undefined,
  isDestroyed: () => false,
  getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
  contentView: { addChildView: () => undefined, removeChildView: () => undefined },
  webContents: {
    getZoomFactor: () => 1,
    send: (channel: string, payload: Record<string, unknown>) => {
      sentPreviewEvents.push([channel, payload])
    },
    executeJavaScript: async () => true
  }
}

vi.mock('electron', () => {
  class WebContentsView {
    webContents: {
      id: number
      on: (event: string, listener: GuestListener) => void
      once: (event: string, listener: GuestListener) => void
      emit: (event: string, ...args: unknown[]) => void
      isDestroyed: () => boolean
      getURL: () => string
      getTitle: () => string
      isLoading: () => boolean
      loadURL: ReturnType<typeof vi.fn>
      close: () => void
      setZoomFactor: () => void
      getUserAgent: () => string
      enableDeviceEmulation: () => void
      disableDeviceEmulation: () => void
      setUserAgent: () => void
      isDevToolsOpened: () => boolean
    }
    setBackgroundColor = vi.fn()
    setVisible = vi.fn()
    setBounds = vi.fn()

    constructor() {
      const listeners = new Map<string, GuestListener[]>()
      let url = 'http://127.0.0.1:4329/'
      this.webContents = {
        id: 9001,
        on: (event, listener) => {
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
        },
        once: (event, listener) => {
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
        },
        emit: (event, ...args) => {
          for (const listener of listeners.get(event) ?? []) listener(...args)
        },
        isDestroyed: () => false,
        getURL: () => url,
        getTitle: () => 'Local Preview',
        isLoading: () => false,
        loadURL: vi.fn(async (next: string) => { url = next }),
        close: () => undefined,
        setZoomFactor: () => undefined,
        getUserAgent: () => 'Mozilla/5.0',
        enableDeviceEmulation: () => undefined,
        disableDeviceEmulation: () => undefined,
        setUserAgent: () => undefined,
        isDevToolsOpened: () => false
      }
      previewViews.push(this)
    }
  }
  return {
    app: { getAppPath: () => '/app', isPackaged: false, getPath: () => '/tmp' },
    BrowserWindow: { getAllWindows: () => [fakePreviewWindow], fromWebContents: () => fakePreviewWindow },
    WebContentsView,
    clipboard: {},
    ClipboardItem: class {}
  }
})

vi.mock('../../electron/main/services/browser-preview-security', () => ({
  guestProbeWebPreferences: () => ({}),
  previewSessionFor: () => ({}),
  securePreviewGuest: () => undefined
}))
vi.mock('../../electron/main/ipc/ipc-sender-guard', () => ({ trustPreviewGuest: () => undefined }))
vi.mock('../../electron/main/i18n', () => ({ tMain: (key: string) => key }))
vi.mock('../../electron/main/services/approvals', () => ({ approvalCenter: { ask: vi.fn() } }))
vi.mock('../../src/lib/monacoSetup', () => ({}))
vi.mock('@monaco-editor/react', () => ({
  default: () => <div data-testid="mock-monaco" />
}))
vi.mock('../../src/components/Grid/WorkspaceGrid', () => ({ WorkspaceGrid: () => <div data-testid="workspace-grid" /> }))
vi.mock('../../src/components/Grid/WorkspaceSplitGrid', () => ({ WorkspaceSplitGrid: () => <div data-testid="workspace-grid" /> }))
vi.mock('../../src/components/Panes/PaneContent', () => ({ PaneContent: () => <div data-testid="pane-content" /> }))
vi.mock('../../src/hooks/useGitBranch', () => ({
  useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null })
}))
vi.mock('../../src/components/Workspace/WorkspaceGitHubPanel', () => ({ WorkspaceGitHubPanel: () => <div data-testid="panel-git" /> }))
vi.mock('../../src/components/Workspace/WorkspaceReviewPanel', () => ({ WorkspaceReviewPanel: () => <div data-testid="panel-review" /> }))
vi.mock('../../src/components/Workspace/WorkspaceBackgroundPanel', () => ({ WorkspaceBackgroundPanel: () => <div data-testid="panel-bg" /> }))
vi.mock('../../src/components/Workspace/WorkspaceSearchPanel', () => ({ WorkspaceSearchPanel: () => <div data-testid="panel-search" /> }))
vi.mock('../../src/components/Workspace/WorkspaceWebPreviewPanel', () => ({ WorkspaceWebPreviewPanel: () => <div data-testid="panel-web" /> }))

const { BrowserPreviewService } = await import('../../electron/main/services/browser-preview.service')

beforeEach(() => {
  previewViews.length = 0
  sentPreviewEvents.length = 0
  if (typeof window !== 'undefined' && !('ResizeObserver' in window)) {
    Object.assign(window, { ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } })
  }
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
  await changeLanguage('en')
})

describe('Group C #5 · Filter internal Electron Security Warnings out of Navegador Console', () => {
  it('filters internal node://electron/, electron/js2c/, and %cElectron Security Warning in preview-observe consoleRow', () => {
    expect(isInternalElectronConsoleMessage('node://electron/js2c/sandbox_bundle', 'anything')).toBe(true)
    expect(isInternalElectronConsoleMessage('node:electron/js2c/renderer_init', 'anything')).toBe(true)
    expect(isInternalElectronConsoleMessage('electron/js2c/renderer_init.js', 'warn')).toBe(true)
    expect(isInternalElectronConsoleMessage('', '%cElectron Security Warning (Insecure Content-Security-Policy)')).toBe(true)
    expect(isInternalElectronConsoleMessage('http://127.0.0.1:4329/app.js', 'User warning')).toBe(false)

    expect(consoleRow({
      method: 'Runtime.consoleAPICalled',
      params: {
        type: 'warning',
        args: [{ value: '%cElectron Security Warning (Insecure Content-Security-Policy)' }, { value: 'font-weight: bold;' }],
        stackTrace: { callFrames: [{ url: 'node://electron/js2c/sandbox_bundle', lineNumber: 1 }] }
      }
    })).toBeNull()

    expect(consoleRow({
      method: 'Log.entryAdded',
      params: {
        entry: {
          level: 'warning',
          text: '%cElectron Security Warning (Allowing Running Insecure Content)',
          url: 'electron/js2c/renderer_init',
          lineNumber: 0
        }
      }
    })).toBeNull()

    expect(consoleRow({
      method: 'Runtime.consoleAPICalled',
      params: {
        type: 'log',
        args: [{ value: 'App booted cleanly' }],
        stackTrace: { callFrames: [{ url: 'http://127.0.0.1:4329/main.js', lineNumber: 7 }] }
      }
    })).toEqual({
      level: 'info',
      message: 'App booted cleanly',
      source: 'http://127.0.0.1:4329/main.js',
      line: 8
    })
  })

  it('drops internal Electron console-message events in BrowserPreviewService while preserving user page logs', async () => {
    const service = new BrowserPreviewService()
    const win = fakePreviewWindow as never
    const session = service.session(win, { ownerKey: 'ws-c5', action: 'open' })
    await service.mount(win, {
      ownerKey: 'ws-c5',
      workspaceId: 'ws-c5',
      tabId: session.activeTabId,
      url: 'http://127.0.0.1:4329/',
      allowExternal: false,
      agentAccess: false
    })
    const guest = previewViews.at(-1)!.webContents
    sentPreviewEvents.length = 0

    guest.emit('console-message', {
      level: 'warning',
      message: '%cElectron Security Warning (Insecure Content-Security-Policy) ...',
      lineNumber: 1,
      sourceId: 'node://electron/js2c/sandbox_bundle'
    })
    guest.emit('console-message', {
      level: 'error',
      message: 'Internal harness error',
      lineNumber: 12,
      sourceId: 'electron/js2c/renderer_init.js'
    })
    guest.emit('console-message', {
      level: 'info',
      message: 'Page ready',
      lineNumber: 3,
      sourceId: 'http://127.0.0.1:4329/app.js'
    })

    const consoleEvents = sentPreviewEvents.map(([, p]) => p).filter(e => e.type === 'console')
    const pageErrorEvents = sentPreviewEvents.map(([, p]) => p).filter(e => e.type === 'page-error')
    expect(consoleEvents).toHaveLength(1)
    expect(consoleEvents[0]?.row).toEqual({
      level: 'info',
      message: 'Page ready',
      source: 'http://127.0.0.1:4329/app.js',
      line: 3
    })
    expect(pageErrorEvents).toHaveLength(0)
  })
})

describe('Group C #7 · Short smart stacked dock tab labels + single-panel Arquivos header deduplication', () => {
  it('maps long panel titles to concise stacked tab labels in pt-BR and en while preserving full accessible labels', async () => {
    expect(compactSideTabLabel('background', 'Background tasks', 'en')).toBe('Background')
    expect(compactSideTabLabel('search', 'Find in files', 'en')).toBe('Search')
    expect(compactSideTabLabel('github', 'Commit & pull request', 'en')).toBe('Git')

    await changeLanguage('pt-BR')
    expect(compactSideTabLabel('background', 'Tarefas em segundo plano', 'pt-BR')).toBe('Segundo plano')
    expect(compactSideTabLabel('search', 'Buscar nos arquivos', 'pt-BR')).toBe('Buscar')
    expect(compactSideTabLabel('github', 'Commit e pull request', 'pt-BR')).toBe('Git')
    expect(compactSideTabLabel('http-calls', 'Chamadas HTTP', 'pt-BR')).toBe('HTTP')
    const workspace = {
      id: 'ws-c7', name: 'repo', rootPath: 'C:/repo', layout: '1x1', layoutPreset: 1, themeId: 'midnight', uiDensity: 'compact',
      defaultShellProfileId: null, autoStart: false, isActive: true,
      editorVisible: true, editorExpanded: false, reviewPanelVisible: false, reviewPanelExpanded: false,
      githubPanelVisible: true, githubPanelExpanded: false, backgroundPanelVisible: true, backgroundPanelExpanded: false,
      worktreePanelVisible: false, worktreePanelExpanded: false,
      panes: [{ id: 'p1', workspaceId: 'ws-c7', type: 'terminal', rowIndex: 0, columnIndex: 0, rootPath: null }]
    } as unknown as Workspace

    Object.assign(window, {
      oxe: {
        app: { platform: 'win32' },
        git: { getBranch: vi.fn(async () => ({ branch: 'main', detached: false, shortSha: null })) },
        fs: { listTree: vi.fn(async () => []), onFileChanged: vi.fn(() => () => undefined) }
      }
    })

    const { container } = render(
      <WorkspaceSurface
        workspace={workspace}
        isActive
        maximizedPaneId={null}
        onToggleMaximize={vi.fn()}
        webPreviewVisible
        integrationVisible={false}
        searchVisible
        onCloseWebPreview={vi.fn()}
        onCloseIntegration={vi.fn()}
        onCloseSearch={vi.fn()}
        onRunCommand={vi.fn()}
        onUpdateEditorState={vi.fn()}
        onUpdateReviewState={vi.fn()}
        onUpdateGitHubState={vi.fn()}
        onUpdateBackgroundState={vi.fn()}
        onUpdateWorktreeState={vi.fn()}
        onSelectWorkspace={vi.fn()}
        workspaces={[workspace]}
        activePaneId="p1"
        panels={[]}
      />
    )

    const tabs = Array.from(container.querySelectorAll<HTMLElement>('.workspace-panel-stack-tablist [role="tab"]'))
    expect(tabs).toHaveLength(4)
    const gitTab = tabs.find(el => el.getAttribute('aria-label')?.includes('Commit e pull request'))
    const bgTab = tabs.find(el => el.getAttribute('aria-label') === 'Tarefas em segundo plano')
    const searchTab = tabs.find(el => el.getAttribute('aria-label') === 'Buscar nos arquivos')
    expect(gitTab?.getAttribute('aria-label')).toContain('Git')
    expect(gitTab?.querySelector('.workspace-panel-stack-tab-label')?.textContent).toBe('Git')
    expect(bgTab?.querySelector('.workspace-panel-stack-tab-label')?.textContent).toBe('Segundo plano')
    expect(searchTab?.querySelector('.workspace-panel-stack-tab-label')?.textContent).toBe('Buscar')
    expect(searchTab?.getAttribute('title')).toBe('Buscar nos arquivos')
    const closeControl = searchTab?.querySelector('[data-testid="panel-tab-close-search"]')
    expect(closeControl).not.toBeNull()
    expect(closeControl?.getAttribute('role')).toBeNull()
    expect(closeControl?.getAttribute('tabindex')).toBeNull()

    const chromeCss = read('src/components/Workspace/CodeChrome.css')
    const controlsCss = read('src/styles/controls.css')
    expect(chromeCss).toMatch(/\.workspace-panel-stack-tabs\s+\[role='tab'\]\[aria-selected='true'\]\s*\{[^}]*flex:\s*0 0 auto/)
    expect(controlsCss).toMatch(/\.workspace-panel-stack-tabs\s+\[role="tab"\]\[aria-selected="true"\]\s*\{[^}]*flex:\s*0 0 auto/)
  })

  it('hides duplicate .editor-sidebar-title inside WorkspaceEditorPanel while preserving DockPanel header and standalone EditorPane title', async () => {
    await changeLanguage('pt-BR')
    Object.assign(window, {
      oxe: {
        app: { platform: 'win32' },
        fs: { listTree: vi.fn(async () => []), onFileChanged: vi.fn(() => () => undefined) }
      }
    })
    useEditorStore.setState({ files: {}, tabs: {}, activePath: {} })

    const workspace = {
      id: 'ws-ed', name: 'repo', rootPath: 'C:/repo', panes: []
    } as unknown as Workspace

    const { container } = render(
      <WorkspaceEditorPanel
        workspace={workspace}
        scope={{ rootPath: 'C:/repo', folderName: 'repo', isWorktree: false, pinned: false }}
        isExpanded={false}
        onCollapse={vi.fn()}
        onToggleExpanded={vi.fn()}
      />
    )
    expect(container.querySelector('[data-ui="dock-panel"] > header h2')?.textContent).toBe('Arquivos')
    expect(container.querySelector('.editor-sidebar-title')).toBeNull()

    cleanup()
    const standalone = render(<EditorPane workspaceId="ws-ed" rootPath="C:/repo" />)
    expect(standalone.container.querySelector('.editor-sidebar-title')?.textContent).toBe('Arquivos')
  })
})

describe('Group C #8 · Ultra-narrow terminal pane titles (T1/T3) + silent probePaths for CLAUDE.md/AGENTS.md', () => {
  it('exposes compact data-short-title (T1, T3) on numbered terminals while preserving full textContent and accessible name', () => {
    expect(compactTerminalPaneTitle('Terminal 1')).toBe('T1')
    expect(compactTerminalPaneTitle('Terminal 3')).toBe('T3')
    expect(compactTerminalPaneTitle('API server')).toBeNull()

    const p1: WorkspacePane = {
      id: 'p1', workspaceId: 'ws-c8', type: 'terminal', rowIndex: 0, columnIndex: 0,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 1000, rootPath: null
    }
    const p2: WorkspacePane = {
      id: 'p2', workspaceId: 'ws-c8', type: 'terminal', rowIndex: 0, columnIndex: 1,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: 'API server', createdAt: 2000, rootPath: null
    }
    const p3: WorkspacePane = {
      id: 'p3', workspaceId: 'ws-c8', type: 'terminal', rowIndex: 1, columnIndex: 0,
      shellProfileId: 'builtin-powershell', status: 'idle', agentProfileId: null, agentName: null,
      displayName: null, createdAt: 3000, rootPath: null
    }
    const workspace: Workspace = {
      id: 'ws-c8', name: 'repo', rootPath: 'C:/repo', layout: '2x2', layoutPreset: 4,
      themeId: 'midnight', uiDensity: 'compact', defaultShellProfileId: 'builtin-powershell',
      autoStart: false, isActive: true, panes: [p1, p2, p3]
    }
    useWorkspaceStore.setState({ workspaces: [workspace], shellProfiles: [] } as never)

    const { container } = render(
      <>
        <PaneContainer pane={p1} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
        <PaneContainer pane={p2} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
        <PaneContainer pane={p3} workspace={workspace} agentProfile={null} autoStart={false} isMaximized={false} onToggleMaximize={() => undefined} />
      </>
    )

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button.pane-intent-button'))
    expect(buttons.map(b => b.getAttribute('data-short-title'))).toEqual(['T1', null, 'T3'])
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['Terminal 1', 'API server', 'Terminal 3'])
    const titles = Array.from(container.querySelectorAll('[data-ui="pane-title"]')).map(el => el.textContent?.trim())
    expect(titles).toEqual(['Terminal 1', 'API server', 'Terminal 3'])

    const paneCss = read('src/styles/features/pane.css')
    const headerCss = read('src/ui/PaneHeader.module.css')
    expect(paneCss).toMatch(/@container\s*\(max-width:\s*175px\)[\s\S]*attr\(data-short-title\)/)
    expect(paneCss).toMatch(/@container\s*\(max-width:\s*160px\)[\s\S]*\.pane-provider-mark\s*\{\s*display:\s*none/)
    expect(headerCss).toMatch(/@container\s*\(max-width:\s*175px\)/)
  })

  it('ProjectInstructionsRow probes CLAUDE.md and AGENTS.md via probePaths and skips readFile for missing files (zero ENOENT)', async () => {
    const probePaths = vi.fn(async () => ['missing', 'file'] as Array<'file' | 'directory' | 'missing'>)
    const readFile = vi.fn(async ({ relativePath }: { relativePath: string }) => {
      if (relativePath === 'AGENTS.md') return { content: '# agents', relativePath }
      throw new Error(`Unexpected ENOENT readFile(${relativePath})`)
    })
    Object.assign(window, {
      oxe: {
        fs: { probePaths, readFile },
        app: { platform: 'win32', openIn: vi.fn(), openInTargets: async () => ({ editors: [], preferred: 'auto' }) }
      }
    })

    render(<ProjectInstructionsRow workspaceId="ws-probe" rootPath="C:/repo" />)
    await screen.findByText('AGENTS.md')
    expect(probePaths).toHaveBeenCalledWith({
      workspaceId: 'ws-probe',
      rootPath: 'C:/repo',
      relativePaths: ['CLAUDE.md', 'AGENTS.md']
    })
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith({ workspaceId: 'ws-probe', rootPath: 'C:/repo', relativePath: 'AGENTS.md' })

    // When neither file exists, readFile is never called at all.
    cleanup()
    probePaths.mockResolvedValueOnce(['missing', 'missing'])
    readFile.mockClear()
    render(<ProjectInstructionsRow workspaceId="ws-empty" rootPath="C:/repo-empty" />)
    await waitFor(() => expect(document.body.textContent).toMatch(/No CLAUDE\.md or AGENTS\.md/))
    expect(readFile).not.toHaveBeenCalled()
  })
})

describe('Group C #9 · Windows ConPTY narrow-split reflow hardening', () => {
  it('coalesces rapid back-to-back column resizes within PTY_COLS_COOLDOWN_MS and keeps narrowSettle timer unstarved', () => {
    vi.useFakeTimers()
    const emitted: Array<[number, number]> = []
    const debouncer = createPtyResizeDebouncer({
      onEmit: (cols, rows) => emitted.push([cols, rows])
    })

    // Initial mount emits immediately.
    expect(debouncer.report(120, 32)).toBe('immediate')
    emitted.length = 0

    // First resize after quiet period settles in PTY_RESIZE_DEBOUNCE_MS (100ms).
    vi.advanceTimersByTime(500)
    expect(debouncer.report(78, 32)).toBe('debounced')
    vi.advanceTimersByTime(PTY_RESIZE_DEBOUNCE_MS)
    expect(emitted).toEqual([[78, 32]])
    expect(debouncer.isInColsCooldown?.()).toBe(true)

    // Rapid follow-up column resizes (e.g., side panel + split settling) coalesce across cooldown without intermediate blasts.
    emitted.length = 0
    vi.advanceTimersByTime(20)
    expect(debouncer.report(54, 32)).toBe('debounced')
    vi.advanceTimersByTime(40)
    expect(debouncer.report(46, 32)).toBe('debounced')
    // At +100ms after 54 (only 120ms since 78), still cooling down (cooldown = 180ms from emit at t=600).
    vi.advanceTimersByTime(PTY_RESIZE_DEBOUNCE_MS - 1)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(PTY_COLS_COOLDOWN_MS)
    expect(emitted).toEqual([[46, 32]])

    // Repeated identical narrow reports (< 20 cols) do not starve PTY_NARROW_SETTLE_MS.
    emitted.length = 0
    vi.advanceTimersByTime(500)
    expect(debouncer.report(18, 32)).toBe('ignored')
    vi.advanceTimersByTime(150)
    expect(debouncer.report(18, 32)).toBe('ignored')
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS - 150)
    expect(emitted).toEqual([[18, 32]])
    debouncer.dispose()
  })

  it('prevents applyRowsOnly from prematurely flushing an unsettled column resize and guards moving debounced cols', () => {
    vi.useFakeTimers()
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
      reportResize: (cols, rows) => { resizeDebouncer.report(cols, rows) }
    })

    controller.fit()
    expect(emitted).toEqual([[120, 32]])
    emitted.length = 0

    // Frame 1 after quiet period: leading cols resize 120 -> 78 queues pending PTY resize.
    vi.advanceTimersByTime(500)
    proposed.cols = 78
    controller.fit()
    expect(emitted).toEqual([])

    // Frame 2 (16ms later): rows tick 32 -> 30 while cols is still transiently 78.
    // Must NOT prematurely flush intermediate 78x30 to ConPTY!
    vi.advanceTimersByTime(16)
    proposed.rows = 30
    controller.fit()
    expect(emitted).toEqual([])

    // Frame 3 (16ms later): final split width 52 arrives.
    vi.advanceTimersByTime(16)
    proposed.cols = 52
    controller.fit()
    expect(emitted).toEqual([])

    // Once settled, ConPTY receives ONLY the final 52x30 once (never 78x30!).
    vi.advanceTimersByTime(COLS_REFLOW_DEBOUNCE_MS + PTY_RESIZE_DEBOUNCE_MS)
    expect(emitted).toEqual([[52, 30]])
    controller.dispose()
  })
})
