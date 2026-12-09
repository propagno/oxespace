import type {
  PtyDaemonPlanSafeQueryResult,
  PtyDaemonProfileResultSetResult
} from '../terminal/oxed-wave3-types'

type Wave3ClientsModule = typeof import('../terminal/oxed-wave3-clients')

async function loadWave3Clients(): Promise<Wave3ClientsModule | null> {
  try {
    return await import('../terminal/oxed-wave3-clients')
  } catch {
    return null
  }
}

/**
 * Plans and validates a SQL statement via the native `oxed-query` daemon RPC
 * (read-only enforcement + safe LIMIT/OFFSET rewriting). Returns `null` when
 * running in the isolated `oxequery-worker` process or when the daemon is
 * unavailable so callers can fall back to the local TypeScript SQL guard.
 */
export async function planSafeQueryWithNative(
  sql: string,
  opts?: { dialect?: string; maxRows?: number; offset?: number; readOnly?: boolean }
): Promise<PtyDaemonPlanSafeQueryResult | null> {
  const clients = await loadWave3Clients()
  if (!clients) return null
  try {
    const native = await clients.planSafeQueryNative(sql, opts)
    return native?.ok ? native : null
  } catch {
    return null
  }
}

/**
 * Profiles a query result set (column semantic types, null counts, summary stats)
 * via the native `oxed-query` daemon RPC. Returns `null` when running in the
 * isolated `oxequery-worker` process or when the daemon is unavailable.
 */
export async function profileResultSetWithNative(
  columns: string[],
  rows: unknown[][]
): Promise<PtyDaemonProfileResultSetResult | null> {
  const clients = await loadWave3Clients()
  if (!clients) return null
  try {
    const native = await clients.profileResultSetNative(columns, rows)
    return native?.ok ? native : null
  } catch {
    return null
  }
}
