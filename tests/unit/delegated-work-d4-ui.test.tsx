import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DelegatedWorkDialog } from '../../src/components/Delegation/DelegatedWorkDialog'
import { DelegationNotice } from '../../src/components/Delegation/DelegationNotice'
import { DelegationStepper } from '../../src/components/Delegation/DelegationTaskTimeline'
import { BackgroundJobsPanel, OPEN_DELEGATIONS_EVENT } from '../../src/components/Background/BackgroundJobsPanel'
import { changeLanguage } from '../../src/i18n'
import { useBackgroundStore } from '../../src/store/background.store'
import { useThreadStore } from '../../src/store/thread.store'
import type { DelegationTask, DelegationTaskDetails } from '../../shared/types/delegation'
import type { ThreadProjectSummary } from '../../shared/types/thread'

const ROOT = process.cwd()

function makeTask(overrides: Partial<DelegationTask> = {}): DelegationTask {
  return {
    id: 'task-1',
    key: 'req-1',
    workspaceId: 'thread:proj-1',
    originWorkspaceId: 'thread:proj-1',
    project: 'proj-1',
    originPaneId: 'thread:other-th',
    originExecutionId: 'exec-1',
    agentProfileId: 'builtin-agent-claude',
    objective: 'Audit delegation lifecycle',
    handoff: 'Check state transitions',
    acceptance: 'All tests pass',
    surface: 'thread',
    cwd: '/repo/oxespace',
    path: '/repo/oxespace-wt',
    branch: 'oxe/audit-delegation',
    baseSha: 'abcdef1234',
    localChanges: '',
    state: 'accepted',
    createdAt: Date.UTC(2026, 9, 14, 10, 0),
    updatedAt: Date.UTC(2026, 9, 14, 10, 5),
    ...overrides
  }
}

function makeProject(id: string, name: string, rootPath: string, hidden = false): ThreadProjectSummary {
  return {
    projectId: id,
    displayName: name,
    identityLabel: name,
    hidden,
    contexts: [{ rootPath, label: name }]
  }
}

function evalLayerZIndex(cssRelPath: string, selectorRegex: RegExp): number {
  const css = readFileSync(join(ROOT, cssRelPath), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const tokens = readFileSync(join(ROOT, 'src/styles/tokens.generated.css'), 'utf8')
  const layers = Object.fromEntries([...tokens.matchAll(/(--layer-[\w-]+):\s*(\d+);/g)].map(m => [m[1], Number(m[2])]))
  const match = css.match(selectorRegex)
  expect(match, `${cssRelPath} matches ${selectorRegex}`).toBeTruthy()
  const zMatch = match![0].match(/z-index:\s*([^;]+);/)
  expect(zMatch, `${cssRelPath} declares z-index`).toBeTruthy()
  const expr = zMatch![1].trim()
    .replace(/var\(\s*(--layer-[\w-]+)\s*\)/g, (_, name: string) => String(layers[name]))
    .replace(/calc\(/g, '(')
  return Number(new Function(`return (${expr})`)())
}

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  useThreadStore.setState({ projects: [], hiddenProjects: [], threads: [] })
  useBackgroundStore.setState({ jobsByWorkspace: {}, outputByJob: {}, expandedJobId: null })
  await changeLanguage('en')
})

