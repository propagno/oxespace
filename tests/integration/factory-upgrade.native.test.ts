// @vitest-environment node
import Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { LATEST_DB_VERSION, openDatabaseWithMetadata } from '../../electron/main/db'
import { removeTempDir } from '../helpers/removeTempDir'

test.each([0, 123, 124])('Factory opens schema %i, preserves existing rows and reopens cleanly', version => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-db-'))
  const path = join(dir, 'fixture.sqlite3')
  try {
    if (version) {
      const old = new Database(path)
      try {
        // Populate the fixture atomically. Keep real upgrades, backups and reopens outside it.
        old.transaction(() => {
          old.exec(readFileSync('electron/main/db/migrations/fresh/123.sql', 'utf8'))
          old.prepare("INSERT INTO workspaces (id,name,root_path,layout,default_shell_profile_id) VALUES ('w','Demo',?,'1x1','builtin-powershell')").run(dir)
          if (version === 124) {
            old.exec(readFileSync('electron/main/db/migrations/124_factory.sql', 'utf8'))
            old.exec("INSERT INTO factory_runs VALUES ('r','w','hash','owner','{}','now')")
          }
        })()
      } finally { old.close() }
    }
    for (const expected of [version, LATEST_DB_VERSION]) {
      const { db, previousVersion } = openDatabaseWithMetadata(path)
      try {
        expect(previousVersion).toBe(expected)
        expect(db.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)
        expect(db.pragma('foreign_key_check')).toEqual([])
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'factory_*'").pluck().all()
        expect(tables).toEqual(expect.arrayContaining(['runs', 'plans', 'events', 'attempts', 'templates',
          'delivery', 'integrations', 'evidence'].map(name => 'factory_' + name)))
        if (version) expect(db.prepare("SELECT root_path FROM workspaces WHERE id='w'").pluck().get()).toBe(dir)
        if (version === 124) expect(db.prepare("SELECT workspace FROM factory_runs WHERE id='r'").pluck().get()).toBe('w')
      } finally { db.close() }
    }
    if (version) {
      const backups = join(dir, 'db-backups')
      const files = readdirSync(backups)
      expect(files).toHaveLength(1)
      const backup = new Database(join(backups, files[0]), { readonly: true })
      try {
        expect(backup.pragma('user_version', { simple: true })).toBe(version)
        expect(backup.pragma('integrity_check', { simple: true })).toBe('ok')
        expect(backup.prepare("SELECT name FROM workspaces WHERE id='w'").pluck().get()).toBe('Demo')
      } finally { backup.close() }
    }
  } finally { removeTempDir(dir) }
})
