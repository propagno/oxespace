import { beforeEach, describe, expect, it, vi } from 'vitest'
import { countLineChanges, splitLines } from '../../shared/lineDiff'
import { CheckpointCounts } from '../../electron/main/services/conversation/checkpoint-counts'
import { countNative } from '../../electron/main/services/conversation/checkpoint-native'
import { rustChat, rustChatEnabled } from '../../electron/main/services/conversation/rust-chat'

vi.mock('../../electron/main/services/conversation/rust-chat', () => ({
  rustChatEnabled: vi.fn(), rustChat: vi.fn()
}))
vi.mock('../../electron/main/services/conversation/checkpoint-native', () => ({ countNative: vi.fn() }))

const pairs = [
  { before: 'a\nb', after: 'a\nx\ny' },
  { before: 'ação🚀\r\n', after: 'ação🚀\n' },
  { before: 'a\n', after: 'a' },
  { before: 'a', after: 'x\n'.repeat(2001) }
]
const expected = pairs.map(({ before, after }) => countLineChanges(splitLines(before), splitLines(after)))

async function apply() {
  const counts = new CheckpointCounts()
  const targets = pairs.map(() => ({}))
  for (const [i, { before, after }] of pairs.entries()) await counts.add(targets[i], before, after)
  await counts.flush()
  return targets
}

describe('batched checkpoint counts', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(rustChatEnabled).mockImplementation(operation => operation === 'git')
    vi.mocked(rustChat).mockResolvedValue(undefined)
  })

  it('sends only pre/post text and preserves order and missing counts', async () => {
    vi.mocked(rustChat).mockResolvedValueOnce(expected)
    expect(await apply()).toEqual([{ additions: 2, deletions: 1 }, { additions: 1, deletions: 1 }, { additions: 0, deletions: 1 }, {}])
    expect(rustChat).toHaveBeenCalledExactlyOnceWith('git', { files: pairs })
  })

  it('does no RPC with the feature off', async () => {
    vi.mocked(rustChatEnabled).mockReturnValue(false)
    expect(await apply()).toEqual(expected.map(item => item ?? {}))
    expect(rustChat).not.toHaveBeenCalled()
  })

  it('routes large batches to the addon and recovers locally on a missing binary', async () => {
    vi.mocked(rustChatEnabled).mockImplementation(operation => operation === 'checkpoint-auto')
    await apply()
    for (const base of ['x'.repeat(2500), 'ação 🚀\n'.repeat(500)]) {
      const sparse = new CheckpointCounts()
      for (let i = 0; i < 32; i++) await sparse.add({}, base, base + 'x')
      await sparse.flush()
    }
    expect(countNative).not.toHaveBeenCalled()
    const batch = new CheckpointCounts()
    const targets = Array.from({ length: 32 }, () => ({}))
    vi.mocked(countNative).mockResolvedValueOnce(undefined)
    for (const target of targets) await batch.add(target, 'a\n'.repeat(1200), 'a\n'.repeat(1200) + 'x')
    await batch.flush()
    expect(countNative).toHaveBeenCalledOnce()
    expect(rustChat).not.toHaveBeenCalled()
    expect(targets).toEqual(targets.map(() => ({ additions: 1, deletions: 1 })))
  })

  it('backs off per checkpoint and probes the addon again after recovery', async () => {
    vi.mocked(rustChatEnabled).mockImplementation(operation => operation === 'checkpoint-auto')
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1)
    const batch = new CheckpointCounts()
    const base = 'a\n'.repeat(1200)
    const run = async () => {
      const targets = Array.from({ length: 32 }, () => ({}))
      for (const target of targets) await batch.add(target, base, base + 'x')
      await batch.flush()
      expect(targets).toEqual(targets.map(() => ({ additions: 1, deletions: 1 })))
    }
    try {
      vi.mocked(countNative).mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(Array.from({ length: 32 }, () => ({ additions: 1, deletions: 1 })))
      await run()
      await run()
      expect(countNative).toHaveBeenCalledOnce()
      clock.mockReturnValue(1002)
      await run()
      expect(countNative).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
    }
  })

  it('recomputes the entire batch after disconnect, malformed result or version mismatch', async () => {
    vi.mocked(rustChat).mockRejectedValueOnce(Error('disconnected'))
      .mockResolvedValueOnce([null, null, null, { additions: -1, deletions: 0 }])
      .mockResolvedValueOnce([null])
      .mockResolvedValueOnce(undefined)
    for (let i = 0; i < 4; i++) expect(await apply()).toEqual(expected.map(item => item ?? {}))
  })

  it('rejects incomplete or impossible native counts before applying any result', async () => {
    vi.mocked(rustChatEnabled).mockImplementation(operation => operation === 'checkpoint-node')
    vi.mocked(countNative)
      .mockResolvedValueOnce(new Array(pairs.length))
      .mockResolvedValueOnce([{ additions: 1, deletions: 1 }, { additions: 99, deletions: 1 }, ...expected.slice(2)])
      .mockResolvedValueOnce([{ additions: 0, deletions: 0 }, ...expected.slice(1)])
      .mockRejectedValueOnce(Error('work budget exceeded'))
    for (let i = 0; i < 4; i++) expect(await apply()).toEqual(expected.map(item => item ?? {}))
    expect(countNative).toHaveBeenCalledTimes(4)
    expect(rustChat).not.toHaveBeenCalled()
  })

  it('flushes in bounded batches and handles large pairs locally', async () => {
    const counts = new CheckpointCounts()
    for (let i = 0; i < 65; i++) await counts.add({}, 'x', 'y')
    const large = {}
    await counts.add(large, 'x'.repeat(1024 * 1024), 'y')
    await counts.flush()
    expect(large).toEqual({ additions: 1, deletions: 1 })
    expect(vi.mocked(rustChat).mock.calls.map(([, input]) => (input as { files: unknown[] }).files.length)).toEqual([64, 1])
  })
})
