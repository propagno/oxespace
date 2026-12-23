import { markTailExtension } from '../src/store/threadStreamIdentity'
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadSnapshot } from '../shared/types/thread'
import { BACKGROUND_TRUST_MS, backgroundSummary } from '../shared/threadBackground'
import { activePlan, ThreadDockPlan } from '../src/components/Threads/ThreadDockPlan'
import { deriveThreadLiveActivity } from '../src/components/Threads/ThreadLiveActivity'
import { ThreadMessageRow } from '../src/components/Threads/ThreadMessageRow'
import { ThreadBackgroundTaskList, ThreadSubagentActivity } from '../src/components/Threads/ThreadSubagentActivity'
import { parallelAgents } from '../src/components/Threads/parallelAgentModel'
import { buildThreadTimeline, summarizeThreadEvents } from '../src/components/Threads/threadTimelineModel'
import { threadTurnPresentation } from '../src/components/Threads/threadTurnPresentation'

afterEach(() => { cleanup(); vi.useRealTimers() })

const progress = { type: 'message', id: 'p', role: 'assistant', phase: 'intermediate', text: 'Inspecting files' } as const
const done = { type: 'completed', status: 'completed' } as const

it.each([true, false])('keeps explicit commentary visible without final controls (completion marker %s)', completed => {
  const events = completed ? [progress, done] : [progress]
  expect(threadTurnPresentation(events).finalMessageId).toBeUndefined()
  expect(summarizeThreadEvents(events).lastMessage).toBeUndefined()
  const view = render(<ThreadMessageRow event={progress} turnEvents={events} snapshot={null} running={false}
    pending={false} copied={false} quickReplies={[{ label: 'Continue', value: 'continue' }]}
    action={vi.fn()} onCopy={vi.fn()} onQuickReply={vi.fn()} />)
  expect(screen.getByText(progress.text)).toBeVisible()
  expect(view.container.querySelector('.is-final-response, [data-action="copy"], .thread-quick-replies')).toBeNull()
})

it('prefers an explicit final to late commentary and keeps unclassified replay support', () => {
  const final = { ...progress, id: 'answer', phase: 'final' } as const
  const legacy = { ...progress, id: 'legacy', phase: undefined }
  const events = [final, progress, legacy, done]
  expect(threadTurnPresentation(events).finalMessageId).toBe('answer')
  expect(summarizeThreadEvents(events).lastMessage).toBe(final)
  expect(threadTurnPresentation([legacy, done]).finalMessageId).toBe('legacy')
  expect(threadTurnPresentation([final, { type: 'completed', status: 'failed' }]).finalMessageId).toBeUndefined()
})

const task: Extract<ThreadEvent, { type: 'subagent' }> = {
  type: 'subagent', id: 'job', action: 'Background agent', state: 'running',
  agents: [{ threadId: 'child', status: 'running' }], receiverThreadIds: ['child']
}
const snapshot = (event: ThreadEvent) => ({ thread: { status: 'idle', background: { running: 1, since: 100 } }, events: [event] } as ThreadSnapshot)

it('never renews a missing clock on read and honors a pending request', () => {
  const state = snapshot(task)
  for (const now of [100, BACKGROUND_TRUST_MS + 100]) {
    expect(backgroundSummary([task], now)).toBeUndefined()
    expect(deriveThreadLiveActivity(state, now)).toBeNull()
    expect(parallelAgents(state, now)[0].status).toBe('unknown')
  }
  state.pendingRequests = [{ taskId: 'child', state: 'pending' }] as ThreadSnapshot['pendingRequests']
  expect(parallelAgents(state, BACKGROUND_TRUST_MS + 100)[0].status).toBe('waiting')
})

