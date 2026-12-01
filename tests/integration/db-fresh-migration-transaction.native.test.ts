// @vitest-environment node
/**
 * OXE-505 · A brand-new database is built in transactions (migrateFreshDatabase), an existing one upgrades one migration
 * at a time (runMigrations), as before.
 *  - Equivalence: a fresh file built by openDatabase and one built by runMigrations alone hold the same schema
 *    (every sqlite_master row: tables, indexes, triggers, views), user_version and seeded rows.
 *  - Outside the transaction: every migration that changes a PRAGMA (other than user_version), runs VACUUM,
 *    ATTACH/DETACH or its own transaction statement is listed in MIGRATIONS_OUTSIDE_FRESH_TRANSACTION, and a listed one
 *    really runs outside it (001–009 before it opens, 059 between its two halves).
 *  - Failure: a fresh build that fails rolls back to the last migration committed outside the transaction and throws
 *    the error runMigrations throws; an upgrade that fails keeps every migration before the failing one, as before.
 */
import Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LATEST_DB_VERSION, MIGRATIONS_OUTSIDE_FRESH_TRANSACTION, migrateFreshDatabase, openDatabase, runMigrations } from '../../electron/main/db'
import { removeTempDir } from '../helpers/removeTempDir'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const MIGRATIONS = resolve('electron/main/db/migrations')
/** Columns a migration fills from the clock (datetime('now'), strftime('%s', 'now'), Date.now()): compared by type only. */
const CLOCK_COLUMN = /(^|_)(at|ts|time)$|created|updated/i

let directory = ''
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'oxe-fresh-tx-')) })
afterEach(() => { removeTempDir(directory) })

/** openAndMigrate's own connection settings, then the given build. */
function build(name: string, migrate: (db: Database.Database) => void): Database.Database {
  const db = new Database(join(directory, name))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

function quote(name: string): string { return `"${name.replace(/"/g, '""')}"` }

/** The whole database as comparable text: user_version, every schema row, and every table's rows. */
function dump(db: Database.Database): { version: number; schema: string[]; rows: Record<string, string[]> } {
  const schema = (db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all() as Array<Record<string, unknown>>)
    .map(row => JSON.stringify(row))
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_stat%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name)
  const rows: Record<string, string[]> = {}
  for (const table of tables) {
    rows[table] = (db.prepare(`SELECT * FROM ${quote(table)}`).all() as Array<Record<string, unknown>>)
      .map(row => JSON.stringify(Object.entries(row).map(([column, value]) => [column, CLOCK_COLUMN.test(column) && value !== null ? typeof value : Buffer.isBuffer(value) ? value.toString('hex') : value])))
      .sort()
  }
  return { version: db.pragma('user_version', { simple: true }) as number, schema, rows }
}

function userVersion(path: string): number {
  const db = new Database(path, { readonly: true })
  try { return db.pragma('user_version', { simple: true }) as number } finally { db.close() }
}

function hasTable(path: string, table: string): boolean {
  const db = new Database(path, { readonly: true })
  try { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) } finally { db.close() }
}

function errorOf(run: () => unknown): string {
  try { run() } catch (error) { return error instanceof Error ? error.message : String(error) }
  throw new Error('expected the migration to fail')
}

