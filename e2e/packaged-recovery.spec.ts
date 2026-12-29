import { expect, test, type ElectronApplication } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, sep } from 'node:path'
import { DRAFTS_STORAGE_KEY } from '../src/utils/threadDrafts'
import { modeButton } from './helpers/modes'
import { launchForPerf } from './helpers/perf-launch'

// Commit a synthetic in-flight send after startup. No provider, terminal or user workspace is involved.
function seed(database: string, root: string, id: string, nativeSessionId: string): void {
  // Playwright runs on Node. Keep the app's native addon built for Electron.
  expect(statSync(database).isFile()).toBe(true)
  const db = new DatabaseSync(database)
  try {
    const now = Date.now()
    const projectId = randomUUID()
    const thread = {
      id, projectId, workspaceId: projectId, rootPath: root, title: 'Recovery fixture', provider: 'claude', nativeSessionId,
      createdAt: now, updatedAt: now, pinned: false, status: 'idle',
      queue: [{ id: 'q', operationId: 'send', text: 'Synthetic pending send', state: 'sending', createdAt: now }]
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(projectId, root, root, 'Recovery fixture', now, now)
      db.prepare('INSERT INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, root)
      db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, history_version) VALUES (?, ?, ?, ?, 1)')
        .run(id, projectId, projectId, JSON.stringify(thread))
      db.prepare('INSERT INTO conversation_events (thread_id, seq, data_json) VALUES (?, 0, ?)')
        .run(id, JSON.stringify({ type: 'tool', id: 'check', name: 'Read', detail: 'fixture.txt', state: 'running', startedAt: now }))
      db.prepare('INSERT INTO conversation_events (thread_id, seq, data_json) VALUES (?, 1, ?)')
        .run(id, JSON.stringify({ type: 'message', role: 'assistant', id: 'answer', text: 'Persisted reply' }))
      db.prepare("INSERT INTO conversation_operations (id, thread_id, generation, kind, state, created_at, updated_at) VALUES ('send', ?, 1, 'queue', 'sent', ?, ?)")
        .run(id, now, now)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally { db.close() }
}

function inspect(database: string, id: string) {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    return {
      events: db.prepare("SELECT json_extract(data_json, '$.state') AS state, json_extract(data_json, '$.interrupted') AS interrupted, data_json AS payload FROM conversation_events WHERE thread_id = ? ORDER BY seq").all(id),
      operations: db.prepare('SELECT id, state, updated_at FROM conversation_operations WHERE thread_id = ? ORDER BY id').all(id)
    }
  } finally { db.close() }
}

test('packaged app recovers an interrupted send and tool exactly once after forced exit', async () => {
  const executable = process.env.OXESPACE_PACKAGED_EXECUTABLE
  test.skip(!executable, 'Requires a packaged test copy')
  test.setTimeout(180_000)
  const dist = realpathSync.native(join(process.cwd(), 'dist'))
  expect(realpathSync.native(executable!).startsWith(dist + sep), 'Only launch test copies under this worktree’s dist').toBe(true)
  const scratch = mkdtempSync(join(tmpdir(), 'oxe-packaged-recovery-'))
  const profile = join(realpathSync.native(scratch), 'profile')
  const root = join(scratch, 'project')
  mkdirSync(profile)
  mkdirSync(root)
  const database = join(profile, 'oxespace.sqlite3')
  const id = randomUUID()
  const nativeSessionId = randomUUID()
  const draft = 'Rascunho local • 🚀'
  let app: ElectronApplication | undefined
  let mainPid = 0
  const boot = async () => {
    // Reuse the synthetic profile, provider homes and update guard on all three launches.
    app = await launchForPerf({
      ...process.env, OXESPACE_DB_PATH: database, OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
      OXESPACE_DISABLE_AUTO_UPDATE: '1', OXESPACE_E2E_FIRST_RUN: 'stay', OXESPACE_UPDATE_FEED_URL: 'http://127.0.0.1:1/'
    })
    const info = await app.evaluate(({ app: main }) => ({
      packaged: main.isPackaged, profile: main.getPath('userData'), executable: process.execPath, pid: process.pid, parent: process.ppid
    }))
    expect(info.packaged).toBe(true)
    expect(realpathSync.native(info.executable)).toBe(realpathSync.native(executable!))
    expect(realpathSync.native(info.profile)).toBe(realpathSync.native(profile))
    console.log('[recovery] verified executable and profile', { launcher: app.process().pid, main: info.pid, parent: info.parent })
    expect([info.pid, info.parent]).toContain(app.process().pid)
    mainPid = info.pid
    const page = await app.firstWindow()
    // Reopening can restore Chat after the draft verification. Check Code explicitly.
    await modeButton(page, 'code').click({ timeout: 30_000 })
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible', timeout: 30_000 })
    // Await the thread manager before injecting data or asserting recovery.
    return page.evaluate(async threadId => (await window.oxe.thread!.list()).find(t => t.id === threadId), id)
  }
  const verifyConversation = async () => {
    const page = await app!.firstWindow()
    const snapshot = await page.evaluate(id => window.oxe.thread!.read(id), id)
    expect(snapshot.thread).toMatchObject({ id, nativeSessionId, provider: 'claude' })
    expect(snapshot.events.filter(event => event.type === 'message')).toEqual([
      expect.objectContaining({ id: 'answer', role: 'assistant', text: 'Persisted reply' })
    ])
    await modeButton(page, 'thread').click()
    await page.locator('.thread-navigation-item').filter({ hasText: 'Recovery fixture' }).click()
    await expect(page.locator('.thread-composer textarea')).toHaveValue(draft)
    await expect(page.getByText('Persisted reply', { exact: true })).toBeVisible()
  }
  const close = async () => {
    const instance = app
    if (!instance) return
    const child = instance.process()
    app = undefined
    await instance.close()
    expect(child.exitCode).toBe(0)
  }
  try {
    expect(await boot()).toBeUndefined()
    seed(database, root, id, nativeSessionId)
    // Model an already persisted draft, independent of a pending queue entry.
    const page = await app!.firstWindow()
    await page.evaluate(({ key, id, draft }) => {
      localStorage.setItem(key, JSON.stringify({ [id]: { text: draft, at: Date.now() } }))
    }, { key: DRAFTS_STORAGE_KEY, id, draft })
    await app!.evaluate(({ session }) => session.defaultSession.flushStorageData())
    expect(inspect(database, id)).toMatchObject({ events: [{ state: 'running' }, { payload: expect.stringContaining('Persisted reply') }], operations: [{ state: 'sent' }] })
    // Some Windows launchers exit after spawning Electron. Have the verified
    // main process terminate itself, never the launcher or a PID from a lookup.
    await app!.evaluate(({ app: main }, expected) => {
      if (process.pid !== expected.pid || main.getPath('userData') !== expected.profile) throw Error('Test process changed')
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 100)
    }, { pid: mainPid, profile })
    await expect.poll(() => {
      try { process.kill(mainPid, 0); return false } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
    }, { timeout: 15_000 }).toBe(true)
    app = undefined
    const expected = { status: 'idle', queue: [{ id: 'q', state: 'unknown', text: 'Synthetic pending send' }] }
    expect(await boot()).toMatchObject(expected)
    await verifyConversation()
    const first = inspect(database, id)
    expect(first).toMatchObject({ events: [{ state: 'unknown', interrupted: 1 }, { payload: expect.stringContaining('Persisted reply') }], operations: [{ id: 'send', state: 'unknown' }] })
    await close()
    expect(await boot()).toMatchObject(expected)
    await verifyConversation()
    expect(inspect(database, id)).toEqual(first)
    // Load the packaged bridge itself. A successful local TS fallback would
    // otherwise hide a missing addon or an ABI mismatch on this platform.
    const probe = await app!.evaluate(async ({ app: main }) => {
      const { join } = process.getBuiltinModule('node:path')
      const { readdirSync } = process.getBuiltinModule('node:fs')
      const { createRequire } = process.getBuiltinModule('node:module')
      const chunks = join(main.getAppPath(), 'out', 'main', 'chunks')
      const matches = readdirSync(chunks).filter(name => /^checkpoint-native-.*\.js$/.test(name))
      if (matches.length !== 1) throw new Error('Expected one packaged checkpoint bridge')
      const started = performance.now()
      const bridge = createRequire(process.execPath)(join(chunks, matches[0])) as typeof import('../electron/main/services/conversation/checkpoint-native')
      const pair = { before: 'base\nação', after: 'base\n🚀' }
      const cold = await bridge.countNative([pair])
      const coldMs = performance.now() - started
      const refused = await bridge.countNative(Array(65).fill(pair))
      const warm = await bridge.countNative([pair])
      return { cold, coldMs, rejected: refused === undefined, warm }
    })
    const counts = [{ additions: 1, deletions: 1 }]
    expect(probe).toMatchObject({ cold: counts, rejected: true, warm: counts })
    console.log('[packaged] first native checkpoint including module load (ms)', probe.coldMs)
    await close()
  } finally {
    await close()
    rmSync(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
})
