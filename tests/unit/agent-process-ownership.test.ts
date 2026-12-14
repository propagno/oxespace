// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { ManagedAgentProcessRegistry } from '../../electron/main/services/diagnostics/agent-process-registry'
import { AgentProcessController } from '../../electron/main/services/diagnostics/agent-process-control'

function fixture() {
  const registry = new ManagedAgentProcessRegistry()
  const input = { rootPid: 92566, provider: 'codex', kind: 'chat' as const, contextId: 'thread:t', label: 'test' }
  const stop = vi.fn(async () => {})
  const replace = () => registry.register({ ...input, contextId: 'thread:new', startedAt: 2 })
  registry.register({ ...input, startedAt: 1, stop })
  const killTree = vi.fn(async () => {})
  const setOsPriority = vi.fn()
  const sampler = vi.fn(async () => [])
  const controller = new AgentProcessController({ registry, sampler, killTree, setOsPriority, getPolicy: vi.fn() })
  return { registry, pid: input.rootPid, replace, stop, sampler, controller, killTree, setOsPriority }
}

it('never applies a delayed sample to a replacement agent', async () => {
  const f = fixture()
  const priority = f.controller.setPriority(f.pid, 'normal')
  const kill = f.controller.killTree(f.pid)
  f.replace()
  expect((await priority).ok).toBe(false)
  expect((await kill).ok).toBe(false)
  expect(f.setOsPriority).not.toHaveBeenCalled()
  expect(f.killTree).not.toHaveBeenCalled()
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.registry.get(f.pid)?.contextId).toBe('thread:new')
})

it('does not kill or unregister a new agent after the first stop yields', async () => {
  const f = fixture()
  f.stop.mockImplementationOnce(async () => { f.replace() })
  await f.controller.killTree(f.pid)
  expect(f.killTree).not.toHaveBeenCalled()
  expect(f.registry.get(f.pid)?.contextId).toBe('thread:new')
  expect(f.registry.get(f.pid)?.stop).toBeUndefined()
})

it('coalesces concurrent termination requests for the same process', async () => {
  const f = fixture()
  await Promise.all([f.controller.killTree(f.pid), f.controller.killTree(f.pid)])
  expect(f.stop).toHaveBeenCalledTimes(1)
  expect(f.killTree).toHaveBeenCalledTimes(1)
  expect(f.registry.has(f.pid)).toBe(false)
})

it('rechecks an idle process after asynchronous hibernation before stopping it', async () => {
  const f = fixture()
  const entry = f.registry.get(f.pid)!
  entry.state = 'idle'
  entry.hibernate = async () => { entry.state = 'active'; return false }
  expect((await f.controller.hibernate(f.pid)).ok).toBe(false)
  expect(f.registry.has(f.pid)).toBe(true)
  expect(f.stop).not.toHaveBeenCalled()
})
