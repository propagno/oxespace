// node --experimental-strip-types scripts/bench-oxechat-live.mjs [baseline.ts]
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { applyTails } from '../src/store/threadLiveStream.ts'

const variants = [['candidate', applyTails]]
if (process.argv[2]) variants.unshift(['baseline', (await import(pathToFileURL(process.argv[2]).href)).applyTails])
for (const count of [100, 1000, 10000, 50000]) {
  const events = Array.from({ length: count }, (_, i) => ({
    type: 'message', role: i % 2 ? 'assistant' : 'user', id: String(i), text: 'abc'
  }))
  const id = String(count - 1)
  const tails = new Map([[id, { start: 3, text: '🚀' }]])
  const history = { events }
  const samples = new Map(variants.map(([name]) => [name, []]))
  for (let round = 0; round < 350; round++) {
    for (const [name, apply] of variants.reverse()) {
      const start = performance.now()
      const result = apply(history, tails)
      const elapsed = performance.now() - start
      assert.equal(result.snapshot.events.at(-1).text, 'abc🚀')
      assert.equal(result.snapshot.events[0], events[0])
      assert.equal(events.at(-1).text, 'abc')
      if (round >= 50) samples.get(name).push(elapsed)
    }
  }
  for (const [name, times] of samples) {
    times.sort((a, b) => a - b)
    console.log(JSON.stringify({ count, name, n: times.length, p50ms: times[149], p95ms: times[284] }))
  }
}
