/**
 * Memory footprint of the realistic "one long Thread, a few terminals" session.
 *
 * Unlike the perf benchmark this does NOT mock the Thread IPC: the database is seeded with the shape of a real
 * user's (2 Threads x ~6,000 events of 1-8 KB with some 20+ KB tool outputs, plus ~600 checkpoint file images),
 * and the Thread is opened through the production read path. Real PTYs are used for the Code terminals.
 *
 * Reports private bytes per Electron process type (app.getAppMetrics), the main process heap and the renderer
 * heap. With OXESPACE_PERF_GATE=1 the totals are held to the budgets below, which sit 25% above the measured
 * steady state so ordinary variation passes and a new retained structure does not.
 *
 * Build first: npm run build. Run: npx playwright test e2e/memory-footprint.spec.ts
 *
 * OXE-576 DIAGNOSIS COPY (branch oxe-perf-a6-main-ptyhost only, never merged; main's spec is untouched): after the
 * "code only" sample, `[MEMDIAG]` lines carry the main process's committed V8 heap spaces, worker count, thread count
 * and its committed private regions (Windows, VirtualQueryEx), and a last test repeats the Code-only phase with the
 * session-discovery worker switched off (OXESPACE_DIAG_OFF, a scratch switch on the candidate only).
 */
import { modeButton } from './helpers/modes'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from './helpers/perf-launch'
import { memoryBudgetChecks, type MemoryKey } from './helpers/memory-budget'

const ENFORCE_BUDGETS = process.env.OXESPACE_PERF_GATE === '1'
const TERMINALS = Number(process.env.MF_TERMINALS ?? 4)

/**
 * The budgets live in e2e/helpers/memory-budget.ts: private megabytes on Windows, 25% above what the memory-footprint
 * work measured there (total 680, browser 270, renderer 200), and the working set on Linux, which reports no private
 * bytes (OXE-389). The override variables replace a platform's number for a calibration run.
 */
const MEMORY_BUDGET_OVERRIDES_MB: Partial<Record<MemoryKey, number>> = {
  total: Number(process.env.OXESPACE_MEMORY_BUDGET_TOTAL_MB) || undefined,
  browser: Number(process.env.OXESPACE_MEMORY_BUDGET_BROWSER_MB) || undefined,
  renderer: Number(process.env.OXESPACE_MEMORY_BUDGET_RENDERER_MB) || undefined
}
/** JS heaps are the same on every platform: what a long Thread and its terminals may retain after a collection. */
const MAIN_HEAP_GROWTH_MB = 20
const RENDERER_HEAP_MB = 45

function ensureOutJunction(): void {
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists/race */ }
}

async function launch(dbPath: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; pid?: number }> {
  ensureOutJunction()
  const app = await launchForPerf({ ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath, ...extra })
  return { app, page: await app.firstWindow(), pid: app.process().pid }
}

