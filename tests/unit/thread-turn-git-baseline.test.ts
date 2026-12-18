// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { markUndoIncomplete, ThreadTurnTracker } from '../../electron/main/services/conversation/thread-turns'
import type { ThreadSnapshot } from '../../shared/types/thread'
import type { ThreadCheckpointService } from '../../electron/main/services/conversation/thread-checkpoints'

const reads = vi.hoisted(() => ({ status: vi.fn(), git: vi.fn() }))
vi.mock('../../electron/main/services/conversation/thread-git-status', () => ({ threadGitStatus: reads.status, threadGitBaseline: async () => { throw Error('legacy git') } }))
vi.mock('../../electron/main/utils/safe-git', () => ({ execGit: reads.git }))

const begin = vi.fn(async (_input: unknown) => 'checkpoint')
const tracker = () => new ThreadTurnTracker({ begin } as unknown as ThreadCheckpointService, vi.fn(), vi.fn())

it('indicates failed capture and records a late failure once without rewriting events', async () => {
  const incomplete = vi.fn()
  const turns = new ThreadTurnTracker({ begin } as unknown as ThreadCheckpointService, vi.fn(), vi.fn(), incomplete)
  begin.mockRejectedValueOnce(Error('private'))
  await turns.begin('id', 'turn', process.cwd(), 'test')
  expect(incomplete).toHaveBeenCalledWith('id', 'turn')
  expect(turns.hasCheckpoints('turn')).toBe(false)
  const snapshot = { thread: { id: 'id' }, turns: [{ id: 'turn', status: 'completed' }], events: [] } as unknown as ThreadSnapshot
  const history = { write: vi.fn() }
  const notify = vi.fn()
  markUndoIncomplete(history, snapshot, 'turn', notify)
  markUndoIncomplete(history, snapshot, 'turn', notify)
  expect(snapshot.turns?.[0].undoIncomplete).toBe(true)
  expect(history.write).toHaveBeenCalledWith(snapshot, { eventsFrom: 0, turnsFrom: 0 })
  expect(notify).toHaveBeenCalledOnce()
})

beforeEach(() => {
  begin.mockClear()
  reads.git.mockReset().mockResolvedValue({ stdout: 'abcdef\n' })
  reads.status.mockReset().mockResolvedValue('')
})

it('reads HEAD concurrently and skips binary diff only for a verified clean checkout', async () => {
  let finish!: (text: string) => void
  reads.status.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve }))
  const turns = tracker()
  const task = turns.begin('id', 'turn', process.cwd(), 'test')
  await Promise.resolve()
  expect(reads.git).toHaveBeenCalledWith(process.cwd(), ['rev-parse', '--verify', '--quiet', 'HEAD'], expect.anything())
  expect(begin).not.toHaveBeenCalled()
  finish('')
  await task
  expect(reads.git).toHaveBeenCalledOnce()
  expect(begin).toHaveBeenCalledWith(expect.objectContaining({ statusOutput: '', baseCommit: 'abcdef' }))
  expect(turns.hasBaseline('id')).toBe(true)
})

it('keeps tracked changes and untracked paths on the full diff path', async () => {
  const status = ' M tracked\0?? new\0'
  reads.status.mockResolvedValue(status)
  reads.git.mockResolvedValue({ stdout: 'binary patch' })
  expect(await tracker().workingState(process.cwd(), status, 'abcdef')).toEqual({
    patch: 'binary patch', untracked: new Set(['new'])
  })
  expect(reads.git.mock.calls[0][1]).toContain('--binary')
})

it('preserves checkpoints without pretending a repository without HEAD has a baseline', async () => {
  reads.git.mockRejectedValue(Object.assign(new Error('no HEAD'), { code: 1 }))
  const turns = tracker()
  await turns.begin('id', 'turn', process.cwd(), 'test')
  expect(begin).toHaveBeenCalledWith(expect.objectContaining({ baseCommit: '' }))
  expect(turns.hasBaseline('id')).toBe(false)
  expect(turns.hasCheckpoints('turn')).toBe(true)
  expect(reads.git).toHaveBeenCalledOnce()
})

it('retries the full baseline after an inconclusive HEAD lookup', async () => {
  reads.git.mockRejectedValueOnce(new Error('timeout'))
  const turns = tracker()
  await turns.begin('id', 'turn', process.cwd(), 'test')
  expect(reads.git.mock.calls[1][1]).toContain('--binary')
  expect(turns.hasBaseline('id')).toBe(true)
})
