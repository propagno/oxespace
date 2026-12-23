import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadSnapshot } from '../shared/types/thread'
import type { Workspace } from '../shared/types/workspace'
import { planExecution } from '../shared/threadPlanExecution'
import { activePlan } from '../src/components/Threads/ThreadDockPlan'
import { deriveThreadLiveActivity } from '../src/components/Threads/ThreadLiveActivity'
import { planOnlyTurn } from '../src/components/Threads/ThreadPlanOnlyHint'
import { ThreadView } from '../src/components/Threads/ThreadView'
import { changeLanguage } from '../src/i18n'
import { useAccountStore } from '../src/store/account.store'
import { useThreadStore } from '../src/store/thread.store'
import { useWorkspaceStore } from '../src/store/workspace.store'

vi.mock('../src/hooks/useGitBranch', () => ({
  useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null })
}))

function buildSnapshot(overrides: Partial<Omit<ThreadSnapshot, 'thread'>> & { thread?: Partial<ThreadSnapshot['thread']> } = {}): ThreadSnapshot {
  return {
    thread: {
      id: 'thread-plan',
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      rootPath: '/repo',
      provider: 'claude',
      title: 'Plan test',
      pinned: false,
      status: 'idle',
      nativeSessionId: 'native-1',
      createdAt: 1,
      updatedAt: 1,
      access: 'full-access',
      mode: 'plan',
      ...overrides.thread
    },
    events: overrides.events ?? [],
    ...(overrides.turns ? { turns: overrides.turns } : {}),
    ...(overrides.pendingRequests ? { pendingRequests: overrides.pendingRequests } : {})
  }
}

function mountThreadView(snapshot: ThreadSnapshot) {
  const api = {
    commands: vi.fn(async () => ({ commands: [] })),
    projects: vi.fn(async () => ({ projects: [], unavailable: [] })),
    list: vi.fn(async () => [snapshot.thread]),
    create: vi.fn(async () => snapshot),
    read: vi.fn(async () => snapshot),
    models: vi.fn(async () => ({ defaultModel: 'opus', models: [{ id: 'opus', label: 'Opus', description: '', efforts: ['medium'], defaultEffort: 'medium' }] })),
    configure: vi.fn(async () => snapshot),
    send: vi.fn(async () => {}),
    steer: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    approve: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
    pin: vi.fn(async () => {}),
    onChanged: vi.fn(() => () => {}),
    command: vi.fn(async () => ({ kind: 'applied' })),
    executePlan: vi.fn(async () => {}),
    turnFiles: vi.fn(async () => []),
    places: vi.fn(async () => ({ places: [], capped: false, refused: 0 })),
    onPlacesChanged: vi.fn(() => () => {}),
    collisions: vi.fn(async () => [])
  }
  Object.defineProperty(window, 'oxe', {
    configurable: true,
    value: {
      thread: api,
      clipboard: { writeText: vi.fn(async () => true) },
      agentAccount: { read: vi.fn(async () => ({ provider: 'claude', scopeId: 'test', state: 'connected', method: 'subscription', checkedAt: 1 })) }
    }
  })
  const workspace = { id: 'ws-1', name: 'Repo', rootPath: '/repo', panes: [] } as unknown as Workspace
  useAccountStore.setState({ scopes: {}, snapshots: {} })
  useWorkspaceStore.setState({ workspaces: [workspace] })
  useThreadStore.setState({
    threads: [snapshot.thread],
    projects: [{ projectId: 'proj-1', displayName: 'Repo', identityLabel: '/repo', hidden: false, contexts: [{ rootPath: '/repo', label: 'Repo' }] }],
    snapshot,
    selectedId: snapshot.thread.id,
    secondaryId: null,
    drafts: {},
    attachments: {}
  } as never)
  return render(<ThreadView workspace={workspace} />)
}

