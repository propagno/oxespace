import { resolveBatchAsync } from '../../electron/main/services/media/media-protocol'
import { existingMediaRoots } from '../../electron/main/services/media/media-roots'
import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'
import { createThreadMediaWindow } from '../../electron/main/services/media/thread-media-window'
import { buildThreadMediaGalleryAsync, clearThreadMediaGalleryCache, extractThreadMediaFromEvents } from '../../electron/main/services/media/thread-media-index'
import { removeTempDir } from '../helpers/removeTempDir'

const cleanup: Array<() => void> = []
afterEach(() => {
  vi.unstubAllEnvs()
  clearThreadMediaGalleryCache()
  for (const dispose of cleanup.splice(0)) dispose()
})

function fixture() {
  const db = new Database(':memory:')
  // Match the canonical paths returned by the protocol, including Windows 8.3 temp aliases.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-media-window-')))
  cleanup.push(() => db.close(), () => removeTempDir(root))
  db.exec(`
    CREATE TABLE conversation_threads (id TEXT PRIMARY KEY, epoch TEXT, revision INTEGER);
    CREATE TABLE conversation_events (thread_id TEXT, seq INTEGER, rev INTEGER, data_json TEXT, PRIMARY KEY (thread_id, seq));
    INSERT INTO conversation_threads VALUES ('chat', 'initial', 0);`)
  const read = createThreadMediaWindow(db)
  const write = (seq: number, event: ThreadEvent) => {
    db.prepare("UPDATE conversation_threads SET revision = revision + 1 WHERE id = 'chat'").run()
    db.prepare("INSERT OR REPLACE INTO conversation_events SELECT id, ?, revision, ? FROM conversation_threads").run(seq, JSON.stringify(event))
  }
  const thread = { id: 'chat', workspaceId: 'workspace', rootPath: root } as ConversationThread
  const extract = vi.fn(async (events: readonly ThreadEvent[]) => extractThreadMediaFromEvents(events))
  const roots = vi.fn(() => ({ allowedRoots: [root], searchRoots: [root] }))
  const gallery = async () => {
    const window = read(thread.id)!
    return buildThreadMediaGalleryAsync(thread.id, { thread, events: window.events }, roots, { cacheKey: window.cacheKey, extract })
  }
  return { db, root, write, gallery, extract, roots, thread, read }
}

it('coalesces concurrent reads and ignores prose while tracking same-ID edits, window eviction and rewind', async () => {
  const { db, root, write, gallery, extract } = fixture()
  writeFileSync(join(root, 'first.png'), 'one')
  writeFileSync(join(root, 'second.png'), 'two')
  const message = (text: string): ThreadEvent => ({ type: 'message', role: 'assistant', id: 'same', text })
  write(0, message('first.png'))
  const [first, second] = await Promise.all([gallery(), gallery()])
  expect(second).toBe(first)
  expect(first[0].name).toBe('first.png')
  for (let seq = 1; seq < 200; seq++) write(seq, { type: 'message', role: 'assistant', id: String(seq), text: 'No media.' })
  expect(await gallery()).toBe(first)
  expect(extract).toHaveBeenCalledTimes(1)
  write(0, message('second.png'))
  expect((await gallery())[0].name).toBe('second.png')
  write(200, { type: 'reasoning', id: 'thought', text: 'done' })
  expect(await gallery()).toEqual([])
  db.exec("DELETE FROM conversation_events WHERE seq > 0; UPDATE conversation_threads SET epoch = 'rewound', revision = revision + 1")
  expect((await gallery())[0].name).toBe('second.png')
  write(0, message('Text removed'))
  expect(await gallery()).toEqual([])
})

it('re-resolves moved files and permissions without caching an outside path, preserving attachment order and turn identity', async () => {
  const { root, write, gallery, roots, thread } = fixture()
  const file = join(root, 'a.png')
  writeFileSync(file, 'image')
  write(0, { type: 'message', role: 'user', id: 'turn', text: 'request', attachments: [
    { id: 'a'.repeat(64) + '-12345678', bytes: 10, name: 'private.png', mimeType: 'image/png' }
  ] })
  expect((await gallery())[0].thumbUrl).toContain('&w=160')
  expect(roots).not.toHaveBeenCalled()
  write(1, { type: 'tool', id: 'tool', name: 'Read', state: 'completed', detail: JSON.stringify({ path: file }) })
  write(2, { type: 'message', role: 'assistant', id: 'response', text: 'a.png' })
  const items = await gallery()
  expect(items.map(item => item.source)).toEqual(['attachment', 'tool'])
  expect(items[1].turnId).toBe('turn')
  expect(items[1].previewUrl).toContain('&w=720')
  thread.workspaceId = 'other'
  roots.mockReturnValue({ allowedRoots: [], searchRoots: [] })
  expect(await gallery()).toHaveLength(1)
  roots.mockReturnValue({ allowedRoots: [root], searchRoots: [root] })
  expect(await gallery()).toHaveLength(2)
  renameSync(file, join(root, 'moved.png'))
  expect(await gallery()).toHaveLength(1)
})

