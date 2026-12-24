import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { startQuitObserver } from '../../e2e/helpers/quit-exits'
import { NODE_EXECUTABLE } from '../helpers/node-child'

it.skipIf(process.platform !== 'win32')('correlates the original Windows handles with roles even when children exit in reverse order', async () => {
  const observer = startQuitObserver()
  const children = ['first', 'second'].map(type => ({
    type,
    child: spawn(NODE_EXECUTABLE, ['-e', 'process.stdin.once("data", () => process.exit(0))'], {
      windowsHide: true, timeout: 12_000
    })
  }))
  try {
    const read = await observer.arm(children.map(({ type, child }) => ({ type, pid: child.pid! })))
    observer.begin()
    const started = Date.now()
    for (const { child } of [...children].reverse()) {
      const exited = once(child, 'exit')
      child.stdin.end('exit\n')
      expect(await exited).toEqual([0, null])
    }
    const ended = Date.now()
    const times = await read(started)
    expect(times).toEqual([
      { role: 'first', ms: expect.any(Number) },
      { role: 'second', ms: expect.any(Number) }
    ])
    expect(times[1].ms).toBeGreaterThanOrEqual(-20)
    expect(times[0].ms).toBeGreaterThanOrEqual(times[1].ms!)
    expect(times[0].ms).toBeLessThanOrEqual(ended - started + 20)
  } finally {
    observer.dispose()
    for (const { child } of children) if (child.exitCode === null) child.kill()
  }
}, 15_000)

it.skipIf(process.platform !== 'win32')('rejects invalid and excessive process lists before observing', async () => {
  const observer = startQuitObserver()
  try {
    for (const ids of [[], [0], [1], [1.5], Array(65).fill(process.pid)]) {
      await expect(observer.arm(ids.map(pid => ({ pid, type: 'test' })))).rejects.toThrow('Invalid set')
    }
  } finally {
    observer.dispose()
  }
})
