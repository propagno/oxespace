import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../shared/types/thread'
import { deriveThreadLiveActivity } from '../src/components/Threads/ThreadLiveActivity'
import { liveTurnKey } from '../shared/threadStreaming'
import { startLiveText } from '../src/components/Threads/threadLiveText'
import { ThreadUsageRing } from '../src/components/Threads/ThreadUsageRing'
import { computeTurnWaterfall, formatWaterfallMs } from '../src/components/Threads/turnWaterfall'
import { changeLanguage } from '../src/i18n'
import { useThreadStore } from '../src/store/thread.store'

function makeSnapshot(id: string, status: ThreadSnapshot['thread']['status'] = 'running', events: ThreadEvent[] = []): ThreadSnapshot {
  return {
    thread: {
      id,
      workspaceId: 'ws-1',
      projectId: 'p-1',
      rootPath: '/repo',
      provider: 'antigravity',
      title: `Thread ${id}`,
      pinned: false,
      status,
      nativeSessionId: `native-${id}`,
      createdAt: 100,
      updatedAt: 100,
      model: 'gemini-4-neon',
      mode: 'default'
    },
    events,
    turns: [{ id: 'u1', sequence: 1, status: status === 'running' ? 'running' : 'completed', startedAt: 1_000, completedAt: status === 'running' ? undefined : 12_000, configuration: {} }],
    sync: { epoch: 'e1', revision: 1 },
    page: { total: events.length, live: events.length, hasMore: false }
  }
}

