import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadApi, ThreadProjectSummary } from '../../shared/types/thread'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { ThreadSidebarRow } from '../../src/components/Threads/ThreadSidebarRow'
import { ROW_VARIANT_HEIGHT } from '../../src/components/Threads/threadRowVariant'
import { resetSectionsForTests } from '../../src/components/Threads/sections/sectionsApi'
import { useNavigationPrefs } from '../../src/store/navigation-prefs.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-552 · the calm OxeChat list (CR-S1, approved by the product owner on 29/11). A conversation row has a variant with a
 * fixed height: calm (finished, idle, stopped: one line, provider icon, title, age),
 * signal (needs you, failed: one StatusSignal glyph on the right and the state on line 2), child (one
 * line). Stopped, unconfirmed and read-only stay in the tooltip and the accessible description. The state selector is a
 * quiet segmented control.
 */
const ROOT = process.cwd()
const css = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SIDEBAR_CSS = css('src/components/Threads/ThreadSidebar.module.css')
const UI_SIDEBAR_CSS = css('src/ui/Sidebar.module.css')
const SIGNAL_CSS = css('src/ui/StatusSignal.module.css')
const rule = (source: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[}\\r\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(source)?.[1]?.trim() ?? ''
}

const NOW = Date.now()
const thread = (overrides: Partial<ConversationThread> = {}): ConversationThread => ({
  id: 't-1', workspaceId: 'thread:p1', projectId: 'p1', rootPath: '/repos/p1', provider: 'claude', title: 'Harden the session cookie', pinned: false,
  status: 'idle', lastTurnStatus: 'completed', nativeSessionId: null, createdAt: NOW - 7_200_000, updatedAt: NOW - 3_600_000, ...overrides
}) as ConversationThread
const WORKTREE = { path: '/repos/p1-wt', branch: 'fix/session-cookie', projectRoot: '/repos/p1', baseSha: '0'.repeat(40), createdAt: 1 }

function renderRow(overrides: Partial<ConversationThread> = {}, options: { child?: boolean; changes?: { additions: number; deletions: number }; time?: string } = {}) {
  render(<ThreadSidebarRow thread={thread(overrides)} child={options.child} changes={options.changes} selected={false} unread={false} time={options.time ?? '1h'}
    onSelect={vi.fn()} onMenu={vi.fn()} onOpenRequest={vi.fn()} />)
  const wrap = document.querySelector<HTMLElement>('[data-thread-row]')!
  return { wrap, row: wrap.querySelector<HTMLElement>('[data-ui="sidebar-row"]')! }
}

afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-552 · calm conversation rows', () => {
  it('a calm conversation is one line with the provider, the title and the age', () => {
    for (const overrides of [{}, { lastTurnStatus: undefined }, { status: 'interrupted', lastTurnStatus: 'interrupted' }] as Array<Partial<ConversationThread>>) {
      cleanup()
      const { row } = renderRow(overrides)
      expect(row).toHaveAttribute('data-variant', 'calm')
      expect(row).toHaveAttribute('data-lines', '1')
      // Lead: the provider's icon; then the title; on the right, the age and nothing else.
      expect(row.firstElementChild?.querySelector('.agent-provider-icon[data-provider="claude"]')).not.toBeNull()
      expect(row.querySelector('[data-ui="row-title"]')).toHaveTextContent('Harden the session cookie')
      expect(row).toHaveTextContent('1h')
      expect(row.querySelector('[data-ui="row-meta"]')).toBeNull()
      expect(row.querySelector('[data-ui="status-signal"], .thread-session-indicator, svg.lucide-square, svg.lucide-check')).toBeNull()
      // The visible row says only the title and the age.
      expect(row.textContent).toBe('Harden the session cookie1h')
    }
  })

  it('working rows keep the glyph and accessible state on a single line', () => {
    const cases = [
      { overrides: { status: 'approval', lastTurnStatus: undefined }, state: 'needs-you', word: 'Needs you', colour: /color:\s*var\(--attn\)/ },
      { overrides: { status: 'failed', lastTurnStatus: 'failed', lastFailureCode: 'authentication' }, state: 'failed', word: 'Failed', colour: /color:\s*var\(--intent-danger-solid\)/ },
      { overrides: { status: 'running', lastTurnStatus: undefined }, state: 'working', word: 'Working', colour: /color:\s*var\(--accent\)/ }
    ] as const
    for (const item of cases) {
      cleanup()
      const { row } = renderRow(item.overrides as Partial<ConversationThread>)
      expect(row, item.state).toHaveAttribute('data-variant', item.state === 'working' ? 'calm' : 'signal')
      expect(row, item.state).toHaveAttribute('data-lines', item.state === 'working' ? '1' : '2')
      const glyphs = row.querySelectorAll('[data-ui="status-signal"]')
      expect(glyphs, item.state).toHaveLength(1)
      expect(glyphs[0], item.state).toHaveAttribute('data-state', item.state)
      // The glyph sits in the age's place, on the title line, not in the lead.
      expect(row.firstElementChild?.contains(glyphs[0]), item.state).toBe(false)
      expect(glyphs[0].closest('[data-ui="row-meta"]'), item.state).toBeNull()
      if (item.state === 'working') {
        expect(row.querySelector('[data-ui="row-meta"]')).toBeNull()
        expect(row).toHaveAccessibleDescription(/Working/)
      } else expect(row.querySelector('[data-ui="row-meta"]'), item.state).toHaveTextContent(item.word)
      // Its colour is the state's token (StatusSignal shapes, the same everywhere).
      expect(rule(SIGNAL_CSS, `.${item.state}`), item.state).toMatch(item.colour)
      // A failure says its title on line 2, after the state word.
      if (item.state === 'failed') expect(row.querySelector('[data-ui="row-meta"]')).toHaveTextContent('Failed · Sign-in required')
    }
    // The words that ask for something take the intent text colours; working stays quiet (its glyph carries it).
    expect(rule(SIDEBAR_CSS, ".state[data-status='attention']")).toContain('var(--attn-fg)')
    expect(rule(SIDEBAR_CSS, ".state[data-status='failed']")).toContain('var(--intent-danger-fg)')
    expect(SIDEBAR_CSS).not.toMatch(/\.state\[data-status='running'\]/)

    // The branch stays available on hover and to screen readers without adding a line.
    cleanup()
    const { row } = renderRow({ ownedWorktree: WORKTREE } as Partial<ConversationThread>, { changes: { additions: 12, deletions: 3 } })
    expect(row).toHaveAttribute('data-variant', 'calm')
    expect(row.querySelector('[data-ui="row-meta"]')).toBeNull()
    expect(row).toHaveAccessibleDescription(/fix\/session-cookie/)
    expect(row.closest('[data-thread-row]')?.getAttribute('title')).toContain(WORKTREE.branch)
    expect(row).toHaveAccessibleDescription(/\+12 −3/)
    expect(row.querySelector('[data-ui="status-signal"]')).toBeNull()
    expect(SIDEBAR_CSS).not.toMatch(/\.added|\.deleted/)
    // Only the branch name is code: the wrapper of a parent and its children (.branch) never sets the mono face on titles.
    expect(rule(SIDEBAR_CSS, '.branchName')).toMatch(/font-family:\s*var\(--font-mono\)/)
    expect(SIDEBAR_CSS).not.toMatch(/(^|[}\s])\.branch\s*\{[^}]*font-family/)
  })

  it('keeps the working tooltip free of line counts and preserves the accessible summary', () => {
    const { wrap, row } = renderRow({ status: 'running' }, { changes: { additions: 100, deletions: 100 }, time: '15 min' })
    expect(wrap.title).toContain('Working')
    expect(wrap.title).toContain('15 min')
    expect(wrap.title).not.toContain('100')
    expect(row).toHaveAccessibleDescription(/\+100 −100/)
  })

  it('interrupted, unconfirmed and read-only stay in the tooltip and the accessible description', async () => {
    const { wrap, row } = renderRow({ status: 'interrupted', lastTurnStatus: 'interrupted', access: 'read-only',
      providerObservation: { state: 'unknown', observedAt: NOW, source: 'unavailable', detail: 'restart' } } as Partial<ConversationThread>, { time: '38d' })
    expect(row.querySelector('[data-ui="row-meta"]')).toBeNull()
    for (const word of ['Interrupted', 'Unconfirmed', 'Read-only', '38d']) {
      expect(wrap.getAttribute('title'), word).toContain(word)
      expect(row, word).toHaveAccessibleDescription(new RegExp(word))
    }
    // Not part of the row's name: the name is still the title and the age.
    expect(row).toHaveAccessibleName(/^Harden the session cookie/)
    expect(row).not.toHaveAccessibleName(/Read-only/)

    cleanup()
    await changeLanguage('pt-BR')
    const pt = renderRow({ status: 'interrupted', lastTurnStatus: 'interrupted', access: 'read-only' } as Partial<ConversationThread>)
    expect(pt.row).toHaveAccessibleDescription(/Interrompido · Somente leitura/)
    expect(pt.wrap.getAttribute('title')).toContain('Somente leitura')
  })

  it('every row variant has a fixed token height', () => {
    expect(ROW_VARIANT_HEIGHT).toEqual({ calm: '--row-1', child: '--row-1', signal: '--row-2', resume: '--row-2' })
    expect(rule(SIDEBAR_CSS, ".item[data-variant='calm'], .item[data-variant='child']")).toMatch(/^height:\s*var\(--row-1\);?$/)
    expect(rule(UI_SIDEBAR_CSS, '.twoLine')).toMatch(/(?:^|;)\s*height:\s*var\(--row-2\)/)
    const rendered: Array<[Partial<ConversationThread>, { child?: boolean }, string]> = [
      [{}, {}, 'calm'], [{ parentThreadId: 'p' } as Partial<ConversationThread>, { child: true }, 'child'],
      [{ ownedWorktree: WORKTREE } as Partial<ConversationThread>, {}, 'calm'], [{ status: 'running', lastTurnStatus: undefined }, {}, 'calm'],
      [{ parentThreadId: 'p', status: 'approval' } as Partial<ConversationThread>, { child: true }, 'child']
    ]
    for (const [overrides, options, variant] of rendered) {
      cleanup()
      const { row } = renderRow(overrides, options)
      expect(row, variant).toHaveAttribute('data-variant', variant)
      // The line count is the variant's, whatever else the conversation carries.
      expect(row, variant).toHaveAttribute('data-lines', ROW_VARIANT_HEIGHT[variant as keyof typeof ROW_VARIANT_HEIGHT] === '--row-1' ? '1' : '2')
    }
  })
})

