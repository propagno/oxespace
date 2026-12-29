import type Database from 'better-sqlite3'

// Derive the SQL artifact from a disposable database migrated by the canonical
// runner. Never read a user's database or bake build-time timestamps into it.
export function initialSchemaSql(db: Database.Database): string {
  if (!db.memory) throw Error('Expected an in-memory migration fixture')
  const objects = db.prepare(`
    SELECT sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
      AND name NOT IN (SELECT name FROM pragma_table_list WHERE type = 'shadow')
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid
  `).pluck().all() as string[]
  const lines = [
    '-- Generated from an empty database by db-fresh-migration-transaction.native.test.ts.',
    '-- Only for new profiles. Upgrades always run the numbered migrations.',
    ...objects.map(sql => sql + ';')
  ]
  // Preserve insertion order, SQLite sequence state and runtime clock defaults.
  const literal = db.prepare('SELECT quote(?)').pluck()
  for (const table of ['shell_profiles', 'agent_profiles', 'sqlite_sequence']) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]
    for (const row of rows) {
      const columns = Object.keys(row).filter(key =>
        table !== 'shell_profiles' || (key !== 'created_at' && key !== 'updated_at'))
      const values = columns.map(key => {
        if (table === 'agent_profiles' && key === 'created_at') return "strftime('%s', 'now') * 1000"
        const value = row[key]
        // JS numbers bind as REAL, even for the integer counters in sqlite_sequence.
        return literal.get(typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value)
      })
      lines.push(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.join(', ')});`)
    }
  }
  lines.push(`PRAGMA user_version = ${db.pragma('user_version', { simple: true })};`)
  return lines.join('\n') + '\n'
}
