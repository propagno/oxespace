import { spawn as spawnChild } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { IDisposable, IPty } from 'node-pty'
import { readJson, writePrivateJson } from '../private-json'
import {
  daemonUserHash,
  defaultPtyDaemonEndpoint,
  generateDaemonToken,
  type PtyDaemonAttachResult,
  type PtyDaemonEvent
} from './pty-daemon-protocol'

export interface DaemonPtyClientOptions {
  endpoint: string
  token: string
  connectTimeoutMs?: number
  platform?: NodeJS.Platform
  reconnect?: () => Promise<{ endpoint: string; token: string }>
}

export interface DaemonSpawnInput {
  sessionId: string
  file: string
  args: string[]
  cwd: string
  cols: number
  rows: number
  env?: Record<string, string>
}

export interface DaemonAttachedSession extends PtyDaemonAttachResult {
  pty: IPty
}

type ExitEvent = { exitCode: number; signal?: number }

class Emitter<T> {
  private readonly listeners = new Set<(event: T) => unknown>()
  readonly event = (listener: (event: T) => unknown): IDisposable => {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }

  fire(event: T): void {
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch (error) { queueMicrotask(() => { throw error }) }
    }
  }
}

export interface DaemonPtyTransportSink {
  write(sessionId: string, data: string): Promise<void>
  resize(sessionId: string, cols: number, rows: number): Promise<void>
  killSession(sessionId: string, signal?: string): Promise<void>
}

export class DaemonPtyProxy implements IPty {
  pid: number
  process: string
  cols: number
  rows: number
  handleFlowControl = false
  private readonly dataEmitter = new Emitter<string>()
  private readonly exitEmitter = new Emitter<ExitEvent>()
  private readonly spawnEmitter = new Emitter<number>()
  private ended = false
  private initialEvents?: (string | ExitEvent)[]
  private spawnReady: boolean
  private readonly pendingWrites: string[] = []
  readonly onData = this.dataEmitter.event
  readonly onExit = this.exitEmitter.event
  readonly onSpawn = this.spawnEmitter.event

  constructor(
    readonly sessionId: string,
    private readonly client: DaemonPtyTransportSink,
    initial: { pid: number; process: string; cols: number; rows: number }
  ) {
    this.pid = initial.pid
    this.spawnReady = initial.pid > 0
    this.process = initial.process
    this.cols = initial.cols
    this.rows = initial.rows
  }

  write(data: string | Buffer): void {
    if (this.ended) return
    const text = typeof data === 'string' ? data : data.toString('utf8')
    if (!this.spawnReady) {
      if (this.pendingWrites.length < 64) this.pendingWrites.push(text)
      return
    }
    void this.client.write(this.sessionId, text).catch(() => undefined)
  }

  resize(columns: number, rows: number): void {
    if (this.ended) return
    this.cols = columns
    this.rows = rows
    if (!this.spawnReady) return
    void this.client.resize(this.sessionId, columns, rows).catch(() => undefined)
  }

  clear(): void { /* handled by renderer xterm */ }
  pause(): void { /* noop on remote daemon transport */ }
  resume(): void { /* noop on remote daemon transport */ }

  belongsTo(client: DaemonPtyTransportSink): boolean { return this.client === client }

  kill(signal?: string): void {
    if (this.ended) return
    void this.client.killSession(this.sessionId, signal).catch(() => undefined)
  }

  /** @internal */
  deferInitialEvents(): void {
    // O consumidor instala os ouvintes após await. Guardar apenas até o
    // próximo turno, sem atrasar os demais IDs nem reanexos do mesmo proxy.
    const events: (string | ExitEvent)[] = []
    this.initialEvents = events
    setImmediate(() => {
      this.initialEvents = undefined
      for (const event of events) {
        if (typeof event === 'string') this.dataEmitter.fire(event)
        else this.exitEmitter.fire(event)
      }
    })
  }

  /** @internal */
  receiveEvent(event: PtyDaemonEvent): void {
    if (this.ended) return
    if (event.event === 'data') {
      if (this.initialEvents) this.initialEvents.push(event.data)
      else this.dataEmitter.fire(event.data)
    } else if (event.event === 'process') {
      this.process = event.process
    } else if (event.event === 'exit') {
      this.end({ exitCode: event.exitCode, ...(event.signal !== undefined ? { signal: event.signal } : {}) })
    }
  }

  /** @internal */
  notifySpawned(pid: number): void {
    if (this.ended) return
    this.pid = pid
    this.spawnReady = true
    if (this.pendingWrites.length > 0) {
      const queued = this.pendingWrites.splice(0, this.pendingWrites.length)
      for (const chunk of queued) {
        void this.client.write(this.sessionId, chunk).catch(() => undefined)
      }
    }
    if (pid > 1) this.spawnEmitter.fire(pid)
  }

  /** @internal */
  end(event: ExitEvent): void {
    if (this.ended) return
    this.ended = true
    if (this.initialEvents) this.initialEvents.push(event)
    else this.exitEmitter.fire(event)
  }
}

interface DaemonDescriptor {
  endpoint?: string
  token?: string
  pid?: number
}

