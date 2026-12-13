// @vitest-environment node
/**
 * Upgrade rehearsal: a database created by the PREVIOUS STABLE release's own code is
 * filled with user data and opened by the current code.
 *
 * The previous release's `electron/main/db` is read from its git tag and run as it was
 * shipped, so the starting schema is the real one rather than a hand-built imitation.
 * Run with `npm run test:electron` (native SQLite). It is skipped when the tag is not
 * available, which CI avoids by fetching full history and tags.
 *
 * To rehearse another release: `OXESPACE_UPGRADE_FROM=v0.15.0 npm run test:electron -- tests/integration/upgrade-rehearsal.native.test.ts`
 *
 * An unchanged schema must reopen in both versions without a migration backup. Always rehearse a real
 * migration from v1.3.3 as well. For changed schemas, the release's own `openDatabase` is run on the upgraded file: it must refuse
 * it without touching a byte, and the verified pre-upgrade backup must restore into a file that release opens
 * with all its data (and that the current build can upgrade again). CI sets OXESPACE_REQUIRE_UPGRADE_TAG=1 so
 * a missing tag fails the job instead of skipping it.
 */
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { LATEST_DB_VERSION, openDatabase } from '../../electron/main/db'
import { removeTempDir } from '../helpers/removeTempDir'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from(t), decryptString: (v: Buffer) => v.toString() }
}))

/** Update when a release becomes the latest stable. */
const MIGRATION_TAG = 'v1.3.3'
const tags = new Set([MIGRATION_TAG, process.env.OXESPACE_UPGRADE_FROM ?? MIGRATION_TAG])

function tagExists(tag: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
type Row = Record<string, unknown>
interface Seeded { table: string; key: Row; values: Row }

/** Compares what was written before the upgrade with what the upgraded database holds. */
export function findLostData(seeded: Seeded[], upgraded: Database.Database): string[] {
  const problems: string[] = []
  for (const { table, key, values } of seeded) {
    const exists = upgraded.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table)
    if (!exists) { problems.push(`table ${table} no longer exists`); continue }
    const columns = new Set((upgraded.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name))
    const where = Object.keys(key).map(column => `${column} = @${column}`).join(' and ')
    const row = upgraded.prepare(`select * from ${table} where ${where}`).get(key) as Row | undefined
    if (!row) { problems.push(`${table} ${JSON.stringify(key)} was deleted`); continue }
    for (const [column, expected] of Object.entries(values)) {
      if (!columns.has(column)) { problems.push(`${table}.${column} no longer exists`); continue }
      const actual = row[column]
      const same = Buffer.isBuffer(expected) ? Buffer.isBuffer(actual) && expected.equals(actual) : actual === expected
      if (!same) problems.push(`${table}.${column} changed for ${JSON.stringify(key)}`)
    }
  }
  return problems
}

