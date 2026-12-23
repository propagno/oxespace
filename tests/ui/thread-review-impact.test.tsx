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
