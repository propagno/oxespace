import { describe, expect, it } from 'vitest'
import { applyThreadDelta } from '../src/store/threadDelta'
import type { ThreadDelta, ThreadEvent, ThreadSnapshot } from '../shared/types/thread'

const message = (id: string, text = id): ThreadEvent => ({ type: 'message', id, role: 'assistant', text })
const thread = { id: 't', status: 'idle' } as ThreadSnapshot['thread']
function base(events: ThreadEvent[], live: number, total = live): ThreadSnapshot {
  return { thread, events, page: { hasMore: false, total, live }, sync: { epoch: 'e', revision: 4 } }
}
const delta = (live: number, events: { seq: number; event: ThreadEvent }[]): Extract<ThreadDelta, { ok: true }> =>
  ({ ok: true, epoch: 'e', revision: 5, live, thread, events, turns: [], deliveries: {}, pendingRequests: [] })

describe('applyThreadDelta', () => {
  it('preserves the event vector on metadata or offscreen changes and copies on a visible edit', () => {
    const held = base([message('x98'), message('x99')], 100)
    Object.freeze(held.events)
    for (const changes of [[], [{ seq: 2, event: message('earlier') }]]) {
      const next = applyThreadDelta(held, delta(100, changes))
      expect(next?.events).toBe(held.events)
      expect(next?.sync?.revision).toBe(5)
    }
    const next = applyThreadDelta(held, delta(101, [{ seq: 99, event: message('updated') }, { seq: 100, event: message('appended') }]))
    expect(next?.events).not.toBe(held.events)
    expect(next?.events[0]).toBe(held.events[0])
    expect(next?.events).toEqual([message('x98'), message('updated'), message('appended')])
  })

  it('patches an event in place and appends new ones', () => {
    const merged = applyThreadDelta(base([message('a'), message('b')], 2), delta(3, [{ seq: 1, event: message('b', 'longer') }, { seq: 2, event: message('c') }]))
    expect(merged?.events.map(event => event.type === 'message' && event.text)).toEqual(['a', 'longer', 'c'])
    expect(merged?.page).toMatchObject({ total: 3, live: 3 })
    expect(merged?.sync).toEqual({ epoch: 'e', revision: 5 })
  })

  it('maps seq through the window tail when older events are not loaded', () => {
    // Window shows live seq 98 and 99 of 100.
    const merged = applyThreadDelta(base([message('x98'), message('x99')], 100, 100), delta(100, [{ seq: 99, event: message('x99', 'patched') }, { seq: 3, event: message('old') }]))
    expect(merged?.events.map(event => event.type === 'message' && event.text)).toEqual(['x98', 'patched'])
  })

  it('keeps imported native history in front of the live tail', () => {
    // total counts 2 native + 1 live; seq values of native events are negative and never in a delta.
    const merged = applyThreadDelta(base([message('n1'), message('n2'), message('l0')], 1, 3), delta(2, [{ seq: 0, event: message('l0', 'updated') }, { seq: 1, event: message('l1') }]))
    expect(merged?.events.map(event => event.type === 'message' && event.text)).toEqual(['n1', 'n2', 'updated', 'l1'])
    expect(merged?.page?.total).toBe(4)
  })

  it('rejects cross-host, cross-thread and ambiguous edits before publication', () => {
    const held = base([message('a')], 1)
    const patch = delta(1, [{ seq: 0, event: message('next') }])
    for (const invalid of [
      { ...patch, epoch: 'restarted' }, { ...patch, revision: 3 },
      { ...patch, thread: { ...thread, id: 'another' } },
      { ...patch, events: [...patch.events, ...patch.events] },
      ...[-1, 0.5, NaN].map(seq => ({ ...patch, events: [{ seq, event: message('invalid') }] }))
    ]) expect(applyThreadDelta(held, invalid)).toBeNull()
    expect(held.events).toEqual([message('a')])
  })

  it('does not let a repeated revision rewrite a newer timeline or duplicate an append', () => {
    const held = base([message('a')], 1)
    const first = delta(2, [{ seq: 1, event: message('b') }])
    const next = applyThreadDelta(held, first)!
    const replay = applyThreadDelta(next, first)
    expect(replay).toBeNull()
    expect(applyThreadDelta(next, delta(2, [{ seq: 1, event: message('stale') }]))).toBeNull()
    expect(applyThreadDelta(next, delta(2, []))?.events).toBe(next.events)
    expect(next.events).toEqual([message('a'), message('b')])
  })

  it('refuses a delta with a gap so the caller rereads', () => {
    expect(applyThreadDelta(base([message('a')], 1), delta(3, [{ seq: 2, event: message('c') }]))).toBeNull()
    expect(applyThreadDelta(base([message('a')], 1), delta(2, []))).toBeNull()
    expect(applyThreadDelta({ ...base([message('a')], 1), page: { hasMore: false, total: 1 } }, delta(1, []))).toBeNull()
  })
})