export interface DaemonClientConnector<TClient> {
  (options: { endpoint: string; token: string; connectTimeoutMs?: number; reconnect?: () => Promise<{ endpoint: string; token: string }> }): TClient
}

/**
 * Resolves a standalone Node.js executable for spawning the detached PTY daemon.
 * Never invokes the Electron app binary as Node (the RunAsNode fuse is disabled in packaged builds).
 */
export function resolveDaemonNodeExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const explicit = env.OXESPACE_NODE_EXECUTABLE?.trim()
  if (explicit) return explicit
  if (!process.versions.electron) return process.execPath
  return platform === 'win32' ? 'node.exe' : 'node'
}

function isExecutableBinary(candidate: string, platform: NodeJS.Platform): boolean {
  if (!existsSync(candidate)) return false
  if (platform === 'win32') return true
  try {
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveRustDaemonExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  resourcesPath: string | undefined = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
  cwd: string = process.cwd()
): string | null {
  const explicit = env.OXESPACE_RUST_PTY_DAEMON?.trim()
  if (explicit) return isExecutableBinary(explicit, platform) ? explicit : null

  const binName = platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
  const candidates = [
    resourcesPath ? join(resourcesPath, 'bin', binName) : '',
    join(cwd, 'out', 'native', binName),
    join(cwd, 'native', 'oxe-pty-daemon', 'target', 'release', binName),
    join(cwd, 'native', 'oxe-pty-daemon', 'target', 'debug', binName)
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (isExecutableBinary(candidate, platform)) return candidate
  }
  return null
}

/**
 * Connects to an existing detached PTY daemon for this userData runtime directory or spawns a new
 * detached daemon (preferring the standalone Rust binary when available, with safe Node fallback).
 * Metadata is stored owner-only (0600) in `<userData>/pty-daemon.json`.
 */
export async function launchOrConnectPtyDaemon<TClient extends { connect(): Promise<unknown> }>(
  createClient: DaemonClientConnector<TClient>,
  options: {
    userDataPath: string
    entryPath: string
    rustExecutable?: string | null
    preferRust?: boolean
    idleShutdownMs?: number
    nodeExecutable?: string
  }
): Promise<TClient> {
  const ensureRunning = async (): Promise<{ endpoint: string; token: string }> => {
    const fresh = await launchOrConnectPtyDaemon(createClient, options)
    const opts = (fresh as unknown as { options?: { endpoint: string; token: string } }).options
    await (fresh as unknown as { detachClient?: () => Promise<void> }).detachClient?.()
    if (!opts) throw new Error('Unable to resolve reconnected PTY daemon endpoint')
    return { endpoint: opts.endpoint, token: opts.token }
  }

  const descriptorPath = join(options.userDataPath, 'pty-daemon.json')
  const existing = (await readJson(descriptorPath).catch(() => ({}))) as DaemonDescriptor
  if (typeof existing.endpoint === 'string' && typeof existing.token === 'string') {
    try {
      const client = createClient({ endpoint: existing.endpoint, token: existing.token, connectTimeoutMs: 1200, reconnect: ensureRunning })
      await client.connect()
      return client
    } catch {
      // Existing descriptor is stale; spawn a fresh detached daemon.
    }
  }

  const endpoint = defaultPtyDaemonEndpoint(daemonUserHash(options.userDataPath), options.userDataPath)
  const token = generateDaemonToken()
  const rustBin = options.rustExecutable !== undefined
    ? options.rustExecutable
    : (options.preferRust !== false ? resolveRustDaemonExecutable() : null)

  let command: string
  let args: string[]
  if (rustBin) {
    if (!existsSync(rustBin)) {
      throw new Error(`Rust PTY daemon binary not found at ${rustBin}`)
    }
    command = rustBin
    args = []
  } else if (options.preferRust === true && options.rustExecutable === null) {
    throw new Error('Rust PTY daemon requested but binary was not found')
  } else {
    command = options.nodeExecutable?.trim() || resolveDaemonNodeExecutable()
    args = [options.entryPath]
  }

  const child = spawnChild(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      OXESPACE_PTY_DAEMON_STANDALONE: '1',
      OXESPACE_PTY_DAEMON_ENDPOINT: endpoint,
      OXESPACE_PTY_DAEMON_TOKEN: token,
      ...(options.idleShutdownMs ? { OXESPACE_PTY_DAEMON_IDLE_MS: String(options.idleShutdownMs) } : {})
    }
  })
  let spawnError: Error | null = null
  child.on('error', err => { spawnError = err })
  child.unref()

  await writePrivateJson(descriptorPath, { endpoint, token, pid: child.pid ?? 0 })

  const deadline = Date.now() + 5_000
  // The Rust listener often appears just after the first connection attempt.
  // Retry missing endpoints early, keeping the original cadence for handshake failures.
  let retryMs = rustBin ? 10 : 100
  let lastError: unknown
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError
    try {
      const client = createClient({ endpoint, token, connectTimeoutMs: 1000, reconnect: ensureRunning })
      await client.connect()
      return client
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT' && code !== 'ECONNREFUSED') retryMs = 100
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, retryMs)
        timer.unref?.()
      })
      retryMs = Math.min(100, retryMs * 2)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Failed to start detached PTY daemon')
}