async function stop(app: ElectronApplication, pid?: number): Promise<void> {
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

interface Metrics { webglPanes: number; byType: Record<string, number>; workingSetByType: Record<string, number>; workingSetTotalMb: number; totalMb: number; mainHeapMb: number; mainRssMb: number; rendererHeapMb: number; mainHeapTotalMb: number; mainExternalMb: number }
const mb = (kb: number): number => Math.round(kb / 1024 * 10) / 10

async function sample(app: ElectronApplication, page: Page): Promise<Metrics> {
  // Collect first so garbage that has not been swept yet does not count: this measures what is retained.
  // performance.memory is quantised; the inspector's heap usage is exact.
  const session = await page.context().newCDPSession(page)
  await session.send('HeapProfiler.collectGarbage')
  const rendererHeap = (await session.send('Runtime.getHeapUsage')).usedSize
  await session.detach()
  const main = await app.evaluate(async ({ app: electronApp }) => {
    // Same reason as the renderer: count what is retained, not what has not been swept yet.
    const v8 = process.getBuiltinModule('node:v8')
    v8.setFlagsFromString('--expose_gc')
    ;(process.getBuiltinModule('node:vm').runInNewContext('gc') as () => void)()
    const processes = electronApp.getAppMetrics().map(p => ({ type: p.type, name: p.name ?? '', privateKb: p.memory.privateBytes ?? 0, workingSetKb: p.memory.workingSetSize }))
    const usage = process.memoryUsage()
    return { processes, heap: usage.heapUsed, rss: usage.rss, heapTotal: usage.heapTotal, external: usage.external }
  })
  const byType: Record<string, number> = {}
  for (const p of main.processes) byType[p.type] = (byType[p.type] ?? 0) + mb(p.privateKb)
  // Private bytes exist on Windows only; the working set is read on every platform (the release gate's memory row).
  const workingSetByType: Record<string, number> = {}
  for (const p of main.processes) workingSetByType[p.type] = Math.round(((workingSetByType[p.type] ?? 0) + mb(p.workingSetKb)) * 10) / 10
  const workingSetTotalMb = Math.round(Object.values(workingSetByType).reduce((a, b) => a + b, 0) * 10) / 10
  const total = Object.values(byType).reduce((a, b) => a + b, 0)
  const webglPanes = await page.evaluate(() => document.querySelectorAll('.xterm-screen canvas.xterm-webgl, .xterm-screen > canvas:not(.xterm-link-layer)').length)
  return { webglPanes, byType, workingSetByType, workingSetTotalMb, totalMb: Math.round(total * 10) / 10, mainHeapMb: Math.round(main.heap / 1048576 * 10) / 10, mainRssMb: Math.round(main.rss / 1048576 * 10) / 10, rendererHeapMb: Math.round(rendererHeap / 1048576 * 10) / 10,
    mainHeapTotalMb: Math.round(main.heapTotal / 1048576 * 10) / 10, mainExternalMb: Math.round(main.external / 1048576 * 10) / 10 }
}

// --- OXE-576 diagnosis ---------------------------------------------------------------------------------------------
const REGIONS_CS = String.raw`
using System; using System.Collections.Generic; using System.Linq; using System.Runtime.InteropServices; using System.Text;
public static class OxeVm {
  [StructLayout(LayoutKind.Sequential)] public struct MBI { public IntPtr BaseAddress; public IntPtr AllocationBase; public uint AllocationProtect; public ushort PartitionId; public IntPtr RegionSize; public uint State; public uint Protect; public uint Type; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern UIntPtr VirtualQueryEx(IntPtr h, IntPtr addr, out MBI mbi, UIntPtr len);
  public static string Dump(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) return "{\"error\":\"open\"}";
    var commit = new Dictionary<uint, long>(); var groups = new Dictionary<long, long[]>();
    long addr = 0; MBI m; uint size = (uint)Marshal.SizeOf(typeof(MBI));
    while (addr < 0x7FFFFFFFFFFF && VirtualQueryEx(h, new IntPtr(addr), out m, new UIntPtr(size)) != UIntPtr.Zero) {
      long len = m.RegionSize.ToInt64(); if (len <= 0) break;
      if (m.State == 0x1000) { long c; commit.TryGetValue(m.Type, out c); commit[m.Type] = c + len; }
      if (m.Type == 0x20000 && (m.State == 0x1000 || m.State == 0x2000)) {
        long b = m.AllocationBase.ToInt64(); long[] g; if (!groups.TryGetValue(b, out g)) { g = new long[3]; groups[b] = g; }
        if (m.State == 0x1000) g[0] += len; else g[1] += len; g[2]++;
      }
      addr = m.BaseAddress.ToInt64() + len;
    }
    CloseHandle(h);
    var sb = new StringBuilder("{\"commitKbByType\":{");
    sb.Append(string.Join(",", commit.Select(kv => "\"" + (kv.Key == 0x20000 ? "private" : kv.Key == 0x40000 ? "mapped" : kv.Key == 0x1000000 ? "image" : kv.Key.ToString()) + "\":" + (kv.Value / 1024))));
    sb.Append("},\"privateAllocations\":" + groups.Count + ",\"top\":[");
    sb.Append(string.Join(",", groups.OrderByDescending(kv => kv.Value[0]).Take(30).Select(kv => "[" + (kv.Value[0] / 1024) + "," + (kv.Value[1] / 1024) + "," + kv.Value[2] + "]")));
    var buckets = new long[6]; var bucketKb = new long[6];
    foreach (var g in groups.Values) { long c = g[0]; int i = c < 65536 ? 0 : c < 1048576 ? 1 : c < 4194304 ? 2 : c < 16777216 ? 3 : c < 67108864 ? 4 : 5; buckets[i]++; bucketKb[i] += c / 1024; }
    sb.Append("],\"buckets\":[" + string.Join(",", Enumerable.Range(0, 6).Select(i => "[" + buckets[i] + "," + bucketKb[i] + "]")) + "]}");
    return sb.ToString();
  }
}`

/** Windows only: thread count, private and working set, and the committed private regions grouped by allocation. */
function regions(pid: number | undefined): unknown {
  if (process.platform !== 'win32' || !pid) return null
  try {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-vm-'))
    const cs = join(dir, 'vm.cs'), ps = join(dir, 'vm.ps1')
    writeFileSync(cs, REGIONS_CS)
    writeFileSync(ps, [
      `Add-Type -Path '${cs}'`,
      `$p = Get-Process -Id ${pid}`,
      `$r = [OxeVm]::Dump(${pid})`,
      `Write-Output ('{"threads":' + $p.Threads.Count + ',"privateKb":' + [int64]($p.PrivateMemorySize64 / 1024) + ',"wsKb":' + [int64]($p.WorkingSet64 / 1024) + ',"vm":' + $r + '}')`
    ].join('\n'))
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps], { encoding: 'utf8', timeout: 90_000 })
    return JSON.parse(out.trim().split(/\r?\n/).pop() ?? 'null')
  } catch (error) { return { error: String(error).slice(0, 300) } }
}

