import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gallery from '../../src/components/Media/ThreadMediaGalleryContext'
import { markTailExtension } from '../../src/store/threadStreamIdentity'
import { changeLanguage } from '../../src/i18n'
import { ThreadTimelineEntry } from '../../src/components/Threads/ThreadTimelineEntry'
import { ThreadLiveActivity } from '../../src/components/Threads/ThreadLiveActivity'
import type { ThreadSnapshot } from '../../shared/types/thread'

const priorOxe = Object.getOwnPropertyDescriptor(window, 'oxe')

beforeEach(() => {
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: {} } })
})

afterEach(() => {
  cleanup()
  if (priorOxe) Object.defineProperty(window, 'oxe', priorOxe)
  else Reflect.deleteProperty(window, 'oxe')
  vi.useRealTimers()
})

function runningSnapshot(): ThreadSnapshot {
  const now = 10_000
  return {
    thread: {
      id: 'thread-motion',
      workspaceId: 'workspace',
      projectId: 'project',
      rootPath: '/project',
      provider: 'antigravity',
      nativeSessionId: 'native',
      title: 'Working',
      pinned: false,
      status: 'running',
      createdAt: now - 5_000,
      updatedAt: now,
      connection: { state: 'connected', attempt: 0, changedAt: now - 5_000, lastHeartbeatAt: now }
    },
    turns: [{ id: 'turn-1', sequence: 1, status: 'running', startedAt: now - 5_000, configuration: {} }],
    events: [
      { type: 'message', id: 'turn-1', role: 'user', text: 'Analyze this' },
      { type: 'activity', id: 'think-1', phase: 'reasoning', at: now - 4_000 }
    ]
  }
}

