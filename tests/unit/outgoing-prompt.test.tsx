import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import type { ThreadTimelineItem } from '../../src/components/Threads/threadTimelineModel'
import { useOutgoingPrompt } from '../../src/components/Threads/useOutgoingPrompt'

afterEach(() => { cleanup(); vi.useRealTimers() })

function message(id: string): Extract<ThreadEvent, { type: 'message' }> {
  return { type: 'message', id, role: 'user', text: 'Repeat' }
}

function row(id: string): ThreadTimelineItem {
  const event = message(id)
  return { event, key: 'row-' + id, turnId: id, turnEvents: [event], firstInTurn: true, lastInTurn: true }
}

it('matches a new user ID even when the same text already exists and keeps canonical arrays intact', () => {
  const rows = [row('first')]
  const { result, rerender } = renderHook(items => useOutgoingPrompt('a', items, false), { initialProps: rows })
  let submission!: ReturnType<typeof result.current.begin>
  act(() => { submission = result.current.begin('a', 'Repeat', [], [message('first')]) })
  const key = result.current.visibleRows[1].key
  expect(rows).toHaveLength(1)
  expect(submission.received([message('first')])).toBe(false)
  const next = [...rows, row('second')]
  rerender(next)
  expect(result.current.mountAlias).toEqual({ rowKey: 'row-second', key })
  expect(result.current.visibleRows).toBe(next)
  expect(submission.received([message('first'), message('second')])).toBe(true)
  const updated = [...next]
  rerender(updated)
  expect(result.current.visibleRows).toBe(updated)
})

it('drops a stale preview only after IPC settles and never carries it into another thread', () => {
  vi.useFakeTimers()
  const { result, rerender } = renderHook(({ id, pending }) => useOutgoingPrompt(id, [], pending),
    { initialProps: { id: 'a', pending: true } })
  act(() => { result.current.begin('a', 'Repeat', [], []) })
  act(() => { vi.advanceTimersByTime(12_000) })
  expect(result.current.pendingMessage).toBe(true)
  rerender({ id: 'a', pending: false })
  act(() => { vi.advanceTimersByTime(10_000) })
  expect(result.current.visibleRows).toHaveLength(0)
  act(() => { result.current.begin('a', 'Repeat', [], []) })
  rerender({ id: 'b', pending: false })
  expect(result.current.visibleRows).toHaveLength(0)
  rerender({ id: 'a', pending: false })
  expect(result.current.visibleRows).toHaveLength(0)
})