beforeEach(async () => {
  await changeLanguage('en')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('OxeChat Frontend Performance & Quality Proofs (Waves 1-4)', () => {
  it('reads a missing first answer once and keeps the server order when the row arrives', () => {
    const initial = useThreadStore.getState()
    const refresh = vi.fn(async () => {})
    const prompt: ThreadEvent = { type: 'message', id: 'u', role: 'user', text: 'hey' }
    const snapshot = makeSnapshot('live', 'running', [prompt])
    useThreadStore.setState({ selectedId: 'live', snapshot, secondaryId: null, refresh })
    let emit!: (event: ThreadStreamEvent) => void
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof emit) => { emit = cb; return () => {} } } })
    const stop = startLiveText(() => 1, () => {})
    try {
      for (let at = 0; at < 50; at++) emit({ threadId: 'live', owner: liveTurnKey(snapshot), chunks: [{ id: 'new', at, text: 'x' }] })
      expect(refresh).toHaveBeenCalledExactlyOnceWith('live')
      expect(useThreadStore.getState().snapshot).toBe(snapshot)
      useThreadStore.setState({ snapshot: makeSnapshot('live', 'running', [
        prompt, { type: 'message', role: 'assistant', id: 'new', text: '' }
      ]) })
      expect(useThreadStore.getState().snapshot?.events).toEqual([prompt,
        { type: 'message', role: 'assistant', id: 'new', text: 'x'.repeat(50) }])
    } finally {
      stop()
      vi.unstubAllGlobals()
      useThreadStore.setState(initial, true)
    }
  })

  it('batches a burst on a long history and isolates a switch before the next frame', () => {
    const history = Array.from({ length: 10_000 }, (_, i): ThreadEvent =>
      ({ type: 'message', id: String(i), role: 'assistant', text: 'old' }))
    const answer: ThreadEvent = { type: 'message', id: 'answer', role: 'assistant', text: '' }
    const a = makeSnapshot('long', 'running', [...history, answer])
    const b = makeSnapshot('other', 'running', [{ ...answer }])
    const initial = useThreadStore.getState()
    useThreadStore.setState({ selectedId: 'long', snapshot: a, secondaryId: null })
    let emit!: (event: ThreadStreamEvent) => void
    vi.stubGlobal('oxe', { thread: { onStream: (cb: typeof emit) => { emit = cb; return () => {} } } })
    const frames: Array<() => void> = []
    const stop = startLiveText(cb => frames.push(cb), () => {})
    try {
      for (let at = 0; at < 1000; at++) {
        emit({ threadId: 'long', owner: liveTurnKey(a), chunks: [{ id: 'answer', at, text: 'x' }] })
      }
      expect(frames).toHaveLength(1)
      frames.shift()!()
      const painted = useThreadStore.getState().snapshot!
      expect(painted.events.at(-1)).toMatchObject({ text: 'x'.repeat(1000) })
      expect(painted.events[0]).toBe(history[0])
      emit({ threadId: 'long', owner: liveTurnKey(a), chunks: [{ id: 'answer', at: 1000, text: 'private' }] })
      useThreadStore.setState({ selectedId: 'other', snapshot: b })
      emit({ threadId: 'other', owner: liveTurnKey(b), chunks: [{ id: 'answer', at: 0, text: 'Olá 🚀' }] })
      expect(frames).toHaveLength(1)
      frames.shift()!()
      expect(useThreadStore.getState().snapshot?.events.at(-1)).toMatchObject({ text: 'Olá 🚀' })
    } finally {
      stop()
      vi.unstubAllGlobals()
      useThreadStore.setState(initial, true)
    }
  })

  it('Proof 6: thread.store.refresh() preserves state.threads reference when sidebar metadata is unchanged', async () => {
    const base = makeSnapshot('t1', 'running', [{ type: 'message', id: 'u1', role: 'user', text: 'Hi' }])
    useThreadStore.setState({
      threads: [base.thread],
      selectedId: 't1',
      snapshot: base,
      snapshotCache: { t1: base },
      snapshotCacheOrder: ['t1']
    } as never)

    const updated = { ...base, thread: { ...base.thread, updatedAt: 999 }, sync: { epoch: 'e1', revision: 2 } }
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        thread: {
          read: vi.fn(async () => updated),
          readSince: vi.fn(async () => ({
            ok: true,
            epoch: 'e1',
            revision: 2,
            live: 2,
            thread: updated.thread,
            turns: updated.turns,
            deliveries: {},
            pendingRequests: [],
            events: [{ seq: 1, event: { type: 'message', id: 'a1', role: 'assistant', text: 'Hello' } }]
          }))
        }
      }
    })

    const beforeThreads = useThreadStore.getState().threads
    await useThreadStore.getState().refresh('t1')
    const afterThreads = useThreadStore.getState().threads
    expect(afterThreads).toBe(beforeThreads)
    expect(useThreadStore.getState().snapshot?.events).toHaveLength(2)
  })

  it('Proof 7: threadLiveText streams chunks at 60fps to secondary split-view thread as well as primary', () => {
    const primary = makeSnapshot('t1', 'idle', [{ type: 'message', id: 'u1', role: 'user', text: 'A' }])
    const secondary = makeSnapshot('t2', 'running', [
      { type: 'message', id: 'u2', role: 'user', text: 'B' },
      { type: 'message', id: 'a2', role: 'assistant', text: 'Hel' }
    ])
    useThreadStore.setState({
      threads: [primary.thread, secondary.thread],
      selectedId: 't1',
      secondaryId: 't2',
      snapshot: primary,
      snapshotCache: { t1: primary, t2: secondary },
      snapshotCacheOrder: ['t1', 't2']
    } as never)

    let onStream: ((ev: ThreadStreamEvent) => void) | undefined
    const setStreamTargets = vi.fn(async () => {})
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { thread: { setStreamTargets, onStream: (cb: (ev: ThreadStreamEvent) => void) => { onStream = cb; return () => {} } } }
    })

    let queuedFrame: (() => void) | null = null
    const stop = startLiveText(cb => { queuedFrame = cb; return 1 }, () => { queuedFrame = null })
    try {
      expect(setStreamTargets).toHaveBeenCalledWith([{ id: 't1', workspaceId: 'ws-1' }, { id: 't2', workspaceId: 'ws-1' }])
      onStream?.({ threadId: 't2', owner: liveTurnKey(secondary), chunks: [{ id: 'a2', at: 3, text: 'lo split!' }] })
      expect(queuedFrame).not.toBeNull()
      queuedFrame!()
      const secEvents = useThreadStore.getState().snapshotCache.t2?.events ?? []
      expect(secEvents.at(-1)).toMatchObject({ type: 'message', id: 'a2', text: 'Hello split!' })
      useThreadStore.setState({ secondaryId: null })
      expect(setStreamTargets).toHaveBeenLastCalledWith([{ id: 't1', workspaceId: 'ws-1' }])
    } finally {
      stop()
      expect(setStreamTargets).toHaveBeenLastCalledWith([])
    }
  })

  it('Proof 8: surfaces provider retry summaries in ThreadLiveActivity, computes Turn Waterfall, and flags 180k+ heavy context on 1M models', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Audit' },
      { type: 'activity', id: 'act-1', phase: 'preparing', at: 1_000 },
      { type: 'activity', id: 'act-2', phase: 'connecting', at: 1_350 },
      { type: 'turn-accepted', nativeTurnId: 'n1', at: 1_800 },
      { type: 'tool', id: 'tool-1', name: 'Read', state: 'completed', detail: 'a.ts', startedAt: 2_300, completedAt: 2_800 },
      { type: 'activity', id: 'act-retry', phase: 'connecting', at: 3_000, summary: 'API retry 2/3 (reconnecting in 4s)' }
    ]
    const snap = makeSnapshot('t-live', 'running', events)
    snap.thread.connection = { state: 'connected', attempt: 1, changedAt: 1_000 }

    const live = deriveThreadLiveActivity(snap, 3_500, false)
    expect(live?.label).toBe('API retry 2/3 (reconnecting in 4s)')

    const waterfall = computeTurnWaterfall(events, { id: 'u1', sequence: 1, status: 'completed', startedAt: 1_000, completedAt: 6_500, configuration: {} })
    expect(waterfall).toEqual({ prepMs: 350, connectMs: 450, firstActivityMs: 1_300, toolsMs: 500, totalMs: 5_500 })
    expect(formatWaterfallMs(350)).toBe('350 ms')
    expect(formatWaterfallMs(5_500)).toBe('5.5 s')

    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { agentCredits: { get: vi.fn(async () => null) }, thread: {} }
    })
    const { container } = render(
      <ThreadUsageRing
        provider="antigravity"
        idle
        threadId="t-live"
        context={{ usedTokens: 210_000, windowTokens: 1_000_000, percentage: 21, categories: [], capturedAt: 1_000, source: 'antigravity-usage' }}
      />
    )
    expect(container.querySelector('.thread-usage-ring')).toHaveAttribute('data-high', 'true')
  })
})