beforeEach(async () => {
  localStorage.clear()
  await changeLanguage('en')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Plan mode with background tasks and continuations', () => {
  it.each(['default', 'ask', 'plan'] as const)('does not offer execution for a %s turn without a plan', mode => {
    const snapshot = buildSnapshot({
      events: [
        { type: 'message', id: 'u1', role: 'user', text: 'Compare the options' },
        { type: 'message', id: 'a1', role: 'assistant', text: 'Here are five recommendations.', phase: mode === 'plan' ? 'intermediate' : 'final' },
        { type: 'completed', status: 'completed' }
      ],
      turns: [{ id: 'u1', sequence: 1, status: 'completed', configuration: { mode } }]
    })
    expect(planExecution(snapshot, 'u1')).toEqual({ available: false, reason: mode === 'plan' ? 'no-plan' : 'not-plan' })
    mountThreadView(snapshot)
    expect(screen.queryByRole('button', { name: /Run plan|Implement in Agent/i })).toBeNull()
  })

  it('blocks Run plan, Finished footer, and Proceed from Plan while background tasks are running, then restores Run plan after continuation completes', () => {
    const runningBg: ThreadEvent = {
      type: 'subagent',
      id: 'claude-tool:s1:t1',
      action: 'Background agent',
      state: 'running',
      receiverThreadIds: ['task-1'],
      agents: [{ threadId: 'task-1', status: 'running' }],
      prompt: 'OXESpace agents & providers',
      startedAt: Date.now() - 10_000
    }
    const eventsRunning: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Compare and plan' },
      runningBg,
      { type: 'message', id: 'a1', role: 'assistant', text: 'Waiting for background tasks.' },
      { type: 'completed', status: 'completed' }
    ]
    const snapRunning = buildSnapshot({
      thread: { background: { running: 1, since: Date.now() - 10_000 } },
      events: eventsRunning,
      turns: [{ id: 'u1', sequence: 1, status: 'completed', startedAt: 1_000, completedAt: 36_000, configuration: { model: 'opus', mode: 'plan' } }]
    })

    expect(planExecution(snapRunning, 'u1')).toEqual({ available: false, reason: 'running' })
    expect(planOnlyTurn({ ...snapRunning, thread: { ...snapRunning.thread, access: 'read-only' } }, 'u1')).toBe(false)

    mountThreadView(snapRunning)
    expect(screen.queryByRole('button', { name: 'Run plan' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Implement in Agent/i })).toBeNull()
    expect(document.querySelector('[data-ui="turn-footer"]')).toBeNull()
    cleanup()

    // Once background task finishes and a continuation turn completes, Run plan is available (not Proceed from Plan)
    // and the turn footer reflects the combined duration across the continuation.
    const eventsDone: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Compare and plan' },
      { ...runningBg, state: 'completed', completedAt: 120_000 },
      { type: 'message', id: 'a1', role: 'assistant', text: 'Waiting for background tasks.' },
      { type: 'completed', status: 'completed' },
      { type: 'message', id: 'a2', role: 'assistant', text: 'Final detailed plan.' },
      { type: 'completed', status: 'completed' }
    ]
    const snapDone = buildSnapshot({
      events: eventsDone,
      turns: [
        { id: 'u1', sequence: 1, status: 'completed', startedAt: 1_000, completedAt: 36_000, configuration: { model: 'opus', mode: 'plan' } },
        { id: 'cont-uuid-1', sequence: 2, status: 'completed', startedAt: 120_000, completedAt: 146_000, configuration: { model: 'opus', mode: 'plan' } }
      ]
    })

    expect(planExecution(snapDone, 'u1')).toEqual({ available: true })
    mountThreadView(snapDone)
    expect(screen.getByRole('button', { name: 'Run plan' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Implement in Agent/i })).toBeNull()
    expect(document.querySelector('[data-ui="turn-footer"]')?.textContent).toContain('2m 25s')
  })

  it('ignores <task-notification> user messages in activePlan and deriveThreadLiveActivity', () => {
    const plan: ThreadEvent = {
      type: 'plan',
      id: 'plan:1',
      steps: [{ label: 'Analyze', status: 'inProgress' }]
    }
    const taskNotice: ThreadEvent = {
      type: 'message',
      id: 'notice-1',
      role: 'user',
      text: '<task-notification><task-id>t1</task-id><status>completed</status><summary>Done</summary></task-notification>'
    }
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Build plan' },
      plan,
      { type: 'tool', id: 't-run', name: 'Bash', state: 'running', detail: 'npm test', startedAt: 1000 },
      taskNotice
    ]
    expect(activePlan(events)).toEqual(plan)
    const snap = buildSnapshot({ thread: { status: 'running' }, events })
    const live = deriveThreadLiveActivity(snap, 2000, false)
    expect(live?.label).toContain('npm test')
  })
})
