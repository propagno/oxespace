import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import { App } from '../../src/App'
import { ThreadGrid } from '../../src/components/Threads/ThreadGrid'
import { useEditorStore } from '../../src/store/editor.store'
import { usePaneLayoutStore } from '../../src/store/pane-layout.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'

// OXE-547: switching from OxeCode to OxeChat took 110–253 ms on Windows with the heavy profile (probe v6). OxeChat's host
// stayed mounted but hidden with display:none, so each return rebuilt the conversation's style, layout and scroll
// position, its resize observers saw 0 then the real width and re-rendered it, and every App render re-rendered it too.

const mounts = vi.hoisted(() => ({ grid: 0 }))
vi.mock('../../src/components/Navigation/ModeViews', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/components/Navigation/ModeViews')>()
  const { useEffect } = await import('react')
  const ready = { load: () => Promise.resolve([]), get: () => [] }
  const Grid = (): ReactElement => {
    useEffect(() => { mounts.grid++ }, [])
    return <div data-testid="conversation" />
  }
  return { ...actual, VIEW_CHUNKS: { ...actual.VIEW_CHUNKS, thread: ready }, NEW_CONVERSATION_CHUNK: ready, NewConversationScreen: () => <div data-testid="new-conversation" />, ThreadGrid: Object.assign(Grid, { retry: () => undefined }), ThreadSidebar: () => null }
})
vi.mock('../../src/components/Sidebar/Sidebar', () => ({ Sidebar: () => <aside data-testid="sidebar" /> }))
vi.mock('../../src/components/Workspace/WorkspaceSurface', () => ({ WorkspaceSurface: () => <div data-testid="surface" /> }))
vi.mock('../../src/components/Workspace/NewWorkspaceModal', () => ({ NewWorkspaceModal: () => null }))
vi.mock('../../src/components/Settings/SettingsModal', () => ({ SettingsContent: () => null }))
vi.mock('../../src/components/Agents/AgentConfigModal', () => ({ AgentConfigModal: () => null }))
vi.mock('../../src/components/Onboarding/NoWorkspaceStart', () => ({ NoWorkspaceStart: () => null }))

type ViewProps = { threadId?: string | null; onNewThread?: (draft?: string) => void; onAccounts?: () => void; onDelegations?: () => void; onActivate?: () => void }
const views = vi.hoisted(() => ({ renders: 0, last: null as null | ViewProps }))
vi.mock('../../src/components/Threads/ThreadView', () => ({
  ThreadView: (props: ViewProps) => { views.renders++; views.last = props; return <div data-testid="thread-view" /> }
}))

const modeButton = (mode: string): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(`button[data-app-mode="${mode}"]`)
  if (!button) throw new Error(`no ${mode} button`)
  return button
}
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const host = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('.thread-host[data-view="thread"]')
  if (!element) throw new Error('no OxeChat host')
  return element
}

