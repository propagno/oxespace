import { afterEach, expect, it, vi } from 'vitest'
import { worktreeDiffSummaryNative } from '../../electron/main/services/terminal/oxed-domain-clients'

const daemon = vi.hoisted(() => ({ supportsCheckedWorktreeDiff: true, requestRpc: vi.fn() }))
vi.mock('../../electron/main/services/terminal/daemon-pty-module', () => ({
  getActivePtyDaemonClient: () => daemon
}))

const file = { status: 'M', path: 'src/main.ts', additions: 2, deletions: 1, binary: false }
const summary = { branch: 'main', files: [file], additions: 2, deletions: 1 }

afterEach(() => {
  vi.unstubAllEnvs()
  daemon.supportsCheckedWorktreeDiff = true
  daemon.requestRpc.mockReset()
})

it('bypasses a legacy daemon or an explicitly disabled summary', async () => {
  daemon.supportsCheckedWorktreeDiff = false
  expect(await worktreeDiffSummaryNative('/repo')).toBeNull()
  daemon.supportsCheckedWorktreeDiff = true
  vi.stubEnv('OXESPACE_NATIVE_GIT_SUMMARY', '0')
  expect(await worktreeDiffSummaryNative('/repo')).toBeNull()
  expect(daemon.requestRpc).not.toHaveBeenCalled()
})

it('accepts complete totals and falls back on inconsistent or invalid responses', async () => {
  vi.stubEnv('OXESPACE_NATIVE_GIT_SUMMARY', '1')
  daemon.requestRpc.mockResolvedValueOnce(summary)
  expect(await worktreeDiffSummaryNative('/repo')).toEqual(summary)
  for (const response of [null, {}, { ...summary, additions: 3 }, { ...summary, files: [{ ...file, status: 'R' }] }]) {
    daemon.requestRpc.mockResolvedValueOnce(response)
    expect(await worktreeDiffSummaryNative('/repo')).toBeNull()
  }
  daemon.requestRpc.mockRejectedValueOnce(new Error('worktree_diff_busy'))
  expect(await worktreeDiffSummaryNative('/repo')).toBeNull()
})
