import { useApprovalsStore } from '../../src/components/Approvals/approvals.store'
import { mockRequest } from '../../src/components/Approvals/approvalsMock'
import { ApprovalQueueModal } from '../../src/components/Approvals/ApprovalQueue'
import { ThreadChangesPanel } from '../../src/components/Threads/ThreadChangesPanel'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadRequest, ThreadSnapshot } from '../../shared/types/thread'
import { ApprovalsHost } from '../../src/components/Approvals/ApprovalsHost'
import { useOpenRequest } from '../../src/components/Approvals/openRequest'
import { ThreadDockRequests } from '../../src/components/Threads/ThreadDockRequests'
import { ThreadRowAttention } from '../../src/components/Threads/ThreadRowAttention'
import { useThreadStore } from '../../src/store/thread.store'

afterEach(() => {
  cleanup()
  useOpenRequest.getState().close()
  vi.restoreAllMocks()
})

it.each(['sidebar', 'dock', 'requests', 'queue'])('reviews a reversible critical command from the %s before answering the correct conversation', async source => {
  const user = userEvent.setup()
  const respond = vi.fn(async () => {})
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { respond } } })
  const request: ThreadRequest = {
    id: 'req', nativeId: 'native', nativeMethod: 'item/commandExecution/requestApproval',
    kind: 'approval', title: 'Inspect resources', command: 'Get-Process', generation: 1, createdAt: 1,
    state: 'pending', availableDecisions: ['accept', 'cancel'],
    policy: { decision: 'ask', reasons: [], risk: 'high', level: 'orange' },
    impact: { where: '/project', affects: { count: null, unit: 'files' }, reversible: true, risk: 'medium',
      kind: 'command', text: 'Get-Process', lang: 'shell' }
  }
  const snapshot: ThreadSnapshot = {
    thread: { id: 'chat', workspaceId: 'ws', projectId: 'p', rootPath: '/project', provider: 'codex',
      title: 'Test', pinned: false, nativeSessionId: null, status: 'approval', createdAt: 1, updatedAt: 1 },
    events: [{ type: 'request', id: request.id, request }]
  }
  const other = { ...snapshot, thread: { ...snapshot.thread, id: 'other' } }
  if (source === 'dock') {
    snapshot.pendingRequests = [request]
    snapshot.events = []
  }
  useThreadStore.setState({ selectedId: 'chat', snapshot, snapshotCache: source === 'queue' ? {} : { other }, refresh: vi.fn(async () => {}) })
  if (source === 'queue') render(<ApprovalQueueModal onClose={vi.fn()} />)
  else if (source === 'requests') render(<ThreadChangesPanel snapshot={snapshot} panel="requests" onClose={vi.fn()} />)
  else render(<><ApprovalsHost />{source === 'sidebar'
    ? <ThreadRowAttention request={{ threadId: 'chat', workspaceId: 'ws', threadTitle: 'Test', requestId: request.id,
      kind: 'approval', title: request.title, createdAt: 1, generation: 1, impact: request.impact }} onOpen={vi.fn()} />
    : <ThreadDockRequests snapshot={snapshot} pendingRequests={[request]} waiting={1} pending={false} action={vi.fn()} />}</>)
  if (source !== 'queue') await user.click(screen.getByRole('button', { name: 'See impact' }))
  const dialog = await screen.findByRole('dialog')
  expect(respond).not.toHaveBeenCalled()
  const decision = source === 'sidebar' ? 'decline' : 'accept'
  await user.click(within(dialog).getByRole('button', { name: decision === 'accept' ? 'Approve' : 'Deny' }))
  await waitFor(() => expect(respond).toHaveBeenCalledWith('chat', 'req', { decision }))
  expect(respond).toHaveBeenCalledTimes(1)
})

it('routes a paginated request to the opened thread despite matching ids in another chat and the app', async () => {
  const user = userEvent.setup()
  const respondPending = vi.fn(async () => ({ ok: true }))
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { respondPending } } })
  const make = (id: string, generation: number): ThreadSnapshot => ({
    thread: { id, workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'codex',
      title: id, pinned: false, nativeSessionId: null, status: 'approval', createdAt: 0, updatedAt: 1 },
    events: [],
    pendingRequests: [{ id: 'same', nativeId: '1', nativeMethod: 'command', kind: 'approval', state: 'pending',
      title: 'Confirm ' + id, generation, createdAt: generation, command: 'npm test' }]
  })
  const first = make('One', 2)
  const second = make('Two', 3)
  const app = mockRequest({ id: 'same', allowDelayMs: 2000, risk: 'critical' })
  useThreadStore.setState({ snapshot: first, snapshotCache: { Two: second }, refresh: vi.fn(async () => {}) })
  useApprovalsStore.setState({ queue: [app] })
  const close = vi.fn()
  try {
    render(<ApprovalQueueModal onClose={close} initialSelectedId="same" initialThreadId="Two" />)
    expect(screen.getAllByRole('option')).toHaveLength(3)
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Confirm Two')
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(respondPending).toHaveBeenCalledExactlyOnceWith({
      threadId: 'Two', generation: 3, requestId: 'same', response: { decision: 'accept' }
    })
    await user.click(screen.getByRole('option', { name: /App/ }))
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    await user.keyboard('a')
    expect(respondPending).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Review in the original dialog' }))
    expect(close).toHaveBeenCalledOnce()
    expect(useApprovalsStore.getState().queue).toEqual([app])
  } finally {
    useApprovalsStore.getState().reset()
    useThreadStore.setState({ snapshot: null, snapshotCache: {} })
  }
})
