/**
 * OXE-549 part 2 · Scratch diagnosis, removed before the card closes. CI only, through manual-ops.yml `acceptance`
 * with this file as `spec` (skipped otherwise). Report only.
 *
 * The memory-footprint session (4 terminals over a seeded database, then a long Thread opened and scrolled), with every
 * process's private bytes and working set, the renderer's JS heap, DOM counters and Web Workers at each phase, and a
 * last phase back in OxeCode 15 s later. Arms: `default`, and `no-worker` (the window reloaded with Web Worker removed,
 * so every answer is parsed on the main thread, the way v1.6.2 ended up). Lines `[A4] …`, results in
 * test-results/a4-worker-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-a4-worker-diag.spec.ts')
const OUT = join(process.cwd(), 'test-results', 'a4-worker-diag')
const TERMINALS = 4
const ARMS = ['default', 'semi2', 'gc', 'no-worker', 'default', 'semi2', 'gc']
const ARM_ENV: Record<string, Record<string, string>> = { semi2: { OXESPACE_DIAG_JSFLAGS: '--max-semi-space-size=2' }, gc: { OXESPACE_DIAG_JSFLAGS: '--expose-gc' } }
type Json = Record<string, unknown>
const results: Json[] = []

function ensureOutJunction(): void {
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ }
}
function cleanEnv(dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^(OXESPACE_|AI_MEMORY_)/i.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath }
}
async function launch(dbPath: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; pid?: number }> {
  ensureOutJunction()
  const app = await launchForPerf({ ...cleanEnv(dbPath), ...extra })
  return { app, page: await app.firstWindow(), pid: app.process().pid }
}
async function stop(app: ElectronApplication, pid?: number): Promise<void> {
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

/**
 * The render worker seen from inside, through the page's CDP session (auto-attach, non-flattened): its JS heap before and
 * after a collection in it, the scripts it parsed (url, length), and the window's private bytes before and after that
 * collection, so the share of the worker's memory that is garbage shows.
 */
