import { afterEach, expect, it, vi } from 'vitest'
import { cacheBudget, memoryPressure, observeAvailableMemory, onMemoryPressure } from '../../src/lib/memoryPressure'
import { createWindowWork } from '../../src/lib/windowWork'
import { runIdlePreload } from '../../src/lib/idlePreload'
import { retainThreadSnapshots } from '../../src/store/threadSnapshotCache'
import type { ThreadSnapshot } from '../../shared/types/thread'

let at = 0
function sample(available: number) { observeAvailableMemory(available, 100, ++at) }
afterEach(() => { sample(90); sample(90) })

it('ignores stale samples, trims only reconstructible history and requires two readings for recovery', () => {
  const notify = vi.fn()
  const release = onMemoryPressure(notify)
  sample(12)
  expect(cacheBudget(100)).toBe(50)
  sample(7)
  expect(cacheBudget(100)).toBe(25)
  sample(1)
  expect(cacheBudget(100)).toBe(0)
  observeAvailableMemory(80, 100, at - 1)
  sample(90)
  expect(memoryPressure()).toBe('critical')
  const snapshot = {} as ThreadSnapshot
  const result = retainThreadSnapshots({
    snapshots: { left: snapshot, right: snapshot, old: snapshot },
    order: ['left', 'old', 'right'], pinned: ['left', 'right']
  }, new Set(['left', 'old', 'right']))
  expect(result.order).toEqual(['left', 'right'])
  sample(90)
  expect(memoryPressure()).toBe('normal')
  release()
  sample(7)
  expect(notify.mock.calls.flat()).toEqual(['moderate', 'high', 'critical', 'normal'])
})

it('gives previews priority, drops cancelled jobs and recovers from errors', async () => {
  const work = createWindowWork()
  const order: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const live = Array.from({ length: 3 }, () => work.schedule('visible', () => gate))
  const idle = work.schedule('idle', async () => order.push('idle'))
  const abort = new AbortController()
  const removed = work.schedule('visible', async () => order.push('removed'), abort.signal)
  abort.abort()
  const next = work.schedule('visible', async () => { order.push('next'); throw new Error('offline') })
  expect(work.stats()).toMatchObject({ active: 3, visible: 1, idle: 1 })
  release()
  await expect(next).rejects.toThrow('offline')
  await Promise.all([...live, idle, removed])
  expect(order).toEqual(['next', 'idle'])
  expect(work.stats()).toMatchObject({ active: 0, warming: false, visible: 0, idle: 0 })
})

it('skips optional preload work while permitting interactive reads under pressure', async () => {
  sample(7)
  const settings = vi.fn(async () => {})
  expect(await runIdlePreload(() => false, { recent: 'code', loaders: { settings } })).toEqual([])
  const work = createWindowWork()
  await work.schedule('idle', settings)
  expect(settings).not.toHaveBeenCalled()
  await expect(work.schedule('visible', async () => 1)).resolves.toBe(1)
})

it('evicts only hidden WebGL contexts when system memory is low', async () => {
  const { sharedWarmWebglPool: pool } = await import('../../src/components/Terminal/webglPool')
  const visible = vi.fn()
  const hidden = vi.fn()
  try {
    pool.touchVisible('visible', visible)
    pool.markHidden('hidden', hidden)
    sample(8)
    expect(hidden).toHaveBeenCalledOnce()
    expect(visible).not.toHaveBeenCalled()
    expect(pool.has('visible')).toBe(true)
    sample(2)
    expect(pool.markHidden('next', hidden)).toBe(false)
  } finally { pool.dispose() }
})
