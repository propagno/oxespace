import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadMcpReceipts } from '../src/components/Threads/ThreadMcpReceipts'
import type { McpThreadEvent } from '../shared/types/agent-activity'

vi.mock('../src/components/Threads/ThreadActivityGroup', () => ({
  ThreadActivityGroup: ({ events }: { events: McpThreadEvent['payload'][] }) =>
    <output>{events.map(event => event.id + '-' + event.state).join(',')}</output>
}))

const receipt = (threadId: string, id: string): McpThreadEvent => ({
  schemaVersion: 2, eventId: id, threadId, sequence: 1, createdAt: 1, updatedAt: 2, generation: 1,
  payload: { type: 'tool', name: 'oxespace_git', detail: 'status', id, state: 'completed' }
})

afterEach(() => {
  cleanup()
  delete (window as { oxe?: unknown }).oxe
})

describe('MCP thread execution receipts', () => {
  it('keeps only receipts belonging to the thread, deduplicates provider IDs and tears down the push listener', async () => {
    const stop = vi.fn()
    const mcpTimeline = vi.fn(async () => [receipt('a', 'provider'), receipt('a', 'local'), receipt('b', 'private')])
    const agentActivity = { mcpTimeline, onChanged: () => stop }
    ;(window as unknown as { oxe: unknown }).oxe = { agentActivity }
    const view = render(<ThreadMcpReceipts threadId="a" events={[receipt('a', 'provider').payload]} />)
    const details = await screen.findByTestId('thread-mcp-receipts')
    fireEvent.click(details.querySelector('summary')!)
    expect((await screen.findByRole('status')).textContent).toBe('local-completed')
    view.unmount()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('discards a late read once a more recent refresh is available', async () => {
    let resolve!: (rows: McpThreadEvent[]) => void
    const pending = new Promise<McpThreadEvent[]>(done => { resolve = done })
    let notify!: () => void
    const mcpTimeline = vi.fn().mockReturnValueOnce(pending).mockResolvedValue([])
    const agentActivity = { mcpTimeline, onChanged: (fn: () => void) => { notify = fn; return () => undefined } }
    ;(window as unknown as { oxe: unknown }).oxe = { agentActivity }
    render(<ThreadMcpReceipts threadId="a" events={[]} />)
    await act(async () => { notify() })
    await waitFor(() => expect(mcpTimeline).toHaveBeenCalledTimes(2))
    await act(async () => { resolve([receipt('a', 'late')]) })
    expect(screen.queryByTestId('thread-mcp-receipts')).toBeNull()
  })
})
