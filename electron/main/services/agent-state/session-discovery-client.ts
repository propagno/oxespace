import { realpathSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty-module'
import { defaultClaudeProjectsRoot, encodeClaudeProjectPath } from '../usage/claude-project-path'
import { NATIVE_SESSION_ID } from './native-session-files'
import { discoverPaneProviderSession, type DiscoveredPaneSession, type PaneSessionDiscoveryInput } from './pane-session-resolver'

const REQUEST_TIMEOUT_MS = 20_000
const DEFAULT_START_SKEW_MS = 15_000
const DEFAULT_RECENT_WINDOW_MS = 15 * 60 * 1000

function normalizeFsPath(input: string): string {
  const resolved = resolve(input.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function canonicalRootsSync(cwd: string): string[] {
  const roots = [cwd]
  try {
    const real = realpathSync.native ? realpathSync.native(cwd) : realpathSync(cwd)
    if (real && !roots.some(existing => normalizeFsPath(existing) === normalizeFsPath(real))) {
      roots.push(real)
    }
  } catch { /* directory may be virtual in unit tests */ }
  return roots
}

/**
 * Native Rust daemon (`oxed`) fast-path for Claude session discovery.
 *
 * - `'claude'`: `discoverNativeSessions` scans `<claudeRoot>/<encodedCwd>/<uuid>.jsonl` in Rust off the main loop,
 *   avoiding spawning a Node worker thread. When `startedAt` has >1 active candidate in the same project, falls back
 *   to the worker so `birthtimeMs` disambiguation (`bornForPane`) stays exact.
 * - `'codex'`: requires merging `state_*.sqlite` (`threads`) + rollout JSONL `session_meta.cwd` / `startedAtMs`,
 *   which `discoverNativeSessions` does not return — intentionally uses the worker path.
 * - `'antigravity'`: scans Antigravity `brain/` folders not covered by `discoverNativeSessions` — uses the worker path.
 *
 * Returns `undefined` when the fast-path cannot/should not answer so callers fall back transparently.
 */
async function tryDiscoverClaudeViaDaemon(input: PaneSessionDiscoveryInput): Promise<DiscoveredPaneSession | null | undefined> {
  if (input.agent !== 'claude') return undefined
  if (!input.cwd?.trim()) return null
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return undefined

  const claudeRoot = input.roots?.claudeProjects ?? defaultClaudeProjectsRoot()
  let files
  try {
    files = await daemon.discoverNativeSessions({ claudeRoot })
  } catch {
    return undefined
  }

  const windows = process.platform === 'win32'
  const fold = (name: string): string => (windows ? name.toLowerCase() : name)
  const wanted = new Set(canonicalRootsSync(input.cwd).map(root => fold(encodeClaudeProjectPath(root))))

  const claimed = new Set<string>()
  if (input.claimedByOtherPanes) {
    for (const id of input.claimedByOtherPanes) claimed.add(id.toLowerCase())
  }

  const available: Array<{ sessionId: string; mtimeMs: number }> = []
  for (const file of files) {
    if (file.agent !== 'claude') continue
    const folder = basename(dirname(file.path))
    if (!wanted.has(fold(folder))) continue
    const name = basename(file.path)
    if (!name.endsWith('.jsonl')) continue
    const sessionId = name.slice(0, -6)
    if (!NATIVE_SESSION_ID.test(sessionId)) continue
    if (claimed.has(sessionId.toLowerCase())) continue
    available.push({ sessionId, mtimeMs: file.mtimeMs })
  }
  if (!available.length) return null

  if (typeof input.startedAt === 'number' && Number.isFinite(input.startedAt)) {
    const skew = input.startSkewMs ?? DEFAULT_START_SKEW_MS
    const cutoff = input.startedAt - skew
    const active = available.filter(c => c.mtimeMs >= cutoff)
    if (!active.length) return null
    // Multiple concurrent active sessions require birthtimeMs (`bornForPane`) disambiguation in the worker.
    if (active.length > 1) return undefined
    return { agent: 'claude', sessionId: active[0].sessionId, startedAtMs: active[0].mtimeMs, lastUpdatedMs: active[0].mtimeMs }
  }

  const now = (input.now ?? Date.now)()
  const cutoff = now - (input.recentWindowMs ?? DEFAULT_RECENT_WINDOW_MS)
  const recent = available.filter(c => c.mtimeMs >= cutoff)
  if (!recent.length) return null
  recent.sort((a, b) => b.mtimeMs - a.mtimeMs || a.sessionId.localeCompare(b.sessionId))
  return { agent: 'claude', sessionId: recent[0].sessionId, startedAtMs: recent[0].mtimeMs, lastUpdatedMs: recent[0].mtimeMs }
}

/**
 * OXE-548 · Runs discoverPaneProviderSession in one lazy worker thread (out/main/session-discovery-worker.js), so the
 * scan of an agent's session folders never holds the main loop. When the native Rust PTY daemon (`oxed`) is active,
 * Claude discovery takes a zero-worker fast-path via `discoverNativeSessions`. A worker that cannot start or keeps
 * failing is let go, and the look then runs in-process as before: slower for the loop, never lost.
 */
export class SessionDiscoveryClient {
  private worker?: Worker
  private broken = false
  private sequence = 0
  private readonly pending = new Map<number, { resolve: (value: DiscoveredPaneSession | null) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly path: string, private readonly createWorker: (path: string) => Worker = path => new Worker(path, { resourceLimits: { maxOldGenerationSizeMb: 96 } })) {}

  discover = async (input: PaneSessionDiscoveryInput): Promise<DiscoveredPaneSession | null> => {
    const nativeResult = await tryDiscoverClaudeViaDaemon(input)
    if (nativeResult !== undefined) return nativeResult
    if (this.broken) return discoverPaneProviderSession(input)
    try {
      return await this.ask(input)
    } catch {
      return discoverPaneProviderSession(input)
    }
  }

  async close(): Promise<void> {
    this.broken = true
    await this.reset('Session discovery closed')
  }

  private ask(input: PaneSessionDiscoveryInput): Promise<DiscoveredPaneSession | null> {
    const worker = this.worker ?? this.start()
    const requestId = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void this.reset('Session discovery timed out') }, REQUEST_TIMEOUT_MS)
      timer.unref?.()
      this.pending.set(requestId, { resolve, reject, timer })
      try { worker.postMessage({ requestId, input }) } catch (error) {
        clearTimeout(timer); this.pending.delete(requestId)
        reject(error instanceof Error ? error : Error('Session discovery request could not be sent'))
      }
    })
  }

  private start(): Worker {
    let worker: Worker
    try { worker = this.createWorker(this.path) } catch (error) { this.broken = true; throw error }
    worker.unref?.()
    this.worker = worker
    worker.on('message', (message: { requestId: number; result?: DiscoveredPaneSession | null; error?: string }) => {
      const request = this.pending.get(message.requestId)
      if (!request) return
      clearTimeout(request.timer); this.pending.delete(message.requestId)
      if (message.error) request.reject(Error(message.error))
      else request.resolve(message.result ?? null)
    })
    // A worker that dies is not restarted: the look runs in-process from then on.
    worker.on('error', () => { if (this.worker === worker) { this.broken = true; void this.reset('Session discovery stopped') } })
    worker.on('exit', () => { if (this.worker === worker) { this.broken = true; void this.reset('Session discovery exited') } })
    return worker
  }

  private async reset(reason: string): Promise<void> {
    const worker = this.worker
    this.worker = undefined
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(Error(reason)) }
    this.pending.clear()
    await worker?.terminate().catch(() => undefined)
  }
}
