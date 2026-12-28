import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadApi, ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { NewConversationScreen } from '../../src/components/Threads/NewConversationScreen'
import { relativeToPlace } from '../../src/components/Threads/OutsideFileTab'
import { changeSummary, threadChanges, threadEventFileDeltas } from '../../src/components/Threads/threadChanges'
import { pendingChanges, ThreadDockChanges } from '../../src/components/Threads/ThreadDockChanges'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'

const PROJECT = {
  projectId: 'p1',
  displayName: 'demo-app',
  identityLabel: 'C:\\Users\\dudu-\\AppData\\Local\\Temp\\demo-app',
  hidden: false,
  contexts: [{ rootPath: 'C:\\Users\\dudu-\\AppData\\Local\\Temp\\demo-app', label: 'demo-app' }]
}

const originalOxe = window.oxe

beforeEach(async () => {
  localStorage.clear()
  await changeLanguage('en')
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  window.oxe = originalOxe
  localStorage.clear()
  await changeLanguage('en')
})

describe('Item 1 · relativeToPlace Windows normalization', () => {
  it('matches backslashes, file:// URIs, and \\\\?\\ prefixes case-insensitively on Windows roots', () => {
    const root = 'C:\\Users\\dudu-\\AppData\\Local\\Temp\\demo'
    expect(relativeToPlace(root, 'c:/users/dudu-/appdata/local/temp/demo/server.mjs')).toBe('server.mjs')
    expect(relativeToPlace(root, 'file:///C:/Users/dudu-/AppData/Local/Temp/demo/public/index.html')).toBe('public/index.html')
    expect(relativeToPlace(root, '\\\\?\\C:\\Users\\dudu-\\AppData\\Local\\Temp\\demo\\server.mjs')).toBe('server.mjs')
  })
})

