import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadHistoryPage, ThreadSnapshot } from '../../shared/types/thread'
import { useThreadScrollAnchor } from '../../src/components/Threads/useThreadScrollAnchor'
import { useThreadStore } from '../../src/store/thread.store'
import { applyThreadDelta } from '../../src/store/threadDelta'

const id = 'retention'
const message = (n: number) => ({ type: 'message' as const, role: 'assistant' as const, id: String(n), text: 'Event ' + n })
const turn = (n: number) => ({ id: 'turn' + n, sequence: n * 3 + 100, configuration: {}, status: 'completed' as const })
const current = () => useThreadStore.getState().snapshot!
function setup(first = 0) {
  const snapshot: ThreadSnapshot = {
    thread: { id, workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'claude', title: id, pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1 },
    events: [message(first + 4)], turns: [turn(4)], turnWindow: 1, sync: { epoch: 'e', revision: 1 },
    page: { before: first + 4, hasMore: true, live: first + 5, total: 5 }
  }
  const history = vi.fn(async (_id: string, before: number): Promise<ThreadHistoryPage> => ({
    events: [message(before - 1)], turns: [turn(before - 1 - first)], total: 5,
    ...(before > first + 1 && { before: before - 1 }), hasMore: before > first + 1
  }))
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { history } } })
  useThreadStore.setState({ selectedId: id, snapshot, threads: [snapshot.thread], snapshotCache: {}, snapshotCacheOrder: [] })
  return history
}

async function readToStart() {
  for (let n = 0; n < 4; n++) expect(await useThreadStore.getState().loadEarlier(id)).toBe(1)
}

afterEach(() => {
  vi.useRealTimers()
  window.getSelection()?.removeAllRanges()
})

describe('reversible turn window', () => {
  it.each([0, -4])('releases only earlier rows and implicit owners, then reloads without gaps from %i', async first => {
    const history = setup(first)
    await readToStart()
    const all = current()
    expect(all.page?.hasMore).toBe(false)
    const live = first + 5
    const delta = applyThreadDelta(all, {
      ok: true, epoch: 'e', revision: 2, thread: all.thread, live: live + 1, events: [{ seq: live, event: message(live) }],
      turnsFromRevision: 1, turns: [turn(5)], deliveries: { turn5: { state: 'delivered', updatedAt: 1 } }, pendingRequests: []
    })!
    useThreadStore.setState({ snapshot: delta })
    useThreadStore.getState().releaseEarlier(id)
    expect(current().page).toEqual({ before: first + 2, total: 6, hasMore: true, live: live + 1 })
    expect(current().events).toEqual(delta.events.slice(2))
    expect(current().turns).toEqual(delta.turns!.slice(2))
    expect(current()).toBe(useThreadStore.getState().snapshotCache[id])
    expect(current().deliveries).toBe(delta.deliveries)
    expect(current().sync).toBe(delta.sync)
    for (let index = 0; index < 2; index++) await useThreadStore.getState().loadEarlier(id)
    expect(history).toHaveBeenNthCalledWith(5, id, first + 2, 50, 1)
    expect(current().events).toEqual(delta.events)
    expect(current().turns).toEqual(delta.turns)
  })

  it('discards an abandoned response even if the same conversation reopens before it resolves', async () => {
    const history = setup()
    let finish!: (page: ThreadHistoryPage) => void
    history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const abandoned = useThreadStore.getState().loadEarlier(id, controller.signal)
    controller.abort()
    const next = useThreadStore.getState().loadEarlier(id)
    finish({ events: [message(-999)], turns: [], total: 5, before: 3, hasMore: true })
    expect(await abandoned).toBe(0)
    expect(await next).toBe(1)
    expect(current().events).toEqual([message(3), message(4)])
  })

  it('counts only new live messages during a prepend and cancels the outstanding page on End', async () => {
    const history = setup()
    const before = current()
    let anchor!: ReturnType<typeof useThreadScrollAnchor>
    function Conversation({ snapshot }: { snapshot: ThreadSnapshot }) {
      anchor = useThreadScrollAnchor(snapshot, id)
      return <div ref={anchor.timeline} data-testid="timeline" {...anchor.timelineProps} />
    }
    const view = render(<Conversation snapshot={before} />)
    const el = view.getByTestId('timeline')
    Object.defineProperties(el, { clientHeight: { value: 50 }, scrollHeight: { value: 500 } })
    view.rerender(<Conversation snapshot={{ ...before }} />)
    anchor.following.current = false
    view.rerender(<Conversation snapshot={{ ...before, events: [message(3), message(4)], page: { ...before.page!, before: 3 } }} />)
    expect(anchor.newMessages).toBe(0)
    let finish!: (page: ThreadHistoryPage) => void
    history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let read!: Promise<void>
    act(() => { read = anchor.loadEarlier() })
    view.rerender(<Conversation snapshot={{ ...before, events: [message(3), message(4), message(5)], page: { before: 3, live: 6, total: 6, hasMore: true } }} />)
    expect(anchor.newMessages).toBe(1)
    act(() => anchor.scrollEnd())
    finish({ events: [message(2)], turns: [], total: 5, before: 2, hasMore: true })
    await act(async () => read)
    expect(current()).toBe(before)
    expect(anchor.historyFeedback).toBeNull()
    expect(anchor.loadingEarlier).toBe(false)
    view.unmount()
  })

  it('pins pages while reading, searching or selecting text and releases at the live end', async () => {
    setup()
    await readToStart()
    vi.useFakeTimers()
    function Conversation({ finding }: { finding: boolean }) {
      const anchor = useThreadScrollAnchor(current(), id, finding)
      return <div ref={anchor.timeline} data-testid="timeline" {...anchor.timelineProps}><p>Reading</p></div>
    }
    const view = render(<Conversation finding={true} />)
    const el = view.getByTestId('timeline')
    Object.defineProperties(el, { clientHeight: { value: 50 }, scrollHeight: { value: 500 } })
    el.scrollTop = 450
    act(() => vi.advanceTimersByTime(500))
    expect(current().events).toHaveLength(5)
    const selection = window.getSelection()!
    selection.selectAllChildren(view.getByText('Reading'))
    view.rerender(<Conversation finding={false} />)
    act(() => vi.advanceTimersByTime(500))
    expect(current().events).toHaveLength(5)
    el.scrollTop = 250
    selection.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
    act(() => vi.advanceTimersByTime(500))
    expect(current().events).toHaveLength(5)
    el.scrollTop = 450
    el.dispatchEvent(new Event('scroll'))
    act(() => vi.advanceTimersByTime(500))
    expect(current().events).toHaveLength(3)
    view.unmount()
  })
})
