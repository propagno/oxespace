import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTempDir } from '../helpers/removeTempDir'
import * as context from '../../electron/main/services/conversation/thread-context-resolver'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reviewRecipient } from '../../shared/threadReview'
import { submitReview } from '../../electron/main/services/conversation/thread-review'
import { openDatabase, openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

function fixture(send = vi.fn(async () => {}), db = openInMemoryDatabase()) {
  databases.push(db)
  for (const id of ['A', 'B']) db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES (?, ?, ?, '1x1', 'builtin-claude')").run(id, id, '/repo')
  const factory = vi.fn(async () => ({
    capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
    start: async () => {}, send, interrupt: async () => {}, approve: async () => {}, dispose: async () => {}
  }))
  const manager = new ThreadManager(db, factory, vi.fn())
  const create = (workspaceId = 'A') => manager.create({ workspaceId, projectId: 'project-' + workspaceId, rootPath: '/repo', provider: 'codex' }).thread.id
  return { db, manager, factory, send, create }
}

describe('review batch receipts', () => {
  const text = 'Review comments on the current diff (1): check spelling'
  const batchId = '2094d174-44b7-422c-880b-f9a03c6abd48'
  it('coalesces a double click and reuses the durable receipt after losing the first reply', async () => {
    const f = fixture(), id = f.create()
    const req = { batchId, recipient: reviewRecipient(f.manager.readThread(id)), checkOnly: false }
    const run = (prompt = text) => submitReview(f.db, f.manager, id, prompt, req)
    expect(await submitReview(f.db, f.manager, id, text, { ...req, checkOnly: true })).toBe('unknown')
    expect(f.factory).not.toHaveBeenCalled()
    expect(await Promise.all([run(), run(), run(text + '!')])).toEqual(['acknowledged','acknowledged','refused'])
    expect(await run()).toBe('acknowledged')
    expect(await run(text + '!')).toBe('refused')
    expect(await submitReview(f.db, f.manager, f.create('B'), text, req)).toBe('refused')
    expect(f.send).toHaveBeenCalledTimes(1)
    expect(f.manager.readThread(id).queue).toEqual([])
    expect(new ThreadHistory(f.db).operations(id)).toMatchObject([{ id: 'review:' + batchId, state: 'acknowledged' }])
    await f.manager.stop()
  })
  it('reads an acknowledged batch on a new database connection without expanding source mentions or sending again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-receipt-'))
    const path = join(dir, 'receipt.db')
    const spy = vi.spyOn(context, 'resolveMentionContext')
    try {
      const f = fixture(undefined, openDatabase(path)), id = f.create()
      const req = { batchId, recipient: reviewRecipient(f.manager.readThread(id)), checkOnly: false }
      const prompt = text + '\nCode: @terminal @changes'
      expect(await submitReview(f.db, f.manager, id, prompt, req)).toBe('acknowledged')
      expect(spy).not.toHaveBeenCalled()
      await f.manager.stop()
      databases.splice(databases.indexOf(f.db), 1)
      f.db.close()
      const db = openDatabase(path)
      databases.push(db)
      const manager = new ThreadManager(db, f.factory, vi.fn())
      expect(await submitReview(db, manager, id, prompt, { ...req, checkOnly: true })).toBe('acknowledged')
      expect(await submitReview(db, manager, id, prompt, req)).toBe('acknowledged')
      expect(f.send).toHaveBeenCalledTimes(1)
      await manager.stop()
    } finally {
      spy.mockRestore()
      for (const db of databases.splice(0)) db.close()
      removeTempDir(dir)
    }
  })

  it('refuses a stale target and never queues a review behind a running turn', async () => {
    const f = fixture(), id = f.create()
    const req = { batchId, recipient: reviewRecipient(f.manager.readThread(id)), checkOnly: false }
    expect(await submitReview(f.db, f.manager, id, text, { ...req, recipient: 'other' })).toBe('refused')
    await f.manager.send(id, 'hello')
    expect(await submitReview(f.db, f.manager, id, text, req)).toBe('refused')
    expect(f.manager.readThread(id).queue).toEqual([])
    expect(f.send).toHaveBeenCalledTimes(1)
    await f.manager.stop()
  })

  it('does not treat local connecting activity as an acknowledgement when dispatch fails', async () => {
    const send = vi.fn(async (): Promise<void> => { throw Error('connection lost') })
    const f = fixture(send), id = f.create()
    const req = { batchId, recipient: reviewRecipient(f.manager.readThread(id)), checkOnly: false }
    await expect(submitReview(f.db, f.manager, id, text, req)).resolves.toBe('unknown')
    await expect(submitReview(f.db, f.manager, id, text, req)).resolves.toBe('unknown')
    expect(send).toHaveBeenCalledTimes(1)
    await f.manager.stop()
  })
})
