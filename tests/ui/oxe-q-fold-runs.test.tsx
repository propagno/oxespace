import { beforeEach, describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { buildThreadTimeline, foldFinishedTurns, foldWorkRuns } from '../../src/components/Threads/threadTimelineModel'
import { turnFoldLabel } from '../../src/components/Threads/ThreadTurnFold'
import { threadTurnPresentation } from '../../src/components/Threads/threadTurnPresentation'
import { changeLanguage } from '../../src/i18n'

// Lane Q, on top of OXE-529 (lane U1): a turn that is not folded as a whole showed "Thought for 9 s", "Ran 2
// commands", "Thought for 7 s", "Completed 1 action" stacked between two answers. It shows one fold line there now.

const user = (id: string, text: string): ThreadEvent => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string): ThreadEvent => ({ type: 'message', id, role: 'assistant', text })
const thought = (id: string, from: number, to?: number): ThreadEvent => ({ type: 'reasoning', id, text: 'Looking at both repositories.', startedAt: from, ...(to === undefined ? {} : { completedAt: to }) })
const bash = (id: string, state: 'completed' | 'running' | 'failed' = 'completed', exitCode?: number): ThreadEvent => ({ type: 'tool', id, name: 'Bash', state, detail: `git log ${id}`, startedAt: 1, ...(state === 'running' ? {} : { completedAt: 2 }), ...(exitCode === undefined ? {} : { exitCode }) })

const turnOf = (events: ThreadEvent[]) => foldWorkRuns(foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set()), new Set())[0]
const kinds = (events: ThreadEvent[]) => turnOf(events).rows.map(row => row.event.type === 'message' ? `${row.event.role}` : row.event.type)

beforeEach(async () => { await changeLanguage('en') })

describe('Lane Q · one work line between two answers', () => {
  it('consecutive thoughts and actions between two answers fold into one line', () => {
    const events = [user('u1', 'Compare'), answer('a0', 'Starting.'), thought('r1', 0, 9_000), bash('b1'), bash('b2'), thought('r2', 10_000, 17_000), bash('b3'), answer('a1', 'Both reviews are running.')]
    expect(kinds(events)).toEqual(['user', 'assistant', 'turn-fold', 'assistant'])
    const fold = turnOf(events).rows[2].event
    expect(fold.type === 'turn-fold' && turnFoldLabel(fold.steps, fold.work)).toBe('3 actions · Thought 16s · 3 commands')
  })

  it('a background task row closes a run too, and stays visible after its fold line', () => {
    const agent: ThreadEvent = { type: 'subagent', id: 'task', action: 'Background agent', state: 'running', receiverThreadIds: ['a1'], agents: [{ threadId: 'a1', status: 'running' }], prompt: 'Analyze T3 Code repo', startedAt: 1 }
    expect(kinds([user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1'), thought('r2', 10_000, 17_000), agent, answer('a1', 'It runs in the background.')]))
      .toEqual(['user', 'turn-fold', 'subagent', 'assistant'])
  })

  it('opening the line shows the rows it holds, in place', () => {
    const events = [user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1'), thought('r2', 10_000, 17_000), answer('a1', 'Done reading.')]
    const closed = turnOf(events)
    const foldId = closed.rows.find(row => row.event.type === 'turn-fold')!.event as { id: string }
    const open = foldWorkRuns(buildThreadTimeline(events, 'normal'), new Set([foldId.id]))[0]
    expect(open.rows.map(row => row.event.type)).toEqual(['message', 'turn-fold', 'reasoning', 'activity-group', 'reasoning', 'message'])
  })

  it('encapsulates completed runs and failed intermediate actions during a running turn while keeping active thoughts open', () => {
    expect(kinds([user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1'), thought('r2', 10_000)])).toEqual(['user', 'turn-fold', 'reasoning'])
    const failedRun = [user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1', 'failed', 1), thought('r2', 10_000, 12_000), answer('a1', 'The log failed.')]
    expect(kinds(failedRun)).toEqual(['user', 'turn-fold', 'assistant'])
    const fold = turnOf(failedRun).rows[1].event
    expect(fold.type === 'turn-fold' && turnFoldLabel(fold.steps, fold.work)).toBe('1 action · Thought 11s · 1 command · 1 failed')
  })

  it('a failed or stopped turn keeps its work open, as OXE-529 left it', () => {
    const events = [user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1'), thought('r2', 10_000, 17_000), answer('a1', 'Stopped.'), { type: 'completed', status: 'interrupted' } as ThreadEvent]
    expect(kinds(events)).not.toContain('turn-fold')
  })

  it('a finished turn folds a finished task, but a failed or running one stays out and the failure is counted', () => {
    const task = (id: string, state: 'completed' | 'failed' | 'running'): ThreadEvent => ({ type: 'subagent', id, action: 'Background agent', state, receiverThreadIds: [id], agents: [{ threadId: id, status: state }], prompt: `Task ${id}`, startedAt: 1 })
    const events = [user('u1', 'Compare'), thought('r1', 0, 9_000), bash('b1'), bash('b2'), task('done', 'completed'), task('broke', 'failed'), task('live', 'running'), answer('a1', 'Two reviews ended.'), { type: 'completed', status: 'completed' } as ThreadEvent]
    const rows = foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set())[0].rows
    const tasks = rows.flatMap(row => row.event.type === 'subagent' ? [row.event.id] : [])
    expect(rows.some(row => row.event.type === 'turn-fold')).toBe(true)
    expect(tasks).toEqual(['broke', 'live'])
    expect(threadTurnPresentation(events).failedActions).toBe(1)
  })
})