it('keeps the last receiver signal for a later untimed report without extending its lifetime', () => {
  const state = snapshot({ ...task, action: 'spawnAgent', state: 'completed', signalAt: 0 })
  state.thread.status = 'running'
  state.events.push({ ...task, id: 'update', action: 'wait' })
  expect(parallelAgents(state, 10)[0]).toMatchObject({ status: 'running', signal: 0 })
  expect(parallelAgents(state, BACKGROUND_TRUST_MS)[0].status).toBe('unknown')
})

it('shows each untimed receiver initially and expires only the unconfirmed activity', () => {
  vi.useFakeTimers()
  const event: typeof task = { ...task, action: 'spawnAgent', agents: [
    { threadId: 'child', status: 'running' }, { threadId: 'done', status: 'completed' }, { threadId: 'error', status: 'failed' }
  ] }
  const view = render(<ThreadSubagentActivity event={event} compact />)
  const signals = () => Array.from(view.container.querySelectorAll('[data-ui="status-signal"]'), node => node.getAttribute('data-state'))
  expect(signals()).toEqual(['working', 'done', 'failed'])
  expect(view.container.querySelector('time')).toBeNull()
  act(() => { vi.advanceTimersByTime(30_000) })
  view.rerender(<ThreadSubagentActivity event={{ ...event }} compact />)
  expect(signals()).toEqual(['working', 'done', 'failed'])
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(signals()).toEqual(['unconfirmed', 'done', 'failed'])
  view.rerender(<ThreadSubagentActivity event={{ ...event, signalAt: Date.now() }} compact />)
  expect(signals()).toEqual(['working', 'done', 'failed'])
})

it('freezes historical duration at the last signal while preserving the provider stop action', () => {
  vi.useFakeTimers()
  const signalAt = Date.now() - BACKGROUND_TRUST_MS
  const event = { ...task, startedAt: signalAt - 5000, signalAt }
  const view = render(<ThreadBackgroundTaskList events={[event]} onStop={vi.fn()} />)
  expect(view.container.querySelector('.thread-task-state')).toHaveTextContent('Not confirmed')
  expect(screen.getByRole('button', { name: 'Stop Background agent' })).toBeEnabled()
  expect(view.container.querySelector('time')).toHaveTextContent('5s')
  act(() => { vi.advanceTimersByTime(2000) })
  expect(view.container.querySelector('time')).toHaveTextContent('5s')
  expect(backgroundSummary([event])).toBeUndefined()
})

it('accepts a signal between shared ticks without trusting a future timestamp', () => {
  vi.useFakeTimers()
  const now = Date.now()
  const mounted = render(<ThreadBackgroundTaskList events={[{ ...task, signalAt: now }]} />)
  act(() => { vi.advanceTimersByTime(100) })
  mounted.rerender(<ThreadBackgroundTaskList events={[{ ...task, signalAt: now + 100 }]} />)
  expect(mounted.container.querySelector('[data-group="running"] [data-state="running"]')).toBeTruthy()
  mounted.rerender(<ThreadBackgroundTaskList events={[{ ...task, signalAt: now + 5000 }]} />)
  expect(mounted.container.querySelector('[data-group="unknown"] [data-state="unknown"]')).toBeTruthy()
})

it('rechecks an idle clock after a backward time adjustment', () => {
  vi.useFakeTimers()
  const now = Date.now()
  vi.setSystemTime(now + 5000)
  const first = render(<ThreadBackgroundTaskList events={[{ ...task, signalAt: now }]} />)
  first.unmount()
  vi.setSystemTime(now)
  const view = render(<ThreadBackgroundTaskList events={[{ ...task, signalAt: now - BACKGROUND_TRUST_MS + 500 }]} />)
  expect(view.container.querySelector('[data-group="running"] [data-state="running"]')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(1000) })
  expect(view.container.querySelector('[data-group="unknown"] [data-state="unknown"]')).toBeTruthy()
})

