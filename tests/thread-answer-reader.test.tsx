import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../shared/types/thread'
import { completeAnswers, latestAnswer, newerAnswers } from '../src/components/Threads/ThreadAnswerReader'

const prompt: ThreadEvent = { type: 'message', id: 'u', role: 'user', text: 'Review' }
const answer = { type: 'message', id: 'a', role: 'assistant', text: 'Ready' } as const
const done: ThreadEvent = { type: 'completed', status: 'completed' }

describe('Answer reader', () => {
  it('only prepends unseen complete turns and keeps the previous selection in a shorter snapshot', () => {
    const next = { ...answer, id: 'new' }
    expect(newerAnswers([answer], [next, answer, { ...answer, id: 'old' }])).toEqual([next])
    expect(newerAnswers([answer], [next])).toEqual([next])
    expect(newerAnswers([answer], [{ ...answer, text: 'Changed' }])).toEqual([])
  })

  it('reads the last complete turn without promoting an unfinished reply', () => {
    const events: ThreadEvent[] = [prompt, answer, done, { ...prompt, id: 'u2' },
      { ...answer, id: 'a2', text: 'Partial' }, { type: 'completed', status: 'interrupted' }]
    expect(latestAnswer({ events })).toEqual(answer)
    expect(latestAnswer({ events: events.slice(0, -1) })).toEqual(answer)
  })

  it('leaves private work, incomplete history and authentication notices out of the reader', () => {
    expect(latestAnswer(undefined)).toBeUndefined()
    expect(latestAnswer({ events: [prompt, answer] })).toBeUndefined()
    for (const item of [
      { ...answer, textTruncated: true },
      { ...answer, phase: 'intermediate' as const },
      { ...answer, text: 'OAuth token revoked' },
      { ...answer, text: '   ' }
    ]) expect(latestAnswer({ events: [prompt, item, done] })).toBeUndefined()
    expect(latestAnswer({ events: [prompt, answer, { type: 'completed', status: 'failed' }] })).toBeUndefined()
  })

  it('offers only complete answers in reverse chronology without mutating the timeline', () => {
    const next = { ...answer, id: 'a2', text: 'Second' }
    const events = [prompt, answer, done, { ...prompt, id: 'u2' }, next, done, { ...prompt, id: 'u3' }, { ...answer, id: 'a3' }]
    expect(completeAnswers({ events })).toEqual([next, answer])
    expect(events[0]).toBe(prompt)
  })

  it('prefers the explicit final answer over unclassified messages', () => {
    const final = { ...answer, phase: 'final' as const }
    const events: ThreadEvent[] = [prompt, final, { ...answer, id: 'b', text: 'Legacy' }, done]
    expect(latestAnswer({ events })).toEqual(final)
  })
})
