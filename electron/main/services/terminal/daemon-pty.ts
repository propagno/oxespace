import { randomUUID } from 'node:crypto'
import { connect, type Socket } from 'node:net'
import type { IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty'
import type { PtyModule } from './session-start'
import {
  DaemonPtyProxy,
  launchOrConnectPtyDaemon,
  resolveDaemonNodeExecutable,
  resolveRustDaemonExecutable
} from './daemon-pty-transport'
import {
  PTY_DAEMON_MAX_FRAME_BYTES,
  PTY_DAEMON_PROTOCOL_VERSION,
  assertLocalDaemonEndpoint,
  type PtyDaemonAttachResult,
  type PtyDaemonFileHashEntry,
  type PtyDaemonGitBranchResult,
  type PtyDaemonNativeSessionFile,
  type PtyDaemonOsProcessSample,
  type PtyDaemonReadScreenResult,
  type PtyDaemonRequest,
  type PtyDaemonResourceUsageResult,
  type PtyDaemonResponse,
  type PtyDaemonServerMessage,
  type PtyDaemonSessionInfo,
  type PtyDaemonSnapshotResult,
  type PtyDaemonTranscriptSearchHit
} from './pty-daemon-protocol'

export { DaemonPtyProxy, resolveDaemonNodeExecutable, resolveRustDaemonExecutable }

export interface DaemonPtyClientOptions {
  endpoint: string
  token: string
  connectTimeoutMs?: number
  platform?: NodeJS.Platform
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

type PtyDaemonPayload = PtyDaemonRequest extends infer T ? (T extends PtyDaemonRequest ? Omit<T, 'id'> : never) : never

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export class DaemonPtyClient {
  private socket: Socket | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly proxies = new Map<string, DaemonPtyProxy>()
  private buffer = ''

  constructor(private readonly options: DaemonPtyClientOptions) {
    assertLocalDaemonEndpoint(options.endpoint, options.platform ?? process.platform)
  }

  get connected(): boolean {
    return this.socket !== null && !this.socket.destroyed
  }

  async connect(): Promise<{ protocolVersion: number; pid: number }> {
    if (this.connected) {
      return this.request<{ protocolVersion: number; pid: number }>({
        type: 'hello',
        token: this.options.token,
        protocolVersion: PTY_DAEMON_PROTOCOL_VERSION
      })
    }

    const timeoutMs = this.options.connectTimeoutMs ?? 5_000
    const socket = await new Promise<Socket>((resolve, reject) => {
      const sock = connect(this.options.endpoint)
      const timer = setTimeout(() => {
        sock.destroy()
        reject(new Error(`Timed out connecting to PTY daemon at ${this.options.endpoint}`))
      }, timeoutMs)
      timer.unref?.()
      sock.once('connect', () => {
        clearTimeout(timer)
        sock.off('error', onError)
        resolve(sock)
      })
      const onError = (err: Error): void => {
        clearTimeout(timer)
        reject(err)
      }
      sock.once('error', onError)
    })

    socket.setEncoding('utf8')
    this.socket = socket
    this.buffer = ''

    socket.on('data', (chunk: string) => this.onData(chunk))
    socket.on('error', () => this.onSocketClosed())
    socket.on('close', () => this.onSocketClosed())

    try {
      return await this.request<{ protocolVersion: number; pid: number }>({
        type: 'hello',
        token: this.options.token,
        protocolVersion: PTY_DAEMON_PROTOCOL_VERSION
      })
    } catch (error) {
      await this.detachClient()
      throw error
    }
  }

  async listSessions(): Promise<PtyDaemonSessionInfo[]> {
    return this.request<PtyDaemonSessionInfo[]>({ type: 'listSessions' })
  }

  async spawnSession(input: DaemonSpawnInput): Promise<PtyDaemonSessionInfo> {
    return this.request<PtyDaemonSessionInfo>({
      type: 'spawnSession',
      sessionId: input.sessionId,
      file: input.file,
      args: input.args,
      cwd: input.cwd,
      cols: input.cols,
      rows: input.rows,
      ...(input.env ? { env: input.env } : {})
    })
  }

  async attachSession(sessionId: string): Promise<DaemonAttachedSession> {
    const result = await this.request<PtyDaemonAttachResult>({ type: 'attachSession', sessionId })
    let proxy = this.proxies.get(sessionId)
    if (!proxy) {
      proxy = new DaemonPtyProxy(sessionId, this, {
        pid: result.session.pid,
        process: result.session.process ?? 'shell',
        cols: result.session.cols,
        rows: result.session.rows
      })
      this.proxies.set(sessionId, proxy)
    } else {
      proxy.pid = result.session.pid
      proxy.cols = result.session.cols
      proxy.rows = result.session.rows
    }
    return { ...result, pty: proxy }
  }

  async detachSession(sessionId: string): Promise<void> {
    this.proxies.delete(sessionId)
    if (!this.connected) return
    await this.request({ type: 'detachSession', sessionId })
  }

  async write(sessionId: string, data: string): Promise<void> {
    await this.request({ type: 'write', sessionId, data })
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.request({ type: 'resize', sessionId, cols, rows })
  }

  async killSession(sessionId: string, signal?: string): Promise<void> {
    await this.request({ type: 'killSession', sessionId, ...(signal ? { signal } : {}) })
  }

  async readScreen(sessionId: string): Promise<PtyDaemonReadScreenResult> {
    return this.request<PtyDaemonReadScreenResult>({ type: 'readScreen', sessionId })
  }

  async readSnapshot(sessionId: string): Promise<PtyDaemonSnapshotResult> {
    return this.request<PtyDaemonSnapshotResult>({ type: 'readSnapshot', sessionId })
  }

  async sampleOsProcesses(): Promise<PtyDaemonOsProcessSample[]> {
    return this.request<PtyDaemonOsProcessSample[]>({ type: 'sampleOsProcesses' }, 4_000)
  }

  async killProcessTree(pid: number): Promise<{ terminated: boolean }> {
    return this.request<{ terminated: boolean }>({ type: 'killProcessTree', pid }, 3_000)
  }

  async gitBranch(cwd: string, home?: string): Promise<PtyDaemonGitBranchResult> {
    return this.request<PtyDaemonGitBranchResult>({ type: 'gitBranch', cwd, ...(home ? { home } : {}) }, 3_000)
  }

  async hashFiles(root: string, paths: string[]): Promise<PtyDaemonFileHashEntry[]> {
    return this.request<PtyDaemonFileHashEntry[]>({ type: 'hashFiles', root, paths }, 5_000)
  }

  async discoverNativeSessions(input: { claudeRoot?: string; codexRoot?: string } = {}): Promise<PtyDaemonNativeSessionFile[]> {
    return this.request<PtyDaemonNativeSessionFile[]>({
      type: 'discoverNativeSessions',
      ...(input.claudeRoot ? { claudeRoot: input.claudeRoot } : {}),
      ...(input.codexRoot ? { codexRoot: input.codexRoot } : {})
    }, 5_000)
  }

  async searchTranscripts(input: { query: string; claudeRoot?: string; codexRoot?: string; limit?: number }): Promise<PtyDaemonTranscriptSearchHit[]> {
    return this.request<PtyDaemonTranscriptSearchHit[]>({
      type: 'searchTranscripts',
      query: input.query,
      ...(input.claudeRoot ? { claudeRoot: input.claudeRoot } : {}),
      ...(input.codexRoot ? { codexRoot: input.codexRoot } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {})
    }, 10_000)
  }

  async trackProcess(input: {
    groupId: string
    kind: 'terminal' | 'agent' | 'mcp' | string
    label: string
    pid: number
  }): Promise<{ groupId: string; pid: number }> {
    return this.request<{ groupId: string; pid: number }>({
      type: 'trackProcess',
      groupId: input.groupId,
      kind: input.kind,
      label: input.label,
      pid: input.pid
    })
  }

  async killGroup(groupId: string): Promise<{ terminated: boolean }> {
    return this.request<{ terminated: boolean }>({ type: 'killGroup', groupId })
  }

  async getResourceUsage(): Promise<PtyDaemonResourceUsageResult> {
    return this.request<PtyDaemonResourceUsageResult>({ type: 'getResourceUsage' })
  }

  /** Disconnects this client cleanly without killing any daemon-owned PTY sessions. */
  async detachClient(): Promise<void> {
    const socket = this.socket
    this.socket = null
    this.proxies.clear()
    this.rejectPending(new Error('PTY daemon client detached'))
    if (!socket || socket.destroyed) return
    socket.unref?.()
    await new Promise<void>(resolve => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, 500)
      timer.unref?.()
      socket.once('close', finish)
      try { socket.end() } catch { /* closing */ }
      try { socket.destroy() } catch { /* already destroyed */ }
    })
  }

  /** Explicitly terminates all active PTY trees in the daemon and shuts the daemon down. */
  async shutdown(timeoutMs = 1_500): Promise<{ terminated: number }> {
    try {
      return await this.request<{ terminated: number }>({ type: 'shutdown' }, timeoutMs)
    } finally {
      await this.detachClient()
    }
  }

  private request<T>(payload: PtyDaemonPayload, timeoutMs?: number): Promise<T> {
    const socket = this.socket
    if (!socket || socket.destroyed) {
      return Promise.reject(new Error('PTY daemon client is not connected'))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => { if (timer) clearTimeout(timer) }
      this.pending.set(id, {
        resolve: value => { cleanup(); resolve(value as T) },
        reject: error => { cleanup(); reject(error) }
      })
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return
          reject(new Error(`PTY daemon request "${payload.type}" timed out after ${timeoutMs} ms`))
        }, timeoutMs)
        timer.unref?.()
      }
      try {
        socket.write(`${JSON.stringify({ ...payload, id })}\n`)
      } catch (error) {
        cleanup()
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('Failed to write frame to PTY daemon'))
      }
    })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > PTY_DAEMON_MAX_FRAME_BYTES) {
      void this.detachClient()
      return
    }
    let newlineIdx = this.buffer.indexOf('\n')
    while (newlineIdx >= 0) {
      const line = this.buffer.slice(0, newlineIdx).trim()
      this.buffer = this.buffer.slice(newlineIdx + 1)
      if (line) this.handleLine(line)
      newlineIdx = this.buffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    let message: PtyDaemonServerMessage
    try {
      message = JSON.parse(line) as PtyDaemonServerMessage
    } catch {
      return
    }
    if ('event' in message) {
      const proxy = this.proxies.get(message.sessionId)
      if (!proxy) return
      if (message.event === 'exit') this.proxies.delete(message.sessionId)
      proxy.receiveEvent(message)
      return
    }
    const response = message as PtyDaemonResponse
    const pending = this.pending.get(response.id)
    if (!pending) return
    this.pending.delete(response.id)
    if (response.ok) pending.resolve(response.result)
    else pending.reject(new Error(response.error || 'Daemon request failed'))
  }

  private onSocketClosed(): void {
    this.socket = null
    this.rejectPending(new Error('PTY daemon connection closed'))
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }
}

