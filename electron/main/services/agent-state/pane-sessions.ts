import type { AppDatabase } from '../../db'
import type { PaneAgentSessionSource, PaneSessionAgent } from '../../../../shared/types/ipc/terminal'
import { NATIVE_SESSION_ID } from './native-session-files'

export type ResumableAgent = PaneSessionAgent
export const RESUMABLE_AGENTS = ['claude', 'codex', 'antigravity'] as const
export const isResumableAgent = (value: unknown): value is ResumableAgent =>
  value === 'claude' || value === 'codex' || value === 'antigravity'

/** Session ids are provider-generated UUIDs (Claude Code, Codex, Antigravity); anything else is never recorded nor resumed. */
const SESSION_ID = NATIVE_SESSION_ID

/** T54 · Claude Code's own permission modes, as its hooks report `permission_mode`; anything else is never stored. */
export const CLAUDE_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const
export type ClaudePermissionMode = typeof CLAUDE_PERMISSION_MODES[number]
export const isClaudePermissionMode = (value: unknown): value is ClaudePermissionMode =>
  typeof value === 'string' && (CLAUDE_PERMISSION_MODES as readonly string[]).includes(value)

/**
 * What a pane's first start in this app run finds: the session recorded for it, whether the person wants it back, and
 * the permission mode it started in (T54), if one was recorded.
 */
export type PaneResumeRecord = { agent: ResumableAgent; sessionId: string; wanted: boolean; permissionMode?: ClaudePermissionMode } | 'none'

/** The arguments that reopen a session, matching the pane's manual "restore session" action. */
export function resumeArgs(agent: ResumableAgent, sessionId: string): string[] {
  if (agent === 'codex') return ['resume', sessionId, '--no-alt-screen']
  return ['--resume', sessionId]
}

/**
 * The native session of the agent in each Code pane, as its hooks, launch args or
 * local session discovery report it, so the pane can show its ID and reopen it after
 * the app restarts (herdr's "native agent session restore"). A pane is resumed at most
 * once per app run: a later restart of the pane is the person's choice and starts fresh.
 */
/** The command that reopens a session from a terminal, for Terminal details' "Copy resume command" (ids are UUIDs). */
export function resumeCommand(agent: ResumableAgent, sessionId: string): string {
  const bin = agent === 'antigravity' ? 'agy' : agent
  return [bin, ...resumeArgs(agent, sessionId)].join(' ')
}

export type PaneSessionSource = PaneAgentSessionSource

export class PaneAgentSessions {
  private readonly resumedThisRun = new Set<string>()
  /** How each pane's session was learned in this app run; a row from an earlier run reads as `recorded`. */
  private readonly sources = new Map<string, Exclude<PaneSessionSource, 'recorded'>>()
  /** Claude sessions started in this run that may never get a transcript (see watchUnwritten). */
  private readonly unwritten = new Map<string, string>()

  constructor(private readonly db: AppDatabase, private readonly now: () => number = Date.now) {}

  /**
   * `permissionMode`: what a Claude SessionStart reported (T54). Only a SessionStart sets it; any later event of the same
   * session keeps it, so a mode changed during the session (Shift+Tab) never becomes what a resume starts in. A different
   * session starts with none until its own SessionStart.
   */
  record(paneId: string, agent: ResumableAgent, sessionId: string, source: Exclude<PaneSessionSource, 'recorded'> = 'hook', permissionMode?: ClaudePermissionMode): void {
    if (!isResumableAgent(agent) || !SESSION_ID.test(sessionId)) return
    const mode = agent === 'claude' && isClaudePermissionMode(permissionMode) ? permissionMode : null
    try {
      this.db.prepare(`INSERT INTO pane_agent_sessions (pane_id, agent, session_id, updated_at, permission_mode) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(pane_id) DO UPDATE SET agent = excluded.agent, session_id = excluded.session_id, updated_at = excluded.updated_at,
          permission_mode = CASE WHEN excluded.permission_mode IS NOT NULL THEN excluded.permission_mode
            WHEN pane_agent_sessions.session_id = excluded.session_id THEN pane_agent_sessions.permission_mode ELSE NULL END`).run(paneId, agent, sessionId, this.now(), mode)
      this.sources.set(paneId, source)
    } catch { /* a pane that is not in the database (a Thread or container shell) has nothing to resume */ }
  }

