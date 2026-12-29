import { ipcMain, type BrowserWindow } from 'electron'
import { performance } from 'node:perf_hooks'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { recordRuntime, type STARTUP_PHASES, type WorkspacePhase } from './services/runtime-diagnostics'

export type StartupPhase = typeof STARTUP_PHASES[number]

/**
 * Startup timeline of the main process. Each phase becomes a `performance.measure` named `oxe:<phase>`
 * (readable from tests through the process-wide performance timeline) and a `startup-phase` runtime
 * diagnostics event carrying only the phase name and durations.
 *
 * Offsets measured from process start (performance.timeOrigin) say how long the user waited; the
 * others (ipc-handlers, window-create) say which step that time went to.
 */
function publish(phase: StartupPhase, start: number, end = performance.now(), loopIdleMs?: number): void {
  try { performance.measure(`oxe:${phase}`, { start, end }) } catch { /* timeline full: the diagnostics event still lands */ }
  try {
    recordRuntime('startup-phase', { phase, durationMs: end - start, loopIdleMs })
  } catch { /* diagnostics must not replace a startup error */ }
}

export type BeginWorkspacePhase = (phase: WorkspacePhase) => void

function loopIdle(): number | undefined {
  try { return performance.eventLoopUtilization().idle } catch { return undefined }
}

/**
 * Partition workspace-services into consecutive intervals without timing each project,
 * adding awaits between registrations, or double counting concurrent imports.
 * Idle measures time waiting in the event loop. Activity can include unrelated work.
 */
export async function measureWorkspaceStartup<T>(run: (begin: BeginWorkspacePhase) => Promise<T>): Promise<T> {
  let current: { phase: WorkspacePhase; start: number; idle?: number } | undefined
  function finish(): void {
    if (!current) return
    const end = performance.now()
    const idle = loopIdle()
    const elapsedIdle = idle === undefined || current.idle === undefined ? undefined
      : Math.min(end - current.start, Math.max(0, idle - current.idle))
    publish(current.phase, current.start, end, elapsedIdle)
  }
  const begin: BeginWorkspacePhase = phase => {
    finish()
    current = { phase, start: performance.now(), idle: loopIdle() }
  }
  try { return await run(begin) } finally { finish() }
}

/** Times `run`, sync or async, as one startup phase and returns its result untouched. */
export function measureStartup<T>(phase: StartupPhase, run: () => T): T {
  const start = performance.now()
  let result: T
  try { result = run() } catch (error) {
    publish(phase, start)
    throw error
  }
  if (result instanceof Promise) return result.finally(() => publish(phase, start)) as T
  publish(phase, start)
  return result
}

let interactiveReported = false
let releaseMaintenance: (() => void) | undefined

/** One queue for the first window. A hidden or crashed renderer must not
 * prevent maintenance forever. A quit between steps cancels the rest. */
export function afterFirstInteraction(steps: Array<() => void>, stopping: () => boolean, failed: () => void): void {
  let index = 0
  function run(): void {
    if (stopping() || index >= steps.length) return
    try { steps[index++]() } catch { failed() }
    if (index < steps.length) setImmediate(run)
  }
  if (interactiveReported) {
    setImmediate(run)
    return
  }
  const release = () => {
    if (releaseMaintenance !== release) return
    releaseMaintenance = undefined
    clearTimeout(deadline)
    setImmediate(run)
  }
  const deadline = setTimeout(release, 3000)
  deadline.unref()
  releaseMaintenance = release
}

let windowTracked = false

/**
 * Process start to app.whenReady (Electron and module loading, before any OXESpace code runs), and the channel
 * the renderer reports its first painted screen on. Call it before any other IPC registration: the E2E mock
 * claims every remaining channel with a catch-all handler.
 */
export function markAppReady(early?: {
  mainEntry: number; beforeLock: number; lockAcquired: number; waitingForReady: number
}): void {
  const now = performance.now()
  publish('app-ready', 0, now)
  // Disjoint spans. The first includes Chromium startup as well as static
  // imports. Capture all timestamps before publishing any diagnostic events.
  if (early) {
    publish('main-entry', 0, early.mainEntry)
    publish('main-setup', early.mainEntry, early.beforeLock)
    publish('instance-lock', early.beforeLock, early.lockAcquired)
    publish('diagnostics-setup', early.lockAcquired, early.waitingForReady)
    publish('ready-wait', early.waitingForReady, now)
  }
  ipcMain.handle(IPC_CHANNELS.diagnostics.reportInteractive, (event) => {
    // A renderer reload (recovery, dev refresh) would report again; only the cold start counts.
    if (interactiveReported) return
    interactiveReported = true
    publish('interactive', 0)
    releaseMaintenance?.()
  })
}

/** Times the first window to its first frame, from process start. Later windows (macOS reactivation) are not startup. */
export function trackWindowStartup(window: BrowserWindow): BrowserWindow {
  if (windowTracked) return window
  windowTracked = true
  window.once('ready-to-show', () => publish('ready-to-show', 0))
  window.once('show', () => publish('window-visible', 0))
  return window
}
