// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { SessionSearchClient } from '../../electron/main/services/session-search/client'
import { removeTempDir } from '../helpers/removeTempDir'

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) removeTempDir(dir)
})

describe('session search worker', () => {
  it('coalesces discovery, serves partial and final results, and persists the index across shutdown', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-search-worker-'))
    dirs.push(root)
    const db = join(root, 'cache.sqlite3')
    const script = join(root, 'search.cjs')
    vi.stubEnv('CLAUDE_CONFIG_DIR', root)
    const project = join(root, 'projects', 'test')
    mkdirSync(project, { recursive: true })
    const source = join(project, 'local.jsonl')
    const line = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n'
    writeFileSync(source, line('algas '.repeat(200)).repeat(950) + line('markerfinal'))
    const require = createRequire(import.meta.url)
    await build({
      entryPoints: [resolve('electron/main/workers/session-search-worker.ts')], outfile: script,
      platform: 'node', format: 'cjs', bundle: true, external: ['better-sqlite3'],
      banner: { js: 'require = require("node:module").createRequire(' + JSON.stringify(require.resolve('better-sqlite3')) + ')' }
    })
    const discover = vi.fn(async () => [{ agent: 'claude' as const, path: source }])
    const client = new SessionSearchClient(script, db, discover)
    const query = { query: 'markerfinal', progressive: true }
    try {
      const [first, second] = await Promise.all([client.search(query), client.search(query)])
      expect(first.indexing).toBe(true)
      expect(second.indexing).toBe(true)
      await vi.waitFor(async () => {
        const result = await client.search(query)
        expect(result.indexing).toBe(false)
        expect(result.hits[0]?.messageCount).toBe(951)
      }, { timeout: 8000 })
      expect(discover).toHaveBeenCalledTimes(1)
    } finally { await client.close() }
    await expect(client.search(query)).rejects.toThrow('closed')
    const next = new SessionSearchClient(script, db, discover)
    try { expect((await next.search(query)).hits[0]?.messageCount).toBe(951) }
    finally { await next.close() }
  }, 15_000)
})
