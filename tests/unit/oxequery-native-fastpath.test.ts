import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedConnection } from '../../electron/main/services/oxequery/oxequery-errors'
import {
  buildNativePgConnectionUrl,
  tryExportRowsNative,
  tryFormatSqlNative,
  tryRunNativePgReadQuery
} from '../../electron/main/services/oxequery/oxequery-native'
import { OxeQueryWorkerClient } from '../../electron/main/services/oxequery/worker-client'
import * as domainClients from '../../electron/main/services/terminal/oxed-domain-clients'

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
