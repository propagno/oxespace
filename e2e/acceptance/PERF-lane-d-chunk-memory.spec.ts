/**
 * PERF LANE D CHUNK MEMORY (OXE-498): what each idle-preloaded overlay chunk costs in memory, in isolation. Scratch
 * branch only (oxe-perf-d-profile), never merged.
 *
 * One profile with a 4-pane workspace (the perf gate's "Memory, 4 terminals"). Each round launches with the idle
 * preload switched off (localStorage oxe.preload = off), waits until idle, samples memory (all processes' working set,
 * the renderer's working set and its JS heap after a GC), then evaluates one overlay chunk at a time from
 * out/renderer/assets and samples again. A last launch with the preload on gives the whole idle preload's cost.
 * Output lines: `[MEM] ...`.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const OUT = join(process.cwd(), 'test-results', 'lane-d-mem')
const lines: string[] = []
const log = (line: string): void => { lines.push(line); console.log(line) }

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (pid) { try { process.kill(pid, 0); if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
}

interface Sample { totalWs: number; rendererWs: number; heap: number }
async function sample(app: ElectronApplication, page: Page): Promise<Sample> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('HeapProfiler.collectGarbage')
  await page.waitForTimeout(1_500)
  await cdp.send('HeapProfiler.collectGarbage')
  const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576
  await cdp.detach()
  const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map(m => ({ type: m.type, ws: m.memory.workingSetSize / 1024 })))
  return { totalWs: metrics.reduce((a, m) => a + m.ws, 0), rendererWs: metrics.filter(m => m.type === 'Tab').reduce((a, m) => a + m.ws, 0), heap }
}
const fmt = (s: Sample): string => `total WS ${s.totalWs.toFixed(1)} MB · renderer WS ${s.rendererWs.toFixed(1)} MB · renderer heap ${s.heap.toFixed(1)} MB`
const delta = (a: Sample, b: Sample): string => `Δ total WS ${(b.totalWs - a.totalWs).toFixed(1)} · Δ renderer WS ${(b.rendererWs - a.rendererWs).toFixed(1)} · Δ heap ${(b.heap - a.heap).toFixed(1)} MB`

const CHUNKS: Array<{ name: string; files: RegExp[] }> = [
  { name: 'command bar', files: [/^CommandBarHost-.*\.js$/] },
  { name: 'command menu + contributors', files: [/^CommandMenu-.*\.js$/, /^CommandContributors-.*\.js$/] },
  { name: 'Usage modal', files: [/^UsageModal-.*\.js$/] }
]

test('lane D: memory of each idle-preloaded overlay chunk', async () => {
  test.setTimeout(20 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const assets = readdirSync(join(process.cwd(), 'out', 'renderer', 'assets'))
  const root = mkdtempSync(join(tmpdir(), 'oxe-lanedmem-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(OXESPACE_|AI_MEMORY_)/i.test(k)) env[k] = v
  Object.assign(env, { OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root })
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  try {
    // Setup: a 4-pane workspace, and the idle preload switched off for the next launches.
    {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      const dir = join(root, 'repo'); mkdirSync(dir, { recursive: true })
      await page.getByTestId('btn-new-workspace').click()
      await page.getByTestId('wizard-dir-input').fill(dir)
      await page.getByTestId('wizard-layout-card-4').click()
      await page.getByTestId('wizard-launch-btn').click()
      await expect(page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-pane')).toHaveCount(4, { timeout: 60_000 })
      await page.evaluate(() => localStorage.setItem('oxe.preload', 'off'))
      await page.waitForTimeout(2_000)
      await killApp(app)
    }
    for (let round = 1; round <= 3; round++) {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
      await page.waitForTimeout(8_000)
      const marks = await page.evaluate(() => performance.getEntriesByType('mark').map(m => m.name).filter(n => n.startsWith('oxe:preload')).join(' '))
      let before = await sample(app, page)
      log(`[MEM] round ${round} | preload off (${marks || 'no preload mark'}) | ${fmt(before)}`)
      for (const chunk of CHUNKS) {
        const files = chunk.files.map(re => assets.find(name => re.test(name))).filter((f): f is string => Boolean(f))
        if (files.length !== chunk.files.length) { log(`[MEM] round ${round} | ${chunk.name} | chunk file not found`); continue }
        const t0 = Date.now()
        await page.evaluate(async (paths) => { for (const p of paths) await import(/* @vite-ignore */ new URL(`./assets/${p}`, location.href).href) }, files)
        const loadMs = Date.now() - t0
        await page.waitForTimeout(2_000)
        const after = await sample(app, page)
        log(`[MEM] round ${round} | + ${chunk.name} (${files.join(', ')}, ${loadMs} ms) | ${fmt(after)} | ${delta(before, after)}`)
        before = after
      }
      await killApp(app)
    }
    // The whole idle preload, on: same profile, preload back on, against a preload-off launch.
    for (const mode of ['off', 'on'] as const) {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
      await page.waitForTimeout(10_000)
      const marks = await page.evaluate(() => performance.getEntriesByType('mark').map(m => m.name).filter(n => n.startsWith('oxe:preload')).join(' '))
      log(`[MEM] whole idle preload ${mode} (${marks || 'no preload mark'}) | ${fmt(await sample(app, page))}`)
      // The next launch has the preload on.
      if (mode === 'off') await page.evaluate(() => localStorage.removeItem('oxe.preload'))
      await killApp(app)
    }
  } finally {
    writeFileSync(join(OUT, 'mem.txt'), `${lines.join('\n')}\n`)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
