import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DelegationGitPlanner } from '../../electron/main/services/delegation/delegation-git-planner'
import { GitHubReviewService } from '../../electron/main/services/github/review.service'
import type { GhExec } from '../../electron/main/services/github/gh-exec'
import { MainMessageError } from '../../electron/main/ipc/main-message-error'
import { mainMessage } from '../../shared/messages'
import type { ProviderAccountRecord } from '../../shared/types/agentAuth'
import type { DelegationPreflight, DelegationTask, DelegationTaskDetails } from '../../shared/types/delegation'
import type { GitHubWorktreeApi } from '../../shared/types/github'
import type { ConversationThread } from '../../shared/types/thread'
import { DelegationCreateDialog } from '../../src/components/Delegation/DelegationCreateDialog'
import { DelegatedWorkDialog } from '../../src/components/Delegation/DelegatedWorkDialog'
import { DelegationTaskTimeline } from '../../src/components/Delegation/DelegationTaskTimeline'
import { AccountRoutingCanvas } from '../../src/components/Threads/AccountRoutingCanvas'
import { ThreadHeader } from '../../src/components/Threads/ThreadHeader'
import { changeLanguage, i18n } from '../../src/i18n'
import { useAccountStore } from '../../src/store/account.store'
import { useAgentCreditsStore } from '../../src/store/agentCredits.store'
import { useThreadStore } from '../../src/store/thread.store'
import { TitleTooltips } from '../../src/ui/TitleTooltips'

const ROOT = process.cwd()
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

beforeEach(async () => {
  await changeLanguage('en')
  useAccountStore.setState({ scopes: {}, snapshots: {}, accounts: [], accountsLoaded: false })
  useAgentCreditsStore.setState({ byProvider: {}, loading: {} })
  useThreadStore.setState({
    threads: [],
    projects: [],
    selectedId: null,
    secondaryId: null,
    activeCell: 'primary',
    snapshot: null,
    snapshotCache: {},
    snapshotCacheOrder: [],
    errors: {},
    unreadIds: []
  } as never)
})

