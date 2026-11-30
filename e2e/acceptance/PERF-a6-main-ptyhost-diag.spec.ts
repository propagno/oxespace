/**
 * Round 5 (OXE-495 lane A) · Scratch diagnosis, never merged. CI only, through manual-ops.yml `acceptance` with this
 * file as `spec` (skipped otherwise). Report only.
 *
 * The memory-footprint session's "code only" phase (4 terminals, 20,000 lines each, seeded database), with one suspect
 * of the main process or the PTY host switched off per arm through OXESPACE_DIAG_OFF (scratch switches on the branch):
 * the sessions sums warm-up, the catalog warm-up, the integrity-check warm-up, a 2 MB page cache on the app database,
 * the direct MessagePort to the renderer, and a 1 MB young generation in the PTY host. Per launch: every process's
 * private bytes and working set, main's memoryUsage and libuv handles. Lines `[A6] …`, results in
 * test-results/a6-main-ptyhost-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-a6-main-ptyhost-diag.spec.ts')
const OUT = join(process.cwd(), 'test-results', 'a6-main-ptyhost-diag')
const TERMINALS = 4
const SUSPECTS = ['default', 'direct-port', 'catalog-warm', 'integrity-warm', 'sessions-warm', 'main-all']
const ARMS = [...SUSPECTS, ...SUSPECTS, ...SUSPECTS]
const OFF: Record<string, string> = { 'main-all': 'sessions-warm,catalog-warm,integrity-warm,db-cache' }
type Json = Record<string, unknown>
const results: Json[] = []

function ensureOutJunction(): void {
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ }
}
function cleanEnv(dbPath: string, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^(OXESPACE_|AI_MEMORY_)/i.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath, ...extra }
}
async function launch(dbPath: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; pid?: number }> {
  ensureOutJunction()
  const app = await launchForPerf(cleanEnv(dbPath, extra))
  return { app, page: await app.firstWindow(), pid: app.process().pid }
}
async function stop(app: ElectronApplication, pid?: number): Promise<void> {
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

async function sample(app: ElectronApplication, page: Page): Promise<Json> {
  const out: Json = { workers: page.workers().length }
  try {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('HeapProfiler.collectGarbage')
    out.rendererHeapMb = Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 104857.6) / 10
    try { out.dom = await cdp.send('Memory.getDOMCounters') } catch { /* older */ }
    await cdp.detach()
  } catch (error) { out.error = String(error).slice(0, 160) }
  // What reached the renderer: an arm that renders less output is not a like-for-like sample.
  out.transport = await page.evaluate(() => (window as unknown as { oxe: { terminal: { getTransportStats?: () => unknown } } }).oxe.terminal.getTransportStats?.() ?? null).catch(() => null)
  out.page = await page.evaluate(() => {
    const faces: string[] = []
    try { document.fonts.forEach(face => { if (face.status === 'loaded') faces.push(`${face.family} ${face.weight} ${face.style}`) }) } catch { /* none */ }
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    return {
      fonts: faces,
      resources: resources.length,
      resourceKb: Math.round(resources.reduce((a, r) => a + (r.decodedBodySize || 0), 0) / 1024),
      list: resources.map(r => `${r.initiatorType}:${r.name.split('/').pop()?.replace(/-[A-Za-z0-9_]{8}\./, '.')}:${Math.round((r.decodedBodySize || 0) / 1024)}`).sort(),
      canvases: document.querySelectorAll('.xterm-screen canvas').length,
      preloadMarks: performance.getEntriesByType('mark').map(m => m.name).filter(n => n.startsWith('oxe:preload'))
    }
  }).catch(() => ({}))
  out.main = await app.evaluate(async () => {
    const mb = (n: number): number => Math.round(n / 104857.6) / 10
    const usage = process.memoryUsage()
    const info = await process.getProcessMemoryInfo()
    const handles: Record<string, number> = {}
    let shared = 0
    try {
      const report = (process as unknown as { report: { getReport: () => { libuv: Array<{ type: string }>; sharedObjects: string[] } } }).report.getReport()
      for (const handle of report.libuv) handles[handle.type] = (handles[handle.type] ?? 0) + 1
      shared = report.sharedObjects.length
    } catch { /* no report */ }
    return { rss: mb(usage.rss), heapUsed: mb(usage.heapUsed), heapTotal: mb(usage.heapTotal), external: mb(usage.external), arrayBuffers: mb(usage.arrayBuffers), privateMb: Math.round(info.private / 102.4) / 10, residentMb: Math.round(info.residentSet / 102.4) / 10, handles, shared }
  }).catch(error => ({ error: String(error).slice(0, 160) }))
  out.processes = await app.evaluate(({ app: electronApp }) => {
    const byType: Record<string, [number, number]> = {}
    for (const m of electronApp.getAppMetrics()) {
      const k = m.type === 'Utility' ? `Utility:${m.name ?? ''}` : m.type
      const prev = byType[k] ?? [0, 0]
      byType[k] = [Math.round((prev[0] + (m.memory.privateBytes ?? 0) / 1024) * 10) / 10, Math.round((prev[1] + m.memory.workingSetSize / 1024) * 10) / 10]
    }
    return byType
  })
  return out
}

async function runArm(arm: string, index: number): Promise<Json> {
  const root = mkdtempSync(join(tmpdir(), `oxe-a6-${index}-`))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const dbPath = join(root, 'oxespace.sqlite3')
  const env: Record<string, string> = arm === 'default' ? {} : { OXESPACE_DIAG_OFF: OFF[arm] ?? arm }
  const out: Json = { arm, index, errors: [] as string[] }
  let workspaceId = ''
  {
    const { app, page, pid } = await launch(dbPath, env)
    try {
      await page.getByTestId('btn-new-workspace').click()
      await page.getByTestId('wizard-dir-input').fill(repo)
      await page.getByTestId(`wizard-layout-card-${TERMINALS}`).click()
      await page.getByTestId('wizard-launch-btn').click()
      await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
      workspaceId = await page.evaluate(async () => (await window.oxe.workspace.list())[0].id)
    } finally { await stop(app, pid) }
  }
  const electronBinary = (await import('electron') as unknown as { default: string }).default
  execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, repo, '2', '6000', '600'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })
  const { app, page, pid } = await launch(dbPath, env)
  try {
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    const panes = page.getByTestId('terminal-pane')
    for (let i = 0; i < TERMINALS; i++) {
      await panes.nth(i).click()
      await page.keyboard.type(`node -e "for(let i=0;i<20000;i++)console.log('line '+i+' '+'x'.repeat(100))"`)
      await page.keyboard.press('Enter')
    }
    // The warm-ups run 3, 5 and 10 s after start; the sample is taken after all of them.
    await page.waitForTimeout(23_000)
    out.codeOnly = await sample(app, page)
  } catch (error) { (out.errors as string[]).push(String(error).split('\n')[0].slice(0, 200)) } finally { await stop(app, pid) }
  return out
}

test.describe.serial('Round 5 main and PTY host in the Code-only phase, one suspect off per arm', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-a6-main-ptyhost-diag.spec.ts')

  test('Round 5 Code-only main and PTY host memory by suspect', async () => {
    test.setTimeout(ARMS.length * 5 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let i = 0; i < ARMS.length; i++) {
      const result = await runArm(ARMS[i], i)
      results.push(result)
      console.log(`[A6] ${JSON.stringify(result).slice(0, 4000)}`)
      writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    }
    expect(results.some(r => r.codeOnly), 'a code-only sample was taken').toBe(true)
  })
})
