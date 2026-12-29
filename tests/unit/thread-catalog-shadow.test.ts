// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { expect, it } from 'vitest'
import {
  CatalogReplica, ThreadCatalogObserver, ThreadCatalogShadow, threadRow, type CatalogRow
} from '../../electron/main/services/conversation/thread-catalog-shadow'
import type { ConversationThread } from '../../shared/types/thread'

function thread(id: string): ConversationThread {
  return {
    id, projectId: 'p', workspaceId: 'w', generation: 1, status: 'idle', pinned: false,
    title: 'sensitive', rootPath: 'sensitive', nativeSessionId: 'sensitive', updatedAt: 1, createdAt: 1, provider: 'claude'
  } as ConversationThread
}
const row = (id: string) => threadRow(thread(id))
const context = () => {
  const sender = { mainFrame: {}, isDestroyed: () => false }
  return { sender, senderFrame: sender.mainFrame }
}

it('keeps list filters local, rejects out-of-scope data and preserves authoritative ordering', () => {
  const model = new ThreadCatalogShadow('host')
  const replica = new CatalogReplica()
  const [a, b, c] = ['a', 'b', 'c'].map(row)
  model.observe([a, b])
  expect(replica.apply(model.recover())).toBe(true)
  const first = model.cursor()
  expect(() => model.observe([a], ['b'])).toThrow()
  expect(() => model.observe([a, a])).toThrow()
  expect(() => model.observe([{ ...a, id: '' }])).toThrow()
  expect(() => model.observe(Array(2049).fill(c))).toThrow()
  expect(() => model.observe([], Array(65).fill('x'))).toThrow()
  expect(() => model.observe([{ ...a, id: 'x'.repeat(257) }])).toThrow()
  expect(model.cursor()).toEqual(first)
  model.observe([c], ['c'])
  model.observe([], ['b'])
  expect(replica.apply(model.recover(replica.cursor))).toBe(true)
  expect(replica.list()).toEqual([a, c])
  model.observe([c, a])
  const afterOrder = model.cursor()
  model.observe([c, a])
  expect(model.cursor()).toEqual(afterOrder)
  expect(replica.apply(model.recover(replica.cursor))).toBe(true)
  expect(replica.list()).toEqual([c, a])
  expect(JSON.stringify(model.recover())).not.toContain('sensitive')
})

it('applies only complete, ordered deltas and cannot revive deleted records from stale reads or another host', () => {
  const model = new ThreadCatalogShadow('host')
  const replica = new CatalogReplica()
  model.observe([row('a')])
  const old = model.recover()
  replica.apply(old)
  model.observe([row('b')])
  model.observe([])
  const batch = model.recover(replica.cursor)
  if (batch.kind !== 'replay') throw Error('replay expected')
  expect(replica.apply({ kind: 'replay', changes: [...batch.changes].reverse() })).toBe(false)
  expect(replica.apply({ kind: 'replay', changes: [batch.changes[0], { ...batch.changes[1], base: 18 }] })).toBe(false)
  expect(replica.list()).toEqual([row('a')])
  expect(replica.apply(batch)).toBe(true)
  expect(replica.apply(old)).toBe(false)
  expect(replica.apply(batch)).toBe(true)
  for (const host of ['host', 'next-host']) {
    const next = new ThreadCatalogShadow(host)
    next.observe([row('foreign')])
    expect(next.recover(replica.cursor).kind).toBe('reset')
    expect(replica.apply(next.recover())).toBe(false)
  }
  expect(replica.list()).toEqual([])
})

it('resets on journal expiry by time, bytes or count and rejects invalid cursor positions', () => {
  let now = 1
  const model = new ThreadCatalogShadow('host', () => now)
  const first = model.cursor()
  model.observe([row('a')])
  for (const position of [0.5, NaN, -1, 90]) expect(model.recover({ ...first, position }).kind).toBe('reset')
  now += 30_000
  expect(model.recover(first).kind).toBe('reset')
  const second = model.cursor()
  for (let i = 0; i < 129; i++) model.observe([row(String(i))])
  expect(model.recover(second).kind).toBe('reset')
  const beforeLarge = model.cursor()
  model.observe(Array.from({ length: 1300 }, (_, i) => row(String(i).padEnd(224, 'x'))))
  expect(model.recover(beforeLarge).kind).toBe('reset')
})

