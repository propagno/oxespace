import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { deriveThreadLiveActivity, ThreadLiveActivity } from '../../src/components/Threads/ThreadLiveActivity'
import { ThreadTurnTiming } from '../../src/components/Threads/ThreadTurnTiming'
import { useThreadViewModeStore } from '../../src/store/thread-view-mode.store'
import { changeLanguage } from '../../src/i18n'

// Lane Q (OXE 1.6.3): waiting for background work was four stacked pieces ("Waiting for 2 background tasks", a boxed
// native-looking "Stop waiting" on its own line, "Background work reported by the provider", a floating "Turn · 1m 33s").
// It is one quiet line now, its clock on it, its action a ghost button at its end; the provider sentence is a tooltip.
// A running turn says its last provider signal on screen only after a silent minute (OXE-532), the clock's tooltip before.

const subagent = (id: string, startedAt: number): ThreadEvent => ({ type: 'subagent', id, action: 'Background agent', state: 'running', receiverThreadIds: [id], agents: [{ threadId: id, status: 'running' }], prompt: `Review ${id}`, startedAt })

function waiting(now: number): ThreadSnapshot {
  return {
    thread: { id: 'thread', workspaceId: 'w', projectId: 'p', rootPath: '/repo', provider: 'claude', nativeSessionId: 'native', title: 'T3', pinned: false, status: 'idle', createdAt: now - 200_000, updatedAt: now - 100_000 },
    turns: [{ id: 'u1', sequence: 1, status: 'completed', startedAt: now - 240_000, completedAt: now - 100_000, configuration: {} }],
    events: [{ type: 'message', id: 'u1', role: 'user', text: 'Compare' }, subagent('a1', now - 93_000), subagent('a2', now - 60_000), { type: 'message', id: 'a', role: 'assistant', text: 'Both run in the background.' }, { type: 'completed', status: 'completed' }]
  } as unknown as ThreadSnapshot
}

function running(now: number, lastSignalAgo: number): ThreadSnapshot {
  return {
    thread: { id: 'thread', workspaceId: 'w', projectId: 'p', rootPath: '/repo', provider: 'claude', nativeSessionId: 'native', title: 'T3', pinned: false, status: 'running', createdAt: now - 5_000, updatedAt: now - 5_000,
      connection: { state: 'connected', attempt: 0, changedAt: now - 90_000, lastNativeSignalAt: now - lastSignalAgo } },
    turns: [{ id: 'u1', sequence: 1, status: 'running', startedAt: now - 90_000, configuration: {} }],
    events: [{ type: 'message', id: 'u1', role: 'user', text: 'Run checks' }, { type: 'tool', id: 't1', name: 'Bash', state: 'running', detail: 'npm test', startedAt: now - 3_000 }]
  } as unknown as ThreadSnapshot
}

beforeEach(async () => {
  await changeLanguage('en')
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { stopTask: vi.fn(async () => {}) } } })
})
afterEach(() => {
  cleanup()
  act(() => useThreadViewModeStore.setState({ mode: 'normal' }))
})

describe('Lane Q · the waiting line', () => {
  it.each(['normal', 'verbose'] as const)('(%s) waiting for background work is one line with a ghost Hide tracking', mode => {
    act(() => useThreadViewModeStore.setState({ mode }))
    const { container } = render(<ThreadLiveActivity snapshot={waiting(Date.now())} />)
    const card = container.querySelector<HTMLElement>('[data-ui="live-activity"]')!
    const line = card.querySelector<HTMLElement>('.thread-live-activity-main')!
    // Everything is on that one line: the spinner, the words with their clock, and the action at its end.
    expect(card.children).toHaveLength(1)
    expect(line.querySelector('[role="status"]')!.textContent).toBe('Waiting for 2 background tasks')
    expect(line.querySelector('.thread-live-activity-tool')).toHaveTextContent(/1m 3\ds/)
    const stop = line.querySelector<HTMLElement>('[data-ui="button"]')!
    expect(stop.textContent).toBe('Hide tracking')
    expect(stop.getAttribute('data-variant')).toBe('ghost')
    expect(line.lastElementChild).toBe(stop)
    // The provider sentence is a tooltip; no floating turn clock, no "last signal" line.
    expect(card.textContent).not.toContain('Background work reported by the provider')
    expect(line.querySelector('strong')!.getAttribute('title')).toContain('Background work reported by the provider')
    expect(card.textContent).not.toContain('Turn ·')
    expect(card.textContent).not.toMatch(/provider signal/)
  })

  it('a running turn says its last provider signal on screen only after a silent minute', () => {
    act(() => useThreadViewModeStore.setState({ mode: 'verbose' }))
    const { container, rerender } = render(<ThreadLiveActivity snapshot={running(Date.now(), 2_000)} />)
    const card = () => container.querySelector<HTMLElement>('[data-ui="live-activity"]')!
    expect(card().textContent).not.toContain('Last provider signal')
    expect(card().querySelector('time')!.getAttribute('title')).toContain('Last provider signal')
    rerender(<ThreadLiveActivity snapshot={running(Date.now(), 70_000)} />)
    expect(card().querySelector('.thread-live-activity-meta')!.textContent).toContain('Last provider signal')
  })

  it('the turn footer does not repeat pending background work', () => {
    const now = Date.now()
    const events = waiting(now).events
    const { container } = render(<ThreadTurnTiming turn={{ id: 'u1', sequence: 1, status: 'completed', startedAt: now - 242_000, completedAt: now - 100_000, configuration: {} }} events={events} />)
    expect(container.textContent).toContain('Finished')
    expect(container.textContent).not.toMatch(/background/i)
  })

  it('waiting for one background task names it by its description', () => {
    const now = Date.now()
    const snapshot = waiting(now)
    snapshot.events = snapshot.events.filter(event => !(event.type === 'subagent' && event.id === 'a2'))
    const { container } = render(<ThreadLiveActivity snapshot={snapshot} />)
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(/^Waiting for the background task: Review a1$/)
  })
})

