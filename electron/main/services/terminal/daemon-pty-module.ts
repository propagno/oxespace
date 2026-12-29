import { randomUUID } from 'node:crypto'
import type { IPty } from 'node-pty'
import type { PtyModule, TerminalForkOptions } from './session-start'
import { DaemonPtyProxy } from './daemon-pty-transport'
import type { DaemonAttachedSession, DaemonPtyClient } from './daemon-pty'
import type {
  PtyDaemonReadScreenResult,
  PtyDaemonResourceUsageResult,
  PtyDaemonSessionInfo
} from './pty-daemon-protocol'

export interface DaemonPtyModule extends PtyModule {
  readonly mode: 'daemon'
  owns?(pty: IPty): boolean
  listSessions(): Promise<PtyDaemonSessionInfo[]>
  attachSession(sessionId: string): Promise<DaemonAttachedSession>
  readScreen(sessionId: string): Promise<PtyDaemonReadScreenResult>
  trackProcess(input: { groupId: string; kind: 'terminal' | 'agent' | 'mcp' | string; label: string; pid: number }): Promise<{ groupId: string; pid: number }>
  killGroup(groupId: string): Promise<{ terminated: boolean }>
  getResourceUsage(): Promise<PtyDaemonResourceUsageResult>
  detachClient(reason?: 'quit'): Promise<void>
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

/** Adapts a connected `DaemonPtyClient` to the `PtyModule` interface used by `TerminalManager`. */
export function createDaemonPtyModule(client: DaemonPtyClient): DaemonPtyModule {
  setActivePtyDaemonClient(client)
  return {
    mode: 'daemon',
    owns: pty => pty instanceof DaemonPtyProxy && pty.belongsTo(client),
    async restorePane(sessionId, cwd, signal, validate) {
      const live = (await client.listSessions()).find(item => item.alive && item.sessionId === sessionId)
      if (!live || signal.aborted) return
      if (live.cwd !== cwd) throw new Error('The running terminal belongs to a different directory.')
      validate(live.process)
      const { session, pty, prologue, ringTail } = await client.attachSession(sessionId)
      if (signal.aborted || !session.alive || session.pid !== live.pid || session.startedAt !== live.startedAt || session.cwd !== cwd || session.sessionId !== sessionId) {
        await client.detachSession(sessionId)
        if (signal.aborted) return
        throw new Error('Terminal changed while reconnecting. Retry the connection.')
      }
      return { pty, replay: prologue + ringTail, startedAt: session.startedAt }
    },
    spawn(file: string, args: string[], options: TerminalForkOptions): IPty {
      const env = (options.env ?? {}) as Record<string, string>
      const sessionId = options.daemonPaneId ?? randomUUID()
      const cols = options.cols ?? 80
      const rows = options.rows ?? 24
      const proxy = new DaemonPtyProxy(sessionId, client, { pid: 0, process: file, cols, rows })
      void client
        .spawnSession({ sessionId, file, args, cwd: options.cwd ?? process.cwd(), cols, rows, env })
        .then(async info => {
          if (info.process) proxy.process = info.process
          proxy.notifySpawned(info.pid)
          if (proxy.cols !== cols || proxy.rows !== rows) {
            void client.resize(sessionId, proxy.cols, proxy.rows).catch(() => undefined)
          }
          const attached = await client.attachSession(sessionId)
          if (attached.ringTail) {
            proxy.receiveEvent({ event: 'data', sessionId, data: attached.ringTail })
          }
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
    detachClient: reason => client.detachClient(reason),
    shutdown: () => client.shutdown(),
    dispose: () => {
      if (getActivePtyDaemonClient() === client) setActivePtyDaemonClient(null)
      void client.detachClient()
    }
  }
}
