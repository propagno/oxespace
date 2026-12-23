import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'
import { ThreadSubagentActivity } from '../../src/components/Threads/ThreadSubagentActivity'
import { ThreadChangesPanel } from '../../src/components/Threads/ThreadChangesPanel'
import { buildThreadTimeline } from '../../src/components/Threads/threadTimelineModel'
import { changeLanguage } from '../../src/i18n'

// Lane Q (OXE 1.6.3, "OxeChat feio"): a provider's background task is one quiet row named by its own description,
// with one state, its time, and its output and instructions inline under it; never a raw id up front, a stray
// connector stroke, a box inside a box, or the state said twice.

type Subagent = Extract<ThreadEvent, { type: 'subagent' }>
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)
const task = (over: Partial<Subagent> = {}): Subagent => ({
  type: 'subagent', id: 'claude-task:s1:a42b54b6b3f5c5c90', action: 'Background agent', state: 'running',
  receiverThreadIds: ['a42b54b6b3f5c5c90'], agents: [{ threadId: 'a42b54b6b3f5c5c90', status: 'running' }],
  prompt: 'Analyze T3 Code repo', startedAt: NOW - 80_000, signalAt: NOW - 1_000, ...over
})
/** The row's words as seen: a status signal's accessible label (its svg title) is not text on screen. */
const seen = (node: Element): string => { const copy = node.cloneNode(true) as Element; copy.querySelectorAll('svg').forEach(svg => svg.remove()); return copy.textContent ?? '' }
const thread = { id: 't1', workspaceId: 'w', projectId: 'p', rootPath: '/repo', provider: 'claude', title: 'T3', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1 } as unknown as ConversationThread

beforeEach(async () => {
  await changeLanguage('en')
})
afterEach(() => {
  cleanup()
})