afterEach(async () => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('Fix 1 · Truncation tooltips on display: inline spans & sidebar CSS', () => {
  test('TitleTooltips detects truncation on an inline span via its clipping ancestor', () => {
    vi.useFakeTimers()
    render(
      <>
        <TitleTooltips />
        <div data-testid="clip-parent" style={{ overflowX: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <span data-testid="inline-label" data-truncate-tip title="Very long project name" style={{ display: 'inline' }}>
            Very long project name
          </span>
        </div>
      </>
    )

    const parent = screen.getByTestId('clip-parent')
    const span = screen.getByTestId('inline-label')
    // Simulate CSS display: inline returning 0/0 while parent clips overflow
    Object.defineProperty(span, 'clientWidth', { configurable: true, value: 0 })
    Object.defineProperty(span, 'scrollWidth', { configurable: true, value: 0 })
    Object.defineProperty(parent, 'clientWidth', { configurable: true, value: 120 })
    Object.defineProperty(parent, 'scrollWidth', { configurable: true, value: 240 })
    span.getBoundingClientRect = () => ({ left: 10, top: 20, right: 130, bottom: 40, width: 120, height: 20, x: 10, y: 20, toJSON: () => ({}) })

    fireEvent.pointerOver(span)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Very long project name')
  })

  test('TitleTooltips suppresses tooltip when neither inline span nor its parent overflows', () => {
    vi.useFakeTimers()
    render(
      <>
        <TitleTooltips />
        <div data-testid="clip-parent-fit" style={{ overflowX: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <span data-testid="inline-fit" data-truncate-tip title="Short" style={{ display: 'inline' }}>
            Short
          </span>
        </div>
      </>
    )

    const parent = screen.getByTestId('clip-parent-fit')
    const span = screen.getByTestId('inline-fit')
    Object.defineProperty(span, 'clientWidth', { configurable: true, value: 0 })
    Object.defineProperty(span, 'scrollWidth', { configurable: true, value: 0 })
    Object.defineProperty(parent, 'clientWidth', { configurable: true, value: 160 })
    Object.defineProperty(parent, 'scrollWidth', { configurable: true, value: 60 })
    span.getBoundingClientRect = () => ({ left: 10, top: 20, right: 70, bottom: 40, width: 60, height: 20, x: 10, y: 20, toJSON: () => ({}) })

    fireEvent.pointerOver(span)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  test('ThreadSidebar.module.css and WorkspaceGroup.tsx render truncated spans as block-level ellipsis containers', () => {
    const css = read('src/components/Threads/ThreadSidebar.module.css')
    expect(css).toMatch(/\.name\s*\{[^}]*display:\s*block[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/)
    expect(css).toMatch(/\.title\s*\{[^}]*display:\s*block[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/)
    const wsGroup = read('src/components/Sidebar/WorkspaceGroup.tsx')
    expect(wsGroup).toMatch(/data-truncate-tip\s+title=\{workspace\.name\}\s+style=\{\{[^}]*display:\s*'block'[^}]*textOverflow:\s*'ellipsis'/)
  })
})

describe('Fix 2 · DelegationTaskTimeline localization & locale polish', () => {
  test('translates receipt label and known receipt stages in pt-BR with clean fallback', async () => {
    await changeLanguage('pt-BR')
    const task: DelegationTask = {
      id: 't-loc',
      key: 'k-loc',
      workspaceId: 'ws-1',
      originWorkspaceId: 'ws-1',
      project: 'proj-1',
      originPaneId: 'pane-1',
      originExecutionId: 'exec-1',
      agentProfileId: 'claude',
      objective: 'Verify timeline i18n',
      handoff: 'Handoff',
      acceptance: 'Acceptance',
      surface: 'thread',
      cwd: '/repo',
      path: '/wt',
      branch: 'oxe/loc',
      baseSha: 'abcdef1234',
      localChanges: '',
      state: 'review',
      createdAt: 1000,
      updatedAt: 2000
    }
    const detailsResult: DelegationTaskDetails = {
      task,
      checkpoints: [],
      events: [],
      receipts: [
        { stage: 'requested', createdAt: 1001 },
        { stage: 'checkout-ready', createdAt: 1002 },
        { stage: 'agent-started', createdAt: 1003 },
        { stage: 'submitted-for-review', createdAt: 1004 },
        { stage: 'custom-stage-fallback', createdAt: 1005 }
      ]
    }
    Object.assign(window, {
      oxe: { delegation: { details: vi.fn(async () => detailsResult) } }
    })

    render(<DelegationTaskTimeline scopeId="ws-1" task={task} open />)

    expect(await screen.findByText('Solicitada')).toBeInTheDocument()
    expect(screen.getByText('Checkout pronto')).toBeInTheDocument()
    expect(screen.getByText('Agente iniciado')).toBeInTheDocument()
    expect(screen.getByText('Enviada para revisão')).toBeInTheDocument()
    expect(screen.getByText('custom-stage-fallback')).toBeInTheDocument()
    expect(screen.getAllByText('Recibo')).toHaveLength(5)
    expect(screen.queryByText('receipt')).toBeNull()
  })

  test('pt-BR and en code locales polish generated strategy, privacy/intro copy, and createFromBaseQuickFix', async () => {
    await changeLanguage('pt-BR')
    expect(i18n.t('code:delegate.strategies.generated')).toBe('Gerada')
    expect(i18n.t('code:delegation.privacy')).toMatch(/Claude.*Codex.*Antigravity/)
    expect(i18n.t('code:delegation.intro')).toMatch(/Ctrl\+K/)
    expect(i18n.t('code:delegation.intro')).not.toMatch(/qualquer barra lateral/i)
    expect(i18n.t('code:delegate.createFromBaseQuickFix', { branch: 'main' })).toBe('Criar nova branch a partir de main')

    await changeLanguage('en')
    expect(i18n.t('code:delegation.privacy')).toMatch(/Claude.*Codex.*Antigravity/)
    expect(i18n.t('code:delegation.intro')).toMatch(/Ctrl\+K/)
    expect(i18n.t('code:delegate.createFromBaseQuickFix', { branch: 'main' })).toBe('Create new branch from main')
  })
})

describe('Fix 3 · Primary checkout quick-fix & capitalized session provider', () => {
  test('DelegationGitPlanner distinguishes primary checkout from reusable secondary worktree', async () => {
    const git = vi.fn(async () => '')
    const gitApi = {
      listWorktrees: vi.fn(async () => [
        { path: '/repo/main', branch: 'main', head: 'abc', isMain: true, locked: false, prunable: false },
        { path: '/repo-worktrees/feat', branch: 'feature/other', head: 'def', isMain: false, locked: false, prunable: false }
      ])
    } as unknown as GitHubWorktreeApi
    const planner = new DelegationGitPlanner(gitApi, git)

    await expect(planner.plan({
      rootPath: '/repo/main',
      objective: 'Test primary',
      taskId: 'task-1',
      branchIntent: { strategy: 'existing', name: 'main', reuseExistingWorktree: false }
    })).rejects.toThrow(/BRANCH_CHECKED_OUT_AT_PRIMARY/)

    await expect(planner.plan({
      rootPath: '/repo/main',
      objective: 'Test secondary',
      taskId: 'task-2',
      branchIntent: { strategy: 'existing', name: 'feature/other', reuseExistingWorktree: false }
    })).rejects.toThrow(/BRANCH_ALREADY_CHECKED_OUT/)
  })

  test('DelegationCreateDialog offers Create new branch from main (never Reuse) on primary checkout error and capitalizes provider names', async () => {
    await changeLanguage('pt-BR')
    const user = userEvent.setup()
    const preview = vi.fn(async (_wsId: string, _obj: string, intent?: { strategy?: string; name?: string; baseRef?: string }): Promise<DelegationPreflight> => {
      if (intent?.strategy === 'existing') {
        throw new MainMessageError(
          mainMessage('delegation.branchAlreadyCheckedOut', { branch: 'main', path: '/repo' }),
          'BRANCH_CHECKED_OUT_AT_PRIMARY: main at /repo'
        )
      }
      return {
        previewId: 'prev-ok',
        targetWorkspaceId: 'ws-1',
        targetName: 'repo',
        ready: true,
        reason: null,
        checkout: {
          strategy: 'create',
          branch: intent?.name ?? 'oxe/main-work',
          baseRef: intent?.baseRef ?? 'main',
          baseSha: 'abcdef123456',
          path: '/repo-worktrees/oxe-main-work',
          createBranch: true,
          reuseExistingWorktree: false,
          fetchBase: false,
          resolvedAt: Date.now()
        },
        effects: []
      }
    })

    Object.assign(window, {
      oxe: {
        agent: { list: vi.fn(async () => [{ agentProfileId: 'claude-builtin', provider: 'claude', name: 'Claude', command: 'claude', isBuiltin: true }]) },
        thread: {
          list: vi.fn(async () => [{
            id: 's-1',
            workspaceId: 'ws-1',
            projectId: 'proj-1',
            rootPath: '/repo',
            provider: 'antigravity',
            nativeSessionId: null,
            title: 'Revisão de checkout',
            pinned: false,
            status: 'idle',
            createdAt: 1,
            updatedAt: Date.UTC(2026, 9, 14)
          } as ConversationThread])
        },
        delegation: {
          status: vi.fn(async () => ({ enabled: true, tasks: [], targets: [], nextCursor: null })),
          preview,
          create: vi.fn(),
          configure: vi.fn(),
          onChanged: vi.fn(() => () => undefined)
        }
      }
    })

    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: 'Delegar trabalho' })

    // Capitalized provider label in session metadata
    await waitFor(() => {
      const meta = dialog.querySelector('.delegation-session-meta small')
      expect(meta?.textContent).toContain('Antigravity ·')
      expect(meta?.textContent).not.toContain('antigravity ·')
    })

    await user.click(within(dialog).getByRole('radio', { name: 'Existente' }))
    await user.type(within(dialog).getByLabelText('Objetivo', { exact: true }), 'Ajustar checkout')
    await user.type(within(dialog).getByLabelText('Branch exata', { exact: true }), 'main')
    await user.click(within(dialog).getByRole('button', { name: 'Conferir checkout' }))

    const previewCard = dialog.querySelector<HTMLElement>('.delegation-preview-card')!
    const quickFix = await within(previewCard).findByRole('button', { name: 'Criar nova branch a partir de main' })
    expect(within(previewCard).queryByRole('button', { name: 'Reusar worktree existente' })).toBeNull()

    await user.click(quickFix)
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
    expect(preview.mock.calls[1][2]).toEqual(expect.objectContaining({
      strategy: 'create',
      baseRef: 'main',
      name: 'oxe/main-work'
    }))
    expect(await within(previewCard).findByText('Pronto para delegar')).toBeInTheDocument()
  })
})

describe('Fix 4 · AccountRoutingCanvas avoids "Padrão Padrão" & labels quota bars', () => {
  test('displays provider name + single Padrão badge, concise status, provider·account chip, and quota title/aria-label', async () => {
    await changeLanguage('pt-BR')
    const accounts: ProviderAccountRecord[] = [
      { id: 'default:claude', provider: 'claude', label: 'Default', email: null, planLabel: null, isolated: false, isDefault: true, createdAt: 1, updatedAt: 1 },
      { id: 'default:codex', provider: 'codex', label: 'Default', email: null, planLabel: null, isolated: false, isDefault: true, createdAt: 1, updatedAt: 1 },
      { id: 'default:antigravity', provider: 'antigravity', label: 'Default', email: null, planLabel: null, isolated: false, isDefault: true, createdAt: 1, updatedAt: 1 }
    ]
    useAgentCreditsStore.setState({
      byProvider: {
        claude: {
          provider: 'claude',
          available: true,
          installed: true,
          planLabel: 'Max',
          display: { kind: 'weekly', usedPct: 61, resetsAtMs: null },
          windows: [{ kind: 'weekly', usedPct: 61, resetsAtMs: null }],
          error: null
        }
      },
      loading: {}
    })

    render(<AccountRoutingCanvas accounts={accounts} workspaceId="ws-1" />)

    const claudeNode = document.querySelector<HTMLElement>('[data-account-id="default:claude"]')!
    expect(claudeNode.textContent).toContain('Claude Code')
    expect(claudeNode.textContent).not.toMatch(/Padrão\s*Padrão/)
    expect(within(claudeNode).getAllByText('Padrão')).toHaveLength(1)
    expect(within(claudeNode).getByText('Pronta')).toBeInTheDocument()

    // Quota meter has clear title and aria-label
    const meter = within(claudeNode).getByRole('meter')
    expect(meter).toHaveAttribute('aria-label', 'Claude Code · 61% da cota')
    expect(meter.closest('[title]')).toHaveAttribute('title', '61% da cota')

    // Target route dropdown chip displays Provider · AccountLabel
    const targetChip = document.querySelector<HTMLElement>('[data-ui="routing-target-chip"]')!
    expect(targetChip.textContent).toContain('Claude Code · Padrão')
  })
})

describe('Fix 5 · Dev console spam suppression (PR status & stale thread.notFound)', () => {
  test('GitHubReviewService returns null silently for repos with no remotes or dubious ownership', async () => {
    for (const errMsg of [
      'no git remotes found',
      'no default remote configured',
      'fatal: detected dubious ownership in repository'
    ]) {
      const gh = {
        now: () => Date.now(),
        runGh: vi.fn(async () => { throw new Error(errMsg) })
      } as unknown as GhExec
      const service = new GitHubReviewService(gh)
      await expect(service.getPullRequestStatus({ workspaceId: 'ws-1', rootPath: '/local-repo' })).resolves.toBeNull()
    }
  })

  test('useThreadStore clears stale selectedId and cache gracefully when thread.read rejects with thread.notFound', async () => {
    const notFoundErr = new MainMessageError(mainMessage('thread.notFound', {}), 'Thread not found')
    Object.assign(window, {
      oxe: {
        thread: {
          read: vi.fn(async () => { throw notFoundErr })
        }
      }
    })
    useThreadStore.setState({
      selectedId: 'stale-thread',
      threads: [{
        id: 'stale-thread', workspaceId: 'ws-1', projectId: 'p-1', rootPath: '/repo', provider: 'claude',
        title: 'Deleted', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1
      } as ConversationThread],
      snapshotCache: {},
      snapshotCacheOrder: [],
      errors: {}
    } as never)

    await useThreadStore.getState().select('stale-thread')

    const state = useThreadStore.getState()
    expect(state.selectedId).toBeNull()
    expect(state.snapshot).toBeNull()
    expect(state.threads).toHaveLength(0)
    expect(state.errors.selection).toBeUndefined()
  })
})

describe('Fix 6 · ThreadHeader inline rename focusVisible & ThreadView.css Ctrl+F highlight scope', () => {
  test('saving inline rename with Enter focuses heading with focusVisible: false and blur does not steal focus', () => {
    const onCommand = vi.fn()
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
    const rafQueue: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length })

    const thread = {
      id: 'th-1',
      workspaceId: 'ws-1',
      projectId: 'p-1',
      rootPath: '/repo',
      provider: 'claude',
      title: 'Original title',
      pinned: false,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1
    } as ConversationThread

    render(
      <ThreadHeader
        thread={thread}
        pending={false}
        running={false}
        onTogglePanel={() => undefined}
        onCommand={onCommand}
        onDelegate={() => undefined}
        onPin={() => undefined}
      />
    )

    fireEvent.doubleClick(screen.getByRole('heading', { level: 1 }))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Renamed cleanly' } })
    focusSpy.mockClear()
    rafQueue.length = 0
    fireEvent.keyDown(input, { key: 'Enter' })
    for (const cb of rafQueue.splice(0)) cb(0)

    expect(onCommand).toHaveBeenCalledWith('/rename Renamed cleanly')
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false })

    // Saving via blur must not steal focus back to <h1>
    fireEvent.doubleClick(screen.getByRole('heading', { level: 1 }))
    const input2 = screen.getByRole('textbox')
    fireEvent.change(input2, { target: { value: 'Blurred title' } })
    focusSpy.mockClear()
    rafQueue.length = 0
    fireEvent.blur(input2)
    for (const cb of rafQueue.splice(0)) cb(0)

    expect(onCommand).toHaveBeenCalledWith('/rename Blurred title')
    expect(focusSpy).not.toHaveBeenCalled()
  })

  test('ThreadView.css scopes active search match highlight to message bubbles instead of full-width rows', () => {
    const css = read('src/components/Threads/ThreadView.css')
    expect(css).toMatch(/\.thread-virtual-row\[data-search-match='active'\]:has\(\.thread-message-user\)/)
    expect(css).toMatch(/\.thread-virtual-row\[data-search-match='active'\]\s+\.thread-message-user\s*\{/)
    expect(css).toMatch(/\.thread-virtual-row\[data-search-match='active'\]\s+\.thread-message-assistant\s*\{/)
  })
})

describe('Fix 7 · DelegationGitPlanner parallel preflight, 3s TTL cache & error precedence', () => {
  test('runs check-ref-format, listWorktrees, refExists(local/remote), and resolveWorktreeBase in parallel', async () => {
    const started: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })

    const git = vi.fn(async (_cwd: string, args: string[]) => {
      if (args[0] === 'check-ref-format') {
        started.push('check-ref-format')
        await gate
        return ''
      }
      if (args[0] === 'rev-parse' && args[3]?.startsWith('refs/heads/')) {
        started.push('ref-local')
        await gate
        return ''
      }
      if (args[0] === 'rev-parse' && args[3]?.startsWith('refs/remotes/')) {
        started.push('ref-remote')
        await gate
        return ''
      }
      if (args[0] === 'rev-parse' && args[2] === 'origin/main^{commit}') {
        started.push('rev-parse-base')
        return 'deadbeef1234'
      }
      return ''
    })
    const gitApi = {
      listWorktrees: vi.fn(async () => {
        started.push('listWorktrees')
        await gate
        return [{ path: '/repo', branch: 'main', head: 'abc', isMain: true, locked: false, prunable: false }]
      }),
      resolveWorktreeBase: vi.fn(async () => {
        started.push('resolveWorktreeBase')
        await gate
        return { baseRef: 'origin/main', remoteName: 'origin', isRemote: true }
      })
    } as unknown as GitHubWorktreeApi

    const planner = new DelegationGitPlanner(gitApi, git)
    const pending = planner.plan({
      rootPath: '/repo',
      objective: 'Speed up preflight',
      taskId: 'task-fast-1',
      branchIntent: { strategy: 'create', name: 'feature/fast-preflight' }
    })

    // All 5 initial git inspections must start before the gate releases
    await waitFor(() => {
      expect(started).toEqual(expect.arrayContaining([
        'check-ref-format',
        'listWorktrees',
        'ref-local',
        'ref-remote',
        'resolveWorktreeBase'
      ]))
    })
    expect(started).not.toContain('rev-parse-base')

    release()
    const plan = await pending
    expect(plan).toMatchObject({
      branch: 'feature/fast-preflight',
      baseRef: 'origin/main',
      baseSha: 'deadbeef1234',
      createBranch: true
    })
  })

  test('caches listWorktrees and resolveWorktreeBase per rootPath for 3000ms and bypasses when fetchBase is true', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))

    const git = vi.fn(async (_cwd: string, args: string[]) => {
      if (args[0] === 'rev-parse' && args[2]?.endsWith('^{commit}')) return 'abc1234567'
      return ''
    })
    const listWorktrees = vi.fn(async () => [
      { path: '/repo', branch: 'main', head: 'abc', isMain: true, locked: false, prunable: false }
    ])
    const resolveWorktreeBase = vi.fn(async () => ({
      baseRef: 'origin/main',
      remoteName: 'origin',
      isRemote: true
    }))
    const planner = new DelegationGitPlanner({ listWorktrees, resolveWorktreeBase } as unknown as GitHubWorktreeApi, git)

    await planner.plan({ rootPath: '/repo', objective: 'First', taskId: 't1', branchIntent: { strategy: 'create', name: 'feature/one' } })
    expect(listWorktrees).toHaveBeenCalledTimes(1)
    expect(resolveWorktreeBase).toHaveBeenCalledTimes(1)

    // Within 3000ms TTL: both hit cache
    vi.advanceTimersByTime(1500)
    await planner.plan({ rootPath: '/repo', objective: 'Second', taskId: 't2', branchIntent: { strategy: 'create', name: 'feature/two' } })
    expect(listWorktrees).toHaveBeenCalledTimes(1)
    expect(resolveWorktreeBase).toHaveBeenCalledTimes(1)

    // fetchBase: true clears and bypasses cache immediately
    await planner.plan({ rootPath: '/repo', objective: 'Fetch', taskId: 't3', branchIntent: { strategy: 'create', name: 'feature/three', fetchBase: true } })
    expect(listWorktrees).toHaveBeenCalledTimes(2)
    expect(resolveWorktreeBase).toHaveBeenCalledTimes(2)

    // Subsequent normal call repopulates cache, then expires after >3000ms
    await planner.plan({ rootPath: '/repo', objective: 'Repop', taskId: 't4', branchIntent: { strategy: 'create', name: 'feature/four' } })
    expect(listWorktrees).toHaveBeenCalledTimes(3)
    expect(resolveWorktreeBase).toHaveBeenCalledTimes(3)

    vi.advanceTimersByTime(3001)
    await planner.plan({ rootPath: '/repo', objective: 'Expired', taskId: 't5', branchIntent: { strategy: 'create', name: 'feature/five' } })
    expect(listWorktrees).toHaveBeenCalledTimes(4)
    expect(resolveWorktreeBase).toHaveBeenCalledTimes(4)
  })

  test('preserves exact error precedence even when later parallel git calls fail', async () => {
    const gitRefFail = vi.fn(async (_cwd: string, args: string[]) => {
      if (args[0] === 'check-ref-format') throw new Error('INVALID_REF_FORMAT')
      return ''
    })
    const plannerRefFail = new DelegationGitPlanner({
      listWorktrees: vi.fn(async () => { throw new Error('WORKTREE_FAILURE') }),
      resolveWorktreeBase: vi.fn(async () => { throw new Error('BASE_FAILURE') })
    } as unknown as GitHubWorktreeApi, gitRefFail)

    await expect(plannerRefFail.plan({
      rootPath: '/repo',
      objective: 'Precedence 1',
      taskId: 'p1',
      branchIntent: { strategy: 'create', name: 'feature/test' }
    })).rejects.toThrow('INVALID_REF_FORMAT')

    const gitBranchExists = vi.fn(async (_cwd: string, args: string[]) => {
      if (args[0] === 'rev-parse' && args[3] === 'refs/heads/feature/taken^{commit}') return '1111111'
      return ''
    })
    const plannerBranchExists = new DelegationGitPlanner({
      listWorktrees: vi.fn(async () => [{ path: '/repo', branch: 'main', head: 'abc', isMain: true, locked: false, prunable: false }]),
      resolveWorktreeBase: vi.fn(async () => { throw new Error('BASE_FAILURE') })
    } as unknown as GitHubWorktreeApi, gitBranchExists)

    await expect(plannerBranchExists.plan({
      rootPath: '/repo',
      objective: 'Precedence 2',
      taskId: 'p2',
      branchIntent: { strategy: 'create', name: 'feature/taken' }
    })).rejects.toThrow(/BRANCH_ALREADY_EXISTS/)
  })
})

