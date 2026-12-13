import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { createStreamingMarkdownSplitter, splitStreamingMarkdownBlocks } from '../../src/components/Threads/streamingMarkdownBlocks'
import {
  buildThreadTimeline, createThreadTimelineBuilder, createThreadTimelineProjection,
  flattenThreadTimeline, foldFinishedTurns, foldWorkRuns
} from '../../src/components/Threads/threadTimelineModel'

const message = (id: string, role: 'user' | 'assistant', text: string): ThreadEvent => ({ type: 'message', id, role, text })

describe('Incremental conversation projections', () => {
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
  measure('split before', i => splitStreamingMarkdownBlocks(chunks[i]))
  measure('split after', i => split(chunks[i]))
})
