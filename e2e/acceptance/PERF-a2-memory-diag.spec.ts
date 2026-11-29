/**
 * OXE-549 · Scratch diagnosis, removed before the card closes. CI only, through manual-ops.yml `acceptance` with this
 * file as `spec` (skipped otherwise, so the nightly acceptance suite never runs it). It runs against any product_ref
 * (v1.6.2 as well as main): it imports only helpers both have. Report only: numbers are printed, never asserted.
 *
 * The memory-footprint scenario's "code only" sample (the gate's "Memory, 4 terminals"), taken apart: a workspace of 4
 * terminals over a seeded database (scripts/memory-footprint-seed.mjs), sampled after boot, then after 4 × 20,000 lines.
 * Each sample: every process (type, name, private bytes, working set), and inside main: process.memoryUsage, V8 heap
 * spaces and code statistics, getProcessMemoryInfo, the diagnostic report's shared objects, worker threads and libuv
 * handles, active resources; inside the renderer: JS heap, DOM counters, CDP performance metrics, font faces, scripts.
 * Arms (env): `default`, and on request through ARMS_JSON in the environment. Lines `[A2] …`, results in
 * test-results/a2-memory-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-a2-memory-diag.spec.ts')
const OUT = join(process.cwd(), 'test-results', 'a2-memory-diag')
const TERMINALS = 4
const ARMS: Array<{ name: string; env: Record<string, string> }> = [
  { name: 'probe', env: { OXESPACE_DIAG_OFF: 'probe' } },
  { name: 'probe', env: { OXESPACE_DIAG_OFF: 'probe' } },
  { name: 'probe', env: { OXESPACE_DIAG_OFF: 'probe' } }
]

/** Main's private bytes before and after `PRAGMA shrink_memory` on the app's connection: what its page cache holds. */
async function shrinkProbe(app: ElectronApplication): Promise<Json> {
  return await app.evaluate(async () => {
    const info = async (): Promise<number> => Math.round((await (process as unknown as { getProcessMemoryInfo: () => Promise<{ private: number }> }).getProcessMemoryInfo()).private / 102.4) / 10
    const db = (globalThis as unknown as { __oxeDiagDb?: { pragma: (s: string, o?: { simple: true }) => unknown } }).__oxeDiagDb
    if (!db) return { error: 'no handle' }
    const before = await info()
    const cacheSize = db.pragma('cache_size', { simple: true })
    db.pragma('shrink_memory')
    await new Promise(resolve => setTimeout(resolve, 500))
    return { before, after: await info(), cacheSize }
  })
}

/**
 * Wraps every ipcMain invoke handler and `ipcMain.emit` (the `send` listeners) in main, as early as the app answers:
 * per channel, calls, time and the resident-set change across each call (synchronous part and, for invoke, until its
 * promise settles). Concurrent calls blur the attribution; the totals still point at the channels that allocate.
 */
async function wrapIpc(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Stat = { calls: number; ms: number; rssMb: number }
    const stats: Record<string, Stat> = {}
    ;(globalThis as unknown as { __a2Ipc: Record<string, Stat> }).__a2Ipc = stats
    const rss = (): number => process.memoryUsage.rss() / 1048576
    const events: Array<[number, number, string, number]> = []
    ;(globalThis as unknown as { __a2Events: typeof events }).__a2Events = events
    const note = (key: string, t0: number, r0: number): void => {
      const s = stats[key] ??= { calls: 0, ms: 0, rssMb: 0 }
      const r1 = rss()
      s.calls++; s.ms += performance.now() - t0; s.rssMb += r1 - r0
      if (!key.startsWith('send ') && events.length < 400) events.push([Math.round(t0), Math.round(performance.now() - t0), key.slice(7), Math.round((r1 - r0) * 10) / 10])
    }
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    if (handlers) {
      for (const [channel, handler] of handlers) {
        handlers.set(channel, async (...args: unknown[]) => {
          const t0 = performance.now(), r0 = rss()
          try { return await handler(...args) } finally { note(`invoke ${channel}`, t0, r0) }
        })
      }
      const set = handlers.set.bind(handlers)
      handlers.set = (channel: string, handler: (...args: unknown[]) => unknown) => set(channel, async (...args: unknown[]) => {
        const t0 = performance.now(), r0 = rss()
        try { return await handler(...args) } finally { note(`invoke ${channel}`, t0, r0) }
      })
    }
    const emit = ipcMain.emit.bind(ipcMain)
    ipcMain.emit = ((event: string, ...args: unknown[]) => {
      const t0 = performance.now(), r0 = rss()
      try { return emit(event, ...args) } finally { note(`send ${String(event)}`, t0, r0) }
    }) as typeof ipcMain.emit
  })
}