describe('Item 2 · Unified Alterações source of truth (multi-turn deduplication + Working Set reconciliation)', () => {
  const ROOT = 'C:\\Users\\dudu-\\AppData\\Local\\Temp\\demo'

  it('deduplicates Windows absolute tool paths and relative turn-diff paths so 5 files count as 5, not 10', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Create app' },
      {
        type: 'tool', id: 'tool-1', name: 'Write', state: 'completed', detail: '',
        files: [
          { path: `${ROOT}\\package.json`, kind: 'add', source: 'tool-input', state: 'completed', additions: 12, deletions: 0 },
          { path: `${ROOT}\\public\\index.html`, kind: 'add', source: 'tool-input', state: 'completed', additions: 146, deletions: 0 },
          { path: `${ROOT}\\public\\app.js`, kind: 'add', source: 'tool-input', state: 'completed', additions: 150, deletions: 0 },
          { path: `${ROOT}\\server.mjs`, kind: 'add', source: 'tool-input', state: 'completed', additions: 200, deletions: 0 },
          { path: `${ROOT}\\tests\\tasks.test.mjs`, kind: 'add', source: 'tool-input', state: 'completed', additions: 77, deletions: 0 }
        ]
      },
      {
        type: 'turn-diff', id: 'verified-diff:u1',
        files: [
          { path: 'package.json', kind: 'add', source: 'verified-diff', state: 'completed', additions: 12, deletions: 0 },
          { path: 'public/index.html', kind: 'add', source: 'verified-diff', state: 'completed', additions: 146, deletions: 0 },
          { path: 'public/app.js', kind: 'add', source: 'verified-diff', state: 'completed', additions: 150, deletions: 0 },
          { path: 'server.mjs', kind: 'add', source: 'verified-diff', state: 'completed', additions: 200, deletions: 0 },
          { path: 'tests/tasks.test.mjs', kind: 'add', source: 'verified-diff', state: 'completed', additions: 77, deletions: 0 }
        ]
      },
      { type: 'completed', status: 'completed' },
      { type: 'message', id: 'u2', role: 'user', text: 'Add priority filter' },
      {
        type: 'turn-diff', id: 'verified-diff:u2',
        files: [
          { path: 'server.mjs', kind: 'update', source: 'verified-diff', state: 'completed', additions: 20, deletions: 0 },
          { path: 'tests/tasks.test.mjs', kind: 'update', source: 'verified-diff', state: 'completed', additions: 14, deletions: 0 }
        ]
      },
      { type: 'completed', status: 'completed' }
    ]

    expect(changeSummary(threadChanges(events), [ROOT]).files).toBe(5)

    const eventDeltas = threadEventFileDeltas(events, [ROOT])
    expect(eventDeltas.get('server.mjs')).toMatchObject({ additions: 220, deletions: 0, turns: 2 })
    expect(eventDeltas.get('tests/tasks.test.mjs')).toMatchObject({ additions: 91, deletions: 0, turns: 2 })

    // Case A: Turn 2 checkpoint has not finalized yet (t2 returns []), while t1 marks the 2 re-edited files as 'modified'.
    const whileSettling = pendingChanges([
      {
        turnId: 'u1',
        files: [
          { path: 'package.json', state: 'pending', additions: 12, deletions: 0 },
          { path: 'public/index.html', state: 'pending', additions: 146, deletions: 0 },
          { path: 'public/app.js', state: 'pending', additions: 150, deletions: 0 },
          { path: 'server.mjs', state: 'modified' },
          { path: 'tests/tasks.test.mjs', state: 'modified' }
        ]
      },
      { turnId: 'u2', files: [] }
    ], new Set(), { eventDeltas, roots: [ROOT] })
    expect(whileSettling).toHaveLength(5)
    expect(whileSettling.reduce((sum, item) => sum + (item.additions ?? 0), 0)).toBe(619)

    // Case B: Turn 2 checkpoint finalized with only Turn 2's partial delta (+20 and +14).
    const afterFinalize = pendingChanges([
      {
        turnId: 'u1',
        files: [
          { path: 'package.json', state: 'pending', additions: 12, deletions: 0 },
          { path: 'public/index.html', state: 'pending', additions: 146, deletions: 0 },
          { path: 'public/app.js', state: 'pending', additions: 150, deletions: 0 },
          { path: 'server.mjs', state: 'modified' },
          { path: 'tests/tasks.test.mjs', state: 'modified' }
        ]
      },
      {
        turnId: 'u2',
        files: [
          { path: 'server.mjs', state: 'pending', additions: 20, deletions: 0 },
          { path: 'tests/tasks.test.mjs', state: 'pending', additions: 14, deletions: 0 }
        ]
      }
    ], new Set(), { eventDeltas, roots: [ROOT] })
    expect(afterFinalize).toHaveLength(5)
    expect(afterFinalize.reduce((sum, item) => sum + (item.additions ?? 0), 0)).toBe(619)
  })

  it('reconciles ThreadDockChanges totals with git.getDiffSummary across turns', async () => {
    const snapshot = {
      thread: { id: 'th-multi', workspaceId: 'thread:p1', rootPath: ROOT, updatedAt: 2 },
      events: [],
      turns: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'completed' }]
    } as unknown as ThreadSnapshot

    const turnFiles = vi.fn(async (_id: string, turnId: string) =>
      turnId === 't1'
        ? [
          { path: 'a.mjs', state: 'pending', additions: 308, deletions: 0 },
          { path: 'server.mjs', state: 'modified' }
        ]
        : [
          { path: 'server.mjs', state: 'pending', additions: 34, deletions: 0 }
        ]
    )
    const getDiffSummary = vi.fn(async () => ({
      files: [
        { path: 'a.mjs', additions: 308, deletions: 0 },
        { path: 'server.mjs', additions: 311, deletions: 0 }
      ],
      additions: 619,
      deletions: 0
    }))
    window.oxe = { ...originalOxe, thread: { ...originalOxe?.thread, turnFiles }, git: { getDiffSummary } } as unknown as typeof window.oxe

    render(<ThreadDockChanges snapshot={snapshot} running={false} onViewChanges={() => {}} />)
    const toggle = await screen.findByRole('button', { name: /2 files changed/ })
    expect(getDiffSummary).not.toHaveBeenCalled()
    expect(toggle).toHaveTextContent('+342')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveTextContent('+619'))
    expect(getDiffSummary).toHaveBeenCalledTimes(1)
  })
})

describe('Item 4 · Resume modal shows loading state and explicit empty state (never blank)', () => {
  it('shows LoadingState while loading and EmptyState when zero sessions exist', async () => {
    let resolveSessions!: (value: unknown[]) => void
    const listSessions = vi.fn(() => new Promise<unknown[]>(resolve => { resolveSessions = resolve }))
    const api = {
      create: vi.fn(),
      send: vi.fn(),
      read: vi.fn(),
      newConversationAccess: vi.fn(async () => 'full-access'),
      onChanged: vi.fn(() => () => {})
    }
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        thread: api as unknown as ThreadApi,
        delegation: { status: vi.fn(async () => ({ tasks: [], nextCursor: null })) },
        session: { list: listSessions }
      }
    })
    useThreadStore.setState({
      threads: [],
      projects: [PROJECT],
      unavailableProjects: [],
      loading: false,
      listLoaded: true,
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      drafts: {}
    } as never)

    render(<NewConversationScreen projectId="p1" />)
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-ui="new-conversation-resume"]')!)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('[data-ui="resume-loading"]')).not.toBeNull()

    resolveSessions([])
    await waitFor(() => expect(dialog.querySelector('[data-ui="resume-empty"]')).not.toBeNull())
    expect(dialog).toHaveTextContent('No previous sessions found')
  })
})

