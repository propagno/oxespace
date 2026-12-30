import { describe, expect, it, vi } from 'vitest'
import { reduceThreadEvent, type ReduceContext } from '../../electron/main/services/conversation/kernel/event-reducer'
import { streamPosition, ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'
import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../../shared/types/thread'
import { applyTails, extendTail, type LiveTails } from '../../src/store/threadLiveStream'
import { liveTurnKey } from '../../shared/threadStreaming'
import { observeThreadTiming, threadTiming } from '../../src/lib/threadTiming'
import { startLiveText, liveTextConsumers } from '../../src/components/Threads/threadLiveText'
import { useThreadStore } from '../../src/store/thread.store'

const ctx: ReduceContext = {
  now: () => 1, pendingRequestCount: () => 0, invalidated: [], needsVerifiedDiff: false, needsCheckpoint: false
}
const answer = (text: string): ThreadEvent => ({ type: 'message', role: 'assistant', id: 'm', text })
const prompt = (id: string): ThreadEvent => ({ type: 'message', role: 'user', id, text: 'go' })
function snapshot(id = 'B', text = ''): ThreadSnapshot {
  return {
    thread: { id: 't', status: 'running', workspaceId: 'w' } as ThreadSnapshot['thread'],
    turns: [{ id, sequence: 2, status: 'running', configuration: {} }],
    events: [prompt('old'), answer('old'), prompt(id), answer(text)]
  }
}

describe('stream ownership', () => {
  it('updates only the latest assistant row and never edits a final answer', () => {
    const s = snapshot('B', 'new')
    s.events.push({ type: 'message', role: 'user', phase: 'steer', id: 'extra', text: 'continue' })
    const tails: LiveTails = new Map()
    extendTail(tails, { id: 'm', at: 3, text: '!' })
    const live = applyTails(s, tails)
    expect(live.snapshot?.events[1]).toBe(s.events[1])
    expect(live.snapshot?.events[3]).toEqual(answer('new!'))
    s.events[3] = { type: 'message', role: 'assistant', phase: 'final', id: 'm', text: 'new' }
    expect(applyTails(s, tails)).toEqual({ snapshot: null, settled: ['m'] })
    expect(streamPosition(s, 'm')).toBe(-1)
  })

  it('waits for a new message after a prompt or a continuation without a prompt', () => {
    for (const boundary of [prompt('B'), { type: 'completed', status: 'completed' } as const,
      { type: 'activity', id: 'B', phase: 'responding', at: 2 } as const]) {
      const s = snapshot()
      s.events = [answer('old'), boundary]
      const tails: LiveTails = new Map()
      extendTail(tails, { id: 'm', at: 3, text: '!' })
      expect(applyTails(s, tails)).toEqual({ snapshot: null, settled: [] })
      expect(streamPosition(s, 'm')).toBe(0)
      reduceThreadEvent(s, { type: 'delta', id: 'm', text: 'new' }, ctx)
      expect(s.events).toEqual([answer('old'), boundary, answer('new')])
    }
  })

  it('rejects a delayed frame even if a new turn or generation reuses both message id and offset', () => {
    const prior = useThreadStore.getState()
    let send!: (event: ThreadStreamEvent) => void
    const frames: (() => void)[] = []
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof send) => { send = cb; return () => {} } } })
    const next = snapshot('B', 'two')
    next.thread.generation = 2
    useThreadStore.setState({ snapshot: next, secondaryId: null })
    const stop = startLiveText(cb => frames.push(cb), () => {})
    try {
      const chunks = [{ id: 'm', at: 3, text: ' stale' }]
      const otherTurn = snapshot('A')
      otherTurn.thread.generation = 2
      for (const owner of [undefined, liveTurnKey(otherTurn), liveTurnKey(snapshot('B'))]) {
        send({ threadId: 't', owner, chunks })
      }
      expect(frames).toHaveLength(0)
      expect(useThreadStore.getState().snapshot).toBe(next)
      send({ threadId: 't', owner: liveTurnKey(next), chunks: [{ id: 'm', at: 3, text: ' ok' }] })
      frames.shift()!()
      expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('two ok'))
    } finally {
      stop()
      useThreadStore.setState(prior, true)
      vi.unstubAllGlobals()
    }
  })

  it('isolates interleaved streams with identical turn and message IDs across rapid pane switches', () => {
    const prior = useThreadStore.getState()
    const frames: (() => void)[] = []
    const left = snapshot(), right = snapshot()
    right.thread = { ...right.thread, id: 'other' }
    let receive!: (event: ThreadStreamEvent) => void
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof receive) => { receive = cb; return () => {} } } })
    useThreadStore.setState({ selectedId: left.thread.id, snapshot: left, secondaryId: 'other',
      snapshotCache: { other: right }, drafts: { t: 'draft A', other: 'draft B' } })
    const stop = startLiveText(cb => frames.push(cb), () => {})
    try {
      for (let i = 0; i < 64; i++) {
        useThreadStore.getState().setActiveCell(i % 2 ? 'secondary' : 'primary')
        for (const target of [right, left]) {
          receive({ threadId: target.thread.id, owner: liveTurnKey(target),
            chunks: [{ id: 'm', at: i, text: target === right ? 'R' : 'L' }] })
        }
        if (i % 8 === 7) frames.shift()!()
      }
      const displayed = useThreadStore.getState()
      expect(displayed.snapshot?.events.at(-1)).toEqual(answer('L'.repeat(64)))
      expect(displayed.snapshotCache.other.events.at(-1)).toEqual(answer('R'.repeat(64)))
      expect(displayed.drafts).toEqual({ t: 'draft A', other: 'draft B' })
      expect(frames).toHaveLength(0)
    } finally {
      stop()
      useThreadStore.setState(prior, true)
      vi.unstubAllGlobals()
    }
  })

  it('does not wake the renderer for invalid or repeated chunks and still accepts overlap and history', () => {
    const prior = useThreadStore.getState()
    const frames: (() => void)[] = []
    const base = snapshot()
    let send!: (event: ThreadStreamEvent) => void
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof send) => { send = cb; return () => {} } } })
    useThreadStore.setState({ snapshot: base, secondaryId: null })
    const stop = startLiveText(cb => frames.push(cb), () => {})
    const write = (at: number, text: string) => send({ threadId: 't', owner: liveTurnKey(base), chunks: [{ id: 'm', at, text }] })
    try {
      write(-1, 'ignored')
      write(0, '')
      const invalidFrames = frames.length
      frames.shift()?.()
      write(0, 'Olá 🚀')
      frames.shift()!()
      const displayed = useThreadStore.getState().snapshot
      let replayFrames = 0
      for (let i = 0; i < 100; i++) {
        write(0, 'Olá 🚀')
        replayFrames += frames.length
        frames.shift()?.()
      }
      expect({ invalidFrames, replayFrames }).toEqual({ invalidFrames: 0, replayFrames: 0 })
      expect(useThreadStore.getState().snapshot).toBe(displayed)
      write(4, '🚀!')
      frames.shift()!()
      expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('Olá 🚀!'))
      useThreadStore.setState({ snapshot: snapshot('B', 'Olá ') })
      expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('Olá 🚀!'))
    } finally {
      stop()
      useThreadStore.setState(prior, true)
      vi.unstubAllGlobals()
    }
  })

  it('does not re-evaluate streaming targets on unrelated draft updates', () => {
    const prior = useThreadStore.getState()
    const primary = snapshot()
    const read = vi.fn(() => 'w')
    Object.defineProperty(primary.thread, 'workspaceId', { get: read })
    const setStreamTargets = vi.fn(async () => {})
    vi.stubGlobal('oxe', { thread: { setStreamTargets } })
    useThreadStore.setState({ snapshot: primary, secondaryId: null })
    const stop = startLiveText()
    try {
      read.mockClear()
      for (let i = 0; i < 100; i++) useThreadStore.getState().setDraft('t', String(i))
      expect(read).not.toHaveBeenCalled()
      for (let i = 0; i < 30; i++) useThreadStore.setState({ snapshot: snapshot() })
      expect(setStreamTargets).toHaveBeenCalledOnce()
      const other = snapshot()
      other.thread.id = 'split'
      useThreadStore.setState({ secondaryId: 'split', snapshotCache: { split: other } })
      expect(setStreamTargets).toHaveBeenLastCalledWith([{ id: 't', workspaceId: 'w' }, { id: 'split', workspaceId: 'w' }])
      const moved = { ...other, thread: { ...other.thread, workspaceId: 'w2' } }
      useThreadStore.setState({ snapshotCache: { split: moved } })
      expect(setStreamTargets).toHaveBeenLastCalledWith([{ id: 't', workspaceId: 'w' }, { id: 'split', workspaceId: 'w2' }])
    } finally {
      stop()
      useThreadStore.setState(prior, true)
      vi.unstubAllGlobals()
    }
  })

  it('drops stale buffered writes and frames on turnover, before merging the same ID', () => {
    let owner = 'A'
    const save = vi.fn(), publish = vi.fn()
    const stream = new ThreadDeltaStream(save, () => 0, () => owner)
    stream.setLive(publish)
    const delta = { type: 'delta', id: 'm', text: 'stale' } as const
    stream.push('t', delta, 1)
    owner = 'B'
    stream.flush('t')
    expect(publish).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    stream.push('t', delta, 1)
    owner = 'C'
    stream.push('t', { ...delta, text: 'next' }, 2)
    stream.flush('t')
    expect(publish).toHaveBeenCalledExactlyOnceWith('t', [{ id: 'm', at: 0, text: 'next' }], 'C')
    expect(save).toHaveBeenCalledExactlyOnceWith('t', { ...delta, text: 'next' }, 2)
  })

  it('drops an unpainted frame when the turn changes without an idle read', () => {
    const prior = useThreadStore.getState()
    let send!: (event: ThreadStreamEvent) => void
    let paint!: () => void
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof send) => { send = cb; return () => {} } } })
    useThreadStore.setState({ snapshot: snapshot('A', 'one'), secondaryId: null })
    const stop = startLiveText(run => { paint = run; return 1 }, () => {})
    try {
      send({ threadId: 't', owner: liveTurnKey(snapshot('A')), chunks: [{ id: 'm', at: 3, text: ' stale' }] })
      const next = snapshot('B', 'two')
      useThreadStore.setState({ snapshot: next })
      paint()
      expect(useThreadStore.getState().snapshot).toBe(next)
      send({ threadId: 't', owner: liveTurnKey(next), chunks: [{ id: 'm', at: 3, text: ' fresh' }] })
      paint()
      expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('two fresh'))
    } finally {
      stop()
      useThreadStore.setState(prior, true)
      vi.unstubAllGlobals()
    }
  })
})