describe('Fix 8 · DelegatedWorkDialog action hierarchy, disabled delegate tooltip & compact create list', () => {
  test('emits data-action on recovery buttons while preserving data-variant="secondary" and shows disabled tooltip when origin is absent', async () => {
    await changeLanguage('pt-BR')
    const task: DelegationTask = {
      id: 't-hier',
      key: 'k-hier',
      workspaceId: 'ws-1',
      originWorkspaceId: 'ws-1',
      project: 'proj-1',
      originPaneId: 'thread:th-1',
      originExecutionId: 'exec-1',
      agentProfileId: 'claude',
      objective: 'Review action hierarchy',
      handoff: 'Handoff',
      acceptance: 'Acceptance',
      surface: 'thread',
      destinationThreadId: 'th-2',
      cwd: '/repo',
      path: '/wt/hier',
      branch: 'feature/hier',
      baseSha: 'abcdef1234',
      localChanges: '',
      state: 'review',
      recoveryActions: ['open', 'resume', 'approve', 'cancel'],
      createdAt: 1000,
      updatedAt: 2000
    }
    Object.assign(window, {
      oxe: {
        delegation: {
          status: vi.fn(async () => ({ enabled: true, tasks: [task], nextCursor: null })),
          onChanged: vi.fn(() => () => undefined),
          control: vi.fn(async () => undefined),
          adopt: vi.fn(async () => undefined)
        }
      }
    })

    const { rerender } = render(
      <DelegatedWorkDialog
        workspaces={[{ id: 'ws-1', name: 'repo', rootPath: '/repo' } as never]}
        workspaceId="ws-1"
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const dialog = await screen.findByRole('dialog', { name: 'Trabalho delegado' })
    const delegateBtn = within(dialog).getByRole('button', { name: 'Delegar trabalho' })
    expect(delegateBtn).toBeDisabled()
    expect(delegateBtn).toHaveAttribute('title', 'Selecione uma conversa ou terminal para delegar')

    const card = (await within(dialog).findByText('Review action hierarchy')).closest('article')!
    const resumeBtn = card.querySelector('button[data-action="resume"]')
    const approveBtn = card.querySelector('button[data-action="approve"]')
    const cancelBtn = card.querySelector('button[data-action="cancel"]')
    expect(resumeBtn).toHaveAttribute('data-variant', 'secondary')
    expect(approveBtn).toHaveAttribute('data-variant', 'secondary')
    expect(cancelBtn).toHaveAttribute('data-variant', 'secondary')

    // With an active origin, the button is enabled and clears the disabled-reason title
    rerender(
      <DelegatedWorkDialog
        workspaces={[{ id: 'ws-1', name: 'repo', rootPath: '/repo' } as never]}
        workspaceId="ws-1"
        origin={{ kind: 'thread', id: 'th-1' }}
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )
    const enabledBtn = within(dialog).getByRole('button', { name: 'Delegar trabalho' })
    expect(enabledBtn).toBeEnabled()
    expect(enabledBtn).not.toHaveAttribute('title')
  })

  test('DelegatedWorkDialog.css and DelegationCreateDialog.css enforce widened toolbar, action accents, and compact session list', () => {
    const workCss = read('src/components/Delegation/DelegatedWorkDialog.css')
    expect(workCss).toMatch(/grid-template-columns:\s*minmax\(180px,\s*\.68fr\)\s+minmax\(160px,\s*1fr\)\s+auto/)
    expect(workCss).toMatch(/\.delegated-work-actions button\[data-action='resume'\]/)
    expect(workCss).toMatch(/\.delegated-work-actions button\[data-action='approve'\]/)
    expect(workCss).toMatch(/border-color:\s*var\(--accent-border\)/)
    expect(workCss).toMatch(/background:\s*var\(--accent-soft\)/)
    expect(workCss).toMatch(/color:\s*var\(--tx-accent\)/)
    expect(workCss).toMatch(/\.delegated-work-actions button\[data-action='cancel'\]/)
    expect(workCss).toMatch(/color:\s*var\(--intent-danger-fg\)/)

    const createCss = read('src/components/Delegation/DelegationCreateDialog.css')
    expect(createCss).toMatch(/\.delegation-session-list\s*\{[^}]*max-height:\s*calc\(var\(--row-1\)\s*\*\s*3\)/)
    expect(createCss).toMatch(/\.delegation-panel\s*\{[^}]*gap:\s*var\(--space-2\)/)
  })
})
