// @vitest-environment node
// Opt-in component replay. Includes main-process batching, excludes IPC, painting and inference.
import { expect, it, vi } from 'vitest'
import { setTimeout as sleep } from 'node:timers/promises'
import { ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'

vi.mock('../../electron/main/services/conversation/rust-chat', () => ({
  rustChatEnabled: () => false
}))

const enabled = process.env.OXE_STREAM_REPLAY === '1'
const durations = [5, 10] as const

it.skipIf(!enabled).each(durations)('keeps ordered live and persisted UTF-16 tails for %i concurrent conversations', async count => {
  const seconds = Number(process.env.OXE_REPLAY_SECONDS ?? (count === 5 ? 180 : 300))
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw Error('Invalid replay duration')
  const threads = Array.from({ length: count }, (_, index) => String(index))
  const states = new Map(threads.map(id => [id, {
    live: '', stored: '', expected: '', next: 0, offsets: [] as number[], starts: [] as number[]
  }]))
  const waits: number[] = []
  let invalid = false
  let persisted = 0
  let frames = 0
  const stream = new ThreadDeltaStream((thread, event, generation) => {
    const state = states.get(thread)!
    if (generation !== 1 || event.id !== 'same-id') invalid = true
    state.stored += event.text
    persisted++
  }, thread => states.get(thread)!.stored.length)
  stream.setLive((thread, chunks) => {
    const state = states.get(thread)!
    const now = performance.now()
    frames++
    for (const part of chunks) {
      if (part.at !== state.live.length || part.id !== 'same-id') invalid = true
      state.live += part.text
      while (state.next < state.offsets.length && state.offsets[state.next] <= state.live.length) {
        waits.push(now - state.starts[state.next++])
      }
    }
  })
  const cpu = process.cpuUsage()
  const start = performance.now()
  let peakRSS = process.memoryUsage.rss()
  try {
    for (let index = 0; index < seconds * 30; index++) {
      const due = start + index * 1000 / 30
      const delay = due - performance.now()
      if (delay > 0) await sleep(delay)
      for (const thread of threads) {
        const state = states.get(thread)!
        const text = thread + '·' + index + '🚀ç '
        state.expected += text
        state.starts.push(performance.now())
        state.offsets.push(state.expected.length)
        stream.push(thread, { type: 'delta', id: 'same-id', text }, 1)
      }
      if (index % 30 === 0) peakRSS = Math.max(peakRSS, process.memoryUsage.rss())
    }
    await sleep(50)
    stream.flushAll()
    const elapsed = performance.now() - start
    const usage = process.cpuUsage(cpu)
    expect(invalid).toBe(false)
    for (const s of states.values()) {
      expect(s.stored === s.expected).toBe(true)
      expect(s.live === s.expected).toBe(true)
    }
    expect(waits.length).toBe(seconds * 30 * count)
    waits.sort((a, b) => a - b)
    const p = (q: number) => waits[Math.ceil(waits.length * q) - 1]
    console.log(JSON.stringify({ count, seconds, elapsed, fragments: waits.length, frames, persisted,
      p50: p(.5), p95: p(.95), p99: p(.99), peakRSS, cpuMs: (usage.user + usage.system) / 1000 }))
  } finally {
    for (const id of threads) stream.discard(id)
  }
}, 360_000)
