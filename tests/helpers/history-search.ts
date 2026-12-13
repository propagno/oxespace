import { expect } from 'vitest'
import type { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { compileDebugFilter, debugFilterTerms, summarizeThreadEvent } from '../../shared/threadDebug'
import type { ThreadEvent } from '../../shared/types/thread'

function refine(rows: string[], filter: string, indices?: number[]): number[] {
  const keep = compileDebugFilter(filter)
  const result: number[] = []
  const length = indices?.length ?? rows.length
  for (let i = 0; i < length; i++) {
    const index = indices?.[i] ?? i
    const event = JSON.parse(rows[index]) as ThreadEvent
    const summary = summarizeThreadEvent(event)
    const search = [event.type, summary.label, summary.state ?? '', summary.text].join('\n').slice(0, 100000).toLowerCase()
    if (keep({ search, createdAt: 1000 })) result.push(index)
  }
  return result
}

/** Exercise the native branch directly. A silent transport fallback must not pass this test. */
export async function verifyHistorySearch(client: DaemonPtyClient): Promise<void> {
  const remote = async (rows: string[], filter: string) => {
    const input = { ...debugFilterTerms(filter), rows }
    const result = await client.requestRpc<{ version: number; candidates: number[] }>({ type: 'chatBatch', operation: 'history', input }, 2000)
    expect(result.version).toBe(1)
    return result.candidates
  }
  const rows = [
    { type: 'message', role: 'user', text: 'AÇÃO\u00a0  rápida' },
    { type: 'message', role: 'assistant', text: 'ok' },
    { type: 'tool', name: 'Bash', state: 'failed', detail: 'npm run lint', output: 'unused variable' },
    { type: 'reasoning', text: 'a'.repeat(170) },
    { type: 'delta', text: 'next' },
    { type: 'completed', status: 'completed' },
    { type: 'message', role: 'assistant', text: '🚀 hello' }
  ].map(value => JSON.stringify(value))
  for (const filter of ['ação rápida', 'failed, !lint', 'unused variable', '…', '!user', 'delta', '🚀', 'hello, !tool, before:2020']) {
    const candidates = await remote(rows, filter)
    expect(refine(rows, filter, candidates)).toEqual(refine(rows, filter))
  }
  expect(await remote(rows, 'missing')).toEqual([5, 6])
  if (process.env.OXE_BENCH_CHAT !== '1') return
  const events = Array.from({ length: 3000 }, (_, i) => rows[i % 500 === 0 ? 2 : 1])
  const filter = 'unused variable'
  const expected = refine(events, filter)
  const samples = { ts: [] as number[], rpc: [] as number[] }
  for (let i = -2; i < 20; i++) {
    for (const local of [i % 2 === 0, i % 2 !== 0]) {
      const start = performance.now()
      const found = refine(events, filter, local ? undefined : await remote(events, filter))
      const elapsed = performance.now() - start
      expect(found).toEqual(expected)
      if (i >= 0) (local ? samples.ts : samples.rpc).push(elapsed)
    }
  }
  for (const [variant, times] of Object.entries(samples)) {
    times.sort((a, b) => a - b)
    console.log('history search', variant, { rows: events.length, n: times.length, p50ms: times[9], p95ms: times[18] })
  }
}
