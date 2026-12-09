import type { AppDatabase } from '../../db'
import { ThreadHistory } from '../conversation/thread-history'
import type { BackgroundJobStatus } from '../../../../shared/types/background'
import type { AgentLifecycleState } from '../../../../shared/types/agent-state'
import type { MainMessage } from '../../../../shared/messages'
import { AGENT_SOURCES, type AgentKey, type AgentSourceStatus, type AgentsOverview } from '../../../../shared/types/agents'
import type {
  ConversationThread, ThreadDelta, ThreadHistoryPage, ThreadPendingRefusal, ThreadRequest, ThreadRequestResponse, ThreadSnapshot, ThreadSyncCursor
} from '../../../../shared/types/thread'
import type { DesktopImpactLanguage } from './impact-summary'
import type { Channel, ChannelView } from '../../../../shared/types/channel'

/**
 * What the gateway may read from and do on the desktop (B9 · M4–M5), and nothing more. The gateway is given this
 * object; it never imports the services behind it, so it cannot reach MCP, executions or accounts. Every value here is
 * raw desktop data: the topics and commands filter it before anything is sent.
 */

export interface RemotePaneRow {
  id: string
  type: string
  displayName: string | null
  agentName: string | null
  shellName: string | null
  agent?: string
  agentState?: AgentLifecycleState
}
/** `color` is the stored slot (1.5.0 A8), or null when none was chosen; the mapper sends the stored or derived slot (A67). */
export interface RemoteWorkspaceRow { id: string; name: string; rootPath: string; active: boolean; panes: RemotePaneRow[]; color: number | null }
export interface RemoteJobRow { id: string; workspaceId: string; label: string; status: BackgroundJobStatus; exitCode: number | null; startedAt: number; finishedAt: number | null }
export interface RemoteDelegationRow { id: string; workspaceId: string; objective: string; state: string; error?: string; branch?: string; destinationThreadId?: string; updatedAt: number }
export interface RemotePendingRow { thread: ConversationThread; request: ThreadRequest }
export interface RemoteTerminalRead { session: string; seq: number; data: string; truncated: boolean; /** The pane's size, for the P4 screen snapshot. */ cols?: number; rows?: number }
/** Front C/D2: the Channels beta as the phone may read it; nothing here writes. */
export interface RemoteChannelsRead {
  list(workspaceId: string): Channel[]
  read(id: string, after?: number): ChannelView
  onChanged(listener: (channelId: string) => void): () => void
}
export type RemoteRespondOutcome = { ok: true; resolution: string } | { ok: false; refusal: ThreadPendingRefusal }

export interface RemoteDesktop {
  /** The registered roots (workspaces and conversation projects): paths under them are sent relative, any other as `…`. */
  roots(): string[]
  workspaces(): RemoteWorkspaceRow[]
  threads(): ConversationThread[]
  pendingRequests(): RemotePendingRow[]
  readThread(id: string): ConversationThread
  threadWindow(id: string): ThreadSnapshot
  threadSince(id: string, cursor: ThreadSyncCursor): ThreadDelta
  threadPage(id: string, before: number, limit: number): Promise<ThreadHistoryPage>
  /** A tool step's file evidence (a unified diff), or undefined when it is gone. Filtered by the topic before sending. */
  threadArtifact?(id: string, artifactId: string): string | undefined
  /** `'*'` hears every conversation. */
  onThreadChanged(id: string, listener: () => void): () => void
  send(id: string, text: string): Promise<void>
  steer(id: string, text: string): Promise<void>
  interrupt(id: string): Promise<void>
  respond(id: string, requestId: string, generation: number, response: ThreadRequestResponse): Promise<RemoteRespondOutcome>
  terminal(paneId: string, seq: number): RemoteTerminalRead | null
  terminalSnapshot?(paneId: string, maxScrollbackLines?: number): Promise<RemoteNativeScreenSnapshot | null>
  onTerminalOutput(listener: (paneId: string) => void): () => void
  writeTerminal(paneId: string, data: string): Promise<boolean>
  /** A device holds the pane's size for its own screen; `taken-back` after the person took it back on the desktop. */
  sizeTerminal(paneId: string, deviceId: string, cols: number, rows: number): 'held' | 'no-terminal' | 'taken-back'
  releaseTerminalSize(paneId: string, deviceId: string): void
  /** Every size a device held goes back to the desktop's (the device disconnected). */
  releaseTerminalSizes(deviceId: string): void
  jobs(): RemoteJobRow[]
  delegations(): RemoteDelegationRow[]
  /** S7.1: every agent, already in the seven states, with each source's status. */
  agents(): AgentsOverview
  onAgentsChanged(listener: () => void): () => void
  /** The person looked at it on the phone. False for a malformed key. */
  markAgentSeen(key: AgentKey): boolean
  /** Main's words for a C3 message, in English: the fallback beside the code the phone words itself. */
  messageText(message: MainMessage): string
  /** Current desktop language for desktop-authored impact summaries (OXE-164); defaults to English when omitted. */
  language?(): DesktopImpactLanguage
  /** Front C/D2: the channels, read-only; null while the beta is off. */
  channels?(): RemoteChannelsRead | null
}

