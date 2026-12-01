/**
 * OXE-582 / OXE-583 bisect probe (not an acceptance gate): the two tag blockers measured on one product per run, many
 * launches, so main's merges can be bisected in parallel (manual-ops acceptance overlays this file on each candidate).
 *  - "/resume: open resumed thread": e2e/perf-resume.spec.ts's flow (Claude Code transcripts fixture, /resume <uuid>,
 *    OxeChat, click the imported conversation → its last answer visible), once per launch, the fixture written once.
 *  - "Settings, first open": e2e/perf-benchmark.spec.ts's "modal surfaces" flow (launch, workspace, Open settings →
 *    .settings-center present), once per launch.
 * Lines: [BISECT] <metric> values=[…] median=<ms>.
 */
import { test } from '@playwright/test'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { launchForPerf } from '../helpers/perf-launch'
import { createWorkspace, killApp, launchApp, timeDomToggle } from '../helpers/perf-harness'

const LAUNCHES = Number(process.env.BISECT_LAUNCHES ?? 9)
const MODEL = 'claude-sonnet-4-5'
const TITLE = 'Big perf transcript'
const MARKER = 'Final answer of the big perf transcript'

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN }
function report(metric: string, values: number[]): void {
  console.log(`[BISECT] ${metric} values=${JSON.stringify(values.map(v => Math.round(v * 10) / 10))} median=${median(values).toFixed(1)}`)
}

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
  while (written < megabytes * 1024 * 1024) {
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

test('OXE-582 bisect: /resume, open the resumed conversation', async () => {
  test.setTimeout(1_500_000)
  // BISECT_FIXTURE: one fixture for every ref of a multi-ref job (written once, reused, never removed here).
  const shared = process.env.BISECT_FIXTURE
  const root = shared ?? mkdtempSync(join(tmpdir(), 'oxe-bisect-'))
  const repo = join(root, 'repo'), home = join(root, 'home'), claudeHome = join(home, '.claude')
  mkdirSync(repo, { recursive: true }); mkdirSync(claudeHome, { recursive: true })
  const real = realpathSync.native(repo)
  const projectDir = join(claudeHome, 'projects', real.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  const marker = join(root, 'big-id.txt')
  const bigId = shared && existsSync(marker) ? readFileSync(marker, 'utf8').trim() : randomUUID()
  if (!shared || !existsSync(marker)) {
    writeTranscript(join(projectDir, `${bigId}.jsonl`), bigId, real, 200, TITLE)
    for (let i = 0; i < 12; i++) { const id = randomUUID(); writeTranscript(join(projectDir, `${id}.jsonl`), id, real, 10) }
    if (shared) writeFileSync(marker, bigId)
  }
  const values: number[] = []
  try {
    for (let launch = 0; launch < LAUNCHES; launch++) {
      const dataDir = mkdtempSync(join(root, 'data-'))
      const env = Object.fromEntries(Object.entries({ ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(dataDir, 'oxespace.sqlite3'),
        CLAUDE_CONFIG_DIR: claudeHome, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex') }).filter(([k, v]) => v !== undefined && (!k.startsWith('OXESPACE_') || ['OXESPACE_DISABLE_SINGLE_INSTANCE', 'OXESPACE_E2E_MOCK_NATIVE', 'OXESPACE_DB_PATH', 'OXESPACE_LOCALE'].includes(k)))) as Record<string, string>
      const app = await launchForPerf(env)
      try {
        const page = await app.firstWindow()
        await page.getByTestId('btn-new-workspace').click()
        await page.getByTestId('wizard-dir-input').fill(repo)
        await page.getByTestId('wizard-layout-card-1').click()
        await page.getByTestId('wizard-launch-btn').click()
        await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
        const summary = await page.evaluate(async rootPath => window.oxe.thread!.addProject!(rootPath), repo)
        const context = { projectId: summary.projectId, rootPath: summary.contexts[0]?.rootPath ?? repo }
        const workspaceId = await page.evaluate(async () => (await window.oxe.workspace.list())[0].id)
        await page.evaluate(async value => window.oxe.session!.list(value), { workspaceId, workspaceRootPath: context.rootPath, provider: 'claude' as const })
        await page.evaluate(async ({ projectId, rootPath, id }) => {
          const created = await window.oxe.thread!.create({ provider: 'claude', projectId, rootPath }) as unknown as { thread?: { id: string }; id?: string }
          await window.oxe.thread!.command!((created.thread?.id ?? created.id)!, `/resume ${id}`)
        }, { projectId: context.projectId, rootPath: context.rootPath, id: bigId })
        await page.locator('button[data-app-mode="thread"]').click()
        const entry = page.getByText(TITLE).first()
        await entry.waitFor({ state: 'visible', timeout: 30_000 })
        const started = Date.now()
        await entry.click()
        await page.locator('.thread-virtual-space').getByText(MARKER).first().waitFor({ state: 'visible', timeout: 60_000 })
        values.push(Date.now() - started)
      } catch (error) {
        console.log(`[BISECT] resume launch ${launch + 1} failed ${String(error).split('\n')[0]}`)
      } finally {
        const pid = app.process().pid
        await killApp(app, pid)
      }
    }
  } finally {
    report('/resume: open resumed thread', values)
    if (!shared) { try { rmSync(root, { recursive: true, force: true }) } catch { /* the runner cleans its temp */ } }
  }
})

test('OXE-583 bisect: Settings, first open', async () => {
  test.setTimeout(900_000)
  const values: number[] = []
  for (let launch = 0; launch < LAUNCHES; launch++) {
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      values.push(await timeDomToggle(page, () => page.getByRole('button', { name: 'Open settings' }).click(), '.settings-center', true))
    } catch (error) {
      console.log(`[BISECT] settings launch ${launch + 1} failed ${String(error).split('\n')[0]}`)
    } finally {
      await killApp(app, pid)
    }
  }
  report('Settings, first open', values)
})

/**
 * Lane Q (v1.6.3 gate, "Mode switch Thread → OxeQuery"): e2e/perf-benchmark.spec.ts's mode-switch flow, one launch per
 * round, three passes after the same setup:
 *  1. gate: the harness's timeModeSwitch exactly (click, two rAF), 6 cycles Code→Thread→OxeQuery→Code;
 *  2. probe: the same switch with timestamps: click return, rAF1, the end of frame 1 (a MessageChannel task posted from
 *     rAF1), the last DOM mutation before rAF2 (MutationObserver), rAF2; plus the gap since the previous switch ended;
 *  3. trace: the gate switch again under Electron contentTracing, the renderer main thread's work between the click
 *     and rAF2 summed by trace event name.
 */
type QMode = 'code' | 'thread' | 'data'
const Q_REPEATS = 6
const Q_LABEL: Record<QMode, string> = { thread: 'C2T', data: 'T2Q', code: 'Q2C' }

async function qGateSwitch(page: import('@playwright/test').Page, mode: QMode, mark?: string): Promise<number> {
  return page.evaluate(async ({ name, mark }) => {
    const button = document.querySelector<HTMLButtonElement>(`button[data-app-mode="${name}"]`)!
    if (mark) performance.mark(`qstart-${mark}`)
    const started = performance.now()
    button.click()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const took = performance.now() - started
    if (mark) performance.mark(`qend-${mark}`)
    if (button.getAttribute('aria-selected') !== 'true') throw new Error(`${name} did not become the active view`)
    return took
  }, { name: mode, mark })
}

/** The gate's switch, timed from the click, run right after `spinMs` of synchronous work in the same task. */
async function qBusySwitch(page: import('@playwright/test').Page, mode: QMode, spinMs: number): Promise<number> {
  return page.evaluate(async ({ name, spinMs }) => {
    const button = document.querySelector<HTMLButtonElement>(`button[data-app-mode="${name}"]`)!
    const until = performance.now() + spinMs
    while (performance.now() < until) { /* a long task, as a heavy switch leaves */ }
    const started = performance.now()
    button.click()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const took = performance.now() - started
    if (button.getAttribute('aria-selected') !== 'true') throw new Error(`${name} did not become the active view`)
    return took
  }, { name: mode, spinMs })
}

/** The animations running in the window now (CSS animations, transitions, script ones), named with their target. */
async function qRunningAnimations(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').map(a => {
    const css = a as Animation & { animationName?: string; transitionProperty?: string }
    const target = (a.effect as KeyframeEffect | null)?.target as Element | null
    const where = target ? `${target.tagName.toLowerCase()}.${String(target.getAttribute('class') ?? '').trim().split(/\s+/).slice(0, 3).join('.')}${target.closest('[data-view]') ? `[in ${target.closest('[data-view]')!.getAttribute('data-view')}${target.closest('.thread-host-hidden, [aria-hidden="true"]') ? ' hidden' : ''}]` : ''}` : '?'
    return `${css.animationName ?? css.transitionProperty ?? a.id ?? 'script'}@${where}`
  }))
}

/** Script frame requests made by the app in an idle `ms` window, and where the first few came from. */
async function qIdleRafs(page: import('@playwright/test').Page, ms: number): Promise<{ count: number; sources: string[] }> {
  return page.evaluate(async (ms) => {
    const original = window.requestAnimationFrame
    let count = 0
    const sources = new Set<string>()
    window.requestAnimationFrame = function (callback: FrameRequestCallback): number {
      count++
      if (sources.size < 6) sources.add(String(new Error().stack ?? '').split('\n').slice(2, 5).map(s => s.trim().replace(/\(?(?:file|https?):\/\/[^)]*\/(?=[^/]+$)/, '(')).join(' < '))
      return original.call(window, callback)
    }
    await new Promise(resolve => setTimeout(resolve, ms))
    window.requestAnimationFrame = original
    return { count, sources: [...sources] }
  }, ms)
}

interface QProbe { total: number; click: number; raf1: number; raf1ts: number; frame1: number; commit: number; mutations: number; gap: number }
async function qProbeSwitch(page: import('@playwright/test').Page, mode: QMode): Promise<QProbe> {
  return page.evaluate(async (name) => {
    const w = window as unknown as { __qEnd?: number }
    const button = document.querySelector<HTMLButtonElement>(`button[data-app-mode="${name}"]`)!
    const muts: number[] = []
    const mo = new MutationObserver(() => { muts.push(performance.now()) })
    mo.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true })
    const started = performance.now()
    const gap = w.__qEnd === undefined ? NaN : started - w.__qEnd
    button.click()
    const click = performance.now() - started
    let raf1 = 0, raf1ts = 0, frame1 = NaN
    await new Promise<void>(resolve => requestAnimationFrame(ts => {
      raf1 = performance.now() - started; raf1ts = ts - started
      const channel = new MessageChannel()
      channel.port1.onmessage = () => { frame1 = performance.now() - started; channel.port1.close() }
      channel.port2.postMessage(0)
      requestAnimationFrame(() => resolve())
    }))
    const end = performance.now()
    w.__qEnd = end
    mo.disconnect()
    const before = muts.filter(t => t <= end)
    const commit = before.length ? before[before.length - 1] - started : NaN
    if (button.getAttribute('aria-selected') !== 'true') throw new Error(`${name} did not become the active view`)
    return { total: end - started, click, raf1, raf1ts, frame1, commit, mutations: before.length, gap }
  }, mode)
}

