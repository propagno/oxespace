import type { SqlResult, SqlTable, SqlTables } from '../../../../shared/types/oxequery'
import type {
  PtyDaemonExportRowsResult,
  PtyDaemonSqlFormatResult
} from '../terminal/oxed-domain-types'
import type {
  PtyDaemonPlanSafeQueryResult,
  PtyDaemonProfileResultSetResult
} from '../terminal/oxed-wave3-types'
import type { ResolvedConnection } from './oxequery-errors'
import { guardSql } from './sql-guard'

type Wave2ClientsModule = typeof import('../terminal/oxed-wave2-clients')
type Wave3ClientsModule = typeof import('../terminal/oxed-wave3-clients')
type DomainClientsModule = typeof import('../terminal/oxed-domain-clients')

/** Connection shape accepted by the native Postgres fast-path (supports both `engine` and `dialect`). */
export type NativePgConnectionLike = Partial<ResolvedConnection> & {
  engine?: string
  dialect?: string
}

export interface NativePgReadQueryOptions {
  maxRows?: number
  timeoutMs?: number
  params?: readonly (string | null)[]
  paged?: boolean
}

const DEFAULT_NATIVE_MAX_ROWS = 500
const MAX_NATIVE_ROWS = 100_000
const DEFAULT_NATIVE_TIMEOUT_MS = 15_000
const MAX_INTROSPECT_SCHEMAS = 500
const MAX_INTROSPECT_TABLES = 20_000

async function loadWave2Clients(): Promise<Wave2ClientsModule | null> {
  try {
    return await import('../terminal/oxed-wave2-clients')
  } catch {
    return null
  }
}

async function loadWave3Clients(): Promise<Wave3ClientsModule | null> {
  try {
    return await import('../terminal/oxed-wave3-clients')
  } catch {
    return null
  }
}

async function loadDomainClients(): Promise<DomainClientsModule | null> {
  try {
    return await import('../terminal/oxed-domain-clients')
  } catch {
    return null
  }
}

function clampNativeRows(value: number | undefined): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : DEFAULT_NATIVE_MAX_ROWS
  return Math.max(1, Math.min(n || DEFAULT_NATIVE_MAX_ROWS, MAX_NATIVE_ROWS))
}

function resolveNativeTimeoutMs(
  connection: NativePgConnectionLike | null | undefined,
  overrideMs?: number
): number {
  if (typeof overrideMs === 'number' && overrideMs > 0) return overrideMs
  if (typeof connection?.statementTimeoutMs === 'number' && connection.statementTimeoutMs > 0) {
    return connection.statementTimeoutMs
  }
  return DEFAULT_NATIVE_TIMEOUT_MS
}

function mapPgTableKind(raw: unknown): SqlTable['kind'] {
  const normalized = String(raw ?? '').trim().toLowerCase()
  switch (normalized) {
    case 'view':
    case 'v':
      return 'view'
    case 'materialized view':
    case 'm':
      return 'materialized view'
    case 'foreign':
    case 'foreign table':
    case 'f':
      return 'foreign table'
    case 'partitioned table':
    case 'p':
      return 'partitioned table'
    default:
      return 'table'
  }
}

/**
 * Builds a safe `postgres://` URL for direct connections eligible for the native
 * `oxed` fast-path. Returns `null` if any precondition is not satisfied (non-Postgres
 * engine/dialect, SSH tunnel, custom TLS certificates, strict verify-* SSL modes, or
 * missing host).
 */
export function buildNativePgConnectionUrl(connection: NativePgConnectionLike | null | undefined): string | null {
  if (!connection || typeof connection !== 'object') return null
  const dialect = (connection.engine ?? connection.dialect ?? '').toLowerCase()
  if (dialect !== 'postgres' && dialect !== 'postgresql') return null
  if (connection.ssh) return null
  if (connection.tls?.ca || connection.tls?.cert || connection.tls?.key) return null
  if (connection.sslMode === 'verify-ca' || connection.sslMode === 'verify-full') return null

  const rawHost = connection.host?.trim()
  if (!rawHost) return null
  const host = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost
  const port =
    typeof connection.port === 'number' && Number.isInteger(connection.port) && connection.port > 0 && connection.port <= 65535
      ? connection.port
      : 5432

  const username = connection.username ?? ''
  const password = connection.password ?? ''
  const auth = username
    ? password
      ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`
      : `${encodeURIComponent(username)}@`
    : ''
  const database = connection.database ? `/${encodeURIComponent(connection.database)}` : ''
  const sslQuery = connection.sslMode ? `?sslmode=${encodeURIComponent(connection.sslMode)}` : ''
  return `postgres://${auth}${host}:${port}${database}${sslQuery}`
}

/**
 * Zero-worker native Postgres read-only fast-path via the `oxed` Rust daemon (`pgQuery`).
 *
 * Returns `null` whenever any precondition is not met (non-Postgres dialect, SSH tunnel,
 * custom TLS CA/cert, parameterized `$1` args, paged cursor, non-read-only or multi-statement
 * SQL), when the daemon is inactive, or when `executePgQueryNative` returns `null` / `!ok` —
 * guaranteeing 100% zero-regression fallback to the Node worker.
 */
