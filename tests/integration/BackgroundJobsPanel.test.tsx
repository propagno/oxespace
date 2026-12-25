import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { observedCommands } from '../../src/components/Background/commandObservations'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { BackgroundJobsPanel } from '../../src/components/Background/BackgroundJobsPanel'
import { useBackgroundStore } from '../../src/store/background.store'

describe('Background activity', () => {
  beforeEach(() => {
    useBackgroundStore.setState({ jobsByWorkspace: { 'workspace-1': [] }, outputByJob: {}, expandedJobId: null })
    window.oxe = {
      background: { list: vi.fn().mockResolvedValue([]) },
      delegation: {
        status: vi.fn().mockResolvedValue({ tasks: [{
          id: 'task-1', objective: 'Review the release', state: 'running',
          branch: 'feat/release', agentProfileId: 'codex', updatedAt: Date.now(),
          lastReport: 'Checking tests.'
        }], nextCursor: null }),
        onChanged: vi.fn(() => vi.fn())
      }
    } as never
  })

  test('shows a managed job waiting for memory while keeping the stop action', async () => {
    vi.mocked(window.oxe.background.list).mockResolvedValueOnce([{
      id: 'waiting', workspaceId: 'workspace-1', label: 'Check types', command: 'tsc --noEmit',
      cwd: '/repo', status: 'pending', queueReason: 'memory', startedAtMs: Date.now(), finishedAtMs: null, exitCode: null
    }])
    const view = render(<BackgroundJobsPanel workspaceId="workspace-1" />)
    expect(await screen.findByText('Waiting for free memory')).toBeVisible()
    expect(screen.getByRole('button', { name: /Stop.*Check types/i })).toBeEnabled()
    view.unmount()
  })

  test('shows a queued build separately from running jobs and allows keyboard cancellation', async () => {
    const user = userEvent.setup()
    window.oxe.background.stop = vi.fn().mockResolvedValue(undefined)
    vi.mocked(window.oxe.background.list).mockResolvedValueOnce([{
      id: 'queued', workspaceId: 'workspace-1', label: 'Build', command: 'npm run build',
      cwd: '/repo', status: 'pending', startedAtMs: Date.now(), finishedAtMs: null, exitCode: null
    }])
    const view = render(<BackgroundJobsPanel workspaceId="workspace-1" />)
    expect(await screen.findByText('Queued')).toBeVisible()
    const stop = screen.getByRole('button', { name: /Stop.*Build/i })
    stop.focus()
    await user.keyboard('{Enter}')
    expect(window.oxe.background.stop).toHaveBeenCalledWith('queued')
    expect(screen.queryByText('Queued')).toBeNull()
    view.unmount()
  })

  const started = '2026-12-15T22:47:15-03:00'
  const launch: ThreadEvent = { type: 'tool', id: 'a', name: 'commandExecution', state: 'completed',
    startedAt: Date.parse(started) - 1000, completedAt: Date.parse(started) + 1000, exitCode: 0,
    detail: 'Start-Process pwsh -WindowStyle Hidden -PassThru',
    output: '1234\n' + JSON.stringify({ owner: 1234, started, state: 'running' }, null, 2) }
  const status: ThreadEvent = { ...launch, id: 'b', detail: 'Get-Content status.json', completedAt: Date.parse(started) + 120000,
    output: JSON.stringify({ owner: 1234, started, state: 'failed', finished: '2026-12-15T22:49:15-03:00' }) + '\npassword=private-value' }

  test('retains detached work after the turn and shows the reported failure despite launcher exit zero', async () => {
    const user = userEvent.setup()
    const snapshot = { thread: { id: 'chat', status: 'idle' }, events: [launch] } as ThreadSnapshot
    const view = render(<BackgroundJobsPanel workspaceId="workspace-1" inConversation conversation={snapshot} />)
    expect(screen.getByText('Last report said running')).toBeVisible()
    expect(screen.queryByText('No background activity')).toBeNull()
    view.rerender(<BackgroundJobsPanel workspaceId="workspace-1" inConversation conversation={{ ...snapshot, events: [launch, status] }} />)
    expect(screen.getByText('Reported failure')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull()
    await user.click(screen.getByText('External process · PID 1234'))
    expect(screen.getByText(launch.detail)).toBeVisible()
    expect(document.body.textContent).not.toContain('private-value')
    view.unmount()
  })

  test('ignores recycled PIDs, stale reports and synchronous launchers', () => {
    const recycled = { ...status, output: status.output!.replace(started, '2026-12-16T22:47:15-03:00') }
    expect(observedCommands([launch, recycled], false)[0].report?.state).toBe('running')
    expect(observedCommands([launch, status, launch], false)[0].report?.state).toBe('failed')
    expect(observedCommands([{ ...launch, detail: 'Start-Process pwsh -Wait' }], false)).toEqual([])
    expect(observedCommands([{ ...launch, output: undefined }], false)[0].report).toBeUndefined()
  })

  test('keeps active provider commands visible only in live conversations', () => {
    const cmd = { ...launch, detail: 'npm test', state: 'running' as const, output: undefined, completedAt: undefined }
    expect(observedCommands([cmd], true)).toHaveLength(1)
    expect(observedCommands([cmd], false)).toHaveLength(0)
  })

  test('keeps the child live after its parent finishes, coalesces bursts and clears old scopes', async () => {
    const api = window.oxe.delegation
    const first = Promise.withResolvers<Awaited<ReturnType<typeof api.status>>>()
    vi.mocked(api.status).mockReturnValueOnce(first.promise)
    const parent = { thread: { id: 'parent', status: 'idle', lastTurnStatus: 'completed' }, events: [] } as ThreadSnapshot
    const view = render(<BackgroundJobsPanel workspaceId="workspace-1" conversation={parent} />)
    const notify = vi.mocked(api.onChanged).mock.calls[0][0]
    act(() => {
      notify({ workspaceId: 'another', taskId: 'hidden' })
      for (let i = 0; i < 100; i++) notify({ workspaceId: 'workspace-1', taskId: 'task-1' })
    })
    expect(api.status).toHaveBeenCalledTimes(1)
    await act(async () => first.reject(new Error('stale read')))
    expect(api.status).toHaveBeenCalledTimes(2)
    await userEvent.click(screen.getByRole('button', { name: 'Delegated work' }))
    expect(await screen.findByText('Review the release')).toBeVisible()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(screen.queryByText('stale read')).toBeNull()
    const next = Promise.withResolvers<Awaited<ReturnType<typeof api.status>>>()
    vi.mocked(api.status).mockReturnValueOnce(next.promise)
    view.rerender(<BackgroundJobsPanel workspaceId="workspace-2" />)
    expect(screen.queryByTestId('delegated-work-count')).toBeNull()
    await act(async () => next.resolve({ enabled: true, tasks: [], nextCursor: null }))
  })

  test('separates local jobs from delegated agent work and eagerly shows the delegated count badge', async () => {
    const user = userEvent.setup()
    render(<BackgroundJobsPanel workspaceId="workspace-1" />)
    expect(screen.getByText('No jobs')).toBeInTheDocument()
    // Delegated work loads eagerly on mount and shows its count badge before clicking the tab.
    expect(await screen.findByTestId('delegated-work-count')).toHaveTextContent('1')
    await user.click(screen.getByRole('button', { name: 'Delegated work' }))
    expect(await screen.findByText('Review the release')).toBeVisible()
    expect(screen.getByText('Checking tests.')).toBeVisible()
    expect(screen.queryByText('No jobs')).not.toBeInTheDocument()
  })
})