// ---- The production adapter --------------------------------------------------------------------------------------

/** The conversation service, as far as the gateway uses it (the app's `ThreadManager` has this shape). */
export interface RemoteThreadHost {
  list(): ConversationThread[]
  readThread(id: string): ConversationThread
  readForRenderer(id: string): ThreadSnapshot
  readSinceForRenderer(id: string, cursor: ThreadSyncCursor): ThreadDelta
  historyPage(id: string, before?: number, limit?: number): Promise<ThreadHistoryPage>
  subscribe(id: string, listener: (id: string) => void): () => void
  send(id: string, text: string, attachmentIds?: string[]): Promise<void>
  steer(id: string, text: string, attachmentIds?: string[]): Promise<void>
  interrupt(id: string): Promise<void>
  respond(id: string, requestId: string, response: ThreadRequestResponse, listedGeneration?: number): Promise<unknown>
}
export interface RemoteNativeScreenSnapshot {
  ansi: string
  plain: string
  cols: number
  rows: number
  cursorX: number
  cursorY: number
}

export interface RemoteTerminalHost {
  readSince(paneId: string, seq: number): RemoteTerminalRead | null
  readNativeSnapshot?(paneId: string, maxScrollbackLines?: number): Promise<RemoteNativeScreenSnapshot | null>
  onOutput(listener: (paneId: string) => void): () => void
  hasSession(paneId: string): boolean
  write(input: { paneId: string; data: string }): Promise<void>
  sizes?: { lease?(paneId: string, holder: string, cols: number, rows: number): 'held' | 'no-terminal' | 'taken-back'; release?(paneId: string, holder?: string): boolean; releaseOf?(holder: string): void }
}
export interface RemoteAgentStateHost { list(): Array<{ paneId: string; agent: string; state: AgentLifecycleState }> }

/** The agents read model (S7.1), as far as the gateway uses it. */
export interface RemoteAgentsHost {
  overview(): AgentsOverview
  markSeen(key: unknown): boolean
  onChanged(listener: () => void): () => void
  text(message: MainMessage): string
}

export interface RemoteDesktopHosts { db: AppDatabase; threads: RemoteThreadHost; terminals: RemoteTerminalHost; agentState: RemoteAgentStateHost; agents?: RemoteAgentsHost; language?: () => DesktopImpactLanguage
  /** Front C/D2: the channels, given by the app (this folder never imports the channel service); null while the beta is off. */
  channels?: () => RemoteChannelsRead | null
}

/** Without the read model (tests, a failed start): every source unavailable, never an empty "nothing running". */
const NO_AGENTS = (): AgentsOverview => ({
  agents: [],
  sources: Object.fromEntries(AGENT_SOURCES.map(source => [source, { ok: false, reason: { code: 'agents.source.unavailable', params: { source } } }])) as Record<typeof AGENT_SOURCES[number], AgentSourceStatus>
})

const LIST_LIMIT = 200

/**
 * The refusal of an answer, from the registry's typed error (B1.1, PR #166) when it is there, else from the messages
 * the orchestrator throws today. Anything else is not a refusal and rejects.
 */
export function refusalOf(error: unknown): ThreadPendingRefusal | undefined {
  const typed = (error as { refusal?: unknown } | null)?.refusal
  if (typed === 'notPending' || typed === 'staleGeneration' || typed === 'alreadyResponding' || typed === 'unanswered') return typed
  const message = error instanceof Error ? error.message : ''
  if (/no longer pending|has no live execution/i.test(message)) return 'notPending'
  if (/older conversation generation/i.test(message)) return 'staleGeneration'
  if (/already being sent/i.test(message)) return 'alreadyResponding'
  if (/answer every question/i.test(message)) return 'unanswered'
  return undefined
}

