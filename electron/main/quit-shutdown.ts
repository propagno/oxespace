/**
 * OXE-500 · The quit's one time budget. On 1.6.3 a quit right after creating workspaces did not end in 15 s on Windows
 * or Linux (OXE-495 probe): the before-quit drain waited on its services with a 10 s deadline, then app.quit() and,
 * 5 s later, app.exit(0); nothing ended the PTY host, so a terminal whose exit had not come back kept the host
 * process alive after Electron, holding the app's stdio.
 *
 * Here every step of the quit runs at once and none is waited for past one shared budget; the trace names each step's
 * time and the ones still pending, so a slow quit says which service held it. Pure: no Electron, unit-tested with
 * fake timers (tests/unit/quit-shutdown.test.ts).
 */

import { quitMark } from './quit-marks'

/** Everything before app.quit(): the terminals, the storage flush, the services. */
export const QUIT_BUDGET_MS = 1_200
/** app.quit() closes the window and runs will-quit; past this the process is ended with app.exit(0). */
export const QUIT_EXIT_FALLBACK_MS = 500
/** A quit at least this slow, or with a step still pending, is written to the console as well as to the log. */
export const QUIT_SLOW_MS = 1_000

export interface QuitStepTrace { name: string; ms: number | null; detail?: string }
export interface QuitTrace { ms: number; steps: QuitStepTrace[]; pending: string[] }

interface Clock {
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (id: unknown) => void
}

/**
 * One quit's budget. `step` hands back a promise that settles when the work settles or when the budget is over,
 * whichever is first, and never rejects. A step started after the budget is over resolves at once.
 */
export class QuitShutdown {
  private readonly started: number
  private readonly now: () => number
  private readonly entries: QuitStepTrace[] = []
  private readonly over: Promise<void>
  private timer: unknown
  private readonly clearTimer: (id: unknown) => void
  private expired = false

  constructor(readonly budgetMs: number = QUIT_BUDGET_MS, clock: Clock = {}) {
    this.now = clock.now ?? Date.now
    this.started = this.now()
    const setTimer = clock.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
    this.clearTimer = clock.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
    this.over = new Promise<void>(resolve => {
      this.timer = setTimer(() => { this.expired = true; resolve() }, Math.max(0, budgetMs))
    })
  }

  step(name: string, work: Promise<unknown> | unknown, detail?: (value: unknown) => string | undefined): Promise<void> {
    const entry: QuitStepTrace = { name, ms: null }
    this.entries.push(entry)
    if (this.expired) {
      // The final service is invoked before step() and may already be stopping.
      // Observe a late rejection without extending the deadline or crediting
      // this service with the time spent waiting on the parallel drain.
      entry.detail = 'budget already expired'
      void Promise.resolve(work).catch(() => undefined)
      return Promise.resolve()
    }
    const settled = Promise.resolve(work).then(
      value => { entry.ms = this.now() - this.started; try { const text = detail?.(value); if (text) entry.detail = text } catch { /* trace only */ } },
      error => { entry.ms = this.now() - this.started; entry.detail = `failed: ${error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120)}` }
    )
    return Promise.race([settled, this.over])
  }

  /** The budget's timer is no longer needed (every step settled in time). */
  done(): QuitTrace {
    this.clearTimer(this.timer)
    return this.trace()
  }

  trace(): QuitTrace {
    return {
      ms: this.now() - this.started,
      steps: this.entries.map(entry => ({ ...entry })),
      pending: this.entries.filter(entry => entry.ms === null).map(entry => entry.name)
    }
  }
}

/** `[quit] 412 ms | terminals 380 (16 exited, 0 pending) | storage 201 | threads 12 | pending: none` */
export function formatQuitTrace(trace: QuitTrace): string {
  const steps = trace.steps.map(step => `${step.name} ${step.ms === null ? 'pending' : step.ms}${step.detail ? ` (${step.detail})` : ''}`)
  return `[quit] ${trace.ms} ms | ${steps.join(' | ')} | pending: ${trace.pending.join(', ') || 'none'}`
}

export function slowQuit(trace: QuitTrace): boolean {
  return trace.ms >= QUIT_SLOW_MS || trace.pending.length > 0
}

/** The whole quit, handed in by electron/main/index.ts so this module stays out of the main entry and free of Electron. */
export interface QuitSequence {
  /** The terminals' detach or stop-and-drain, already started (it must start before the other before-quit listeners). */
  terminalsDrained: Promise<unknown>
  /** Services stopped at once, alongside the terminals: name and the promise of their stop. */
  steps: ReadonlyArray<readonly [string, unknown]>
  /** Started once those settled: the internal MCP. */
  last: readonly [string, () => unknown]
  /** Ends the PTY host when the budget ran out before the terminals drained (absent when terminals are detached). */
  disposePtyHost?: () => void
  quitApp: () => void
  exitApp: (code: number) => void
  log: (line: string) => void
  warn: (line: string) => void
  /** Called once, right before the app quits, in time or by the backstop. */
  onComplete: () => void
}

/**
 * Runs every quit step under one budget, then quits: the trace goes to the log (and to the console when slow), the PTY
 * host is ended if a terminal is still draining, and app.exit(0) backs app.quit() up. A backstop covers the chain.
 */
export function runQuitSequence(sequence: QuitSequence, clock: Clock = {}): void {
  const setTimer = clock.setTimer ?? ((fn: () => void, ms: number) => { const id = setTimeout(fn, ms); (id as { unref?: () => void }).unref?.(); return id })
  const clearTimer = clock.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
  quitMark('sequence-start')
  const shutdown = new QuitShutdown(QUIT_BUDGET_MS, clock)
  let terminalsSettled = false
  void sequence.terminalsDrained.then(() => { terminalsSettled = true }, () => { terminalsSettled = true })
  let finished = false
  const quit = (): void => {
    if (finished) return
    finished = true
    sequence.onComplete()
    const trace = shutdown.done()
    const line = formatQuitTrace(trace)
    sequence.log(line)
    if (slowQuit(trace)) sequence.warn(line)
    if (!terminalsSettled) sequence.disposePtyHost?.()
    quitMark('sequence-end')
    sequence.quitApp()
    setTimer(() => {
      quitMark('exit-fallback')
      sequence.exitApp(0)
    }, QUIT_EXIT_FALLBACK_MS)
  }
  const backstop = setTimer(quit, QUIT_BUDGET_MS + 300)
  const parallel = [shutdown.step('terminals', sequence.terminalsDrained, quitStepDetail), ...sequence.steps.map(([name, work]) => shutdown.step(name, work, quitStepDetail))]
  void Promise.allSettled(parallel)
    .then(() => shutdown.step(sequence.last[0], sequence.last[1](), quitStepDetail))
    .catch(() => undefined)
    .finally(() => { clearTimer(backstop); quit() })
}

/** A step's detail for the trace: the terminal drain's counts (quit-drain.ts); nothing for the other steps. */
export function quitStepDetail(value: unknown): string | undefined {
  const drained = value as { exited?: unknown; pending?: unknown; daemonTimeout?: boolean; daemonError?: boolean } | null | undefined
  if (!drained || typeof drained.exited !== 'number' || typeof drained.pending !== 'number') return undefined
  return `${drained.exited} exited, ${drained.pending} pending${drained.daemonTimeout ? ', daemon timeout' : drained.daemonError ? ', daemon error' : ''}`
}
