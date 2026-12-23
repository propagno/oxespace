import { describe, expect, it } from 'vitest'
import { applyTails, extendTail, type LiveTails } from '../../src/store/threadLiveStream'
import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'

/** OXE-520: the window appends main's live chunks at their offset, and a read of main never moves the text back. */
const read = (text: string, extra: ThreadEvent[] = []): ThreadSnapshot => ({
  thread: { id: 't', status: 'running' } as ThreadSnapshot['thread'],
  events: [{ type: 'message', id: 'prompt', role: 'user', text: 'Explain' }, { type: 'message', id: 'answer', role: 'assistant', text }, ...extra]
})
const answer = (snapshot: ThreadSnapshot | null): string | undefined => {
  const event = snapshot?.events.find(value => value.type === 'message' && value.id === 'answer')
  return event?.type === 'message' ? event.text : undefined
}

describe('live text in the window (OXE-520)', () => {
  it('stops matching at the newest answer and ignores reused IDs in older turns', () => {
    const older = read('older').events[1]
    const snapshot = read('new')
    snapshot.events.unshift(older)
    const tails: LiveTails = new Map()
    extendTail(tails, { id: 'answer', at: 3, text: '!' })
    const next = applyTails(snapshot, tails)
    expect(next.settled).toEqual([])
    expect(next.snapshot?.events.at(-1)).toMatchObject({ text: 'new!' })
    expect(next.snapshot?.events[0]).toBe(older)
  })

  it('matches distinct answers even when an ID repeats between them', () => {
    const snapshot = read('one', [read('old').events[1], read('two').events[1]])
    snapshot.events[1] = { type: 'message', id: 'first', role: 'assistant', text: 'one' }
    const tails: LiveTails = new Map()
    for (const id of ['first', 'answer']) extendTail(tails, { id, at: 3, text: '!' })
    const next = applyTails(snapshot, tails).snapshot!
    expect(next.events.slice(1)).toMatchObject([{ text: 'one!' }, { text: 'old' }, { text: 'two!' }])
  })

  it('a live chunk is applied at its offset and survives an older read', () => {
    const tails: LiveTails = new Map(), ours = new WeakSet<ThreadEvent>()
    extendTail(tails, { id: 'answer', at: 5, text: ' wor' })
    extendTail(tails, { id: 'answer', at: 9, text: 'ld' })
    // An overlapping repeat adds nothing.
    extendTail(tails, { id: 'answer', at: 7, text: 'orl' })
    const first = applyTails(read('Hello'), tails, ours)
    expect(answer(first.snapshot)).toBe('Hello world')
    expect(first.snapshot?.events).toHaveLength(2)
    // Applying to its own result changes nothing and settles nothing.
    expect(applyTails(first.snapshot!, tails, ours)).toEqual({ snapshot: null, settled: [] })
    // An older read of main (main's write is behind) is extended again: the text does not move back.
    expect(answer(applyTails(read('Hello'), tails, ours).snapshot)).toBe('Hello world')
    expect(answer(applyTails(read('Hello wo'), tails, ours).snapshot)).toBe('Hello world')
    // A read that holds it all settles the tail.
    expect(applyTails(read('Hello world!'), tails, ours)).toEqual({ snapshot: null, settled: ['answer'] })
    // A chunk past what the window has (a gap) waits for the read; a message the window has not read is never added,
    // since incremental reads place events by position.
    const gap: LiveTails = new Map()
    extendTail(gap, { id: 'answer', at: 20, text: 'later' })
    extendTail(gap, { id: 'unread', at: 0, text: 'new message' })
    const waiting = applyTails(read('Hello'), gap, ours)
    expect(waiting.snapshot).toBeNull()
    expect(answer(applyTails(read('Hello'.padEnd(20, '.')), gap, ours).snapshot)).toBe('Hello'.padEnd(20, '.') + 'later')
    // Tool rows and the user's message are never touched.
    const withTool = read('Hello', [{ type: 'tool', id: 'answer', name: 'Read', state: 'running', detail: 'a.ts' }])
    const fresh: LiveTails = new Map()
    extendTail(fresh, { id: 'answer', at: 5, text: '!' })
    const extended = applyTails(withTool, fresh, ours).snapshot
    expect(answer(extended)).toBe('Hello!')
    expect(extended?.events[0]).toBe(withTool.events[0])
    expect(extended?.events[2]).toBe(withTool.events[2])
  })
})