it('discards a stale frame, a changed authority, oversized data and independent shell scopes without leaking content', () => {
  const samples: unknown[] = []
  const observer = new ThreadCatalogObserver()
  const trace = channel('oxespace.chat.catalog')
  const record = (x: unknown) => { samples.push(x) }
  trace.subscribe(record)
  try {
    const a = context(), b = context()
    const t = thread('sensitive')
    observer.threads(a, [t], [t.id])
    expect(samples).toHaveLength(0)
    observer.threads(a, [t])
    observer.threads(a, [t], [t.id])
    observer.threads(b, [t])
    observer.threads(a, [{ ...t, generation: 2 }])
    observer.threads(a, [{ ...t, generation: 2, accountId: 'sensitive' }])
    expect(samples.map(x => (x as { reset: boolean }).reset)).toEqual([true, false, true, true, true])
    const job = { id: 'j', startedBy: 'agent' as const, since: 1, state: 'running' as const, command: 'sensitive', tail: ['sensitive'], canStop: false }
    observer.background(a, 't1', [job])
    observer.background(a, 't2', [job, { ...job, startedBy: 'oxespace' }])
    observer.background(a, 't1', [{ ...job, state: 'stopped' }])
    expect(samples.slice(-3).map(x => (x as { reset: boolean }).reset)).toEqual([true, true, false])
    expect(samples.at(-2)).toMatchObject({ equal: true, count: 2 })
    expect(JSON.stringify(samples)).not.toContain('sensitive')
    observer.background(a, 't1', Array(129).fill(job))
    expect(samples.at(-1)).toEqual({ kind: 'shell', discarded: true })
    observer.threads(b, [t])
    expect(samples.at(-1)).toMatchObject({ reset: false })
    a.sender.mainFrame = {}
    const count = samples.length
    observer.threads(a, [t])
    expect(samples).toHaveLength(count)
    observer.threads({ ...a, senderFrame: a.sender.mainFrame }, [t])
    expect(samples.at(-1)).toMatchObject({ reset: true })
    observer.stop()
    observer.threads(b, [t])
    expect(samples).toHaveLength(count + 1)
  } finally { trace.unsubscribe(record) }
})

it('recovers 1000 changes on 100 threads despite dropped and duplicated updates', () => {
  const model = new ThreadCatalogShadow('host')
  const replica = new CatalogReplica()
  const rows: CatalogRow[] = Array.from({ length: 100 }, (_, i) => row('t-' + i))
  model.observe(rows)
  replica.apply(model.recover())
  let recoveryBytes = 0, fetchedBytes = 0, replayBytes = 0
  for (let i = 0; i < 1000; i++) {
    const index = i * 17 % rows.length
    const updated = { ...row(rows[index].id), updatedAt: i + 2 }
    rows[index] = updated
    if (i % 10 === 0) {
      rows.unshift(...rows.splice(index, 1))
      model.observe(rows)
    } else model.observe([updated], [updated.id])
    // Compare like-for-like projected reads before injecting lost updates.
    fetchedBytes += Buffer.byteLength(JSON.stringify(i % 10 === 0 ? rows : [updated]))
    const cursor = model.cursor()
    replayBytes += Buffer.byteLength(JSON.stringify(model.recover({ ...cursor, position: cursor.position - 1 })))
    if (i % 7 === 0) continue
    const batch = model.recover(replica.cursor)
    recoveryBytes += Buffer.byteLength(JSON.stringify(batch))
    if (!replica.apply(batch) || !replica.apply(batch) || JSON.stringify(replica.list()) !== JSON.stringify(rows)) throw Error('divergence at ' + i)
  }
  expect(replica.list()).toEqual(rows)
  console.info('[catalog] synthetic bytes', { fetchedBytes, replayBytes, recoveryBytes })
})
