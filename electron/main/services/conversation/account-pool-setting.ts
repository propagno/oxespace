import type { AppDatabase } from '../../db'
import type { AccountPoolStrategy } from '../../../../shared/types/thread'
import { ACCOUNT_POOL_STRATEGIES } from './provider-account-pool'

/**
 * B4: the account pool strategy, a setting of the person's (Settings › Accounts); off until they pick another. Only a
 * stored known value counts, so nothing stored, an unknown value or an unreadable table all mean off. Changed only by
 * the window's own channel: no agent or MCP tool reaches it.
 */
const KEY = 'account_pool_strategy'

export function readAccountPoolStrategy(db: AppDatabase): AccountPoolStrategy {
  try {
    const row = db.prepare('SELECT value FROM thread_settings WHERE key = ?').get(KEY) as { value: string } | undefined
    return ACCOUNT_POOL_STRATEGIES.includes(row?.value as AccountPoolStrategy) ? row!.value as AccountPoolStrategy : 'off'
  } catch { return 'off' }
}

export function writeAccountPoolStrategy(db: AppDatabase, value: unknown): AccountPoolStrategy {
  if (!ACCOUNT_POOL_STRATEGIES.includes(value as AccountPoolStrategy)) throw new Error('Choose off, fillFirst or spread')
  db.prepare('INSERT INTO thread_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(KEY, value as string, Date.now())
  return value as AccountPoolStrategy
}