describe('ThreadLiveActivity OXESpace motion indicator', () => {
  it('shows a single compacting line, in both languages, without scanning the history on ticks', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const snapshot = runningSnapshot()
    const tool = { type: 'tool', id: 'c', name: 'contextCompaction', state: 'running', detail: '', startedAt: 8_000 } as const
    snapshot.events.unshift(...Array.from({ length: 10_001 }, (_, i) => ({
      type: 'message' as const, id: 'old-' + i, role: 'assistant' as const, text: 'old'
    })))
    snapshot.events.push(tool)
    const filter = vi.spyOn(snapshot.events, 'filter')
    const row = { event: tool, key: 'c', turnId: 'turn-1', turnEvents: snapshot.events, firstInTurn: false, lastInTurn: true }
    const view = render(<>
      <ThreadTimelineEntry row={row} snapshot={snapshot} running pending={false} viewMode="normal"
        pendingRequests={[]} quickReplies={[]} copiedMessageId={null} action={vi.fn()} runCommand={vi.fn()}
        onCopy={vi.fn()} onQuickReply={vi.fn()} onQuote={vi.fn()} onDraft={vi.fn()} onPermissions={vi.fn()} />
      <ThreadLiveActivity snapshot={snapshot} />
    </>)
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Compacting context')
    expect(view.container).not.toHaveTextContent('contextCompaction')
    expect(screen.getByLabelText('Step elapsed 2s')).toHaveTextContent('2s')
    filter.mockClear()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByLabelText('Step elapsed 3s')).toBeVisible()
    expect(filter).not.toHaveBeenCalled()
    try {
      await act(async () => { await changeLanguage('pt-BR') })
      expect(screen.getByRole('status')).toHaveTextContent('Compactando contexto')
    } finally {
      await act(async () => { await changeLanguage('en') })
    }
  })

  it('renders the animated OXESpace motion mark and live elapsed clock even during silent thinking periods in normal mode', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const { container } = render(
      <ThreadLiveActivity snapshot={runningSnapshot()} viewMode="normal" onCheckState={vi.fn()} />
    )

    const status = screen.getByRole('status')
    expect(status).toBeInTheDocument()
    expect(container.querySelector('[data-ui="oxespace-motion"]')).not.toBeNull()
    expect(status).not.toHaveTextContent(/5s/)
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent(/5s/)
  })

  it('reuses gallery membership only for proven text appends in the same turn', () => {
    const items = [{ eventId: 'old', turnId: 'old', source: 'tool' as const, id: 'image', name: 'pic.png',
      mediaUrl: '', thumbUrl: '', previewUrl: '', kind: 'image' as const }]
    const filter = vi.spyOn(items, 'filter')
    const mock = vi.spyOn(gallery, 'useThreadMediaGallery').mockReturnValue({
      threadId: 'thread-motion', items, openAt: vi.fn(), openItem: vi.fn(), refresh: vi.fn()
    })
    try {
      const snapshot = runningSnapshot()
      const first = { type: 'message' as const, role: 'assistant' as const, id: 'a', text: 'hi' }
      snapshot.events.push(first)
      const events = [...snapshot.events.slice(0, -1), { ...first, text: 'hi!' }]
      markTailExtension(snapshot.events, events)
      const view = render(<ThreadLiveActivity snapshot={snapshot} />)
      expect(filter).toHaveBeenCalled()
      filter.mockClear()
      view.rerender(<ThreadLiveActivity snapshot={{ ...snapshot, events }} />)
      expect(filter).not.toHaveBeenCalled()
      view.rerender(<ThreadLiveActivity snapshot={{ ...snapshot, events: events.slice() }} />)
      expect(filter).toHaveBeenCalled()
    } finally { mock.mockRestore() }
  })

  it('pauses offscreen motion without hiding status and releases the observer on completion', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const observe = vi.fn(), disconnect = vi.fn()
    const visibility = new Set<(shown: boolean) => void>()
    Object.defineProperty(window, 'oxe', { configurable: true, value: {
      thread: {},
      diagnostics: { onWindowVisible(listener: (shown: boolean) => void) {
        visibility.add(listener)
        return () => visibility.delete(listener)
      } }
    } })
    const show = (shown: boolean) => act(() => { visibility.forEach(listener => listener(shown)) })
    let intersect!: (shown: boolean) => void
    vi.stubGlobal('IntersectionObserver', class {
      observe = observe
      disconnect = disconnect
      constructor(cb: IntersectionObserverCallback) {
        intersect = shown => cb([{ isIntersecting: shown } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
    })
    try {
      const snapshot = runningSnapshot()
      const view = render(<ThreadLiveActivity snapshot={snapshot} />)
      const indicator = view.container.querySelector('[data-ui="live-activity"]')!
      expect(observe).toHaveBeenCalledWith(indicator)
      show(false)
      intersect(true)
      expect(indicator).toHaveAttribute('data-motion-paused')
      intersect(false)
      show(true)
      expect(indicator).toHaveAttribute('data-motion-paused')
      act(() => { vi.advanceTimersByTime(1000) })
      expect(indicator).toHaveAttribute('data-motion-paused')
      expect(screen.getByRole('status')).toHaveTextContent('Analyzing request')
      expect(indicator.querySelector('.thread-live-activity-tool')).toHaveTextContent('6s')
      intersect(true)
      expect(indicator).not.toHaveAttribute('data-motion-paused')
      expect(indicator.querySelector('[data-ui="oxespace-motion"]')).not.toBeNull()
      view.rerender(<ThreadLiveActivity snapshot={{ ...snapshot, thread: { ...snapshot.thread, status: 'idle' } }} />)
      expect(disconnect).toHaveBeenCalledOnce()
      expect(view.container.querySelector('[data-ui="live-activity"]')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('surfaces the active running tool target in normal mode during streaming', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const snapshot = runningSnapshot()
    snapshot.events.push({
      type: 'tool',
      id: 'write-1',
      name: 'Write',
      state: 'running',
      detail: JSON.stringify({ file_path: '/project/src/server.mjs' }),
      startedAt: 8_000
    })

    render(<ThreadLiveActivity snapshot={snapshot} />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent(/Editing files · server\.mjs/)
    expect(status).not.toHaveTextContent(/5s/)
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent('Turn · 5s')
    expect(document.querySelector('.thread-live-activity-tool')).toHaveAttribute('title', 'Step elapsed 2s')
  })
})