const project = (projectId: string, displayName: string): ThreadProjectSummary => ({ projectId, displayName, identityLabel: `/repos/${projectId}`, hidden: false, contexts: [{ rootPath: `/repos/${projectId}`, label: displayName }] })
function mountSidebar(threads: ConversationThread[]) {
  const api = {
    list: vi.fn(async () => threads), projects: vi.fn(async () => ({ projects: [project('p1', 'Atlas')], unavailable: [] })),
    read: vi.fn(async (id: string) => ({ thread: threads.find(item => item.id === id)!, events: [] })), command: vi.fn(async () => undefined), onChanged: vi.fn(() => () => {}),
    sections: vi.fn(async () => ({ sections: [], assignments: {} })), saveSections: vi.fn(async (_w: string, state: unknown) => ({ ok: true, state })),
    pendingRequestsAll: vi.fn(async () => []), respondPending: vi.fn(async () => ({ ok: true })), sessions: vi.fn(async () => []), onPlacesChanged: vi.fn(() => () => {})
  }
  Object.defineProperty(window, 'oxe', { configurable: true, value: { app: { platform: 'win32' }, thread: api as unknown as ThreadApi } })
  useThreadStore.setState({ threads, projects: [project('p1', 'Atlas')], unavailableProjects: [], loading: false, listLoaded: true, selectedId: null, secondaryId: null,
    snapshot: null, snapshotCache: {}, snapshotCacheOrder: [], errors: {}, hiddenProjects: [], expanded: {}, unreadIds: [] } as never)
  useUIStore.setState({ collapsedSidebars: { ...useUIStore.getState().collapsedSidebars, thread: false } })
  return render(<ThreadSidebar onCreate={vi.fn()} />)
}

