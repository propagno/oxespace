import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killApp } from '../helpers/perf-harness'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { earlyMeasures, serviceMeasures, serviceWaits, verifyEarlyStartup } from './startup-phases'

// Exercise the actual bootstrap and IPC. Keep profiles synthetic and never open
// an agent, even when the host has a signed-in CLI.
test('workspace phases on first launch, 30 projects and one unavailable root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-workspace-phases-'))
  const folders = Array.from({ length: 30 }, (_, i) => join(root, 'project-' + i))
  for (const scenario of ['fresh', 'registered', 'unavailable']) {
    if (scenario === 'unavailable') renameSync(folders[0], join(root, 'moved'))
    const app = await launchForPerf({
      ...process.env, OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
      OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0'
    })
    try {
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
      // Native test launches must exercise the same readiness barrier as the package.
      if (!process.env.ELECTRON_RENDERER_URL) {
        expect(await page.evaluate(() => window.oxe.app.waitForStartup)).toBe(true)
      }
      const read = () => app.evaluate(() => performance.getEntriesByType('measure')
        .filter(m => m.name.startsWith('oxe:workspace-') || m.name === 'oxe:interactive')
        .map(m => ({ phase: m.name.slice(4), start: m.startTime, ms: m.duration })))
      await expect.poll(async () => (await read()).some(m => m.phase === 'interactive')).toBe(true)
      const measures = await read()
      if (process.env.OXE_BOOT_PAINT === '1') {
        // Keep the process and renderer on a single time axis. Chromium can
        // paint the splash before React commits, so count those independently.
        await expect.poll(() => page.evaluate(() => performance.getEntriesByType('paint')
          .some(entry => entry.name === 'first-contentful-paint'))).toBe(true)
        // The manager can finish after the first frame. Only the diagnostic
        // probe waits, outside the app's startup timings.
        await expect.poll(() => app.evaluate(() => performance.getEntriesByName('oxe:thread-manager-create').length)).toBe(1)
        const main = await app.evaluate((_, names) => ({
          origin: performance.timeOrigin,
          phases: performance.getEntriesByType('measure')
            .filter(entry => names.includes(entry.name))
            .map(entry => ({ phase: entry.name, start: entry.startTime, ms: entry.duration }))
        }), [
          ...earlyMeasures, ...serviceMeasures, 'oxe:database', 'oxe:core-imports', 'oxe:media-imports', 'oxe:thread-runtime-import',
          'oxe:thread-manager-create', 'oxe:ipc-handlers', 'oxe:interactive'
        ])
        const allowLegacy = Boolean(packagedExecutable()) && process.env.OXE_BOOT_REQUIRE_PHASES !== '1'
        const preReady = verifyEarlyStartup(main.phases, allowLegacy)
        const renderer = await page.evaluate(origin => {
          const navigation = performance.timeOrigin - origin
          const [navigationEntry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
          const scripts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter(entry => entry.initiatorType === 'script')
          return {
            navigation,
            // file: can omit resource entries. Keep document milestones on
            // the same process clock as main, without logging the URL.
            responseStart: navigation + navigationEntry.responseStart,
            responseEnd: navigation + navigationEntry.responseEnd,
            domInteractive: navigation + navigationEntry.domInteractive,
            domContentLoaded: navigation + navigationEntry.domContentLoadedEventEnd,
            scripts: scripts.map(entry => ({ start: navigation + entry.startTime, end: navigation + entry.responseEnd })),
            phases: performance.getEntriesByType('measure')
              .filter(entry => ['oxe:navigation-to-entry', 'oxe:restore-sidebar', 'oxe:entry-to-render', 'oxe:i18n', 'oxe:view-chunks', 'oxe:service-readiness'].includes(entry.name))
              .map(entry => ({ phase: entry.name, start: navigation + entry.startTime, ms: entry.duration })),
            marks: [...performance.getEntriesByType('paint'), ...performance.getEntriesByName('oxe:first-commit')]
              .map(entry => ({ phase: entry.name, start: navigation + entry.startTime }))
          }
        }, main.origin)
        expect(main.phases.map(entry => entry.phase)).toEqual(expect.arrayContaining(['oxe:database', 'oxe:core-imports', 'oxe:media-imports']))
        const runtime = main.phases.find(entry => entry.phase === 'oxe:thread-runtime-import')
        const manager = main.phases.find(entry => entry.phase === 'oxe:thread-manager-create')
        if (!runtime || !manager) throw Error('Missing conversational startup measurements')
        expect(manager.start).toBeGreaterThanOrEqual(runtime.start + runtime.ms)
        expect(renderer.responseStart).toBeGreaterThanOrEqual(renderer.navigation)
        expect(renderer.responseEnd).toBeGreaterThanOrEqual(renderer.responseStart)
        expect(renderer.domInteractive).toBeGreaterThanOrEqual(renderer.responseEnd)
        expect(renderer.domContentLoaded).toBeGreaterThanOrEqual(renderer.domInteractive)
        expect(renderer.phases.map(entry => entry.phase)).toEqual(expect.arrayContaining(['oxe:i18n', 'oxe:view-chunks', 'oxe:service-readiness']))
        // A previous package may predate this diagnostic.
        const restore = renderer.phases.find(entry => entry.phase === 'oxe:restore-sidebar')
        if (restore) {
          const entry = renderer.phases.find(item => item.phase === 'oxe:entry-to-render')!
          expect(restore.start).toBeGreaterThanOrEqual(renderer.navigation)
          expect(restore.start + restore.ms).toBeLessThanOrEqual(entry.start + 0.1)
        }
        expect(renderer.marks.map(entry => entry.phase)).toContain('oxe:first-commit')
        console.log('[startup-breakdown]', JSON.stringify({ scenario, main: main.phases, preReady, waits: serviceWaits(main.phases, allowLegacy), renderer }))
      }
      if (scenario === 'fresh' && process.env.OXESPACE_PTY_HOST === 'rust-daemon') {
        // The daemon owns PTYs and VT state. Loading either fallback in main costs memory
        // even if this session never opens a terminal. Require both to remain available.
        const loaded = await app.evaluate(({ app }) => {
          const { createRequire } = process.getBuiltinModule('node:module')
          const { join } = process.getBuiltinModule('node:path')
          const load = createRequire(join(app.getAppPath(), 'package.json'))
          return ['node-pty', '@xterm/headless'].filter(name => load.cache[load.resolve(name)])
        })
        expect(loaded).toEqual([])
      }
      const total = measures.find(m => m.phase === 'workspace-services')!
      const phases = measures.filter(m => m.phase !== 'interactive' && m.phase !== 'workspace-services')
      expect(phases.map(m => m.phase)).toEqual([
        'workspace-imports', 'workspace-source-control', 'workspace-background', 'workspace-pod',
        'workspace-query', 'workspace-thread-import', 'workspace-thread-register', 'workspace-skills-mcp',
        'workspace-panes', 'workspace-schedules', 'workspace-remote', 'workspace-tools',
        'workspace-delegation', 'workspace-channels'
      ])
      let end = total.start
      for (const phase of phases) {
        expect(phase.start + 0.001).toBeGreaterThanOrEqual(end)
        end = phase.start + phase.ms
      }
      expect(end).toBeLessThanOrEqual(total.start + total.ms + 0.001)
      console.log('[workspace-startup]', JSON.stringify({ scenario, measures }))
      if (scenario === 'fresh') {
        for (const dir of folders) {
          mkdirSync(dir)
          // A shared Git ancestor would collapse all fixtures into a single project.
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true, stdio: 'ignore' })
          await page.evaluate(path => window.oxe.thread!.addProject(path), dir)
        }
      }
      const counts = await page.evaluate(async () => {
        const catalog = await window.oxe.thread!.projects()
        return { projects: catalog.projects.length, unavailable: catalog.unavailable.length }
      })
      expect(counts).toEqual({ projects: folders.length, unavailable: scenario === 'unavailable' ? 1 : 0 })
    } finally {
      await killApp(app, app.process().pid)
    }
  }
})
