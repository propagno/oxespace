import { expect } from 'vitest'
import type { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { checkCheckpointCounts } from './checkpoint-counts'
import { verifyHistorySearch } from './history-search'

export async function checkChatWaves(client: DaemonPtyClient) {
  const events = Array.from({ length: 512 }, (_, i) => ({ id: 'a', at: i * 3, text: '🚀a' }))
  const text = '🚀é漢字'.repeat(12000)
  const batch = (operation: 'events' | 'text', input: unknown) =>
    client.requestRpc({ type: 'chatBatch', operation, input }, 3000)
  expect(await batch('events', events)).toEqual([{ id: 'a', at: 0, text: '🚀a'.repeat(512) }])
  // Interleave streams with the same UTF-16 offsets. Neither ordering nor
  // message identity may change across the native transport.
  for (const count of [2, 4, 8, 16]) {
    const mixed = Array.from({ length: 4096 }, (_, i) => ({
      id: String(i % count), at: Math.floor(i / count) * 3, text: 'é🚀'
    }))
    expect(await batch('events', mixed)).toEqual(mixed)
  }
  await expect(batch('events', [{ id: 'a', at: -1, text: 'bad' }])).rejects.toThrow()
  for (const tail of [true, false]) {
    for (const maxBytes of [0, 1, 3, 4, 5, 10001, 160000]) {
      const bytes = Buffer.from(text)
      const part = tail ? bytes.subarray(Math.max(0, bytes.length - maxBytes)) : bytes.subarray(0, maxBytes)
      const expected = part.toString().replace(tail ? /^�+/ : /�+$/, '')
      expect(await batch('text', { text, maxBytes, tail })).toEqual({
        text: expected, bytes: Buffer.byteLength(expected), truncated: maxBytes < bytes.length
      })
    }
  }
  await checkCheckpointCounts(client)
  await verifyHistorySearch(client)
  const full = await client.getResourceUsage()
  const scoped = await client.getResourceUsage([])
  const owned = await client.getResourceUsage([process.pid])
  expect(scoped.samples?.some(p => p.pid === process.pid)).toBe(false)
  expect(scoped.samples?.some(p => p.pid === scoped.daemonPid)).toBe(true)
  expect(owned.samples?.some(p => p.pid === process.pid)).toBe(true)
  if (process.env.OXE_BENCH_CHAT !== '1') return
  console.log('Resource bytes', JSON.stringify(full).length, JSON.stringify(owned).length)
  for (const operation of ['events', 'text'] as const) {
    const input = operation === 'events' ? events : { text, maxBytes: 8192, tail: true }
    const local: number[] = [], remote: number[] = []
    for (let i = 0; i < 32; i++) {
      const start = performance.now()
      const baseline = operation === 'events' ? events.map(e => e.text).join('') : Buffer.from(text).subarray(-8192).toString().replace(/^�+/, '')
      const middle = performance.now()
      const result = await batch(operation, input) as { text: string } | { text: string }[]
      const end = performance.now()
      expect(Array.isArray(result) ? result[0].text : result.text).toBe(baseline)
      if (i > 1) { local.push(middle - start); remote.push(end - middle) }
    }
    for (const [name, values] of [['JS', local], ['RPC', remote]] as const) {
      values.sort((a, b) => a - b)
      console.log(operation, name, 'n=30 p50/p95', values[14], values[28])
    }
  }
}
