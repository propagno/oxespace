/**
 * OXE-510 diagnostic (not an acceptance gate): where the time of "/resume: open resumed thread" goes. Same fixture and
 * same measurement as e2e/perf-resume.spec.ts (click on the imported conversation in the sidebar → the last answer's
 * text visible in .thread-virtual-space), plus, around that one click:
 *  - phases in the renderer: first .thread-virtual-space, first row, the marker as pending text, the marker rendered;
 *  - every thread:* IPC handled by main (start/end), long tasks and long animation frames (with script attribution);
 *  - Web Worker construction / postMessage / reply times;
 *  - a CPU profile of the renderer (self time by function and by script).
 * Variants per launch: `worker` (as shipped) and `noworker` (globalThis.Worker removed right before the click, so the
 * settled Markdown takes the synchronous path). Lines start with [PROF] and are read by hand from the job log.
 * Fixture only: CLAUDE_CONFIG_DIR/HOME point at a temp folder; no CLI and no account run.
 */
import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const BIG_MB = Number(process.env.GATE_RESUME_BIG_MB ?? 200)
const SESSIONS = Number(process.env.GATE_RESUME_SESSIONS ?? 12)
const SMALL_MB = Number(process.env.GATE_RESUME_SMALL_MB ?? 10)
const MODEL = 'claude-sonnet-4-5'
const TITLE = 'Big perf transcript'
const MARKER = 'Final answer of the big perf transcript'
const VARIANTS = (process.env.PROF_VARIANTS ?? 'worker,noworker,worker,noworker,worker,noworker').split(',')

function writeTranscript(file: string, sessionId: string, cwd: string, megabytes: number, title?: string): void {
  writeFileSync(file, '')
  const filler = 'x'.repeat(8_000)
  let parent: string | null = null
  let written = 0, turn = 0, batch: string[] = [], batchBytes = 0
  const push = (value: Record<string, unknown>): void => {
    const line = JSON.stringify(value) + '\n'
    batch.push(line); batchBytes += line.length; written += line.length
    if (batchBytes > 4 * 1024 * 1024) { appendFileSync(file, batch.join('')); batch = []; batchBytes = 0 }
  }
  if (title) push({ type: 'custom-title', customTitle: title, sessionId })
  const target = megabytes * 1024 * 1024
  while (written < target) {
    const user = randomUUID(), assistant = randomUUID()
    push({ type: 'user', sessionId, cwd, uuid: user, parentUuid: parent, timestamp: new Date(Date.now() - 1e6 + turn).toISOString(),
      message: { role: 'user', content: turn === 0 ? `Review the change, turn ${turn}` : [{ type: 'tool_result', tool_use_id: `t${turn}`, content: `${turn} ${filler}` }] } })
    push({ type: 'assistant', sessionId, cwd, uuid: assistant, parentUuid: user, timestamp: new Date(Date.now() - 1e6 + turn).toISOString(),
      message: { role: 'assistant', model: MODEL, content: [{ type: 'text', text: `Answer ${turn}. ${'detail '.repeat(40)}` }],
        usage: { input_tokens: 1200 + turn % 50, cache_creation_input_tokens: 300, cache_read_input_tokens: 90_000, output_tokens: 400 } } })
    parent = assistant; turn++
  }
  push({ type: 'user', sessionId, cwd, uuid: 'u-final', parentUuid: parent, timestamp: new Date().toISOString(), message: { role: 'user', content: 'One last question' } })
  push({ type: 'assistant', sessionId, cwd, uuid: 'a-final', parentUuid: 'u-final', timestamp: new Date().toISOString(),
    message: { role: 'assistant', model: MODEL, content: [{ type: 'text', text: MARKER }], usage: { input_tokens: 1500, cache_creation_input_tokens: 500, cache_read_input_tokens: 100_000, output_tokens: 600 } } })
  if (batch.length) appendFileSync(file, batch.join(''))
}

function log(tag: string, value: unknown): void { console.log(`[PROF] ${tag} ${JSON.stringify(value)}`) }