describe('overlapping UTF-16 fragments', () => {
  it.each(['012345', '543210', '241503', '413025'])('reconstructs main and live text in order %s', order => {
    const text = 'ab🌵cdefghij'
    const ranges = [[0, 3], [2, 6], [4, 8], [7, 10], [7, 12], [4, 8]]
    const stream = new ThreadDeltaStream(() => {}, () => 0)
    const s = snapshot(), owner = s.turns![0], tails: LiveTails = new Map()
    for (const index of order) {
      const [offset, end] = ranges[Number(index)]
      const delta = { type: 'delta', id: 'm', offset, text: text.slice(offset, end) } as const
      const ready = stream.ordered(owner, delta, streamPosition(s, 'm'))
      if (ready) reduceThreadEvent(s, ready, ctx)
      extendTail(tails, { id: 'm', at: offset, text: delta.text })
    }
    expect(s.events.at(-1)).toEqual(answer(text))
    expect(applyTails(snapshot(), tails).snapshot?.events.at(-1)).toEqual(answer(text))
  })

  it('isolates gaps by turn and message, skipping only the persisted prefix', () => {
    const stream = new ThreadDeltaStream(() => {}, () => 0)
    const a = {}, b = {}
    const part = (owner: object, id: string, offset: number, text: string, length = 0) =>
      stream.ordered(owner, { type: 'delta', id, offset, text }, length)
    expect(part(a, 'm', 3, 'def')).toBeUndefined()
    expect(part(b, 'm', 0, 'abc')?.text).toBe('abc')
    expect(part(a, 'other', 0, 'abc')?.text).toBe('abc')
    expect(part(a, 'm', 1, 'bcde', 2)).toMatchObject({ offset: 2, text: 'cdef', originalLength: 4 })
    expect(part(a, 'm', 1, 'bcde', 6)).toBeUndefined()
    const s = snapshot('B', 'abc')
    reduceThreadEvent(s, { type: 'delta', id: 'm', offset: 1, text: 'bcdef' }, ctx)
    expect(s.events.at(-1)).toEqual(answer('abcdef'))
  })

  it('keeps disjoint tails while a history read fills the missing middle', () => {
    const tails: LiveTails = new Map()
    extendTail(tails, { id: 'm', at: 0, text: 'ab' })
    expect(extendTail(tails, { id: 'm', at: 4, text: 'ef' })).toBe(true)
    expect(extendTail(tails, { id: 'm', at: 5, text: 'f' })).toBe(false)
    expect(extendTail(tails, { id: 'm', at: 0, text: 'ab' })).toBe(false)
    expect(applyTails(snapshot(), tails).snapshot?.events.at(-1)).toEqual(answer('ab'))
    expect(applyTails(snapshot('B', 'abcd'), tails).snapshot?.events.at(-1)).toEqual(answer('abcdef'))
  })
})

