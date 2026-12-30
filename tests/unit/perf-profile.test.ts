// @vitest-environment node
import { expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, renameSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPerfProfile, preparePerfProfile } from '../../e2e/helpers/perf-profile'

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

it('disposes its own temporary profile and nested cache after use', async () => {
  const { root, dispose } = createPerfProfile()
  mkdirSync(join(root, 'Cache'))
  writeFileSync(join(root, 'Cache', 'example'), 'fixture')
  await dispose()
  expect(existsSync(root)).toBe(false)
  await dispose()
})

it('refuses to delete a different directory at the original path', async () => {
  const { root, dispose } = createPerfProfile()
  const moved = root + '-moved'
  renameSync(root, moved)
  try {
    mkdirSync(root)
    await expect(dispose()).rejects.toThrow(/identity changed/)
    expect(existsSync(root)).toBe(true)
  } finally {
    rmdirSync(root)
    rmdirSync(moved)
  }
})
