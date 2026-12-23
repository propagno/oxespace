import { computeTurnWaterfall } from '../src/components/Threads/turnWaterfall'
import { ThreadDeltaStream, streamPosition } from '../electron/main/services/conversation/thread-delta-stream'
import { validThreadEvent, MESSAGE_LIMIT } from '../shared/threadExecution'
import { describe, expect, it } from 'vitest'
import { reduceThreadEvent, type ReduceContext } from '../electron/main/services/conversation/kernel/event-reducer'
import type { ThreadSnapshot } from '../shared/types/thread'

const ctx = (over: Partial<ReduceContext> = {}): ReduceContext => ({
  now: () => 1000,
  pendingRequestCount: () => 0,
  invalidated: [],
  needsVerifiedDiff: false,
  needsCheckpoint: false,
  ...over
})
describe('execution contracts', () => {
  it('rejects unknown tags and unsafe offsets', () => {
    expect(validThreadEvent({ type: '__proto__' })).toBe(false)
    expect(validThreadEvent({ type: 'delta', id: 'a', text: 'x', offset: -1 })).toBe(false)
  })

  it('orders indexed deltas per turn, ignores redelivery, preserves UTF-16 boundaries and original size', () => {
    const s = snapshot(), stream = new ThreadDeltaStream(() => {}, () => 0)
    const push = (offset: number, text: string) => {
      const event = stream.ordered(s, { type: 'delta', id: 'm', offset, text }, streamPosition(s, 'm'))
      if (event) reduceThreadEvent(s, event, ctx())
    }
    push(2, 'cd')
    push(2, 'cd')
    push(0, 'ab')
    push(0, 'ab')
    expect(s.events.at(-1)).toMatchObject({ text: 'abcd' })
    push(4, 'x'.repeat(MESSAGE_LIMIT - 5) + '😀')
    const message = s.events.at(-1)
    expect(message).toMatchObject({ originalLength: MESSAGE_LIMIT + 1, textTruncated: true })
    expect(message?.type === 'message' && message.text.length).toBe(MESSAGE_LIMIT - 1)
  })

  it('isolates parallel tools and attempts, and settles only once', () => {
    const s = snapshot()
    const call = { type: 'tool', name: 'Read', state: 'running', id: 'id', detail: 'a' } as const
    for (const agentId of ['a','b']) reduceThreadEvent(s, { ...call, agentId }, ctx())
    reduceThreadEvent(s, { ...call, agentId: 'a', state: 'cancelled' }, ctx())
    reduceThreadEvent(s, { ...call, agentId: 'a', state: 'completed' }, ctx())
    reduceThreadEvent(s, { ...call, agentId: 'a', attempt: 2 }, ctx())
    reduceThreadEvent(s, { type: 'completed', status: 'interrupted' }, ctx())
    expect(s.events.filter(e => e.type === 'tool').map(e => e.state)).toEqual(['cancelled','unknown','unknown'])
    expect(reduceThreadEvent(s, { type: 'completed', status: 'completed' }, ctx())).toEqual({ save: null, before: [], after: [] })
  })
})

function snapshot(over: Partial<ThreadSnapshot> = {}): ThreadSnapshot {
  return {
    thread: { id: 't', workspaceId: 'w', projectId: 'p', rootPath: '/r', provider: 'codex', nativeSessionId: null, title: 'T', pinned: false, status: 'running', createdAt: 0, updatedAt: 0 },
    events: [{ type: 'message', id: 'turn-1', role: 'user', text: 'go' }],
    turns: [{ id: 'turn-1', operationId: 'op-1', sequence: 1, status: 'running', configuration: {} }],
    ...over
  } as ThreadSnapshot
}

const kinds = (effects: { kind: string }[]): string[] => effects.map(e => e.kind)