async function stop(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

interface ProfileNode { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; children?: number[] }
interface CpuProfile { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[]; startTime: number; endTime: number }

function summarizeProfile(profile: CpuProfile, label: string): void {
  const byId = new Map(profile.nodes.map(node => [node.id, node]))
  const self = new Map<number, number>()
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i], (self.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000)
  const byFn = new Map<string, number>(), byUrl = new Map<string, number>()
  for (const [id, ms] of self) {
    const frame = byId.get(id)!.callFrame
    const file = frame.url.split('/').pop() || '(native)'
    const key = `${frame.functionName || '(anon)'} ${file}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`
    byFn.set(key, (byFn.get(key) ?? 0) + ms)
    byUrl.set(file, (byUrl.get(file) ?? 0) + ms)
  }
  const top = (map: Map<string, number>, n: number) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(1)} ${k}`)
  log(`${label} cpu total`, { ms: (profile.endTime - profile.startTime) / 1000 })
  log(`${label} cpu by script`, top(byUrl, 15))
  log(`${label} cpu by function`, top(byFn, 40))
  // Inclusive time of named product functions, to see which component subtree costs what.
  const parent = new Map<number, number>()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const inclusive = new Map<string, number>()
  for (const [id, ms] of self) {
    const seen = new Set<string>()
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const frame = byId.get(at)!.callFrame
      if (!frame.functionName) continue
      const key = `${frame.functionName} ${frame.url.split('/').pop()}:${frame.lineNumber + 1}`
      if (seen.has(key)) continue
      seen.add(key); inclusive.set(key, (inclusive.get(key) ?? 0) + ms)
    }
  }
  log(`${label} cpu inclusive`, top(inclusive, 60))
}

async function openOnce(variant: string, round: number, fixture: { home: string; claudeHome: string; root: string }): Promise<void> {
  const dataDir = mkdtempSync(join(fixture.root, 'data-'))
  const repo = join(fixture.root, 'repo')
  const env = Object.fromEntries(Object.entries({ ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(dataDir, 'oxespace.sqlite3'),
    CLAUDE_CONFIG_DIR: fixture.claudeHome, HOME: fixture.home, USERPROFILE: fixture.home, CODEX_HOME: join(fixture.home, '.codex') }).filter((entry): entry is [string, string] => entry[1] !== undefined && !(entry[0].startsWith('OXESPACE_') && !['OXESPACE_DISABLE_SINGLE_INSTANCE', 'OXESPACE_E2E_MOCK_NATIVE', 'OXESPACE_DB_PATH', 'OXESPACE_LOCALE'].includes(entry[0]))))
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env })
  const label = `${variant}#${round}`
  try {
    const page: Page = await app.firstWindow()
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-layout-card-1').click()
    await page.getByTestId('wizard-launch-btn').click()
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    const summary = await page.evaluate(async rootPath => window.oxe.thread!.addProject!(rootPath), repo)
    const context = { projectId: summary.projectId, rootPath: summary.contexts[0]?.rootPath ?? repo }
    const bigId = await page.evaluate(async ({ rootPath }) => {
      const sessions = await window.oxe.session!.list({ workspaceId: (await window.oxe.workspace.list())[0].id, workspaceRootPath: rootPath, provider: 'claude' }) as Array<{ id?: string; sessionId?: string; title?: string; sizeBytes?: number }>
      return sessions.map(s => ({ id: s.sessionId ?? s.id, title: s.title }))
    }, { rootPath: context.rootPath })
    log(`${label} sessions`, bigId.length)
    const big = process.env.PROF_BIG_ID!
    const resumedId = await page.evaluate(async ({ projectId, rootPath, id }) => {
      const created = await window.oxe.thread!.create({ provider: 'claude', projectId, rootPath }) as unknown as { thread?: { id: string }; id?: string }
      const from = created.thread?.id ?? created.id
      const outcome = await window.oxe.thread!.command!(from!, `/resume ${id}`) as { kind: string; threadId?: string }
      return outcome.threadId ?? null
    }, { projectId: context.projectId, rootPath: context.rootPath, id: big })
    log(`${label} resumed`, resumedId)

    // Main: time every thread:* invoke handler.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __profIpc?: Array<[string, number, number]> }
      g.__profIpc = []
      const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      if (!handlers) return
      for (const [channel, handler] of handlers) {
        if (!/^(thread|session|context|agent|settings|workspace|git)/.test(channel)) continue
        handlers.set(channel, async (...args: unknown[]) => {
          const start = Date.now()
          try { return await handler(...args) } finally { g.__profIpc!.push([channel, start, Date.now()]) }
        })
      }
    }).catch(error => log(`${label} ipc-wrap-failed`, String(error)))

    // Renderer: phases, long tasks/frames, workers.
    await page.evaluate(({ marker, noWorker }) => {
      const w = window as unknown as Record<string, unknown>
      const marks: Record<string, number> = {}
      const events: Array<[string, number, unknown?]> = []
      w.__prof = { marks, events, loaf: [] as unknown[], long: [] as unknown[] }
      const mark = (name: string) => { if (!(name in marks)) marks[name] = Date.now() }
      const check = () => {
        const space = document.querySelector('.thread-virtual-space')
        if (!space) return
        mark('space')
        if (space.querySelector('.thread-virtual-row')) mark('row')
        for (const p of space.querySelectorAll('.thread-markdown')) {
          if (!p.textContent?.includes(marker)) continue
          if (p.querySelector('.thread-markdown-pending')) mark('marker-pending'); else mark('marker-rendered')
        }
      }
      const observer = new MutationObserver(() => { check(); events.push(['mut', Date.now(), document.querySelectorAll('.thread-virtual-row').length]) })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      ;(w.__prof as Record<string, unknown>).observer = observer
      let frames = 0, lastRect = ''
      const frame = () => {
        events.push(['raf', Date.now()])
        const title = Array.from(document.querySelectorAll('aside.thread-navigation [data-ui="row-title"]')).find(el => el.textContent?.includes('Big perf transcript'))
        const r = title?.getBoundingClientRect()
        const rect = r ? `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}` : 'none'
        if (rect !== lastRect) { events.push(['entry-rect', Date.now(), rect]); lastRect = rect }
        if (++frames < 400) requestAnimationFrame(frame)
      }
      for (const type of ['pointerdown', 'click']) document.addEventListener(type, () => events.push([type, Date.now()]), { capture: true })
      requestAnimationFrame(frame)
      try {
        new PerformanceObserver(list => { for (const e of list.getEntries()) ((w.__prof as Record<string, unknown[]>).long).push([Math.round(performance.timeOrigin + e.startTime), Math.round(e.duration)]) }).observe({ type: 'longtask' })
      } catch { /* not supported */ }
      try {
        new PerformanceObserver(list => {
          for (const e of list.getEntries() as unknown as Array<{ startTime: number; duration: number; blockingDuration: number; renderStart: number; styleAndLayoutStart: number; scripts: Array<{ invoker: string; sourceURL: string; sourceFunctionName: string; sourceCharPosition: number; duration: number; forcedStyleAndLayoutDuration: number }> }>) {
            ((w.__prof as Record<string, unknown[]>).loaf).push({ at: Math.round(performance.timeOrigin + e.startTime), dur: Math.round(e.duration), block: Math.round(e.blockingDuration),
              render: Math.round(e.renderStart - e.startTime), layout: Math.round(e.styleAndLayoutStart - e.startTime),
              scripts: e.scripts.map(s => ({ inv: s.invoker.slice(0, 60), src: s.sourceURL.split('/').pop(), fn: s.sourceFunctionName, pos: s.sourceCharPosition, dur: Math.round(s.duration), forced: Math.round(s.forcedStyleAndLayoutDuration) })) })
          }
        }).observe({ type: 'long-animation-frame' })
      } catch { /* not supported */ }
      const Original = globalThis.Worker
      if (noWorker) { (globalThis as unknown as { Worker?: unknown }).Worker = undefined; return }
      if (typeof Original === 'function') {
        class ProfWorker extends Original {
          constructor(url: string | URL, options?: WorkerOptions) {
            events.push(['worker-new', Date.now(), String(url).split('/').pop()])
            super(url, options)
            this.addEventListener('message', () => events.push(['worker-reply', Date.now()]))
            this.addEventListener('error', () => events.push(['worker-error', Date.now()]))
          }
          postMessage(message: unknown, transfer?: unknown): void {
            events.push(['worker-post', Date.now(), typeof (message as { text?: string })?.text === 'string' ? (message as { text: string }).text.length : null])
            ;(super.postMessage as (m: unknown, t?: unknown) => void)(message, transfer as never)
          }
        }
        (globalThis as unknown as { Worker: unknown }).Worker = ProfWorker
      }
    }, { marker: MARKER, noWorker: variant === 'noworker' })

    let cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>> | null = null
    try {
      cdp = await page.context().newCDPSession(page)
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
      await cdp.send('Profiler.start')
    } catch (error) { log(`${label} cdp-failed`, String(error)); cdp = null }

    const switched = Date.now()
    await page.locator('button[data-app-mode="thread"]').click()
    const entry = page.getByText(TITLE).first()
    await entry.waitFor({ state: 'visible', timeout: 30_000 })
    const clicked = Date.now()
    log(`${label} entry visible after mode click`, clicked - switched)
    log(`${label} at click`, await page.evaluate(() => ({ rows: document.querySelectorAll('.thread-virtual-row').length, markdown: document.querySelectorAll('.thread-markdown').length, pending: document.querySelectorAll('.thread-markdown-pending').length })))
    await entry.click()
    log(`${label} click returned`, Date.now() - clicked)
    await page.locator('.thread-virtual-space').getByText(MARKER).first().waitFor({ state: 'visible', timeout: 60_000 })
    const ms = Date.now() - clicked
    console.log(`[RESULT] /resume: open resumed thread (${variant}) n=1 median=${ms.toFixed(1)} first=${ms.toFixed(1)}`)
    await page.waitForTimeout(1_500)
    if (cdp) {
      try {
        const { profile } = await cdp.send('Profiler.stop') as unknown as { profile: CpuProfile }
        summarizeProfile(profile, label)
        mkdirSync('test-results', { recursive: true })
        writeFileSync(join('test-results', `resume-open-${process.platform}-${label.replace('#', '-')}.cpuprofile`), JSON.stringify(profile))
      } catch (error) { log(`${label} cdp-stop-failed`, String(error)) }
    }
    const prof = await page.evaluate(() => {
      const p = (window as unknown as { __prof: { marks: Record<string, number>; events: Array<[string, number, unknown?]>; loaf: unknown[]; long: unknown[]; observer: MutationObserver } }).__prof
      p.observer.disconnect()
      return { marks: p.marks, events: p.events, loaf: p.loaf, long: p.long, rows: document.querySelectorAll('.thread-virtual-row').length, markdown: document.querySelectorAll('.thread-virtual-space .thread-markdown').length, pending: document.querySelectorAll('.thread-virtual-space .thread-markdown-pending').length }
    })
    const rel = (t: number) => t - clicked
    log(`${label} total`, ms)
    log(`${label} marks`, Object.fromEntries(Object.entries(prof.marks).map(([k, v]) => [k, rel(v)])))
    log(`${label} dom`, { rows: prof.rows, markdown: prof.markdown, pending: prof.pending })
    log(`${label} input+entry`, prof.events.filter(e => ['pointerdown', 'click', 'entry-rect'].includes(e[0])).map(e => [e[0], rel(e[1]), e[2]]).slice(0, 40))
    log(`${label} mode switch at`, rel(switched))
    const worker = prof.events.filter(e => e[0].startsWith('worker')).map(e => [e[0], rel(e[1]), e[2]])
    log(`${label} worker`, worker.slice(0, 40))
    const rafs = prof.events.filter(e => e[0] === 'raf').map(e => rel(e[1]))
    const gaps = rafs.slice(1).map((t, i) => [rafs[i], t - rafs[i]]).filter(([, gap]) => gap > 20)
    log(`${label} frame gaps >20ms [at, gap]`, gaps)
    const muts = prof.events.filter(e => e[0] === 'mut').map(e => [rel(e[1]), e[2]])
    log(`${label} mutations [at, rows]`, muts.filter(([at]) => (at as number) < ms + 400).slice(0, 120))
    log(`${label} longtasks [at, dur]`, (prof.long as Array<[number, number]>).map(([at, dur]) => [rel(at), dur]))
    for (const frame of prof.loaf as Array<{ at: number }>) log(`${label} loaf`, { ...frame, at: rel(frame.at) })
    const ipc = await app.evaluate(() => (globalThis as unknown as { __profIpc?: Array<[string, number, number]> }).__profIpc ?? []).catch(() => [])
    log(`${label} ipc [channel, start, ms]`, ipc.filter(([, start]) => start - switched > -50 && start - clicked < ms + 1500).map(([ch, start, end]) => [ch, rel(start), end - start]))
  } finally {
    await stop(app)
  }
}