interface QTraceEvent { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number }
function qTraceBreakdown(file: string): Record<string, Record<string, number[]>> {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as QTraceEvent[] | { traceEvents: QTraceEvent[] }
  const events = Array.isArray(raw) ? raw : raw.traceEvents
  const marks = new Map<string, QTraceEvent>()
  for (const e of events) if (typeof e.name === 'string' && (e.name.startsWith('qstart-') || e.name.startsWith('qend-')) && !marks.has(e.name)) marks.set(e.name, e)
  const out: Record<string, Record<string, number[]>> = {}
  for (const [name, start] of marks) {
    if (!name.startsWith('qstart-')) continue
    const key = name.slice('qstart-'.length)
    const end = marks.get(`qend-${key}`)
    if (!end) continue
    const label = key.replace(/-\d+$/, '')
    const sums: Record<string, number> = {}
    for (const e of events) {
      if (e.ph !== 'X' || e.pid !== start.pid || e.tid !== start.tid || e.dur === undefined) continue
      const a = Math.max(e.ts, start.ts), b = Math.min(e.ts + e.dur, end.ts)
      if (b <= a) continue
      sums[e.name] = (sums[e.name] ?? 0) + (b - a) / 1000
    }
    sums['(window)'] = (end.ts - start.ts) / 1000
    const bucket = (out[label] ??= {})
    for (const [n, v] of Object.entries(sums)) (bucket[n] ??= []).push(v)
  }
  return out
}

