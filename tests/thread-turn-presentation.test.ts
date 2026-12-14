import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../shared/types/thread'
import { threadTurnPresentation } from '../src/components/Threads/threadTurnPresentation'

describe('Thread turn presentation', () => {
  it('marks only the completed response after the last action as final', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'request', role: 'user', text: 'Fix the flow' },
      { type: 'message', id: 'progress', role: 'assistant', text: 'I will inspect it.' },
      { type: 'tool', id: 'check', name: 'Bash', state: 'completed', detail: 'npm test' },
      { type: 'message', id: 'answer', role: 'assistant', text: 'Fixed and validated.' },
      { type: 'completed', status: 'completed' }
    ]
    expect(threadTurnPresentation(events)).toMatchObject({ finalMessageId: 'answer', actionCount: 1, failedActions: 0 })
    expect(threadTurnPresentation(events.slice(0, -1)).finalMessageId).toBeUndefined()
  })

  it('does not present an unfinished or failed turn as a final answer', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'partial', role: 'assistant', text: 'Checking.' },
      { type: 'tool', id: 'unknown', name: 'Bash', state: 'unknown', detail: 'git status' },
      { type: 'completed', status: 'failed' }
    ]
    expect(threadTurnPresentation(events)).toMatchObject({ finalMessageId: undefined, actionCount: 1, unconfirmedActions: 1 })
  })
})

it('only recovers failed attempts with a later confirmed retry on the same native operation', () => {
  const first = { type: 'tool', name: 'test', id: 'call', turnId: 'turn', agentId: 'child', attempt: 1, detail: '', state: 'failed' } as const
  const retry = { ...first, attempt: 2, state: 'completed' } as const
  expect(threadTurnPresentation([first, retry])).toMatchObject({ failedActions: 0, recoveredActions: 1 })
  for (const other of [{ agentId: 'other' }, { turnId: 'other' }, { id: 'other' }, { attempt: 1 }, { exitCode: 1 }]) {
    expect(threadTurnPresentation([first, { ...retry, ...other }]).recoveredActions).toBe(0)
  }
  expect(threadTurnPresentation([retry, first]).recoveredActions).toBe(0)
})