it('retries a failed extraction and never reuses a missing epoch', async () => {
  const { db, write, gallery, extract } = fixture()
  write(0, { type: 'message', role: 'assistant', id: 'item', text: 'missing.png' })
  extract.mockRejectedValueOnce(new Error('retry'))
  await expect(gallery()).rejects.toThrow('retry')
  expect(await gallery()).toEqual([])
  db.exec('UPDATE conversation_threads SET epoch = NULL')
  await gallery()
  await gallery()
  expect(extract).toHaveBeenCalledTimes(4)
})

it('falls back to the uncached full 200-event tail when incremental gallery is disabled', async () => {
  vi.stubEnv('OXESPACE_DISABLE_INCREMENTAL_GALLERY', '1')
  const { write, gallery, extract, root } = fixture()
  writeFileSync(join(root, 'old.png'), 'old')
  writeFileSync(join(root, 'new.png'), 'new')
  for (let seq = 0; seq <= 200; seq++) {
    write(seq, { type: 'message', role: 'assistant', id: String(seq), text: seq <= 1 ? 'old.png' : 'No media.' })
  }
  expect((await gallery())[0].eventId).toBe('1')
  expect(extract.mock.calls[0][0]).toHaveLength(200)
  await gallery()
  expect(extract).toHaveBeenCalledTimes(2)
  write(1, { type: 'message', role: 'assistant', id: '1', text: 'new.png' })
  expect((await gallery()).map(item => item.name)).toEqual(['new.png'])
})

it('retains order and attribution when older text becomes media or a turn is replaced', async () => {
  const { write, gallery, root } = fixture()
  writeFileSync(join(root, 'early.png'), 'early')
  writeFileSync(join(root, 'latest.png'), 'latest')
  write(0, { type: 'message', role: 'user', id: 'old-turn', text: 'Question' })
  write(1, { type: 'message', role: 'assistant', id: 'early', text: 'No media yet' })
  write(2, { type: 'message', role: 'assistant', id: 'latest', text: 'latest.png' })
  expect((await gallery()).map(item => item.name)).toEqual(['latest.png'])
  write(1, { type: 'message', role: 'assistant', id: 'early', text: 'early.png' })
  expect((await gallery()).map(item => item.name)).toEqual(['early.png', 'latest.png'])
  write(0, { type: 'message', role: 'user', id: 'new-turn', text: 'Replacement' })
  expect((await gallery()).map(item => item.turnId)).toEqual(['new-turn', 'new-turn'])
  write(1, { type: 'message', role: 'assistant', id: 'early', text: 'Removed' })
  expect((await gallery()).map(item => item.name)).toEqual(['latest.png'])
})

it('limits concurrent root probes, isolates allow-only paths and preserves priority across failures', async () => {
  const roots = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  let busy = 0
  let peak = 0
  const result = await existingMediaRoots({ allowedRoots: [...roots, 'only'], searchRoots: roots }, async path => {
    peak = Math.max(++busy, peak)
    await Promise.resolve()
    busy--
    if (path === 'c') throw new Error('unavailable')
  })
  expect(peak).toBe(4)
  expect(result.searchRoots).toEqual(['a', 'b', 'd', 'e', 'f', 'g'])
  expect(result.allowedRoots).toEqual([...result.searchRoots, 'only'])
})

it('keeps large tool payloads off the slow path without losing nearby media or accepting partial paths', () => {
  const noise = 'AB12/CD34+EF'.repeat(1300)
  const events: ThreadEvent[] = Array.from({ length: 6 }, (_, i) => ({
    type: 'tool', id: 'tool-' + i, name: 'Read', state: 'completed',
    detail: JSON.stringify({ file_path: 'C:/screens/capture.png' }),
    output: noise + ' ../renders/test-' + i + '.mp4 ' + 'a'.repeat(80) + '.jpg.bak'
  }))
  events.push({
    type: 'message', role: 'assistant', id: 'media',
    text: 'file:///C:/screens/play.webm ./work/test.PNG /var/tmp/name.svg?x=1 ' +
      'q'.repeat(513) + '.png .png C:\\temp\\sound.wav'
  })
  const start = performance.now()
  const result = extractThreadMediaFromEvents(events)
  const elapsed = performance.now() - start
  expect(result.turnPaths).toContain('C:/screens/capture.png')
  expect(result.toolTargets.map(t => t.target)).toEqual(Array.from({ length: 6 }, (_, i) =>
    ['C:/screens/capture.png', '../renders/test-' + i + '.mp4']).flat())
  expect(result.markdownTargets.map(t => t.target)).toEqual([
    'file:///C:/screens/play.webm', 'C:/screens/play.webm', './work/test.PNG', '/var/tmp/name.svg', 'C:\\temp\\sound.wav'
  ])
  expect(elapsed).toBeLessThan(250)
})

