import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionSearchAgent, SessionSearchHit, SessionSearchInput } from '../../../../shared/types/session-search'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty'
import type { TranscriptSource } from './index'

/**
 * Off-loop transcript discovery using the Rust PTY daemon when active,
 * returning undefined to let the index worker discover locally.
 */
export async function discoverTranscriptsNative(
  claudeProjectsRoot: string = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects'),
  codexSessionsRoot: string = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
): Promise<TranscriptSource[] | undefined> {
  const daemon = getActivePtyDaemonClient()
  if (daemon) {
    try {
      const files = await daemon.discoverNativeSessions({
        claudeRoot: claudeProjectsRoot,
        codexRoot: codexSessionsRoot
      })
      return files
        .filter((file): file is typeof file & { agent: SessionSearchAgent } => file.agent === 'claude' || file.agent === 'codex')
        .map(file => ({ agent: file.agent, path: file.path, mtimeMs: file.mtimeMs, size: file.size }))
    } catch {
      // Fall back to Node.js traversal when the daemon is unavailable.
    }
  }
  return undefined
}

/**
 * Streaming Rust transcript search used on cold start while the local FTS5 cache
 * has not finished its first indexing pass yet.
 */
export async function searchTranscriptsRustFallback(
  input: SessionSearchInput,
  claudeProjectsRoot: string = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects'),
  codexSessionsRoot: string = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
): Promise<SessionSearchHit[]> {
  const query = input.query.trim()
  if (!query) return []
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return []
  try {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
    const cwdPrefix = input.cwd ? input.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : null
    const raw = await daemon.searchTranscripts({
      query,
      claudeRoot: claudeProjectsRoot,
      codexRoot: codexSessionsRoot,
      limit: Math.min(limit * 3, 100)
    })
    const hits: SessionSearchHit[] = []
    for (const row of raw) {
      if (row.agent !== 'claude' && row.agent !== 'codex') continue
      if (input.agent && row.agent !== input.agent) continue
      const cwdNorm = row.cwd ? row.cwd.replace(/\\/g, '/').toLowerCase() : ''
      if (cwdPrefix && !(cwdNorm === cwdPrefix || cwdNorm.startsWith(cwdPrefix + '/'))) continue
      hits.push({
        agent: row.agent,
        sessionId: row.sessionId,
        title: null,
        cwd: row.cwd,
        updatedAt: row.updatedAt,
        messageCount: row.matches,
        snippet: row.snippet,
        role: 'user',
        resumeCommand: row.agent === 'claude' ? `claude --resume ${row.sessionId}` : `codex resume ${row.sessionId}`
      })
      if (hits.length >= limit) break
    }
    return hits
  } catch {
    return []
  }
}
