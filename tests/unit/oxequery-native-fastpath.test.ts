import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SqlTables } from '../../shared/types/oxequery'
import type { ResolvedConnection } from '../../electron/main/services/oxequery/oxequery-errors'
import {
  buildNativePgConnectionUrl,
  tryExportRowsNative,
  tryFormatSqlNative,
  tryRunNativePgReadQuery,
  tryRunNativePgSchemas,
  tryRunNativePgTables
} from '../../electron/main/services/oxequery/oxequery-native'
import { OxeQueryWorkerClient } from '../../electron/main/services/oxequery/worker-client'
import * as domainClients from '../../electron/main/services/terminal/oxed-domain-clients'
import * as wave2Clients from '../../electron/main/services/terminal/oxed-wave2-clients'

function basePgConnection(overrides: Partial<ResolvedConnection> = {}): ResolvedConnection {
  return {
    id: 'conn-pg-1',
    engine: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: 'app_db',
    username: 'postgres',
    password: 's3cr@t/value',
    sslMode: 'disable',
    readOnly: false,
    ...overrides
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('buildNativePgConnectionUrl', () => {
  it('builds a safe percent-encoded postgres:// URL for direct postgres connections', () => {
    const url = buildNativePgConnectionUrl(basePgConnection())
    expect(url).toBe('postgres://postgres:s3cr%40t%2Fvalue@127.0.0.1:5432/app_db?sslmode=disable')
  })

  it('supports dialect="postgresql" and IPv6 hosts', () => {
    const url = buildNativePgConnectionUrl({
      dialect: 'postgresql',
      host: '::1',
      port: 5433,
      database: 'mydb',
      username: 'me'
    })
    expect(url).toBe('postgres://me@[::1]:5433/mydb')
  })

  it('returns null for non-postgres, SSH tunnels, custom TLS certs, or verify-* SSL modes', () => {
    expect(buildNativePgConnectionUrl(basePgConnection({ engine: 'mongodb' }))).toBeNull()
    expect(buildNativePgConnectionUrl(basePgConnection({ engine: 'sqlite' }))).toBeNull()
    expect(
      buildNativePgConnectionUrl(
        basePgConnection({ ssh: { host: 'bastion.internal', port: 22, user: 'ops' } })
      )
    ).toBeNull()
    expect(
      buildNativePgConnectionUrl(basePgConnection({ tls: { ca: '-----BEGIN CERTIFICATE-----' } }))
    ).toBeNull()
    expect(
      buildNativePgConnectionUrl(basePgConnection({ tls: { cert: '-----BEGIN CERTIFICATE-----' } }))
    ).toBeNull()
    expect(buildNativePgConnectionUrl(basePgConnection({ sslMode: 'verify-ca' }))).toBeNull()
    expect(buildNativePgConnectionUrl(basePgConnection({ sslMode: 'verify-full' }))).toBeNull()
    expect(buildNativePgConnectionUrl(basePgConnection({ host: '   ' }))).toBeNull()
  })
})

describe('tryRunNativePgReadQuery precondition gating', () => {
  it('skips native path without calling daemon for MongoDB, SSH, custom TLS, params, paged, or writes', async () => {
    const spy = vi.spyOn(domainClients, 'executePgQueryNative')

    expect(await tryRunNativePgReadQuery(basePgConnection({ engine: 'mongodb' }), 'SELECT 1')).toBeNull()
    expect(
      await tryRunNativePgReadQuery(
        basePgConnection({ ssh: { host: 'bastion', port: 22, user: 'ops' } }),
        'SELECT 1'
      )
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(
        basePgConnection({ tls: { ca: 'CA-PEM' } }),
        'SELECT 1'
      )
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(
        basePgConnection({ tls: { cert: 'CERT-PEM' } }),
        'SELECT 1'
      )
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(basePgConnection(), 'SELECT * FROM users WHERE id = $1', {
        params: ['42']
      })
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(basePgConnection(), 'SELECT * FROM users', { paged: true })
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(basePgConnection(), 'DELETE FROM users WHERE id = 1')
    ).toBeNull()
    expect(
      await tryRunNativePgReadQuery(basePgConnection(), 'SELECT 1; SELECT 2')
    ).toBeNull()

    expect(spy).not.toHaveBeenCalled()
  })

  it('gracefully falls back to null when oxed daemon is not running in unit test env', async () => {
    expect(await tryRunNativePgReadQuery(basePgConnection(), 'SELECT 1 AS n')).toBeNull()
    expect(await tryFormatSqlNative('select 1', 'postgres')).toBeNull()
    expect(await tryExportRowsNative(['id'], [[1]], 'csv')).toBeNull()
  })

  it('returns null when daemon responds with ok=false so worker can run and surface exact PG error', async () => {
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValue({
      ok: false,
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      elapsedMs: 1,
      error: 'relation does not exist'
    })

    expect(await tryRunNativePgReadQuery(basePgConnection(), 'SELECT * FROM missing_tbl')).toBeNull()
  })

  it('maps successful native pgQuery output to SqlResult and bypasses worker spawn in OxeQueryWorkerClient', async () => {
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValue({
      ok: true,
      columns: ['id', 'name'],
      rows: [[1, 'alice']],
      rowCount: 1,
      truncated: false,
      elapsedMs: 4
    })

    // A nonexistent worker path proves the 40 MB Node worker thread is never spawned on fast-path hit.
    const client = new OxeQueryWorkerClient('/nonexistent/oxequery-worker.js')
    const result = await client.call<{
      columns: Array<{ name: string; type: string }>
      rows: unknown[][]
      rowCount: number
      truncated: boolean
      durationMs: number
    }>('sql.run', basePgConnection(), { sql: 'SELECT id, name FROM users LIMIT 1', maxRows: 50 })

    expect(result).toEqual({
      columns: [
        { name: 'id', type: 'text' },
        { name: 'name', type: 'text' }
      ],
      rows: [[1, 'alice']],
      rowCount: 1,
      truncated: false,
      durationMs: 4,
      command: 'SELECT'
    })
  })
})

describe('tryRunNativePgSchemas', () => {
  it('skips native path without calling daemon for non-postgres, SSH, custom TLS, or verify-* SSL modes', async () => {
    const introspectSpy = vi.spyOn(wave2Clients, 'pgIntrospectSqlNative')
    const querySpy = vi.spyOn(domainClients, 'executePgQueryNative')

    expect(await tryRunNativePgSchemas(basePgConnection({ engine: 'mongodb' }))).toBeNull()
    expect(
      await tryRunNativePgSchemas(basePgConnection({ ssh: { host: 'bastion', port: 22, user: 'ops' } }))
    ).toBeNull()
    expect(await tryRunNativePgSchemas(basePgConnection({ tls: { ca: 'CA-PEM' } }))).toBeNull()
    expect(await tryRunNativePgSchemas(basePgConnection({ tls: { key: 'KEY-PEM' } }))).toBeNull()
    expect(await tryRunNativePgSchemas(basePgConnection({ sslMode: 'verify-ca' }))).toBeNull()
    expect(await tryRunNativePgSchemas(basePgConnection({ sslMode: 'verify-full' }))).toBeNull()

    expect(introspectSpy).not.toHaveBeenCalled()
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('returns null when daemon is inactive, introspect SQL fails, query fails, or row is malformed', async () => {
    expect(await tryRunNativePgSchemas(basePgConnection())).toBeNull()

    vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValueOnce({ ok: false, error: 'unsupported' })
    expect(await tryRunNativePgSchemas(basePgConnection())).toBeNull()

    vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValue({
      ok: true,
      sql: 'SELECT schema_name FROM information_schema.schemata'
    })
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValueOnce({
      ok: false,
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      elapsedMs: 1,
      error: 'connection refused'
    })
    expect(await tryRunNativePgSchemas(basePgConnection())).toBeNull()

    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValueOnce({
      ok: true,
      columns: ['schema_name'],
      rows: [[null]],
      rowCount: 1,
      truncated: false,
      elapsedMs: 1
    })
    expect(await tryRunNativePgSchemas(basePgConnection())).toBeNull()
  })

  it('maps schema rows to string[] and bypasses worker spawn in OxeQueryWorkerClient', async () => {
    const introspectSpy = vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValue({
      ok: true,
      sql: 'SELECT schema_name FROM information_schema.schemata ORDER BY schema_name ASC'
    })
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValue({
      ok: true,
      columns: ['schema_name'],
      rows: [['app'], ['public']],
      rowCount: 2,
      truncated: false,
      elapsedMs: 2
    })

    const client = new OxeQueryWorkerClient('/nonexistent/oxequery-worker.js')
    const schemas = await client.call<string[]>('sql.schemas', basePgConnection())

    expect(introspectSpy).toHaveBeenCalledWith('schemas')
    expect(schemas).toEqual(['app', 'public'])
  })

  it('returns empty array without worker fallback when database has no user schemas', async () => {
    vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValue({
      ok: true,
      sql: 'SELECT schema_name FROM information_schema.schemata'
    })
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValue({
      ok: true,
      columns: ['schema_name'],
      rows: [],
      rowCount: 0,
      truncated: false,
      elapsedMs: 1
    })

    const client = new OxeQueryWorkerClient('/nonexistent/oxequery-worker.js')
    expect(await client.call<string[]>('sql.schemas', basePgConnection())).toEqual([])
  })
})

describe('tryRunNativePgTables', () => {
  it('skips native path without calling daemon for invalid schema or ineligible connections', async () => {
    const introspectSpy = vi.spyOn(wave2Clients, 'pgIntrospectSqlNative')
    const querySpy = vi.spyOn(domainClients, 'executePgQueryNative')

    expect(await tryRunNativePgTables(basePgConnection(), '')).toBeNull()
    expect(await tryRunNativePgTables(basePgConnection(), '   ')).toBeNull()
    expect(await tryRunNativePgTables(basePgConnection({ engine: 'sqlite' }), 'public')).toBeNull()
    expect(
      await tryRunNativePgTables(basePgConnection({ ssh: { host: 'bastion', port: 22, user: 'ops' } }), 'public')
    ).toBeNull()
    expect(await tryRunNativePgTables(basePgConnection({ tls: { cert: 'CERT-PEM' } }), 'public')).toBeNull()
    expect(await tryRunNativePgTables(basePgConnection({ sslMode: 'verify-full' }), 'public')).toBeNull()

    expect(introspectSpy).not.toHaveBeenCalled()
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('returns null when introspect SQL fails, query fails, result is truncated, or row is malformed', async () => {
    vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValueOnce({ ok: false, error: 'bad schema' })
    expect(await tryRunNativePgTables(basePgConnection(), 'public')).toBeNull()

    vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValue({
      ok: true,
      sql: "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'public'"
    })
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValueOnce({
      ok: false,
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      elapsedMs: 1,
      error: 'permission denied'
    })
    expect(await tryRunNativePgTables(basePgConnection(), 'public')).toBeNull()

    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValueOnce({
      ok: true,
      columns: ['table_name', 'table_type'],
      rows: [['users', 'BASE TABLE']],
      rowCount: 1,
      truncated: true,
      elapsedMs: 2
    })
    expect(await tryRunNativePgTables(basePgConnection(), 'public')).toBeNull()

    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValueOnce({
      ok: true,
      columns: ['table_name', 'table_type'],
      rows: [[123, 'BASE TABLE']],
      rowCount: 1,
      truncated: false,
      elapsedMs: 1
    })
    expect(await tryRunNativePgTables(basePgConnection(), 'public')).toBeNull()
  })

  it('maps table rows to SqlTables shape and bypasses worker spawn in OxeQueryWorkerClient', async () => {
    const introspectSpy = vi.spyOn(wave2Clients, 'pgIntrospectSqlNative').mockResolvedValue({
      ok: true,
      sql: "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name ASC"
    })
    vi.spyOn(domainClients, 'executePgQueryNative').mockResolvedValue({
      ok: true,
      columns: ['table_name', 'table_type'],
      rows: [
        ['events', 'PARTITIONED TABLE'],
        ['ext_orders', 'FOREIGN'],
        ['mv_daily', 'MATERIALIZED VIEW'],
        ['users', 'BASE TABLE'],
        ['v_active_users', 'VIEW']
      ],
      rowCount: 5,
      truncated: false,
      elapsedMs: 3
    })

    const client = new OxeQueryWorkerClient('/nonexistent/oxequery-worker.js')
    const result = await client.call<SqlTables>('sql.tables', basePgConnection(), { schema: 'public' })

    expect(introspectSpy).toHaveBeenCalledWith('tables', { schema: 'public' })
    expect(result).toEqual({
      tables: [
        { schema: 'public', name: 'events', kind: 'partitioned table' },
        { schema: 'public', name: 'ext_orders', kind: 'foreign table' },
        { schema: 'public', name: 'mv_daily', kind: 'materialized view' },
        { schema: 'public', name: 'users', kind: 'table' },
        { schema: 'public', name: 'v_active_users', kind: 'view' }
      ],
      total: 5
    })
  })
})

describe('tryExportRowsNative', () => {
  it('returns native export payload when daemon succeeds and null on ok=false or thrown error', async () => {
    const exportSpy = vi.spyOn(domainClients, 'exportRowsNative')

    exportSpy.mockResolvedValueOnce({
      ok: true,
      content: 'id,name\n1,alice\n',
      rowCount: 1,
      bytes: 16
    })
    expect(await tryExportRowsNative(['id', 'name'], [[1, 'alice']], 'csv')).toEqual({
      ok: true,
      content: 'id,name\n1,alice\n',
      rowCount: 1,
      bytes: 16
    })

    exportSpy.mockResolvedValueOnce({
      ok: false,
      error: 'export failed'
    })
    expect(await tryExportRowsNative(['id'], [[1]], 'jsonl')).toBeNull()

    exportSpy.mockRejectedValueOnce(new Error('rpc closed'))
    expect(await tryExportRowsNative(['id'], [[1]], 'markdown')).toBeNull()
  })
})
