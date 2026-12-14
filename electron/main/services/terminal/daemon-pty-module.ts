import { randomUUID } from 'node:crypto'
import type { IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty'
import type { PtyModule } from './session-start'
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

/** Adapts a connected `DaemonPtyClient` to the `PtyModule` interface used by `TerminalManager`. */
export function createDaemonPtyModule(client: DaemonPtyClient): DaemonPtyModule {
  setActivePtyDaemonClient(client)
  return {
    mode: 'daemon',
    owns: pty => pty instanceof DaemonPtyProxy && pty.belongsTo(client),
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
    detachClient: () => client.detachClient(),
    shutdown: () => client.shutdown(),
    dispose: () => {
      if (getActivePtyDaemonClient() === client) setActivePtyDaemonClient(null)
      void client.detachClient()
    }
  }
}
