import { connect, type Socket } from 'node:net'
import type { DaemonPtyClientOptions, DaemonSpawnInput, DaemonAttachedSession } from './daemon-pty-transport'
import {
  DaemonPtyProxy,
  launchOrConnectPtyDaemon,
  resolveDaemonNodeExecutable,
  resolveRustDaemonExecutable
} from './daemon-pty-transport'
import {
  PTY_DAEMON_MAX_FRAME_BYTES, PTY_DAEMON_PROTOCOL_VERSION, assertLocalDaemonEndpoint,
  type PtyDaemonAttachResult, type PtyDaemonFileHashEntry, type PtyDaemonGitBranchResult,
  type PtyDaemonGitShowBlobResult, type PtyDaemonGitStatusResult, type PtyDaemonNativeSessionFile,
  type PtyDaemonOsProcessSample, type PtyDaemonParsedShellResult, type PtyDaemonReadScreenResult,
  type PtyDaemonRedactSecretsResult, type PtyDaemonRequest, type PtyDaemonResourceUsageResult,
  type PtyDaemonResponse, type PtyDaemonSearchFilesListResult, type PtyDaemonSearchWorkspaceResult,
  type PtyDaemonServerMessage, type PtyDaemonSessionInfo, type PtyDaemonShellRiskResult,
  type PtyDaemonSnapshotResult, type PtyDaemonSqlAnalysisResult, type PtyDaemonTranscriptSearchHit
} from './pty-daemon-protocol'

export { DaemonPtyProxy, resolveDaemonNodeExecutable, resolveRustDaemonExecutable }

