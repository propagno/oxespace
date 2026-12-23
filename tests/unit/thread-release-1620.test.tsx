import { sessionBackground } from '../../src/components/Threads/threadSessionModel'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadBackgroundStop } from '../../src/components/Threads/ThreadBackgroundStop'
import { useThreadFolds } from '../../src/components/Threads/useThreadFolds'
import { ThreadTurnTiming } from '../../src/components/Threads/ThreadTurnTiming'
import type { ThreadTurn } from '../../shared/types/thread'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shares a stop across both views and survives a remount without cancelling a new occurrence', async () => {
  const previous = Object.getOwnPropertyDescriptor(window, 'oxe')
  const stopTask = vi.fn(async () => {})
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { stopTask } } })
  const control = (id: string) => <ThreadBackgroundStop threadId="shared-test" ids={['task']} occurrences={new Map([['task', id]])} />
  try {
    const view = render(<>{control('x')}{control('x')}</>)
    fireEvent.click(screen.getAllByRole('button')[0])
    const dialog = screen.getByRole('dialog')
    const confirm = within(dialog).getAllByRole('button').find(b => b.textContent?.includes('Stop'))!
    await act(async () => { fireEvent.click(confirm) })
    expect(stopTask).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('status')).toHaveLength(2)
    view.unmount()
    const again = render(control('x'))
    expect(screen.getByRole('button')).toBeDisabled()
    again.rerender(control('y'))
    expect(screen.getByRole('button')).toBeEnabled()
  } finally {
    if (previous) Object.defineProperty(window, 'oxe', previous)
    else Reflect.deleteProperty(window, 'oxe')
  }
})

it('keeps expansion independent across conversations and component lifetimes', () => {
  const view = renderHook(({id}) => useThreadFolds(id), {initialProps: {id: 'pref-A'}})
  act(() => view.result.current.toggle('turn'))
  expect(view.result.current.expanded.has('turn')).toBe(true)
  view.rerender({id: 'pref-B'})
  expect(view.result.current.expanded.size).toBe(0)
  view.unmount()
  expect(renderHook(() => useThreadFolds('pref-A')).result.current.expanded.has('turn')).toBe(true)
  expect(localStorage.getItem('oxe.thread.expansion.v1')).toContain('pref-A')
})

it('retains a warning and its count when timing details are collapsed', () => {
  const turn = { id: 'turn', status: 'completed', configuration: { model: 'fixture' } } as ThreadTurn
  render(<ThreadTurnTiming threadId="timing-test" turn={turn} events={[
    { type: 'tool', id: 'cmd', name: 'test', detail: '', state: 'failed' },
    { type: 'completed', status: 'completed' }
  ]} />)
  fireEvent.click(screen.getByRole('button', {name: 'Hide details'}))
  expect(screen.queryByText('fixture')).toBeNull()
  expect(screen.getByText(/1 failed/)).toBeVisible()
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
})

it('expires both activity counts in the session panel', () => {
  expect(sessionBackground([{ type: 'subagent', id: 'old', action: 'spawnAgent', state: 'running',
    startedAt: 1, receiverThreadIds: ['child'], agents: [] }], { running: 1, since: 1 }))
    .toEqual({agents: 0, tasks: 0})
})
