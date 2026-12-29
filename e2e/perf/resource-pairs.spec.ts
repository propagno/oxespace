import { expect, test } from '@playwright/test'
import { mkdtempSync, realpathSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { killApp } from '../helpers/perf-harness'
import { launchForPerf } from '../helpers/perf-launch'

// Manual, serial comparison of two instrumented packages. No accounts, workspace,
// test server or copied profile. Keep each observation even when the next run fails.
const builds = [process.env.OXE_RESOURCE_CONTROL, process.env.OXE_RESOURCE_CANDIDATE] as const

async function observe(executable: string) {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-resource-pair-')))
  const app = await launchForPerf({
    ...process.env, OXESPACE_DB_PATH: join(profile, 'oxespace.sqlite3'),
    OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0'
  })
  const pid = app.process().pid
  try {
    const page = await app.firstWindow()
    // Playwright may launch a cmd.exe wrapper on Windows.
    const details = await app.evaluate(({ app }) => ({
      profile: app.getPath('userData'), version: app.getVersion(), exe: app.getPath('exe')
    }))
    expect(realpathSync.native(details.exe)).toBe(executable)
    expect(realpathSync.native(details.profile)).toBe(profile)
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const measures = () => app.evaluate(() => Object.fromEntries(performance.getEntriesByType('measure')
      .filter(m => m.name.startsWith('oxe:')).map(m => [m.name, Math.round(m.duration)])))
    await expect.poll(measures).toHaveProperty('oxe:interactive')
    const startup = await measures()
    await page.waitForTimeout(5000)
    const read = () => page.evaluate(async () => {
      const s = await window.oxe.diagnostics.resourceUsage?.()
      if (!s) throw new Error('Missing resource sample')
      return {
        partial: s.partial, processes: s.processes, rss: s.memoryBytes,
        privateResident: s.privateResidentBytes ?? null, pss: s.pssBytes ?? null,
        available: s.availableMemory,
        groups: s.groups.map(g => ({ kind: g.kind, count: g.processes, rss: g.memoryBytes }))
      }
    })
    // An empty profile may briefly probe installed CLIs. Do not compare a
    // transient agent tree against an already settled window.
    const settled = (s: Awaited<ReturnType<typeof read>>) =>
      !s.partial && !s.groups.some(g => g.kind === 'agent' || g.kind === 'job' || g.kind === 'mcp')
    let sample = await read()
    const first = sample
    for (let i = 0; !settled(sample) && i < 5; i++) {
      await page.waitForTimeout(2000)
      sample = await read()
    }
    if (!settled(sample)) console.log('[resource-unsettled]', JSON.stringify({ version: details.version, first, sample }))
    expect(settled(sample), 'Empty profile did not settle').toBe(true)
    expect(sample.processes).toBeGreaterThan(0)
    expect(sample.groups.reduce((n, g) => n + g.rss, 0)).toBe(sample.rss)
    return { version: details.version, startup, first, ...sample }
  } finally {
    await killApp(app, pid)
  }
}

// Keep the pair as the unit of retry. A single failed observation invalidates both sides.
for (let pair = 1; pair <= 5; pair++) {
  test(`fresh packaged startup and resource footprint, pair ${pair}`, async () => {
    const [control, candidate] = builds
    if (!control || !candidate) return test.skip(true, 'Provide two packaged test copies')
    const paths = [control, candidate].map(path => realpathSync.native(path))
    expect(paths[0]).not.toBe(paths[1])
    const previous = process.env.OXESPACE_PACKAGED_EXECUTABLE
    try {
      for (const index of pair % 2 ? [0, 1] : [1, 0]) {
        await expect.poll(freemem, {
          message: 'Not enough free RAM to start the next package', timeout: 45_000, intervals: [3000]
        }).toBeGreaterThanOrEqual(3 * 1024 ** 3)
        process.env.OXESPACE_PACKAGED_EXECUTABLE = paths[index]
        const result = await observe(paths[index])
        console.log('[resource-pair]', JSON.stringify({ pair, index, ...result }))
        expect(result.partial, 'Partial process inventory cannot be compared').toBe(false)
      }
    } finally {
      if (previous === undefined) delete process.env.OXESPACE_PACKAGED_EXECUTABLE
      else process.env.OXESPACE_PACKAGED_EXECUTABLE = previous
    }
  })
}
