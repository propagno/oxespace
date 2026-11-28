/**
 * PERF LANE D BOOT TRACE (OXE-495 boot regression v1.6.2 → 1.6.3). Scratch branch only (oxe-perf-d-profile), never
 * merged; self-contained (Playwright only) so it runs over any product_ref, v1.6.2 included.
 *
 * Launches the built app 3 times on one profile with Chromium startup tracing (toplevel, v8 and V8's sampling profiler)
 * and prints, for the browser process main thread (Electron main JS) and the renderer main thread, the long tasks of
 * the first 3 s and the JS functions with the most self time, per 250 ms slice. Also the main process's oxe: measures.
 * Output lines: `[BOOT] ...`.
 */
import { test, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const OUT = join(process.cwd(), 'test-results', 'lane-d-boot')
const lines: string[] = []
const log = (line: string): void => { lines.push(line); console.log(line) }

interface TraceEvent { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; id?: string; cat?: string; args?: Record<string, unknown> }
interface Node { id: number; parent?: number; callFrame: { functionName: string; url: string; lineNumber?: number; columnNumber?: number } }

function analyze(label: string, events: TraceEvent[]): void {
  const threads = new Map<string, string>()
  const procs = new Map<number, string>()
  for (const e of events) {
    if (e.ph === 'M' && e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, String((e.args as { name?: string })?.name))
    if (e.ph === 'M' && e.name === 'process_name') procs.set(e.pid, String((e.args as { name?: string })?.name))
  }
  const t0 = Math.min(...events.filter(e => e.ts > 0).map(e => e.ts))
  const targets = [...threads.entries()].filter(([, n]) => n === 'CrBrowserMain' || n === 'CrRendererMain')
  for (const [key, name] of targets) {
    const [pid, tid] = key.split(':').map(Number)
    const pname = procs.get(pid) ?? '?'
    if (name === 'CrRendererMain' && !/Renderer/i.test(pname)) continue
    // Top-level tasks.
    const tasks = events.filter(e => e.pid === pid && e.tid === tid && e.ph === 'X' && (e.dur ?? 0) >= 8000 && /RunTask|ThreadControllerImpl|TaskQueueManager/.test(e.name))
    const busy = tasks.filter(e => e.ts - t0 < 3_000_000).reduce((a, e) => a + (e.dur ?? 0), 0) / 1000
    log(`[BOOT] ${label} | ${pname}/${name} pid=${pid} | tasks ≥8 ms in first 3 s: ${tasks.filter(e => e.ts - t0 < 3_000_000).length}, ${busy.toFixed(0)} ms`)
    for (const e of tasks.filter(e => e.ts - t0 < 3_000_000).slice(0, 25)) {
      const src = (e.args as { src_file?: string; src_func?: string; src?: { file?: string; function?: string } } | undefined)
      log(`[BOOT]   task at ${((e.ts - t0) / 1000).toFixed(0)} ms +${((e.dur ?? 0) / 1000).toFixed(1)} ms ${e.name} ${src?.src_func ?? src?.src?.function ?? ''} ${src?.src_file ?? src?.src?.file ?? ''}`)
    }
    // V8 sampling profile of this thread.
    const profileIds = new Set(events.filter(e => e.pid === pid && e.tid === tid && e.name === 'Profile').map(e => e.id))
    const nodes = new Map<number, Node>()
    const samples: Array<{ t: number; node: number }> = []
    for (const e of events) {
      if (e.name !== 'ProfileChunk' || e.pid !== pid || !profileIds.has(e.id)) continue
      const data = (e.args as { data?: { cpuProfile?: { nodes?: Node[]; samples?: number[] }; timeDeltas?: number[] } })?.data
      for (const n of data?.cpuProfile?.nodes ?? []) nodes.set(n.id, n)
      let t = (e.args as { data?: { startTime?: number } })?.data?.startTime ?? e.ts
      const deltas = data?.timeDeltas ?? []
      ;(data?.cpuProfile?.samples ?? []).forEach((s, i) => { t += deltas[i] ?? 0; samples.push({ t, node: s }) })
    }
    samples.sort((a, b) => a.t - b.t)
    if (!samples.length) { log(`[BOOT]   no V8 samples for this thread`); continue }
    const key2 = (n: Node): string => `${n.callFrame.functionName || '(anon)'} ${basename(n.callFrame.url || '-')}:${(n.callFrame.lineNumber ?? 0) + 1}`
    const slices = new Map<number, Map<string, number>>()
    const total = new Map<string, number>()
    const totalUrl = new Map<string, number>()
    for (let i = 0; i < samples.length - 1; i++) {
      const n = nodes.get(samples[i].node)
      if (!n || n.callFrame.functionName === '(idle)') continue
      const dt = (samples[i + 1].t - samples[i].t) / 1000
      if (dt > 20) continue
      const at = samples[i].t - t0
      if (at > 3_000_000) continue
      const slice = Math.floor(at / 250_000)
      const k = key2(n)
      if (!slices.has(slice)) slices.set(slice, new Map())
      slices.get(slice)!.set(k, (slices.get(slice)!.get(k) ?? 0) + dt)
      total.set(k, (total.get(k) ?? 0) + dt)
      // Inclusive by script: every distinct url on the stack.
      const seen = new Set<string>()
      let cur: Node | undefined = n
      while (cur) { const u = basename(cur.callFrame.url || cur.callFrame.functionName); if (!seen.has(u)) { seen.add(u); totalUrl.set(u, (totalUrl.get(u) ?? 0) + dt) } cur = cur.parent !== undefined ? nodes.get(cur.parent) : undefined }
    }
    log(`[BOOT]   JS by script (inclusive, first 3 s): ${[...totalUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k}=${v.toFixed(0)}`).join(' · ')}`)
    log(`[BOOT]   JS self top: ${[...total.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' | ')}`)
    for (const [slice, m] of [...slices.entries()].sort((a, b) => a[0] - b[0])) {
      const sum = [...m.values()].reduce((a, b) => a + b, 0)
      log(`[BOOT]   slice ${slice * 250}-${slice * 250 + 250} ms: ${sum.toFixed(0)} ms JS · ${[...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' | ')}`)
    }
  }
}

test('lane D: startup trace of the main and renderer threads', async () => {
  test.setTimeout(15 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-boottrace-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(OXESPACE_|AI_MEMORY_)/i.test(k)) env[k] = v
  Object.assign(env, { OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root })
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  try {
    for (let launch = 0; launch < 3; launch++) {
      const file = join(OUT, `trace-${launch}.json`)
      const args = launch === 0 ? [] : [`--trace-startup=toplevel,v8,disabled-by-default-v8.cpu_profiler`, `--trace-startup-file=${file}`, '--trace-startup-duration=4', '--trace-startup-format=json']
      const app = await electron.launch({ args: [...args, join(process.cwd(), 'e2e', 'electron-main.cjs')], env })
      const page = await app.firstWindow()
      await page.waitForTimeout(launch === 0 ? 4_000 : 7_000)
      const measures = await app.evaluate(() => performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => `${e.name}=${e.startTime.toFixed(0)}+${e.duration.toFixed(0)}`).join(' ')).catch(() => '')
      log(`[BOOT] launch ${launch} | main measures: ${measures}`)
      const pid = app.process().pid
      await Promise.race([app.close().catch(() => undefined), new Promise(r => setTimeout(r, 15_000))])
      if (pid) { try { process.kill(pid, 0); if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
      if (launch === 0) continue
      if (!existsSync(file)) { log(`[BOOT] launch ${launch} | no trace file written`); continue }
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { traceEvents?: TraceEvent[] } | TraceEvent[]
        const events = Array.isArray(raw) ? raw : raw.traceEvents ?? []
        log(`[BOOT] launch ${launch} | ${events.length} trace events`)
        analyze(`launch ${launch}`, events)
      } catch (error) { log(`[BOOT] launch ${launch} | trace unreadable: ${String(error).slice(0, 200)}`) }
    }
  } finally {
    writeFileSync(join(OUT, 'boot.txt'), `${lines.join('\n')}\n`)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
