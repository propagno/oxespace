/**
 * OXE-572 · Scratch diagnosis, removed before the card closes. CI only, through manual-ops.yml `acceptance` with this
 * file as `spec` (skipped otherwise). Runs against main and v1.6.2 alike (helpers both have). Report only.
 *
 * The memory-footprint session's "code only" phase (4 terminals, 20,000 lines each, seeded database), with one suspect
 * switched off per arm: the idle preload (localStorage oxe.preload=off), the Inter faces (system fonts forced), WebGL
 * (getContext('webgl2') answers null, so every pane draws with the DOM renderer), and the terminal levers (none).
 * Per launch: every process's private bytes and working set, the renderer's JS heap, DOM counters, the resources it
 * loaded (name, size) and its font faces. Lines `[A5] …`, results in test-results/a5-codeonly-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-a5-codeonly-diag.spec.ts')
const OUT = join(process.cwd(), 'test-results', 'a5-codeonly-diag')
const TERMINALS = 4
const ARMS = ['default', 'parser-warm-off', 'preload-off', 'default', 'parser-warm-off', 'preload-off', 'default', 'parser-warm-off', 'preload-off']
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
  const root = mkdtempSync(join(tmpdir(), `oxe-a5-${index}-`))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const dbPath = join(root, 'oxespace.sqlite3')
  const env = arm === 'levers-none' ? { OXESPACE_TERM_LEVERS: 'none' } : {}
  const out: Json = { arm, index, errors: [] as string[] }
  let workspaceId = ''
  {
    const { app, page, pid } = await launch(dbPath, env)
    try {
      if (arm === 'preload-off') await page.evaluate(() => localStorage.setItem('oxe.preload', 'off'))
      if (arm === 'parser-warm-off') await page.evaluate(() => localStorage.setItem('oxe.diag.parserwarm', 'off'))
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
    if (arm === 'system-fonts') {
      await page.addInitScript(() => {
        const style = document.createElement('style')
        style.textContent = '*, *::before, *::after { font-family: Arial, sans-serif !important; }'
        document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style), { once: true })
      })
      await page.reload()
    } else if (arm === 'no-webgl') {
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
          if (type === 'webgl2' || type === 'webgl') return null
          return (original as (...args: unknown[]) => unknown).call(this, type, ...rest)
        } as typeof HTMLCanvasElement.prototype.getContext
      })
      await page.reload()
    }
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    const panes = page.getByTestId('terminal-pane')
    for (let i = 0; i < TERMINALS; i++) {
      await panes.nth(i).click()
      await page.keyboard.type(`node -e "for(let i=0;i<20000;i++)console.log('line '+i+' '+'x'.repeat(100))"`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(23_000)
    out.codeOnly = await sample(app, page)
  } catch (error) { (out.errors as string[]).push(String(error).split('\n')[0].slice(0, 200)) } finally { await stop(app, pid) }
  return out
}

test.describe.serial('OXE-572 the renderer in the Code-only phase, one suspect off per arm', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-a5-codeonly-diag.spec.ts')

  test('OXE-572 Code-only renderer memory by suspect', async () => {
    test.setTimeout(ARMS.length * 5 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let i = 0; i < ARMS.length; i++) {
      const result = await runArm(ARMS[i], i)
      results.push(result)
      console.log(`[A5] ${JSON.stringify(result).slice(0, 4000)}`)
      writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    }
    expect(results.some(r => r.codeOnly), 'a code-only sample was taken').toBe(true)
  })
})
