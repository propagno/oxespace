import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { ThreadActivityGroup } from '../../src/components/Threads/ThreadActivityGroup'
import { ThreadTurnTiming } from '../../src/components/Threads/ThreadTurnTiming'
import { createThreadTimelineBuilder, createThreadTimelineProjection, flattenThreadTimeline, foldFinishedTurns, foldWorkRuns } from '../../src/components/Threads/threadTimelineModel'
import { changeLanguage } from '../../src/i18n'

beforeAll(async () => { await changeLanguage('en') })
afterEach(cleanup)

const command: Extract<ThreadEvent, { type: 'tool' }> = {
  type: 'tool', name: 'Bash', id: 'a', detail: 'npm test', state: 'running', startedAt: 1000
}
const end: ThreadEvent = { type: 'completed', status: 'completed' }
const events: ThreadEvent[] = [command, { ...command, id: 'b', state: 'completed' }, end]

it('reconciles a late running snapshot without mutating the command or hiding its uncertainty', () => {
  const build = createThreadTimelineBuilder()
  const live = build(events, 'normal', true)
  expect(flattenThreadTimeline(live).at(-1)?.active).toBe(true)
  expect(live[0].events[0]).toBe(command)
  const closed = build(events, 'normal', false)
  expect(closed[0].events[0]).toMatchObject({ id: 'a', state: 'unknown' })
  expect(command.state).toBe('running')
  expect(build(events, 'normal', false)[0]).toBe(closed[0])
  const rows = flattenThreadTimeline(foldWorkRuns(foldFinishedTurns(closed, new Set()), new Set()))
  expect(rows.some(({ event }) => event.type === 'activity-group' && event.events.some(e => e.state === 'unknown'))).toBe(true)
  const tools = closed[0].events.filter(e => e.type === 'tool')
  const { container } = render(<>
    <ThreadActivityGroup events={tools} mode="normal" rootPath="" />
    <ThreadTurnTiming events={closed[0].events} />
  </>)
  expect(container.querySelector('[data-state="running"],[data-ui="step-elapsed"]')).toBeNull()
  expect(container.querySelector('[data-state="unknown"] .thread-activity-state')).toHaveTextContent('Result unconfirmed')
  expect(container.querySelector('.thread-turn-timing')).toHaveTextContent('1 unconfirmed')
  const settled = build([{ ...command, state: 'completed' }, ...events.slice(1)], 'normal')
  expect(settled[0].events[0]).toMatchObject({ state: 'completed' })
})

it('only marks the latest turn active when a new turn is waiting for input', () => {
  const turns = createThreadTimelineBuilder()([...events,
    { type: 'message', id: 'u2', role: 'user', text: 'Continue' },
    { ...command, id: 'c' }
  ], 'normal', true)
  expect(turns[0].events[0]).toMatchObject({ state: 'unknown' })
  expect(turns[1].active).toBe(true)
  expect(turns[1].events[1]).toMatchObject({ state: 'running' })
})

it.each(['summary', 'normal', 'verbose'] as const)('keeps uncertainty visible in %s', mode => {
  const [turn] = createThreadTimelineBuilder()(events, mode)
  expect(turn.rows.some(row => row.event.type === 'activity-group' &&
    row.event.events.some(item => item.id === 'a' && item.state === 'unknown'))).toBe(true)
})

it('keeps the active turn during streaming and reprojects it on a status-only change', () => {
  const project = createThreadTimelineProjection()
  const message: ThreadEvent = { type: 'message', role: 'assistant', id: 'reply', text: 'OK' }
  project([...events, message], 'normal', null, '', true)
  const updated = [...events, { ...message, text: 'OK.' }]
  const live = project(updated, 'normal', null, '', true)
  expect(live.timelineRows.at(-1)?.active).toBe(true)
  expect(live.turns[0].events[0]).toBe(command)
  const closed = project(updated, 'normal', null, '', false)
  expect(closed.timelineRows.at(-1)?.active).toBeFalsy()
  expect(closed.turns[0].events[0]).toMatchObject({ state: 'unknown' })
})
