import { expect } from 'vitest'
import { resolve } from 'node:path'
import { loadCheckpointAddon } from '../../electron/main/services/conversation/checkpoint-native'
import type { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { countLineChanges, splitLines } from '../../shared/lineDiff'

interface Images { before: string; after: string }

function compare(files: Images[]) {
  return files.map(({ before, after }) => countLineChanges(splitLines(before), splitLines(after)))
}

function report(name: string, samples: number[]) {
  samples.sort((a, b) => a - b)
  const p = (fraction: number) => Number(samples[Math.ceil(samples.length * fraction) - 1].toFixed(3))
  return { name, n: samples.length, p50ms: p(0.5), p95ms: p(0.95), maxMs: p(1) }
}

/** Verify a real daemon without the TS fallback concealing a protocol or parity failure. */
export async function checkCheckpointCounts(client: DaemonPtyClient): Promise<void> {
  const remote = (files: Images[]) => client.requestRpc<ReturnType<typeof compare>>(
    { type: 'chatBatch', operation: 'git', input: { files } }, 2000)
  const cases: Images[] = [
    { before: '', after: '' },
    { before: 'a\nb', after: 'a\nx\ny' },
    { before: 'ação🚀\r\n', after: 'ação🚀\n' },
    { before: 'a\n', after: 'a' },
    { before: 'a', after: 'x\n'.repeat(2001) },
    { before: '', after: 'x\n'.repeat(2001) },
    { before: 'a\n'.repeat(250), after: 'b\n'.repeat(250) }
  ]
  let seed = 15
  const lines = (count: number) => Array.from({ length: count }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return ['', 'abc', 'á', '\r', '🚀'][seed % 5]
  }).join('\n')
  for (let i = 1; i <= 50; i++) cases.push({ before: lines(i), after: lines(i + 5) })
  expect(await remote(cases)).toEqual(compare(cases))
  const addon = loadCheckpointAddon(resolve('out/native'))
  expect(await addon.checkpointCounts(cases)).toEqual(compare(cases))
  // Each rewrite exceeds the edit limit. It must not exhaust the shared
  // search budget and force a synchronous fallback for the trailing edit.
  const rewrites = [
    ...Array.from({ length: 3 }, () => ({ before: 'x\n'.repeat(1001), after: 'y\n'.repeat(1001) })),
    { before: 'ação\r\n', after: '🚀\n' }
  ]
  const rewritten = compare(rewrites)
  expect(rewritten).toEqual([null, null, null, { additions: 1, deletions: 1 }])
  expect(await remote(rewrites)).toEqual(rewritten)
  expect(await addon.checkpointCounts(rewrites)).toEqual(rewritten)
  expect(await addon.checkpointCounts([])).toEqual([])
  expect(() => addon.checkpointCounts(Array(65).fill(cases[0]))).toThrow()
  await expect(addon.checkpointCounts([{ before: '\n'.repeat(131072), after: '' }])).rejects.toThrow()
  if (process.env.OXE_BENCH_CHAT !== '1') return

  const normal = Array.from({ length: 32 }, (_, index) => ({
    before: 'line\n'.repeat(500) + 'before' + index,
    after: 'line\n'.repeat(500) + 'after' + index
  }))
  // Same lines in a different order force a nontrivial Myers frontier.
  const reordered = [{ before: 'a\n'.repeat(350) + 'b\n'.repeat(350), after: 'b\n'.repeat(350) + 'a\n'.repeat(350) }]
  const small = [cases[1]]
  const single = [normal[0]]
  const large = [{ before: 'a\n'.repeat(20000), after: 'a\n'.repeat(19999) + 'x' }]
  for (const [name, files] of Object.entries({ small, single, normal, reordered, large, rewrites })) {
    const times = [[], [], []] as number[][]
    const expected = compare(files)
    for (let i = -6; i < 60; i++) {
      for (let j = 0; j < 3; j++) {
        const variant = (i + 6 + j) % 3
        const start = performance.now()
        const result = variant === 0 ? compare(files) : variant === 1 ? await remote(files) : await addon.checkpointCounts(files)
        const elapsed = performance.now() - start
        expect(result).toEqual(expected)
        if (i >= 0) times[variant].push(elapsed)
      }
    }
    console.log('checkpoint', name, JSON.stringify(times.map((values, i) => report(['ts', 'rpc', 'node'][i], values))))
  }
}
