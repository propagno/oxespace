// PROOF ONLY (Lane T, OXE-574): runs tests/process-tree.test.ts again and again, each time in a fresh vitest process with
// a pid of its own, as the unit shards do; every run must pass. Removed before merge.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

const RUNS = 40

test(`tests/process-tree.test.ts passes ${RUNS} times in ${RUNS} fresh vitest processes`, async () => {
  test.setTimeout(40 * 60_000)
  const vitest = join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs')
  const failed: number[] = []
  for (let run = 1; run <= RUNS; run++) {
    const result = spawnSync(process.execPath, [vitest, 'run', 'tests/process-tree.test.ts', '--project', 'node', '--reporter=dot', '--retry=0'], {
      cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, CI: 'true' }, timeout: 5 * 60_000
    })
    const out = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const summary = out.split(/\r?\n/).filter(line => /Tests\s+\d|FAIL|AssertionError/.test(line)).map(line => line.trim()).join(' | ')
    console.log(`[process-tree-repeat] ${process.platform} run ${run}: exit ${result.status} · ${summary}`)
    if (result.status !== 0) failed.push(run)
  }
  expect(failed, 'runs that failed').toEqual([])
})
