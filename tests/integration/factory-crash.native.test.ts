// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import Database from 'better-sqlite3'
import { expect, test, vi } from 'vitest'
import { removeTempDir } from '../helpers/removeTempDir'
import { FactoryService } from '../../electron/main/services/factory/service'
import type { FactoryHost } from '../../electron/main/services/factory/runtime'
import type { FactorySnapshot } from '../../shared/types/factory'

// Separate process, no graceful Factory stop, no database close, no task receipt.
// The external service is represented by an exclusive file in the test directory.
const child = `
  import Database from 'better-sqlite3'
  import { writeFileSync, readFileSync } from 'node:fs'
  import { FactoryService } from './electron/main/services/factory/service'
  import { factoryPlan } from './tests/fixtures/factory'
  const db = new Database(process.env.TEST_DB)
  db.pragma('journal_mode = WAL')
  for (const name of ['124_factory', '125_factory_runtime'])
    db.exec(readFileSync('electron/main/db/migrations/' + name + '.sql', 'utf8'))
  const service = new FactoryService(db, () => true, () => {})
  service.enable()
  const host = {
    live: () => true, base: async () => {}, capacity: async () => true,
    create: async input => {
      if (process.env.ACCEPTED === 'yes') writeFileSync(process.env.TEST_DB + '.task',
        JSON.stringify({ key: input.key, id: 'original', baseSha: input.branchIntent.baseRef,
          agentProfileId: input.agentProfileId }), { flag: 'wx' })
      process.exit(73)
    }
  }
  const origin = { workspaceId: 'ws', root: 'root', owner: 'thread:coordinator', user: false, host }
  const { runId } = service.call(origin, 'command', { workspaceId: 'ws', action: 'propose', requestId: 'proposal', plan: factoryPlan })
  for (const [index, action] of ['request_approval', 'approve', 'start'].entries())
    service.call({ ...origin, user: action === 'approve' }, 'command', {
      workspaceId: 'ws', runId, action, requestId: action, expectedRevision: index + 1, planRevision: 1
    })
  setTimeout(() => process.exit(74), 5000)
`

test.each(['yes', 'no'])('abrupt process exit after reservation, external task exists = %s', async accepted => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-crash-'))
  const file = join(dir, 'state.db')
  try {
    const source = buildSync({ stdin: { contents: child, resolveDir: process.cwd() },
      define: { 'import.meta.url': JSON.stringify(pathToFileURL('electron/main/agent-text.ts').href) },
      bundle: true, platform: 'node', packages: 'external', write: false }).outputFiles[0].text
    const result = spawnSync(process.execPath, ['-'], { input: source, encoding: 'utf8', timeout: 20000, windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TEST_DB: file, ACCEPTED: accepted } })
    expect(result.status, result.stderr.slice(-600)).toBe(73)
    const db = new Database(file)
    const service = new FactoryService(db, () => true, () => {})
    try {
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(db.prepare('SELECT state, task FROM factory_attempts').all()).toEqual([{ state: 'reserved', task: null }])
      service.enable()
      const { id: runId } = db.prepare('SELECT id FROM factory_runs').get() as { id: string }
      const key = { workspaceId: 'ws', runId }
      const host = {
        identity: 'reconnected', live: () => true, capacity: async () => true, create: vi.fn(),
        find: vi.fn(async (key: string) => {
          if (accepted === 'no') return
          const task = JSON.parse(readFileSync(file + '.task', 'utf8'))
          expect(task.key).toBe(key)
          return task
        }),
        read: async () => ({ state: 'running' })
      } as unknown as FactoryHost
      const scope = { workspaceId: 'ws', root: 'root', owner: 'thread:coordinator', user: false, host }
      const read = () => service.call(scope, 'get', key) as FactorySnapshot
      expect(read()).toMatchObject({ state: 'interrupted', queue: { reasonCode: 'AUTHORITY_REQUIRED' } })
      const resume = { ...key, action: 'resume', requestId: 'resume', planRevision: 1, expectedRevision: read().revision }
      expect(() => service.call({ ...scope, owner: 'thread:other' }, 'command', resume)).toThrow('ACTION_DENIED')
      const receipt = service.call(scope, 'command', resume)
      expect(service.call(scope, 'command', resume)).toEqual(receipt)
      await vi.waitFor(() => {
        if (accepted === 'yes') expect(read().nodes[1]).toMatchObject({ taskId: 'original', attempt: 1 })
        else expect(read()).toMatchObject({ state: 'interrupted', queue: { reasonCode: 'SPAWN_UNKNOWN' } })
      })
      expect(host.find).toHaveBeenCalledTimes(1)
      expect(host.create).not.toHaveBeenCalled()
      expect(db.prepare('SELECT count(*) AS total FROM factory_attempts').get()).toEqual({ total: 1 })
    } finally {
      await service.stop()
      db.close()
    }
  } finally { removeTempDir(dir) }
}, 30000)
