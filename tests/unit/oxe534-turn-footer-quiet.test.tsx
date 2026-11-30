// OXE-534: the turn's footer is drawn only when it says something new (changes, a failure, a warning, a turn longer
// than 10 s); otherwise it stays for screen readers (sr-only) with the same words.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { ThreadEvent, ThreadTurn } from '../../shared/types/thread'
import { ThreadTurnTiming } from '../../src/components/Threads/ThreadTurnTiming'
import { changeLanguage } from '../../src/i18n'

const turn = (seconds: number): ThreadTurn => ({ id: 'u1', sequence: 1, status: 'completed', startedAt: 1_000, completedAt: 1_000 + seconds * 1_000, configuration: {} })
const read: ThreadEvent = { type: 'tool', id: 'r', name: 'Read', state: 'completed', detail: 'README.md' }
const done: ThreadEvent = { type: 'completed', status: 'completed' }
const footer = (): HTMLElement => document.querySelector<HTMLElement>('.thread-turn-timing')!

beforeAll(async () => { await changeLanguage('en') })
afterEach(cleanup)

describe('OXE-534 · the turn footer says something new or stays for screen readers', () => {
  it('a short, clean turn keeps its footer for screen readers only, with the same words', () => {
    render(<ThreadTurnTiming turn={turn(4)} events={[read, done]} />)
    expect(footer()).toHaveClass('sr-only')
    expect(footer()).toHaveTextContent('Finished')
    expect(footer()).toHaveTextContent('1 action')
  })

  it.each([
    ['a turn longer than 10 s', turn(42), [read, done]],
    ['a turn that changed files', turn(3), [{ type: 'tool', id: 'e', name: 'Edit', state: 'completed', detail: 'a.ts', files: [{ path: 'a.ts', kind: 'update', state: 'completed', source: 'native-patch' }] } as ThreadEvent, done]],
    ['a turn with a failed action', turn(3), [{ type: 'tool', id: 'b', name: 'Bash', state: 'failed', detail: 'npm test', exitCode: 1 } as ThreadEvent, done]]
  ])('%s shows its footer', (_name, value, events) => {
    render(<ThreadTurnTiming turn={value} events={events} />)
    expect(footer()).not.toBeNull()
    expect(footer()).not.toHaveClass('sr-only')
  })
})
