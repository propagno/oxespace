import { expect, it } from 'vitest'
import { topRankedPaths } from '../../src/utils/fuzzy'

it('matches stable sorting at picker boundaries including ties, exclusions and late matches', () => {
  const paths = Array.from({ length: 2000 }, (_, i) => '🚀/'.repeat(i % 9) + i)
  paths.push('1', '1', 'á', '0')
  const rank = (path: string) => path.charCodeAt(path.length - 1) % 7 - 1
  for (const shortest of [false, true]) {
    const sorted = paths.filter(path => rank(path) >= 0)
      .sort((a, b) => rank(a) - rank(b) || (shortest ? a.length - b.length : 0))
    for (const n of [-1, 0, 1, 8, 15, 64, 65, 5000]) {
      expect(topRankedPaths(paths, n, rank, shortest)).toEqual(sorted.slice(0, n))
    }
  }
})

it.runIf(process.env.OXE_PICKER_BENCH === '1')('measures ranking 50000 matching paths', () => {
  const paths = Array.from({ length: 50000 }, (_, i) => 'src/' + 'd/'.repeat(i % 8) + i + '.ts')
  const rank = (path: string) => path.length % 5
  function measure(fn: () => string[]) {
    const times: number[] = []
    for (let i = 0; i < 55; i++) {
      const start = performance.now()
      const matches = fn()
      if (i >= 5) times.push(performance.now() - start)
      expect(matches).toHaveLength(8)
    }
    times.sort((a, b) => a - b)
    return { p50: times[24], p95: times[47] }
  }
  const before = measure(() => paths.map(path => ({ path, value: rank(path) }))
    .sort((a, b) => a.value - b.value || a.path.length - b.path.length).slice(0, 8).map(item => item.path))
  const after = measure(() => topRankedPaths(paths, 8, rank, true))
  console.info({ before, after })
})
