import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadApi, ThreadProjectSummary } from '../../shared/types/thread'
import type { HttpAuditRow } from '../../shared/types/http-audit'
import { HttpCallsPanel } from '../../src/components/HttpCalls/HttpCallsPanel'
import { ThreadRail } from '../../src/components/Threads/ThreadRail'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { BackgroundJobsPanel } from '../../src/components/Background/BackgroundJobsPanel'
import { ThreadProjectTerminal, __resetThreadTerminalStateForTests } from '../../src/components/Threads/ThreadProjectTerminal'
import { CommandBar } from '../../src/components/CommandBar/CommandBar'
import { useBackgroundStore } from '../../src/store/background.store'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { useSkillStore } from '../../src/store/skill.store'
import { changeLanguage } from '../../src/i18n'

vi.mock('../../src/components/Panes/TerminalPane', () => ({
  TerminalPane: ({ pane }: { pane: { id: string } }) => <div data-testid={`mock-term-${pane.id}`} />
}))

afterEach(async () => {
  cleanup()
  __resetThreadTerminalStateForTests()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('Heavy-user polish (Items 7, 8, 21, 22, 23-panels, 24)', () => {
  it('Item 7: HttpCallsPanel renders clean method badges without literal commas and hides repetitive No status in the list', async () => {
    const row: HttpAuditRow = {
      id: 1,
      at: new Date(2026, 11, 1, 20, 46).getTime(),
      actor: { kind: 'thread', id: 't-1', name: 'Stats', gone: false },
      workspaceId: 'ws-1',
      agent: 'claude-code',
      sourceKind: 'hook',
      tool: 'Bash',
      method: 'GET',
      scheme: 'https',
      host: 'api.local.test',
      port: 443,
      pathTemplate: '/api/stats',
      queryKeys: [],
      headerNames: [],
      hasBody: false,
      bodyBytes: null,
      status: null,
      durationMs: null,
      insecure: false,
      plainHttpExternal: false,
      outputTruncated: false,
      production: false,
      commandRedacted: 'curl https://api.local.test/api/stats'
    }
    Object.assign(window, {
      oxe: {
        httpAudit: {
          list: vi.fn(async () => ({ rows: [row], cursor: null, hosts: [{ host: 'api.local.test', count: 1, production: false }] }))
        }
      }
    })

    render(<HttpCallsPanel workspaceId="ws-1" />)
    const rowBtn = await screen.findByRole('button', { name: /GET \/api\/stats, No status, Claude, 20:46/ })
    expect(rowBtn.querySelector('.http-method-badge')?.textContent).toBe('GET')
    expect(rowBtn.querySelector('.http-call-path')?.textContent).toBe('/api/stats')
    expect(rowBtn.querySelector('.http-status-badge')).toBeNull()
    expect(rowBtn.querySelector('.http-call-meta-text')?.textContent).toBe('Claude · 20:46')
    expect(rowBtn.textContent).not.toContain(', ')
  })

  it('Item 8: ThreadSidebar secondary filter chips do not duplicate Needs you or Working', async () => {
    const projects: ThreadProjectSummary[] = [{ projectId: 'p1', displayName: 'oxe', identityLabel: '/repo', hidden: false, contexts: [{ rootPath: '/repo', label: 'oxe' }] }]
    const threads: ConversationThread[] = [{
      id: 't1', workspaceId: 'thread:p1', projectId: 'p1', rootPath: '/repo', provider: 'claude',
      title: 'Fix sidebar', pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1
    } as ConversationThread]
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        thread: {
          list: vi.fn(async () => threads),
          projects: vi.fn(async () => ({ projects, unavailable: [] })),
          sections: vi.fn(async () => ({ sections: [], assignments: {} })),
          pendingRequestsAll: vi.fn(async () => []),
          sessions: vi.fn(async () => []),
          onChanged: vi.fn(() => () => {}),
          onPlacesChanged: vi.fn(() => () => {})
        } as unknown as ThreadApi
      }
    })
    useThreadStore.setState({ threads, projects, unavailableProjects: [], loading: false, listLoaded: true, selectedId: null, secondaryId: null, snapshot: null, snapshotCache: {}, snapshotCacheOrder: [], errors: {}, hiddenProjects: [], expanded: { p1: true }, unreadIds: [] } as never)
    useUIStore.setState({ collapsedSidebars: { ...useUIStore.getState().collapsedSidebars, thread: false } })

    render(<ThreadSidebar onCreate={vi.fn()} onAccounts={vi.fn()} onAddProject={vi.fn()} />)
    const search = screen.getByRole('searchbox', { name: 'Filter conversations' })
    act(() => { search.focus(); fireEvent.focus(search) })
    const strip = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-ui="thread-state-chips"]')
      expect(el).not.toBeNull()
      return el!
    })
    const chipLabels = within(strip).getAllByRole('button').map(btn => btn.textContent?.trim())
    expect(chipLabels).toEqual(['Failed', 'Unread'])
  })

  it('Item 21: ThreadRail renders New conversation button and provider icons when props are supplied', async () => {
    const onNew = vi.fn()
    render(
      <ThreadRail
        conversations={[
          { id: 'c1', title: 'Chat one', provider: 'claude', projectId: 'p1', color: 2 },
          { id: 'c2', title: 'Chat two', provider: 'codex', projectId: 'p2' }
        ]}
        onSelect={vi.fn()}
        onArchived={vi.fn()}
        onNewConversation={onNew}
      />
    )
    const newBtn = screen.getByRole('button', { name: 'New conversation' })
    await userEvent.click(newBtn)
    expect(onNew).toHaveBeenCalledTimes(1)
    const chatOne = screen.getByRole('button', { name: 'Chat one' })
    expect(chatOne.querySelector('.nav-rail-monogram')).toHaveTextContent('CO')
    expect(chatOne.querySelector('.nav-rail-color-dot')).toBeTruthy()
  })

  it('Item 22: BackgroundJobsPanel inConversation uses OxeChat-contextual empty copy without OxeCode leak', async () => {
    await changeLanguage('pt-BR')
    useBackgroundStore.setState({ jobsByWorkspace: { 'ws-1': [] }, outputByJob: {}, expandedJobId: null })
    Object.assign(window, {
      oxe: {
        background: { list: vi.fn().mockResolvedValue([]) },
        delegation: { status: vi.fn().mockResolvedValue({ tasks: [], nextCursor: null }), onChanged: vi.fn(() => vi.fn()) }
      }
    })
    render(<BackgroundJobsPanel workspaceId="ws-1" inConversation />)
    expect(await screen.findByText('Nenhuma atividade em segundo plano')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('ficam naquela conversa')
  })

  it('Item 23-panels: ThreadProjectTerminal displays a boot overlay until the PTY status becomes running', () => {
    const thread = { id: 't-boot', workspaceId: 'thread:p1', rootPath: '/repo' } as ConversationThread
    useTerminalStore.setState({ panes: { 'thread-shell:t-boot:1': { status: 'starting', agentState: 'idle', error: null } } } as never)
    render(<ThreadProjectTerminal thread={thread} />)
    expect(screen.getByTestId('thread-terminal-boot')).toHaveTextContent('Starting terminal…')

    act(() => {
      useTerminalStore.setState({ panes: { 'thread-shell:t-boot:1': { status: 'running', agentState: 'idle', error: null } } } as never)
    })
    expect(screen.queryByTestId('thread-terminal-boot')).toBeNull()
  })

  it('Item 24: CommandBar zero-query state shows Quick actions, Recent conversations and Recent workspaces', async () => {
    act(() => {
      useSkillStore.setState({ skills: [] } as never)
      useWorkspaceStore.setState({ workspaces: [{ id: 'w1', name: 'oxespace', rootPath: '/repo/oxespace', panes: [] }] as never })
      useThreadStore.setState({
        threads: [{ id: 't1', workspaceId: 'w1', projectId: 'p1', rootPath: '/repo/oxespace', provider: 'claude', title: 'Polish UX', pinned: false, status: 'idle', createdAt: 1, updatedAt: 100 }] as never
      })
    })
    const onRun = vi.fn()
    render(
      <CommandBar
        open
        onOpenChange={vi.fn()}
        context={{ workspaceId: 'w1', threadId: 't1', enabledSkills: [], requests: [] }}
        onRun={onRun}
        actions={[
          { id: 'thread.new', title: 'OxeChat: New conversation', action: 'New conversation', category: 'OxeChat', run: vi.fn() },
          { id: 'toggle-sidebar', title: 'View: Toggle sidebar', action: 'Toggle sidebar', category: 'View', run: vi.fn() }
        ]}
        showZeroQuery
      />
    )
    expect(screen.getByRole('group', { name: 'Quick actions' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Recent conversations' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Recent workspaces' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Polish UX/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: /Polish UX/ }))
    expect(onRun).toHaveBeenCalledWith({ kind: 'open', query: 'thread:t1' })
  })
})
