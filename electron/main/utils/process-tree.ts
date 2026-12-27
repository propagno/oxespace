import { execFile, type ChildProcess } from 'node:child_process'
import { win32 } from 'node:path'
import { getActivePtyDaemonClient } from '../services/terminal/daemon-pty'

/**
 * Ends a process and everything it started (BE-M-08). Best-effort, idempotent, never throws and never blocks:
 * the promise settles once the tree is gone or the bounded wait is over.
 *
 * - Windows: `taskkill /T /F` walks the tree by parent pid, so it also reaches children that left the console (a
 *   detached `npm run dev`), which node-pty's own kill (the console's process list) misses. It must run while the
 *   root is still alive: once the root is gone its children cannot be found from it. node-pty does not expose a job
 *   object, and putting the PTY in one would need a native module of our own; taskkill is what the conversation
 *   transport already used.
 * - Linux/macOS: the root is a session or group leader (node-pty calls setsid; the transport spawns detached), so
 *   SIGTERM goes to its group. An interactive shell puts each job in a group of its own, so the descendants found
 *   by `ps` are signalled one by one too. After a short grace, SIGKILL reaches whatever is left, including a process
 *   that ignores SIGTERM. A process that left the session and the tree (a daemon that double-forked) is out of reach.
 *
 * Safety on Linux/macOS (a fake PTY with pid 1 once took down a CI runner: `kill(-1)` signals every process the user
 * owns, and every orphan is a ps descendant of init). Only what `planPosixKill` returns is ever signalled:
 * - the root must be at least 2, not this process and not one of its ancestors (by `ps`, and its parent always);
 * - the group `-root` only when `ps` shows the root leads its own group (pgid === pid) and that group is not ours;
 * - descendants only as found by walking `ps` down from the root, never this process or an ancestor of it, and at
 *   most MAX_PLAN_PIDS of them;
 * - a root that a non-empty `ps` does not list is not signalled at all (gone, reused, or cut from a truncated table);
 * - when `ps` fails or prints nothing, the root alone, without its group;
 * - SIGKILL only reaches what a second `ps` still lists with the group the first one showed.
 * On Windows the parent of this process and pid 4 (System) are refused as well.
 */
export interface ProcessTreeDeps {
  platform: NodeJS.Platform
  /** This process: never signalled, nor its ancestors. Injected by tests. */
  self: { pid: number; ppid: number }
  kill: (pid: number, signal: NodeJS.Signals | 0) => void
  /** Runs a command and hands back its stdout ('' on failure). */
  run: (file: string, args: string[], timeoutMs: number) => Promise<string>
  graceMs: number
  /** Check a directly spawned root after asynchronous POSIX process enumeration. */
  isCurrentChild?: () => boolean
  /** Only the terminal manager's synchronous stop-all pass on quit. */
  batchWindowsQuit?: boolean
  batchPosixQuit?: boolean
}

const POLL_MS = 50
const TASKKILL_TIMEOUT_MS = 3000
const PS_TIMEOUT_MS = 1500
// By absolute path: a bare name is looked up in the current directory first on Windows, then along PATH.
const TASKKILL = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
const PS = '/bin/ps'
const PS_ARGS = ['-A', '-o', 'pid=,ppid=,pgid=']
/** No real tree is this large; past it, a huge or hostile `ps` must not freeze the main process. */
export const MAX_PLAN_PIDS = 4096

/**
 * The helpers this module started (taskkill, ps) that are still running. On Windows a child of the app inherits the
 * app's standard handles whatever its own stdio is, so a taskkill still walking its tree when the app exits held the
 * app's stdout and stderr after the exit: on quit with 16 shells just created, 12 concurrent taskkills outlived
 * Electron by up to 1.4 s (e2e/quit-many-shells.spec.ts, pipes released 1356 ms after the exit). Ended with the app.
 */
const helpers = new Set<ChildProcess>()
let helperHookInstalled = false

/** Runs `file` with a timeout and hands back its stdout ('' on failure); the child is ended if the app exits first. */
export function runHelper(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise(resolve => {
    try {
      const child = execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) => {
        helpers.delete(child)
        resolve(String(stdout ?? ''))
      })
      helpers.add(child)
      if (!helperHookInstalled) {
        helperHookInstalled = true
        process.once('exit', () => { endRunningHelpers() })
      }
    } catch { resolve('') }
  })
}

