import type { AppDatabase } from './index'

/**
 * Install the generated schema only into a genuinely empty file. A version of
 * zero alone is insufficient: interrupted or legacy builds can already have
 * tables and data. Keep the check and the install in one SQLite transaction.
 * The single-open caller still reports previousVersion=0.
 */
export function bootstrapEmptyDatabase(db: AppDatabase, readMigration: (name: string) => string): boolean {
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) return false
    db.exec(readMigration('fresh/123.sql'))
    if (db.pragma('user_version', { simple: true }) !== 123) throw Error('Incomplete initial database schema')
    // The generated baseline contains the common pre-046 shell rows. No
    // subsequent migration through 123 changes them. Reuse the actual host
    // migration, which also sets user_version to 46, within this transaction.
    if (process.platform !== 'win32') {
      db.exec(readMigration('046_shell_profiles_posix.sql'))
      db.pragma('user_version = 123')
    }
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid initial database schema')
    return true
  })()
}
