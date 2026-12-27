import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killApp } from '../helpers/perf-harness'
import { launchForPerf } from '../helpers/perf-launch'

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
      const read = () => app.evaluate(() => performance.getEntriesByType('measure')
        .filter(m => m.name.startsWith('oxe:workspace-') || m.name === 'oxe:interactive')
        .map(m => ({ phase: m.name.slice(4), start: m.startTime, ms: m.duration })))
      await expect.poll(async () => (await read()).some(m => m.phase === 'interactive')).toBe(true)
      const measures = await read()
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