export async function tryRunNativePgReadQuery(
  connection: NativePgConnectionLike | null | undefined,
  sql: string,
  opts?: NativePgReadQueryOptions
): Promise<SqlResult | null> {
  if (typeof sql !== 'string' || !sql.trim()) return null
  if (opts?.paged) return null
  if (opts?.params && opts.params.length > 0) return null

  const url = buildNativePgConnectionUrl(connection)
  if (!url) return null

  const verdict = guardSql(sql)
  if (verdict.kind !== 'read' || verdict.statements !== 1) return null

  const clients = await loadDomainClients()
  if (!clients) return null

  const maxRows = clampNativeRows(opts?.maxRows ?? connection?.maxRows)
  const timeoutMs = resolveNativeTimeoutMs(connection, opts?.timeoutMs)

  try {
    const native = await clients.executePgQueryNative(url, sql, maxRows, timeoutMs)
    if (!native || !native.ok) return null
    return {
      columns: native.columns.map(name => ({ name, type: 'text' })),
      rows: native.rows,
      rowCount: native.rowCount,
      truncated: native.truncated,
      ...(native.truncated ? { limitedBy: 'rows' as const } : {}),
      durationMs: native.elapsedMs,
      command: 'SELECT'
    }
  } catch {
    return null
  }
}

/**
 * Zero-worker native Postgres schema listing via `oxed` (`pgIntrospectSql` + `pgQuery`).
 *
 * Gates on the same plain-Postgres preconditions as `tryRunNativePgReadQuery` and returns
 * `null` on any precondition miss, daemon error, or malformed row so callers fall back
 * transparently to the Node worker.
 */
export async function tryRunNativePgSchemas(
  connection: NativePgConnectionLike | null | undefined
): Promise<string[] | null> {
  const url = buildNativePgConnectionUrl(connection)
  if (!url) return null

  const [wave2, domain] = await Promise.all([loadWave2Clients(), loadDomainClients()])
  if (!wave2 || !domain) return null

  try {
    const introspect = await wave2.pgIntrospectSqlNative('schemas')
    if (!introspect?.ok || typeof introspect.sql !== 'string' || !introspect.sql.trim()) return null

    const native = await domain.executePgQueryNative(
      url,
      introspect.sql,
      MAX_INTROSPECT_SCHEMAS,
      resolveNativeTimeoutMs(connection)
    )
    if (!native || !native.ok || !Array.isArray(native.rows)) return null

    const schemas: string[] = []
    for (const row of native.rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) return null
      schemas.push(row[0])
    }
    return schemas
  } catch {
    return null
  }
}

/**
 * Zero-worker native Postgres table listing via `oxed` (`pgIntrospectSql` + `pgQuery`).
 *
 * Returns the exact `SqlTables` shape expected by `sql.tables`, or `null` on any
 * precondition miss, truncation, daemon error, or malformed row for seamless worker fallback.
 */
export async function tryRunNativePgTables(
  connection: NativePgConnectionLike | null | undefined,
  schema: string
): Promise<SqlTables | null> {
  if (typeof schema !== 'string' || !schema.trim()) return null

  const url = buildNativePgConnectionUrl(connection)
  if (!url) return null

  const [wave2, domain] = await Promise.all([loadWave2Clients(), loadDomainClients()])
  if (!wave2 || !domain) return null

  try {
    const introspect = await wave2.pgIntrospectSqlNative('tables', { schema })
    if (!introspect?.ok || typeof introspect.sql !== 'string' || !introspect.sql.trim()) return null

    const native = await domain.executePgQueryNative(
      url,
      introspect.sql,
      MAX_INTROSPECT_TABLES,
      resolveNativeTimeoutMs(connection)
    )
    if (!native || !native.ok || !Array.isArray(native.rows) || native.truncated) return null

    const tables: SqlTable[] = []
    for (const row of native.rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) return null
      const entry: SqlTable = {
        schema,
        name: row[0],
        kind: mapPgTableKind(row[1])
      }
      if (row.length >= 3 && row[2] !== null && row[2] !== undefined) {
        const approx = Number(row[2])
        if (Number.isFinite(approx) && approx >= 0) entry.approxRows = approx
      }
      tables.push(entry)
    }
    return { tables, total: tables.length }
  } catch {
    return null
  }
}

/**
 * Formats SQL via the native `oxed` daemon RPC (`formatSql`). Returns `null` when
 * running in the isolated `oxequery-worker` process, when the daemon is unavailable,
 * or when formatting fails.
 */
export async function tryFormatSqlNative(
  sql: string,
  dialect?: string
): Promise<PtyDaemonSqlFormatResult | null> {
  if (typeof sql !== 'string' || !sql.trim()) return null
  const clients = await loadDomainClients()
  if (!clients) return null
  try {
    const native = await clients.formatSqlNative(sql, dialect)
    return native?.ok ? native : null
  } catch {
    return null
  }
}

/**
 * Serializes tabular query rows to CSV, JSONL, or Markdown via the native `oxed`
 * daemon RPC (`exportRows`). Returns `null` when unavailable or on error.
 */
export async function tryExportRowsNative(
  columns: string[],
  rows: unknown[][],
  format: 'csv' | 'jsonl' | 'markdown'
): Promise<PtyDaemonExportRowsResult | null> {
  const clients = await loadDomainClients()
  if (!clients) return null
  try {
    const native = await clients.exportRowsNative(columns, rows, format)
    return native?.ok ? native : null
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