test('OXE-510 profile: open the conversation /resume imported', async () => {
  test.setTimeout(900_000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-prof510-'))
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  const claudeHome = join(home, '.claude')
  mkdirSync(repo, { recursive: true })
  mkdirSync(claudeHome, { recursive: true })
  try {
    // The project folder Claude Code encodes: the real path, as addProject stores it. Written once for every launch.
    const real = realpathSync.native(repo)
    const projectDir = join(claudeHome, 'projects', real.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(projectDir, { recursive: true })
    const bigId = randomUUID()
    writeTranscript(join(projectDir, `${bigId}.jsonl`), bigId, real, BIG_MB, TITLE)
    for (let i = 0; i < SESSIONS; i++) { const id = randomUUID(); writeTranscript(join(projectDir, `${id}.jsonl`), id, real, SMALL_MB) }
    process.env.PROF_BIG_ID = bigId
    log('fixture', { BIG_MB, SESSIONS, SMALL_MB, projectDir })
    for (const [index, variant] of VARIANTS.entries()) {
      try { await openOnce(variant, index + 1, { home, claudeHome, root }) } catch (error) { log(`${variant}#${index + 1} failed`, String(error).split('\n')[0]) }
    }
  } finally {
    try { rmSync(root, { recursive: true, force: true }) } catch { /* the runner cleans its temp */ }
  }
})