export type { DaemonPtyClientOptions, DaemonSpawnInput, DaemonAttachedSession }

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
  private bufferedBytes = 0
  private checkedWorktreeDiff = false
  private shuttingDown = false
  private generation = 0
  private lastRecovery = -Infinity

  get supportsCheckedWorktreeDiff(): boolean { return this.connected && this.checkedWorktreeDiff }

  constructor(private readonly options: DaemonPtyClientOptions) {
    assertLocalDaemonEndpoint(options.endpoint, options.platform ?? process.platform)
  }

  get connected(): boolean {
    return this.socket !== null && !this.socket.destroyed
  }

  async connect(): Promise<{ protocolVersion: number; pid: number }> {
    if (this.shuttingDown) throw new Error('PTY daemon client is shutting down')
    if (this.connected) {
      return this.request<{ protocolVersion: number; pid: number }>({
        type: 'hello',
        token: this.options.token,
        protocolVersion: PTY_DAEMON_PROTOCOL_VERSION
      })
    }

    const generation = this.generation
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

    if (generation !== this.generation || this.shuttingDown || this.connected) {
      socket.destroy()
      throw new Error('PTY daemon client is shutting down')
    }
    socket.setEncoding('utf8')
    this.checkedWorktreeDiff = false
    this.socket = socket
    this.buffer = ''
    this.bufferedBytes = 0

    socket.on('data', (chunk: string) => { if (socket === this.socket) this.onData(chunk) })
    socket.on('error', () => this.onSocketClosed(socket))
    socket.on('close', () => this.onSocketClosed(socket))

    try {
      const hello = await this.request<{ protocolVersion: number; pid: number; checkedWorktreeDiff?: boolean }>({
        type: 'hello',
        token: this.options.token,
        protocolVersion: PTY_DAEMON_PROTOCOL_VERSION
      }, timeoutMs)
      if (socket !== this.socket) throw Error('PTY daemon connection closed')
      this.checkedWorktreeDiff = hello.checkedWorktreeDiff === true
      return hello
    } catch (error) {
      if (this.socket === socket) {
        this.socket = null
        socket.destroy()
        this.rejectPending(new Error('PTY daemon handshake failed'))
      }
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

  attachSession(sessionId: string): Promise<DaemonAttachedSession> {
    // O mesmo bloco do socket pode trazer dados e saída após a resposta.
    return this.request({ type: 'attachSession', sessionId }, undefined, value =>
      this.registerAttachment(sessionId, value as PtyDaemonAttachResult))
  }

  private registerAttachment(sessionId: string, result: PtyDaemonAttachResult): DaemonAttachedSession {
    let proxy = this.proxies.get(sessionId)
    if (!proxy) {
      proxy = new DaemonPtyProxy(sessionId, this, {
        pid: result.session.pid,
        process: result.session.process ?? 'shell',
        cols: result.session.cols,
        rows: result.session.rows
      })
      proxy.deferInitialEvents()
      if (result.session.alive) this.proxies.set(sessionId, proxy)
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
    // oxed-git caps each request at 500 paths. Keep one batch in flight per root.
    const entries: PtyDaemonFileHashEntry[] = []
    for (let offset = 0; offset < paths.length; offset += 500) {
      const batch = paths.slice(offset, offset + 500)
      entries.push(...await this.request<PtyDaemonFileHashEntry[]>({ type: 'hashFiles', root, paths: batch }, 5_000))
    }
    return entries
  }

  async gitShowBlob(root: string, rev: string, path: string): Promise<PtyDaemonGitShowBlobResult> {
    return this.request<PtyDaemonGitShowBlobResult>({ type: 'gitShowBlob', root, rev, path }, 5_000)
  }

  async gitStatus(root: string): Promise<PtyDaemonGitStatusResult> {
    return this.request<PtyDaemonGitStatusResult>({ type: 'gitStatus', root }, 5_000)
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

  async listFiles(root: string, maxFiles?: number): Promise<PtyDaemonSearchFilesListResult> {
    return this.request<PtyDaemonSearchFilesListResult>({ type: 'listFiles', root, ...(maxFiles !== undefined ? { maxFiles } : {}) }, 10_000)
  }

  async searchFiles(input: { root: string; query: string; caseSensitive?: boolean; isRegex?: boolean; includeIgnored?: boolean; globs?: string[] }): Promise<PtyDaemonSearchWorkspaceResult> {
    return this.request<PtyDaemonSearchWorkspaceResult>({ type: 'searchFiles', ...input }, 20_000)
  }

  parseShell(line: string): Promise<PtyDaemonParsedShellResult> { return this.request<PtyDaemonParsedShellResult>({ type: 'parseShell', line }, 2_000) }
  classifyShellRisk(line: string): Promise<PtyDaemonShellRiskResult> { return this.request<PtyDaemonShellRiskResult>({ type: 'classifyShellRisk', line }, 2_000) }
  redactSecrets(text: string): Promise<PtyDaemonRedactSecretsResult> { return this.request<PtyDaemonRedactSecretsResult>({ type: 'redactSecrets', text }, 2_000) }
  analyzeSql(sql: string, dialect?: string): Promise<PtyDaemonSqlAnalysisResult> { return this.request<PtyDaemonSqlAnalysisResult>({ type: 'analyzeSql', sql, ...(dialect ? { dialect } : {}) }, 3_000) }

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

  async getResourceUsage(rootPids?: number[]): Promise<PtyDaemonResourceUsageResult> {
    return this.request<PtyDaemonResourceUsageResult>({ type: 'getResourceUsage', ...(rootPids && { rootPids }) })
  }

  /** Disconnects this client cleanly without killing any daemon-owned PTY sessions. */
  async detachClient(): Promise<void> {
    this.generation++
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
    this.shuttingDown = true
    try {
      return await this.request<{ terminated: number }>({ type: 'shutdown' }, timeoutMs)
    } finally {
      await this.detachClient()
    }
  }

  private reconnectPromise: Promise<void> | null = null
  public requestRpc<T>(payload: PtyDaemonPayload, timeoutMs?: number): Promise<T> { return this.request<T>(payload, timeoutMs) }
  private async ensureConnected(): Promise<Socket> {
    if (this.socket && !this.socket.destroyed) return this.socket
    if (!this.options.reconnect) throw new Error('PTY daemon client is not connected')
    if (!this.reconnectPromise) {
      const generation = this.generation
      this.reconnectPromise = this.options.reconnect()
        .then(async next => {
          if (generation !== this.generation) throw new Error('PTY daemon client detached')
          assertLocalDaemonEndpoint(next.endpoint, this.options.platform ?? process.platform)
          this.options.endpoint = next.endpoint
          this.options.token = next.token
          await this.connect()
        })
        .finally(() => { this.reconnectPromise = null })
    }
    await this.reconnectPromise
    if (!this.socket || this.socket.destroyed) throw new Error('PTY daemon client is not connected')
    return this.socket
  }
  private request<T>(payload: PtyDaemonPayload, timeoutMs?: number, decode?: (value: unknown) => T): Promise<T> {
    // Delayed PTY cleanup must never start a replacement daemon during quit.
    if (this.shuttingDown && payload.type !== 'shutdown') return Promise.reject(new Error('PTY daemon client is shutting down'))
    if (this.reconnectPromise && (payload.type === 'write' || payload.type === 'resize' || payload.type === 'killSession')) {
      const owner = this.proxies.get(payload.sessionId)
      return this.reconnectPromise.then(() => {
        if (!owner || this.proxies.get(payload.sessionId) !== owner || !this.connected) throw Error('PTY session unavailable')
        return this.request<T>(payload, timeoutMs, decode)
      })
    }
    const socket = this.socket
    if (!socket || socket.destroyed) {
      if (payload.type === 'hello' || payload.type === 'shutdown' || !this.options.reconnect) return Promise.reject(new Error('PTY daemon client is not connected'))
      return this.ensureConnected().then(() => this.request<T>(payload, timeoutMs, decode))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => { if (timer) clearTimeout(timer) }
      this.pending.set(id, {
        resolve: value => {
          cleanup()
          try { resolve(decode ? decode(value) : value as T) }
          catch (error) { reject(error) }
        },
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
    // Bound each UTF-8 frame, independent of how the pipe grouped the reads.
    let offset = 0
    while (offset < chunk.length) {
      const end = chunk.indexOf('\n', offset)
      const part = end < 0 ? chunk.slice(offset) : chunk.slice(offset, end)
      this.bufferedBytes += Buffer.byteLength(part)
      if (this.bufferedBytes > PTY_DAEMON_MAX_FRAME_BYTES) {
        this.buffer = ''
        this.bufferedBytes = 0
        void this.detachClient()
        return
      }
      if (end < 0) {
        this.buffer += part
        return
      }
      const line = (this.buffer + part).trim()
      this.buffer = ''
      this.bufferedBytes = 0
      if (line) this.handleLine(line)
      offset = end + 1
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

  private onSocketClosed(socket: Socket): void {
    if (socket !== this.socket) return
    this.socket = null
    this.rejectPending(new Error('PTY daemon connection closed'))
    if (this.shuttingDown || !this.options.reconnect || !this.proxies.size || this.reconnectPromise) return
    const sessions = new Map(this.proxies)
    const finish = (sessionId: string, proxy: DaemonPtyProxy): void => {
      if (this.proxies.get(sessionId) !== proxy) return
      this.proxies.delete(sessionId)
      proxy.end({ exitCode: 1 })
    }
    // One attempt per outage. Never start another daemon or replay user input.
    if (performance.now() - this.lastRecovery < 5000) {
      for (const [id, proxy] of sessions) finish(id, proxy)
      return
    }
    this.lastRecovery = performance.now()
    this.reconnectPromise = this.connect().then(async () => {
      const replacement = this.socket
      for (const [sessionId, proxy] of sessions) {
        if (this.proxies.get(sessionId) !== proxy) continue
        if (!replacement || this.socket !== replacement || replacement.destroyed) throw Error('Connection lost')
        await this.request({ type: 'attachSession', sessionId }, 5000, value => {
          const { session } = value as PtyDaemonAttachResult
          if (!session.alive || session.sessionId !== sessionId || session.pid !== proxy.pid) finish(sessionId, proxy)
        }).catch(() => finish(sessionId, proxy))
      }
      if (!this.connected) throw Error('Connection lost')
    }).catch(() => {
      for (const [id, proxy] of sessions) finish(id, proxy)
    }).finally(() => { this.reconnectPromise = null })
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }
}

export { createDaemonPtyModule, getActivePtyDaemonClient, setActivePtyDaemonClient, type DaemonPtyModule } from './daemon-pty-module'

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
