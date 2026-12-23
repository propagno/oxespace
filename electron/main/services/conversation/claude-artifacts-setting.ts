import type { AppDatabase } from '../../db'
import type { ThreadProvider } from '../../../../shared/types/thread'

/**
 * Claude artifacts in OxeChat (Settings › Agents), off until the person turns them on.
 *
 * Claude Code keeps its artifact tools (publish to claude.ai, comments, watch) off for the SDK entrypoints, and OxeChat
 * runs Claude as `sdk-cli`, so they are missing there while an interactive `claude` in OxeCode has them.
 * `CLAUDE_CODE_ARTIFACT=1` turns them on for one process. They cost about 8–13k context tokens per request, so they
 * stay a choice. A value the person set in the environment wins. Takes effect when a conversation's Claude starts.
 */
const KEY = 'claude_artifacts'

export function readClaudeArtifacts(db: AppDatabase): boolean {
  try {
    const row = db.prepare('SELECT value FROM thread_settings WHERE key = ?').get(KEY) as { value: string } | undefined
    return row?.value === 'on'
  } catch { return false }
}

export function writeClaudeArtifacts(db: AppDatabase, enabled: unknown): boolean {
  if (typeof enabled !== 'boolean') throw new Error('Choose on or off')
  db.prepare('INSERT INTO thread_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(KEY, enabled ? 'on' : 'off', Date.now())
  return enabled
}

/** The environment that turns Claude's artifact tools on for a conversation, when the setting asks for it. */
export function claudeArtifactsEnvironment(provider: ThreadProvider, enabled: boolean, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return provider === 'claude' && enabled && source.CLAUDE_CODE_ARTIFACT === undefined ? { CLAUDE_CODE_ARTIFACT: '1' } : {}
}