describe('plan revisions', () => {
  const plan = (label: string, revision?: number): ThreadEvent =>
    ({ type: 'plan', id: 'p', steps: [{ label, status: 'pending' }], revision })

  it('records a higher revision with identical content and rejects stale or duplicate changes', () => {
    const s = snapshot()
    for (const revision of [1, 5]) expect(reduceThreadEvent(s, plan('current', revision), ctx).save).not.toBeNull()
    s.events.push({ type: 'message', role: 'user', id: 'task', text: '<task-notification>done</task-notification>' })
    for (const revision of [4, 5, 2, undefined, NaN]) expect(reduceThreadEvent(s, plan('old', revision), ctx).save).toBeNull()
    expect(s.events.at(-2)).toEqual(plan('current', 5))
  })

  it('restarts revisions in a new turn and keeps unversioned providers working', () => {
    const s = snapshot()
    s.events = [plan('prior', 10), { type: 'completed', status: 'completed' }]
    reduceThreadEvent(s, plan('new'), ctx)
    reduceThreadEvent(s, plan('second'), ctx)
    reduceThreadEvent(s, plan('update'), ctx)
    expect(reduceThreadEvent(s, plan('update'), ctx).save).toBeNull()
    expect(s.events[0]).toEqual(plan('prior', 10))
    expect(s.events.at(-1)).toEqual(plan('update'))
    reduceThreadEvent(s, plan('numbered', 1), ctx)
    expect(s.events.at(-1)).toEqual(plan('numbered', 1))
  })
})

