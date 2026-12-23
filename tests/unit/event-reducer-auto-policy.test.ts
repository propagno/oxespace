import { describe, expect, it } from 'vitest'
import type { ConversationThread, ThreadEvent, ThreadRequest, ThreadSnapshot } from '../../shared/types/thread'
import { reduceThreadEvent } from '../../electron/main/services/conversation/kernel/event-reducer'

function baseSnapshot(events: ThreadEvent[] = []): ThreadSnapshot {
  const thread = {
    id: 't-policy-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    rootPath: '/repo',
    provider: 'claude',
    nativeSessionId: null,
    title: 'Full Access Run',
    pinned: false,
    access: 'full-access',
    status: 'running',
    generation: 1,
    createdAt: 1,
    updatedAt: 1
  } as ConversationThread
  return { thread, events, turns: [{ id: 'turn-1', status: 'running', startedAt: 1 }] }
}

const ctx = (pending = 1) => ({
  now: () => 100,
  pendingRequestCount: () => pending,
  invalidated: [],
  needsVerifiedDiff: false,
  needsCheckpoint: false
})

function makeRequest(overrides: Partial<ThreadRequest> = {}): ThreadRequest {
  return {
    id: 'req-1',
    kind: 'approval',
    state: 'pending',
    title: 'Run shell command',
    createdAt: 10,
    generation: 1,
    availableDecisions: ['accept', 'decline'],
    ...overrides
  } as ThreadRequest
}

describe('event-reducer auto-policy notification suppression', () => {
  it('keeps status running (no approval notification) when policy auto-allows or auto-denies a request', () => {
    const snapAllow = baseSnapshot()
    reduceThreadEvent(
      snapAllow,
      { type: 'request', id: 'req-1', request: makeRequest({ policy: { decision: 'allow', reasons: ['Full access'] } as ThreadRequest['policy'] }) },
      ctx(1)
    )
    expect(snapAllow.thread.status).toBe('running')

    // Paired legacy Claude `approval` event for the same auto-decided request must also keep status running
    reduceThreadEvent(
      snapAllow,
      { type: 'approval', id: 'req-1', title: 'Run shell command', detail: 'npm test' } as ThreadEvent,
      ctx(1)
    )
    expect(snapAllow.thread.status).toBe('running')

    const snapDeny = baseSnapshot()
    reduceThreadEvent(
      snapDeny,
      { type: 'request', id: 'req-2', request: makeRequest({ id: 'req-2', policy: { decision: 'deny', reasons: ['Rule deny'] } as ThreadRequest['policy'] }) },
      ctx(1)
    )
    expect(snapDeny.thread.status).toBe('running')
  })

  it('transitions to approval when policy requires asking the user, on questions, or when auto decision is unavailable', () => {
    const snapAsk = baseSnapshot()
    reduceThreadEvent(
      snapAsk,
      { type: 'request', id: 'req-ask', request: makeRequest({ id: 'req-ask', policy: { decision: 'ask', reasons: ['Confirm destructive'] } as ThreadRequest['policy'] }) },
      ctx(1)
    )
    expect(snapAsk.thread.status).toBe('approval')

    const snapQuestion = baseSnapshot()
    reduceThreadEvent(
      snapQuestion,
      { type: 'request', id: 'req-q', request: makeRequest({ id: 'req-q', kind: 'question', policy: undefined }) },
      ctx(1)
    )
    expect(snapQuestion.thread.status).toBe('approval')

    const snapUnavailable = baseSnapshot()
    reduceThreadEvent(
      snapUnavailable,
      {
        type: 'request',
        id: 'req-unavail',
        request: makeRequest({
          id: 'req-unavail',
          availableDecisions: ['decline'],
          policy: { decision: 'allow', reasons: ['Full access'] } as ThreadRequest['policy']
        })
      },
      ctx(1)
    )
    expect(snapUnavailable.thread.status).toBe('approval')
  })
})