/** One `[MEMDIAG]` line: what the main process holds, from V8, the Node report and the OS. */
async function diag(app: ElectronApplication, pid: number | undefined, label: string): Promise<void> {
  const inMain = await app.evaluate(async () => {
    const v8 = process.getBuiltinModule('node:v8')
    const kb = (n: number): number => Math.round(n / 1024)
    const report = (process as unknown as { report: { getReport: () => { workers?: Array<{ javascriptHeap?: { totalMemory?: number; usedMemory?: number } }>; libuv: Array<{ type: string }> } } }).report.getReport()
    const handles: Record<string, number> = {}
    for (const handle of report.libuv) handles[handle.type] = (handles[handle.type] ?? 0) + 1
    const stats = v8.getHeapStatistics()
    return {
      spaces: Object.fromEntries(v8.getHeapSpaceStatistics().map(s => [s.space_name, [kb(s.space_size), kb(s.space_used_size), kb(s.physical_space_size)]])),
      heapKb: { total: kb(stats.total_heap_size), physical: kb(stats.total_physical_size), malloced: kb(stats.malloced_memory), peakMalloced: kb(stats.peak_malloced_memory), external: kb(stats.external_memory), contexts: stats.number_of_native_contexts },
      workers: (report.workers ?? []).map(w => [kb(w.javascriptHeap?.totalMemory ?? 0), kb(w.javascriptHeap?.usedMemory ?? 0)]),
      handles,
      oxeDiag: (globalThis as unknown as { __oxeDiag?: Record<string, number> }).__oxeDiag ?? {},
      info: await process.getProcessMemoryInfo()
    }
  }).catch(error => ({ error: String(error).slice(0, 200) }))
  console.log(`[MEMDIAG] ${label} ${JSON.stringify({ side: process.env.GATE_SIDE ?? '', round: process.env.GATE_ROUND ?? '', main: inMain, os: regions(pid) })}`)
}

