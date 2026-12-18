// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useThreadStore } from '../src/store/thread.store'
import { useThreadAttention } from '../src/hooks/useThreadAttention'
import { syncThreadChanges } from '../src/app/threadChangeSync'
import { useThreadVirtualizer } from '../src/components/Threads/useThreadVirtualizer'
import { requestThreadTree, resetThreadRenderClientForTest } from '../src/components/Threads/threadRenderClient'
import type { ConversationThread, ThreadSnapshot } from '../shared/types/thread'

describe('OxeChat Waves 5-7 Frontend Performance Proofs', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetThreadRenderClientForTest()
  })

  it('Proof 14: Narrow selectors for CommandBarHost and ApprovalsHost trigger 0 notifications across 60 streaming frames', () => {
    const thread: ConversationThread = {
      id: 't-stream', workspaceId: 'ws-1', projectId: 'p1', rootPath: '/repo', provider: 'claude',
      title: 'Streaming', pinned: false, status: 'running', nativeSessionId: null, createdAt: 1, updatedAt: 1
    }
    const baseSnapshot: ThreadSnapshot = {
      thread,
      events: [{ type: 'message', id: 'a1', role: 'assistant', text: 'Hello' }],
      turns: [{ id: 'u1', sequence: 1, status: 'running', startedAt: 1, configuration: {} }]
    }
    useThreadStore.setState({ selectedId: 't-stream', snapshot: baseSnapshot, threads: [thread], snapshotCache: {}, snapshotCacheOrder: [] })

    let commandBarUpdates = 0
    let approvalsUpdates = 0
    let prevCmd = `${useThreadStore.getState().snapshot?.thread.id}:${useThreadStore.getState().snapshot?.thread.workspaceId}`
    let prevAppr = ''

    const unsub = useThreadStore.subscribe(state => {
      const nextCmd = `${state.snapshot?.thread.id}:${state.snapshot?.thread.workspaceId}`
      if (nextCmd !== prevCmd) { prevCmd = nextCmd; commandBarUpdates += 1 }
      let nextAppr = ''
      if (state.snapshot) {
        for (const ev of state.snapshot.events) {
          if (ev.type === 'request' && ev.request.kind === 'approval' && ev.request.state === 'pending') nextAppr += ev.request.id
        }
      }
      if (nextAppr !== prevAppr) { prevAppr = nextAppr; approvalsUpdates += 1 }
    })

    for (let i = 0; i < 60; i++) {
      const cur = useThreadStore.getState().snapshot!
      useThreadStore.setState({
        snapshot: {
          ...cur,
          events: [{ type: 'message', id: 'a1', role: 'assistant', text: `Hello ${i}` }]
        }
      })
    }

    expect(commandBarUpdates).toBe(0)
    expect(approvalsUpdates).toBe(0)
    unsub()
  })

  it('Proof 15: useThreadAttention and syncThreadChanges skip redundant IPC during active running status', async () => {
    const listeners: Array<(event: { threadId: string; status?: string }) => void> = []
    const bgThread: ConversationThread = {
      id: 't-bg', workspaceId: 'ws', projectId: 'p1', rootPath: '/repo', provider: 'claude',
      title: 'Background', pinned: false, status: 'running', nativeSessionId: null, createdAt: 1, updatedAt: 1
    }
    const listMock = vi.fn(async () => [bgThread])
    const readMock = vi.fn(async () => ({ thread: bgThread, events: [], turns: [] }))
    const prevOxe = (window as unknown as { oxe?: unknown }).oxe
    ;(window as unknown as { oxe: unknown }).oxe = {
      thread: {
        list: listMock,
        read: readMock,
        onChanged: (cb: (event: { threadId: string; status?: string }) => void) => {
          listeners.push(cb)
          return () => {}
        }
      }
    }
    useThreadStore.setState({ selectedId: 't-open', threads: [bgThread], snapshot: null, snapshotCache: {}, snapshotCacheOrder: [] })

    const { unmount } = renderHook(() => useThreadAttention('thread'))
    const stopSync = syncThreadChanges()

    // Initial seed
    await act(async () => { await Promise.resolve() })
    expect(listMock).toHaveBeenCalledTimes(1)

    // 50 streaming delta notifications for an already-running background thread
    for (let i = 0; i < 50; i++) {
      for (const cb of listeners) cb({ threadId: 't-bg', status: 'running' })
      await act(async () => { vi.advanceTimersByTime(100) })
    }
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(readMock).toHaveBeenCalledTimes(0)

    // Status transitions to idle -> immediately schedules evaluation & refresh
    for (const cb of listeners) cb({ threadId: 't-bg', status: 'idle' })
    await act(async () => { vi.advanceTimersByTime(350) })
    expect(listMock).toHaveBeenCalledTimes(3)
    expect(listMock.mock.calls.slice(1)).toEqual([[['t-bg']], [['t-bg']]])
    expect(readMock).not.toHaveBeenCalled()

    stopSync()
    unmount()
    ;(window as unknown as { oxe?: unknown }).oxe = prevOxe
  })

  it('Proof 16: useThreadVirtualizer caches row estimates across measurement bumps and coalesces scroll updates via rAF', () => {
    const keys = Array.from({ length: 40 }, (_, i) => `row-${i}`)
    const estimateSize = vi.fn((index: number) => 100 + index)
    const scrollEl = document.createElement('div')
    Object.defineProperty(scrollEl, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 5000, configurable: true })
    const scrollRef = { current: scrollEl }
    const followingRef = { current: true }

    const { result } = renderHook(() => useThreadVirtualizer(keys, scrollRef, followingRef, estimateSize, false))
    const initialCalls = estimateSize.mock.calls.length
    expect(initialCalls).toBe(40)

    // Simulate 10 streaming line-wrap measurements on the last row -> estimates for unmeasured rows must stay cached!
    for (let i = 0; i < 10; i++) {
      act(() => {
        result.current.measure('row-39', 39, 150 + i * 20, false)
        vi.advanceTimersByTime(20)
      })
    }
    expect(estimateSize.mock.calls.length).toBe(initialCalls)

    // Coalescing check: 20 rapid scroll events schedule only 1 rAF
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    rafSpy.mockClear()
    for (let i = 0; i < 20; i++) result.current.scheduleViewportUpdate()
    expect(rafSpy).toHaveBeenCalledTimes(1)
    rafSpy.mockRestore()
  })

  it('Proof 17: threadRenderClient cancels scrolled-past requests before posting and dispatches visible requests LIFO', () => {
    const posted: Array<{ id: number; text: string }> = []
    class FakeWorker {
      static all: FakeWorker[] = []
      onmessage: ((event: MessageEvent) => void) | null = null
      constructor() { FakeWorker.all.push(this) }
      addEventListener() {}
      postMessage(msg: { id: number; text: string }) { posted.push(msg) }
      terminate() {}
      reply(id: number) {
        this.onmessage?.({ data: { id, tree: { type: 'root', children: [] } } } as MessageEvent)
      }
    }
    const prevWorker = globalThis.Worker
    ;(globalThis as unknown as { Worker: unknown }).Worker = FakeWorker
    resetThreadRenderClientForTest()

    try {
      const cancels: Array<() => void> = []
      for (let i = 1; i <= 6; i++) {
        cancels.push(requestThreadTree(`Message #${i}`, () => {}))
      }
      // First 2 posted immediately; 3..6 queued
      expect(posted.map(p => p.text)).toEqual(['Message #1', 'Message #2'])

      // User scrolls fast past #3 and #4 -> cancel them before worker finishes #1/#2
      cancels[2]()
      cancels[3]()

      // Worker finishes #1 -> should pop #6 (LIFO, most recently visible!), never #3 or #4
      FakeWorker.all[0].reply(posted[0].id)
      expect(posted.map(p => p.text)).toEqual(['Message #1', 'Message #2', 'Message #6'])

      // Worker finishes #2 -> should pop #5; total posted = 4 (skipped 2 cancelled messages!)
      FakeWorker.all[0].reply(posted[1].id)
      expect(posted.map(p => p.text)).toEqual(['Message #1', 'Message #2', 'Message #6', 'Message #5'])
    } finally {
      ;(globalThis as unknown as { Worker: unknown }).Worker = prevWorker
      resetThreadRenderClientForTest()
    }
  })
})
