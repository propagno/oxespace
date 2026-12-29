import { threadPromptIndex } from '../../src/components/Threads/threadPromptIndex'
import { applyTails } from '../../src/store/threadLiveStream'
import { sameRowKeys, tailRun } from '../../src/store/threadStreamIdentity'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { createStreamingMarkdownSplitter, splitStreamingMarkdownBlocks } from '../../src/components/Threads/streamingMarkdownBlocks'
import {
  summarizeThreadEvents, buildThreadTimeline, createThreadTimelineBuilder, createThreadTimelineProjection,
  flattenThreadTimeline, foldFinishedTurns, foldWorkRuns
} from '../../src/components/Threads/threadTimelineModel'

const message = (id: string, role: 'user' | 'assistant', text: string): ThreadEvent => ({ type: 'message', id, role, text })

describe('Incremental conversation projections', () => {
  it('keeps the first prompt per turn and falls back to the last prompt for unprompted turns', () => {
    const [base] = flattenThreadTimeline(buildThreadTimeline([message('q', 'user', 'question')], 'normal', false))
    const rows = ['intro', 't1', 't1', 't1', 't2', 't3'].map((turnId, index) => ({
      ...base, turnId, key: String(index), event: message(String(index), [2, 3, 5].includes(index) ? 'user' : 'assistant', 'text')
    }))
    const navigation = threadPromptIndex(rows)
    expect(navigation.indexes).toEqual([2, 3, 5])
    expect([...navigation.position]).toEqual([['intro', -1], ['t1', 0], ['t2', 1], ['t3', 2]])
    expect(navigation.turnsKey).toBe('intro\nt1\nt2\nt3')
  })

  it('matches a full parse across partial list boundaries, CRLF, code, math, replacement and late references', () => {
    const split = createStreamingMarkdownSplitter()
    for (const text of [
      'a\n\n- first\n\n1. second\n\n    more\n\ntext',
      'intro\r\n\r\n~~~diff\r\n+new\r\n\r\n-old\r\n~~~\r\n\r\nend',
      'see [link]\n\n$$\na\n\nb\n$$\n\n[link]: https://example.org',
      'one\n\n    code\n\n    more\n\n🌵 lê',
      'new answer\n\npartial\n\n'
    ]) {
      for (let i = 0; i <= text.length; i++) {
        const partial = text.slice(0, i)
        expect(split(partial)).toEqual(splitStreamingMarkdownBlocks(partial))
      }
    }
    const first = split('stable\n\ntail')
    expect(split('stable\n\ntail grows').stableBlocks).toBe(first.stableBlocks)
  })

  it('preserves duplicate row keys and invalidates stale history, folds, requests and mode', () => {
    const project = createThreadTimelineProjection()
    const expanded = new Set<string>()
    const history: ThreadEvent[] = [
      message('q', 'user', 'first'), message('a', 'assistant', 'answer'),
      { type: 'completed', status: 'completed' }, message('q', 'user', 'second')
    ]
    const check = (events: ThreadEvent[], folds: Set<string> | null = expanded, pending = '') => {
      const mode = folds ? 'normal' : 'verbose'
      const result = project(events, mode, folds, pending)
      const built = buildThreadTimeline(events, mode)
      const turns = folds ? foldWorkRuns(foldFinishedTurns(built, folds, new Set(pending.split('\n'))), folds) : built
      expect(result.turns).toEqual(turns)
      expect(result.timelineRows).toEqual(flattenThreadTimeline(turns))
      return result
    }
    const before = check([...history, message('a', 'assistant', 'an')])
    const events = [...history, message('a', 'assistant', 'answer')]
    const after = check(events)
    expect(after.timelineRows[0]).toBe(before.timelineRows[0])
    expect(before.turns.at(-1)?.events.at(-1)).toMatchObject({ text: 'an' })
    check([message('q', 'user', 'different thread'), ...events.slice(1)])
    check(events, new Set(['q']), 'approve')
    check(events, null)
    check([...events, { type: 'completed', status: 'completed' }])
    check([])
  })
})

