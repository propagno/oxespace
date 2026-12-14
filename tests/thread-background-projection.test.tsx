import { changeLanguage } from '../src/i18n'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadEvent } from '../shared/types/thread'
import { BACKGROUND_TRUST_MS, activeBackgroundTask, backgroundSummary, runningTaskTargets } from '../shared/threadBackground'
import { ThreadAnnouncer, threadAnnouncement } from '../src/components/Threads/ThreadAnnouncer'
import { threadNavigationStatus } from '../src/components/Threads/threadNavigationStatus'
import { buildThreadTimeline, flattenThreadTimeline } from '../src/components/Threads/threadTimelineModel'

const now = Date.now()
const command: ThreadEvent = { type: 'subagent', id: 'b', action: 'Background command', state: 'running', startedAt: now - 3000, agents: [], receiverThreadIds: ['b'] }
const done = { type: 'completed', status: 'completed' } as const
const events: ThreadEvent[] = [{ type: 'message', id: 'u', role: 'user', text: 'run' }, command, done]
const session = { status: 'idle', lastTurnStatus: 'completed', background: backgroundSummary(events) } as ConversationThread

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('background command after the parent turn ends', () => {
  it.each(['normal','verbose','summary','debug'] as const)('keeps evidence without an extra card in %s', mode => {
    const rows = flattenThreadTimeline(buildThreadTimeline(events, mode))
    expect(rows.some(row => row.event.type === 'subagent')).toBe(false)
    expect(rows.at(-1)?.turnEvents.some(event => activeBackgroundTask(event, now))).toBe(true)
    const settled = buildThreadTimeline([events[0], { ...command, state: 'completed' }, done], mode)
    expect(settled[0].events.some(event => activeBackgroundTask(event, now))).toBe(false)
  })
  it('announces remaining work and only reports completion after the last task', () => {
    expect(threadNavigationStatus(session).kind).toBe('running')
    expect(threadAnnouncement({status: 'running'}, session, 0)).toMatch(/background/i)
    expect(threadAnnouncement(session, {status:'idle',lastTurnStatus:'completed'}, 0)).toBe('The agent finished.')
    expect(threadAnnouncement(session, { ...session, status:'approval' }, 1)).toMatch(/needs your input/i)
  })
  it('does not infer success when the last signal expires', () => {
    const stale = { ...session, background: {running:1, since: now - BACKGROUND_TRUST_MS - 1} }
    expect(threadNavigationStatus(stale).kind).toBe('unconfirmed')
    expect(threadAnnouncement(session, stale, 0)).toMatch(/unconfirmed/i)
  })
})

it('announces uncertainty on expiry without another provider notification', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const thread = { ...session, id: 'active', background: { running: 1, since: now - BACKGROUND_TRUST_MS + 100 } }
  render(<ThreadAnnouncer thread={thread} pendingRequests={0} />)
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  act(() => { vi.advanceTimersByTime(101) })
  act(() => { vi.advanceTimersByTime(5) })
  expect(screen.getByRole('status')).toHaveTextContent(/unconfirmed/i)
})

it('excludes terminal and duplicate recipients from a stop', () => {
  expect(runningTaskTargets({ ...command, receiverThreadIds: ['a', 'b', 'b', 'c'],
    agents: [{ threadId: 'a', status: 'completed' }, { threadId: 'b', status: 'running' }, { threadId: 'c', status: 'unknown' }]
  })).toEqual(['b'])
})

it('announces background activity in Brazilian Portuguese', async () => {
  await changeLanguage('pt-BR')
  try {
    expect(threadAnnouncement({ status: 'running' }, session, 0)).toBe('Turno encerrado. Ainda há tarefas em execução.')
  } finally {
    await changeLanguage('en')
  }
})
