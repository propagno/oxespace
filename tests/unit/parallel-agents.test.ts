import { expect, it } from 'vitest'
import { parallelAgents } from '../../src/components/Threads/parallelAgentModel'
import type { ThreadEvent, ThreadSnapshot, ThreadSubagent } from '../../shared/types/thread'

function report(action: string, id: string, status: ThreadSubagent['status'], at: number): ThreadEvent {
  return { type: 'subagent', id: 'event-' + at, action, state: action === 'spawnAgent' ? 'completed' : 'running',
    agents: [{ threadId: id, status }], receiverThreadIds: [id], startedAt: at, signalAt: at }
}
function snapshot(...events: ThreadEvent[]): ThreadSnapshot {
  return { thread: { status: 'running' }, events } as ThreadSnapshot
}

it('keeps distinct running receivers after the Codex spawn action finishes', () => {
  const s = snapshot(report('spawnAgent', 'a', 'running', 10), report('wait', 'a', 'running', 12),
    report('spawnAgent', 'b', 'running', 13), report('Background command', 'shell', 'running', 14))
  expect(parallelAgents(s, 20)).toMatchObject([{ id: 'a', status: 'running', started: 10 }, { id: 'b', status: 'running' }])
  expect(parallelAgents(snapshot(), 20)).toEqual([])
})

it('keeps the original assignment and number when follow-ups change the order of activity', () => {
  const s = snapshot(
    { ...report('spawnAgent', 'a', 'running', 10), prompt: 'Review navigation' } as ThreadEvent,
    report('spawnAgent', 'b', 'running', 11),
    { ...report('sendInput', 'a', 'running', 12), prompt: 'Please continue' } as ThreadEvent
  )
  expect(parallelAgents(s, 20)).toMatchObject([
    { number: 1, id: 'a', task: 'Review navigation' },
    { number: 2, id: 'b' }
  ])
})

it('ignores stale reports and expires uncertain activity', () => {
  const s = snapshot(report('spawnAgent', 'a', 'running', 10), report('wait', 'a', 'completed', 20), report('wait', 'a', 'running', 15))
  expect(parallelAgents(s, 25)[0].status).toBe('completed')
  expect(parallelAgents(snapshot(report('spawnAgent', 'b', 'running', 10)), 9000000)[0].status).toBe('unknown')
})

it('separates pending input from active background tasks and stops counting after disconnect', () => {
  const s = snapshot(report('Background agent', 'a', 'running', 10), report('Background agent', 'b', 'running', 12))
  s.pendingRequests = [{ taskId: 'a', state: 'pending' }] as ThreadSnapshot['pendingRequests']
  expect(parallelAgents(s, 20).map(a => a.status)).toEqual(['waiting', 'running'])
  s.pendingRequests = []
  s.thread.status = 'interrupted'
  expect(parallelAgents(s, 30).map(a => a.status)).toEqual(['unknown', 'unknown'])
})

it('trusts recent individual signals while an idle background summary ages, never future events', () => {
  const state = snapshot(report('Background agent', 'old', 'running', 1),
    report('Background agent', 'current', 'running', 8_000_000),
    report('Background agent', 'future', 'running', 8_000_002))
  state.thread.status = 'idle'
  state.thread.background = { running: 3, since: 1 }
  expect(parallelAgents(state, 8_000_001).map(row => row.status)).toEqual(['unknown', 'running', 'unknown'])
  state.thread.status = 'interrupted'
  expect(parallelAgents(state, 8_000_001).every(row => row.status === 'unknown')).toBe(true)
})