describe('a brand-new database', () => {
  test('built in transactions, it holds the same schema, version and seeded rows as one built migration by migration', () => {
    const viaOpen = openDatabase(join(directory, 'open.sqlite3'))
    const viaFresh = build('fresh.sqlite3', migrateFreshDatabase)
    const oneByOne = build('one-by-one.sqlite3', db => runMigrations(db))
    try {
      const expected = dump(oneByOne)
      expect(expected.version).toBe(LATEST_DB_VERSION)
      expect(expected.schema.some(row => row.includes('"type":"index"'))).toBe(true)
      expect(expected.schema.some(row => row.includes('"type":"trigger"'))).toBe(true)
      expect(Object.values(expected.rows).some(rows => rows.length > 0)).toBe(true)
      expect(dump(viaFresh)).toEqual(expected)
      expect(dump(viaOpen)).toEqual(expected)
      expect(viaFresh.pragma('foreign_keys', { simple: true })).toBe(1)
      expect(viaFresh.inTransaction).toBe(false)
    } finally {
      viaOpen.close(); viaFresh.close(); oneByOne.close()
    }
  })

  test('a failing build rolls back to the last migration committed outside the transaction and throws the same error', () => {
    // 073 creates permission_rules_next without IF NOT EXISTS: a table of that name makes it fail, after 059.
    const conflict = (db: Database.Database): void => { db.exec('CREATE TABLE permission_rules_next (id TEXT)') }
    const freshPath = join(directory, 'fresh-fails.sqlite3')
    const fresh = new Database(freshPath); conflict(fresh); fresh.close()
    const viaOpen = errorOf(() => openDatabase(freshPath))
    const oneByOne = errorOf(() => {
      const db = new Database(join(directory, 'one-by-one-fails.sqlite3'))
      try { db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON'); conflict(db); runMigrations(db) } finally { db.close() }
    })
    expect(viaOpen).toBe(oneByOne)
    expect(viaOpen).toMatch(/permission_rules_next/)
    // Not half way: everything after 059 is gone (060 creates conversation_native_history), 059 itself is kept.
    expect(userVersion(freshPath)).toBe(59)
    expect(hasTable(freshPath, 'conversation_native_history')).toBe(false)
    expect(hasTable(freshPath, 'thread_projects')).toBe(true)
    // Migration by migration, the same failure kept everything before 073.
    expect(userVersion(join(directory, 'one-by-one-fails.sqlite3'))).toBe(72)
  })
})

describe('an existing database', () => {
  test('upgrades one migration at a time, as before: a failure keeps every migration before it', () => {
    const path = join(directory, 'existing.sqlite3')
    const twin = join(directory, 'existing-twin.sqlite3')
    for (const file of [path, twin]) {
      openDatabase(file).close()
      const db = new Database(file)
      // An upgrade from 111 replays 112 (it only bumps the version: its columns are there), 113 (rebuilds), then
      // 114, whose `DROP TABLE IF EXISTS delegation_session_bindings_new` fails on a view of that name.
      db.exec('CREATE VIEW delegation_session_bindings_new AS SELECT 1 AS x')
      db.pragma('user_version = 111')
      db.close()
    }
    const viaOpen = errorOf(() => openDatabase(path))
    const direct = errorOf(() => { const db = new Database(twin); try { db.pragma('foreign_keys = ON'); runMigrations(db) } finally { db.close() } })
    expect(viaOpen).toBe(direct)
    expect(userVersion(path)).toBe(113)
    expect(userVersion(twin)).toBe(113)
  })
})

describe('migrations outside the fresh transaction', () => {
  const OUTSIDE = new Set(MIGRATIONS_OUTSIDE_FRESH_TRANSACTION)
  /** What SQLite will not do inside a transaction, or does differently there. */
  const NOT_IN_A_TRANSACTION: Array<[string, RegExp]> = [
    ['a PRAGMA other than user_version', /\bPRAGMA\s+(?!user_version\b)\w+/i],
    ['VACUUM', /\bVACUUM\b/i],
    ['ATTACH or DETACH', /\b(ATTACH|DETACH)\b/i],
    ['its own transaction statement', /^\s*(BEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?|COMMIT|END\s+TRANSACTION|ROLLBACK|SAVEPOINT|RELEASE)\b\s*;/im]
  ]

  test('every migration file that cannot run inside a transaction is listed', () => {
    const unlisted: string[] = []
    for (const file of readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql'))) {
      const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/--[^\n]*/g, '')
      const version = Number(file.slice(0, 3))
      for (const [what, pattern] of NOT_IN_A_TRANSACTION) {
        if (pattern.test(sql) && !OUTSIDE.has(version)) unlisted.push(`${file}: ${what}`)
      }
    }
    expect(unlisted, 'list it in MIGRATIONS_OUTSIDE_FRESH_TRANSACTION and run it outside the fresh transaction').toEqual([])
  })

  test('the runner changes no PRAGMA of its own, except migration 059 (listed)', () => {
    const source = readFileSync(resolve('electron/main/db/index.ts'), 'utf8')
    const start = source.indexOf('export function runMigrations(')
    const end = source.indexOf('\nfunction migrateThreadProjects(')
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const runner = source.slice(start, end)
    const pragmas = [...runner.matchAll(/pragma\(\s*'([^']+)'|PRAGMA\s+(\w+)/g)].map(match => (match[1] ?? match[2] ?? '').split(/[\s=]/)[0])
    expect(pragmas.filter(name => name !== 'user_version')).toEqual([])
    expect(OUTSIDE.has(59)).toBe(true)
    expect(source.slice(end)).toMatch(/foreign_keys = OFF/)
  })

  test('each listed migration runs where the fresh transaction is not open: 001–009 or 059', () => {
    expect([...OUTSIDE].filter(version => !(version <= 9 || version === 59))).toEqual([])
  })
})
