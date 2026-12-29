import type { ConversationThread, ThreadEvent } from '../../../../shared/types/thread'
import { ThreadAgentError, threadFailure } from './thread-failure'

/** Repair older histories whose provider ended a turn without a matching tool result. */
export function settleCompletedHistoryTools(events: ThreadEvent[]): number {
  let turnStart = 0, earliest = events.length
  events.forEach((event, index) => {
    if (event.type === 'message' && event.role === 'user') turnStart = index
    if (event.type !== 'completed') return
    for (let toolIndex = turnStart; toolIndex < index; toolIndex++) {
      const tool = events[toolIndex]
      if (tool.type !== 'tool' || tool.state !== 'running') continue
      tool.state = 'unknown'
      tool.files = tool.files?.map(file => ({ ...file, state: file.state === 'running' ? 'unknown' : file.state }))
      earliest = Math.min(earliest, toolIndex)
    }
    turnStart = index + 1
  })
  return earliest
}

/**
 * Stops sent while a turn is launching. The person sees a turn as working before the agent has it: the checkpoint
 * is being opened, the agent is connecting, or its process is still starting (a resumed session can take many
 * seconds). A Stop sent then found no execution, or an agent process that could not act on it yet, and was lost: the
 * turn ran on (CHAT-2). It is kept here, and the launch applies it the moment the turn can be stopped.
 */
export class LaunchStops {
  private readonly launching = new Set<string>()
  private readonly requested = new Set<string>()

  /** A turn starts launching. A Stop left from an earlier turn does not apply to it. */
  begin(id: string): void {
    this.launching.add(id)
    this.requested.delete(id)
  }

  /** The launch is over: the turn reached the agent, or it failed. True when a Stop was waiting for it. */
  end(id: string): boolean {
    this.launching.delete(id)
    return this.requested.delete(id)
  }

  /** Keeps a Stop for a turn that is launching. False when none is launching: the caller stops the turn itself. */
  request(id: string): boolean {
    if (!this.launching.has(id)) return false
    this.requested.add(id)
    return true
  }

  /** Between two steps of the launch: throws when a Stop is waiting, so the next step does not start. */
  check(id: string): void {
    if (this.requested.has(id)) throw Error('Stopped before the agent started')
  }
}

// UUID spelling is case-insensitive. Other provider identifiers remain opaque.
function nativeKey(id: string): string {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : id
}

/** A native session is driven by one conversation at a time; another live adapter on it refuses the launch. */
export function nativeSessionGuard(busy: ReadonlySet<string>, connecting: ReadonlyMap<string, unknown>,
  adapters: ReadonlyMap<string, unknown>, readThread: (id: string) => Pick<ConversationThread, 'provider' | 'nativeSessionId'>) {
  return (id: string, provider: ConversationThread['provider'], nativeSessionId: string | null): void => {
    if (!nativeSessionId) return
    const key = nativeKey(nativeSessionId)
    // Preparation and factory startup also reserve a writer before an adapter exists.
    for (const otherId of new Set([...busy, ...connecting.keys(), ...adapters.keys()])) {
      if (otherId === id) continue
      let other: ReturnType<typeof readThread>
      try { other = readThread(otherId) } catch { continue } // Deleted local owner.
      if (other.provider === provider && other.nativeSessionId && nativeKey(other.nativeSessionId) === key) {
        throw Error('This native session is already open in another Chat conversation')
      }
    }
  }
}

/** OXE-577: the outcome of work started beside the window's answer: undefined when it passed, else what it threw. */
export function settledError(work: Promise<unknown> | void | undefined): Promise<unknown> {
  return Promise.resolve(work).then(() => undefined, (error: unknown) => error ?? Error('Could not verify the provider account'))
}

/** A refused account check after the window's answer, as the turn's failure: a sign-in is an authentication failure. */
export function preflightFailure(error: unknown): ThreadAgentError {
  const message = error instanceof Error ? error.message : String(error)
  return new ThreadAgentError(threadFailure({ message: message.includes('THREAD_AUTH_REQUIRED') ? 'authentication required' : message.replace(/^THREAD_ACCOUNT_UNAVAILABLE:\s*/, '') }))
}

/** Puts the first turn's project brief, read beside the answer, on its prompt; the prompt's index, or -1. */
export function briefOnPrompt(events: ThreadEvent[], turnId: string, brief: string): number {
  const index = events.findIndex(event => event.type === 'message' && event.role === 'user' && event.id === turnId)
  const prompt = events[index]
  if (prompt?.type === 'message') prompt.brief = brief
  return index
}
