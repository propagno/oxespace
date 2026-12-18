import { afterEach, expect, it, vi } from 'vitest'
import { readPlacesCache, writePlacesCache, type PlacesCacheEntry } from '../../src/components/Threads/placesCache'
import { observePlaces } from '../../src/components/Threads/placesReads'
import type { PlacesBridge } from '../../src/components/Threads/placesModel'
import type { ThreadPlaceDiff } from '../../shared/types/thread-places'

afterEach(() => { vi.unstubAllGlobals() })

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

it('shares one diff per batch and schedules one fresh read after an overlapping burst', async () => {
  let notify!: (event: { threadId: string }) => void
  const off = vi.fn()
  let resolve!: (value: ThreadPlaceDiff) => void
  const places = vi.fn().mockResolvedValue({ places: [], capped: false, refused: 0 })
  const placeDiff = vi.fn().mockReturnValueOnce(new Promise(done => { resolve = done })).mockResolvedValue(undefined)
  const api: PlacesBridge = {
    places, placeDiff, onPlacesChanged(listener) { notify = listener; return off }
  }
  const updates: string[] = []
  const attach = (id: string) => observePlaces(api, 't', async (list, diff, signal) => {
    await list
    await diff('tree')
    if (!signal.aborted) updates.push(id)
  })
  const badge = attach('badge')
  const panel = attach('panel')
  await flush()
  expect(places).toHaveBeenCalledOnce()
  expect(placeDiff).toHaveBeenCalledExactlyOnceWith('t', 'tree')
  for (let i = 0; i < 10; i++) notify({ threadId: 't' })
  panel()
  expect(off).not.toHaveBeenCalled()
  resolve({} as ThreadPlaceDiff)
  await flush()
  expect(places).toHaveBeenCalledTimes(2)
  expect(placeDiff).toHaveBeenCalledTimes(2)
  expect(updates).toEqual(['badge', 'badge'])
  notify({ threadId: 'other' })
  await flush()
  expect(places).toHaveBeenCalledTimes(2)
  badge()
  expect(off).toHaveBeenCalledOnce()
})

it('skips hidden Git requests and cancels queued work on last release', async () => {
  let visible!: (value: boolean) => void
  vi.stubGlobal('oxe', { diagnostics: { onWindowVisible(cb: typeof visible) { visible = cb; cb(false) } } })
  const places = vi.fn().mockResolvedValue({ places: [], capped: false, refused: 0 })
  const stop = observePlaces({ places }, 't', async list => { await list })
  await flush()
  expect(places).not.toHaveBeenCalled()
  visible(true)
  await flush()
  expect(places).toHaveBeenCalledOnce()
  visible(false)
  visible(true)
  stop()
  await flush()
  expect(places).toHaveBeenCalledOnce()
})

it('limits the aggregate retained diff budget and removes stale entries on oversize replacement', () => {
  vi.stubGlobal('oxe', { thread: {} })
  const entry = (length: number): PlacesCacheEntry => ({
    places: [], capped: false, collisions: {},
    groups: { tree: {
      kind: 'git', branchSwitch: null,
      task: { base: 'main', compiledAt: 1, includeUncommitted: true, files: [{
        path: 'file.ts', additions: 1, deletions: 0, mtime: null,
        hunks: [{ header: '@@', lines: [{ type: 'added', content: 'x'.repeat(length), oldLineNo: null, newLineNo: 1 }] }]
      }] }
    } }
  })
  writePlacesCache('old', entry(5 * 1024 * 1024))
  const recent = entry(4 * 1024 * 1024)
  writePlacesCache('recent', recent)
  expect(readPlacesCache('old')).toBeUndefined()
  expect(readPlacesCache('recent')).toBe(recent)
  writePlacesCache('recent', entry(9 * 1024 * 1024))
  expect(readPlacesCache('recent')).toBeUndefined()
  for (let i = 0; i <= 40; i++) writePlacesCache(String(i), entry(10))
  expect(readPlacesCache('0')).toBeUndefined()
  expect(readPlacesCache('40')).toBeDefined()
})