export interface DaemonPtyModule extends PtyModule {
  readonly mode: 'daemon'
  listSessions(): Promise<PtyDaemonSessionInfo[]>
  attachSession(sessionId: string): Promise<DaemonAttachedSession>
  readScreen(sessionId: string): Promise<PtyDaemonReadScreenResult>
  trackProcess(input: { groupId: string; kind: 'terminal' | 'agent' | 'mcp' | string; label: string; pid: number }): Promise<{ groupId: string; pid: number }>
  killGroup(groupId: string): Promise<{ terminated: boolean }>
  getResourceUsage(): Promise<PtyDaemonResourceUsageResult>
  detachClient(): Promise<void>
  shutdown(): Promise<{ terminated: number }>
  dispose(): void
}

let activeDaemon: DaemonPtyClient | null = null

export function setActivePtyDaemonClient(client: DaemonPtyClient | null): void {
  activeDaemon = client
}

export function getActivePtyDaemonClient(): DaemonPtyClient | null {
  return activeDaemon && activeDaemon.connected ? activeDaemon : null
}

export async function connectOrStartPtyDaemon(options: {
  userDataPath: string
  entryPath: string
  rustExecutable?: string | null
  preferRust?: boolean
  idleShutdownMs?: number
  nodeExecutable?: string
}): Promise<DaemonPtyClient> {
  return launchOrConnectPtyDaemon(opts => new DaemonPtyClient(opts), options)
}