test('memory footprint: one long Thread, four terminals, seeded history', async () => {
  test.setTimeout(240_000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-memory-'))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  // oxespace.sqlite3: a packaged launch (helpers/perf-launch.ts) keeps its database at <user-data-dir>/oxespace.sqlite3.
  const dbPath = join(root, 'oxespace.sqlite3')

  // Phase 1: let the app create and migrate its own database and a workspace, then stop it.
  let workspaceId: string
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

  // Seed with the real schema, on Electron's Node so the native module matches.
  const electronBinary = (await import('electron') as unknown as { default: string }).default
  execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, repo, '2', process.env.MF_EVENTS ?? '6000', process.env.MF_FILES ?? '600'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })

  // Phase 2: the session being measured.
  const { app, page, pid } = await launch(dbPath)
  try {
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    // Agent CLIs that draw into the normal screen (Claude, Codex) leave their whole session in the scrollback.
    const lines = Number(process.env.MF_OUTPUT_LINES ?? 20_000)
    if (lines > 0) {
      const panes = page.getByTestId('terminal-pane')
      for (let index = 0; index < TERMINALS; index++) {
        await panes.nth(index).click()
        await page.keyboard.type(`node -e "for(let i=0;i<${lines};i++)console.log('line '+i+' '+'x'.repeat(100))"`)
        await page.keyboard.press('Enter')
      }
      await page.waitForTimeout(20_000)
    }
    await page.waitForTimeout(3_000)
    const codeOnly = await sample(app, page)
    console.log(`[MEMORY] code only ${JSON.stringify(codeOnly)}`)
    await diag(app, pid, 'code only')

    await modeButton(page, 'thread').click()
    await page.getByText('Long conversation 1').first().click()
    await page.locator('.thread-virtual-space').waitFor({ timeout: 30_000 })
    await page.waitForTimeout(8_000)
    const thread = await sample(app, page)
    console.log(`[MEMORY] thread open ${JSON.stringify(thread)}`)
    // OXE-412: opening the long Thread must not grow the main heap with its history; since #906 the sidebar's sessions
    // read parsed every stored tool event (about 70 MB here), which no later sample showed once collected.
    if (ENFORCE_BUDGETS) expect(thread.mainHeapTotalMb - codeOnly.mainHeapTotalMb, 'opening a long Thread must not grow the main heap with its history').toBeLessThanOrEqual(MAIN_HEAP_GROWTH_MB)

    // Scroll to the top and back: the renderer must not keep what it scrolled past.
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = 0 })
    await page.waitForTimeout(2_000)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(5_000)
    const scrolled = await sample(app, page)
    console.log(`[MEMORY] thread scrolled ${JSON.stringify(scrolled)}`)

    if (ENFORCE_BUDGETS) {
      expect(scrolled.webglPanes, 'hidden terminals give their WebGL renderer back').toBe(0)
      expect(scrolled.mainHeapMb - codeOnly.mainHeapMb, 'opening a long Thread must not leave its history parsed in the main process').toBeLessThanOrEqual(MAIN_HEAP_GROWTH_MB)
      expect(scrolled.rendererHeapMb, 'renderer heap with a long Thread and four filled terminals').toBeLessThanOrEqual(RENDERER_HEAP_MB)
      // A 0 MB reading fails as an invalid measurement; Linux is held to its working set (OXE-389).
      for (const check of memoryBudgetChecks(scrolled, process.platform, MEMORY_BUDGET_OVERRIDES_MB)) {
        if (check.value > 0) expect(check.value, check.message).toBeLessThanOrEqual(check.budget)
        else expect(check.ok, check.message).toBe(true)
      }
    }
  } finally { await stop(app, pid) }
})

// OXE-576 diagnosis: the Code-only phase again, with the session-discovery worker switched off on the candidate
// (the previous releases ignore the switch, so their line is a second default sample).
test('memory diag: code only, session-discovery worker off', async () => {
  test.setTimeout(240_000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-memdiag-'))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const dbPath = join(root, 'oxespace.sqlite3')
  const extra = { OXESPACE_DIAG_OFF: 'discovery-worker' }
  let workspaceId: string
  {
    const { app, page, pid } = await launch(dbPath, extra)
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
  execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, repo, '2', process.env.MF_EVENTS ?? '6000', process.env.MF_FILES ?? '600'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })
  const { app, page, pid } = await launch(dbPath, extra)
  try {
    await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
    await expect(page.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(TERMINALS, { timeout: 60_000 })
    const lines = Number(process.env.MF_OUTPUT_LINES ?? 20_000)
    if (lines > 0) {
      const panes = page.getByTestId('terminal-pane')
      for (let index = 0; index < TERMINALS; index++) {
        await panes.nth(index).click()
        await page.keyboard.type(`node -e "for(let i=0;i<${lines};i++)console.log('line '+i+' '+'x'.repeat(100))"`)
        await page.keyboard.press('Enter')
      }
      await page.waitForTimeout(20_000)
    }
    await page.waitForTimeout(3_000)
    console.log(`[MEMDIAGSAMPLE] discovery off ${JSON.stringify(await sample(app, page))}`)
    await diag(app, pid, 'discovery off')
  } finally { await stop(app, pid) }
})
