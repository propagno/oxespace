import Database from 'better-sqlite3'
import { bootstrapEmptyDatabase } from './initial-schema'
import type { Database as DatabaseHandle } from 'better-sqlite3'
import { app } from 'electron'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordIncident } from '../services/diagnostics/incident-sink'
import { testDatabasePath } from '../test-switches'

const __dirname = dirname(fileURLToPath(import.meta.url))

/** Highest migration's user_version — bump when adding a migration. Drives the
 *  pre-migration backup (only back up when an upgrade will actually run).
 *  Exported so the migrations test can catch a constant that drifts from the
 *  version the SQL actually sets. */
export const LATEST_DB_VERSION = 126
/** How many pre-migration backups to retain. */
const MAX_DB_BACKUPS = 3

export type AppDatabase = DatabaseHandle

export interface OpenedDatabase {
  db: AppDatabase
  previousVersion: number
}

/**
 * OXE-505 · Migrations that must run outside the transaction a brand-new database is built in. Each changes a
 * connection PRAGMA (SQLite ignores `PRAGMA foreign_keys` inside a transaction): 001, 003, 004 and 009 start with
 * `PRAGMA foreign_keys = ON`, and 059 (migrateThreadProjects) turns foreign keys off around its table rebuild. They run
 * exactly as they always have. tests/integration/db-fresh-migration-transaction.native.test.ts fails when a migration
 * that is not listed here changes a PRAGMA (other than user_version), runs VACUUM, ATTACH/DETACH or its own
 * transaction statements.
 */
export const MIGRATIONS_OUTSIDE_FRESH_TRANSACTION: readonly number[] = [1, 3, 4, 9, 59]

/** The two hooks a fresh build gives runMigrations: open the transaction, and commit it before a listed migration. */
export interface FreshMigrationTransaction {
  open(): void
  close(): void
}

export function resolveAppDatabasePath(): string {
  // T50: a packaged build ignores the test database path (test-switches.ts).
  return testDatabasePath(process.env, app.isPackaged) ?? join(app.getPath('userData'), 'oxespace.sqlite3')
}

/** Retry the open on TRANSIENT errors (a stale instance or antivirus briefly
 *  locking the file during an upgrade surfaces as SQLITE_IOERR/BUSY). Without
 *  this, a one-off lock permanently dropped the app into "native runtime
 *  unavailable" for the whole session. Real errors (ABI mismatch, corruption)
 *  are NOT retried — they fail fast so the user sees the actual cause. */
const OPEN_MAX_ATTEMPTS = 5
const OPEN_RETRY_BASE_MS = 150

export function openDatabase(databasePath = resolveAppDatabasePath()): AppDatabase {
  return openDatabaseWithMetadata(databasePath).db
}

export function openDatabaseWithMetadata(databasePath = resolveAppDatabasePath()): OpenedDatabase {
  mkdirSync(dirname(databasePath), { recursive: true })
  let lastErr: unknown
  for (let attempt = 1; attempt <= OPEN_MAX_ATTEMPTS; attempt++) {
    try {
      const opened = openAndMigrate(databasePath)
      // Loaded after the window is up, so the retention code stays out of the main entry.
      const dataDirectory = dirname(databasePath)
      setTimeout(() => { void import('../services/storage-retention').then(module => module.scheduleStorageRetention(dataDirectory)).catch(() => undefined) }, 0)
      return opened
    } catch (err) {
      lastErr = err
      if (!isTransientDbError(err)) break // corruption/ABI — retrying won't help
      if (/SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(dbErrLabel(err))) recordIncident('incident.database.busy', 'open')
      if (attempt < OPEN_MAX_ATTEMPTS) {
        // eslint-disable-next-line no-console
        console.warn(`[db] open attempt ${attempt}/${OPEN_MAX_ATTEMPTS} failed (${dbErrLabel(err)}); retrying…`)
        sleepSync(OPEN_RETRY_BASE_MS * attempt)
      }
    }
  }
  // WAL contains committed data. Busy/I/O errors never authorize detaching it.
  // Preserve the entire database for retry or explicit offline recovery.
  throw lastErr
}