export function createRemoteDesktop(hosts: RemoteDesktopHosts): RemoteDesktop {
  const { db, threads, terminals, agentState, agents } = hosts
  const history = new ThreadHistory(db)
  return {
    roots() {
      const rows = db.prepare('SELECT root_path AS root FROM workspaces UNION SELECT root_path FROM thread_project_contexts').all() as Array<{ root: string | null }>
      return rows.map(row => row.root).filter((root): root is string => typeof root === 'string' && root.length > 0)
    },
    workspaces() {
      const states = new Map(agentState.list().map(state => [state.paneId, state]))
      const panes = db.prepare(`SELECT p.id, p.workspace_id, p.type, p.display_name, p.agent_name, s.name AS shell_name FROM panes p
        LEFT JOIN workspaces w ON w.id = p.workspace_id LEFT JOIN shell_profiles s ON s.id = COALESCE(p.shell_profile_id, w.default_shell_profile_id)
        ORDER BY p.workspace_id, p.row_index, p.column_index`).all() as Array<{ id: string; workspace_id: string; type: string; display_name: string | null; agent_name: string | null; shell_name: string | null }>
      return (db.prepare('SELECT id, name, root_path, is_active, color FROM workspaces ORDER BY created_at, id LIMIT ?').all(LIST_LIMIT) as Array<{ id: string; name: string; root_path: string; is_active: number; color: number | null }>)
        .map(row => ({
          id: row.id, name: row.name, rootPath: row.root_path, active: row.is_active === 1, color: row.color ?? null,
          panes: panes.filter(pane => pane.workspace_id === row.id).map(pane => {
            const state = states.get(pane.id)
            return { id: pane.id, type: pane.type, displayName: pane.display_name, agentName: pane.agent_name, shellName: pane.shell_name, ...(state ? { agent: state.agent, agentState: state.state } : {}) }
          })
        }))
    },
    threads: () => threads.list(),
    channels: () => hosts.channels?.() ?? null,
    // The journal's own read of what waits for approval, the same the activity center uses.
    pendingRequests: () => history.pendingRequestRows(LIST_LIMIT),
    readThread: id => threads.readThread(id),
    threadWindow: id => threads.readForRenderer(id),
    threadSince: (id, cursor) => threads.readSinceForRenderer(id, cursor),
    threadPage: (id, before, limit) => threads.historyPage(id, before, limit),
    threadArtifact(id, artifactId) { try { return history.artifact(id, artifactId).content } catch { return undefined } },
    onThreadChanged: (id, listener) => threads.subscribe(id, () => listener()),
    send: (id, text) => threads.send(id, text),
    steer: (id, text) => threads.steer(id, text),
    interrupt: id => threads.interrupt(id),
    async respond(id, requestId, generation, response) {
      // The generation is checked here too, so an answer for an older one is refused even before B1.1 lands.
      if ((threads.readThread(id).generation ?? 1) !== generation) return { ok: false, refusal: 'staleGeneration' }
      try {
        await threads.respond(id, requestId, response, generation)
        return { ok: true, resolution: resolutionOf(response) }
      } catch (error) {
        const refusal = refusalOf(error)
        if (!refusal) throw error
        return { ok: false, refusal }
      }
    },
    terminal: (paneId, seq) => terminals.readSince(paneId, seq),
    ...(terminals.readNativeSnapshot ? { terminalSnapshot: (paneId: string, maxScrollbackLines?: number) => terminals.readNativeSnapshot!(paneId, maxScrollbackLines) } : {}),
    onTerminalOutput: listener => terminals.onOutput(listener),
    async writeTerminal(paneId, data) {
      if (!terminals.hasSession(paneId)) return false
      await terminals.write({ paneId, data })
      return true
    },
    sizeTerminal: (paneId, deviceId, cols, rows) => terminals.sizes?.lease?.(paneId, deviceId, cols, rows) ?? 'no-terminal',
    releaseTerminalSize: (paneId, deviceId) => { terminals.sizes?.release?.(paneId, deviceId) },
    releaseTerminalSizes: deviceId => { terminals.sizes?.releaseOf?.(deviceId) },
    jobs() {
      return (db.prepare('SELECT id, workspace_id, label, status, exit_code, started_at, finished_at FROM background_jobs ORDER BY started_at DESC LIMIT ?').all(LIST_LIMIT) as
        Array<{ id: string; workspace_id: string; label: string; status: BackgroundJobStatus; exit_code: number | null; started_at: number; finished_at: number | null }>)
        .map(row => ({ id: row.id, workspaceId: row.workspace_id, label: row.label, status: row.status, exitCode: row.exit_code, startedAt: row.started_at, finishedAt: row.finished_at }))
    },
    delegations() {
      return (db.prepare(`SELECT i.task_id, i.workspace_id, i.objective, i.state, i.branch, i.updated_at,
        json_extract(d.payload, '$.error') AS error, json_extract(d.payload, '$.destinationThreadId') AS thread_id
        FROM delegation_task_index i JOIN delegations d ON d.id = i.task_id ORDER BY i.updated_at DESC LIMIT ?`).all(LIST_LIMIT) as
        Array<{ task_id: string; workspace_id: string; objective: string; state: string; branch: string; updated_at: number; error: string | null; thread_id: string | null }>)
        .map(row => ({ id: row.task_id, workspaceId: row.workspace_id, objective: row.objective, state: row.state, updatedAt: row.updated_at,
          ...(row.branch ? { branch: row.branch } : {}), ...(row.error ? { error: row.error } : {}), ...(row.thread_id ? { destinationThreadId: row.thread_id } : {}) }))
    },
    agents() {
      return agents ? agents.overview() : NO_AGENTS()
    },
    onAgentsChanged(listener) {
      return agents ? agents.onChanged(listener) : () => {}
    },
    markAgentSeen(key) {
      return agents ? agents.markSeen(key) : false
    },
    messageText(message) {
      return agents ? agents.text(message) : message.code
    },
    ...(hosts.language ? { language: hosts.language } : {})
  }
}

/** What the phone is told happened, in the words of `ThreadRequestResolution`. */
export function resolutionOf(response: ThreadRequestResponse): string {
  if (response.decision === 'decline') return 'declined'
  if (response.decision === 'cancel') return 'cancelled-by-user'
  if (response.decision === 'accept') return 'approved'
  return 'answered'
}
