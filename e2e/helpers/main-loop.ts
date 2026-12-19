import type { ElectronApplication } from '@playwright/test'
import { LOOP_RESOLUTION_MS, loopReadingMs, type LoopRawNs } from '../../shared/perfLoop'

/** Starts the main process's loop-delay recorder (the journal's main:loop recorder), or reports that it cannot. */
export async function startLoopRecorder(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate((_electron, resolution) => {
    const builtin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
    const hooks = builtin?.('node:perf_hooks') as typeof import('node:perf_hooks') | undefined
    if (!hooks) return false
    const scope = globalThis as unknown as { __oxeLoadLoop?: ReturnType<typeof hooks.monitorEventLoopDelay> }
    scope.__oxeLoadLoop ??= hooks.monitorEventLoopDelay({ resolution })
    scope.__oxeLoadLoop.reset()
    scope.__oxeLoadLoop.enable()
    return true
  }, LOOP_RESOLUTION_MS)
}
/** The round's main:loop, net of the recorder's tick (OXE-386): the raw nanoseconds are read in the app, the formula is shared. */
export async function readLoop(app: ElectronApplication): Promise<{ p50: number; p95: number; max: number }> {
  const raw: LoopRawNs = await app.evaluate(() => {
    const loop = (globalThis as unknown as { __oxeLoadLoop: { percentile: (p: number) => number; max: number; disable: () => void } }).__oxeLoadLoop
    loop.disable()
    return { p50: loop.percentile(50), p95: loop.percentile(95), max: loop.max }
  })
  return loopReadingMs(raw)
}
