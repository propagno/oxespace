import { afterEach, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { buildThreadTimeline, foldFinishedTurns, foldWorkRuns } from '../../src/components/Threads/threadTimelineModel'
import { useThreadViewModeStore } from '../../src/store/thread-view-mode.store'

const question: ThreadEvent = { type: 'message', role: 'user', id: 'prompt', text: 'Check the build' }
const reply: ThreadEvent = { type: 'message', role: 'assistant', id: 'reply', text: 'Tests failed.' }
const read: ThreadEvent = { type: 'tool', id: 'read', name: 'Read', detail: 'README.md', startedAt: 100, state: 'completed' }
const failure: ThreadEvent = { type: 'tool', id: 'test', name: 'Bash', detail: 'npm test', startedAt: 6100, state: 'failed', exitCode: 1, completedAt: 9000 }
const rows = (events: ThreadEvent[], expanded: string[] = []) => {
  const open = new Set(expanded)
  return foldWorkRuns(foldFinishedTurns(buildThreadTimeline([question, ...events], 'normal'), open), open)[0].rows
}

it('keeps a command failure visible until answered, then restores it in place on expansion', () => {
  const actions = [read, failure]
  const types = (events: ThreadEvent[]) => rows(events).map(row => row.event.type)
  expect(types(actions)).toEqual(['message', 'activity-group', 'activity-group'])
  expect(types([failure, reply])).toEqual(['message', 'activity-group', 'message'])
  expect(types([...actions, reply])).toEqual(['message', 'turn-fold', 'message'])
  const fold = rows([...actions, reply])[1].event
  if (fold.type !== 'turn-fold') throw Error('missing work disclosure')
  expect(fold.work).toEqual(actions)
  const expanded = rows([...actions, reply], [fold.id])
  expect(expanded.flatMap(row => row.event.type === 'activity-group' ? row.event.events : [])).toEqual(actions)
})

it('never folds a cancelled, interrupted or unconfirmed call into an answered failure', () => {
  for (const call of [{ ...failure, interrupted: true }, { ...failure, state: 'cancelled' as const }, { ...failure, state: 'unknown' as const }]) {
    expect(rows([read, call, reply]).some(row => row.event.type === 'activity-group' && row.event.events.includes(call))).toBe(true)
  }
})

it('separates a search from reads in another attempt, agent or exploration window', () => {
  const search = { ...read, id: 'find', name: 'Grep', startedAt: 200 }
  expect(rows([read, search])).toHaveLength(2)
  for (const change of [{ agentId: 'other' }, { attempt: 2 }, { startedAt: 5101 }]) {
    expect(rows([read, { ...search, ...change }])).toHaveLength(3)
  }
})

it('folds commands before compaction without hiding the divider', () => {
  const compact: ThreadEvent = { ...read, id: 'compact', name: 'contextCompaction' }
  const commands = [1, 2, 3, 4, 5].map(n => ({ ...read, id: String(n), name: 'commandExecution' }))
  const result = rows([...commands, compact, reply, { type: 'completed', status: 'completed' }])
  expect(result[1].event).toMatchObject({ type: 'turn-fold', steps: 5, work: commands })
  expect(result[2].event).toMatchObject({ type: 'activity-group', events: [compact] })
})

it('summarizes a failed command after progress commentary and keeps the output available', () => {
  const actions = [read, failure, { ...read, id: 'next' }]
  const progress: ThreadEvent = { ...reply, phase: 'intermediate' }
  const fold = rows([...actions, progress])[1].event
  expect(fold).toMatchObject({ type: 'turn-fold', steps: 3, work: actions })
  if (fold.type !== 'turn-fold') throw Error('missing fold')
  expect(rows([...actions, progress], [fold.id])[3].event).toMatchObject({ events: [failure] })
})

afterEach(() => {
  useThreadViewModeStore.setState({ mode: 'normal' })
  localStorage.removeItem('oxe.thread.viewMode')
})

it('cycles through reading levels without opting into diagnostic payloads', () => {
  const store = useThreadViewModeStore
  store.getState().setMode('normal')
  for (const mode of ['verbose', 'summary', 'normal']) {
    store.getState().cycle()
    expect(store.getState().mode).toBe(mode)
  }
  store.getState().setMode('debug')
  expect(localStorage.getItem('oxe.thread.viewMode')).toBe('debug')
  store.getState().cycle()
  expect(store.getState().mode).toBe('summary')
})
