import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { BackgroundJobUpdateEvent } from '../../shared/types/background'
import { useBackgroundStore } from '../../src/store/background.store'

describe('background.store', () => {
  let updateHandler: ((event: BackgroundJobUpdateEvent) => void) | null = null

  beforeEach(() => {
    updateHandler = null
    useBackgroundStore.setState({ jobsByWorkspace: {}, outputByJob: {}, expandedJobId: null })
    window.oxe = {
      ...window.oxe,
      background: {
        list: vi.fn().mockResolvedValue([]),
        start: vi.fn().mockImplementation(async (input) => {
          const job = createJob(input.workspaceId)
          updateHandler?.({ job })
          return job
        }),
        stop: vi.fn(),
        remove: vi.fn(),
        getOutput: vi.fn(),
        onOutput: vi.fn(() => vi.fn()),
        onUpdate: vi.fn((handler) => {
          updateHandler = handler
          return vi.fn()
        })
      }
    }
  })

  test('shares a slow list and retains updates, additions and removals made while waiting', async () => {
    const workspaceId = 'workspace-1'
    const first = createJob(workspaceId)
    const second = { ...first, id: 'second' }
    const removed = { ...first, id: 'removed' }
    useBackgroundStore.setState({ jobsByWorkspace: { [workspaceId]: [first, removed] } })
    const pending = Promise.withResolvers<typeof first[]>()
    vi.mocked(window.oxe.background.list).mockReturnValueOnce(pending.promise)
    const state = useBackgroundStore.getState()
    const unsubscribe = state.subscribe()
    const reads = [state.loadJobs(workspaceId), state.loadJobs(workspaceId)]
    updateHandler?.({ job: { ...first, status: 'exited', finishedAtMs: 2, exitCode: 0 } })
    updateHandler?.({ job: second })
    await state.removeJob(workspaceId, removed.id)
    pending.resolve([first, removed])
    await Promise.all(reads)
    expect(window.oxe.background.list).toHaveBeenCalledTimes(1)
    expect(useBackgroundStore.getState().jobsByWorkspace[workspaceId]).toMatchObject([
      { id: first.id, status: 'exited' }, { id: second.id, status: 'running' }
    ])
    unsubscribe()
  })

  test('keeps a terminal update ahead of a late start acknowledgement', async () => {
    const workspaceId = 'workspace-1'
    const state = useBackgroundStore.getState()
    const unsubscribe = state.subscribe()
    const starting = state.startJob({ workspaceId, workspaceRootPath: '/repo', command: 'test' })
    updateHandler?.({ job: { ...createJob(workspaceId), status: 'failed', finishedAtMs: 2, exitCode: 1 } })
    await starting
    expect(useBackgroundStore.getState().jobsByWorkspace[workspaceId][0].status).toBe('failed')
    unsubscribe()
  })

  test('does not duplicate a job when update event arrives before start resolves', async () => {
    const unsubscribe = useBackgroundStore.getState().subscribe()

    await useBackgroundStore.getState().startJob({
      workspaceId: 'workspace-1',
      workspaceRootPath: 'C:/repo',
      command: 'npm run build',
      confirmed: true
    })

    const jobs = useBackgroundStore.getState().jobsByWorkspace['workspace-1']
    expect(jobs).toHaveLength(1)
    expect(jobs[0].id).toBe('job-1')

    unsubscribe()
  })
})

function createJob(workspaceId: string) {
  return {
    id: 'job-1',
    workspaceId,
    label: 'npm run build',
    command: 'npm run build',
    cwd: 'C:/repo',
    status: 'running' as const,
    exitCode: null,
    startedAtMs: 1,
    finishedAtMs: null
  }
}