/** Adapts a connected `DaemonPtyClient` to the `PtyModule` interface used by `TerminalManager`. */
export function createDaemonPtyModule(client: DaemonPtyClient): DaemonPtyModule {
  setActivePtyDaemonClient(client)
  return {
    mode: 'daemon',
    spawn(file: string, args: string[], options: IPtyForkOptions | IWindowsPtyForkOptions): IPty {
      const env = (options.env ?? {}) as Record<string, string>
      const sessionId = env.OXESPACE_PANE_ID || randomUUID()
      const cols = options.cols ?? 80
      const rows = options.rows ?? 24
      const proxy = new DaemonPtyProxy(sessionId, client, { pid: 0, process: file, cols, rows })
      void client
        .spawnSession({ sessionId, file, args, cwd: options.cwd ?? process.cwd(), cols, rows, env })
        .then(async info => {
          if (info.process) proxy.process = info.process
          proxy.notifySpawned(info.pid)
          const attached = await client.attachSession(sessionId)
          attached.pty.onData(chunk => proxy.receiveEvent({ event: 'data', sessionId, data: chunk }))
          attached.pty.onExit(ev => proxy.end(ev))
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error)
          proxy.receiveEvent({ event: 'data', sessionId, data: `\r\n${message}\r\n` })
          proxy.end({ exitCode: 1 })
        })
      return proxy
    },
    listSessions: () => client.listSessions(),
    attachSession: sessionId => client.attachSession(sessionId),
    readScreen: sessionId => client.readScreen(sessionId),
    trackProcess: input => client.trackProcess(input),
    killGroup: groupId => client.killGroup(groupId),
    getResourceUsage: () => client.getResourceUsage(),
    detachClient: () => client.detachClient(),
    shutdown: () => client.shutdown(),
    dispose: () => {
      if (getActivePtyDaemonClient() === client) setActivePtyDaemonClient(null)
      void client.detachClient()
    }
  }
}
