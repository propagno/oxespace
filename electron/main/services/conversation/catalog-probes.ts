import type { ConversationThread } from '../../../../shared/types/thread'
import { CLAUDE_THREAD_ARGS, claudeRuntimeCatalog } from './claude-command-catalog'
import type { ConversationTransport } from './codex-conversation'
import type { AccountConfigEnv } from './process-transport'
import { AgentRpcPeer } from './rpc-peer'

type Spawn = (command: string, args: string[], cwd: string, env?: AccountConfigEnv) => ConversationTransport
type CodexProbe = { ready: Promise<AgentRpcPeer>; readers: number; close: () => Promise<void> }

// Only catalog discovery shares a child. Neither account verification nor
// conversations can join it. This key stays in memory, never in diagnostics.
export function probeScope(thread: ConversationThread, command: string, env?: AccountConfigEnv) {
  const key = JSON.stringify([thread.provider, command, thread.rootPath, thread.accountId, thread.agentProfileId,
    env, process.env.CODEX_HOME, process.env.CLAUDE_CONFIG_DIR, process.env.XDG_CONFIG_HOME, process.env.PATH ?? process.env.Path])
  return { key, command, cwd: thread.rootPath, env }
}
type Scope = ReturnType<typeof probeScope>

/** Share concurrent model and command reads only. No idle runtime or result cache. */
export class CatalogProbes {
  private readonly codexReads = new Map<string, CodexProbe>()
  private readonly claudeReads = new Map<string, ReturnType<typeof claudeRuntimeCatalog>>()
  private readonly closers = new Set<() => Promise<void>>()
  private stopped = false
  constructor(private readonly spawn: Spawn) {}

  private open(scope: Scope, args: string[]) {
    if (this.stopped) throw Error('Application is shutting down')
    const transport = this.spawn(scope.command, args, scope.cwd, scope.env)
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= Promise.resolve().then(() => transport.close()).finally(() => this.closers.delete(close))
    this.closers.add(close)
    return { transport, close }
  }

  async claude(scope: Scope) {
    const active = this.claudeReads.get(scope.key)
    if (active) return active
    const { transport, close } = this.open(scope, [...CLAUDE_THREAD_ARGS, '--no-session-persistence'])
    const read = claudeRuntimeCatalog(transport).finally(() => {
      this.claudeReads.delete(scope.key)
      return close()
    })
    this.claudeReads.set(scope.key, read)
    return read
  }

  private async initialize(transport: ConversationTransport): Promise<AgentRpcPeer> {
    const peer = new AgentRpcPeer(line => transport.write(line), () => {}, message => {
      if (message.id !== undefined) peer.rejectRequest(message.id)
    }, 8000)
    transport.onData(chunk => { try { peer.push(chunk) } catch { peer.close() } })
    transport.onClose(() => peer.close())
    await peer.request('initialize', { clientInfo: { name: 'oxespace', title: 'OXESpace', version: '0.13.0' } })
    peer.notify('initialized')
    return peer
  }

  async codex<T>(scope: Scope, read: (peer: AgentRpcPeer) => Promise<T>): Promise<T> {
    let probe = this.codexReads.get(scope.key)
    if (!probe) {
      const { transport, close } = this.open(scope, ['app-server', '--listen', 'stdio://'])
      probe = { ready: this.initialize(transport), readers: 0, close }
      this.codexReads.set(scope.key, probe)
    }
    probe.readers++
    let peer: AgentRpcPeer | undefined
    try {
      peer = await probe.ready
      if (this.stopped) throw Error('Application is shutting down')
      return await read(peer)
    } finally {
      if (--probe.readers === 0) {
        this.codexReads.delete(scope.key)
        peer?.close()
        await probe.close()
      }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    await Promise.allSettled([...this.closers].map(close => close()))
  }
}
