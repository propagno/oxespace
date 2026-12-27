// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { expect, it } from 'vitest'
import { THREAD_PROVIDERS } from '../../shared/threadProviders'
import { markChat, markConnection, markProvider, observeLaunch, traceConnection } from '../../electron/main/services/conversation/chat-timing'

it('correlates concurrent launches without thread data and ignores late completions', () => {
  const records: unknown[] = []
  const stream = channel('oxespace.chat.launch')
  const capture = (record: unknown) => { records.push(record) }
  stream.subscribe(capture)
  try {
    const first = observeLaunch(), second = observeLaunch()
    first('prepared')
    second('failed')
    first('persisted')
    first('acknowledged')
    second('checked')
    const sample = (id: number, sequence: number, stage: string) => ({ id, sequence, stage, elapsedMs: expect.any(Number) })
    expect(records).toEqual([sample(1, 1, 'prepared'), sample(2, 1, 'failed'), sample(1, 2, 'persisted'), sample(1, 3, 'acknowledged')])
  } finally {
    stream.unsubscribe(capture)
  }
})

it('separates interleaved connection phases and ignores detached or cancelled work', async () => {
  const records: Array<{ id: number; stage: string; sequence: number }> = []
  const stream = channel('oxespace.chat.launch')
  const capture = (value: unknown) => { records.push(value as typeof records[number]) }
  stream.subscribe(capture)
  try {
    const first = observeLaunch('codex'), second = observeLaunch('claude')
    const connecting = traceConnection(first, async () => {
      markConnection('factoryStart')
      await Promise.resolve()
      markConnection('factoryEnd')
      markChat('initializing')
    })
    const sending = traceConnection(second, async () => {
      markConnection('spawnStart')
      markConnection('spawnReturn')
      await Promise.resolve()
      second('cancelled')
      markChat('initialized')
    })
    markChat('session')
    await Promise.all([connecting, sending])
    first('acknowledged')
    const ids = [...new Set(records.map(r => r.id))]
    expect(ids).toHaveLength(2)
    const phases = ids.map(id => records.filter(r => r.id === id).map(r => [r.sequence, r.stage]))
    expect(phases).toEqual([
      [[1, 'factoryStart'], [2, 'factoryEnd'], [3, 'initializing'], [4, 'acknowledged']],
      [[1, 'spawnStart'], [2, 'spawnReturn'], [3, 'cancelled']]
    ])
  } finally {
    stream.unsubscribe(capture)
  }
})

it('measures only the first response of each adapter after send, including reuse', () => {
  const records: unknown[] = []
  const stream = channel('oxespace.chat.provider')
  const capture = (record: unknown) => { records.push(record) }
  stream.subscribe(capture)
  try {
    const adapters = THREAD_PROVIDERS.map(provider => ({ provider, adapter: { secret: 'private' } }))
    for (let round = 0; round < 2; round++) {
      for (const { provider, adapter } of adapters) {
        const observe = observeLaunch(provider)
        observe('connected', adapter)
        markProvider(adapter, 'delta')
        markProvider(adapter, 'turnRequest')
        observe('acknowledged')
      }
      for (const { adapter } of [...adapters].reverse()) {
        markProvider(adapter, 'delta')
        markProvider(adapter, 'delta')
      }
    }
    const expected = [...THREAD_PROVIDERS].reverse().map(provider => ({
      provider, id: expect.any(Number), localMs: expect.any(Number), firstDeltaMs: expect.any(Number)
    }))
    expect(records).toEqual([...expected, ...expected])
    expect(new Set(records.map(record => (record as { id: number }).id)).size).toBe(records.length)
  } finally {
    stream.unsubscribe(capture)
  }
})