describe('D4 · DelegatedWorkDialog unified scope selector & clean action states', () => {
  test('populates OxeChat projects when workspaces is empty, excludes hidden projects, deduplicates shared rootPath, and never goes blank', async () => {
    const status = vi.fn(async () => ({ enabled: true, tasks: [], nextCursor: null }))
    Object.assign(window, {
      oxe: {
        app: { platform: 'linux' },
        delegation: { status, onChanged: vi.fn(() => () => undefined), control: vi.fn(), adopt: vi.fn() }
      }
    })
    useThreadStore.setState({
      projects: [
        makeProject('p-chat', 'OxeChat Alpha', '/repos/alpha'),
        makeProject('p-hidden', 'Hidden Repo', '/repos/hidden', true),
        makeProject('p-beta', 'OxeChat Beta', '/repos/beta')
      ],
      hiddenProjects: []
    })

    render(
      <DelegatedWorkDialog
        workspaces={[]}
        workspaceId=""
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const select = await screen.findByLabelText('Delegation project') as HTMLSelectElement
    const optionValues = [...select.options].map(o => o.value)
    const optionLabels = [...select.options].map(o => o.textContent)
    expect(optionValues).toEqual(['thread:p-chat', 'thread:p-beta'])
    expect(optionLabels).toEqual(['OxeChat Alpha', 'OxeChat Beta'])
    expect(select.value).toBe('thread:p-chat')
    await waitFor(() => expect(status).toHaveBeenCalledWith('thread:p-chat', undefined, 50))
  })

  test('deduplicates OxeCode workspace and OxeChat project sharing the same rootPath, preferring passed workspaceId', async () => {
    const status = vi.fn(async () => ({ enabled: true, tasks: [], nextCursor: null }))
    Object.assign(window, {
      oxe: {
        app: { platform: 'win32' },
        delegation: { status, onChanged: vi.fn(() => () => undefined), control: vi.fn(), adopt: vi.fn() }
      }
    })
    useThreadStore.setState({
      projects: [makeProject('p1', 'OXESpace Chat', 'C:\\Repos\\oxespace')]
    })

    render(
      <DelegatedWorkDialog
        workspaces={[{ id: 'ws-1', name: 'OXESpace Code', rootPath: 'c:/repos/oxespace/' } as never]}
        workspaceId="thread:p1"
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const select = await screen.findByLabelText('Delegation project') as HTMLSelectElement
    expect([...select.options]).toHaveLength(1)
    expect(select.value).toBe('thread:p1')
  })

  test('starting/preparing thread task shows human provider "Claude", "Abrir conversa", keeps Cancel available, omits memoryEmpty, and humanizes errors', async () => {
    await changeLanguage('pt-BR')
    const task = makeTask({
      id: 't-prep',
      state: 'preparing',
      agentProfileId: 'builtin-agent-claude',
      surface: 'thread',
      destinationThreadId: undefined,
      paneId: undefined,
      includeMemory: true,
      knowledgeBundle: {
        version: 1, revision: 1, objective: 'Prep', acceptance: '', handoff: '', context: '',
        sources: [], createdAt: 1, sha256: 'a'.repeat(64)
      },
      recoveryActions: ['open'],
      error: "Error invoking remote method 'delegation:create': Error: not a git repository"
    })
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

    render(
      <DelegatedWorkDialog
        workspaces={[{ id: 'thread:proj-1', name: 'repo', rootPath: '/repo' } as never]}
        workspaceId="thread:proj-1"
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const card = (await screen.findByText('Audit delegation lifecycle')).closest('article')!
    expect(card.textContent).toContain('Claude')
    expect(card.textContent).not.toContain('builtin-agent-claude')
    expect(within(card).getByRole('button', { name: 'Abrir conversa' })).toBeDisabled()
    expect(within(card).queryByRole('button', { name: 'Abrir terminal' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Cancelar tarefa' })).toBeEnabled()
    expect(card.textContent).not.toContain('AI Memory foi pedida')
    expect(card.textContent).not.toContain('Error invoking remote method')
  })

  test('hides Reconnect on cancelled/approved tasks and when origin already matches task originPaneId or originThreadId', async () => {
    const cancelled = makeTask({ id: 't-cancel', objective: 'Cancelled task', state: 'cancelled', originPaneId: 'thread:other' })
    const sameOrigin = makeTask({ id: 't-same', objective: 'Same origin task', state: 'accepted', originPaneId: 'thread:th-current' })
    const otherOrigin = makeTask({ id: 't-other', objective: 'Other origin task', state: 'interrupted', originPaneId: 'thread:th-old', recoveryActions: ['open', 'resume', 'cancel'] })
    Object.assign(window, {
      oxe: {
        delegation: {
          status: vi.fn(async () => ({ enabled: true, tasks: [cancelled, sameOrigin, otherOrigin], nextCursor: null })),
          onChanged: vi.fn(() => () => undefined),
          control: vi.fn(async () => undefined),
          adopt: vi.fn(async () => undefined)
        }
      }
    })

    render(
      <DelegatedWorkDialog
        workspaces={[{ id: 'thread:proj-1', name: 'repo', rootPath: '/repo' } as never]}
        workspaceId="thread:proj-1"
        origin={{ kind: 'thread', id: 'th-current' }}
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const cancelledCard = (await screen.findByText('Cancelled task')).closest('article')!
    const sameCard = screen.getByText('Same origin task').closest('article')!
    const otherCard = screen.getByText('Other origin task').closest('article')!

    expect(within(cancelledCard).queryByRole('button', { name: /Reconnect/ })).toBeNull()
    expect(within(sameCard).queryByRole('button', { name: /Reconnect/ })).toBeNull()
    expect(within(otherCard).getByRole('button', { name: /Reconnect/ })).toBeInTheDocument()
  })
})

describe('D4 · Mission Control stepper, lazy details timeline & inline follow-up', () => {
  test('DelegationStepper renders all 5 stages with state indicators', () => {
    render(<DelegationStepper state="review" hasWorktree />)
    const stepper = screen.getByRole('list', { name: 'Delegated work' })
    const steps = within(stepper).getAllByRole('listitem')
    expect(steps).toHaveLength(5)
    expect(steps.map(el => el.getAttribute('data-step-status'))).toEqual(['done', 'done', 'done', 'active', 'pending'])
    expect(steps.map(el => el.textContent)).toEqual(['Preparing', 'Worktree', 'Working', 'Review', 'Approved'])
  })

  test('expanding details lazily fetches details(), renders diff badge + timeline, and inline follow-up calls delegation.message()', async () => {
    const user = userEvent.setup()
    const task = makeTask({ id: 't-live', state: 'accepted' })
    const detailsResult: DelegationTaskDetails = {
      task,
      diffSummary: { filesChanged: 3, insertions: 42, deletions: 7, summary: '3 files changed' },
      checkpoints: [{ cursor: 2, text: 'Tests green on auth module', createdAt: Date.UTC(2026, 9, 14, 10, 2) }],
      events: [
        { cursor: 3, taskId: 't-live', kind: 'agent-message', text: 'Ready for handoff', createdAt: 3 },
        { cursor: 3, taskId: 't-live', kind: 'agent-message', text: 'Ready for handoff', createdAt: 3 },
        { cursor: 5, taskId: 't-live', kind: 'origin-message', text: 'Next item', createdAt: 5, consumed: true },
        { cursor: 4, taskId: 't-other', kind: 'origin-message', text: 'Unrelated guidance', createdAt: 4 },
        { cursor: 1, taskId: 't-live', kind: 'created', text: 'Task queued', createdAt: Date.UTC(2026, 9, 14, 10, 1) },
        { cursor: 2, taskId: 't-live', kind: 'checkpoint', text: 'Tests green on auth module', createdAt: Date.UTC(2026, 9, 14, 10, 2) }
      ],
      receipts: [{ stage: 'worktree-ready', createdAt: Date.UTC(2026, 9, 14, 10, 0) }]
    }
    const details = vi.fn(async () => detailsResult)
    const message = vi.fn(async () => undefined)
    Object.assign(window, {
      oxe: {
        delegation: {
          status: vi.fn(async () => ({ enabled: true, tasks: [task], nextCursor: null })),
          onChanged: vi.fn(() => () => undefined),
          control: vi.fn(async () => undefined),
          adopt: vi.fn(async () => undefined),
          details,
          message
        }
      }
    })

    render(
      <DelegatedWorkDialog
        workspaces={[{ id: 'thread:proj-1', name: 'repo', rootPath: '/repo' } as never]}
        workspaceId="thread:proj-1"
        onClose={() => undefined}
        onOpen={async () => true}
      />
    )

    const card = (await screen.findByText('Audit delegation lifecycle')).closest('article')!
    expect(details).not.toHaveBeenCalled()

    await user.click(within(card).getByText('Session and handoff details'))
    await waitFor(() => expect(details).toHaveBeenCalledWith('thread:proj-1', 't-live'))

    expect(await within(card).findByText(/\+42 \/ -7/)).toBeInTheDocument()
    expect(within(card).getByText('Timeline & receipts')).toBeInTheDocument()
    expect(within(card).getAllByText('Ready for handoff')).toHaveLength(1)
    expect(within(card).getByText(/#5 · Acknowledged by recipient/)).toBeInTheDocument()
    expect(within(card).queryByText('Unrelated guidance')).toBeNull()
    expect(within(card).getByText(/→ Coordinator.*Recorded · #3/)).toBeInTheDocument()
    expect(within(card).getByText('Tests green on auth module')).toBeInTheDocument()
    expect(within(card).getByText('worktree-ready')).toBeInTheDocument()

    const input = within(card).getByPlaceholderText('Send guidance to the agent…')
    await user.type(input, 'Keep error codes localized')
    await user.click(within(card).getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(message).toHaveBeenCalledWith('thread:proj-1', 't-live', 'Keep error codes localized'))
    expect(await within(card).findByText('Keep error codes localized')).toBeInTheDocument()
  })
})

describe('D4 · BackgroundJobsPanel actionable delegated tab', () => {
  test('renders "0 tarefas delegadas" in pt-BR and dispatches oxe:open-delegations from Manage delegations', async () => {
    await changeLanguage('pt-BR')
    const user = userEvent.setup()
    const onOpenEvent = vi.fn()
    window.addEventListener(OPEN_DELEGATIONS_EVENT, onOpenEvent)
    try {
      useBackgroundStore.setState({ jobsByWorkspace: { 'ws-1': [] }, outputByJob: {}, expandedJobId: null })
      Object.assign(window, {
        oxe: {
          background: { list: vi.fn(async () => []) },
          delegation: {
            status: vi.fn(async () => ({ enabled: true, tasks: [], nextCursor: null })),
            onChanged: vi.fn(() => () => undefined)
          }
        }
      })

      render(<BackgroundJobsPanel workspaceId="ws-1" />)
      await user.click(screen.getByRole('button', { name: 'Trabalho delegado' }))
      expect(await screen.findByText('0 tarefas delegadas')).toBeInTheDocument()

      const manageBtn = screen.getByRole('button', { name: 'Gerenciar delegações' })
      await user.click(manageBtn)
      expect(onOpenEvent).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(OPEN_DELEGATIONS_EVENT, onOpenEvent)
    }
  })

  test('renders interactive action buttons per delegated card, human provider label, and selects destination thread on Open', async () => {
    const user = userEvent.setup()
    const select = vi.fn(async () => undefined)
    useThreadStore.setState({ select } as never)
    useBackgroundStore.setState({ jobsByWorkspace: { 'ws-1': [] }, outputByJob: {}, expandedJobId: null })
    const task = makeTask({
      id: 'task-bg-1',
      workspaceId: 'ws-1',
      agentProfileId: 'builtin-agent-codex',
      destinationThreadId: 'th-dest-9',
      state: 'interrupted',
      recoveryActions: ['open', 'resume', 'cancel']
    })
    Object.assign(window, {
      oxe: {
        background: { list: vi.fn(async () => []) },
        delegation: {
          status: vi.fn(async () => ({ enabled: true, tasks: [task], nextCursor: null })),
          onChanged: vi.fn(() => () => undefined),
          control: vi.fn(async () => undefined)
        }
      }
    })

    const onOpenDelegations = vi.fn()
    render(<BackgroundJobsPanel workspaceId="ws-1" onOpenDelegations={onOpenDelegations} />)
    await user.click(screen.getByRole('button', { name: /Delegated work/ }))

    const card = (await screen.findByText('Audit delegation lifecycle')).closest('article')!
    expect(card.textContent).toContain('Codex')
    expect(card.textContent).not.toContain('builtin-agent-codex')

    const buttons = within(card).getAllByRole('button')
    expect(buttons.length).toBeGreaterThanOrEqual(3)

    await user.click(within(card).getByRole('button', { name: 'Open' }))
    expect(select).toHaveBeenCalledWith('th-dest-9')

    await user.click(within(card).getByRole('button', { name: 'Details' }))
    expect(onOpenDelegations).toHaveBeenCalledWith({ workspaceId: 'ws-1', taskId: 'task-bg-1' })
  })
})

describe('D4 · Zero-overlap overlay z-index contract & DelegationNotice', () => {
  test('DelegationNotice, Approvals toast and ApprovalQueue stay strictly below --layer-modal (300)', () => {
    const noticeZ = evalLayerZIndex('src/components/Delegation/DelegationNotice.module.css', /\.notice\s*\{[^}]*\}/)
    const toastZ = evalLayerZIndex('src/components/Approvals/Approvals.module.css', /\.toast\s*\{[^}]*\}/)
    const queueZ = evalLayerZIndex('src/components/Approvals/ApprovalQueue.module.css', /\.viewport\s*\{[^}]*\}/)

    expect(noticeZ).toBeLessThan(300)
    expect(toastZ).toBeLessThan(300)
    expect(queueZ).toBeLessThan(300)
    expect(queueZ).toBeGreaterThan(noticeZ)
  })

  test('DelegationNotice renders optional title and branch when provided', () => {
    render(
      <DelegationNotice
        title="Refactor OAuth flow"
        branch="feature/oauth-refactor"
        onView={() => undefined}
        onDismiss={() => undefined}
      />
    )
    expect(screen.getByText('Refactor OAuth flow')).toBeInTheDocument()
    expect(screen.getByText('feature/oauth-refactor')).toBeInTheDocument()
  })
})