it.runIf(process.env.OXE_STREAM_PROJECTION_BENCH === '1')('reports warm component projection times in ms', () => {
  const history = Array.from({ length: 1000 }, (_, index) => [
    message('q' + index, 'user', 'question'), message('a' + index, 'assistant', 'answer'),
    { type: 'completed', status: 'completed' } as const
  ]).flat()
  history.push(message('active', 'user', 'next'))
  const frames = Array.from({ length: 55 }, (_, index) => [...history, message('live', 'assistant', 'x'.repeat(index))])
  const prefix = 'A **closed** paragraph with inline code.\n\n'.repeat(500)
  const chunks = frames.map((_, index) => prefix + '~~~diff\n+new' + 'x'.repeat(index))
  const build = createThreadTimelineBuilder()
  const project = createThreadTimelineProjection()
  const split = createStreamingMarkdownSplitter()
  const expanded = new Set<string>()
  function measure(label: string, fn: (i: number) => unknown) {
    const samples = frames.map((_, i) => {
      const start = performance.now()
      fn(i)
      return performance.now() - start
    }).slice(5).sort((a, b) => a - b)
    console.info(label, { p50: samples[24], p95: samples[47], p99: samples[49] })
  }
  measure('timeline before', i => flattenThreadTimeline(foldWorkRuns(foldFinishedTurns(build(frames[i], 'normal'), expanded), expanded)))
  measure('timeline after', i => project(frames[i], 'normal', expanded, ''))
  // Time both projections over identical arrays, with and without an attested live prefix.
  let snapshot = { events: frames[0] } as ThreadSnapshot
  const live = frames.map((_, index) => {
    snapshot = applyTails(snapshot, new Map([['live', { start: index, text: 'x' }]])).snapshot!
    return snapshot.events
  })
  const plain = live.map(events => events.slice())
  const regular = createThreadTimelineProjection()
  const proven = createThreadTimelineProjection()
  measure('summary + projection (unmarked)', i => {
    summarizeThreadEvents(plain[i])
    regular(plain[i], 'normal', expanded, '', true)
  })
  measure('summary + projection (marked)', i => {
    summarizeThreadEvents(live[i])
    proven(live[i], 'normal', expanded, '', true)
  })
  // Measure the navigation lookup alone. Prepare copies outside the timer so
  // both paths receive identical rows and only one benefits from index reuse.
  const navigate = createThreadTimelineProjection()
  const inherited = live.map(events => {
    const { timelineRows } = navigate(events, 'normal', expanded, '', true)
    threadPromptIndex(timelineRows)
    return timelineRows
  })
  const uncached = inherited.map(rows => rows.slice())
  measure('prompt index rebuild', i => threadPromptIndex(uncached[i]))
  measure('prompt index lookup', i => threadPromptIndex(inherited[i]))
  measure('split before', i => splitStreamingMarkdownBlocks(chunks[i]))
  measure('split after', i => split(chunks[i]))
})

it('uses stream identity only for a proven text extension and keeps full projection equivalence', () => {
  const project = createThreadTimelineProjection()
  const state = { events: [
    message('q', 'user', 'start'), message('a', 'assistant', 'first'),
    message('q', 'user', 'next'), message('a', 'assistant', 'x')
  ] } as ThreadSnapshot
  let current = state
  let prior = project(current.events, 'normal', null, '', true)
  const navigation = threadPromptIndex(prior.timelineRows)
  for (let index = 1; index <= 32; index++) {
    const next = applyTails(current, new Map([['a', { start: index, text: 'x' }]])).snapshot!
    expect(tailRun(next.events)).toBeDefined()
    expect(tailRun(next.events)).toBe(tailRun(current.events))
    const projected = project(next.events, 'normal', null, '', true)
    const full = buildThreadTimeline(next.events, 'normal', true)
    expect(projected.timelineRows).toEqual(flattenThreadTimeline(full))
    expect(sameRowKeys(prior.timelineRows, projected.timelineRows)).toBe(true)
    expect(threadPromptIndex(projected.timelineRows)).toBe(navigation)
    expect(threadPromptIndex(projected.timelineRows)).toEqual(threadPromptIndex(flattenThreadTimeline(full)))
    expect(summarizeThreadEvents(next.events)).toEqual(summarizeThreadEvents(next.events.slice()))
    current = next
    prior = projected
  }
  const replacement = [message('q', 'user', 'another thread'), ...current.events.slice(1)]
  expect(tailRun(replacement)).toBeUndefined()
  expect(threadPromptIndex(project(replacement, 'normal', null, '', true).timelineRows)).not.toBe(navigation)
  expect(project(replacement, 'normal', null, '', true).turns).toEqual(buildThreadTimeline(replacement, 'normal', true))
  const middle = applyTails({ ...state, events: [...state.events, message('b', 'assistant', 'y')] },
    new Map([['a', { start: 1, text: 'after' }]])).snapshot!
  expect(tailRun(middle.events)).toBeUndefined()
})