it('releases hidden subscriptions and reconciles the displayed threads once after both visibility sources return', () => {
  const prior = useThreadStore.getState()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let send!: (event: ThreadStreamEvent) => void
  let visible!: (value: boolean) => void
  const frames: (() => void)[] = []
  const unsubscribe = vi.fn()
  const cancel = vi.fn()
  const refresh = vi.fn(async (id: string) => {
    if (id === 't') useThreadStore.setState({ snapshot: snapshot('B', 'hello!') })
  })
  const setStreamTargets = vi.fn(async () => {})
  vi.stubGlobal('oxe', {
    diagnostics: { onWindowVisible(cb: typeof visible) { visible = cb } },
    thread: { setStreamTargets, onStream(cb: typeof send) { send = cb; return unsubscribe } }
  })
  const next = snapshot('B', 'hello')
  const other = snapshot()
  other.thread.id = 'other'
  useThreadStore.setState({ snapshot: next, secondaryId: null, refresh })
  const stop = startLiveText(cb => frames.push(cb), cancel)
  try {
    const owner = liveTurnKey(next)
    const stale = send
    stale({ threadId: 't', owner, chunks: [{ id: 'm', at: 5, text: 'stale' }] })
    expect(frames).toHaveLength(1)
    visible(false)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
    expect(setStreamTargets).toHaveBeenLastCalledWith([])
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    visible(true)
    useThreadStore.setState({ secondaryId: 'other', snapshotCache: { other } })
    expect(refresh).not.toHaveBeenCalled()
    expect(setStreamTargets).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    visible(true)
    expect(refresh.mock.calls).toEqual([['t'], ['other']])
    expect(setStreamTargets).toHaveBeenLastCalledWith([{ id: 't', workspaceId: 'w' }, { id: 'other', workspaceId: 'w' }])
    stale({ threadId: 't', owner, chunks: [{ id: 'm', at: 6, text: 'stale' }] })
    frames.shift()!()
    expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('hello!'))
    send({ threadId: 't', owner, chunks: [{ id: 'm', at: 6, text: '!' }] })
    expect(frames).toHaveLength(1)
    frames.shift()!()
    expect(useThreadStore.getState().snapshot?.events.at(-1)).toEqual(answer('hello!!'))
  } finally {
    stop()
    hidden.mockRestore()
    useThreadStore.setState(prior, true)
    vi.unstubAllGlobals()
  }
})