async function probeWorker(app: ElectronApplication, page: Page): Promise<Json> {
  const cdp = await page.context().newCDPSession(page)
  const sessions: string[] = []
  const pending = new Map<number, (value: unknown) => void>()
  const scripts: Array<{ url: string; length: number }> = []
  let nextId = 1
  cdp.on('Target.attachedToTarget' as never, ((event: { sessionId: string; targetInfo: { type: string } }) => { if (event.targetInfo.type === 'worker') sessions.push(event.sessionId) }) as never)
  cdp.on('Target.receivedMessageFromTarget' as never, ((event: { message: string }) => {
    const message = JSON.parse(event.message) as { id?: number; result?: unknown; method?: string; params?: { url?: string; length?: number } }
    if (message.id !== undefined) pending.get(message.id)?.(message.result)
    if (message.method === 'Debugger.scriptParsed' && message.params) scripts.push({ url: String(message.params.url ?? '').split('/').pop() ?? '', length: Number(message.params.length ?? 0) })
  }) as never)
  const call = async (sessionId: string, method: string, params: Json = {}): Promise<unknown> => {
    const id = nextId++
    const reply = new Promise(resolve => pending.set(id, resolve))
    await cdp.send('Target.sendMessageToTarget' as never, { sessionId, message: JSON.stringify({ id, method, params }) } as never)
    return await Promise.race([reply, new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 5_000))])
  }
  const tabPrivate = async (): Promise<number> => await app.evaluate(({ app: electronApp }) => Math.round(electronApp.getAppMetrics().filter(m => m.type === 'Tab').reduce((a, m) => a + (m.memory.privateBytes ?? 0), 0) / 102.4) / 10)
  try {
    await cdp.send('Target.setAutoAttach' as never, { autoAttach: true, waitForDebuggerOnStart: false, flatten: false } as never)
    await new Promise(resolve => setTimeout(resolve, 500))
    const out: Json = { workerSessions: sessions.length }
    const sessionId = sessions[0]
    if (!sessionId) return out
    await call(sessionId, 'Debugger.enable')
    await new Promise(resolve => setTimeout(resolve, 500))
    out.heapBefore = await call(sessionId, 'Runtime.getHeapUsage')
    out.tabBefore = await tabPrivate()
    await call(sessionId, 'HeapProfiler.collectGarbage')
    await new Promise(resolve => setTimeout(resolve, 1_000))
    out.heapAfter = await call(sessionId, 'Runtime.getHeapUsage')
    out.tabAfter = await tabPrivate()
    out.scripts = scripts.sort((x, y) => y.length - x.length).slice(0, 15)
    out.scriptBytes = scripts.reduce((a, x) => a + x.length, 0)
    await call(sessionId, 'Debugger.disable')
    return out
  } catch (error) { return { error: String(error).slice(0, 200) } } finally { await cdp.detach().catch(() => undefined) }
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
  out.processes = await app.evaluate(({ app: electronApp }) => {
    const host = process as unknown as { getBuiltinModule: (id: string) => unknown }
    try {
      ;(host.getBuiltinModule('node:v8') as { setFlagsFromString: (f: string) => void }).setFlagsFromString('--expose_gc')
      ;((host.getBuiltinModule('node:vm') as { runInNewContext: (c: string) => () => void }).runInNewContext('gc'))()
    } catch { /* no gc */ }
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
  const root = mkdtempSync(join(tmpdir(), `oxe-a4-${index}-`))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const dbPath = join(root, 'oxespace.sqlite3')
  const out: Json = { arm, index, errors: [] as string[] }
  let workspaceId = ''
  {
    const { app, page, pid } = await launch(dbPath)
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
  const { app, page, pid } = await launch(dbPath, ARM_ENV[arm] ?? {})
  try {
    if (arm === 'no-worker') {
      await page.addInitScript(() => { try { delete (globalThis as { Worker?: unknown }).Worker } catch { /* read-only */ } })
      await page.reload()
    }
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    out.hasWorker = await page.evaluate(() => typeof Worker === 'function')
    const panes = page.getByTestId('terminal-pane')
    for (let i = 0; i < TERMINALS; i++) {
      await panes.nth(i).click()
      await page.keyboard.type(`node -e "for(let i=0;i<20000;i++)console.log('line '+i+' '+'x'.repeat(100))"`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(23_000)
    out.codeOnly = await sample(app, page)
    await modeButton(page, 'thread').click()
    await page.getByText('Long conversation 1').first().click()
    await page.locator('.thread-virtual-space').waitFor({ timeout: 30_000 })
    await page.waitForTimeout(8_000)
    out.threadOpen = await sample(app, page)
    out.threadOpenWorker = await probeWorker(app, page)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = 0 })
    await page.waitForTimeout(2_000)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(5_000)
    out.threadScrolled = await sample(app, page)
    out.threadScrolledWorker = await probeWorker(app, page)
    await modeButton(page, 'code').click()
    await page.waitForTimeout(10_000)
    out.backInCode10 = await sample(app, page)
    await page.waitForTimeout(20_000)
    out.backInCode30 = await sample(app, page)
  } catch (error) { (out.errors as string[]).push(String(error).split('\n')[0].slice(0, 200)) } finally { await stop(app, pid) }
  return out
}

test.describe.serial('OXE-549 renderer memory by phase, with and without the render worker', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-a4-worker-diag.spec.ts')

  test('OXE-549 renderer memory by phase', async () => {
    test.setTimeout(ARMS.length * 6 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let i = 0; i < ARMS.length; i++) {
      const result = await runArm(ARMS[i], i)
      results.push(result)
      console.log(`[A4] ${JSON.stringify(result)}`)
      writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    }
    expect(results.some(r => r.threadOpen), 'a thread phase was measured').toBe(true)
  })
})
