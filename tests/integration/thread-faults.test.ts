import { describe, expect, it } from 'vitest'
import { settleVolatileThreadSnapshot } from '../../electron/main/services/conversation/thread-recovery.service'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { backgroundSummary } from '../../shared/threadBackground'

function runningSnapshot(): ThreadSnapshot {
  return {
    thread: {
      id: 'thread', workspaceId: 'workspace', projectId: 'project', rootPath: '/repo', provider: 'codex',
      nativeSessionId: 'native', title: 'Fault fixture', pinned: false, status: 'approval', cliActive: true,
      createdAt: 1, updatedAt: 1, generation: 7,
      queue: [{ id: 'queue', operationId: 'queue-op', text: 'Next', createdAt: 2, state: 'sending' }]
    },
    turns: [{ id: 'turn', operationId: 'turn-op', sequence: 1, startedAt: 2, status: 'running', configuration: {} }],
    events: [
      { type: 'message', id: 'turn', role: 'user', text: 'Work' },
      { type: 'tool', id: 'tool', name: 'command', state: 'running', detail: 'npm test', files: [{ path: 'a.ts', kind: 'update', source: 'native-patch', state: 'running' }] },
      { type: 'request', id: 'request', request: { id: 'request', nativeId: 'native-request', nativeMethod: 'approve', kind: 'approval', title: 'Approve', generation: 7, createdAt: 2, state: 'pending' } },
      { type: 'approval', id: 'approval', title: 'Approve', detail: 'command' },
      { type: 'subagent', id: 'agent', action: 'spawn', state: 'running', receiverThreadIds: ['child'], agents: [{ threadId: 'child', status: 'running' }] },
      { type: 'turn-diff', id: 'diff', turnId: 'native-turn', files: [{ path: 'b.ts', kind: 'add', source: 'native-patch', state: 'running' }] }
    ]
  }
}

describe('Thread fault corpus', () => {
  it('settles replayed approvals and requests exactly once even after a second restart', () => {
    const snapshot = runningSnapshot()
    snapshot.events.push(...structuredClone(snapshot.events.filter(e => e.type === 'request' || e.type === 'approval')))
    settleVolatileThreadSnapshot(snapshot, 'restart', 99)
    settleVolatileThreadSnapshot(snapshot, 'restart', 100)
    expect(snapshot.events.filter(e => e.type === 'request-resolved')).toHaveLength(1)
    expect(snapshot.events.filter(e => e.type === 'approval-resolved')).toHaveLength(1)
    expect(snapshot.events.filter(e => e.type === 'completed')).toHaveLength(1)
  })

  it.each(['restart', 'shutdown'] as const)('settles every volatile phase after %s without replaying queue delivery', cause => {
    const snapshot = runningSnapshot()
    settleVolatileThreadSnapshot(snapshot, cause, 99)
    expect(snapshot.thread).toMatchObject({ status: 'interrupted', cliActive: false, queue: [{ state: 'unknown' }] })
    expect(snapshot.thread.providerObservation).toMatchObject({ state: 'unknown', source: 'unavailable', observedAt: 99 })
    expect(snapshot.turns?.[0]).toMatchObject({ status: 'interrupted', completedAt: 99 })
    expect(snapshot.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool', state: 'unknown', completedAt: 99 }),
      expect.objectContaining({ type: 'request-resolved', id: 'request', state: 'cancelled' }),
      expect.objectContaining({ type: 'approval-resolved', id: 'approval' }),
      expect.objectContaining({ type: 'subagent', state: 'interrupted', completedAt: 99 }),
      expect.objectContaining({ type: 'completed', status: 'interrupted' })
    ]))
    const diff = snapshot.events.find(event => event.type === 'turn-diff')
    expect(diff?.type === 'turn-diff' ? diff.files[0].state : undefined).toBe('unknown')
  })

  // OXE-585: an idle conversation whose background agent was still running when OXESpace went away.
  it('ends a background task left running and clears the background summary after a restart', () => {
    const snapshot = runningSnapshot()
    snapshot.thread.status = 'idle'
    snapshot.thread.cliActive = false
    snapshot.events = snapshot.events.filter(e => e.type === 'message')
    snapshot.events.push({ type: 'completed', status: 'completed' })
    snapshot.thread.background = { running: 1, since: 5 }
    snapshot.turns![0].status = 'completed'
    snapshot.events.push({ type: 'subagent', id: 'claude-task:native:count', action: 'Background agent', state: 'running', prompt: 'Count lines of notes.txt',
      receiverThreadIds: ['count'], agents: [{ threadId: 'count', status: 'running' }], startedAt: 5, signalAt: 6 })
    settleVolatileThreadSnapshot(snapshot, 'restart', 99)
    const task = snapshot.events.find(event => event.type === 'subagent' && event.id === 'claude-task:native:count')
    expect(task).toMatchObject({ state: 'interrupted', completedAt: 99, agents: [{ threadId: 'count', status: 'interrupted', message: 'Task ended because OXESpace restarted.' }] })
    expect(snapshot.events.some(event => event.type === 'subagent' && (event.state === 'running' || event.state === 'unknown'))).toBe(false)
    expect(snapshot.thread.background).toBeUndefined()
    expect(snapshot.thread.status).toBe('idle')
    expect(snapshot.thread.providerObservation).toBeUndefined()
    expect(backgroundSummary(snapshot.events, 100)).toBeUndefined()
  })
})