describe('Item 11 · NewConversationScreen provider models + interactive permissions picker', () => {
  it('loads provider models before any prior conversation and applies chosen access on create', async () => {
    const created = {
      thread: {
        id: 't-first', workspaceId: 'thread:p1', projectId: 'p1', rootPath: PROJECT.contexts[0].rootPath,
        provider: 'claude', title: '', pinned: false, status: 'idle', nativeSessionId: null,
        createdAt: 1, updatedAt: 1, access: 'read-only', configurationRevision: 0
      },
      events: []
    }
    const api = {
      create: vi.fn(async () => created),
      configure: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ ...created, thread: { ...created.thread, ...patch, configurationRevision: 1 } })),
      send: vi.fn(async () => undefined),
      models: vi.fn(),
      providerModels: vi.fn(async () => ({
        defaultModel: 'claude-sonnet-4-5',
        models: [
          { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', description: '', efforts: ['low', 'high'], defaultEffort: 'low' },
          { id: 'claude-opus-4-1', label: 'Opus 4.1', description: '', efforts: ['medium', 'high'], defaultEffort: 'high' }
        ]
      })),
      newConversationAccess: vi.fn(async () => 'full-access'),
      onChanged: vi.fn(() => () => {})
    }
    const readiness = vi.fn(async () => ['claude', 'codex', 'antigravity'].map(provider => ({ provider, command: provider, status: 'ready' })))
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { thread: api as unknown as ThreadApi, agent: { getReadiness: readiness, discover: readiness } }
    })
    useThreadStore.setState({
      threads: [],
      projects: [PROJECT],
      unavailableProjects: [],
      loading: false,
      listLoaded: true,
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      drafts: {}
    } as never)

    render(<NewConversationScreen projectId="p1" />)
    const user = userEvent.setup()

    // 1. Model picker loads directly from providerModels even with 0 prior conversations.
    const modelTrigger = document.querySelector<HTMLElement>('[data-ui="new-conversation-model"]')!
    await user.click(modelTrigger)
    const modelGroup = await screen.findByRole('group', { name: 'Model' })
    await user.click(await within(modelGroup).findByRole('button', { name: 'Opus 4.1' }))
    expect(api.providerModels).toHaveBeenCalledWith('claude', PROJECT.contexts[0].rootPath)

    // 2. Access picker is interactive and switches to Read only before the 1st turn.
    const accessTrigger = document.querySelector<HTMLButtonElement>('[data-access]')!
    await waitFor(() => expect(accessTrigger).toHaveAttribute('data-access', 'full-access'))
    await user.click(accessTrigger)
    await user.click(await screen.findByRole('menuitemradio', { name: 'Read only' }))
    expect(accessTrigger).toHaveAttribute('data-access', 'read-only')

    // 3. Sending creates the conversation with chosen access and applies chosen model.
    const box = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(box, { target: { value: 'Audit the repo' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    await waitFor(() => expect(api.send).toHaveBeenCalledWith('t-first', 'Audit the repo'))
    expect(api.create).toHaveBeenCalledWith({
      projectId: 'p1',
      rootPath: PROJECT.contexts[0].rootPath,
      provider: 'claude',
      access: 'read-only'
    })
    expect(api.configure).toHaveBeenCalledWith('t-first', { model: 'claude-opus-4-1', reasoningEffort: 'high' }, 0)
  })
})

describe('Item 14 · Worktree copy does not contradict optional worktree default', () => {
  it('en and pt-BR welcomeBody describe worktree as optional instead of mandatory', () => {
    const en = JSON.parse(readFileSync(join(process.cwd(), 'shared/locales/en/thread.json'), 'utf8')) as { view: { welcomeBody: string } }
    const pt = JSON.parse(readFileSync(join(process.cwd(), 'shared/locales/pt-BR/thread.json'), 'utf8')) as { view: { welcomeBody: string } }
    expect(en.view.welcomeBody).not.toMatch(/gets its own branch and worktree/i)
    expect(pt.view.welcomeBody).not.toMatch(/ganha sua própria branch e worktree/i)
  })
})