  /**
   * OXE-565 · A Claude session started in this run, to be forgotten at quit if Claude never wrote it (no message was
   * ever sent): the next start is then fresh and quiet, not "not resumed" for a conversation that never existed.
   */
  watchUnwritten(paneId: string, sessionId: string): void {
    if (SESSION_ID.test(sessionId)) this.unwritten.set(paneId, sessionId)
  }

  /** OXE-565 · At quit: forget each watched session still recorded for its pane whose transcript `onDisk` did not find. */
  forgetUnwritten(onDisk: (sessionIds: string[]) => Set<string>): void {
    const watched = [...this.unwritten].filter(([paneId, sessionId]) => this.current(paneId)?.sessionId === sessionId)
    this.unwritten.clear()
    if (!watched.length) return
    const written = onDisk(watched.map(([, sessionId]) => sessionId))
    for (const [paneId, sessionId] of watched) if (!written.has(sessionId)) this.clear(paneId)
  }

  clear(paneId: string): void {
    this.sources.delete(paneId)
    try { this.db.prepare('DELETE FROM pane_agent_sessions WHERE pane_id = ?').run(paneId) } catch { /* best effort */ }
  }

  /** The session the pane is in now and where it came from, for Terminal details; null when none is recorded. */
  current(paneId: string): { agent: ResumableAgent; sessionId: string; source: PaneSessionSource; permissionMode?: ClaudePermissionMode } | null {
    let row: { agent: string; session_id: string; permission_mode: string | null } | undefined
    try { row = this.db.prepare('SELECT agent, session_id, permission_mode FROM pane_agent_sessions WHERE pane_id = ?').get(paneId) as typeof row } catch { return null }
    if (!row || !isResumableAgent(row.agent) || !SESSION_ID.test(row.session_id)) return null
    return { agent: row.agent, sessionId: row.session_id, source: this.sources.get(paneId) ?? 'recorded', ...modeOf({ agent: row.agent, permission_mode: row.permission_mode }) }
  }

  /** Session IDs currently owned by other panes, so auto-discovery does not bind two panes to one conversation. */
  claimedSessionIds(excludePaneId?: string): Set<string> {
    const claimed = new Set<string>()
    try {
      const rows = (excludePaneId
        ? this.db.prepare('SELECT session_id FROM pane_agent_sessions WHERE pane_id != ?').all(excludePaneId)
        : this.db.prepare('SELECT session_id FROM pane_agent_sessions').all()) as Array<{ session_id: string }>
      for (const row of rows) {
        if (SESSION_ID.test(row.session_id)) claimed.add(row.session_id.toLowerCase())
      }
    } catch { /* best effort */ }
    return claimed
  }

  /**
   * Called on every start of a pane. Only the pane's first start in this app run gets an answer (null after that):
   * the session recorded for the pane, with whether the person wants agents resumed, or `none`.
   */
  take(paneId: string, wanted: boolean, again = false): PaneResumeRecord | null {
    // `again`: a restart of the pane asks again (B17); a plain later start does not.
    if (this.resumedThisRun.has(paneId) && !again) return null
    this.resumedThisRun.add(paneId)
    const row = this.db.prepare('SELECT agent, session_id, permission_mode FROM pane_agent_sessions WHERE pane_id = ?').get(paneId) as { agent: string; session_id: string; permission_mode: string | null } | undefined
    return row && isResumableAgent(row.agent) && SESSION_ID.test(row.session_id)
      ? { agent: row.agent, sessionId: row.session_id, wanted, ...modeOf({ agent: row.agent, permission_mode: row.permission_mode }) }
      : 'none'
  }
}

/** A stored mode, read back only for Claude and only if it is one of its four. */
function modeOf(row: { agent: ResumableAgent; permission_mode: string | null }): { permissionMode?: ClaudePermissionMode } {
  return row.agent === 'claude' && isClaudePermissionMode(row.permission_mode) ? { permissionMode: row.permission_mode } : {}
}
