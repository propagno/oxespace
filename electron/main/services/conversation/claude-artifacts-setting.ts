import type { AppDatabase } from '../../db'
import type { ThreadProvider } from '../../../../shared/types/thread'

/** A missing preference opts in. Explicit choices and failed reads remain distinct. */
const KEY = 'claude_artifacts'

export function readClaudeArtifacts(db: AppDatabase): boolean {
  try {
    const row = db.prepare('SELECT value FROM thread_settings WHERE key = ?').get(KEY) as { value: string } | undefined
    return !row || row.value === 'on'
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
  if (provider !== 'claude') return {}
  if (!enabled) return { CLAUDE_CODE_ARTIFACT: '0' }
  return source.CLAUDE_CODE_ARTIFACT === undefined ? { CLAUDE_CODE_ARTIFACT: '1' } : {}
}
