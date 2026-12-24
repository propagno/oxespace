import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { siteOrigin } from '../../shared/browser-sites'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoutineSites } from '../../electron/main/services/browser-preview/routine-sites'

describe('saved Browser preferences', () => {
  let dir: string
  const site = 'http://localhost:5173'
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'oxe-test-sites-')) })
  afterEach(async () => {
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })
  it('keeps explicit origins separate from automation and clears both with the profile', async () => {
    const first = new RoutineSites(dir, 'repo', 'thread:a')
    const origin = 'https://example.test'
    expect(siteOrigin(origin + '/oauth?token=fake#private')).toBe(origin)
    expect(siteOrigin('https://user:secret@example.test')).toBeNull()
    await first.saveOrigin(origin, true)
    await first.update(site, true)
    const restored = new RoutineSites(dir, 'repo', 'thread:a')
    await restored.load()
    expect(restored.saved()).toEqual([origin])
    expect(restored.allows(origin)).toBe(false)
    for (const other of [new RoutineSites(dir,'repo','thread:b'), new RoutineSites(dir,'other','thread:a')]) {
      await other.load()
      expect(other.saved()).toEqual([])
    }
    await restored.saveOrigin(origin, false)
    await first.load()
    expect(first.saved()).toEqual([])
    expect(first.allows(site)).toBe(true)
    await first.saveOrigin(site,true)
    await first.update(null,false)
    await restored.load()
    expect(restored.saved()).toEqual([])
    expect(restored.list()).toEqual([])
  })
  it('filters corrupted data, deduplicates sites and bounds the list', async () => {
    const first = new RoutineSites(dir, 'repo', 'thread:a')
    const invalid = ['https://user:secret@example.test', site + '/private', site + '?token=q', site + '#hash', 'file:///tmp']
    for (const value of invalid) await expect(first.saveOrigin(value,true)).rejects.toThrow()
    for (let i=0;i<8;i++) await first.saveOrigin('http://localhost:410'+i,true)
    await expect(first.saveOrigin(site,true)).rejects.toThrow()
    await writeFile(join(dir,(await readdir(dir))[0]), JSON.stringify({savedOrigins:[...invalid, null, site, site]}))
    await first.load()
    expect(first.saved()).toEqual([site])
  })
  it('expires the exact site after 24 hours and isolates projects and conversations', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const first = new RoutineSites(dir, 'repo', 'thread:a')
    await first.update(site, true)
    const loaded = new RoutineSites(dir, 'repo', 'thread:a')
    await loaded.load()
    expect(loaded.allows(site)).toBe(true)
    expect(loaded.allows('http://localhost:5174')).toBe(false)
    expect(loaded.allows('https://localhost:5173')).toBe(false)
    for (const other of [new RoutineSites(dir,'repo','thread:b'),new RoutineSites(dir,'other','thread:a')]) {
      await other.load()
      expect(other.list()).toEqual([])
    }
    vi.setSystemTime(Date.now()+86400000)
    expect(loaded.allows(site)).toBe(false)
    await loaded.load()
    expect(loaded.list()).toEqual([])
  })
  it('rejects nonlocal sites, paths and credentials, limits the list and persists revocation', async () => {
    const rules = new RoutineSites(dir,'repo','owner')
    for (const invalid of ['https://demo.test','https://localhost.example','http://me@localhost',site+'/secret',site+'?token=x','file:///tmp']) {
      await expect(rules.update(invalid,true)).rejects.toThrow()
    }
    for (let i=0;i<8;i++) await rules.update('http://localhost:410'+i,true)
    await expect(rules.update(site,true)).rejects.toThrow()
    await rules.update('http://localhost:4100',false)
    await rules.load()
    expect(rules.list()).toHaveLength(7)
    await rules.update(null,false)
    await rules.load()
    expect(rules.list()).toHaveLength(0)
  })
})