function openAndMigrate(databasePath: string): OpenedDatabase {
  const db = new Database(databasePath)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    // Back up before an upgrade so a bad migration or corruption can't silently
    // lose every workspace. Only when an existing DB is actually behind.
    const rawVersion = db.pragma('user_version', { simple: true })
    const fromVersion = typeof rawVersion === 'number' ? rawVersion : 0
    if (fromVersion > LATEST_DB_VERSION) {
      // T87: marked, so startup shows its own screen for it (startup-failure.ts) instead of an empty app.
      throw Object.assign(new Error('This database was created by a newer OXESpace version. Open it with that version; downgrade migration is not supported.'), { newerSchema: true, fromVersion, latest: LATEST_DB_VERSION })
    }
    if (fromVersion > 0 && fromVersion < LATEST_DB_VERSION) {
      backupBeforeMigration(db, databasePath, fromVersion)
    }
    // Non-empty unversioned files require the original recovery path.
    // After bootstrapping, run any migrations newer than the generated schema.
    if (fromVersion === 0 && !bootstrapEmptyDatabase(db, readMigration)) migrateFreshDatabase(db)
    else runMigrations(db)
    return { db, previousVersion: fromVersion }
  } catch (err) {
    try { db.close() } catch { /* ignore */ }
    throw err
  }
}

function isTransientDbError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? ''
  const msg = (err as Error | null)?.message ?? ''
  return /SQLITE_IOERR|SQLITE_BUSY|SQLITE_LOCKED|SQLITE_PROTOCOL/.test(code) ||
    /disk i\/o error|database is locked/i.test(msg)
}

function dbErrLabel(err: unknown): string {
  return (err as { code?: string } | null)?.code || (err as Error | null)?.message || 'unknown'
}

/** Brief synchronous sleep (startup-only) so a transient lock can clear. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * SQLite creates a consistent snapshot including committed WAL contents.
 * Verify and flush it before promotion. An upgrade must not run without backup.
 */
function backupBeforeMigration(db: AppDatabase, databasePath: string, fromVersion: number): void {
  let temporary: string | undefined
  try {
    const dir = join(dirname(databasePath), 'db-backups')
    mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const destination = join(dir, `oxespace-v${fromVersion}-${stamp}.sqlite3`)
    temporary = destination + '.partial'
    db.prepare('VACUUM INTO ?').run(temporary)
    chmodSync(temporary, 0o600)
    const snapshot = new Database(temporary, { readonly: true, fileMustExist: true })
    try {
      if (snapshot.pragma('integrity_check', { simple: true }) !== 'ok' || snapshot.pragma('user_version', { simple: true }) !== fromVersion) {
        throw new Error('Database backup verification failed')
      }
    } finally { snapshot.close() }
    const fd = openSync(temporary, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temporary, destination)
    temporary = undefined
    const backups = readdirSync(dir).filter((f) => /^oxespace-v\d+-.*\.sqlite3$/.test(f)).sort((a, b) => a.replace(/^oxespace-v\d+-/, '').localeCompare(b.replace(/^oxespace-v\d+-/, '')))
    for (const stale of backups.slice(0, Math.max(0, backups.length - MAX_DB_BACKUPS))) {
      try { unlinkSync(join(dir, stale)) } catch { /* ignore */ }
    }
    // eslint-disable-next-line no-console
    console.log(`[db] backed up before migration v${fromVersion}→${LATEST_DB_VERSION}`)
  } catch (err) {
    if (temporary) { try { unlinkSync(temporary) } catch { /* preserve original error */ } }
    throw new Error('Database upgrade stopped: a verified backup could not be created. Free disk space/check permissions and retry; original database files were preserved.', { cause: err })
  }
}

export function openInMemoryDatabase(): AppDatabase {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}

/**
 * OXE-505 · Builds a brand-new database (user_version 0): every migration from 010 on runs inside one transaction,
 * committed before 059 and reopened after it, so the 100-odd migrations cost a handful of commits instead of one per
 * statement. The schema, user_version and seeded rows are the same as runMigrations alone gives (the native test
 * compares both). On any failure the open transaction is rolled back and the same error is thrown: the file is left
 * at the last migration committed outside it (at most 009 or 059), never half way through one.
 */
