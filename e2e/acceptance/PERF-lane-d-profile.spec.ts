/**
 * PERF LANE D PROFILE: CPU-profile attribution of the renderer's long tasks on the heavy profile (OXE-498 / OXE-495).
 * Scratch branch only (oxe-perf-d-profile), never merged. It runs on CI through manual-ops.yml `acceptance`.
 * Report only: nothing here fails on a number.
 *
 * Same profile as PERF-heavy-user (8 workspaces, 18 real PTYs, 24 Threads × 1,000 events), with a smaller first repo.
 * Phases, each under the CDP sampling profiler: boot (from the first window, heavy profile restored), two rounds of
 * workspace switches, the first and second Ctrl K, the first command menu, the first Usage modal, the first entry
 * into OxeCode from OxeChat. For each busy stretch (≥ 30 ms of samples without idle) it prints the self and inclusive
 * top frames with a source excerpt from out/renderer/assets, and every slow Event Timing entry split into input delay,
 * processing and presentation.
 *
 * Output lines: `[PROF] ...`; CPU profiles in test-results/lane-d/*.cpuprofile.
 */
import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const OUT = join(process.cwd(), 'test-results', 'lane-d')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const WORKSPACES: Array<{ name: string; panes: number }> = [
  { name: 'alpha-repo', panes: 4 }, { name: 'bravo-repo', panes: 2 }, { name: 'charlie-repo', panes: 2 }, { name: 'delta-repo', panes: 2 },
  { name: 'echo-repo', panes: 2 }, { name: 'foxtrot-repo', panes: 2 }, { name: 'golf-repo', panes: 2 }, { name: 'hotel-repo', panes: 2 }
]

const lines: string[] = []
function log(line: string): void { lines.push(line); console.log(line) }

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (pid) {
    try { process.kill(pid, 0) } catch { return }
    try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  }
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function buildRepo(repo: string, files: number): void {
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  for (let i = 0; i < files; i++) {
    const dir = join(repo, 'src', `dir-${String(i % 20).padStart(2, '0')}`)
    if (i < 20) mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `file-${i}.ts`), `export const value${i} = ${i}\n`)
  }
  writeFileSync(join(repo, 'README.md'), '# repo\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial')
  for (let i = 0; i < 30; i++) writeFileSync(join(repo, 'src', `dir-${String(i % 20).padStart(2, '0')}`, `file-${i}.ts`), `export const value${i} = ${i + 1}\n`)
}

async function createWorkspace(page: Page, dir: string, panes: number): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  await expect(page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
}

/** Long tasks and every Event Timing entry ≥ 16 ms, with input delay / processing / presentation, from document start. */
const OBSERVERS = `(() => {
  if (window.__laneD) return
  const store = { long: [], events: [] }
  window.__laneD = store
  const describe = (node) => {
    if (!node || !node.getAttribute) return ''
    const id = node.closest && node.closest('[data-testid]')
    return (node.tagName || '').toLowerCase() + (id ? '[' + id.getAttribute('data-testid') + ']' : '')
  }
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) store.long.push({ t: e.startTime, d: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) store.events.push({ t: e.startTime, d: e.duration, name: e.name, delay: e.processingStart - e.startTime, proc: e.processingEnd - e.processingStart, target: describe(e.target) }) }).observe({ type: 'event', buffered: true, durationThreshold: 16 }) } catch {}
})()`

interface CallFrame { functionName: string; url: string; lineNumber: number; columnNumber: number }
interface ProfileNode { id: number; callFrame: CallFrame; children?: number[] }
interface Profile { nodes: ProfileNode[]; startTime: number; endTime: number; samples: number[]; timeDeltas: number[] }

const sources = new Map<string, string[]>()
function excerpt(frame: CallFrame): string {
  const file = basename(frame.url.split('?')[0])
  if (!file.endsWith('.js')) return ''
  if (!sources.has(file)) {
    const path = join(process.cwd(), 'out', 'renderer', 'assets', file)
    sources.set(file, existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [])
  }
  const line = sources.get(file)![frame.lineNumber] ?? ''
  return line.slice(Math.max(0, frame.columnNumber - 10), frame.columnNumber + 150).replace(/\s+/g, ' ')
}
const frameKey = (f: CallFrame): string => `${f.functionName || '(anon)'} ${basename(f.url.split('?')[0]) || '-'}:${f.lineNumber + 1}:${f.columnNumber + 1}`

