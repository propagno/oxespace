// OXE-516: a background poll (`poll: true`) of the GitHub CLI status or the pull request status never waits on gh:
// a first reading still on its way answers at once with `pending`, and the next ask gets the reading. An ask without
// `poll` (Settings, an agent) waits as before. Fake ipcMain, a fake service that takes 5 s, fake timers.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createFakeIpcMain, type FakeIpcMain } from '../helpers/fake-ipc-main'
import type { AppDatabase } from '../../electron/main/db'
import type { GitHubService } from '../../electron/main/services/github.service'
import { IPC_CHANNELS } from '../../shared/types/ipc'

const ipcMain: FakeIpcMain = createFakeIpcMain()
vi.mock('electron', () => ({ ipcMain, BrowserWindow: { getAllWindows: () => [] } }))
const { registerGitHubIpc, POLL_ANSWER_MS } = await import('../../electron/main/ipc/github.ipc')

afterEach(() => { vi.useRealTimers() })

const PR = { number: 7, title: 'Fix', state: 'OPEN', isDraft: false, url: null, headRefName: 'feat', baseRefName: 'main', mergeable: null, reviewDecision: null, autoMerge: false, checks: [] }
const CLI = { available: true, authenticated: true, user: 'octocat', host: 'github.com', message: null, path: 'gh' }

/** gh takes 5 s; a read already on its way is shared, and a finished one is kept, like main's BackgroundRead. */
function slowService() {
  const reads = new Map<string, Promise<unknown>>()
  const calls = { cli: 0, pr: 0 }
  const kept = (key: 'cli' | 'pr', value: unknown) => {
    if (!reads.has(key)) { calls[key] += 1; reads.set(key, new Promise(resolve => setTimeout(() => resolve(value), 5_000))) }
    return reads.get(key)
  }
  const service = { getCliStatus: () => kept('cli', CLI), getPullRequestStatus: () => kept('pr', PR) } as unknown as GitHubService
  return { service, calls }
}

describe('OXE-516 · first readings of a poll answer at once', () => {
  test('a poll gets pending within POLL_ANSWER_MS, then the reading; an ask without poll waits for gh', async () => {
    vi.useFakeTimers()
    for (const channel of ipcMain.channels()) ipcMain.removeHandler(channel)
    const { service, calls } = slowService()
    registerGitHubIpc({} as AppDatabase, service)
    expect(POLL_ANSWER_MS).toBeLessThan(1_000)
    const input = { workspaceId: 'ws-1', rootPath: '/repo', poll: true }

    for (const [channel, value] of [[IPC_CHANNELS.github.getPullRequestStatus, PR], [IPC_CHANNELS.github.getCliStatus, CLI]] as const) {
      let first: unknown
      void ipcMain.invoke(channel, input).then(answer => { first = answer })
      await vi.advanceTimersByTimeAsync(POLL_ANSWER_MS)
      expect(first, channel).toMatchObject({ pending: true })
      let waited: unknown
      void ipcMain.invoke(channel, { workspaceId: 'ws-1', rootPath: '/repo' }).then(answer => { waited = answer })
      await vi.advanceTimersByTimeAsync(POLL_ANSWER_MS)
      expect(waited, channel).toBeUndefined()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(waited, channel).toEqual(value)
      let next: unknown
      void ipcMain.invoke(channel, input).then(answer => { next = answer })
      await vi.advanceTimersByTimeAsync(0)
      expect(next, channel).toEqual(value)
    }
    // One gh read each, shared by every ask.
    expect(calls).toEqual({ cli: 1, pr: 1 })
  })
})