/** Main's private bytes and working set and every process's, light enough to take every few seconds. */
async function quick(app: ElectronApplication): Promise<Json> {
  return await app.evaluate(async ({ app: electronApp }) => {
    const info = await (process as unknown as { getProcessMemoryInfo: () => Promise<Record<string, number>> }).getProcessMemoryInfo()
    const byType: Record<string, number> = {}
    for (const m of electronApp.getAppMetrics()) { const k = m.type === 'Utility' ? `Utility:${m.name ?? ''}` : m.type; byType[k] = Math.round(((byType[k] ?? 0) + (m.memory.privateBytes ?? m.memory.workingSetSize) / 1024) * 10) / 10 }
    return { mainPrivateMb: Math.round(info.private / 102.4) / 10, mainResidentMb: Math.round(info.residentSet / 102.4) / 10, heapMb: Math.round(process.memoryUsage().heapUsed / 104857.6) / 10, byType }
  })
}

type Json = Record<string, unknown>
const results: Json[] = []
const r1 = (x: number): number => Math.round(x * 10) / 10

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

async function launch(dbPath: string, extra: Record<string, string>): Promise<{ app: ElectronApplication; page: Page; pid?: number }> {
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
  const renderer: Json = {}
  try {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('HeapProfiler.collectGarbage')
    renderer.heapMb = r1((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576)
    try { renderer.dom = await cdp.send('Memory.getDOMCounters') } catch { /* older */ }
    try {
      await cdp.send('Performance.enable')
      const { metrics } = await cdp.send('Performance.getMetrics')
      renderer.perf = Object.fromEntries(metrics.filter(m => /Nodes|Documents|Frames|JSEventListeners|LayoutObjects|JSHeap|Resources|Script/.test(m.name)).map(m => [m.name, m.value]))
    } catch { /* no metrics */ }
    await cdp.detach()
  } catch (error) { renderer.error = String(error).slice(0, 200) }
  Object.assign(renderer, await page.evaluate(() => {
    const faces: string[] = []
    try { document.fonts.forEach(face => { if (face.status === 'loaded') faces.push(`${face.family} ${face.weight} ${face.style}`) }) } catch { /* no fonts */ }
    const scripts = performance.getEntriesByType('resource').filter(e => (e as PerformanceResourceTiming).initiatorType === 'script' || /\.js(\?|$)/.test(e.name))
    return {
      fontFaces: faces.length, fonts: faces.slice(0, 40),
      scripts: scripts.length, scriptKb: Math.round(scripts.reduce((a, e) => a + ((e as PerformanceResourceTiming).decodedBodySize || 0), 0) / 1024),
      scriptNames: scripts.map(e => e.name.split('/').pop()).slice(0, 80),
      canvases: document.querySelectorAll('canvas').length,
      webglCanvases: document.querySelectorAll('.xterm-screen canvas').length,
      xterms: document.querySelectorAll('.xterm').length
    }
  }).catch(() => ({})))
  const main = await app.evaluate(async ({ app: electronApp }) => {
    const host = process as unknown as { getBuiltinModule: (id: string) => unknown; getProcessMemoryInfo?: () => Promise<Record<string, number>>; report?: { getReport: () => unknown }; getActiveResourcesInfo?: () => string[] }
    const v8 = host.getBuiltinModule('node:v8') as { setFlagsFromString: (f: string) => void; getHeapSpaceStatistics: () => Array<{ space_name: string; space_used_size: number; space_size: number }>; getHeapCodeStatistics: () => Record<string, number>; getHeapStatistics: () => Record<string, number> }
    v8.setFlagsFromString('--expose_gc')
    ;((host.getBuiltinModule('node:vm') as { runInNewContext: (c: string) => () => void }).runInNewContext('gc'))()
    const usage = process.memoryUsage()
    const report = (host.report?.getReport() ?? {}) as { sharedObjects?: string[]; workers?: unknown[]; libuv?: Array<{ type: string }>; javascriptHeap?: unknown }
    const libuv: Record<string, number> = {}
    for (const h of report.libuv ?? []) libuv[h.type] = (libuv[h.type] ?? 0) + 1
    const resources: Record<string, number> = {}
    for (const name of host.getActiveResourcesInfo?.() ?? []) resources[name] = (resources[name] ?? 0) + 1
    let memInfo: Record<string, number> | null = null
    try { memInfo = (await host.getProcessMemoryInfo?.()) ?? null } catch { memInfo = null }
    return {
      processes: electronApp.getAppMetrics().map(m => ({ type: m.type, name: m.name ?? '', pid: m.pid, privateMb: Math.round((m.memory.privateBytes ?? 0) / 102.4) / 10, wsMb: Math.round(m.memory.workingSetSize / 102.4) / 10 })),
      usage: Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, Math.round(v / 104857.6) / 10])),
      spaces: Object.fromEntries(v8.getHeapSpaceStatistics().map(s => [s.space_name, [Math.round(s.space_used_size / 104857.6) / 10, Math.round(s.space_size / 104857.6) / 10]])),
      code: Object.fromEntries(Object.entries(v8.getHeapCodeStatistics()).map(([k, v]) => [k, Math.round(v / 104857.6) / 10])),
      heapStats: Object.fromEntries(Object.entries(v8.getHeapStatistics()).filter(([k]) => /malloced|external|total_heap|used_heap|native_contexts|detached/.test(k)).map(([k, v]) => [k, /contexts/.test(k) ? v : Math.round(v / 104857.6) / 10])),
      memInfo, workers: (report.workers ?? []).length, libuv, resources,
      sharedObjects: (report.sharedObjects ?? []).map(p => p.split(/[\\/]/).pop()).sort()
    }
  })
  return { renderer, main }
}