/** Busy stretches of the profile (no idle sample for ≥ 1 ms) of at least 30 ms, each with its top frames. */
function analyze(label: string, profile: Profile, perfAtStart: number): void {
  const byId = new Map<number, ProfileNode>()
  const parent = new Map<number, number>()
  for (const n of profile.nodes) { byId.set(n.id, n); for (const c of n.children ?? []) parent.set(c, n.id) }
  const times: number[] = []
  let t = profile.startTime
  for (let i = 0; i < profile.samples.length; i++) { t += profile.timeDeltas[i] ?? 0; times.push(t) }
  const isIdle = (id: number): boolean => byId.get(id)?.callFrame.functionName === '(idle)'
  type Stretch = { from: number; to: number; idx: number[] }
  const stretches: Stretch[] = []
  let cur: Stretch | null = null
  for (let i = 0; i < profile.samples.length; i++) {
    if (isIdle(profile.samples[i])) {
      if (cur && times[i] - cur.to >= 1000) { stretches.push(cur); cur = null }
      continue
    }
    if (!cur) cur = { from: times[i], to: times[i], idx: [] }
    cur.to = times[i + 1] ?? times[i]
    cur.idx.push(i)
  }
  if (cur) stretches.push(cur)
  const busy = stretches.filter(s => s.to - s.from >= 30_000)
  const total = busy.reduce((a, s) => a + s.to - s.from, 0) / 1000
  log(`[PROF] ${label} | busy stretches ≥30 ms: ${busy.length}, ${total.toFixed(0)} ms in all`)
  for (const s of busy) {
    const self = new Map<string, number>()
    const incl = new Map<string, number>()
    const chunk = new Map<string, number>()
    const frames = new Map<string, CallFrame>()
    for (const i of s.idx) {
      const dt = ((times[i + 1] ?? times[i]) - times[i]) / 1000
      const leaf = byId.get(profile.samples[i])!
      const lk = frameKey(leaf.callFrame); frames.set(lk, leaf.callFrame)
      self.set(lk, (self.get(lk) ?? 0) + dt)
      const seen = new Set<string>(), seenChunk = new Set<string>()
      let id: number | undefined = leaf.id
      while (id !== undefined) {
        const node = byId.get(id)!
        const k = frameKey(node.callFrame); frames.set(k, node.callFrame)
        if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt) }
        const c = basename(node.callFrame.url.split('?')[0]) || node.callFrame.functionName
        if (!seenChunk.has(c)) { seenChunk.add(c); chunk.set(c, (chunk.get(c) ?? 0) + dt) }
        id = parent.get(id)
      }
    }
    const dur = (s.to - s.from) / 1000
    log(`[PROF] ${label} | stretch at perf ${(perfAtStart + (s.from - profile.startTime) / 1000).toFixed(0)} ms, ${dur.toFixed(0)} ms`)
    log(`[PROF]   chunks: ${[...chunk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k}=${v.toFixed(0)}`).join(' · ')}`)
    for (const [k, v] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) log(`[PROF]   self ${v.toFixed(1)} ms ${k} :: ${excerpt(frames.get(k)!)}`)
    for (const [k, v] of [...incl.entries()].filter(([, v]) => v < dur * 0.97).sort((a, b) => b[1] - a[1]).slice(0, 25)) log(`[PROF]   incl ${v.toFixed(1)} ms ${k} :: ${excerpt(frames.get(k)!)}`)
  }
}

async function profiled<T>(cdp: CDPSession, page: Page, label: string, run: () => Promise<T>): Promise<T> {
  await cdp.send('Profiler.start')
  const perfAtStart = await page.evaluate(() => performance.now()).catch(() => 0)
  let result: T
  try { result = await run() } finally {
    const { profile } = await cdp.send('Profiler.stop') as unknown as { profile: Profile }
    writeFileSync(join(OUT, `${label.replace(/[^a-z0-9]+/gi, '-')}.cpuprofile`), JSON.stringify(profile))
    try { analyze(label, profile, perfAtStart) } catch (error) { log(`[PROF] ${label} | analysis failed: ${String(error)}`) }
  }
  return result!
}

async function eventsSince(page: Page, label: string, from: number): Promise<number> {
  const now = await page.evaluate(() => performance.now())
  const store = await page.evaluate(() => (window as unknown as { __laneD?: { long: Array<{ t: number; d: number }>; events: Array<{ t: number; d: number; name: string; delay: number; proc: number; target: string }> } }).__laneD ?? { long: [], events: [] })
  const long = store.long.filter(e => e.t >= from && e.t < now)
  const events = store.events.filter(e => e.t >= from && e.t < now && e.d >= 40)
  log(`[PROF] ${label} | long tasks: ${long.map(e => `${e.t.toFixed(0)}+${e.d.toFixed(0)}`).join(' ') || 'none'}`)
  for (const e of events) log(`[PROF] ${label} | event ${e.name} at ${e.t.toFixed(0)} dur=${e.d.toFixed(0)} delay=${e.delay.toFixed(0)} proc=${e.proc.toFixed(0)} present=${(e.d - e.delay - e.proc).toFixed(0)} target=${e.target}`)
  return now
}

async function switchWorkspace(page: Page, name: string): Promise<number> {
  await armInputTimerUntil(page, [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: name },
    { selector: '.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]', visible: true }])
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
  return await readInputTimer(page, 10_000)
}

test('lane D: CPU profile of the heavy profile renderer', async () => {
  test.setTimeout(38 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-laned-'))
  const dbPath = join(root, 'oxespace.sqlite3')
  const env = cleanEnv(root, dbPath)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  const firstRepo = join(root, WORKSPACES[0].name)
  try {
    buildRepo(firstRepo, 400)
    let workspaceId = ''
    {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      for (const w of [...WORKSPACES].reverse()) await createWorkspace(page, w.name === WORKSPACES[0].name ? firstRepo : join(root, w.name), w.panes)
      workspaceId = await page.evaluate(async (name) => (await window.oxe.workspace.list()).find(w => w.rootPath.replace(/\\/g, '/').endsWith(name))?.id ?? '', WORKSPACES[0].name)
      expect(workspaceId).not.toBe('')
      await killApp(app)
    }
    const electronBinary = (await import('electron') as unknown as { default: string }).default
    execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, firstRepo, '24', '1000', '100'],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })

    // Boot: the profiler starts as soon as the window exists, so the renderer's restore of 8 workspaces is in it.
    const app = await launchForPerf(env)
    const page = await app.firstWindow()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
    await profiled(cdp, page, 'boot (heavy profile)', async () => {
      await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
      await page.waitForTimeout(6_000)
    })
    await page.evaluate(OBSERVERS)
    const marks = await page.evaluate(() => performance.getEntriesByType('mark').filter(m => m.name.startsWith('oxe:')).map(m => `${m.name}@${m.startTime.toFixed(0)}`).join(' '))
    log(`[PROF] boot | renderer marks: ${marks}`)
    let mark = await eventsSince(page, 'boot', 0)

    await switchWorkspace(page, WORKSPACES[0].name).catch(() => 0)
    await page.waitForTimeout(1_500)
    mark = await page.evaluate(() => performance.now())
    for (let round = 0; round < 2; round++) {
      const label = `switch round ${round + 1}`
      await profiled(cdp, page, label, async () => {
        for (const w of WORKSPACES.slice(1).concat(WORKSPACES[0])) {
          const at = await page.evaluate(() => performance.now())
          const ms = await switchWorkspace(page, w.name).catch(() => -1)
          log(`[PROF] ${label} | ${w.name} (${w.panes} panes) at ${at.toFixed(0)}: ${ms.toFixed(1)} ms`)
        }
        await page.waitForTimeout(1_000)
      })
      mark = await eventsSince(page, label, mark)
    }

    await page.waitForTimeout(1_500)
    mark = await page.evaluate(() => performance.now())
    for (let i = 0; i < 2; i++) {
      const label = `Ctrl K ${i + 1}`
      await profiled(cdp, page, label, async () => {
        await armInputTimerUntil(page, [{ selector: '[cmdk-item], [role="dialog"] [role="option"]' }])
        await page.keyboard.press('Control+K')
        await page.locator('[role="dialog"] [role="combobox"]').waitFor({ state: 'visible', timeout: 3_000 })
        await page.keyboard.type('h')
        log(`[PROF] ${label} | Ctrl K → first result: ${(await readInputTimer(page, 5_000)).toFixed(1)} ms`)
        await page.waitForTimeout(500)
      })
      await page.keyboard.press('Escape'); await page.waitForTimeout(500)
      mark = await eventsSince(page, label, mark)
    }

    await profiled(cdp, page, 'command menu 1', async () => {
      await armInputTimerUntil(page, [{ selector: '[cmdk-input], input[placeholder="Search files and commands…"]', visible: true }])
      await page.keyboard.press('Control+Shift+P')
      log(`[PROF] command menu 1 | open: ${(await readInputTimer(page, 5_000)).toFixed(1)} ms`)
      await page.waitForTimeout(500)
    })
    mark = await eventsSince(page, 'command menu 1', mark)
    await profiled(cdp, page, 'usage 1', async () => {
      await page.locator('[cmdk-input], input[placeholder="Search files and commands…"]').first().fill('usage')
      const item = page.locator('[cmdk-item][data-value="cmd-open-usage"]')
      await item.waitFor({ state: 'visible' })
      await armInputTimerUntil(page, [{ selector: '[data-testid="usage-modal"]' }])
      await item.click()
      log(`[PROF] usage 1 | open: ${(await readInputTimer(page, 5_000)).toFixed(1)} ms`)
      await page.waitForTimeout(500)
    })
    await page.keyboard.press('Escape'); await page.waitForTimeout(500)
    mark = await eventsSince(page, 'usage 1', mark)

    await profiled(cdp, page, 'OxeChat then OxeCode', async () => {
      await modeButton(page, 'thread').click()
      await page.waitForTimeout(3_000)
      await armInputTimerUntil(page, [{ selector: '.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]', visible: true }])
      await modeButton(page, 'code').click()
      log(`[PROF] OxeCode re-entry | ${(await readInputTimer(page, 5_000)).toFixed(1)} ms`)
      await page.waitForTimeout(1_500)
    })
    await eventsSince(page, 'OxeChat then OxeCode', mark)
    await cdp.detach().catch(() => undefined)
    await killApp(app)
  } finally {
    writeFileSync(join(OUT, 'profile.txt'), `${lines.join('\n')}\n`)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
