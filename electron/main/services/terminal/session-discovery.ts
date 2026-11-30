import type { DiscoveredPaneSession, PaneSessionDiscoveryInput } from '../agent-state/pane-session-resolver'
import type { ResumableAgent } from '../agent-state/pane-sessions'

/**
 * OXE-548 · terminal:status of an agent pane with no session yet answers at once with what is known, and the look on
 * disk runs asynchronously (a worker thread in the app): at most one per pane at a time, its answer kept as the pane's
 * session, so the next status shows it. The answer is kept only if the pane still runs the run it was asked for and no
 * other pane took that session meanwhile.
 */
export interface SessionDiscoveryDeps {
  discover: (input: PaneSessionDiscoveryInput) => Promise<DiscoveredPaneSession | null>
  /** Whether `paneId` still runs the run that started at `startedAt`. */
  stillRunning: (paneId: string, startedAt: number | undefined) => boolean
  /** The session ids other panes hold, lowercase. */
  claimed: (paneId: string) => ReadonlySet<string>
  remember: (paneId: string, agent: ResumableAgent, sessionId: string) => void
}

export class PaneSessionDiscovery {
  private readonly inFlight = new Map<string, Promise<void>>()

  constructor(private readonly deps: SessionDiscoveryDeps) {}

  /** Starts a look for the pane unless one is running. Never blocks: null now, the answer lands through `remember`. */
  request(input: PaneSessionDiscoveryInput): null {
    if (this.inFlight.has(input.paneId)) return null
    const task = this.deps.discover(input).then(found => {
      if (!found || !this.deps.stillRunning(input.paneId, input.startedAt)) return
      if (this.deps.claimed(input.paneId).has(found.sessionId.toLowerCase())) return
      this.deps.remember(input.paneId, found.agent, found.sessionId)
    }, () => undefined).finally(() => { this.inFlight.delete(input.paneId) })
    this.inFlight.set(input.paneId, task)
    return null
  }

  /** Resolves when the pane's look (if any) has landed. */
  settled(paneId: string): Promise<void> { return this.inFlight.get(paneId) ?? Promise.resolve() }

  /** How many looks are running (tests, the probe). */
  get running(): number { return this.inFlight.size }
}
