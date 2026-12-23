import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadEvent } from '../shared/types/thread'
import { parseCodexToolEvent } from '../electron/main/services/conversation/codex-conversation-helpers'
import { ThreadAnnouncer } from '../src/components/Threads/ThreadAnnouncer'
import { ThreadTimelineEntry } from '../src/components/Threads/ThreadTimelineEntry'
import { groupThreadEvents } from '../src/components/Threads/threadPresentation'
import { buildThreadTimeline, foldWorkRuns, type ThreadTimelineItem } from '../src/components/Threads/threadTimelineModel'
import { THREAD_VIEW_MODES } from '../src/store/thread-view-mode.store'
import { changeLanguage } from '../src/i18n'

afterEach(() => { cleanup(); vi.useRealTimers() })

type Tool = Extract<ThreadEvent, { type: 'tool' }>
function compact(status?: string, started = false): Tool {
  const event = parseCodexToolEvent('compact', { type: 'contextCompaction', status }, {}, started)
  if (event.type !== 'tool') throw new Error('Expected tool')
  return event
}

it.each(THREAD_VIEW_MODES)('shows compaction progress and failure in %s', async mode => {
  function entry(tool: Tool, direct = false) {
    const event = direct ? tool : groupThreadEvents([tool], mode)[0]
    const row: ThreadTimelineItem = { event, key: 'k', turnId: 't', turnEvents: [tool], firstInTurn: true, lastInTurn: false }
    return <ThreadTimelineEntry row={row} snapshot={null} running pending={false} viewMode={mode}
      pendingRequests={[]} quickReplies={[]} copiedMessageId={null} action={vi.fn()} runCommand={vi.fn()}
      onCopy={vi.fn()} onQuickReply={vi.fn()} onQuote={vi.fn()} onDraft={vi.fn()} onPermissions={vi.fn()} />
  }
  const view = render(entry(compact(undefined, true)))
  for (const direct of [false, true]) {
    for (const [tool, label] of [
      [compact(undefined, true), 'Running'], [compact('failed'), 'Failed'], [compact('cancelled'), 'Cancelled'],
      [compact('interrupted'), 'Cancelled'], [compact('unknown'), 'Unconfirmed'], [compact('unexpected'), 'Unconfirmed'],
      [{ ...compact('completed'), interrupted: true }, 'Unconfirmed'], [compact(undefined), 'Context compacted']
    ] as const) {
      view.rerender(entry(tool, direct))
      const divider = screen.getByRole('separator')
      expect(divider).toHaveAccessibleName(new RegExp(label))
      expect(divider).toHaveTextContent(label)
      if (label !== 'Context compacted') expect(divider).not.toHaveTextContent('Context compacted')
    }
  }
  try {
    await act(async () => { await changeLanguage('pt-BR') })
    view.rerender(entry(compact('failed')))
    expect(screen.getByRole('separator')).toHaveAccessibleName('Compactação do contexto · Falhou')
  } finally {
    await act(async () => { await changeLanguage('en') })
  }
})

it('keeps untimed exploration separate through grouping and folding', () => {
  const read = (id: string, startedAt?: number): Tool => ({ type: 'tool', name: 'Read', id, state: 'completed', detail: id, startedAt })
  for (const pair of [[read('a'), read('b')], [read('a', 0), read('b')], [read('a', NaN), read('b', 1)]]) {
    expect(groupThreadEvents(pair, 'normal')).toHaveLength(2)
    expect(foldWorkRuns(buildThreadTimeline(pair, 'normal'), new Set())[0].rows.map(row => row.event.type))
      .toEqual(['activity-group', 'activity-group'])
  }
  expect(groupThreadEvents([read('a', 0), read('b', 5000)], 'normal')).toHaveLength(1)
  const closed = (a: Tool, b: Tool) => buildThreadTimeline([
    { type: 'message', role: 'user', id: 'prompt', text: 'Inspect' }, a, b, { type: 'completed', status: 'completed' }
  ], 'normal')[0].rows
  expect(closed(read('a'), read('b'))).toHaveLength(3)
  expect(closed(read('a'), read('b', 5))).toHaveLength(4)
  expect(closed(read('a', 5), read('b', 4))).toHaveLength(4)
})

it('replaces a delayed approval count and updates again after speaking', () => {
  vi.useFakeTimers()
  const entry = (status: ConversationThread['status'], count: number) =>
    <ThreadAnnouncer thread={{ id: 't', status } as ConversationThread} pendingRequests={count} />
  const view = render(entry('idle', 0))
  view.rerender(entry('running', 0))
  act(() => { vi.advanceTimersByTime(0) })
  view.rerender(entry('approval', 1))
  act(() => { vi.advanceTimersByTime(500) })
  view.rerender(entry('approval', 2))
  act(() => { vi.advanceTimersByTime(1500) })
  expect(screen.getByRole('status')).toHaveTextContent('2 requests')
  view.rerender(entry('approval', 1))
  act(() => { vi.advanceTimersByTime(2000) })
  expect(screen.getByRole('status')).toHaveTextContent('The agent needs your input.')
})