describe('OXE-552 · the list around the rows', () => {
  beforeEach(() => {
    localStorage.clear()
    resetSectionsForTests()
    useNavigationPrefs.setState({ width: 280, expanded: {}, stateFilter: { code: 'all', thread: 'all' } })
  })

  it('only warns about missing folders while their projects are visible', async () => {
    mountSidebar([thread({ id: 'a', title: 'Alpha' })])
    await screen.findByText('Alpha')
    vi.mocked(window.oxe.thread!.projects).mockResolvedValue({
      projects: [project('p1', 'Atlas'), { ...project('p2', 'Hidden'), hidden: true }], unavailable: ['p2']
    })
    await act(async () => { await useThreadStore.getState().loadProjects() })
    expect(screen.queryByText(/Some project directories/)).toBeNull()
    expect(useThreadStore.getState().unavailableProjects).toEqual(['p2'])
    act(() => useThreadStore.setState({ hiddenProjects: [] }))
    expect(screen.getByText(/Some project directories/)).toBeVisible()
    act(() => useThreadStore.setState({ hiddenProjects: ['p2'] }))
    expect(screen.queryByText(/Some project directories/)).toBeNull()
  })

  it.each(['en', 'pt-BR'] as const)('dismisses only the current missing folders until recovery (%s)', async lang => {
    await changeLanguage(lang)
    const pt = lang === 'pt-BR'
    mountSidebar([thread({ id: 'a', title: 'Alpha' })])
    await screen.findByText('Alpha')
    const projects = vi.mocked(window.oxe.thread!.projects)
    const refresh = async (unavailable: string[]) => {
      projects.mockResolvedValue({ projects: [project('p1', 'Atlas')], unavailable })
      await act(async () => { await useThreadStore.getState().loadProjects() })
    }
    await refresh(['p1'])
    const warning = pt ? /Algumas pastas de projeto/ : /Some project directories/
    const close = () => {
      const alert = screen.getByText(warning).closest<HTMLElement>('[role="alert"]')!
      fireEvent.click(within(alert).getByRole('button', { name: pt ? 'Fechar' : 'Close' }))
      expect(screen.getByLabelText(pt ? 'Filtrar conversas' : 'Filter conversations')).toHaveFocus()
    }
    close()
    expect(screen.queryByText(warning)).toBeNull()
    expect(useThreadStore.getState().unavailableProjects).toEqual(['p1'])
    expect(screen.getByText(pt ? /Pasta não encontrada/ : /Directory missing/)).toBeVisible()
    await refresh(['p1'])
    expect(screen.queryByText(warning)).toBeNull()
    await refresh(['p1', 'p2'])
    close()
    await refresh([])
    await refresh(['p1', 'p2'])
    projects.mockResolvedValue({ projects: [project('p1', 'Atlas')], unavailable: [] })
    fireEvent.click(screen.getByRole('button', { name: pt ? 'Tentar de novo' : 'Try again' }))
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull())
    expect(useThreadStore.getState().unavailableProjects).toEqual([])
  })

  it('the state selector is a quiet segmented control and only a waiting count is coloured', async () => {
    mountSidebar([thread({ id: 'a', title: 'Alpha', status: 'approval' }), thread({ id: 'b', title: 'Beta', status: 'running' }), thread({ id: 'c', title: 'Gamma' })])
    const toggle = screen.getByRole('button', { name: 'Filter by state' })
    expect(toggle).toHaveAttribute('data-waiting', 'true')
    expect(toggle).toHaveAttribute('aria-description', 'All 3, Needs you 1, Working 1')
    fireEvent.click(toggle)
    const states = await screen.findByRole('radiogroup', { name: 'Show' })
    const count = (name: RegExp) => within(states).getByRole('radio', { name }).querySelector('.sidebar-state-count')!
    expect(count(/^Needs you/)).toHaveTextContent('1')
    expect(count(/^Needs you/)).toHaveAttribute('data-attention', 'true')
    expect(count(/^Working/)).not.toHaveAttribute('data-attention')
    expect(count(/^All/)).not.toHaveAttribute('data-attention')
    // No box: no border, no sunken background; the chosen option is the list's selected fill, focus keeps its ring.
    const quiet = rule(SIDEBAR_CSS, '.stateFilter')
    expect(quiet).toMatch(/border:\s*0/)
    expect(quiet).toMatch(/background:\s*transparent/)
    expect(rule(SIDEBAR_CSS, ".stateFilter [role=\"radio\"][aria-checked='true']")).toMatch(/background:\s*var\(--fill-selected\)/)
    expect(rule(SIDEBAR_CSS, ".stateFilter [role=\"radio\"][aria-checked='true']:not(:focus-visible)")).toMatch(/outline-color:\s*transparent/)
    expect(rule(SIDEBAR_CSS, ".stateCount[data-attention='true']")).toMatch(/color:\s*var\(--attn-fg\)/)

    // Nothing waiting: no count takes colour.
    cleanup()
    mountSidebar([thread({ id: 'c', title: 'Gamma' })])
    fireEvent.click(screen.getByRole('button', { name: /^(Filter by state|Filtrar por estado)$/ }))
    const calm = await screen.findByRole('radiogroup', { name: 'Show' })
    expect(calm.querySelectorAll('[data-attention]')).toHaveLength(0)
  })

  it('a project header folds with Left and opens with Right', async () => {
    mountSidebar([thread({ id: 'a', title: 'Alpha' })])
    await screen.findByText('Alpha')
    const header = document.querySelector<HTMLElement>('[data-ui="sidebar-group"][aria-expanded]')!
    expect(header).toHaveAttribute('aria-expanded', 'true')
    header.focus()
    fireEvent.keyDown(header, { key: 'ArrowLeft' })
    await waitFor(() => expect(document.querySelector('[data-ui="sidebar-group"][aria-expanded]')).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.queryByText('Alpha')).toBeNull()
    fireEvent.keyDown(document.querySelector<HTMLElement>('[data-ui="sidebar-group"][aria-expanded]')!, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument())
  })

  it('a narrow state selector shows short words and keeps the full one in the name, so no label is cut', async () => {
    await changeLanguage('pt-BR')
    mountSidebar([thread({ id: 'a', title: 'Alpha', status: 'approval' }), thread({ id: 'b', title: 'Beta', status: 'running' })])
    fireEvent.click(screen.getByRole('button', { name: /^(Filter by state|Filtrar por estado)$/ }))
    const states = await screen.findByRole('radiogroup', { name: 'Mostrar' })
    const expected: Array<[RegExp, string, string]> = [[/^Todos/, 'Todos', 'Todos'], [/^Precisa de você/, 'Precisa de você', 'Para você'], [/^Trabalhando/, 'Trabalhando', 'Em curso']]
    for (const [name, long, short] of expected) {
      const radio = within(states).getByRole('radio', { name })
      // The name is the glossary word and the count; the short word is decorative (aria-hidden).
      expect(radio).toHaveAccessibleName(new RegExp(`^${long} \\d+$`))
      const shortWord = radio.querySelector('[aria-hidden="true"]')
      expect(shortWord, long).toHaveTextContent(short)
      expect(shortWord?.parentElement?.firstElementChild, long).toHaveTextContent(long)
    }
    // The swap happens in a container query on the selector's own width; the long word is clipped, never removed.
    expect(SIDEBAR_CSS).toMatch(/\.stateFilter \{[^}]*container:\s*sidebar-state \/ inline-size/)
    const narrow = /@container sidebar-state \(max-width: [\d.]+rem\) \{([\s\S]*?)\n\}/.exec(SIDEBAR_CSS)?.[1] ?? ''
    expect(narrow).toMatch(/clip-path:\s*inset\(50%\)/)
    expect(narrow).not.toMatch(/display:\s*none/)
    expect(narrow).toMatch(/padding-inline:\s*var\(--space-1\)/)
    // English already fits: its short words are its words.
    await changeLanguage('en')
    expect(within(await screen.findByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: /^Needs you/ }).querySelector('[aria-hidden="true"]')).toHaveTextContent('Needs you')
  })

  it('the sidebar splitter shows a token focus ring on keyboard focus', async () => {
    mountSidebar([thread({ id: 'a', title: 'Alpha' })])
    const splitter = await screen.findByRole('separator', { name: 'Chat sidebar width' })
    expect(splitter).toHaveAttribute('tabindex', '0')
    const ring = rule(css('src/ui/Splitter.module.css'), '.splitter.edge:focus-visible')
    expect(ring).toMatch(/background:\s*var\(--focus-ring\)/)
    expect(ring).toMatch(/box-shadow:\s*0 0 0 1px var\(--focus-ring\)/)
  })
})

it('shows a failed parent alongside a live child on the visible row', () => {
  const { row } = renderRow({ lastTurnStatus: 'failed', background: { running: 1, since: Date.now() } })
  expect(row.querySelector('[data-ui="row-meta"]')).toHaveTextContent(/Failed · 1 in background/)
})