it('matches a fresh projection across assistant appends, collisions and changed history', () => {
  const expanded = new Set<string>()
  for (const mode of ['normal', 'verbose', 'summary', 'debug'] as const) {
    const project = createThreadTimelineProjection()
    let history: ThreadEvent[] = [message('a', 'user', 'one'), message('dup', 'assistant', 'first'),
      { type: 'completed', status: 'completed' }, message('b', 'user', 'two'),
      { type: 'tool', id: 'cmd', name: 'Bash', state: 'completed', detail: 'npm test' },
      message('answer', 'assistant', 'text'), { type: 'completed', status: 'completed' }]
    const original = project(history, mode, expanded, '')
    for (const id of ['append', 'dup', 'dup', 'dup#2']) {
      history = [...history, message(id, 'assistant', id)]
      const actual = project(history, mode, expanded, '')
      expect(actual.turns[0]).toBe(original.turns[0])
      expect(actual).toEqual(createThreadTimelineProjection()(history, mode, expanded, ''))
    }
    history = [message('new', 'user', 'changed'), ...history.slice(1), message('end', 'assistant', 'end')]
    expect(project(history, mode, expanded, '')).toEqual(createThreadTimelineProjection()(history, mode, expanded, ''))
  }
})

it('reuses navigation for new assistant rows only while the same prompts and turn boundaries survive', () => {
  const project = createThreadTimelineProjection()
  const history = [message('first', 'user', 'one'), message('q', 'user', 'two')]
  const before = project(history.slice(), 'normal', null, '', true)
  const nav = threadPromptIndex(before.timelineRows)
  for (let i = 0; i < 24; i++) {
    history.push(message('a' + i, 'assistant', 'fragment ' + i))
    const rows = project(history.slice(), 'normal', null, '', true).timelineRows
    expect(threadPromptIndex(rows)).toBe(nav)
    expect(threadPromptIndex(rows)).toEqual(threadPromptIndex(flattenThreadTimeline(buildThreadTimeline(history, 'normal', true))))
  }
  for (const phase of ['steer', undefined] as const) {
    const updated: ThreadEvent[] = [...history, { type: 'message', id: 'next', role: 'user', text: 'three', phase }]
    const rows = project(updated, 'normal', null, '', true).timelineRows
    expect(threadPromptIndex(rows)).not.toBe(nav)
    expect(threadPromptIndex(rows)).toEqual(threadPromptIndex(flattenThreadTimeline(buildThreadTimeline(updated, 'normal', true))))
  }
})

it.runIf(process.env.OXE_STREAM_PROJECTION_BENCH === '1')('measures navigation while appending to 5,000 events', () => {
  const base: ThreadEvent[] = Array.from({ length: 1250 }, (_, turn) => [
    message('u-' + turn, 'user', 'Review message ' + turn),
    { type: 'tool', id: 't-' + turn, name: 'commandExecution', state: 'completed', detail: 'npm test', output: 'ok', exitCode: 0 } as const,
    message('a-' + turn, 'assistant', 'A detailed response to verify the conversation history. '.repeat(5)),
    { type: 'completed', status: 'completed' } as const
  ]).flat()
  const samples: number[] = []
  for (let run = 0; run < 5; run++) {
    const project = createThreadTimelineProjection()
    const folds = new Set<string>()
    let events = base
    const initial = threadPromptIndex(project(events, 'normal', folds, '', true).timelineRows)
    expect(initial.indexes).toHaveLength(1250)
    for (let n = 0; n < 25; n++) {
      events = [...events, message('chunk' + n, 'assistant', ('Streaming output ' + n + '. ').repeat(20))]
      const start = performance.now()
      const current = threadPromptIndex(project(events, 'normal', folds, '', true).timelineRows)
      const elapsed = performance.now() - start
      expect(current).toBe(initial)
      if (n >= 5) samples.push(elapsed)
    }
  }
  samples.sort((a, b) => a - b)
  console.info('projection and navigation ms', { p50: (samples[49] + samples[50]) / 2, p95: samples[94], p99: samples[98] })
})