/** Ends every helper still running (at the app's exit); returns how many were signalled. Never throws. */
export function endRunningHelpers(): number {
  let ended = 0
  for (const child of [...helpers]) {
    helpers.delete(child)
    try { if (child.exitCode === null && child.signalCode === null && child.kill()) ended++ } catch { /* already gone */ }
  }
  return ended
}

const defaultDeps: ProcessTreeDeps = {
  platform: process.platform,
  self: { pid: process.pid, ppid: process.ppid },
  kill: (pid, signal) => { process.kill(pid, signal) },
  run: runHelper,
  graceMs: 500
}

const inFlight = new Map<number, Promise<void>>()
/** Trees still inside their grace period: SIGKILLed synchronously if the app exits first. */
const pending = new Map<number, { deps: ProcessTreeDeps; plan: PosixKillPlan }>()
let exitHookInstalled = false

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.once('exit', () => {
    for (const entry of pending.values()) signalAll(entry.deps, entry.plan, 'SIGKILL')
  })
}

/** A pid that may be signalled at all: 0, 1 and -1 (or any group of them) mean "everyone" or init. */
function signallable(pid: number): boolean {
  return Number.isInteger(pid) && pid >= 2
}

function trySignal(deps: ProcessTreeDeps, pid: number, signal: NodeJS.Signals | 0): boolean {
  // The last line of defence: whatever a plan says, never kill(0), kill(1), kill(-1) or kill(-0).
  if (!signallable(Math.abs(pid))) return false
  try { deps.kill(pid, signal); return true } catch (error) { return (error as NodeJS.ErrnoException)?.code === 'EPERM' }
}

function signalAll(deps: ProcessTreeDeps, plan: PosixKillPlan, signal: NodeJS.Signals): void {
  // A child can exit between the TERM and KILL passes. Keep verified
  // descendants in the plan, but never signal a replacement root or group.
  const ownsRoot = !deps.isCurrentChild || deps.isCurrentChild()
  if (plan.group && ownsRoot) trySignal(deps, -plan.root, signal)
  for (const pid of planPids(plan)) if (pid !== plan.root || ownsRoot) trySignal(deps, pid, signal)
}

function planPids(plan: PosixKillPlan): number[] {
  return plan.rootGone ? plan.pids : [plan.root, ...plan.pids]
}

interface PsRow { ppid: number; pgid: number | undefined }

const DIGITS = /^\d+$/

/**
 * `ps -A -o pid=,ppid=,pgid=` as pid → row. Only lines of exactly three digit-only fields count, and a last line
 * without its newline is dropped: a ps ended by the timeout or the buffer cap leaves a cut line ("4 1 45" → "4 1 4").
 */
function parsePs(output: string): Map<number, PsRow> {
  const table = new Map<number, PsRow>()
  const lines = output.split('\n')
  lines.pop() // '' after a complete table, the cut line of a truncated one
  for (const line of lines) {
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 3 || !fields.every(field => DIGITS.test(field))) continue
    const [pid, ppid, pgid] = fields.map(Number)
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(pgid) || pid <= 0) continue
    table.set(pid, { ppid, pgid: pgid > 0 ? pgid : undefined })
  }
  return table
}

function descendantsIn(table: Map<number, PsRow>, root: number): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, row] of table) {
    const list = children.get(row.ppid) ?? []
    list.push(pid)
    children.set(row.ppid, list)
  }
  const found: number[] = []
  const seen = new Set<number>([root])
  const queue = [root]
  // By index: shift() is O(n) per call, quadratic over a large table.
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      found.push(child)
      queue.push(child)
    }
  }
  return found
}

/** Descendants of `root` from `ps -A -o pid=,ppid=,pgid=` output, closest first. */
export function descendantsFromPs(output: string, root: number): number[] {
  return descendantsIn(parsePs(output), root)
}

/** What a POSIX tree kill may signal: the root, its group only when verified, and verified descendants. */
export interface PosixKillPlan {
  root: number
  group: boolean
  pids: number[]
  /** Set by the SIGKILL re-check: the root no longer looks like the process first planned, so it is left alone. */
  rootGone?: boolean
}

/**
 * The plan for killing `root`'s tree from a `ps` snapshot, or null when nothing may be signalled: the root is below 2,
 * this process, one of its ancestors, or missing from a non-empty snapshot. Pure, so the rules are tested with an
 * injected `ps` output.
 */
export function planPosixKill(output: string, root: number, self: { pid: number; ppid: number }): PosixKillPlan | null {
  return planFromTable(parsePs(output), root, self)
}

