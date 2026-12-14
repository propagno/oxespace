// @vitest-environment node
import { expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { changeSummary, createThreadFileCounter, threadChanges, threadEventFileDeltas } from '../../src/components/Threads/threadChanges'
import {
  buildThreadTimeline, createThreadTimelineProjection, flattenThreadTimeline, foldFinishedTurns, foldWorkRuns
} from '../../src/components/Threads/threadTimelineModel'

const message = (id: string, role: 'user' | 'assistant', text: string): ThreadEvent => ({ type: 'message', id, role, text })
const change = (id: string, path: string): ThreadEvent => ({
  type: 'turn-diff', id: 'turn-diff:' + id, turnId: id,
  files: [{ path, kind: 'update', source: 'native-patch', state: 'completed', additions: 2, deletions: 1 }]
})

it('matches a fresh file count after edits, duplicate paths, root changes, replay and truncation', () => {
  const count = createThreadFileCounter()
  const win = ['C:/repo'], linux = ['/repo']
  const tool: ThreadEvent = { type: 'tool', id: 't1', name: 'Edit', state: 'completed', detail: '',
    files: [{ path: 'A.ts', kind: 'add', source: 'native-patch', state: 'completed' }] }
  const original = change('1', 'file:///C:/repo/a.ts')
  const other = change('2', 'emoji/🚀.ts')
  const check = (events: ThreadEvent[], roots = win) => {
    expect(count(events, roots)).toBe(changeSummary(threadChanges(events), roots).files)
  }
  check([])
  check([tool, original])
  check([tool, message('a', 'assistant', 'one'), original])
  check([tool, message('a', 'assistant', 'two'), original], linux)
  check([tool, original, other])
  check([tool, change('1', 'c:/repo/B.ts'), other])
  check([other, { ...tool, files: [] }, original])
  check([other])
  check([other, other])
  check([message('a', 'assistant', 'different thread')])
})

it('preserves a streamed assistant message before trailing metadata', () => {
  const project = createThreadTimelineProjection()
  const folds = new Set<string>()
  const prefix: ThreadEvent[] = [message('q', 'user', 'first'), message('a', 'assistant', 'done'),
    { type: 'completed', status: 'completed' }, message('q2', 'user', 'second')]
  const session: ThreadEvent = { type: 'session', nativeSessionId: 's' }
  const check = (events: ThreadEvent[]) => {
    const expected = foldWorkRuns(foldFinishedTurns(buildThreadTimeline(events, 'normal', true), folds), folds)
    const result = project(events, 'normal', folds, '', true)
    expect(result.timelineRows).toEqual(flattenThreadTimeline(expected))
    expect(result.turns).toEqual(expected)
    return result
  }
  const original = check([...prefix, message('live', 'assistant', 'A'), session])
  const next = check([...prefix, message('live', 'assistant', 'A🚀'), session])
  expect(next.turns[0]).toBe(original.turns[0])
  expect(original.turns.at(-1)?.events.at(-1)).toMatchObject({ text: 'A' })
  check([...prefix, message('live', 'assistant', 'A🚀B'), { type: 'completed', status: 'interrupted' }])
  check([...prefix, message('live', 'assistant', 'late'), session])
  check([message('q2', 'user', 'replacement'), message('live', 'assistant', 'new'), session])
  check([])
})

it.runIf(process.env.OXE_STREAM_PROJECTION_BENCH === '1')('reports history costs while the file dock is hidden', () => {
  const roots = ['C:/repo']
  const project = createThreadTimelineProjection()
  const folds = new Set<string>()
  const history = Array.from({ length: 1000 }, (_, i) => [
    message('q' + i, 'user', 'question'), change(String(i), roots[0] + '/src/' + i + '.ts'),
    message('a' + i, 'assistant', 'answer'), { type: 'completed', status: 'completed' } as const
  ]).flat()
  history.push(message('current', 'user', 'next'))
  const session: ThreadEvent = { type: 'session', nativeSessionId: 's' }
  const frames = Array.from({ length: 55 }, (_, i) => [...history, message('live', 'assistant', 'x'.repeat(i)), session])
  function measure(label: string, fn: (events: ThreadEvent[]) => unknown) {
    const samples = frames.map(events => {
      const start = performance.now()
      fn(events)
      return performance.now() - start
    }).slice(5).sort((a, b) => a - b)
    console.info(label, { p50: samples[24], p95: samples[47], p99: samples[49] })
  }
  measure('file history before', events => [changeSummary(threadChanges(events), roots).files, threadEventFileDeltas(events, roots)])
  const countFiles = createThreadFileCounter()
  measure('file history during stream', events => countFiles(events, roots))
  measure('projection with session', events => project(events, 'normal', folds, '', true))
})
