import { afterEach, describe, expect, it, vi } from 'vitest'
import { DELTA_LIVE_MS, DELTA_PERSIST_MS, ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { liveTurnKey } from '../../shared/threadStreaming'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent, ThreadStreamChunk } from '../../shared/types/thread'

/**
 * OXE-520: streamed text was painted in ~130 ms steps (80 ms batch in main, then 100 ms and a read in the window). The
 * window now gets each delta within a frame, with its offset; the history keeps its 80 ms batch.
 */
afterEach(() => { vi.useRealTimers() })

function stream(saved = 0) {
  const persisted: Array<{ id: string; text: string }> = []
  const sent: Array<{ at: number; chunks: ThreadStreamChunk[] }> = []
  const deltas = new ThreadDeltaStream((_id, event) => { persisted.push({ id: event.id, text: event.text }); saved += event.text.length }, () => saved)
  deltas.setLive((_thread, chunks) => sent.push({ at: Date.now(), chunks: chunks.map(chunk => ({ ...chunk })) }))
  return { deltas, persisted, sent, tick: (ms: number) => vi.advanceTimersByTimeAsync(ms) }
}
const delta = (text: string, id = 'answer'): Extract<ThreadEvent, { type: 'delta' }> => ({ type: 'delta', id, text })

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

describe('live streamed text (OXE-520)', () => {
  it('bounds pending text across interleaved messages without flushing a different conversation', () => {
    vi.useFakeTimers()
    const f = stream()
    const text = '🚀'.repeat(8192)
    f.deltas.push('other', delta('held'))
    f.deltas.push('one', delta(text, 'first'))
    expect(f.persisted).toHaveLength(0)
    f.deltas.push('one', delta(text, 'second'))
    expect(f.persisted).toEqual([{ id: 'first', text }, { id: 'second', text }])
    expect(f.deltas.has('other')).toBe(true)
    f.deltas.discard('other')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('deltas reach the window within one frame, in order, with their offset', async () => {
    vi.useFakeTimers({ now: 0 })
    const f = stream(5)
    f.deltas.push('t', delta('Hel')); f.deltas.push('t', delta('lo'))
    await f.tick(DELTA_LIVE_MS - 1)
    expect(f.sent).toEqual([])
    await f.tick(1)
    // One frame later, joined, at the offset after the 5 characters main already saved.
    expect(f.sent).toEqual([{ at: DELTA_LIVE_MS, chunks: [{ id: 'answer', at: 5, text: 'Hello' }] }])
    f.deltas.push('t', delta(' world')); f.deltas.push('t', delta('Other', 'second'))
    await f.tick(DELTA_LIVE_MS)
    expect(f.sent[1].chunks).toEqual([{ id: 'answer', at: 10, text: ' world' }, { id: 'second', at: 5, text: 'Other' }])
    // A write sends the live tail first: the window never reads text it was not sent.
    f.deltas.push('t', delta('!'))
    f.deltas.flush('t')
    expect(f.sent.at(-1)?.chunks).toEqual([{ id: 'answer', at: 16, text: '!' }])
    // A conversation held nowhere (persistedLength -1) waits for its read, as before.
    const cold = new ThreadDeltaStream(() => {}, () => -1), seen = vi.fn()
    cold.setLive(seen)
    cold.push('t', delta('x'))
    await vi.advanceTimersByTimeAsync(DELTA_PERSIST_MS)
    expect(seen).not.toHaveBeenCalled()
  })

  it('makes a new row readable on the first frame and keeps subsequent deltas batched', async () => {
    vi.useFakeTimers({ now: 0 })
    const f = stream()
    f.deltas.push('t', delta('Olá'))
    await f.tick(DELTA_LIVE_MS)
    expect(f.persisted).toEqual([{ id: 'answer', text: 'Olá' }])
    f.deltas.push('t', delta(' 🚀'))
    await f.tick(DELTA_LIVE_MS)
    expect(f.sent[1].chunks).toEqual([{ id: 'answer', at: 3, text: ' 🚀' }])
    expect(f.persisted).toHaveLength(1)
    await f.tick(DELTA_PERSIST_MS)
    expect(f.persisted).toHaveLength(2)
  })

  it('persistence keeps its batch while the window is fed every frame', async () => {
    vi.useFakeTimers({ now: 0 })
    const f = stream()
    for (let elapsed = 0; elapsed < 400; elapsed += 5) { f.deltas.push('t', delta('a')); await f.tick(5) }
    await f.tick(DELTA_PERSIST_MS)
    // 400 ms of tokens: about one write per 80 ms, and about one window update per frame.
    expect(f.persisted.length).toBeGreaterThanOrEqual(4)
    expect(f.persisted.length).toBeLessThanOrEqual(6)
    expect(f.sent.length).toBeGreaterThanOrEqual(20)
    const gaps = f.sent.slice(1).map((entry, index) => entry.at - f.sent[index].at)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(DELTA_LIVE_MS + 5)
    // Every character arrives once, in order, at contiguous offsets.
    const chunks = f.sent.flatMap(entry => entry.chunks)
    chunks.forEach((chunk, index) => { if (index) expect(chunk.at).toBe(chunks[index - 1].at + chunks[index - 1].text.length) })
    expect(chunks.map(chunk => chunk.text).join('')).toBe('a'.repeat(80))
    expect(f.persisted.map(entry => entry.text).join('')).toBe('a'.repeat(80))
  })

  it('persists the first frame with its live update and batches subsequent history writes', async () => {
    const db = openInMemoryDatabase(); databases.push(db)
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
    let emit: (event: ThreadEvent) => void = () => {}
    const factory = vi.fn(async (): Promise<AgentConversationAdapter> => ({ capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
      evidence: { transport: 'test', verified: 'fixture' },
      start: vi.fn(async (_context, listener) => { emit = listener }), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }))
    const manager = new ThreadManager(db, factory, vi.fn())
    const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex' }).thread.id
    const live: ThreadStreamChunk[] = []
    const owners: (string | undefined)[] = []
    manager.configureStream((threadId, chunks, owner) => { if (threadId === id) { live.push(...chunks); owners.push(owner) } })
    await manager.send(id, 'Explain')
    const turnKey = liveTurnKey(manager.read(id))
    vi.useFakeTimers()
    const saved = () => db.prepare("SELECT data_json FROM conversation_events WHERE thread_id = ? AND json_extract(data_json, '$.id') = 'answer'").get(id)
    emit({ type: 'delta', id: 'answer', text: 'Part one' })
    await vi.advanceTimersByTimeAsync(DELTA_LIVE_MS - 1)
    expect(saved()).toBeUndefined()
    expect(live).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(owners).toEqual([turnKey])
    expect(live).toEqual([{ id: 'answer', at: 0, text: 'Part one' }])
    expect(saved()).toMatchObject({ data_json: expect.stringContaining('Part one') })
    emit({ type: 'delta', id: 'answer', text: ', part two' })
    await vi.advanceTimersByTimeAsync(DELTA_LIVE_MS)
    expect(live.at(-1)).toEqual({ id: 'answer', at: 8, text: ', part two' })
    expect(saved()).not.toMatchObject({ data_json: expect.stringContaining('part two') })
    await vi.advanceTimersByTimeAsync(DELTA_PERSIST_MS - DELTA_LIVE_MS)
    expect(saved()).toMatchObject({ data_json: expect.stringContaining('Part one, part two') })
    vi.useRealTimers()
    await manager.stop()
  })
})