function planFromTable(table: Map<number, PsRow>, root: number, self: { pid: number; ppid: number }): PosixKillPlan | null {
  if (!signallable(root) || root === self.pid || root === self.ppid) return null
  // No snapshot (ps failed or printed nothing): nothing can be verified, so the root alone; never a group.
  if (!table.size) return { root, group: false, pids: [] }
  // This process and its whole ancestry (the test runner, the step shell, the CI runner, init) are untouchable.
  const shielded = new Set<number>([0, 1, self.pid, self.ppid])
  const walked = new Set<number>()
  for (let pid = self.pid; table.has(pid) && !walked.has(pid);) {
    walked.add(pid)
    pid = table.get(pid)!.ppid
    shielded.add(pid)
  }
  if (shielded.has(root)) return null
  const row = table.get(root)
  // Not in the snapshot: gone, reused since, or an ancestor whose row a truncated ps cut (so the shield misses it).
  // A pid ps did not list is never signalled.
  if (!row) return null
  // The group only when the root leads it and no shielded process belongs to it (our own group, say).
  const group = row.pgid === root && ![...shielded].some(pid => table.get(pid)?.pgid === root)
  const pids = descendantsIn(table, root).filter(pid => signallable(pid) && !shielded.has(pid))
  if (pids.length <= MAX_PLAN_PIDS) return { root, group, pids }
  // Far past any real tree: the verified group reaches its members at once; without it, the closest MAX_PLAN_PIDS.
  console.warn(`[process-tree] ${pids.length} descendants of ${root}; signalling ${group ? 'its group' : `the closest ${MAX_PLAN_PIDS}`} only`)
  return { root, group, pids: group ? [] : pids.slice(0, MAX_PLAN_PIDS) }
}

/**
 * Before SIGKILL, what survived SIGTERM by a fresh `ps`. A pid is kept only while it is still listed with the group it
 * had in the first snapshot (a reused pid sits in another group; an orphan reparented to init keeps its group), and
 * the group only while the fresh table still verifies it. A failed second ps keeps the first plan.
 */
function replan(plan: PosixKillPlan, first: Map<number, PsRow>, fresh: Map<number, PsRow>, self: { pid: number; ppid: number }): PosixKillPlan {
  if (!fresh.size) return plan
  const unchanged = (pid: number): boolean => {
    const was = first.get(pid)?.pgid
    return was !== undefined && fresh.get(pid)?.pgid === was
  }
  return {
    root: plan.root,
    group: plan.group && Boolean(planFromTable(fresh, plan.root, self)?.group),
    pids: plan.pids.filter(unchanged),
    rootGone: !unchanged(plan.root)
  }
}

function anyAlive(deps: ProcessTreeDeps, plan: PosixKillPlan): boolean {
  return (plan.group && trySignal(deps, -plan.root, 0)) || planPids(plan).some(pid => trySignal(deps, pid, 0))
}

// One ps per quit cohort instead of up to two subprocesses per terminal.
// Drop the entry before starting ps: later callers must never reuse an old
// snapshot. Keep the post-grace PID/group verification strictly separate.
type TableBatch = WeakMap<ProcessTreeDeps['run'], Promise<Map<number, PsRow>>>
const initialTables: TableBatch = new WeakMap()
const survivorTables: TableBatch = new WeakMap()
function processTable({ run, batchPosixQuit }: ProcessTreeDeps, batch: TableBatch) {
  const read = () => run(PS, PS_ARGS, PS_TIMEOUT_MS).then(parsePs)
  if (!batchPosixQuit) return read()
  const queued = batch.get(run)
  if (queued) return queued
  const table = new Promise<void>(resolve => setImmediate(resolve)).then(() => {
    batch.delete(run)
    return read()
  })
  batch.set(run, table)
  return table
}

