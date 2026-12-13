import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { indexAgents } from '../../src/components/Threads/parallelAgentModel'
import { ParallelAgents } from '../../src/components/Threads/ParallelAgents'
import { CollisionChips } from '../../src/components/Threads/CollisionChips'
import { ThreadSubagentActivity } from '../../src/components/Threads/ThreadSubagentActivity'
import type { ThreadSnapshot } from '../../shared/types/thread'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps follow-up instructions in disclosure and distinguishes child work from the primary agent', async () => {
  const report = { type: 'subagent', id: 'e', action: 'sendInput', state: 'completed', signalAt: Date.now(),
    receiverThreadIds: ['opaque-id'], agents: [{ threadId: 'opaque-id', status: 'running' }], prompt: 'Please check again' } as const
  const event = { ...report, agents: [...report.agents], receiverThreadIds: [...report.receiverThreadIds] }
  const snapshot = { thread: { status: 'running', provider: 'codex' }, events: [event] } as ThreadSnapshot
  render(<><ThreadSubagentActivity event={event} roster={indexAgents(snapshot.events)} compact /><ParallelAgents snapshot={snapshot} /></>)
  const summary = screen.getByText(/Subagent 1/).closest('summary')!
  expect(summary).not.toHaveTextContent(report.prompt)
  await userEvent.click(summary)
  expect(screen.getByText(report.prompt)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Active subagents: 1 of 1' }))
  const panel = within(screen.getByRole('dialog'))
  expect(panel.getByText('Primary · Codex')).toBeVisible()
  expect(panel.getByText(/opaque-id/)).not.toBeVisible()
  await userEvent.click(panel.getByText('Subagent 1'))
  expect(panel.getByText(/opaque-id/)).toBeVisible()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('groups overlapping edits behind one control without dropping conversations or paths', async () => {
  const others = ['First', 'Second', 'Third'].map(title => ({ title, conversationId: title }))
  vi.stubGlobal('oxe', { thread: { collisions: async () => [{ file: 'src/one.ts', others }, { file: 'src/two.ts', others }] } })
  render(<CollisionChips threadId="t" compact />)
  await userEvent.click(await screen.findByRole('button', { name: /Files edited in other conversations/ }))
  const panel = within(screen.getByRole('dialog'))
  for (const { title } of others) expect(panel.getByRole('button', { name: title })).toBeVisible()
  expect(panel.getAllByText('src/two.ts')).toHaveLength(3)
})