/** The declarations of one rule of src/styles/layout.css, which the entry loads. */
function layoutRule(selector: string): Record<string, string> {
  const css = readFileSync(join(process.cwd(), 'src', 'styles', 'layout.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const start = css.indexOf(selector)
  if (start < 0) return {}
  const brace = css.indexOf('{', start)
  if (brace < 0) return {}
  const body = css.slice(brace + 1, css.indexOf('}', brace))
  return Object.fromEntries(body.split(';').map(line => line.split(':').map(part => part.trim())).filter(([name, value]) => name && value))
}

const snapshot = (id: string): ThreadSnapshot => ({ thread: { id, workspaceId: 'thread:p1', projectId: 'p1', rootPath: '/repo', provider: 'claude', title: id, pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1 }, events: [] }) as unknown as ThreadSnapshot

describe('OXE-547 · switching back to OxeChat', () => {
  beforeEach(() => {
    mounts.grid = 0
    views.renders = 0
    views.last = null
    window.oxe = {
      app: { version: '0.1.4' },
      workspace: { list: vi.fn().mockResolvedValue([createWorkspace()]), create: vi.fn(), onFileChanged: vi.fn(() => vi.fn()) },
      // The panes' activity feed App subscribes to on mount; nothing arrives here.
      terminal: {}
    } as never
    useWorkspaceStore.setState({ workspaces: [createWorkspace()], activeWorkspaceId: 'workspace-1', shellProfiles: [], isLoading: false, error: null })
    useEditorStore.setState({ files: {}, tabs: {}, activePath: {} })
    usePaneLayoutStore.setState({ trees: {} })
    useUIStore.setState({ activePaneId: 'pane-1', splitLayoutEnabled: true })
  })
  afterEach(async () => {
    cleanup()
    await Promise.all([
      import('../../src/components/Attention/NextAttentionHost'),
      import('../../src/app/UpdateChips')
    ]).catch(() => undefined)
  })

  test('the hidden OxeChat host keeps its layout instead of display none', async () => {
    render(<App />)
    await act(async () => { await wait(0) })
    await act(async () => { modeButton('thread').click() })
    await act(async () => { await wait(50) })
    expect(modeButton('thread')).toHaveAttribute('aria-selected', 'true')
    expect(host()).not.toHaveClass('thread-host-hidden')
    expect(host().style.display).toBe('flex')

    await act(async () => { modeButton('code').click() })
    await act(async () => { await wait(50) })
    expect(modeButton('code')).toHaveAttribute('aria-selected', 'true')
    // Hidden by the class, which keeps the conversation laid out, and never taken out of the layout with display:none.
    expect(host()).toHaveClass('thread-host-hidden')
    expect(host().style.display).toBe('flex')
    expect(host()).toHaveAttribute('aria-hidden', 'true')
    expect(document.querySelector('[data-testid="conversation"]'), 'the conversation stays mounted').not.toBeNull()

    await act(async () => { modeButton('thread').click() })
    await act(async () => { await wait(50) })
    expect(host()).not.toHaveClass('thread-host-hidden')
    expect(host()).toHaveAttribute('aria-hidden', 'false')
    expect(mounts.grid, 'the return shows the same conversation, not a new one').toBe(1)

    // What the class does: invisible, out of reach of the pointer and the flow, at the size it has on screen (the
    // surface less the docked 24 px status bar), its contents skipped but their layout kept.
    expect(layoutRule('.thread-host.thread-host-hidden')).toEqual({
      position: 'absolute',
      inset: '0 0 var(--bar-sm)',
      visibility: 'hidden',
      'pointer-events': 'none',
      'content-visibility': 'hidden',
      contain: 'layout paint style'
    })
  })

  test('initial catalog and selection mount only the resolved conversation', () => {
    const a = snapshot('conv-a')
    useThreadStore.setState({ selectedId: null, snapshot: null, secondaryId: null, threads: [], projects: [], loading: true, listLoaded: false, errors: {} })
    const view = render(<ThreadGrid />)
    expect(view.container.querySelector('[data-view-skeleton]')).toBeTruthy()
    expect(view.queryByTestId('thread-view')).toBeNull()
    act(() => useThreadStore.setState({ selectedId: a.thread.id, threads: [a.thread], loading: false, listLoaded: true }))
    expect(view.queryByTestId('thread-view')).toBeNull()
    act(() => useThreadStore.setState({ snapshot: a }))
    expect(view.getByTestId('thread-view')).toBeTruthy()
  })

  test('a parent re-render with new callbacks does not re-render the conversation', () => {
    const a = snapshot('conv-a')
    useThreadStore.setState({ selectedId: 'conv-a', snapshot: a, secondaryId: null, activeCell: 'primary', threads: [a.thread], snapshotCache: {}, snapshotCacheOrder: [], projects: [] } as never)
    const first = { onNewThread: vi.fn(), onAccounts: vi.fn(), onDelegations: vi.fn() }
    const { rerender } = render(<ThreadGrid {...first} />)
    expect(views.renders).toBe(1)
    const shown = views.last!

    const second = { onNewThread: vi.fn(), onAccounts: vi.fn(), onDelegations: vi.fn() }
    rerender(<ThreadGrid {...second} />)
    rerender(<ThreadGrid {...second} />)
    expect(views.renders, 'App re-rendering (a view switch) leaves the conversation as it is').toBe(1)

    // The callbacks the conversation holds call the latest ones App gave.
    shown.onNewThread?.('draft')
    shown.onAccounts?.()
    shown.onDelegations?.()
    expect(second.onNewThread).toHaveBeenCalledWith('draft')
    expect(second.onAccounts).toHaveBeenCalledTimes(1)
    expect(second.onDelegations).toHaveBeenCalledTimes(1)
    expect(first.onNewThread).not.toHaveBeenCalled()

    // What the conversation shows still re-renders it.
    const b = snapshot('conv-b')
    act(() => { useThreadStore.setState({ selectedId: 'conv-b', snapshot: b, threads: [a.thread, b.thread] } as never) })
    expect(views.last?.threadId).toBe('conv-b')

    // A callback App stops giving is gone for the conversation too.
    const before = views.renders
    rerender(<ThreadGrid onNewThread={second.onNewThread} />)
    expect(views.renders).toBe(before + 1)
    expect(views.last?.onAccounts).toBeUndefined()
    expect(views.last?.onDelegations).toBeUndefined()
    expect(views.last?.onNewThread).toBeTypeOf('function')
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
    panes: [{ id: 'pane-1', workspaceId: 'workspace-1', type: 'terminal', rowIndex: 0, columnIndex: 0, shellProfileId: null, status: 'idle' }]
  } as Workspace
}