describe.each([...tags])('upgrading a database created by %s', (PREVIOUS_STABLE) => {
  if (!/^v\d+\.\d+\.\d+$/.test(PREVIOUS_STABLE)) throw new Error('Expected a stable upgrade tag')
  const available = tagExists(PREVIOUS_STABLE)

  // A job that is meant to run the rehearsal must not pass by skipping it.
  test.skipIf(!(process.env.OXESPACE_REQUIRE_UPGRADE_TAG === '1'))('CI fetched ' + PREVIOUS_STABLE, () => {
    expect(available, `git tag ${PREVIOUS_STABLE} is missing; fetch with --tags and full history`).toBe(true)
  })
  if (!available) return
  const mirror = resolve('tests/.upgrade-mirror', PREVIOUS_STABLE + '-' + process.pid)
  let directory = ''
  let databasePath = ''
  let oldVersion = 0
  let previous: { openDatabase: (path: string) => Database.Database }
  let oldTableCounts: Record<string, number> = {}
  const seeded: Seeded[] = []
  const copies: string[] = []

  function insert(db: Database.Database, table: string, values: Row, key: Row): void {
    const columns = Object.keys(values)
    db.prepare(`insert into ${table} (${columns.join(', ')}) values (${columns.map(c => `@${c}`).join(', ')})`).run(values)
    seeded.push({ table, key, values })
  }

  beforeAll(async () => {
    rmSync(mirror, { recursive: true, force: true })
    mkdirSync(mirror, { recursive: true })
    const listing = execFileSync('git', ['ls-tree', '-r', '--name-only', PREVIOUS_STABLE, 'electron/main/db',
      'electron/main/services/diagnostics/incident-sink.ts', 'electron/main/test-switches.ts'], { encoding: 'utf8' })
    for (const file of listing.split(/\r?\n/).filter(Boolean)) {
      const target = join(mirror, file)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, execFileSync('git', ['show', `${PREVIOUS_STABLE}:${file}`], { maxBuffer: 16 * 1024 * 1024 }))
    }
    previous = await import(/* @vite-ignore */ pathToFileURL(join(mirror, 'electron/main/db/index.ts')).href)

    directory = mkdtempSync(join(tmpdir(), 'oxe-upgrade-'))
    databasePath = join(directory, 'oxespace.sqlite3')
    const db = previous.openDatabase(databasePath) as Database.Database
    oldVersion = db.pragma('user_version', { simple: true }) as number
    const shell = db.prepare('select id from shell_profiles limit 1').get() as { id: string }

    insert(db, 'workspaces', {
      id: 'ws-1', name: 'Payments API', root_path: 'C:\\work\\payments', layout: 'grid', default_shell_profile_id: shell.id,
      theme_id: 'dracula', ui_density: 'compact', layout_preset: 4, sort_order: 3
    }, { id: 'ws-1' })
    insert(db, 'panes', {
      id: 'pane-1', workspace_id: 'ws-1', row_index: 0, column_index: 1, shell_profile_id: shell.id, display_name: 'Build agent', agent_name: 'Claude', root_path: 'C:\\work\\payments'
    }, { id: 'pane-1' })
    insert(db, 'thread_projects', {
      id: 'proj-1', identity: 'git:payments', root_path: 'C:\\work\\payments', display_name: 'Payments', hidden: 1, created_at: 1_760_000_000_000, updated_at: 1_760_000_500_000
    }, { id: 'proj-1' })
    insert(db, 'thread_project_contexts', { project_id: 'proj-1', root_path: 'C:\\work\\payments' }, { project_id: 'proj-1', root_path: 'C:\\work\\payments' })
    insert(db, 'conversation_threads', {
      id: 'thread-1', workspace_id: 'ws-1', thread_project_id: 'proj-1',
      data_json: JSON.stringify({ id: 'thread-1', title: 'Refactor ledger', provider: 'claude', pinned: true }),
      events_json: JSON.stringify([{ type: 'message', id: 'm1', role: 'user', text: 'Refactor the ledger — with “quotes”, emoji 🚀 and \\ backslashes' }]),
      history_version: 1
    }, { id: 'thread-1' })
    insert(db, 'mcp_servers', {
      id: 'mcp-1', workspace_id: 'ws-1', name: 'github', transport: 'stdio', config_json: JSON.stringify({ command: 'npx', args: ['-y', 'server'] }),
      enabled: 1, trusted: 1, created_at: 1_760_000_000_000, updated_at: 1_760_000_000_000
    }, { id: 'mcp-1' })
    insert(db, 'tasks', {
      id: 'task-1', workspace_id: 'ws-1', title: 'Fix rounding', description: 'Cents are lost', created_at: 1_760_000_000_000, updated_at: 1_760_000_000_000
    }, { id: 'task-1' })
    insert(db, 'agent_profiles', {
      agent_profile_id: 'custom-1', name: 'My reviewer', provider: 'custom', command: 'my-reviewer', command_template: 'my-reviewer {prompt}', is_builtin: 0, created_at: 1_760_000_000_000
    }, { agent_profile_id: 'custom-1' })
    insert(db, 'secure_credentials', {
      provider: 'linear', payload: Buffer.from([0, 1, 2, 250, 251, 252]), encrypted: 1, label: 'work', created_at: 1_760_000_000_000, updated_at: 1_760_000_000_000
    }, { provider: 'linear' })

    const names = (db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%\\_fts%' escape '\\'").all() as Array<{ name: string }>).map(r => r.name)
    oldTableCounts = Object.fromEntries(names.map(name => [name, (db.prepare(`select count(*) as n from ${name}`).get() as { n: number }).n]))
    db.close()
  }, 120_000)

  afterAll(() => {
    removeTempDir(mirror)
    if (directory) removeTempDir(directory)
    for (const copy of copies) removeTempDir(copy)
  })

  test('starts from the real previous schema', () => {
    expect(oldVersion).toBeGreaterThan(0)
    if (PREVIOUS_STABLE === MIGRATION_TAG) expect(oldVersion).toBeLessThan(LATEST_DB_VERSION)
    else expect(oldVersion).toBeLessThanOrEqual(LATEST_DB_VERSION)
  })

  test('migrates to the current version, keeps every value the user wrote and passes integrity checks', () => {
    const db = openDatabase(databasePath)
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)
      expect(findLostData(seeded, db)).toEqual([])
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(db.pragma('foreign_key_check')).toEqual([])
    } finally {
      db.close()
    }
  })

  test('never loses rows from a table that had them, and never drops such a table', () => {
    const db = new Database(databasePath, { readonly: true })
    try {
      for (const [table, before] of Object.entries(oldTableCounts)) {
        if (before === 0) continue
        const exists = db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table)
        expect(exists, `table ${table} had ${before} rows and is gone`).toBeTruthy()
        const after = (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n
        expect(after, `${table} lost rows`).toBeGreaterThanOrEqual(before)
      }
    } finally {
      db.close()
    }
  })

  function backupFiles(dir: string): string[] {
    const folder = join(dir, 'db-backups')
    return existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith('.sqlite3')).sort() : []
  }

  test('backs up the original data exactly once when the schema advances', () => {
    const backups = backupFiles(directory)
    if (oldVersion === LATEST_DB_VERSION) {
      expect(backups).toEqual([])
      return
    }
    expect(backups).toHaveLength(1)
    expect(backups[0]).toContain(`oxespace-v${oldVersion}-`)
    expect(readdirSync(join(directory, 'db-backups')).filter(name => name.endsWith('.partial'))).toEqual([])
    const backup = new Database(join(directory, 'db-backups', backups[0]), { readonly: true })
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(oldVersion)
      expect(backup.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(findLostData(seeded, backup)).toEqual([])
    } finally {
      backup.close()
    }
  })

  test('reopening the upgraded database changes nothing and takes no second backup', () => {
    const db = openDatabase(databasePath)
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)
      expect(findLostData(seeded, db)).toEqual([])
    } finally {
      db.close()
    }
    expect(backupFiles(directory)).toHaveLength(oldVersion === LATEST_DB_VERSION ? 0 : 1)
  })

  /** A private copy of the upgraded install (database, WAL files and db-backups), so the way back cannot disturb the other tests. */
  function copyInstall(name: string): { dir: string; path: string; backups: () => string[] } {
    const dir = `${directory}-${name}`
    copies.push(dir)
    cpSync(directory, dir, { recursive: true })
    const backups = (): string[] => backupFiles(dir)
    return { dir, path: join(dir, 'oxespace.sqlite3'), backups }
  }

  function checkUnchangedSchema(install: ReturnType<typeof copyInstall>, reopen: (path: string) => Database.Database): void {
    const db = reopen(install.path)
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(oldVersion)
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(findLostData(seeded, db)).toEqual([])
    } finally { db.close() }
    expect(install.backups()).toEqual([])
  }

  test('the previous release reopens an unchanged schema or refuses a newer one cleanly', () => {
    const install = copyInstall('rollback-refused')
    if (oldVersion === LATEST_DB_VERSION) return checkUnchangedSchema(install, previous.openDatabase)
    const before = install.backups()
    expect(() => previous.openDatabase(install.path)).toThrow(/newer OXESpace version/)
    expect(() => previous.openDatabase(install.path), 'refusing is repeatable and leaves no lock behind').toThrow(/newer OXESpace version/)
    expect(install.backups(), 'a refusal takes no backup').toEqual(before)
    expect(readdirSync(install.dir).filter(file => file.includes('.corrupt-')), 'a refusal quarantines nothing').toEqual([])
    const db = new Database(install.path, { readonly: true })
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(findLostData(seeded, db)).toEqual([])
    } finally {
      db.close()
    }
  })

  test('the verified backup restores a file the previous release opens with all its data, and the current build upgrades it again', () => {
    const install = copyInstall('rollback-restored')
    if (oldVersion === LATEST_DB_VERSION) {
      checkUnchangedSchema(install, previous.openDatabase)
      checkUnchangedSchema(install, openDatabase)
      return
    }
    const [backup] = install.backups()
    expect(backup, 'the upgrade left the restore point the refusal message sends people to').toContain(`oxespace-v${oldVersion}-`)
    // What a person does: close the app, put the backup in place of the database (and drop its stale WAL files).
    for (const suffix of ['', '-wal', '-shm']) rmSync(install.path + suffix, { force: true })
    copyFileSync(join(install.dir, 'db-backups', backup), install.path)

    const restored = previous.openDatabase(install.path)
    try {
      expect(restored.pragma('user_version', { simple: true })).toBe(oldVersion)
      expect(findLostData(seeded, restored)).toEqual([])
      expect(restored.pragma('integrity_check', { simple: true })).toBe('ok')
    } finally {
      restored.close()
    }
    expect(install.backups(), 'opening at its own version takes no backup').toEqual([backup])

    const again = openDatabase(install.path)
    try {
      expect(again.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)
      expect(findLostData(seeded, again)).toEqual([])
      expect(again.pragma('foreign_key_check')).toEqual([])
    } finally {
      again.close()
    }
    expect(install.backups(), 'the second upgrade takes exactly one more backup').toHaveLength(2)
    expect(readFileSync(join(install.dir, 'db-backups', backup)).length).toBeGreaterThan(0)
  })

  test('the check itself notices a deleted row, a changed value and a removed column', () => {
    const copy = join(directory, 'tampered.sqlite3')
    const source = new Database(databasePath, { readonly: true })
    source.exec(`vacuum into '${copy.replace(/'/g, "''")}'`)
    source.close()
    const db = new Database(copy)
    try {
      db.prepare("delete from tasks where id = 'task-1'").run()
      db.prepare("update workspaces set name = 'Renamed' where id = 'ws-1'").run()
      db.prepare('drop table mcp_servers').run()
      const problems = findLostData(seeded, db)
      expect(problems).toContain('tasks {"id":"task-1"} was deleted')
      expect(problems).toContain('workspaces.name changed for {"id":"ws-1"}')
      expect(problems).toContain('table mcp_servers no longer exists')
    } finally {
      db.close()
      expect(existsSync(copy)).toBe(true)
    }
  })
})
