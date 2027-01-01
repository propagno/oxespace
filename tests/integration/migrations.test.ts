import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { LATEST_DB_VERSION, openInMemoryDatabase, runMigrations } from '../../electron/main/db/index'

// Literal on purpose: it verifies the migration SQL itself sets this version,
// independently of the runner's constant. Bump both when adding a migration.
const EXPECTED_SCHEMA_VERSION = 126

// Migration 046 is platform-split: Windows keeps PowerShell as the neutral
// built-in shell, every other host is repointed to bash. The assertions below
// follow the host so the suite is meaningful on both.
const IS_WINDOWS = process.platform === 'win32'
const NEUTRAL_SHELL_ID = IS_WINDOWS ? 'builtin-powershell' : 'builtin-bash'

/**
 * The POSIX half of migration 046 only runs when the host is not Windows, which
 * would leave it unverified on the Windows dev machines and in the Windows CI
 * leg. Applying the SQL directly exercises it on every host.
 */
describe('migration 046 (POSIX variant)', () => {
  const posixSql = readFileSync(
    join(__dirname, '../../electron/main/db/migrations/046_shell_profiles_posix.sql'),
    'utf8'
  )

  /**
   * A freshly migrated database has no workspaces or panes, so asserting that
   * nothing points at builtin-powershell would pass vacuously. Seed a real
   * workspace with two panes on the Windows baseline first — that is the state
   * an actual user carries across to Linux, and the only one where the repoint
   * has anything to do.
   */
  function migratedToPosix(): ReturnType<typeof openInMemoryDatabase> {
    const db = openInMemoryDatabase()
    db.exec(`
      UPDATE shell_profiles
      SET executable = 'powershell.exe', args_json = '["-NoLogo"]'
      WHERE id = 'builtin-copilot'
    `)
    db.prepare(`
      INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id)
      VALUES ('ws-1', 'Repo', '/tmp/repo', '1x2', 'builtin-powershell')
    `).run()
    const insertPane = db.prepare(`
      INSERT INTO panes (id, workspace_id, row_index, column_index, shell_profile_id)
      VALUES (?, 'ws-1', 0, ?, ?)
    `)
    insertPane.run('pane-shell', 0, 'builtin-powershell')
    // An agent pane must survive untouched — 046 may only move the neutral shell.
    insertPane.run('pane-agent', 1, 'builtin-claude')

    db.exec(posixSql)
    return db
  }

  test('seeds bash and repoints every PowerShell reference', () => {
    const db = migratedToPosix()
    try {
      expect(db.prepare('SELECT * FROM shell_profiles WHERE id = ?').get('builtin-bash')).toEqual(
        expect.objectContaining({ name: 'Bash', executable: '/bin/bash', args_json: '["-l"]' })
      )
      expect(db.prepare('SELECT * FROM shell_profiles WHERE id = ?').get('builtin-copilot')).toEqual(
        expect.objectContaining({ executable: '/bin/bash', args_json: '[]' })
      )
      // Nothing may still point at a shell that cannot spawn on this host.
      expect(db.prepare("SELECT COUNT(*) AS n FROM panes WHERE shell_profile_id = 'builtin-powershell'").get())
        .toEqual({ n: 0 })
      expect(db.prepare("SELECT COUNT(*) AS n FROM workspaces WHERE default_shell_profile_id = 'builtin-powershell'").get())
        .toEqual({ n: 0 })
      // …and the neutral pane must have actually moved, not merely stopped
      // matching because the fixture was empty.
      expect(db.prepare("SELECT shell_profile_id AS id FROM panes WHERE id = 'pane-shell'").get())
        .toEqual({ id: 'builtin-bash' })
      expect(db.prepare("SELECT default_shell_profile_id AS id FROM workspaces WHERE id = 'ws-1'").get())
        .toEqual({ id: 'builtin-bash' })
      // Agent panes are not the neutral shell and must be left alone.
      expect(db.prepare("SELECT shell_profile_id AS id FROM panes WHERE id = 'pane-agent'").get())
        .toEqual({ id: 'builtin-claude' })
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(db.pragma('user_version', { simple: true })).toBe(46)
    } finally {
      db.close()
    }
  })

  test('keeps the builtin-powershell row so foreign keys stay valid', () => {
    // Deleting it would make a database moved back to Windows unrepairable.
    const db = migratedToPosix()
    try {
      expect(db.prepare('SELECT id FROM shell_profiles WHERE id = ?').get('builtin-powershell'))
        .toEqual({ id: 'builtin-powershell' })
    } finally {
      db.close()
    }
  })

  test('a Linux-migrated database is repairable after moving back to Windows', () => {
    // The accepted trade-off of doing this as a migration rather than a runtime
    // reconcile: 046 has already applied, so reopening on Windows leaves panes
    // on builtin-bash. docs/DEVELOPMENT_GUIDE.md publishes a two-statement
    // repair — this proves those exact statements restore a working state, and
    // that the kept builtin-powershell row is what makes it possible.
    const db = migratedToPosix()
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM panes WHERE shell_profile_id = 'builtin-bash'").get())
        .not.toEqual({ n: 0 })

      db.exec("UPDATE panes SET shell_profile_id = 'builtin-powershell' WHERE shell_profile_id = 'builtin-bash'")
      db.exec("UPDATE workspaces SET default_shell_profile_id = 'builtin-powershell' WHERE default_shell_profile_id = 'builtin-bash'")

      expect(db.prepare("SELECT COUNT(*) AS n FROM panes WHERE shell_profile_id = 'builtin-bash'").get())
        .toEqual({ n: 0 })
      expect(db.prepare("SELECT COUNT(*) AS n FROM workspaces WHERE default_shell_profile_id = 'builtin-bash'").get())
        .toEqual({ n: 0 })
      // Foreign keys must still hold, and the version must not regress — a
      // second Windows boot has to be a no-op, not a re-migration.
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(db.pragma('user_version', { simple: true })).toBe(46)
      runMigrations(db)
      expect(db.pragma('user_version', { simple: true })).toBe(EXPECTED_SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  test('is idempotent — re-applying changes nothing', () => {
    const db = migratedToPosix()
    try {
      const before = db.prepare('SELECT * FROM shell_profiles ORDER BY id').all()
      db.exec(posixSql)
      expect(db.prepare('SELECT * FROM shell_profiles ORDER BY id').all()).toEqual(before)
      expect(db.pragma('user_version', { simple: true })).toBe(46)
    } finally {
      db.close()
    }
  })
})

describe('migrations', () => {
  test('detaches existing conversations and children from Code workspace deletion', () => {
    const db = openInMemoryDatabase()
    try {
      db.pragma('foreign_keys = OFF')
      db.exec(`DROP TABLE conversation_threads; DROP TABLE thread_project_contexts; DROP TABLE thread_projects;
        CREATE TABLE conversation_threads (
          id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          data_json TEXT NOT NULL, events_json TEXT NOT NULL DEFAULT '[]', history_version INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_conversation_threads_workspace ON conversation_threads(workspace_id);
        PRAGMA user_version = 58;`)
      db.pragma('foreign_keys = ON')
      db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('code', 'Repo', '/repo', '1x1', 'builtin-claude')").run()
      const thread = { id: 'conversation', workspaceId: 'code', projectId: 'memory-project', rootPath: '/repo', provider: 'codex', nativeSessionId: 'native-session' }
      db.prepare('INSERT INTO conversation_threads (id, workspace_id, data_json, events_json) VALUES (?, ?, ?, ?)').run(thread.id, 'code', JSON.stringify(thread), '[]')
      db.prepare('INSERT INTO conversation_events (thread_id, seq, data_json) VALUES (?, ?, ?)').run(thread.id, 1, '{"type":"message","role":"user","text":"hello"}')
      db.prepare('INSERT INTO conversation_operations (id, thread_id, generation, kind, state, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 1, 1)').run('operation', thread.id, 'turn', 'completed')
      db.prepare('INSERT INTO conversation_checkpoints (id, thread_id, root_path, state, created_at) VALUES (?, ?, ?, ?, 1)').run('checkpoint', thread.id, '/repo', 'ready')
      runMigrations(db)
      expect(db.pragma('foreign_key_check')).toEqual([])
      expect(db.prepare('SELECT thread_project_id FROM conversation_threads WHERE id = ?').get(thread.id)).toEqual({ thread_project_id: 'memory-project' })
      db.prepare("DELETE FROM workspaces WHERE id = 'code'").run()
      expect(db.prepare('SELECT id FROM conversation_threads').all()).toEqual([{ id: thread.id }])
      expect(db.prepare('SELECT thread_id, seq FROM conversation_events').all()).toEqual([{ thread_id: thread.id, seq: 1 }])
      expect(db.prepare('SELECT id FROM conversation_operations').all()).toEqual([{ id: 'operation' }])
      expect(db.prepare('SELECT id FROM conversation_checkpoints').all()).toEqual([{ id: 'checkpoint' }])
      expect(db.pragma('foreign_key_check')).toEqual([])
    } finally { db.close() }
  })

  test('adopts Workbench once for existing workspaces and preserves later choices', () => {
    const db = openInMemoryDatabase()
    try {
      db.prepare("INSERT INTO workspaces (id, name, root_path, layout, theme_id, default_shell_profile_id) VALUES ('legacy', 'Legacy', '/tmp/legacy', '1x1', 'dracula', 'builtin-powershell')").run()
      // A real version-57 database predates migration 065. Rewinding the number alone would leave a
      // current schema behind, which the runner treats as already past the adoption (an old build left
      // exactly that state), so the 065 column is removed to match what a genuine file looks like.
      db.exec('DROP INDEX IF EXISTS conversation_events_rev')
      db.exec('ALTER TABLE conversation_threads DROP COLUMN epoch')
      db.pragma('user_version = 57')
      runMigrations(db)
      expect(db.prepare("SELECT theme_id FROM workspaces WHERE id = 'legacy'").get()).toEqual({ theme_id: 'midnight' })
      db.prepare("UPDATE workspaces SET theme_id = 'nord' WHERE id = 'legacy'").run()
      expect(db.pragma('user_version', { simple: true })).toBe(EXPECTED_SCHEMA_VERSION)
      expect(db.prepare("SELECT theme_id FROM workspaces WHERE id = 'legacy'").get()).toEqual({ theme_id: 'nord' })
      runMigrations(db)
      expect(db.prepare("SELECT theme_id FROM workspaces WHERE id = 'legacy'").get()).toEqual({ theme_id: 'nord' })
    } finally { db.close() }
  })

  test('migration 057 indexes legacy delegation payloads without losing their checkout', () => {
    const db = openInMemoryDatabase()
    try {
      db.exec(`
        DROP TRIGGER delegation_index_after_insert;
        DROP TRIGGER delegation_index_after_update;
        DROP TRIGGER delegation_index_after_delete;
        DROP TABLE delegation_operation_journal;
        DROP TABLE delegation_handoff_revisions;
        DROP TABLE delegation_session_bindings;
        DROP TABLE delegation_checkouts;
        DROP TABLE delegation_task_index;
        PRAGMA user_version = 56;
      `)
      const payload = { id: 'legacy-task', key: 'legacy-key', originExecutionId: 'origin', workspaceId: 'workspace', project: 'project',
        state: 'interrupted', branch: 'oxe/legacy-12345678', objective: 'Legacy task', path: '/repo-worktrees/legacy', baseSha: 'abc', createdAt: 10, updatedAt: 20 }
      db.prepare('INSERT INTO delegations(id, origin_execution, request_key, workspace_id, payload) VALUES(?, ?, ?, ?, ?)')
        .run(payload.id, payload.originExecutionId, payload.key, payload.workspaceId, JSON.stringify(payload))
      runMigrations(db)
      expect(db.pragma('user_version', { simple: true })).toBe(EXPECTED_SCHEMA_VERSION)
      expect(db.prepare('SELECT project, state, branch FROM delegation_task_index WHERE task_id = ?').get(payload.id))
        .toEqual({ project: 'project', state: 'interrupted', branch: 'oxe/legacy-12345678' })
      const checkout = db.prepare('SELECT strategy, resolved_json AS resolved FROM delegation_checkouts WHERE task_id = ?').get(payload.id) as { strategy: string; resolved: string }
      expect(checkout.strategy).toBe('generated')
      expect(JSON.parse(checkout.resolved)).toMatchObject({ branch: payload.branch, path: payload.path, baseSha: payload.baseSha })
    } finally { db.close() }
  })

  test('migration 040 self-heals a partial apply (columns exist but user_version < 40)', () => {
    // Reproduces the v0.2.6/0.2.7 upgrade-crash state: 040 added embedding_blob/dim
    // but a crash/disk-I/O kept user_version at 39. The old non-idempotent 040 then
    // threw "duplicate column name: embedding_blob" on EVERY boot, bricking the app.
    const db = openInMemoryDatabase() // fully migrated, columns present
    db.pragma('user_version = 39') // simulate the partial-apply state
    expect(db.pragma('user_version', { simple: true })).toBe(39)

    // The fixed 040 must NOT throw (idempotent) and must finish the version bump.
    expect(() => runMigrations(db)).not.toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(EXPECTED_SCHEMA_VERSION)
    const cols = (db.prepare("PRAGMA table_info('semantic_embeddings')").all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toEqual(expect.arrayContaining(['embedding_blob', 'dim']))
    db.close()
  })

  test('095 keeps a pane off the phone per pane, and forgets it with the pane', () => {
    const db = openInMemoryDatabase()
    try {
      db.pragma('foreign_keys = ON')
      db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws-h', 'Repo', '/tmp/repo', '1x1', 'builtin-powershell')").run()
      db.prepare("INSERT INTO panes (id, workspace_id, row_index, column_index, shell_profile_id) VALUES ('pane-h', 'ws-h', 0, 0, 'builtin-powershell')").run()
      const columns = (db.prepare("PRAGMA table_info('remote_hidden_panes')").all() as Array<{ name: string; pk: number }>)
      expect(columns.map(column => column.name)).toEqual(['pane_id', 'hidden_at'])
      db.prepare("INSERT INTO remote_hidden_panes (pane_id, hidden_at) VALUES ('pane-h', 1)").run()
      expect(() => db.prepare("INSERT INTO remote_hidden_panes (pane_id, hidden_at) VALUES ('pane-none', 1)").run()).toThrow()
      db.prepare("DELETE FROM panes WHERE id = 'pane-h'").run()
      expect(db.prepare('SELECT count(*) AS n FROM remote_hidden_panes').get()).toEqual({ n: 0 })
    } finally { db.close() }
  })

  test('the runner constant matches the version the migration SQL sets', () => {
    // A mismatch silently disables the pre-migration backup for the new version.
    expect(LATEST_DB_VERSION).toBe(EXPECTED_SCHEMA_VERSION)
  })

  test('runs migrations and seeds built-in shell profiles', () => {
    const db = openInMemoryDatabase()

    expect(db.pragma('user_version', { simple: true })).toBe(EXPECTED_SCHEMA_VERSION)

    for (const table of ['factory_runs', 'factory_plans', 'factory_events', 'factory_attempts', 'factory_evidence', 'factory_delivery', 'factory_templates']) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)).toEqual({ name: table })
    }

    // 045: encrypted third-party credentials (Linear).
    const credentialColumns = db.prepare("PRAGMA table_info('secure_credentials')").all() as Array<{ name: string }>
    expect(credentialColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['provider', 'payload', 'encrypted', 'label'])
    )

    // 040: binary Float32 embedding storage columns.
    const semanticColumns = db.prepare("PRAGMA table_info('semantic_embeddings')").all() as Array<{ name: string }>
    expect(semanticColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['embedding_json', 'embedding_blob', 'dim', 'chunk_metadata_json'])
    )

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>

    expect(tables.map((table) => table.name)).toEqual(
      expect.arrayContaining([
        'workspaces',
        'panes',
        'shell_profiles',
        'agent_profiles',
        'agent_readiness_cache',
        'tasks',
        'task_executions',
        'background_jobs',
        'session_forks',
        'task_dependencies',
        'mcp_servers',
        'integration_groups',
        'integration_group_members',
        'integration_group_sessions',
        'integration_handoffs',
        'semantic_documents',
        'semantic_documents_fts',
        'conversation_event_envelopes',
        'provider_accounts',
        'conversation_operations',
        'conversation_checkpoints',
        'conversation_checkpoint_files',
        'delegation_task_index',
        'delegation_checkouts',
        'delegation_session_bindings',
        'delegation_handoff_revisions',
        'delegation_operation_journal',
        'activity_entries',
        'activity_state',
        'accepted_project_config'
      ])
    )

    db.prepare('INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES (?, ?, ?, ?, ?)')
      .run('semantic-test', 'Semantic test', '/tmp/semantic-test', '1x1', 'builtin-powershell')
    db.prepare('INSERT INTO semantic_documents (workspace_id, file_path, content, updated_at) VALUES (?, ?, ?, ?)')
      .run('semantic-test', 'src/search.ts', 'semantic search enabled', Date.now())
    expect(db.prepare('SELECT file_path FROM semantic_documents_fts WHERE semantic_documents_fts MATCH ? AND workspace_id = ?')
      .get('semantic*', 'semantic-test')).toEqual({ file_path: 'src/search.ts' })

    const workspaceColumns = db.prepare("PRAGMA table_info('workspaces')").all() as Array<{ name: string }>
    expect(workspaceColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'editor_visible',
        'editor_expanded',
        'editor_width_percent',
        'theme_id',
        'ui_density',
        'layout_preset',
        'github_panel_visible',
        'github_panel_expanded',
        'github_panel_width_percent',
        'background_panel_visible',
        'background_panel_expanded',
        'background_panel_width_percent',
        'worktree_panel_visible',
        'worktree_panel_expanded',
        'worktree_panel_width_percent',
        'sort_order'
      ])
    )

    const paneColumns = db.prepare("PRAGMA table_info('panes')").all() as Array<{ name: string }>
    expect(paneColumns.map((column) => column.name)).not.toContain('model_override')
    expect(paneColumns.map((column) => column.name)).toContain('root_path')

    const mcpColumns = db.prepare("PRAGMA table_info('mcp_servers')").all() as Array<{ name: string }>
    expect(mcpColumns.map((column) => column.name)).toContain('trusted')

    const profiles = db
      .prepare('SELECT id, name, executable, args_json FROM shell_profiles ORDER BY id')
      .all() as Array<{ id: string; name: string; executable: string; args_json: string }>
    // builtin-powershell is present on every host: migration 046 repoints
    // references away from it on POSIX but deliberately keeps the row so the
    // foreign keys stay valid and a DB moved back to Windows is repairable.
    expect(profiles.map((profile) => profile.id)).toEqual([
      'builtin-antigravity',
      ...(IS_WINDOWS ? [] : ['builtin-bash']),
      'builtin-claude',
      'builtin-codex',
      'builtin-copilot',
      'builtin-cursor',
      'builtin-grok',
      'builtin-powershell'
    ])
    expect(profiles.find((profile) => profile.id === NEUTRAL_SHELL_ID)).toEqual(
      expect.objectContaining(
        IS_WINDOWS
          ? { name: 'PowerShell', executable: 'powershell.exe', args_json: '["-NoLogo"]' }
          : { name: 'Bash', executable: '/bin/bash', args_json: '["-l"]' }
      )
    )
    // The copilot profile wraps a shell, so its executable follows the platform.
    expect(profiles.find((profile) => profile.id === 'builtin-copilot')).toEqual(
      expect.objectContaining(
        IS_WINDOWS
          ? { name: 'copilot shell', executable: 'powershell.exe', args_json: '["-NoLogo"]' }
          : { name: 'copilot shell', executable: '/bin/bash', args_json: '[]' }
      )
    )
    expect(profiles.find((profile) => profile.id === 'builtin-cursor')).toEqual(
      expect.objectContaining({ executable: 'cursor-agent', args_json: '[]' })
    )

    const agents = db.prepare('SELECT provider, command FROM agent_profiles WHERE is_builtin = 1 ORDER BY provider').all()
    expect(agents).toEqual([
      { provider: 'antigravity', command: 'agy' },
      { provider: 'claude',      command: 'claude' },
      { provider: 'codex',       command: 'codex' },
      { provider: 'copilot',     command: 'copilot' },
      { provider: 'cursor',      command: 'cursor-agent' },
      { provider: 'grok',        command: 'grok' }
    ])

    db.close()
  })
})