describe('Lane Q · background task rows', () => {
  it('a background task is one row: description, one state, elapsed, details on expand', () => {
    const { container } = render(<ThreadSubagentActivity event={task({ state: 'completed', completedAt: NOW - 20_000, agents: [{ threadId: 'a42b54b6b3f5c5c90', status: 'completed', message: 'T3 Code ships nightly builds.' }] })} compact />)
    const row = container.querySelector('[data-ui="subagent-activity"]')!
    const summary = row.querySelector('summary')!
    // The row says what the task does, its kind, its time and how it ended, once.
    expect(within(summary as HTMLElement).getByText('Analyze T3 Code repo')).toBeInTheDocument()
    expect(summary.textContent).toContain('Background agent')
    expect(summary.textContent).toContain('1m 00s')
    expect(seen(summary).match(/Completed/g)).toHaveLength(1)
    // No raw id on the row, no stray connector stroke, no nested card, no Instructions disclosure for a short task.
    expect(summary.textContent).not.toContain('a42b54b6b3f5c5c90')
    expect(row.querySelector('[data-ui="subagent-connector"]')).toBeNull()
    expect(row.querySelector('[data-ui="subagent-result"]')).toBeNull()
    expect(screen.queryByText('Instructions')).toBeNull()
    // The output and the provider's id open inline under the row.
    const output = screen.getByText('T3 Code ships nightly builds.')
    expect(output).not.toBeVisible()
    fireEvent.click(summary)
    expect(output).toBeVisible()
    expect(screen.getByText('Task ID a42b54b6b3f5c5c90')).toBeVisible()
  })

  it('a running task shows its live clock and a Stop beside the row, never the state twice', () => {
    const onStop = vi.fn()
    const { container } = render(<ThreadSubagentActivity event={task()} compact onStop={onStop} />)
    const summary = container.querySelector('summary')!
    // Its clock is on the row (the shared one-second tick); the spinner is its state, with no word beside it.
    expect(summary.querySelector('time.thread-task-elapsed')).not.toBeNull()
    expect(seen(summary)).not.toMatch(/Running/)
    expect(container.querySelectorAll('[data-ui="status-signal"][data-state="working"]')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Stop Background agent' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(summary.contains(screen.getByRole('button', { name: 'Stop Background agent' }))).toBe(false)
  })

  it('without a description the row names the kind, never the id', () => {
    const { container } = render(<ThreadSubagentActivity event={task({ action: 'Background command', prompt: undefined, id: 'claude-task:s1:b340hkkku', receiverThreadIds: ['b340hkkku'], agents: [{ threadId: 'b340hkkku', status: 'running' }] })} />)
    const summary = container.querySelector('summary')!
    expect(within(summary as HTMLElement).getByText('Background command')).toBeInTheDocument()
    expect(summary.textContent).not.toContain('b340hkkku')
  })

  it('a long instruction is cut on the row and whole under Instructions', () => {
    const prompt = `Analyze the T3 Code repository end to end.\nList its packages, its release cadence and its community numbers, then compare them with OXESpace in a table.`
    const { container } = render(<ThreadSubagentActivity event={task({ prompt })} />)
    fireEvent.click(container.querySelector('summary')!)
    expect(screen.getByText('Instructions')).toBeVisible()
    expect(container.querySelector('.thread-task-body')!.textContent).toContain('compare them with OXESpace in a table')
  })

  it('the call that started a task is not repeated above the task row', () => {
    const events = [
      { type: 'message', id: 'u1', role: 'user', text: 'Compare T3 Code and OXESpace' },
      { type: 'tool', id: 'agent-call', name: 'Agent', state: 'completed', detail: JSON.stringify({ description: 'Analyze T3 Code repo', prompt: 'Long brief', run_in_background: true }) },
      task(),
      { type: 'message', id: 'a1', role: 'assistant', text: 'Both reviews run in the background.' }
    ] as ThreadEvent[]
    const rows = buildThreadTimeline(events, 'normal')[0].rows
    expect(rows.some(row => row.event.type === 'activity-group' && row.event.events.some(item => item.id === 'agent-call'))).toBe(false)
    expect(rows.some(row => row.event.type === 'subagent')).toBe(true)
  })

  it('the background panel groups running and finished rows, result inline', () => {
    const events: ThreadEvent[] = [
      task(),
      task({ id: 'claude-task:s1:bwphtr3dz', action: 'Background command', prompt: 'Gather community metrics', state: 'completed', startedAt: NOW - 50_000, completedAt: NOW - 43_000,
        receiverThreadIds: ['bwphtr3dz'], agents: [{ threadId: 'bwphtr3dz', status: 'completed', message: 'stars 83.6k' }] })
    ]
    const { container } = render(<ThreadChangesPanel snapshot={{ thread, events }} panel="background" onClose={() => {}} />)
    const groups = [...container.querySelectorAll<HTMLElement>('.thread-task-group')]
    expect(groups.map(group => group.getAttribute('data-group'))).toEqual(['running', 'finished'])
    expect(within(groups[0]).getByText('Analyze T3 Code repo')).toBeInTheDocument()
    expect(within(groups[1]).getByText('Gather community metrics')).toBeInTheDocument()
    // No card inside a row: the result opens inline under its own row.
    expect(container.querySelector('[data-ui="subagent-result"]')).toBeNull()
    expect(container.textContent).not.toContain('View result')
    fireEvent.click(within(groups[1]).getByText('Gather community metrics'))
    expect(within(groups[1]).getByText('stars 83.6k')).toBeVisible()
  })

  it('under the provider tasks an empty local job list is one quiet line, not a second empty state', async () => {
    const { container } = render(<ThreadChangesPanel snapshot={{ thread, events: [task()] }} panel="background" onClose={() => {}} />)
    expect(await screen.findByText('No local jobs in this workspace')).toBeInTheDocument()
    expect(container.querySelector('.bg-jobs-dock-filters')).toBeNull()
    expect(screen.queryByText('No jobs')).toBeNull()
  })

  it('caps long finished lists to 10 visible rows with a quiet expand toggle', () => {
    const finished = Array.from({ length: 14 }, (_, idx) => task({
      id: `claude-task:s1:done-${idx}`,
      prompt: `Finished task ${idx + 1}`,
      state: 'completed',
      startedAt: NOW - (idx + 2) * 10_000,
      completedAt: NOW - (idx + 1) * 10_000,
      receiverThreadIds: [`done-${idx}`],
      agents: [{ threadId: `done-${idx}`, status: 'completed' }]
    }))
    const { container } = render(<ThreadChangesPanel snapshot={{ thread, events: finished }} panel="background" onClose={() => {}} />)
    const finishedGroup = container.querySelector('.thread-task-group[data-group="finished"]')!
    expect(finishedGroup.querySelectorAll('[data-ui="subagent-activity"]')).toHaveLength(10)
    const toggle = within(finishedGroup as HTMLElement).getByRole('button', { name: 'Show 4 more' })
    fireEvent.click(toggle)
    expect(finishedGroup.querySelectorAll('[data-ui="subagent-activity"]')).toHaveLength(14)
    expect(within(finishedGroup as HTMLElement).getByRole('button', { name: 'Show fewer' })).toBeInTheDocument()
  })
})
