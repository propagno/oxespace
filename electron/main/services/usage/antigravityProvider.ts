import { EMPTY_CONTEXT_USAGE, type ContextUsageSnapshot } from '../../../../shared/types/usage'
import type { SessionMetadata, UsageProvider } from './types'

/**
 * OXE-505 · The Antigravity session reader loads on first use, not with the main entry. The synchronous listing, asked
 * before it has arrived, returns nothing and starts the load; the asynchronous one waits for it.
 */
let sessionsModule: typeof import('./antigravity-sessions') | null = null
let sessionsLoading: Promise<typeof import('./antigravity-sessions')> | null = null
function loadSessions(): Promise<typeof import('./antigravity-sessions')> {
  return sessionsLoading ??= import('./antigravity-sessions').then(m => (sessionsModule = m), error => { sessionsLoading = null; throw error })
}

/**
 * Discovers local Antigravity CLI sessions stored under `<antigravityHome>/brain/<uuid>`
 * (indexed by `conversation_summaries.db` and `history.jsonl`) scoped strictly to the
 * active workspace root path. Usage token snapshots remain `EMPTY_CONTEXT_USAGE` because
 * live context usage is reported over ACP `usage_update` frames.
 */
export class AntigravityUsageProvider implements UsageProvider {
  readonly provider = 'antigravity' as const

  constructor(private readonly antigravityHome?: string) {}

  getSnapshot(_workspaceRootPath: string, _sessionId?: string | null): ContextUsageSnapshot {
    return EMPTY_CONTEXT_USAGE
  }

  listSessions(workspaceRootPath: string): SessionMetadata[] {
    if (!sessionsModule) { void loadSessions().catch(() => undefined); return [] }
    return sessionsModule.listAntigravitySessionsSync(workspaceRootPath, this.antigravityHome)
  }

  async listSessionsAsync(workspaceRootPath: string, onPartial?: (sessions: SessionMetadata[]) => void): Promise<SessionMetadata[]> {
    return (await loadSessions()).listAntigravitySessions(workspaceRootPath, { antigravityHome: this.antigravityHome, onPartial })
  }
}
