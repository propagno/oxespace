import { expect, it } from 'vitest'
import { ThreadTiming } from '../../src/lib/threadTiming'

it('measures commit only after the expected text arrives for the right turn and never exports identifiers', () => {
  const metrics: string[] = []
  const timing = new ThreadTiming((key, ms) => { expect(ms).toBeGreaterThanOrEqual(0); metrics.push(key) })
  const frames: Array<() => void> = []
  const commit = (owner: string, length: number) => timing.commit('private', owner, 'secret', length, fn => frames.push(fn))
  timing.receive('private', 'a', 'secret', 0, 8, performance.timeOrigin + performance.now() - 2)
  commit('b', 8)
  commit('a', 3)
  expect(metrics).toEqual(['ipc'])
  commit('a', 8)
  commit('a', 8)
  expect(metrics).toEqual(['ipc', 'commit', 'first'])
  timing.receive('private', 'b', 'secret', 2, 1)
  frames[0]()
  commit('b', 3)
  timing.clear()
  frames[1]()
  expect(metrics).toEqual(['ipc', 'commit', 'first', 'commit'])
})
