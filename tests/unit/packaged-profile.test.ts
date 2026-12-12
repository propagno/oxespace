import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { preparePerfProfile } from '../../e2e/helpers/perf-profile'

it('disables updates before launch, including a second boot of the same test profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-profile-'))
  const db = join(root, 'oxespace.sqlite3')
  const file = join(root, 'update-preferences.json')
  try {
    const profile = preparePerfProfile(db)
    expect(JSON.parse(readFileSync(file, 'utf8')).mode).toBe('off')
    expect(preparePerfProfile(db)).toBe(profile)
    writeFileSync(file, '{"mode":"auto"}')
    expect(() => preparePerfProfile(db)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe('{"mode":"auto"}')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('refuses missing, relative, shared temp and non-temporary profiles', () => {
  for (const path of [undefined, 'db.sqlite3', join(tmpdir(), 'db.sqlite3'), resolve(tmpdir(), '..', 'db.sqlite3')]) {
    expect(() => preparePerfProfile(path)).toThrow()
  }
})
