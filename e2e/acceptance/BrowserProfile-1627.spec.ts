import { realProfile } from './real-app'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { togglePanel } from '../helpers/panels'

process.env.OXE_BROWSER_CYCLES='30'
process.env.OXE_BROWSER_HEAP_METRICS='1'
test('Web Preview startup, tab count and memory baseline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-preview-bench-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const server = createServer((_req, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Preview budget</title><main>Ready</main>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`
  const started = performance.now()
  const app = await launchForPerf({
    ...process.env,
    OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
    ...(packagedExecutable() ? {} : { OXESPACE_E2E_MOCK_NATIVE: '1' }),
    OXESPACE_DB_PATH: join(root, 'db.sqlite3')
  }).catch((error) => {
    server.close()
    throw error
  })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const bootMs = Math.round(performance.now() - started)
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-launch-btn').click()
    const panelStarted = performance.now()
    await togglePanel(page, 'Browser')
    await page.locator('.web-preview-address-input').waitFor({ state: 'visible' })
    const panelMs = Math.round(performance.now() - panelStarted)
    const extended = process.env.OXE_BROWSER_EIGHT_TABS === '1'
    const snapshot = () =>
      app.evaluate(({ app, webContents }, baseUrl) => {
        const processes = app.getAppMetrics()
        const guests = webContents.getAllWebContents().filter((contents) => contents.getURL().startsWith(baseUrl))
        return {
          processCount: processes.length,
          processes: processes.map(({ pid, type, memory }) => ({ pid, type, rssKiB:memory.workingSetSize, privateKiB: memory.privateBytes ?? null })),
          mainHeapKiB: Math.round(process.memoryUsage().heapUsed / 1024),
          sampledAt: Date.now(),
          cpuPercent: processes.reduce((sum, item) => sum + item.cpu.percentCPUUsage, 0),
          privateKiB: process.platform === 'win32' && processes.every(item => typeof item.memory.privateBytes === 'number')
            ? processes.reduce((sum, item) => sum + (item.memory.privateBytes ?? 0), 0)
            : null,
          workingSetMb: Math.round(processes.reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024),
          guestCount: guests.length,
          guestRendererPids: [...new Set(guests.map((guest) => guest.getOSProcessId()))]
        }
      }, url)
    const cycles = Number(process.env.OXE_BROWSER_CYCLES ?? 1)
    if (!Number.isInteger(cycles) || cycles < 1 || cycles > 100) throw Error('Expected 1–100 cycles')
    test.setTimeout(300000 + (cycles - 1) * 30000)
    const diagnostics = process.env.OXE_BROWSER_HEAP_METRICS === '1'
      ? await page.context().newCDPSession(page) : null
    const rendererSample = async () => diagnostics ? {
      heap: await diagnostics.send('Runtime.getHeapUsage'),
      dom: await diagnostics.send('Memory.getDOMCounters')
    } : undefined
    const pid=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())
    await app.evaluate(async ({contentTracing})=>contentTracing.startRecording({ included_categories:['disabled-by-default-memory-infra'], excluded_categories:['*'], memory_dump_config:{triggers:[{mode:'detailed',periodic_interval_ms:1000}]}} as any))
    const before = await snapshot()
    const rendererBefore = await rendererSample()
    const results = []
    try { for (let cycle = 0; cycle < cycles; cycle++) {
      const loadMs: number[] = []
      const checkpoints: Array<Awaited<ReturnType<typeof snapshot>>> = []
      const tabCount = extended ? 8 : 4
      for (let count = 1; count <= tabCount; count++) {
        if (count > 1) await page.getByRole('button', { name: 'New browser tab' }).click()
        const began = performance.now()
        await page.locator('.web-preview-address-input').fill(`${url}?tab=${count}`)
        await page.locator('.web-preview-address-input').press('Enter')
        await expect.poll(async () => (await snapshot()).guestCount).toBe(count)
        await expect(page.locator('.web-preview-tab[data-active="true"]')).toHaveAttribute('data-loading', 'false')
        loadMs.push(Math.round(performance.now() - began))
        if (count === 4 || (extended && (count === 1 || count === 8))) checkpoints.push(await snapshot())
      }
      const withFour = checkpoints.find(sample => sample.guestCount === 4)!
      const closing = performance.now()
      for (let count = tabCount; count > 0; count--) await page.getByRole('button', { name: 'Close tab 1' }).click()
      await expect.poll(async () => (await snapshot()).guestCount).toBe(0)
      await expect.poll(async () => (await snapshot()).processCount).toBe(before.processCount)
      const afterClose = await snapshot()
      const sorted = [...loadMs].sort((a, b) => a - b)
      const result = {
        cycle: cycle + 1,
        closeMs: Math.round(performance.now() - closing),
        packaged: !!packagedExecutable(),
        platform: process.platform,
        bootMs,
        panelMs,
        tabLoadMs: loadMs,
        tabLoadP95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
        before,
        withFour,
        checkpoints,
        afterClose,
        rendererBefore,
        rendererAfter: await rendererSample()
      }
      writeFileSync(test.info().outputPath('browser-preview-performance.json'), JSON.stringify(result, null, 2))
      results.push(result)
      if (cycles > 1) writeFileSync(test.info().outputPath('cycles.json'), JSON.stringify(results, null, 2))
      console.log('[browser-preview-performance]', JSON.stringify(result))
      expect(afterClose.guestCount).toBe(0)
      expect(afterClose.processCount).toBe(before.processCount)
      // Preserve every budget violation. Diagnostic runs continue collecting the
      // trajectory while failing the run, unless growth makes continuing unsafe.
      const retained = afterClose.workingSetMb - before.workingSetMb
      if (diagnostics && retained < 384) expect.soft(retained).toBeLessThan(128)
      else expect(retained).toBeLessThan(128)
      expect(withFour.workingSetMb - before.workingSetMb).toBeLessThan(600)
      expect(panelMs).toBeLessThan(5000)
      expect(result.tabLoadP95Ms).toBeLessThan(3000)
    }
    } finally { const path=await app.evaluate(({contentTracing})=>contentTracing.stopRecording())
    const events=JSON.parse(readFileSync(path,'utf8')).traceEvents
    const mem=events.filter(e=>e.pid===pid && e.args?.dumps?.allocators).map(e=>Object.fromEntries(Object.entries(e.args.dumps.allocators).map(([k,a])=>[k,parseInt(a.attrs?.size?.value??a.attrs?.resident_size?.value??'0',16)]).filter(([k,v])=>v>1048576)))
    console.log('profile-mem',pid,mem.length,events.filter(e=>e.args?.dumps).length)
    for(const s of mem)console.log('allocs-kib',JSON.stringify(Object.fromEntries(Object.entries(s).map(([k,v])=>[k,Math.round(v/1024)]))))
    } if (process.env.OXE_BROWSER_IDLE_SAMPLES === '1') {
      test.setTimeout(test.info().timeout + 920000)
      const idle = []
      const start = performance.now()
      for (const minute of [5, 15]) {
        await new Promise(resolve => setTimeout(resolve, Math.max(0, minute * 60000 - (performance.now() - start))))
        const sample = await snapshot()
        idle.push({ minute, ...sample })
        writeFileSync(test.info().outputPath('idle.json'), JSON.stringify(idle, null, 2))
        expect(sample.guestCount).toBe(0)
        expect(sample.processCount).toBe(before.processCount)
      }
    }
  } finally {
    await app.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})



