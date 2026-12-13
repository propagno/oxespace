// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preparePerfProfile } from '../../e2e/helpers/perf-profile'

it('prevents packaged performance runs from using the live updater or rewriting existing preferences', () => {
  expect(() => preparePerfProfile(undefined)).toThrow()
  expect(() => preparePerfProfile('db.sqlite3')).toThrow()
  expect(() => preparePerfProfile(join(tmpdir(), 'db.sqlite3'))).toThrow()
  const root = mkdtempSync(join(tmpdir(), 'oxe-profile-check-'))
  const file = join(root, 'update-preferences.json')
  const db = join(root, 'db.sqlite3')
  try {
    expect(preparePerfProfile(db)).toBe(realpathSync.native(root))
    expect(JSON.parse(readFileSync(file, 'utf8')).mode).toBe('off')
    expect(preparePerfProfile(join(realpathSync.native(root), 'db.sqlite3'))).toBe(realpathSync.native(root))
    const existing = JSON.stringify({ mode: 'auto' })
    writeFileSync(file, existing)
    expect(() => preparePerfProfile(db)).toThrow(/updates enabled/)
    expect(readFileSync(file, 'utf8')).toBe(existing)
  } finally {
    unlinkSync(file)
    rmdirSync(root)
  }
})
