import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPreviewEvent } from '../../shared/types/browser-preview'
import type { FileTreeNode } from '../../shared/types/ipc'
import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import { changeLanguage } from '../../src/i18n'
import { detectLocalServerUrl, formatPortChip } from '../../src/components/Terminal/localPortDetector'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { useToasts } from '../../src/ui/Toast'
import { PaneContainer } from '../../src/components/Grid/PaneContainer'
import { AgentBrowserChrome, formatConsoleErrorForAgent } from '../../src/components/WebPreview/AgentBrowserChrome'
import { EditorPane, filterFileTree } from '../../src/components/Editor/EditorPane'
import { ThreadSearchBar, searchThreadTranscript } from '../../src/components/Threads/ThreadSearchBar'
import { ThreadView } from '../../src/components/Threads/ThreadView'
import { SlashOverlay } from '../../src/components/SlashOverlay/SlashOverlay'

vi.mock('@monaco-editor/react', () => ({
  default: ({ language, value }: { language?: string; value?: string }) => (
    <textarea aria-label={`monaco-${language ?? 'text'}`} value={value ?? ''} readOnly onChange={() => undefined} />
  )
}))
vi.mock('../../src/lib/monacoSetup', () => ({}))
vi.mock('../../src/components/Panes/PaneContent', () => ({
  PaneContent: ({ pane }: { pane: { id: string } }) => <div data-testid={`pane-content-${pane.id}`} />
}))
vi.mock('../../src/components/Panes/PaneBranchBadge', () => ({
  PaneBranchBadge: () => null
}))

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'ws-onda4',
    name: 'Onda4Repo',
    rootPath: 'C:/repo/onda4',
    layout: '1x1',
    defaultShellProfileId: 'pwsh',
    autoStart: false,
    panes: [
      {
        id: 'pane-dev',
        type: 'terminal',
        rowIndex: 0,
        columnIndex: 0,
        displayName: 'Dev Server',
        rootPath: 'C:/repo/onda4'
      }
    ],
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

beforeAll(async () => {
  await changeLanguage('en')
})