export function migrateFreshDatabase(db: AppDatabase): void {
  let open = false
  const transaction: FreshMigrationTransaction = {
    open: () => { if (!open) { db.exec('BEGIN'); open = true } },
    close: () => { if (open) { db.exec('COMMIT'); open = false } }
  }
  try {
    runMigrations(db, transaction)
    transaction.close()
  } catch (error) {
    if (open) {
      open = false
      try { db.exec('ROLLBACK') } catch { /* SQLite may have rolled back already; the migration error is the one to report */ }
    }
    throw error
  }
}

export function runMigrations(db: AppDatabase, fresh?: FreshMigrationTransaction): void {
  let currentVersion = db.pragma('user_version', { simple: true }) as number
  const startingVersion = currentVersion

  if (currentVersion < 1) {
    db.exec(readMigration('001_initial.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 2) {
    db.exec(readMigration('002_shell_profiles.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 3) {
    db.exec(readMigration('003_agents.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 4) {
    db.exec(readMigration('004_tasks.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 5) {
    db.exec(readMigration('005_agent_shell_settings.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 6) {
    db.exec(readMigration('006_workspace_editor_state.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 7) {
    db.exec(readMigration('007_workspace_customization.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 8) {
    db.exec(readMigration('008_workspace_oxe_state.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 9) {
    db.exec(readMigration('009_agent_workflows.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }
  // OXE-505: a fresh build's transaction opens here, after the last of 001–009 (MIGRATIONS_OUTSIDE_FRESH_TRANSACTION).
  fresh?.open()

  if (currentVersion < 10) {
    db.exec(readMigration('010_copilot_shell_profile.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 11) {
    db.exec(readMigration('011_pane_agent.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 12) {
    db.exec(readMigration('012_pane_display_name.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 13) {
    db.exec(readMigration('013_workspace_review_state.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 14) {
    db.exec(readMigration('014_agent_skills.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 15) {
    db.exec(readMigration('015_github_tools.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  // Only on `< 18`: migration 028 deliberately drops `model_override`, so also testing
  // for the column here made this block true on every open of a migrated database. It
  // re-added the column, set user_version to 18 and replayed migrations up to 057,
  // leaving the version at 57 and taking a backup on every other launch.
  if (currentVersion < 18) {
    if (!hasColumn(db, 'panes', 'model_override')) {
      db.exec(readMigration('018_pane_model_override.sql'))
    } else {
      db.pragma('user_version = 18')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 19 || !hasColumn(db, 'panes', 'root_path')) {
    if (!hasColumn(db, 'panes', 'root_path')) {
      db.exec(readMigration('019_pane_root_path.sql'))
    } else {
      db.pragma('user_version = 19')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 20) {
    db.exec(readMigration('020_more_providers.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 21 || !hasTable(db, 'background_jobs')) {
    db.exec(readMigration('021_background_jobs.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 22 || !hasTable(db, 'session_forks')) {
    db.exec(readMigration('022_session_forks.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 23 || !hasTable(db, 'task_dependencies')) {
    db.exec(readMigration('023_task_dependencies.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 24 || !hasTable(db, 'mcp_servers')) {
    db.exec(readMigration('024_mcp_servers.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 25) {
    db.exec(readMigration('025_drop_legacy_pane_types.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 26 || !hasColumn(db, 'mcp_servers', 'trusted')) {
    if (!hasColumn(db, 'mcp_servers', 'trusted')) {
      db.exec(readMigration('026_mcp_trust.sql'))
    } else {
      db.pragma('user_version = 26')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 27) {
    db.exec(readMigration('027_dracula_default.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 28 || hasColumn(db, 'panes', 'model_override')) {
    // SQLite's ALTER TABLE DROP COLUMN errors when the column is missing —
    // older installs may already be missing it, so we guard each drop with
    // hasColumn instead of relying on the .sql file (which only bumps the
    // user_version).
    if (hasColumn(db, 'panes', 'model_override')) {
      db.exec(`ALTER TABLE panes DROP COLUMN model_override`)
    }
    db.exec(readMigration('028_drop_pane_model_override.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 29 || hasTable(db, 'agent_workflow_runs') || hasColumn(db, 'workspaces', 'agents_panel_visible')) {
    // Tables drop with IF EXISTS (idempotent) inside the .sql file.
    // Columns are dropped here, one by one, only when present — older installs
    // hit "no such column: agents_panel_visible" otherwise.
    db.exec(readMigration('029_remove_plan_exec.sql'))
    for (const col of ['agents_panel_visible', 'agents_panel_expanded', 'agents_panel_width_percent']) {
      if (hasColumn(db, 'workspaces', col)) {
        db.exec(`ALTER TABLE workspaces DROP COLUMN ${col}`)
      }
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 30 || !hasColumn(db, 'workspaces', 'background_panel_visible')) {
    // ADD COLUMN is not idempotent either — guard so a partial upgrade can
    // re-run safely.
    if (!hasColumn(db, 'workspaces', 'background_panel_visible')) {
      db.exec(readMigration('030_workspace_background_panel.sql'))
    } else {
      db.pragma('user_version = 30')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 31) {
    db.exec(readMigration('031_powershell_shell_profile.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 32 || !hasTable(db, 'integration_groups')) {
    db.exec(readMigration('032_integration_groups.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 33 || !hasColumn(db, 'workspaces', 'worktree_panel_visible')) {
    // ADD COLUMN is not idempotent — guard so partial upgrades can re-run safely.
    if (!hasColumn(db, 'workspaces', 'worktree_panel_visible')) {
      db.exec(readMigration('033_workspace_worktree_panel.sql'))
    } else {
      db.pragma('user_version = 33')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 34 || !hasColumn(db, 'workspaces', 'sort_order')) {
    if (!hasColumn(db, 'workspaces', 'sort_order')) {
      db.exec(readMigration('034_workspace_sort_order.sql'))
    } else {
      db.pragma('user_version = 34')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 35 || !hasTable(db, 'internal_mcp_meta')) {
    db.exec(readMigration('035_internal_mcp_meta.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 36) {
    db.exec(readMigration('036_compact_background_panel.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 37) {
    db.exec(readMigration('037_change_gemini_to_antigravity.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 38) {
    db.exec(readMigration('038_force_antigravity_command_agy.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  // Guard on the table too: the embeddings table is required for the Semantic
  // search service, and a partial upgrade (version bumped but table missing)
  // would otherwise leave the service permanently broken.
  if (currentVersion < 39 || !hasTable(db, 'semantic_embeddings')) {
    db.exec(readMigration('039_semantic_embeddings.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  // 040: binary Float32 embedding storage (additive columns). Idempotent + atomic:
  // a prior PARTIAL apply (columns added but user_version not bumped — e.g. a crash
  // or disk-I/O between the ALTERs and the PRAGMA) otherwise wedges every future
  // boot with "duplicate column name: embedding_blob". Add each column only when
  // missing and bump the version in ONE transaction so it can't half-apply again.
  if (currentVersion < 40 || !hasColumn(db, 'semantic_embeddings', 'embedding_blob') || !hasColumn(db, 'semantic_embeddings', 'dim')) {
    db.transaction(() => {
      if (!hasColumn(db, 'semantic_embeddings', 'embedding_blob')) {
        db.exec('ALTER TABLE semantic_embeddings ADD COLUMN embedding_blob BLOB')
      }
      if (!hasColumn(db, 'semantic_embeddings', 'dim')) {
        db.exec('ALTER TABLE semantic_embeddings ADD COLUMN dim INTEGER')
      }
      db.pragma('user_version = 40')
    })()
    currentVersion = 40
  }

  if (currentVersion < 41) {
    db.exec(readMigration('041_grok_cli.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 42 || !hasColumn(db, 'tasks', 'acceptance_criteria')) {
    if (!hasColumn(db, 'tasks', 'acceptance_criteria')) {
      db.exec(readMigration('042_task_acceptance_criteria.sql'))
    } else {
      db.pragma('user_version = 42')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 43 || !hasTable(db, 'semantic_documents') || !hasTable(db, 'semantic_documents_fts')) {
    db.exec(readMigration('043_semantic_lexical_index.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 44 || !hasColumn(db, 'semantic_embeddings', 'chunk_metadata_json')) {
    if (!hasColumn(db, 'semantic_embeddings', 'chunk_metadata_json')) {
      db.exec(readMigration('044_semantic_chunk_metadata.sql'))
    } else {
      db.pragma('user_version = 44')
    }
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  if (currentVersion < 45 || !hasTable(db, 'secure_credentials')) {
    db.exec(readMigration('045_secure_credentials.sql'))
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }

  // 046 is platform-split: the built-in neutral shell is PowerShell on Windows
  // and bash everywhere else. Both variants land on user_version = 46 so the
  // schema stays in lockstep regardless of which host ran the upgrade.
  if (currentVersion < 46) {
    db.exec(readMigration(
      process.platform === 'win32'
        ? '046_shell_profiles_win.sql'
        : '046_shell_profiles_posix.sql'
    ))
  }
  if (currentVersion < 47) {
    db.transaction(() => db.exec(readMigration('047_project_memory.sql')))()
    currentVersion = db.pragma('user_version', { simple: true }) as number
  }
  if (currentVersion < 48) {
    db.transaction(() => db.exec(readMigration('048_delegations.sql')))()
  }
  if (currentVersion < 49) {
    db.transaction(() => db.exec(readMigration('049_documentation.sql')))()
  }
  if (currentVersion < 50) {
    db.transaction(() => db.exec(readMigration('050_coordination_identity.sql')))()
  }
  if (currentVersion < 51) {
    db.transaction(() => db.exec(readMigration('051_coordination_grants.sql')))()
  }
  if (currentVersion < 52) {
    db.transaction(() => db.exec(readMigration('052_coordination_workflow.sql')))()
  }
  if (currentVersion < 53) {
    db.transaction(() => db.exec(readMigration('053_threads.sql')))()
  }
  if (currentVersion < 54) {
    db.transaction(() => {
      const migration = readMigration('054_thread_history.sql')
      db.exec(hasColumn(db, 'conversation_threads', 'history_version') ? migration.replace('ALTER TABLE conversation_threads ADD COLUMN history_version INTEGER NOT NULL DEFAULT 0;', '') : migration)
    })()
  }
  if (currentVersion < 55) {
    db.transaction(() => db.exec(readMigration('055_thread_operations.sql')))()
  }
  if (currentVersion < 56) {
    db.transaction(() => db.exec(readMigration('056_thread_checkpoints.sql')))()
  }
  if (currentVersion < 57) {
    db.transaction(() => db.exec(readMigration('057_delegation_continuity.sql')))()
  }
  // Older self-healing migrations can temporarily lower currentVersion during
  // a re-open. The one-time visual migration must use the version at entry so
  // a later explicit theme choice is never overwritten.
  // A database an old build left at 57 with a newer schema (see the guard of migration 018 above) has
  // already had this one-time palette adoption: `conversation_threads.epoch` is added by migration 065,
  // which runs AFTER this block, so in a genuine upgrade it does not exist yet. Running the adoption
  // again would reset every workspace theme once more, on the first launch of the fixed build.
  const pastPaletteAdoption = startingVersion < 58 && hasColumn(db, 'conversation_threads', 'epoch')
  if (pastPaletteAdoption) db.pragma('user_version = 58')
  else if (startingVersion < 58) {
    db.transaction(() => db.exec(readMigration('058_workbench_default.sql')))()
  }
  if (startingVersion < 59) {
    // 059 turns foreign keys off around its rebuild, which SQLite ignores inside a transaction: it runs outside one.
    fresh?.close()
    migrateThreadProjects(db)
    fresh?.open()
  }
  if (startingVersion < 60) db.transaction(() => db.exec(readMigration('060_native_history_pages.sql')))()
  if (startingVersion < 61) db.transaction(() => db.exec(readMigration('061_persistent_teams.sql')))()
  if (startingVersion < 62) db.transaction(() => db.exec(readMigration('062_team_delivery.sql')))()
  if (startingVersion < 63) db.transaction(() => db.exec(readMigration('063_mcp_thread_handoff.sql')))()
  if (startingVersion < 64) db.transaction(() => db.exec(readMigration('064_repo_hook_trust.sql')))()
  // ADD COLUMN is not idempotent and a re-open can replay this step: add only what is missing.
  if (startingVersion < 65) db.transaction(() => {
    let migration = readMigration('065_thread_revisions.sql')
    for (const [table, column] of [['conversation_threads', 'epoch'], ['conversation_threads', 'revision'], ['conversation_events', 'rev']] as const) {
      if (hasColumn(db, table, column)) migration = migration.split('\n').filter(line => !line.startsWith(`ALTER TABLE ${table} ADD COLUMN ${column} `)).join('\n')
    }
    db.exec(migration)
  })()
  if (startingVersion < 66) db.transaction(() => db.exec(readMigration('066_oxequery_connections.sql')))()
  if (startingVersion < 67) db.transaction(() => db.exec(readMigration('067_oxequery_connectivity.sql')))()
  if (startingVersion < 68) db.transaction(() => db.exec(readMigration('068_thread_permissions.sql')))()
  if (startingVersion < 69) db.transaction(() => db.exec(readMigration('069_oxequery_library.sql')))()
  if (startingVersion < 70) db.transaction(() => db.exec(readMigration('070_oxequery_audit.sql')))()
  if (startingVersion < 71) db.transaction(() => db.exec(readMigration('071_turn_usage.sql')))()
  if (startingVersion < 72) db.transaction(() => db.exec(readMigration('072_agent_work.sql')))()
  if (startingVersion < 73) db.transaction(() => db.exec(readMigration('073_mcp_tool_rules.sql')))()
  if (startingVersion < 74) db.transaction(() => db.exec(readMigration('074_oxequery_workspace.sql')))()
  if (startingVersion < 75) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('075_oxequery_organization.sql'))))()
  if (startingVersion < 76) db.transaction(() => db.exec(readMigration('076_oxequery_preferences.sql')))()
  if (startingVersion < 77) db.transaction(() => db.exec(readMigration('077_thread_settings.sql')))()
  if (startingVersion < 78) db.transaction(() => db.exec(readMigration('078_agent_action_audit.sql')))()
  if (startingVersion < 79) db.transaction(() => db.exec(readMigration('079_pane_agent_sessions.sql')))()
  if (startingVersion < 80) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('080_turn_usage_steps.sql'))))()
  if (startingVersion < 82) db.transaction(() => db.exec(readMigration('082_memory_notes.sql')))()
  if (startingVersion < 83) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('083_mcp_guard.sql'))))()
  if (startingVersion < 85) db.transaction(() => db.exec(readMigration('085_thread_sections.sql')))()
  if (startingVersion < 87) db.transaction(() => db.exec(readMigration('087_activity_entries.sql')))()
  if (startingVersion < 88) db.transaction(() => db.exec(readMigration('088_remote_devices.sql')))()
  if (startingVersion < 89) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('089_remote_gateway_listened.sql'))))()
  if (startingVersion < 90) db.transaction(() => db.exec(readMigration('090_accepted_project_config.sql')))()
  // An ADD COLUMN cannot run twice: a database that already has it (replayed from an older user_version) only moves on.
  if (startingVersion < 91) db.transaction(() => {
    if (hasColumn(db, 'pane_agent_sessions', 'permission_mode')) db.exec('PRAGMA user_version = 91')
    else db.exec(readMigration('091_pane_session_permission_mode.sql'))
  })()
  if (startingVersion < 92) db.transaction(() => db.exec(readMigration('092_agent_seen.sql')))()
  if (startingVersion < 93) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('093_workspace_color.sql'))))()
  // Migration numbers follow merge order (TECH LEAD 09/11). 094 only adds tables (F4 places, person_action_audit).
  if (startingVersion < 94) db.transaction(() => db.exec(readMigration('094_thread_places.sql')))()
  // CR-34 (CR-F10-5): 094 is F4's thread_places; 095 keeps a pane off the phone. Numbers follow merge order.
  if (startingVersion < 95) db.transaction(() => db.exec(readMigration('095_remote_hidden_panes.sql')))()
  if (startingVersion < 96) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('096_agent_http_audit.sql'))))()
  if (startingVersion < 97) db.transaction(() => db.exec(readMigration('097_person_action_audit_actions.sql')))()
  if (startingVersion < 98) db.transaction(() => db.exec(readMigration('098_always_allow_rules.sql')))()
  if (startingVersion < 99) db.transaction(() => db.exec(readMigration('099_person_action_audit_branch.sql')))()
  if (startingVersion < 100) db.transaction(() => db.exec(readMigration('100_container_starts.sql')))()
  if (startingVersion < 101) db.transaction(() => db.exec(readMigration('101_feature_usage.sql')))()
  if (startingVersion < 102) db.transaction(() => db.exec(readMigration('102_outgoing_hosts.sql')))()
  if (startingVersion < 103) db.transaction(() => db.exec(readMigration('103_person_action_audit_android_actions.sql')))()
  if (startingVersion < 104) db.transaction(() => db.exec(readMigration('104_schedules.sql')))()
  if (startingVersion < 105) db.transaction(() => db.exec(readMigration('105_thread_history_indexes.sql')))()
  if (startingVersion < 106) db.transaction(() => db.exec(readMigration('106_person_action_audit_android_lifecycle.sql')))()
  if (startingVersion < 107) db.transaction(() => db.exec(readMigration('107_mcp_thread_handoff_trail.sql')))()
  if (startingVersion < 108) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('108_workspace_access_ceiling.sql'))))()
  if (startingVersion < 109) db.transaction(() => db.exec(readMigration('109_repo_hook_trust_sensitive.sql')))()
  if (startingVersion < 110) db.transaction(() => db.exec(readMigration('110_pane_bus.sql')))()
  if (startingVersion < 111) db.transaction(() => db.exec(readMigration('111_remote_ssh_hosts.sql')))()
  if (startingVersion < 112) db.transaction(() => {
    if (hasColumn(db, 'schedule_runs', 'review_status')) db.exec('PRAGMA user_version = 112')
    else db.exec(withoutExistingColumns(db, readMigration('112_automations_review_queue.sql')))
  })()
  if (startingVersion < 113) db.transaction(() => db.exec(readMigration('113_pane_agent_sessions_antigravity.sql')))()
  if (startingVersion < 114) db.transaction(() => db.exec(readMigration('114_delegation_session_bindings_antigravity.sql')))()
  if (startingVersion < 115) db.transaction(() => db.exec(readMigration('115_provider_accounts.sql')))()
  if (startingVersion < 116) db.transaction(() => db.exec(readMigration('116_channels.sql')))()
  if (startingVersion < 117) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('117_schedule_custom_agent.sql'))))()
  if (startingVersion < 118) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('118_channels_agents_and_access.sql'))))()
  if (startingVersion < 119) db.transaction(() => db.exec(readMigration('119_mcp_operations.sql')))()
  if (startingVersion < 120) db.transaction(() => db.exec(readMigration('120_mcp_budget.sql')))()
  if (startingVersion < 121) db.transaction(() => db.exec(readMigration('121_thread_execution.sql')))()
  if (startingVersion < 122) db.transaction(() => db.exec(readMigration('122_thread_execution_integrity.sql')))()
  if (startingVersion < 123) db.transaction(() => db.exec(withoutExistingColumns(db, readMigration('123_thread_turn_revision.sql'))))()
  if (startingVersion < 124) db.transaction(() => db.exec(readMigration('124_factory.sql')))()
  if (startingVersion < 125) db.transaction(() => db.exec(readMigration('125_factory_runtime.sql')))()
  if (startingVersion < 126) db.transaction(() => db.exec(readMigration('126_agent_runtime.sql')))()
  if (hasTable(db, 'conversation_operations')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_conversation_operations_thread_kind_created ON conversation_operations(thread_id, kind, created_at DESC)')
  }
}

/** Rebuild the parent without cascading its children or rewriting their IDs. */
function migrateThreadProjects(db: AppDatabase): void {
  if (hasColumn(db, 'conversation_threads', 'thread_project_id')) {
    if (!hasTable(db, 'thread_projects') || (db.pragma('foreign_key_check') as unknown[]).length) throw Error('Incomplete Thread project migration')
    db.pragma('user_version = 59')
    return
  }
  const legacy = db.prepare('SELECT id, workspace_id, data_json FROM conversation_threads').all() as
    { id: string; workspace_id: string; data_json: string }[]
  const projects = new Map<string, { rootPath: string; name: string; identity: string }>()
  for (const row of legacy) {
    const thread = JSON.parse(row.data_json) as { projectId?: string; rootPath?: string }
    if (!thread.projectId || !thread.rootPath) throw Error(`Cannot migrate conversation ${row.id}: missing project or directory`)
    const memory = db.prepare('SELECT identity FROM memory_projects WHERE id = ?').get(thread.projectId) as { identity: string } | undefined
    projects.set(thread.projectId, { rootPath: thread.rootPath, name: thread.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? thread.rootPath,
      identity: memory?.identity ?? thread.rootPath })
  }
  db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE thread_projects (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, root_path TEXT NOT NULL,
        display_name TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE thread_project_contexts (
        project_id TEXT NOT NULL REFERENCES thread_projects(id) ON DELETE CASCADE,
        root_path TEXT NOT NULL, PRIMARY KEY(project_id, root_path)
      );`)
      const insertProject = db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      const insertContext = db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)')
      for (const [id, project] of projects) insertProject.run(id, project.identity, project.rootPath, project.name, Date.now(), Date.now())
      for (const row of legacy) {
        const thread = JSON.parse(row.data_json) as { projectId: string; rootPath: string }
        insertContext.run(thread.projectId, thread.rootPath)
      }
      db.exec(`CREATE TABLE conversation_threads_new (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        thread_project_id TEXT NOT NULL REFERENCES thread_projects(id),
        data_json TEXT NOT NULL,
        events_json TEXT NOT NULL DEFAULT '[]',
        history_version INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO conversation_threads_new (id, workspace_id, thread_project_id, data_json, events_json, history_version)
        SELECT id, workspace_id, json_extract(data_json, '$.projectId'), data_json, events_json, history_version FROM conversation_threads;
      DROP TABLE conversation_threads;
      ALTER TABLE conversation_threads_new RENAME TO conversation_threads;
      CREATE INDEX idx_conversation_threads_workspace ON conversation_threads(workspace_id);
      CREATE INDEX idx_conversation_threads_project ON conversation_threads(thread_project_id);
      PRAGMA user_version = 59;`)
      const count = (db.prepare('SELECT count(*) AS n FROM conversation_threads').get() as { n: number }).n
      if (count !== legacy.length) throw Error('Conversation count changed during migration')
      const broken = db.pragma('foreign_key_check') as unknown[]
      if (broken.length) throw Error(`Thread migration has ${broken.length} broken foreign keys`)
    })()
  } finally { db.pragma('foreign_keys = ON') }
}

function readMigration(name: string): string {
  // SQLite stores DDL text verbatim. Keep generated and replayed definitions
  // identical across LF and CRLF checkouts.
  return readFileSync(join(__dirname, 'migrations', name), 'utf8').replace(/\r\n/g, '\n')
}

/** SQLite has no ADD COLUMN IF NOT EXISTS. A migration made only of ADD COLUMN statements must survive a replay
 *  over a schema that already has them (a database whose version number lags its schema), so statements whose
 *  column exists are dropped before the script runs. */
function withoutExistingColumns(db: AppDatabase, sql: string): string {
  return sql.split(/\r?\n/).filter(line => {
    const match = /^\s*ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)/i.exec(line)
    return !match || !hasColumn(db, match[1], match[2])
  }).join('\n')
}

// Direct introspection — no caching. (A memoized variant shipped in v0.2.6 was
// reverted: a stale/mismatched cache entry could make a guard re-run a migration
// it should have skipped. The ~1ms saved per boot isn't worth that risk.)
function hasColumn(db: AppDatabase, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string }>
  return columns.some((c) => c.name === column)
}

function hasTable(db: AppDatabase, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name: string } | undefined
  return Boolean(row)
}