it('shares presentation across panes, suspends a hidden host and reconciles on return', async () => {
  const prior = useThreadStore.getState()
  const host = document.createElement('div')
  const targets = vi.fn(async () => {})
  const refresh = vi.fn(async () => {})
  const unsubscribe = vi.fn()
  const stopTiming = observeThreadTiming(() => {})
  vi.stubGlobal('oxe', { thread: { setStreamTargets: targets, onStream: () => unsubscribe } })
  useThreadStore.setState({ snapshot: snapshot(), secondaryId: null, refresh })
  const first = startLiveText(undefined, undefined, host)
  const second = startLiveText(undefined, undefined, host)
  try {
    expect(liveTextConsumers()).toEqual({ mounted: 2, shown: 2 })
    expect(targets).toHaveBeenCalledOnce()
    host.classList.add('thread-host-hidden')
    await Promise.resolve()
    expect(targets).toHaveBeenLastCalledWith([])
    expect(unsubscribe).toHaveBeenCalledOnce()
    first()
    first()
    expect(liveTextConsumers()).toEqual({ mounted: 1, shown: 0 })
    host.classList.remove('thread-host-hidden')
    await Promise.resolve()
    expect(refresh).toHaveBeenCalledExactlyOnceWith('t')
    expect(targets).toHaveBeenCalledTimes(3)
    expect(threadTiming?.workCounts()).toMatchObject({ subscriptions: 2, suspensions: 1, resumedTargets: 1 })
  } finally {
    first()
    second()
    stopTiming()
    useThreadStore.setState(prior, true)
    vi.unstubAllGlobals()
  }
  expect(liveTextConsumers().mounted).toBe(0)
  expect(unsubscribe).toHaveBeenCalledTimes(2)
})