test('Lane Q bisect: mode switch Thread to OxeQuery', async () => {
  test.setTimeout(600_000)
  const launches = Number(process.env.BISECT_LAUNCHES ?? 1)
  const gate: Record<string, number[]> = {}
  const probe: Record<string, Record<string, number[]>> = {}
  const traced: Record<string, Record<string, number[]>> = {}
  const idle: Record<string, number[]> = {}
  const busy: Record<string, number[]> = {}
  const anims: Record<string, number[]> = {}
  for (let launch = 0; launch < launches; launch++) {
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      await page.locator('button[data-app-mode="thread"]').click()
      await page.locator('.thread-host').waitFor({ state: 'visible' })
      await page.getByRole('tablist', { name: 'Application view' }).getByRole('tab', { name: 'OxeQuery', exact: true }).click()
      await page.locator('.oq-host').waitFor({ state: 'visible' })
      await page.locator('button[data-app-mode="code"]').click()
      await page.waitForTimeout(250)
      const cycle: QMode[] = ['thread', 'data', 'code']
      for (let i = 0; i < Q_REPEATS; i++) for (const mode of cycle) (gate[Q_LABEL[mode]] ??= []).push(await qGateSwitch(page, mode))
      await page.waitForTimeout(250)
      for (let i = 0; i < Q_REPEATS; i++) for (const mode of cycle) {
        const p = await qProbeSwitch(page, mode)
        const bucket = (probe[Q_LABEL[mode]] ??= {})
        for (const [k, v] of Object.entries(p)) (bucket[k] ??= []).push(v)
      }
      await page.waitForTimeout(250)
      try {
        await app.evaluate(async ({ contentTracing }) => {
          await contentTracing.startRecording({ included_categories: ['toplevel', 'blink.user_timing', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'blink', 'cc', 'gpu', 'viz', 'benchmark'] })
        })
        await page.waitForTimeout(300)
        for (let i = 0; i < Q_REPEATS; i++) for (const mode of cycle) await qGateSwitch(page, mode, `${Q_LABEL[mode]}-${i}`)
        await page.waitForTimeout(300)
        const file = await app.evaluate(async ({ contentTracing }) => contentTracing.stopRecording())
        const breakdown = qTraceBreakdown(file)
        for (const [label, names] of Object.entries(breakdown)) {
          const bucket = (traced[label] ??= {})
          for (const [n, vs] of Object.entries(names)) (bucket[n] ??= []).push(median(vs))
        }
        try { rmSync(file, { force: true }) } catch { /* temp */ }
      } catch (error) {
        console.log(`[BISECT] info trace failed ${String(error).split('\n')[0]}`)
      }
      // 3b. What keeps frames coming: the running animations just before each switch, and 250 ms after it.
      await page.waitForTimeout(250)
      for (const mode of cycle) {
        const before = await qRunningAnimations(page)
        await qGateSwitch(page, mode)
        await page.waitForTimeout(250)
        const after = await qRunningAnimations(page)
        ;(anims[`${Q_LABEL[mode]} before`] ??= []).push(before.length)
        ;(anims[`${Q_LABEL[mode]} after`] ??= []).push(after.length)
        const rafs = await qIdleRafs(page, 500)
        ;(anims[`${Q_LABEL[mode]} idle rAF per 500ms`] ??= []).push(rafs.count)
        if (launch === 0) console.log(`[BISECT] info rafs ${Q_LABEL[mode]} count=${rafs.count} sources=${JSON.stringify(rafs.sources)}`)
        if (launch === 0) console.log(`[BISECT] info anims ${Q_LABEL[mode]} before=${JSON.stringify([...new Set(before)])} after=${JSON.stringify([...new Set(after)])}`)
      }
      // 4. Phase check: the same switch after the window has been idle 300 ms (the frame clock settled on vsync), and
      // 5. right after a 60 ms synchronous task (as after a heavy switch: v1.6.2's Code→Thread took ~65 ms).
      await page.waitForTimeout(250)
      for (let i = 0; i < Q_REPEATS; i++) for (const mode of cycle) {
        await page.waitForTimeout(300)
        ;(idle[Q_LABEL[mode]] ??= []).push(await qGateSwitch(page, mode))
      }
      await page.waitForTimeout(250)
      for (let i = 0; i < Q_REPEATS; i++) for (const mode of cycle) {
        await page.waitForTimeout(300)
        ;(busy[Q_LABEL[mode]] ??= []).push(await qBusySwitch(page, mode, 60))
      }
    } catch (error) {
      console.log(`[BISECT] info laneq launch ${launch + 1} failed ${String(error).split('\n')[0]}`)
    } finally {
      await killApp(app, pid)
    }
  }
  // One value per launch for each metric (the launch's median), so the summary's CI is over launches, as the gate's is.
  for (const label of ['C2T', 'T2Q', 'Q2C']) {
    if (gate[label]) report(`gate ${label}`, [median(gate[label])])
    if (idle[label]) report(`idle ${label}`, [median(idle[label])])
    if (busy[label]) report(`busy60 ${label}`, [median(busy[label])])
    for (const [k, vs] of Object.entries(probe[label] ?? {})) { const ok = vs.filter(v => !Number.isNaN(v)); if (ok.length) report(`probe ${label} ${k}`, [median(ok)]) }
  }
  for (const [k, vs] of Object.entries(anims)) report(`anims ${k}`, [median(vs)])
  const TRACE_NAMES = ['(window)', 'ThreadControllerImpl::RunTask', 'RunTask', 'FunctionCall', 'TimerFire', 'FireAnimationFrame', 'EventDispatch', 'v8.run', 'MinorGC', 'MajorGC', 'UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'Commit', 'HitTest', 'RunMicrotasks', 'ProxyMain::BeginMainFrame', 'LocalFrameView::UpdateLifecyclePhases', 'PageAnimator::serviceScriptedAnimations']
  for (const label of ['C2T', 'T2Q', 'Q2C']) {
    const names = traced[label] ?? {}
    for (const n of TRACE_NAMES) if (names[n]) report(`trace ${label} ${n}`, [median(names[n])])
    const top = Object.entries(names).map(([n, vs]) => [n, median(vs)] as const).sort((a, b) => b[1] - a[1]).slice(0, 25)
    console.log(`[BISECT] info trace-top ${label} ${top.map(([n, v]) => `${n}=${v.toFixed(2)}`).join(' | ')}`)
  }
})