it('uses a real heartbeat without a start time, then expires it without another event', () => {
  vi.useFakeTimers()
  const now = Date.now()
  const signalAt = now - BACKGROUND_TRUST_MS + 500
  const event = { ...task, signalAt }
  expect(backgroundSummary([event], now)).toEqual({ running: 1, since: signalAt })
  expect(deriveThreadLiveActivity(snapshot(event), now)?.taskIds).toEqual(['child'])
  expect(parallelAgents(snapshot(event), now)[0].status).toBe('running')
  const view = render(<ThreadBackgroundTaskList events={[event]} />)
  expect(view.container.querySelector('[data-group="running"] [data-state="running"]')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(1000) })
  expect(view.container.querySelector('[data-group="unknown"] [data-state="unknown"]')).toBeTruthy()
  expect(backgroundSummary([event], now + 500)).toBeUndefined()
  expect(deriveThreadLiveActivity(snapshot(event), now + 500)).toBeNull()
  expect(parallelAgents(snapshot(event), now + 500)[0].status).toBe('unknown')
  expect(event.state).toBe('running')
})

it('keeps the highest revision in place across older and duplicate plan replays', () => {
  const plan = (revision: number, label: string): ThreadEvent => ({
    type: 'plan', id: 'steps', revision, steps: [{ label, status: 'inProgress' }]
  })
  const latest = plan(5, 'Latest')
  const events = [plan(1, 'First'), progress, latest, plan(3, 'Old'), plan(5, 'Duplicate')]
  expect(buildThreadTimeline(events)[0].events).toEqual([latest, progress])
  expect(activePlan(events)).toBe(latest)
  expect(activePlan([...events, { type: 'plan', id: 'steps', revision: 6, steps: [{ label: 'Done', status: 'completed' }] }, latest])).toBeNull()
  expect(events).toHaveLength(5)
  const view = render(<ThreadDockPlan events={[events[0], progress]} />)
  view.rerender(<ThreadDockPlan events={[latest, progress]} />)
  expect(screen.getByTestId('thread-dock-plan')).toHaveTextContent('Latest')
  const next = plan(1, 'Next turn')
  expect(activePlan([...events, { type: 'message', id: 'next', role: 'user', text: 'Next' }, next])).toBe(next)
})

it('reuses only text-tail candidates, rechecks expiry and drops completed tasks on snapshot replacement', () => {
  const running = { ...task, startedAt: 100 }
  const initial = snapshot(running)
  const answer = { type: 'message', id: 'reply', role: 'assistant', text: 'ok' } as const
  initial.events.push(answer)
  const next = { ...initial, events: [running, { ...answer, text: 'ok!' }] }
  markTailExtension(initial.events, next.events)
  expect(deriveThreadLiveActivity(initial, 110)?.taskIds).toEqual(['child'])
  expect(deriveThreadLiveActivity(next, 120)?.taskIds).toEqual(['child'])
  expect(deriveThreadLiveActivity(next, 100 + BACKGROUND_TRUST_MS)).toBeNull()
  const done = { ...initial, thread: { ...initial.thread, background: undefined },
    events: [{ ...running, state: 'completed' as const }, answer] }
  expect(deriveThreadLiveActivity(done, 150)).toBeNull()
})

it('uses the total trusted count while stopping only the visible recipients', () => {
  const partial = snapshot({ ...task, startedAt: 100 })
  partial.thread.background = { running: 3, since: 100, signals: [100, 101, 102] }
  const activity = deriveThreadLiveActivity(partial, 120)
  expect(activity?.label).toContain('3')
  expect(activity?.taskIds).toEqual(['child'])
})

it('confirms only the active receiver of a compact background event', () => {
  render(<ThreadSubagentActivity compact stopThreadId="test-compact" event={{
    ...task, signalAt: Date.now(), receiverThreadIds: ['ended', 'live-receiver'],
    agents: [{ threadId: 'ended', status: 'completed' }, { threadId: 'live-receiver', status: 'running' }]
  }} />)
  fireEvent.click(screen.getByRole('button', { name: /stop/i }))
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveTextContent('live-receiver')
  expect(dialog.querySelector('ul')).not.toHaveTextContent('ended')
})
