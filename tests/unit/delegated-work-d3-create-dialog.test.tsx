import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DelegationCreateDialog } from '../../src/components/Delegation/DelegationCreateDialog'
import { changeLanguage, i18n } from '../../src/i18n'
import type { ConversationThread } from '../../shared/types/thread'
import type { DelegationBranchIntent, DelegationPreflight, DelegationTask } from '../../shared/types/delegation'

function makePreview(overrides: Partial<DelegationPreflight> = {}, branch = 'feature/auth'): DelegationPreflight {
  return {
    previewId: 'prev-1',
    targetWorkspaceId: 'ws-1',
    targetName: 'payments-api',
    ready: true,
    reason: null,
    checkout: {
      strategy: 'create',
      branch,
      baseRef: 'main',
      baseSha: 'abcdef1234567890',
      path: '/worktrees/payments-auth',
      createBranch: true,
      reuseExistingWorktree: false,
      fetchBase: false,
      resolvedAt: Date.now()
    },
    effects: [],
    ...overrides
  }
}

function mockOxe(options?: {
  sessions?: ConversationThread[]
  enabled?: boolean
  previewImpl?: (wsId: string, objective: string, intent?: DelegationBranchIntent) => Promise<DelegationPreflight>
  configureImpl?: (wsId: string, enabled: boolean) => Promise<void>
}) {
  const preview = vi.fn(options?.previewImpl ?? (async (_wsId, _objective, intent) => makePreview({}, intent?.name ?? 'oxe/generated-1234')))
  const create = vi.fn(async () => ({ id: 'task-d3' } as DelegationTask))
  const configure = vi.fn(options?.configureImpl ?? (async () => undefined))
  const status = vi.fn(async () => ({
    enabled: options?.enabled ?? true,
    tasks: [],
    targets: [{ workspaceId: 'ws-2', name: 'payments-api', rootPath: '/payments-api', expiresAt: Date.now() + 60_000, allowEvidence: true }],
    nextCursor: null
  }))
  const listThreads = vi.fn(async () => options?.sessions ?? [])
  const listAgents = vi.fn(async () => [
    { agentProfileId: 'claude-builtin', provider: 'claude', name: 'Claude', command: 'claude', isBuiltin: true },
    { agentProfileId: 'codex-builtin', provider: 'codex', name: 'Codex', command: 'codex', isBuiltin: true },
    { agentProfileId: 'antigravity-builtin', provider: 'antigravity', name: 'Antigravity', command: 'antigravity', isBuiltin: true },
    { agentProfileId: 'antigravity-custom', provider: 'custom', parentProvider: 'antigravity', name: 'Antigravity Pro', command: 'antigravity', isBuiltin: false }
  ])
  Object.assign(window, {
    oxe: {
      agent: { list: listAgents },
      thread: { list: listThreads },
      delegation: {
        status,
        preview,
        create,
        configure,
        onChanged: vi.fn(() => () => undefined),
        control: vi.fn(async () => undefined),
        adopt: vi.fn(async () => undefined)
      }
    }
  })
  return { preview, create, configure, status, listThreads, listAgents }
}

const sampleSession = (id: string, title: string): ConversationThread => ({
  id,
  workspaceId: 'ws-1',
  projectId: 'proj-1',
  rootPath: '/repo',
  provider: 'antigravity',
  nativeSessionId: null,
  title,
  pinned: false,
  status: 'idle',
  createdAt: 1,
  updatedAt: Date.UTC(2026, 9, 14)
} as ConversationThread)