describe('reduceThreadEvent', () => {
  it('keeps acceptance and first nonblank text separate across compaction, steering and final replacement', () => {
    const s = snapshot()
    const turn = s.turns![0]
    turn.startedAt = 0
    s.events.push({ type: 'activity', phase: 'connecting', id: 'activity:turn-1:connecting', at: 100 })
    const accepted = reduceThreadEvent(s, { type: 'turn-accepted', nativeTurnId: 'n', at: 1000 }, ctx())
    expect(accepted.save?.eventsFrom).toBe(2)
    expect(turn.acceptedAt).toBe(1000)
    reduceThreadEvent(s, { type: 'turn-accepted', nativeTurnId: 'n', at: 1200 }, ctx())
    s.events.push({ type: 'tool', name: 'contextCompaction', id: 'c', state: 'completed', detail: '', startedAt: 1200, completedAt: 62200 },
      { type: 'message', role: 'user', id: 'steer', phase: 'steer', text: 'more' },
      { type: 'activity', phase: 'responding', id: 'responding', at: 62300 })
    reduceThreadEvent(s, { type: 'delta', id: 'a', text: ' ' }, ctx())
    const timing = { connectMs: 900, compactionMs: 61000, firstActivityMs: 1200 }
    expect(computeTurnWaterfall(s.events, turn)).toEqual(timing)
    reduceThreadEvent(s, { type: 'delta', id: 'a', text: 'yes' }, ctx({ now: () => 63500 }))
    reduceThreadEvent(s, { type: 'message', role: 'assistant', phase: 'final', id: 'a', text: 'yes' }, ctx({ now: () => 64000 }))
    const replay: ThreadSnapshot = JSON.parse(JSON.stringify(s))
    expect(computeTurnWaterfall(replay.events, replay.turns![0])).toEqual({ ...timing, firstTextMs: 63500 })
  })

  it('distinguishes a local ACP dispatch from a confirmed provider receipt', () => {
    const s = snapshot()
    s.thread.provider = 'antigravity'
    s.turns![0].startedAt = 100
    reduceThreadEvent(s, { type: 'turn-accepted', nativeTurnId: 'n', at: 900 }, ctx())
    expect(computeTurnWaterfall(s.events, s.turns![0])).toEqual({ dispatchMs: 800 })
    expect(s.turns![0].dispatchedAt).toBe(900)
    expect(s.turns![0].acceptedAt).toBeUndefined()
  })

  it('records a late acknowledgement once without regressing the operation to acknowledged', () => {
    const s = snapshot()
    s.turns![0].nativeId = 'n'
    const result = reduceThreadEvent(s, { type: 'turn-accepted', nativeTurnId: 'n', at: 900 }, ctx())
    expect(result.before).toEqual([])
    expect(s.turns![0].acceptedAt).toBe(900)
    expect(reduceThreadEvent(s, { type: 'turn-accepted', nativeTurnId: 'n', at: 950 }, ctx()).save).toBeNull()
    expect(s.turns![0].acceptedAt).toBe(900)
  })

  it('counts concurrent tools once and omits unknown historical text timings', () => {
    const s = snapshot()
    for (const start of [100, 300, 600]) s.events.push({ type: 'tool', id: String(start), name: 'Read', detail: '', state: 'completed', startedAt: start, completedAt: start + 400 })
    s.events.push({ type: 'message', id: 'old', role: 'assistant', text: 'done' })
    expect(computeTurnWaterfall(s.events, s.turns![0])).toEqual({ toolsMs: 900 })
  })

  it('projects consecutive unkeyed legacy results but ignores duplicate and foreign completions', () => {
    const s = snapshot({ turns: [], events: [] })
    const failure = { type: 'completed', status: 'failed', errorCode: 'usage' } as const
    reduceThreadEvent(s, failure, ctx())
    expect(reduceThreadEvent(s, failure, ctx())).toEqual({ save: null, before: [], after: [] })
    expect(reduceThreadEvent(s, { type: 'completed', status: 'completed', turnId: 'other' }, ctx()).save).toBeNull()
    expect(s.thread.lastFailureCode).toBe('usage')
    reduceThreadEvent(s, { type: 'completed', status: 'completed' }, ctx())
    expect(s.thread.lastFailureCode).toBeUndefined()
    expect(s.events).toHaveLength(2)
  })

  it('keeps the model the session reported, for the model chip', () => {
    const s = snapshot()
    reduceThreadEvent(s, { type: 'session', nativeSessionId: 'n-1', model: 'claude-fable-5-2' }, ctx())
    expect(s.thread).toMatchObject({ nativeSessionId: 'n-1', sessionModel: 'claude-fable-5-2' })
    // A later start that names no model does not erase what is known.
    reduceThreadEvent(s, { type: 'session', nativeSessionId: 'n-2' }, ctx())
    expect(s.thread).toMatchObject({ nativeSessionId: 'n-2', sessionModel: 'claude-fable-5-2' })
  })

  it('a completed turn settles running tools, releases ownership and drains the queue', () => {
    const s = snapshot()
    s.events.push({ type: 'tool', id: 'x', name: 'Bash', state: 'running', detail: 'make' })
    const r = reduceThreadEvent(s, { type: 'completed', status: 'completed' }, ctx())
    expect(s.events.find(e => e.type === 'tool')).toMatchObject({ state: 'unknown', completedAt: 1000 })
    expect(s.thread.status).toBe('idle')
    expect(s.turns![0]).toMatchObject({ status: 'completed', completedAt: 1000 })
    expect(kinds(r.before)).toEqual(['busy-delete', 'operation'])
    expect(r.before[1]).toMatchObject({ operationId: 'op-1', state: 'completed' })
    expect(kinds(r.after)).toEqual(['drain', 'refresh-context', 'memory-event'])
    expect(r.save).toMatchObject({ eventsFrom: 1, operationId: 'op-1' })
  })

  it('finalises instead of draining when a diff baseline or checkpoint is open', () => {
    const r = reduceThreadEvent(snapshot(), { type: 'completed', status: 'failed', error: 'boom' }, ctx({ needsCheckpoint: true }))
    expect(kinds(r.before)).toEqual(['busy-delete', 'finalizing-add', 'operation'])
    expect(r.before[2]).toMatchObject({ state: 'failed', error: 'boom' })
    expect(r.after[0]).toMatchObject({ kind: 'finalize', status: 'failed', turnId: 'turn-1', captureDiff: false })
  })

  it('a stopped turn with queued input pauses the queue instead of starting it', () => {
    const s = snapshot()
    s.thread.queue = [{ id: 'q', text: 'next', createdAt: 0, state: 'queued' }]
    reduceThreadEvent(s, { type: 'completed', status: 'interrupted' }, ctx())
    expect(s.thread.queuePause).toEqual({ reason: 'interrupted', since: 1000, turnId: 'turn-1' })
  })

  it('records invalidated requests and closes unresolved approvals when the turn ends', () => {
    const s = snapshot()
    s.events.push({ type: 'request', id: 'r', request: { id: 'r', nativeId: 'r', nativeMethod: 'm', kind: 'approval', title: 'A', generation: 1, createdAt: 0, state: 'pending' } })
    s.events.push({ type: 'approval', id: 'a', title: 'A', detail: '' })
    reduceThreadEvent(s, { type: 'completed', status: 'interrupted' }, ctx({ invalidated: [{ id: 'r', state: 'cancelled', resolvedAt: 5 }] }))
    expect(s.events.find(e => e.type === 'request')).toMatchObject({ request: { state: 'cancelled', resolution: 'interrupted', resolvedAt: 5 } })
    expect(s.events.some(e => e.type === 'request-resolved' && e.id === 'r')).toBe(true)
    expect(s.events.some(e => e.type === 'approval-resolved' && e.id === 'a')).toBe(true)
  })

  it('a resolved request returns the thread to running unless others are pending', () => {
    const s = snapshot()
    s.events.push({ type: 'request', id: 'r', request: { id: 'r', nativeId: 'r', nativeMethod: 'm', kind: 'approval', title: 'A', generation: 1, createdAt: 0, state: 'pending' } })
    s.thread.status = 'approval'
    reduceThreadEvent(s, { type: 'request-resolved', id: 'r', state: 'accepted', resolution: 'accepted' }, ctx({ pendingRequestCount: () => 0 }))
    expect(s.thread.status).toBe('running')
    expect(s.events.find(e => e.type === 'request')).toMatchObject({ request: { state: 'accepted', resolvedAt: 1000 } })
    reduceThreadEvent(s, { type: 'request-resolved', id: 'other', state: 'accepted' }, ctx({ pendingRequestCount: () => 2 }))
    expect(s.thread.status).toBe('approval')
  })

  // OXE-585: a background agent's prompt outlives its turn.
  it.each(['completed', 'failed', 'interrupted'] as const)('keeps child requests actionable after a %s parent until the last decision', status => {
    const s = snapshot()
    s.events.push({ type: 'request', id: 'bg', request: { id: 'bg', nativeId: 'bg', nativeMethod: 'can_use_tool:Bash', kind: 'approval', title: 'Run', generation: 1, createdAt: 0, state: 'pending', taskId: 'count' } })
    reduceThreadEvent(s, { type: 'completed', status }, ctx({ pendingRequestCount: () => 2 }))
    expect(s.thread.status).toBe('approval')
    expect(s.turns?.[0].status).toBe(status)
    expect(s.thread.lastTurnStatus).toBe(status)
    reduceThreadEvent(s, { type: 'request-resolved', id: 'another', state: 'resolved', resolution: 'declined' }, ctx({ pendingRequestCount: () => 1 }))
    expect(s.thread.status).toBe('approval')
    expect(s.events.find(e => e.type === 'request')).toMatchObject({ request: { state: 'pending' } })
    reduceThreadEvent(s, { type: 'request-resolved', id: 'bg', state: 'resolved', resolution: 'approved' }, ctx({ pendingRequestCount: () => 0 }))
    expect(s.thread.status).toBe(status === 'completed' ? 'idle' : status)
    reduceThreadEvent(s, { type: 'approval-resolved', id: 'bg' }, ctx({ pendingRequestCount: () => 0 }))
    expect(s.thread.status).toBe(status === 'completed' ? 'idle' : status)
    // A failed turn keeps saying so when a later prompt is answered.
    s.thread.status = 'failed'
    reduceThreadEvent(s, { type: 'request-resolved', id: 'other', state: 'cancelled', resolution: 'connection-lost' }, ctx({ pendingRequestCount: () => 0 }))
    expect(s.thread.status).toBe('failed')
  })

  it('merges a tool result into its call without losing the original name', () => {
    const s = snapshot()
    reduceThreadEvent(s, { type: 'tool', id: 'x', name: 'Bash', state: 'running', detail: 'ls', turnId: 'native-1' }, ctx())
    const r = reduceThreadEvent(s, { type: 'tool', id: 'x', name: 'Tool result', state: 'completed', detail: '', output: 'a' }, ctx())
    expect(s.events.filter(e => e.type === 'tool')).toEqual([expect.objectContaining({ name: 'Bash', detail: 'ls', state: 'completed', output: 'a' })])
    expect(s.turns![0].nativeId).toBe('native-1')
    expect(r.before).toContainEqual({ kind: 'operation', operationId: 'op-1', state: 'running' })
  })

  it('appends deltas to one assistant message', () => {
    const s = snapshot()
    reduceThreadEvent(s, { type: 'delta', id: 'm', text: 'Hel' }, ctx())
    const r = reduceThreadEvent(s, { type: 'delta', id: 'm', text: 'lo' }, ctx())
    expect(s.events.filter(e => e.type === 'message' && e.role === 'assistant')).toEqual([{ type: 'message', id: 'm', role: 'assistant', text: 'Hello' }])
    expect(r.save?.eventsFrom).toBe(1)
  })

  it('a provider continuation opens a turn and takes ownership once', () => {
    const s = snapshot({ turns: [{ id: 'turn-1', sequence: 1, status: 'completed', configuration: {} }] })
    s.thread.status = 'idle'
    const r = reduceThreadEvent(s, { type: 'continuation-started', id: 'c', at: 7 }, ctx())
    expect(s.turns).toHaveLength(2)
    expect(s.thread.status).toBe('running')
    expect(kinds(r.before)).toEqual(['busy-add'])
    const again = reduceThreadEvent(s, { type: 'continuation-started', id: 'c2', at: 8 }, ctx())
    expect(again.before).toEqual([])
    expect(s.turns).toHaveLength(2)
  })

  it('ignores turn acceptance and failure details that no longer apply', () => {
    const idle = snapshot({ turns: [{ id: 'turn-1', sequence: 1, status: 'completed', configuration: {} }] })
    expect(reduceThreadEvent(idle, { type: 'turn-accepted', nativeTurnId: 'n', at: 1 }, ctx()).save).toBeNull()
    expect(reduceThreadEvent(snapshot(), { type: 'failure-details', id: 'missing' }, ctx()).save).toBeNull()
  })

  it('configuration updates the thread and the running turn, and refreshes capabilities', () => {
    const s = snapshot()
    const r = reduceThreadEvent(s, { type: 'configuration', model: 'big', access: 'workspace-write' }, ctx())
    expect(s.thread).toMatchObject({ model: 'big', access: 'workspace-write' })
    expect(s.turns![0].configuration).toMatchObject({ model: 'big', access: 'workspace-write' })
    expect(kinds(r.before)).toEqual(['refresh-capabilities'])
  })

  it('configuration carries the mode an approved plan left the conversation in', () => {
    const s = snapshot()
    s.thread.mode = 'plan'
    reduceThreadEvent(s, { type: 'configuration', mode: 'default', confirmed: true }, ctx())
    expect(s.thread.mode).toBe('default')
    // A configuration that says nothing about the mode keeps it.
    s.thread.mode = 'plan'
    reduceThreadEvent(s, { type: 'configuration', model: 'big' }, ctx())
    expect(s.thread.mode).toBe('plan')
  })
})