it('reuses turn hints only for the same conversation epoch and revision', () => {
  const { read, write, db } = fixture()
  write(0, { type: 'tool', id: 't', name: 'Write', state: 'completed', detail: 'first.png' })
  const paths = read('chat')!.turnPaths()
  expect(paths).toEqual(['first.png'])
  expect(read('chat')!.turnPaths()).toBe(paths)
  expect(read('other')).toBeNull()
  write(0, { type: 'tool', id: 't', name: 'Write', state: 'completed', detail: 'next.png' })
  const next = read('chat')!.turnPaths()
  expect(next).toEqual(['next.png'])
  db.exec("UPDATE conversation_threads SET epoch='new'")
  expect(read('chat')!.turnPaths()).not.toBe(next)
  write(0, { type: 'message', id: 'replaced', role: 'assistant', text: 'none' })
  expect(read('chat')!.turnPaths()).toEqual([])
})

it('gives other main-loop work a turn while resolving a large gallery in order', async () => {
  const { root, write, gallery } = fixture()
  const names = Array.from({ length: 40 }, (_, i) => 'shot-' + i + '.png')
  for (const name of names) writeFileSync(join(root, name), 'data')
  write(0, { type: 'message', role: 'assistant', id: 'many', text: names.join(' ') })
  let serviced = false
  setImmediate(() => { serviced = true })
  const items = await gallery()
  expect(serviced).toBe(true)
  expect(items.map(item => item.name)).toEqual(names)
})

it('expires scoped misses, explicitly refreshes new files and cancels obsolete searches', async () => {
  const { thread, root } = fixture()
  const events: ThreadEvent[] = [{ type: 'message', role: 'assistant', id: 'a', text: 'later.png' }]
  const read = (refresh = false, signal?: AbortSignal) => buildThreadMediaGalleryAsync(thread.id, { thread, events },
    { searchRoots: [root], allowedRoots: [root] }, { cacheKey: 'test', refresh, signal })
  expect(await read()).toEqual([])
  writeFileSync(join(root, 'later.png'), 'fixture')
  expect(await read()).toEqual([])
  expect(await read(true)).toHaveLength(1)
  await expect(read(false, AbortSignal.abort())).rejects.toThrow()
  renameSync(join(root, 'later.png'), join(root, 'gone.png'))
  expect(await read()).toEqual([])
  writeFileSync(join(root, 'later.png'), 'fixture')
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 4000)
  try { expect(await read()).toHaveLength(1) } finally { clock.mockRestore() }
})

it('keeps root priority and scope across gallery lookup batches and drops cancelled work', async () => {
  const { root } = fixture()
  const dirs = Array.from({ length: 11 }, (_, i) => join(root, String(i)))
  for (const dir of dirs) mkdirSync(dir)
  const [first, earlier, later, outside] = [dirs[0], dirs[4], dirs[5], dirs[10]]
  const roots = dirs.slice(0, 10)
  const context = { allowedRoots: [...roots].reverse(), searchRoots: roots }
  writeFileSync(join(earlier, 'found.png'), 'first match')
  writeFileSync(join(later, 'found.png'), 'second match')
  writeFileSync(join(outside, 'private.png'), 'private')
  symlinkSync(outside, join(later, 'shots'), process.platform === 'win32' ? 'junction' : 'dir')
  const names = ['missing.png', 'found.png', 'private.png', 'other.png']
  const controller = new AbortController()
  const pending = resolveBatchAsync(names, context, controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow()
  const batch = await resolveBatchAsync(names, context)
  expect(batch.get('found.png')?.fullPath).toBe(join(earlier, 'found.png'))
  expect(batch.get('private.png')?.ok).toBe(false)
  expect(batch.get('missing.png')?.reason).toBe('not-found')
  writeFileSync(join(first, 'found.png'), 'new match')
  expect((await resolveBatchAsync(names, context)).get('found.png')?.fullPath).toBe(join(first, 'found.png'))
})

it('prefers the current workspace, preserves screenshot fallback and rejects escaping links', async () => {
  const { root } = fixture()
  const a = join(root, 'a')
  const b = join(root, 'b')
  const outside = join(root, 'outside')
  for (const dir of [a, b, outside, join(a, 'shots')]) mkdirSync(dir)
  writeFileSync(join(a, 'shots', 'example.png'), 'first')
  writeFileSync(join(b, 'example.png'), 'second')
  writeFileSync(join(outside, 'private.png'), 'private')
  symlinkSync(outside, join(a, 'output'), process.platform === 'win32' ? 'junction' : 'dir')
  const context = { allowedRoots: [a, b], searchRoots: [a, b] }
  const results = await resolveBatchAsync(['example.png', 'private.png', 'output/private.png', join(outside, 'private.png')], context)
  expect(results.get('example.png')?.fullPath).toBe(join(a, 'shots', 'example.png'))
  expect(results.get('private.png')?.ok).toBe(false)
  expect(results.get('output/private.png')?.ok).toBe(false)
  expect(results.get(join(outside, 'private.png'))?.outsideScope).toBe(true)
  const explicit = await resolveBatchAsync(['example.png'], { ...context, turnPaths: [join(b, 'example.png')] })
  expect(explicit.get('example.png')?.fullPath).toBe(join(b, 'example.png'))
})
