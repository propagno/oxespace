import { quitMark } from '../../quit-marks'
import { QUIT_DRAIN_DEADLINE_MS, QUIT_DRAIN_GRACE_MS, QUIT_TREE_GRACE_MS, type PtyExitDrain, type QuitDrainOptions, type QuitDrainResult } from './quit-drain'
import { basename } from 'node:path'
import { managedAgentProcessRegistry } from '../diagnostics/agent-process-registry'
import { externalProviderForName } from '../diagnostics/agent-executables'
import { killProcessTree, terminatePty } from '../../utils/process-tree'
import type { StartedProcess } from './session-start'
import type { DaemonPtyModule } from './daemon-pty-module'

// Never treat an access error, a missing PID or a shutdown acknowledgement as proof of exit.
export function daemonPtyExited({ pid }: { pid: number }): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try { process.kill(pid, 0) } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
  return false
}

/** Bounds an async teardown step with an unreffed timeout so quit cannot hang on a stalled daemon/socket. */
export async function raceWithTimeout(work: Promise<unknown>, timeoutMs: number, onTimeout?: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      work.catch(() => undefined),
      new Promise<void>(resolve => {
        timer = setTimeout(() => {
          try { onTimeout?.() } catch { /* best effort */ }
          resolve()
        }, Math.max(0, timeoutMs))
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Keep a pane ID reserved until its old process tree and daemon exit have both drained. */
export function stopPaneTree({ paneId, pty, quitting, platform, daemon, utilityPty, exitDrain, stopping }: {
  paneId: string
  pty: StartedProcess['ptyProcess']
  quitting: boolean
  platform: NodeJS.Platform
  daemon?: DaemonPtyModule
  utilityPty?: { stopOnQuit?(pty: object): Promise<void> | undefined }
  exitDrain: PtyExitDrain<StartedProcess['ptyProcess']>
  stopping: Map<string, Promise<void>>
}): Promise<void> {
  const hostStop = quitting && platform === 'win32' && !daemon ? utilityPty?.stopOnQuit?.(pty) : undefined
  if (hostStop) {
    exitDrain.waitForHost(pty, hostStop)
    return hostStop
  }
  const owned = daemon?.owns?.(pty)
  // One Windows shutdown RPC owns these trees. The drain checks for live PIDs at grace.
  if (quitting && platform === 'win32' && owned) return Promise.resolve()
  const exited = !quitting && owned ? new Promise<void>(resolve => pty.onExit(() => resolve())) : undefined
  const ended = terminatePty(pty, quitting ? {
    graceMs: QUIT_TREE_GRACE_MS, ...(platform === 'win32' ? { batchWindowsQuit: true } : { batchPosixQuit: true })
  } : {})
  if (exited) {
    const pending = ended.then(() => raceWithTimeout(exited, 2000)).finally(() => {
      stopping.delete(paneId)
    })
    stopping.set(paneId, pending)
    void pending.catch(() => undefined) // The caller handles the original termination error.
  }
  return ended
}

/** Last-resort termination of a lingering PTY process during quit drain. */
export function forceKillPty(pty: StartedProcess['ptyProcess'], platform: NodeJS.Platform, graceMs: number): void {
  const pid = pty.pid
  if (platform !== 'win32' && Number.isInteger(pid) && pid > 1) {
    process.kill(pid, 'SIGKILL')
    return
  }
  if (platform === 'win32' && Number.isInteger(pid) && pid > 1) {
    // During shutdown multiple ConPTYs can miss the grace interval together.
    // Snapshot their trees in one pass before releasing the consoles.
    void killProcessTree(pid, { graceMs, batchWindowsQuit: true }).finally(() => {
      try { pty.kill() } catch { /* already gone */ }
    })
    return
  }
  try { pty.kill() } catch { /* already gone */ }
}

/** Picks the oldest detached, non-parked, idle terminal session eligible for reclamation. */
export function findReclaimableIdleSession<T extends { attached: boolean; parked?: boolean; lastActivityAt: number }>(
  sessions: Iterable<T>,
  size: number,
  maxLive: number,
  idleMs: number,
  now = Date.now()
): T | null {
  if (size < maxLive) return null
  let oldest: T | null = null
  for (const session of sessions) {
    // A parked view (its workspace is hidden, OXE-411) is still the person's terminal: never reclaimed.
    if (session.attached || session.parked) continue
    if (now - session.lastActivityAt < idleMs) continue
    if (!oldest || session.lastActivityAt < oldest.lastActivityAt) oldest = session
  }
  return oldest
}

/** Collects live local terminal shell roots so agents launched inside OxeCode terminals stay OXESpace-managed. */
export function collectLiveShellProcesses<T extends { paneId: string; pty: { pid: number } }>(
  sessions: Iterable<T>,
  isManagedPane: ((paneId: string) => boolean) | undefined,
  stopPane: (paneId: string) => Promise<void>
): Array<{ pid: number; contextId: string; kind: 'terminal' | 'delegation'; stop: () => Promise<void> }> {
  const roots: Array<{ pid: number; contextId: string; kind: 'terminal' | 'delegation'; stop: () => Promise<void> }> = []
  for (const session of sessions) {
    const pid = session.pty.pid
    if (!Number.isInteger(pid) || pid <= 1) continue
    const kind = isManagedPane?.(session.paneId) ? 'delegation' : 'terminal'
    const paneId = session.paneId
    roots.push({ pid, contextId: `pane:${paneId}`, kind, stop: () => stopPane(paneId) })
  }
  return roots
}

export interface ManagedTerminalRegistrationOptions {
  paneId: string
  executable: string
  agentCommand?: string
  hasLaunch: boolean
  remote: boolean
  ptyProcess: StartedProcess['ptyProcess']
  isManagedPane: boolean
  isCurrentSession: () => boolean
  stop: () => Promise<void>
}

export function unregisterManagedTerminalPid(pid: number): void {
  managedAgentProcessRegistry.unregister(pid)
}

/**
 * Registers a local agent-bearing terminal PTY with `managedAgentProcessRegistry`
 * (immediately if a pid is known, or via `onSpawn` once spawned) and returns a
 * disposer to run on exit.
 */
export function trackManagedTerminalAgent(options: ManagedTerminalRegistrationOptions): () => void {
  const detectedProvider = externalProviderForName(options.agentCommand?.trim().split(/\s+/)[0] ?? options.executable)
  const shouldRegisterAgent = !options.remote && Boolean(options.agentCommand || options.hasLaunch || detectedProvider)
  let registeredPid: number | null = null
  let spawnDisposable: { dispose(): void } | null = null

  const register = (pid: number): void => {
    if (!shouldRegisterAgent || pid <= 1 || registeredPid === pid) return
    if (!options.isCurrentSession()) return
    registeredPid = pid
    const provider = detectedProvider ?? basename(options.executable).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
    const kind = options.isManagedPane ? 'delegation' : 'terminal'
    managedAgentProcessRegistry.register({
      rootPid: pid,
      provider,
      kind,
      contextId: `pane:${options.paneId}`,
      label: `${provider} terminal`,
      state: 'active',
      stop: options.stop
    })
  }

  if (options.ptyProcess.pid > 1) {
    register(options.ptyProcess.pid)
  } else {
    const spawnable = options.ptyProcess as { onSpawn?: (listener: (pid: number) => void) => { dispose(): void } }
    if (typeof spawnable.onSpawn === 'function') {
      spawnDisposable = spawnable.onSpawn(pid => {
        spawnDisposable?.dispose()
        spawnDisposable = null
        register(pid)
      })
    }
  }

  return () => {
    spawnDisposable?.dispose()
    spawnDisposable = null
    if (registeredPid !== null) managedAgentProcessRegistry.unregister(registeredPid)
    if (options.ptyProcess.pid > 1 && options.ptyProcess.pid !== registeredPid) {
      managedAgentProcessRegistry.unregister(options.ptyProcess.pid)
    }
  }
}

export async function drainTerminalProcesses(
  exitDrain: PtyExitDrain<StartedProcess['ptyProcess']>,
  daemon: DaemonPtyModule | undefined,
  platform: NodeJS.Platform,
  options: Partial<QuitDrainOptions<StartedProcess['ptyProcess']>>
): Promise<QuitDrainResult> {
  // The RPC can close the daemon pipe before its last exit events arrive.
  // Local node-pty must still drain its native callbacks even after OS exit.
  // The daemon's own 1.5 s timeout exceeds the entire 1.2 s quit budget.
  // ConPTY can still be releasing console masters after all exits reached JS.
  // Only a drained Windows grid can spend up to 200 ms more on the same RPC.
  // Keep at least 200 ms of the nominal budget for the final MCP stop.
  quitMark('terminal-start')
  // Only proxies owned by this daemon can lose their exit notification
  // with the pipe. Local node-pty still owes JS its native callback.
  const exitedProxy = (pty: StartedProcess['ptyProcess']) =>
    platform === 'win32' && daemon?.owns?.(pty) === true && daemonPtyExited(pty)
  let daemonTimeout = false
  let daemonError = false
  const deadline = Math.max(options.graceMs ?? QUIT_DRAIN_GRACE_MS, options.deadlineMs ?? QUIT_DRAIN_DEADLINE_MS)
  const largeGrid = platform === 'win32' && exitDrain.size >= 16 &&
    options.deadlineMs === undefined && options.graceMs === undefined
  let drainedInTime = false
  const started = performance.now()
  const shutdown = daemon && (async () => {
    const reply = daemon.shutdown().catch(() => {
      // Disposal after a timeout can also reject the pending request.
      if (!daemonTimeout) daemonError = true
    })
    const expire = () => {
      quitMark('daemon-timeout')
      daemonTimeout = true
      daemon.dispose()
    }
    let tail = false
    await raceWithTimeout(reply, deadline, () => {
      if (largeGrid && drainedInTime && exitDrain.size === 0) tail = true
      else expire()
    })
    if (tail) {
      // Use an absolute deadline. A late timer cannot buy another 200 ms.
      const remaining = Math.floor(started + QUIT_DRAIN_DEADLINE_MS + 200 - performance.now())
      if (remaining <= 0) expire()
      else {
        quitMark('daemon-tail')
        await raceWithTimeout(reply, remaining, expire)
      }
    }
    exitDrain.settleWhere(exitedProxy)
  })()
  const forceKill = options.forceKill ?? (pty => forceKillPty(pty, platform, QUIT_TREE_GRACE_MS))
  const [drained] = await Promise.all([
    exitDrain.drain({ ...options, forceKill: pty => {
      if (exitedProxy(pty)) exitDrain.settle(pty)
      else forceKill(pty)
    } }).then(result => {
      drainedInTime = result.exited >= 16 && result.pending === 0 && performance.now() - started <= deadline
      quitMark('shell-drain')
      return result
    }),
    shutdown
  ])
  quitMark('terminal-end')
  if (daemonTimeout) return { ...drained, daemonTimeout }
  return daemonError ? { ...drained, daemonError } : drained
}

/** Reclaim only silent, detached shells. A full set of active sessions is a soft limit. */
export function reclaimIdleSession(
  sessions: ReadonlyMap<string, { paneId: string; attached: boolean; parked?: boolean; lastActivityAt: number }>,
  maxLive: number, idleMs: number, release: (paneId: string) => void
): void {
  if (sessions.size < maxLive) return
  const oldest = findReclaimableIdleSession(sessions.values(), sessions.size, maxLive, idleMs)
  if (oldest) release(oldest.paneId)
  else console.warn(`[OXESpace] ${sessions.size} live terminals and none reclaimable; starting anyway`)
}