afterEach(async () => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('Delegated Work D3 · DelegationCreateDialog upgrades', () => {
  test('includes Antigravity in agent selector, removes AI Memory checkbox, submits includeMemory: false, and names untitled sessions', async () => {
    const user = userEvent.setup()
    const { create } = mockOxe({
      sessions: [
        sampleSession('s-empty', ''),
        sampleSession('s-legacy', 'New thread'),
        sampleSession('s-named', 'OAuth checklist')
      ]
    })
    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)

    const dialog = await screen.findByRole('dialog', { name: 'Delegate work' })
    const agentSelect = within(dialog).getByLabelText('Agent') as HTMLSelectElement

    await waitFor(() => {
      const optionLabels = Array.from(agentSelect.options).map(option => option.textContent)
      expect(optionLabels).toEqual(['Claude', 'Codex', 'Antigravity', 'Antigravity Pro'])
    })

    await user.selectOptions(agentSelect, 'antigravity-builtin')
    expect(agentSelect.value).toBe('antigravity-builtin')

    // Zero AI Memory checkbox or summary text
    expect(within(dialog).queryByRole('checkbox', { name: /AI Memory/i })).toBeNull()
    expect(dialog.textContent).not.toMatch(/AI Memory/i)

    // Untitled conversations never render an empty <strong>
    await waitFor(() => {
      expect(dialog.querySelector('details.delegation-sources')).toHaveAttribute('open')
    })
    const sessionTitles = Array.from(dialog.querySelectorAll('.delegation-session-meta strong')).map(el => el.textContent)
    expect(sessionTitles).toEqual(['New conversation', 'New conversation', 'OAuth checklist'])

    // Generated strategy displays template placeholder hint
    await user.click(within(dialog).getByRole('radio', { name: 'Generated' }))
    expect(within(dialog).getByText(/\{reference\}, \{slug\}, \{shortId\}, \{date\}/)).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText('Objective', { exact: true }), 'Ship Antigravity delegation')
    await user.type(within(dialog).getByLabelText('Handoff', { exact: true }), 'Follow existing IPC contract')
    await user.type(within(dialog).getByLabelText('Acceptance criteria', { exact: true }), 'All unit tests pass')
    await user.click(within(dialog).getByRole('button', { name: 'Preview checkout' }))
    expect(await within(dialog).findByText('Ready to delegate')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Create delegation' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create).toHaveBeenCalledWith(
      'ws-1',
      { kind: 'pane', id: 'p-1' },
      expect.objectContaining({
        agentProfileId: 'antigravity-builtin',
        includeMemory: false
      })
    )
  })

  test('renders humanized inline preflight error inside .delegation-preview-card and offers Reuse existing worktree quick-fix', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })

    const { preview } = mockOxe({
      previewImpl: async (_wsId, _objective, intent) => {
        if (!intent?.reuseExistingWorktree) {
          throw new Error("Error invoking remote method 'delegation:preview': Error: BRANCH_ALREADY_CHECKED_OUT: feature/existing at /wt/existing")
        }
        return makePreview({
          checkout: {
            strategy: 'existing',
            branch: 'feature/existing',
            baseRef: 'feature/existing',
            baseSha: '1234567890abcdef',
            path: '/wt/existing',
            createBranch: false,
            reuseExistingWorktree: true,
            fetchBase: false,
            resolvedAt: Date.now()
          }
        }, 'feature/existing')
      }
    })

    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: 'Delegate work' })

    await user.click(within(dialog).getByRole('radio', { name: 'Existing' }))
    await user.type(within(dialog).getByLabelText('Objective', { exact: true }), 'Continue branch work')
    await user.type(within(dialog).getByLabelText('Exact branch', { exact: true }), 'feature/existing')
    await user.click(within(dialog).getByRole('button', { name: 'Preview checkout' }))

    const previewCard = dialog.querySelector<HTMLElement>('.delegation-preview-card')!
    const alert = await within(previewCard).findByRole('alert')
    expect(alert.textContent).toContain('BRANCH_ALREADY_CHECKED_OUT: feature/existing at /wt/existing')
    expect(alert.textContent).not.toContain('Error invoking remote method')
    expect(previewCard).toHaveAttribute('data-state', 'error')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    // Quick-fix toggles reuseExistingWorktree = true and immediately re-runs preview
    const quickFixBtn = within(previewCard).getByRole('button', { name: 'Reuse existing worktree' })
    await user.click(quickFixBtn)

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
    expect(preview.mock.calls[1][2]).toEqual(expect.objectContaining({ strategy: 'existing', reuseExistingWorktree: true }))
    expect(await within(previewCard).findByText('Ready to delegate')).toBeInTheDocument()
  })

  test('names the project needing opt-in when preview.ready is false and enables delegation inline via quick-fix', async () => {
    const user = userEvent.setup()
    let ready = false
    const { configure, preview } = mockOxe({
      configureImpl: async () => { ready = true },
      previewImpl: async (wsId, _objective, intent) => makePreview({
        targetWorkspaceId: wsId,
        targetName: 'payments-api',
        ready,
        reason: ready ? null : 'PROJECT_OPT_IN_REQUIRED'
      }, intent?.name ?? 'feature/opt-in')
    })

    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: 'Delegate work' })

    await user.type(within(dialog).getByLabelText('Objective', { exact: true }), 'Add webhook retry')
    await user.type(within(dialog).getByLabelText('Exact branch', { exact: true }), 'feature/webhook-retry')
    await user.click(within(dialog).getByRole('button', { name: 'Preview checkout' }))

    const previewCard = dialog.querySelector<HTMLElement>('.delegation-preview-card')!
    expect(await within(previewCard).findByText('Configuration required')).toBeInTheDocument()
    expect(within(previewCard).getByText('Enable delegation for payments-api before sending.')).toBeInTheDocument()

    const enableBtn = within(previewCard).getByRole('button', { name: 'Enable delegation now' })
    expect(enableBtn).toHaveAttribute('data-variant', 'secondary')
    await user.click(enableBtn)

    await waitFor(() => expect(configure).toHaveBeenCalledWith('ws-1', true))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
    expect(await within(previewCard).findByText('Ready to delegate')).toBeInTheDocument()
  })

  test('runs 350ms debounced live preflight automatically and ignores stale out-of-order responses', async () => {
    vi.useFakeTimers()
    const resolvers: Array<(value: DelegationPreflight) => void> = []
    const { preview } = mockOxe({
      previewImpl: (_wsId, _objective, _intent) => new Promise<DelegationPreflight>(resolve => {
        resolvers.push(resolve)
      })
    })

    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)
    await act(async () => { await Promise.resolve() })

    const dialog = screen.getByRole('dialog', { name: 'Delegate work' })
    const objective = within(dialog).getByLabelText('Objective', { exact: true })
    const exactBranch = within(dialog).getByLabelText('Exact branch', { exact: true })

    fireEvent.change(objective, { target: { value: 'Improve live preflight' } })
    fireEvent.change(exactBranch, { target: { value: 'feature/first' } })

    // Not fired before 350ms
    await act(async () => { vi.advanceTimersByTime(340) })
    expect(preview).toHaveBeenCalledTimes(0)

    // Fires at 350ms
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(preview).toHaveBeenCalledTimes(1)
    expect(within(dialog).getAllByText('Checking checkout…').length).toBeGreaterThan(0)
    // Inputs remain enabled during background preflight
    expect(exactBranch).toBeEnabled()

    // User edits branch while first request is still in flight
    fireEvent.change(exactBranch, { target: { value: 'feature/second' } })
    await act(async () => { vi.advanceTimersByTime(360) })
    expect(preview).toHaveBeenCalledTimes(2)

    // Newer response arrives first
    await act(async () => {
      resolvers[1](makePreview({}, 'feature/second'))
      await Promise.resolve()
    })
    expect(within(dialog).getByText('feature/second')).toBeInTheDocument()

    // Older stale response arrives later and must NOT clobber feature/second
    await act(async () => {
      resolvers[0](makePreview({}, 'feature/first'))
      await Promise.resolve()
    })
    expect(within(dialog).getByText('feature/second')).toBeInTheDocument()
    expect(within(dialog).queryByText('feature/first')).toBeNull()
  })

  test('pt-BR locale polish fixes Branch exata, 0 tarefas delegadas, untitled fallback, and new delegated keys', async () => {
    await changeLanguage('pt-BR')
    mockOxe({ sessions: [sampleSession('s-1', '')] })

    render(<DelegationCreateDialog workspaceId="ws-1" origin={{ kind: 'pane', id: 'p-1' }} onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: 'Delegar trabalho' })

    expect(within(dialog).getByLabelText('Branch exata', { exact: true })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(dialog).getByText('Nova conversa')).toBeInTheDocument()
    })

    expect(i18n.t('code:background.delegatedCount', { count: 0 })).toBe('0 tarefas delegadas')
    expect(i18n.t('code:delegated.timelineTitle')).toBe('Linha do tempo e recibos')
    expect(i18n.t('code:delegated.manageAll')).toBe('Gerenciar delegações')
    expect(i18n.t('code:delegated.steps.running')).toBe('Trabalhando')
    expect(i18n.t('code:delegated.pickOpenProject')).toBe('Escolher projeto aberto…')
    expect(i18n.t('code:delegated.pickFolder')).toBe('Escolher pasta…')
  })
})