async function runArm(arm: { name: string; env: Record<string, string> }, index: number): Promise<Json> {
  const root = mkdtempSync(join(tmpdir(), `oxe-a2-${index}-`))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const dbPath = join(root, 'oxespace.sqlite3')
  const out: Json = { arm: arm.name, index, errors: [] as string[] }
  let workspaceId = ''
  {
    const { app, page, pid } = await launch(dbPath, arm.env)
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
  const launchedAt = Date.now()
  const { app, page, pid } = await launch(dbPath, arm.env)
  await wrapIpc(app).catch(error => { (out.errors as string[]).push(`wrapIpc: ${String(error).slice(0, 160)}`) })
  const timeline: Json[] = []
  out.timeline = timeline
  let sampling = true
  const tick = async (): Promise<void> => {
    while (sampling && Date.now() - launchedAt < 30_000) {
      try { timeline.push({ t: Math.round((Date.now() - launchedAt) / 100) / 10, at: Date.now(), ...(await quick(app)) }) } catch { /* window not up */ }
      await new Promise(resolve => setTimeout(resolve, Date.now() - launchedAt < 8_000 ? 250 : 2_000))
    }
  }
  const ticking = tick()
  try {
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    while (Date.now() - launchedAt < 31_000) await page.waitForTimeout(500)
    sampling = false
    await ticking
    out.ipc = await app.evaluate(() => {
      const stats = (globalThis as unknown as { __a2Ipc?: Record<string, { calls: number; ms: number; rssMb: number }> }).__a2Ipc ?? {}
      return Object.entries(stats).map(([k, v]) => ({ k, calls: v.calls, ms: Math.round(v.ms), rssMb: Math.round(v.rssMb * 10) / 10 })).sort((a, b) => b.rssMb - a.rssMb).slice(0, 40)
    })
    out.ipcEvents = await app.evaluate(() => ({ origin: Math.round(performance.timeOrigin), events: (globalThis as unknown as { __a2Events?: unknown[] }).__a2Events ?? [] }))
    out.boot = await sample(app, page)
    out.shrinkBoot = await shrinkProbe(app).catch(error => ({ error: String(error).slice(0, 160) }))
    const panes = page.getByTestId('terminal-pane')
    for (let i = 0; i < TERMINALS; i++) {
      await panes.nth(i).click()
      await page.keyboard.type(`node -e "for(let i=0;i<20000;i++)console.log('line '+i+' '+'x'.repeat(100))"`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(23_000)
    out.codeOnly = await sample(app, page)
    out.shrink = await shrinkProbe(app).catch(error => ({ error: String(error).slice(0, 160) }))
  } catch (error) { (out.errors as string[]).push(String(error).split('\n')[0].slice(0, 200)) } finally { await stop(app, pid) }
  return out
}

test.describe.serial('OXE-549 memory of the 4-terminal session, taken apart', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-a2-memory-diag.spec.ts')

  test('OXE-549 per-process and in-process memory, boot and code only', async () => {
    test.setTimeout(ARMS.length * 5 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let i = 0; i < ARMS.length; i++) {
      const result = await runArm(ARMS[i], i)
      results.push(result)
      console.log(`[A2] ${JSON.stringify(result)}`)
      writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    }
    expect(results.some(r => r.codeOnly), 'a code-only sample was taken').toBe(true)
  })
})