beforeEach(() => {
  useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
  useUIStore.setState({
    webPreviewOpenByWorkspace: {},
    pendingWebPreviewByWorkspace: {}
  })
  useToasts.setState({ items: [] })
  useThreadStore.setState({
    threads: [],
    projects: [],
    selectedId: null,
    snapshot: null,
    snapshotCache: {},
    drafts: {},
    listLoaded: true,
    hiddenProjects: []
  })
  useWorkspaceStore.setState({ workspaces: [makeWorkspace()], activeWorkspaceId: 'ws-onda4' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Onda 4 · 1. Local Port Detector + Terminal Store + PaneContainer chip', () => {
  it('detects valid local dev server URLs and ignores malformed or non-local hosts', () => {
    expect(detectLocalServerUrl('  ➜  Local:   \x1b[36mhttp://localhost:5173/\x1b[0m')).toBe('http://localhost:5173')
    expect(detectLocalServerUrl('Server listening on http://127.0.0.1:4331/api')).toBe('http://127.0.0.1:4331/api')
    expect(detectLocalServerUrl('Ready at http://[::1]:3000.')).toBe('http://[::1]:3000')
    expect(detectLocalServerUrl('Secure dev https://localhost:8443')).toBe('https://localhost:8443')
    expect(detectLocalServerUrl('External https://example.com:8080/app')).toBeNull()
    expect(detectLocalServerUrl('Subdomain http://evil-localhost:3000')).toBeNull()
    expect(detectLocalServerUrl('Port out of range http://localhost:99999')).toBeNull()
    expect(detectLocalServerUrl('Low port http://localhost:22')).toBeNull()
    expect(detectLocalServerUrl('Credentials http://user:pass@localhost:3000')).toBeNull()

    expect(formatPortChip('http://127.0.0.1:4331')).toBe(':4331')
    expect(formatPortChip('http://[::1]:3000/dashboard')).toBe(':3000')
  })

  it('populates detectedUrl from terminal output and clears it on restart or exit', () => {
    const store = useTerminalStore.getState()
    store.setStatus('pane-dev', 'running')
    store.updateActivity('pane-dev', 'VITE ready in 200ms\n  Local: http://127.0.0.1:4331/\n')
    expect(useTerminalStore.getState().panes['pane-dev']?.detectedUrl).toBe('http://127.0.0.1:4331')

    // Even inside the throttle window, a new URL updates immediately
    store.updateActivity('pane-dev', 'Listening on http://localhost:5174')
    expect(useTerminalStore.getState().panes['pane-dev']?.detectedUrl).toBe('http://localhost:5174')

    // Restarting clears detectedUrl
    store.setStatus('pane-dev', 'starting')
    expect(useTerminalStore.getState().panes['pane-dev']?.detectedUrl).toBeNull()

    // Exited clears detectedUrl
    store.setStatus('pane-dev', 'running')
    store.setDetectedUrl('pane-dev', 'http://localhost:3000')
    expect(useTerminalStore.getState().panes['pane-dev']?.detectedUrl).toBe('http://localhost:3000')
    store.setStatus('pane-dev', 'exited')
    expect(useTerminalStore.getState().panes['pane-dev']?.detectedUrl).toBeNull()
  })

  it('renders a 1-click port chip in PaneContainer header that opens Web Preview', async () => {
    const ws = makeWorkspace()
    useTerminalStore.getState().setStatus('pane-dev', 'running')
    useTerminalStore.getState().setDetectedUrl('pane-dev', 'http://127.0.0.1:4331')

    const onOpenPreview = vi.fn()
    window.addEventListener('oxe:open-web-preview', onOpenPreview)

    render(
      <PaneContainer
        pane={ws.panes[0]}
        workspace={ws}
        agentProfile={null}
        autoStart={false}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
      />
    )

    const chip = document.querySelector<HTMLButtonElement>('[data-ui="pane-detected-port"]')
    expect(chip).not.toBeNull()
    expect(chip?.textContent).toContain(':4331')
    expect(chip?.getAttribute('title')).toContain('http://127.0.0.1:4331')

    await userEvent.click(chip!)

    expect(useUIStore.getState().webPreviewOpenByWorkspace['ws-onda4']).toBe(true)
    expect(useUIStore.getState().pendingWebPreviewByWorkspace['ws-onda4']).toBe('http://127.0.0.1:4331')
    expect(onOpenPreview).toHaveBeenCalledTimes(1)
    expect((onOpenPreview.mock.calls[0][0] as CustomEvent).detail).toEqual({
      workspaceId: 'ws-onda4',
      url: 'http://127.0.0.1:4331'
    })
    window.removeEventListener('oxe:open-web-preview', onOpenPreview)
  })
})

describe('Onda 4 · 2. Browser Console 1-click "Ask agent" bridge', () => {
  it('formats console errors and sends them to OxeChat via open-thread-draft on click', async () => {
    let listener: ((event: BrowserPreviewEvent) => void) | null = null
    Object.assign(window, {
      oxe: {
        browserPreview: {
          onEvent: (cb: (event: BrowserPreviewEvent) => void) => {
            listener = cb
            return () => { listener = null }
          },
          revokeGrant: vi.fn(async () => undefined)
        }
      }
    })

    const thread = {
      id: 'thread-onda4',
      workspaceId: 'ws-onda4',
      projectId: 'proj-onda4',
      rootPath: 'C:/repo/onda4',
      title: 'Debug UI',
      provider: 'claude' as const,
      status: 'idle' as const,
      archived: false,
      pinned: false,
      createdAt: 1,
      updatedAt: 10
    }
    const selectMock = vi.fn(async () => undefined)
    useThreadStore.setState({
      threads: [thread],
      selectedId: 'thread-onda4',
      drafts: {},
      listLoaded: true,
      select: selectMock
    })

    const onOpenDraft = vi.fn()
    window.addEventListener('oxe:open-thread-draft', onOpenDraft)

    render(
      <AgentBrowserChrome
        ownerKey="ws-onda4"
        tabId="tab-1"
        agentName="Claude"
        previewUrl="http://localhost:5173/checkout"
      />
    )

    act(() => {
      listener?.({
        ownerKey: 'ws-onda4',
        tabId: 'tab-1',
        type: 'console',
        row: { level: 'info', message: 'App mounted', source: 'main.tsx', line: 12 }
      })
      listener?.({
        ownerKey: 'ws-onda4',
        tabId: 'tab-1',
        type: 'page-error',
        row: { level: 'error', message: 'TypeError: Cannot read properties of undefined', source: 'Cart.tsx', line: 48 }
      })
    })

    // Open Console drawer
    await userEvent.click(screen.getByRole('button', { name: /Console/i }))

    const askButtons = document.querySelectorAll<HTMLButtonElement>('[data-ui="console-ask-agent"]')
    expect(askButtons).toHaveLength(1)

    await userEvent.click(askButtons[0])

    await waitFor(() => expect(onOpenDraft).toHaveBeenCalledTimes(1))
    const draft = useThreadStore.getState().drafts['thread-onda4']
    expect(draft).toContain('TypeError: Cannot read properties of undefined')
    expect(draft).toContain('Cart.tsx:48')
    expect(draft).toContain('http://localhost:5173/checkout')

    expect(formatConsoleErrorForAgent(
      { level: 'error', message: 'Boom', source: 'app.ts', line: 9 },
      'http://localhost:3000'
    )).toContain('Source: app.ts:9')

    window.removeEventListener('oxe:open-thread-draft', onOpenDraft)
  })
})

describe('Onda 4 · 3. EditorPane quick file tree filter', () => {
  const sampleTree: FileTreeNode[] = [
    {
      name: 'src',
      relativePath: 'src',
      type: 'directory',
      children: [
        { name: 'App.tsx', relativePath: 'src/App.tsx', type: 'file', size: 100 },
        { name: 'localPortDetector.ts', relativePath: 'src/localPortDetector.ts', type: 'file', size: 50 }
      ]
    },
    { name: 'package.json', relativePath: 'package.json', type: 'file', size: 42 }
  ]

  it('recursively filters tree nodes case-insensitively', () => {
    const filtered = filterFileTree(sampleTree, 'PORTDETECTOR')
    expect(filtered).toHaveLength(1)
    expect(filtered[0].name).toBe('src')
    expect(filtered[0].children?.map(n => n.name)).toEqual(['localPortDetector.ts'])
  })

  it('filters visible items in EditorPane and restores all items when cleared', async () => {
    Object.assign(window, {
      oxe: {
        fs: {
          listTree: vi.fn(async () => sampleTree),
          readFile: vi.fn(async () => ({ relativePath: 'package.json', content: '{}', size: 2, mtimeMs: 1 })),
          watchFile: vi.fn(async () => ({ watchId: 'w1' })),
          unwatchFile: vi.fn(async () => undefined),
          onFileChanged: vi.fn(() => () => undefined)
        }
      }
    })

    render(<EditorPane workspaceId="ws-onda4" rootPath="C:/repo/onda4" />)

    expect(await screen.findByRole('treeitem', { name: 'package.json' })).toBeInTheDocument()
    const filterInput = document.querySelector<HTMLInputElement>('[data-ui="editor-tree-filter"]')
    expect(filterInput).not.toBeNull()

    await userEvent.type(filterInput!, 'pack')
    expect(screen.getByRole('treeitem', { name: 'package.json' })).toBeInTheDocument()
    expect(screen.queryByRole('treeitem', { name: 'src' })).toBeNull()

    // Clear button appears when non-empty and restores full tree
    const clearBtn = screen.getByRole('button', { name: /Clear file filter/i })
    await userEvent.click(clearBtn)
    expect(filterInput!.value).toBe('')
    expect(screen.getByRole('treeitem', { name: 'src' })).toBeInTheDocument()
  })
})

describe('Onda 4 · 4. ThreadSearchBar transcript search & navigation', () => {
  const sampleEvents: ThreadEvent[] = [
    { type: 'message', id: 'ev-1', role: 'user', text: 'Check the OAuth token refresh flow' },
    { type: 'tool', id: 'ev-2', name: 'Read', state: 'completed', detail: 'auth/tokenService.ts' },
    { type: 'message', id: 'ev-3', role: 'assistant', text: 'The token expires after 60 minutes.' }
  ]

  it('matches messages and tool summaries, navigates Prev/Next, highlights active row, and closes on Esc', async () => {
    expect(searchThreadTranscript('token', { events: sampleEvents }).map(m => m.eventId)).toEqual(['ev-1', 'ev-2', 'ev-3'])

    const root = document.createElement('div')
    const scrollIntoView = vi.fn()
    for (const ev of sampleEvents) {
      const el = document.createElement('div')
      el.setAttribute('data-event-id', ev.id)
      el.textContent = ev.type === 'message' ? ev.text : `${ev.name} ${ev.detail}`
      el.scrollIntoView = scrollIntoView
      root.appendChild(el)
    }
    document.body.appendChild(root)

    const onClose = vi.fn()
    const scrollTo = vi.fn()
    render(
      <ThreadSearchBar
        events={sampleEvents}
        scrollRoot={{ current: root }}
        scrollTo={scrollTo}
        onClose={onClose}
      />
    )

    const bar = document.querySelector('[data-ui="thread-search-bar"]')
    expect(bar).not.toBeNull()
    const input = screen.getByRole('searchbox')

    fireEvent.change(input, { target: { value: 'token' } })
    expect(document.querySelector('[data-ui="thread-search-count"]')?.textContent).toBe('1 / 3')
    expect(root.querySelector('[data-event-id="ev-1"]')?.getAttribute('data-search-match')).toBe('active')
    expect(scrollIntoView).toHaveBeenCalled()

    // ArrowDown / Enter moves to match 2 / 3
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.querySelector('[data-ui="thread-search-count"]')?.textContent).toBe('2 / 3')
    expect(root.querySelector('[data-event-id="ev-2"]')?.getAttribute('data-search-match')).toBe('active')
    expect(root.querySelector('[data-event-id="ev-1"]')?.getAttribute('data-search-match')).toBeNull()

    // Shift+Enter moves back to 1 / 3
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(document.querySelector('[data-ui="thread-search-count"]')?.textContent).toBe('1 / 3')

    // Zero matches displays "0"
    fireEvent.change(input, { target: { value: 'does-not-exist' } })
    expect(document.querySelector('[data-ui="thread-search-count"]')?.textContent).toBe('0')

    // Escape closes the search bar
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    root.remove()
  })

  it('opens floating ThreadSearchBar via Ctrl+F inside ThreadView and closes on Escape', async () => {
    const snapshot: ThreadSnapshot = {
      thread: {
        id: 'thread-search-1',
        workspaceId: 'ws-onda4',
        projectId: 'proj-onda4',
        rootPath: 'C:/repo/onda4',
        title: 'Search test',
        provider: 'claude',
        status: 'idle',
        archived: false,
        pinned: false,
        createdAt: 1,
        updatedAt: 2
      },
      events: sampleEvents,
      pendingRequests: []
    }
    useThreadStore.setState({
      threads: [snapshot.thread],
      selectedId: snapshot.thread.id,
      snapshot,
      snapshotCache: { [snapshot.thread.id]: snapshot },
      listLoaded: true
    })

    render(<ThreadView workspace={makeWorkspace()} threadId={snapshot.thread.id} active />)

    const timelineRegion = screen.getByRole('region', { name: 'Conversation history' })
    fireEvent.keyDown(timelineRegion, { key: 'f', ctrlKey: true })

    const bar = await waitFor(() => {
      const found = document.querySelector('[data-ui="thread-search-bar"]')
      expect(found).not.toBeNull()
      return found!
    })
    const searchInput = bar.querySelector('input')!
    fireEvent.change(searchInput, { target: { value: 'token' } })
    expect(document.querySelector('[data-ui="thread-search-count"]')?.textContent).toBe('1 / 3')

    fireEvent.keyDown(searchInput, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-ui="thread-search-bar"]')).toBeNull())
  })
})

describe('Onda 4 · 5. SlashOverlay /bg confirmation micro-toast', () => {
  it('emits an info toast when executing /bg with a command', async () => {
    const onExecute = vi.fn(async () => undefined)
    const onClose = vi.fn()

    render(
      <SlashOverlay
        paneId="pane-dev"
        paneLabel="Dev Server"
        onClose={onClose}
        onExecute={onExecute}
      />
    )

    const input = screen.getByPlaceholderText('Type a command…')
    fireEvent.change(input, { target: { value: '/bg npm run build' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onExecute).toHaveBeenCalledTimes(1))
    expect(onExecute.mock.calls[0][0].id).toBe('bg')
    expect(onExecute.mock.calls[0][1]).toBe('npm run build')

    const toasts = useToasts.getState().items
    expect(toasts).toHaveLength(1)
    expect(toasts[0].intent).toBe('info')
    expect(toasts[0].title).toContain('npm run build')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