describe('Background controls and live status', () => {
  function stoppable() {
    const snapshot = waiting(Date.now())
    snapshot.thread.capabilities = { features: { subagentLifecycle: { enabled: true } } } as NonNullable<ThreadSnapshot['thread']['capabilities']>
    return snapshot
  }

  it('collapses and restores locally without sending a stop or losing the accessible state', () => {
    render(<ThreadLiveActivity snapshot={waiting(Date.now())} />)
    fireEvent.click(screen.getByRole('button', { name: 'Hide tracking' }))
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'off')
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for 2 background tasks')
    expect(screen.queryByText(/Stop .*task/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show background work' }))
    expect(screen.queryByText(/Stop .*task/)).toBeNull()
    expect(window.oxe.thread!.stopTask).not.toHaveBeenCalled()
  })

  it('confirms distinct task IDs, supports cancellation, and surfaces the failed ID without leaking errors', async () => {
    const snapshot = stoppable()
    snapshot.events.push(subagent('a1', Date.now()))
    const stop = vi.mocked(window.oxe.thread!.stopTask!)
    stop.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('internal'))
    render(<ThreadLiveActivity snapshot={snapshot} />)
    const open = screen.getByRole('button', { name: 'Stop 2 tasks' })
    fireEvent.click(open)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('a1')
    expect(dialog).toHaveTextContent('a2')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(stop).not.toHaveBeenCalled()
    fireEvent.click(open)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stop 2 tasks' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('a2')
    expect(alert).not.toHaveTextContent(/internal|a1/)
    expect(stop.mock.calls).toEqual([['thread', 'a1'], ['thread', 'a2']])
  })

  it('rejects changed targets while confirmation is open', () => {
    const snapshot = stoppable()
    const { rerender } = render(<ThreadLiveActivity snapshot={snapshot} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop 2 tasks' }))
    rerender(<ThreadLiveActivity snapshot={{ ...snapshot, events: snapshot.events.filter(e => e.type !== 'subagent' || e.id !== 'a1') }} />)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stop 2 tasks' })).toBeDisabled()
    expect(window.oxe.thread!.stopTask).not.toHaveBeenCalled()
  })

  it('shows a summary-only background signal without fabricating a clock or targets', () => {
    const snapshot = stoppable()
    snapshot.events = []
    snapshot.thread.background = { running: 2, since: Date.now() - 30_000 }
    const { container } = render(<ThreadLiveActivity snapshot={snapshot} />)
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for 2 background tasks')
    expect(screen.queryByText(/Stop .*task/)).toBeNull()
    expect(container.querySelector('.thread-live-activity-tool')).toBeNull()
  })

  it('preserves command and elapsed time across steering', () => {
    const now = Date.now()
    const snapshot = running(now, 2_000)
    snapshot.events.push({ type: 'message', role: 'user', id: 'steer', phase: 'steer', text: 'Check output' })
    expect(deriveThreadLiveActivity(snapshot, now)).toMatchObject({ label: 'Running command: npm test', toolElapsed: '3s' })
  })

  it.each([
    ['running', 'Provider confirms execution is active'],
    ['completed', 'Provider reports completed'],
    ['unknown', 'Waiting for a confirmed provider update']
  ] as const)('presents a single provider observation for %s', async (state, expected) => {
    const snapshot = running(Date.now(), 70_000)
    snapshot.thread.provider = 'codex'
    snapshot.turns![0].nativeId = 'native-turn'
    window.oxe.thread!.observe = vi.fn(async () => ({ source: 'codex-app-server' as const, observedAt: Date.now(), state, detail: '' }))
    const { container } = render(<ThreadLiveActivity snapshot={snapshot} />)
    await waitFor(() => expect(window.oxe.thread!.observe).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(expected))
    const notice = screen.queryByText('Execution outcome is not confirmed. Your message was not resent.')
    expect(Boolean(notice)).toBe(state === 'unknown')
    expect(container.textContent?.split(expected)).toHaveLength(2)
    expect(container).not.toHaveTextContent('Execution may still be active.')
  })
})