async function killPosixTree(root: number, deps: ProcessTreeDeps): Promise<void> {
  if (!signallable(root) || root === deps.self.pid || root === deps.self.ppid) return
  const first = await processTable(deps, initialTables)
  if (deps.isCurrentChild && (!deps.isCurrentChild() || (first.size && first.get(root)?.ppid !== deps.self.pid))) return
  if (!first.size) console.warn(`[process-tree] ps listed nothing; ending ${root} alone, its descendants may outlive it`)
  const plan = planFromTable(first, root, deps.self)
  if (!plan) return
  pending.set(root, { deps, plan })
  installExitHook()
  signalAll(deps, plan, 'SIGTERM')
  const deadline = Date.now() + deps.graceMs
  const survived = await new Promise<boolean>(resolve => {
    const tick = (): void => {
      if (!anyAlive(deps, plan)) { resolve(false); return }
      if (Date.now() >= deadline) { resolve(true); return }
      setTimeout(tick, POLL_MS).unref?.()
    }
    tick()
  })
  if (survived) {
    // Pids that left on SIGTERM are free for reuse by now: SIGKILL only what a fresh ps still lists unchanged.
    const last = replan(plan, first, await processTable(deps, survivorTables), deps.self)
    pending.set(root, { deps, plan: last })
    signalAll(deps, last, 'SIGKILL')
  }
  pending.delete(root)
}

// Windows accepts repeated /PID switches. On quit, use one process walk for
// all validated pane roots stopped in the same tick. Each PTY still awaits
// that walk before release and the normal in-flight map deduplicates retries.
const quitBatches = new WeakMap<ProcessTreeDeps['run'], { pids: number[]; done: Promise<void> }>()
function stopWindowsBatch(pid: number, run: ProcessTreeDeps['run']): Promise<void> {
  const pending = quitBatches.get(run)
  if (pending) {
    pending.pids.push(pid)
    return pending.done
  }
  const pids = [pid]
  const done = Promise.resolve().then(async () => {
    quitBatches.delete(run)
    await run(TASKKILL, [...pids.flatMap(id => ['/pid', String(id)]), '/T', '/F'], TASKKILL_TIMEOUT_MS)
  })
  quitBatches.set(run, { pids, done })
  return done
}

export function killProcessTree(pid: number | undefined | null, overrides: Partial<ProcessTreeDeps> = {}): Promise<void> {
  const deps = { ...defaultDeps, ...overrides }
  // Below 2 is "every process" (-1 as a group, 0 our own group) or init; never a tree we were asked to end.
  if (!pid || !signallable(pid) || pid === deps.self.pid || pid === process.pid) return Promise.resolve()
  // taskkill /T on the parent would take this process down with it; pid 4 is the System process.
  if (deps.platform === 'win32' && (pid === 4 || pid === deps.self.ppid || pid === process.ppid)) return Promise.resolve()
  const existing = inFlight.get(pid)
  if (existing) return existing
  // Quit supplies a POSIX grace period. On Windows that must not force a
  // taskkill process per pane instead of the already connected Rust daemon.
  const useDaemon = Object.keys(overrides).every(key =>
    deps.platform === 'win32' && (key === 'graceMs' || key === 'batchWindowsQuit'))
  const work = (async () => {
    if (useDaemon) {
      const daemon = getActivePtyDaemonClient()
      if (daemon) {
        try {
          const result = await daemon.killProcessTree(pid)
          if (result.terminated) return
        } catch {
          // Fall back to OS helper (taskkill / ps) when daemon is unavailable.
        }
      }
    }
    if (deps.platform === 'win32') {
      // A daemon exit can precede the PTY exit event and the drain retry.
      if (useDaemon) {
        try { process.kill(pid, 0) } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
        }
      }
      if (deps.batchWindowsQuit) return stopWindowsBatch(pid, deps.run)
      await deps.run(TASKKILL, ['/pid', String(pid), '/T', '/F'], TASKKILL_TIMEOUT_MS)
    } else {
      await killPosixTree(pid, deps)
    }
  })().catch(() => undefined).finally(() => inFlight.delete(pid))
  inFlight.set(pid, work)
  return work
}

interface KillablePty { readonly pid: number; kill(): void }

/**
 * Ends a PTY and its tree. The tree goes first and the PTY's own kill follows, releasing the pseudo console: the
 * children are found from a live root (taskkill's walk on Windows, the `ps` snapshot elsewhere). Releasing first
 * SIGHUPs the shell before the snapshot, its detached children are reparented to init, and they are missed.
 */
export function terminatePty(pty: KillablePty | null | undefined, overrides: Partial<ProcessTreeDeps> = {}): Promise<void> {
  if (!pty) return Promise.resolve()
  const release = (): void => { try { pty.kill() } catch { /* already gone */ } }
  let pid: number | undefined
  try { pid = pty.pid } catch { pid = undefined }
  if (!pid || !Number.isInteger(pid) || pid <= 0) { release(); return Promise.resolve() }
  return killProcessTree(pid, overrides).finally(release)
}
