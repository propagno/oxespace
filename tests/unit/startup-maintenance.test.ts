// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { serviceWaits, verifyEarlyStartup } from '../../e2e/perf/startup-phases'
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

it('accounts for the whole pre-ready interval without double-counting imports', async () => {
  vi.resetModules()
  ipc = createFakeIpcMain()
  const { performance } = await import('node:perf_hooks')
  const { markAppReady } = await import('../../electron/main/startup-timing')
  performance.clearMeasures()
  markAppReady({ mainEntry: 1, beforeLock: 4, lockAcquired: 9, waitingForReady: 10 })
  const intervals = performance.getEntriesByType('measure')
    .map(entry => ({ phase: entry.name, start: entry.startTime, ms: entry.duration }))
  expect(verifyEarlyStartup(intervals, false)).toHaveLength(5)
  const time = (phase: string) => performance.getEntriesByName('oxe:' + phase, 'measure')[0].duration
  const durations = ['main-entry', 'main-setup', 'instance-lock', 'diagnostics-setup', 'ready-wait'].map(time)
  expect(durations.slice(0, 4)).toEqual([1, 3, 5, 1])
  expect(durations.reduce((a, b) => a + b)).toBeCloseTo(time('app-ready'), 6)
})

it('distinguishes older startup profiles from incomplete or inconsistent measurements', () => {
  const ready = { phase: 'oxe:app-ready', start: 0, ms: 5 }
  const phases = ['main-entry', 'main-setup', 'instance-lock', 'diagnostics-setup', 'ready-wait']
    .map((name, start) => ({ phase: 'oxe:' + name, start, ms: 1 }))
  expect(verifyEarlyStartup([ready], true)).toBeNull()
  expect(() => verifyEarlyStartup([ready], false)).toThrow(/main-entry/)
  expect(() => verifyEarlyStartup([ready, phases[0]], true)).toThrow(/main-setup/)
  expect(() => verifyEarlyStartup([ready, ...phases, phases[0]], true)).toThrow(/found 2/)
  expect(() => verifyEarlyStartup([{ ...ready, ms: 6 }, ...phases], true)).toThrow(/cover app-ready/)
  // Summing durations would miss this overlap followed by a matching gap.
  phases[2].start -= 0.5
  expect(() => verifyEarlyStartup([ready, ...phases], false)).toThrow(/overlap/)
})

it('isolates service waits by completion time, including a core that was ready before the barrier', () => {
  const entries = [
    { phase: 'oxe:core-services', start: 5, ms: 23 },
    { phase: 'oxe:workspace-imports', start: 10, ms: 20 },
    { phase: 'oxe:service-imports', start: 11, ms: 15 }
  ]
  expect(serviceWaits(entries, false)).toEqual({ coreOnlyMs: 2, importsOnlyMs: 0, overlapMs: 15 })
  entries[0].ms = 17
  expect(serviceWaits(entries, false)).toEqual({ coreOnlyMs: 0, importsOnlyMs: 4, overlapMs: 11 })
  entries[0].ms = 2
  expect(serviceWaits(entries, false)).toEqual({ coreOnlyMs: 0, importsOnlyMs: 15, overlapMs: 0 })
  entries[0].ms = 30
  expect(() => serviceWaits(entries, true)).toThrow('Inconsistent')
  expect(() => serviceWaits(entries.slice(0, 2), false)).toThrow('Invalid')
  expect(serviceWaits(entries.slice(0, 2), true)).toBeNull()
})
