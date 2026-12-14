import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThreadLiveActivity } from '../../src/components/Threads/ThreadLiveActivity'
import type { ThreadSnapshot } from '../../shared/types/thread'

const priorOxe = Object.getOwnPropertyDescriptor(window, 'oxe')

beforeEach(() => {
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: {} } })
})

afterEach(() => {
  cleanup()
  if (priorOxe) Object.defineProperty(window, 'oxe', priorOxe)
  else Reflect.deleteProperty(window, 'oxe')
  vi.useRealTimers()
})

function runningSnapshot(): ThreadSnapshot {
  const now = 10_000
  return {
    thread: {
      id: 'thread-motion',
      workspaceId: 'workspace',
      projectId: 'project',
      rootPath: '/project',
      provider: 'antigravity',
      nativeSessionId: 'native',
      title: 'Working',
      pinned: false,
      status: 'running',
      createdAt: now - 5_000,
      updatedAt: now,
      connection: { state: 'connected', attempt: 0, changedAt: now - 5_000, lastHeartbeatAt: now }
    },
    turns: [{ id: 'turn-1', sequence: 1, status: 'running', startedAt: now - 5_000, configuration: {} }],
    events: [
      { type: 'message', id: 'turn-1', role: 'user', text: 'Analyze this' },
      { type: 'activity', id: 'think-1', phase: 'reasoning', at: now - 4_000 }
    ]
  }
}

describe('ThreadLiveActivity OXESpace motion indicator', () => {
  it('renders the animated OXESpace motion mark and live elapsed clock even during silent thinking periods in normal mode', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const { container } = render(
      <ThreadLiveActivity snapshot={runningSnapshot()} viewMode="normal" onCheckState={vi.fn()} />
    )

    const status = screen.getByRole('status')
    expect(status).toBeInTheDocument()
    expect(container.querySelector('[data-ui="oxespace-motion"]')).not.toBeNull()
    expect(status).not.toHaveTextContent(/5s/)
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent(/5s/)
  })

  it('surfaces the active running tool target in normal mode during streaming', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const snapshot = runningSnapshot()
    snapshot.events.push({
      type: 'tool',
      id: 'write-1',
      name: 'Write',
      state: 'running',
      detail: JSON.stringify({ file_path: '/project/src/server.mjs' }),
      startedAt: 8_000
    })

    render(<ThreadLiveActivity snapshot={snapshot} />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent(/Editing files · server\.mjs/)
    expect(status).not.toHaveTextContent(/5s/)
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent(/5s/)
  })
})