describe('tool-call transitions in the reducer', () => {
  it('a late "running" report never revives a finished or settled call', () => {
    const s = snapshot()
    reduceThreadEvent(s, { type: 'tool', id: 'x', name: 'Bash', state: 'running', detail: 'make' }, ctx())
    reduceThreadEvent(s, { type: 'tool', id: 'x', name: 'Tool result', state: 'completed', detail: '', output: 'ok', completedAt: 50 }, ctx())
    reduceThreadEvent(s, { type: 'tool', id: 'x', name: 'Bash', state: 'running', detail: 'make' }, ctx())
    expect(s.events.find(e => e.type === 'tool')).toMatchObject({ state: 'completed', output: 'ok', completedAt: 50 })

    const u = snapshot()
    u.events.push({ type: 'tool', id: 'y', name: 'Bash', state: 'unknown', detail: 'x' })
    reduceThreadEvent(u, { type: 'tool', id: 'y', name: 'Bash', state: 'running', detail: 'x' }, ctx())
    expect(u.events.find(e => e.type === 'tool')).toMatchObject({ state: 'unknown' })
  })

  it('an unknown call can still learn its real outcome', () => {
    const s = snapshot()
    s.events.push({ type: 'tool', id: 'y', name: 'Bash', state: 'unknown', detail: 'x' })
    reduceThreadEvent(s, { type: 'tool', id: 'y', name: 'Tool result', state: 'failed', detail: '', exitCode: 2 }, ctx())
    expect(s.events.find(e => e.type === 'tool')).toMatchObject({ state: 'failed', exitCode: 2, name: 'Bash' })
  })
})
