import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { ThreadStreamTargets } from '../../electron/main/ipc/thread-stream-targets'

function windowSender(): WebContents {
  return Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false }) as unknown as WebContents
}

it('delivers only to the displayed pair and revokes on switch, navigation and workspace change', () => {
  const scope = new ThreadStreamTargets(), a = windowSender(), b = windowSender()
  const left = { id: 'left', workspaceId: 'w' }, right = { id: 'right', workspaceId: 'w' }
  const publish = (id: string, workspace = 'w') => scope.publish(id, [{ id: 'm', at: 0, text: 'fixture' }], () => workspace, 'owner')
  scope.replace(a, [left, right], () => 'w')
  scope.replace(b, [right], () => 'w')
  publish('left')
  expect(a.send).toHaveBeenCalledOnce()
  expect(a.send).toHaveBeenCalledWith('thread:stream', { threadId: 'left', chunks: [{ id: 'm', at: 0, text: 'fixture' }], owner: 'owner', sentAt: expect.any(Number) })
  expect(b.send).not.toHaveBeenCalled()
  scope.replace(a, [right], () => 'w')
  publish('left')
  b.emit('did-start-loading')
  publish('right')
  expect(a.send).toHaveBeenCalledTimes(2)
  expect(b.send).not.toHaveBeenCalled()
  publish('right', 'moved')
  publish('right')
  expect(a.send).toHaveBeenCalledTimes(2)
  expect(() => scope.replace(b, [left], () => 'other')).toThrow()
  scope.stop()
  expect(a.listenerCount('destroyed')).toBe(0)
})
