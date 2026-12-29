// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillService } from '../../electron/main/services/skill.service'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { createFakeIpcMain } from '../helpers/fake-ipc-main'
import { removeTempDir } from '../helpers/removeTempDir'

let ipc: ReturnType<typeof createFakeIpcMain>
vi.mock('electron', () => ({ get ipcMain() { return ipc } }))
vi.mock('../../electron/main/services/runtime-diagnostics', () => ({ recordRuntime: vi.fn() }))

afterEach(() => { vi.useRealTimers() })

async function startup() {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout'] })
  ipc = createFakeIpcMain()
  const timing = await import('../../electron/main/startup-timing')
  timing.markAppReady()
  return timing.afterFirstInteraction
}

it.each([true, false])('runs maintenance once in separate turns, early report %s', async early => {
  const schedule = await startup()
  const report = () => ipc.invoke(IPC_CHANNELS.diagnostics.reportInteractive)
  const first = vi.fn(), last = vi.fn(), failed = vi.fn()
  if (early) await report()
  schedule([first, () => { throw Error('step') }, last], () => false, failed)
  if (!early) {
    vi.advanceTimersByTime(2999)
    await report()
  }
  await report()
  expect(first).not.toHaveBeenCalled()
  vi.advanceTimersToNextTimer()
  expect(first).toHaveBeenCalledOnce()
  expect(failed).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(failed).toHaveBeenCalledOnce()
  expect(last).toHaveBeenCalledOnce()
  expect(first).toHaveBeenCalledOnce()
})

it('makes progress without a renderer and stops between tasks on quit', async () => {
  const schedule = await startup()
  let stopping = false
  const last = vi.fn()
  schedule([() => { stopping = true }, last], () => stopping, vi.fn())
  vi.advanceTimersByTime(2999)
  expect(stopping).toBe(false)
  vi.runAllTimers()
  expect(stopping).toBe(true)
  expect(last).not.toHaveBeenCalled()
})

it('loads skills for early consumers and respects workspace overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oxe-skill-init-'))
  const userRoot = join(dir, 'user')
  const service = new SkillService({ userRoot })
  try {
    expect(existsSync(userRoot)).toBe(false)
    for (const folder of [userRoot, join(dir, '.oxe', 'skills')]) {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'one.md'), '---\nname: one\ndescription: One\n---\nBody')
    }
    expect(service.getSkill('one')?.source).toBe('user')
    expect(service.listSkills(dir).map(s => s.source)).toEqual(['workspace'])
    service.init()
    expect(service.getSkill('one')?.source).toBe('workspace')
  } finally {
    service.dispose()
    removeTempDir(dir)
  }
})
