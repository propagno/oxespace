import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { killApp } from '../helpers/perf-harness'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { createPerfProfile } from '../helpers/perf-profile'

// Compare the whole first run with a restart, including Chromium caches and
// SQLite. Do not attribute the difference to migrations alone or pool it with
// the fresh-profile release gate.
test('diagnostic: first launch and reopen of the same packaged profile', async () => {
  test.skip(process.env.OXE_BOOT_REOPEN !== '1', 'Opt in with OXE_BOOT_REOPEN')
  if (!packagedExecutable()) throw Error('Use an inspection copy of the package')
  test.setTimeout(90_000)
  const profile = createPerfProfile()
  const database = join(profile.root, 'oxespace.sqlite3')
  let safeToRemove = true
  try {
    for (const reopen of [false, true]) {
      expect(existsSync(database)).toBe(reopen)
      safeToRemove = false
      const app = await launchForPerf({
        ...process.env, OXESPACE_DB_PATH: database, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0'
      })
      const child = app.process()
      try {
        const page = await app.firstWindow()
        await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
        const measures = () => app.evaluate(() => Object.fromEntries(
          performance.getEntriesByType('measure')
            .filter(e => ['oxe:app-ready', 'oxe:database', 'oxe:ipc-handlers', 'oxe:ready-to-show', 'oxe:interactive'].includes(e.name))
            .map(e => [e.name, e.duration])
        ))
        await expect.poll(measures).toHaveProperty('oxe:interactive')
        const timings = await measures()
        expect(timings['oxe:database']).toBeGreaterThan(0)
        console.log('[startup-profile]', JSON.stringify({ reopen, timings }))
      } finally {
        await killApp(app, child.pid)
        safeToRemove = child.exitCode !== null || child.signalCode !== null
      }
      expect(child.exitCode, 'clean exit before reusing the profile').toBe(0)
    }
  } finally {
    if (safeToRemove) await profile.dispose()
  }
})
