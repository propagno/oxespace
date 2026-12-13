import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { groupThreadEvents, summarizeActivity, ThreadActivityGroup } from '../src/components/Threads/ThreadActivityGroup'
import type { ThreadEvent } from '../shared/types/thread'
afterEach(cleanup)
it('keeps twelve separate consecutive tools without swallowing messages or approvals', () => {
  const tools: Extract<ThreadEvent, { type: 'tool' }>[] = Array.from({ length: 12 }, (_, i) => ({ type: 'tool', id: String(i), name: 'commandExecution', state: 'completed', detail: `git show ${i}`, output: `result ${i}`, exitCode: 0, turnId: 'turn' }))
  const blocks = groupThreadEvents([...tools, { type: 'approval', id: 'permission', title: 'Approve', detail: 'Write' }, { ...tools[0], id: 'next' }])
  expect(blocks.map(block => block.type)).toEqual([...Array(12).fill('activity-group'), 'approval', 'activity-group'])
  render(<ThreadActivityGroup events={tools} />)
  expect(screen.getByText(/12 actions/)).toBeVisible()
  expect(screen.getByText(/result 0/, { selector: 'pre' })).not.toBeVisible()
  fireEvent.click(screen.getByText('Ran commands'))
  fireEvent.click(screen.getByText('git show 0', { selector: 'small' }))
  fireEvent.click(screen.getAllByText('Technical details')[0])
  expect(screen.getByText(/result 0/, { selector: 'pre' })).toBeVisible()
})
it('keeps debug output behind a keyboard-accessible control without losing call identity', () => {
  const tool = { type: 'tool', id: 'call-123', state: 'completed', name: 'Read', detail: 'sample.ts' } as const
  render(<ThreadActivityGroup events={[tool]} mode="debug" />)
  const toggle = screen.getByRole('button', { expanded: false })
  expect(screen.getByText(/call-123/)).toBeVisible()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
})

it('classifies infrastructure failures and keeps verbose MCP payloads behind technical details', () => {
  const tool: Extract<ThreadEvent, { type: 'tool' }> = {
    type: 'tool', id: 'mcp', name: 'mcpToolCall', state: 'failed', detail: 'oxespace_quality_check',
    output: `OXESpace main unavailable after 3 attempts: request timed out\n${'diagnostic line\n'.repeat(80)}`
  }
  render(<ThreadActivityGroup events={[tool]} />)
  fireEvent.click(screen.getByText('Used integration'))
  expect(screen.getByText('Response timed out')).toBeVisible()
  expect(screen.getByText('Technical details')).toBeVisible()
  expect(screen.getByText(/diagnostic line/, { selector: 'pre' })).not.toBeVisible()
  fireEvent.click(screen.getByText('Technical details'))
  expect(screen.getByText(/diagnostic line/, { selector: 'pre' })).toBeVisible()
})

describe('transcript view modes', () => {
  const tool = (id: string, name: string, extra: object = {}) => ({ type: 'tool' as const, id, turnId: 't1', name, state: 'completed' as const, detail: '', ...extra })
  const events = [tool('a', 'Bash'), tool('b', 'Bash'), tool('c', 'Edit', { files: [{ path: 'src/a.ts', kind: 'update', source: 'native-patch', state: 'completed' }] }), tool('d', 'Read')]

  it('summarizes what happened without the raw arguments', () => {
    expect(summarizeActivity(events.filter(event => event.type === 'tool'))).toBe('Ran 2 commands, edited 1 file, read 1 file')
    expect(summarizeActivity([tool('x', 'Bash', { detail: 'rm -rf /' })])).toBe('Ran 1 command')
  })

  it('keeps edits visible in every mode and hides quiet tools in summary', () => {
    expect(groupThreadEvents(events as never, 'verbose').map(block => block.type)).toEqual(['activity-group', 'activity-group', 'tool', 'activity-group'])
    expect(groupThreadEvents(events as never, 'normal').map(block => block.type)).toEqual(['activity-group', 'activity-group', 'tool', 'activity-group'])
    expect(groupThreadEvents([...events, { type: 'message', id: 'm', role: 'assistant', text: 'Done' }] as never, 'summary').map(block => block.type)).toEqual(['tool', 'message'])
  })

  it('strips raw <tool_use_error> XML tags and avoids rendering single-line failed command errors twice', () => {
    const failed: Extract<ThreadEvent, { type: 'tool' }> = {
      type: 'tool',
      id: 'err-1',
      name: 'Bash',
      state: 'failed',
      detail: 'npm test',
      output: '<tool_use_error>File does not exist</tool_use_error>',
      exitCode: 1
    }
    const { container } = render(<ThreadActivityGroup events={[failed]} mode="verbose" />)
    expect(container.textContent).not.toContain('<tool_use_error>')
    expect(container.textContent).not.toContain('</tool_use_error>')
    const stepOutput = container.querySelector('[data-ui="step-output"]')
    expect(stepOutput?.textContent).toBe('File does not exist')
    // Diagnostic <p> must not duplicate the exact same text already shown inside [data-ui="step-output"].
    const paragraphs = [...container.querySelectorAll('.thread-tool-diagnostic > p')].map(node => node.textContent)
    expect(paragraphs).not.toContain('File does not exist')
  })
})
