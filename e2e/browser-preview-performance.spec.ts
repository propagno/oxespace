import { realProfile } from './acceptance/real-app'
import { launchForPerf, packagedExecutable } from './helpers/perf-launch'
import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { togglePanel } from './helpers/panels'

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
          processes: processes.map(({ pid, type, memory }) => ({ pid, type, privateKiB: memory.privateBytes ?? null })),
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
    const before = await snapshot()
    const rendererBefore = await rendererSample()
    const results = []
    for (let cycle = 0; cycle < cycles; cycle++) {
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
    if (process.env.OXE_BROWSER_IDLE_SAMPLES === '1') {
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

test('packaged Browser · role driver, revocation and pause latency', async () => {
  test.skip(!packagedExecutable(), 'Requires the disposable perf copy of the package')
  const { repo, env } = realProfile('browser-roles', { OXESPACE_LOCALE: 'en-US' })
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    res.end(
      req.url === '/frame'
        ? '<button>Dentro</button>'
        : '<title>Browser qualification</title><input type=password value="private-fixture"><div id="host"></div><script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML="<button>Continuar</button>"</script><iframe src="/frame"></iframe>'
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address?.port}/`
  const app = await launchForPerf(env).catch((error) => {
    server.close()
    throw error
  })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('btn-new-workspace').click({ timeout: 30000 })
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-launch-btn').click()
    await togglePanel(page, 'Browser')
    const addressBox = page.locator('.web-preview-address-input')
    await addressBox.fill(url)
    await addressBox.press('Enter')
    const workspaceId = (await page.getByTestId('browser-preview-native').getAttribute('data-workspace-id'))!
    await expect(page.locator('.web-preview-tab[data-active="true"]')).toHaveAttribute('data-loading', 'false')
    const run = async (action: 'waitFor' | 'inspect' | 'status', name = '', operationId = '') =>
      app.evaluate(
        async ({ app: main }, { action, name, workspaceId, repo, operationId, url }) => {
          if (!main.isPackaged) throw Error('Expected packaged app')
          const { join } = process.getBuiltinModule('node:path')
          const { readdirSync } = process.getBuiltinModule('node:fs')
          const { createRequire } = process.getBuiltinModule('node:module')
          const chunks = join(main.getAppPath(), 'out', 'main', 'chunks')
          const matches = readdirSync(chunks).filter((f) => /^preview-automation-.*\.js$/.test(f))
          if (matches.length !== 1) throw Error('Expected exactly one driver entry')
          const { PreviewAutomation } = createRequire(process.execPath)(
            join(chunks, matches[0])
          ) as typeof import('../electron/main/services/browser-preview/preview-automation')
          const g = globalThis as typeof globalThis & {
            browserProbe?: {
              service: InstanceType<typeof PreviewAutomation>
              owner: { kind: 'pane'; id: string }
              token?: string
            }
          }
          const probe: NonNullable<typeof g.browserProbe> =
            g.browserProbe ??
            (g.browserProbe = {
              service: new PreviewAutomation(),
              owner: { kind: 'pane', id: 'qualification' },
              token: undefined
            })
          const input =
            action === 'waitFor'
              ? {
                  action: 'waitFor' as const,
                  operationId,
                  role: 'button',
                  name,
                  condition: 'enabled' as const,
                  expectedUrl: url,
                  targetToken: probe.token
                }
              : { action: action === 'status' ? ('status' as const) : ('inspect' as const) }
          const result = (await probe.service.run(
            workspaceId,
            input,
            () => ({ access: 'full-access', rootPath: repo }),
            probe.owner
          )) as {
            availability?: string
            targetToken?: string
            state?: string
            observed?: { engine?: string }
            loading?: boolean
          }
          if (JSON.stringify(result).includes('private-fixture')) throw Error('Secret in result')
          if (action === 'inspect') probe.token = result.targetToken
          return {
            state: result.state,
            engine: result.observed?.engine,
            availability: result.availability,
            loading: result.loading,
            bound: !!probe.token
          }
        },
        { action, name, workspaceId, repo, operationId, url }
      )
    // The synthetic login must first take control away from the agent.
    await expect.poll(() => run('status')).toMatchObject({ availability: 'access_required', bound: false })
    const agent = page.getByLabel('Agent documentation access')
    await expect(agent).not.toBeChecked()
    // Simulate completion on the fixture only. Keep its secret in the DOM to test redaction.
    await app.evaluate(({ webContents }, target) => {
      const guest = webContents.getAllWebContents().find(c => c.getURL() === target)
      if (!guest) throw Error('Missing login fixture')
      return guest.executeJavaScript("document.querySelector('input[type=password]').hidden = true; true")
    }, url)
    expect((await run('status')).availability).toBe('access_required')
    await agent.click()
    await page.getByRole('button', { name: 'Allow access', exact: true }).click()
    await expect(agent).toBeChecked()
    await expect.poll(() => run('status')).toMatchObject({ loading: false })
    expect((await run('inspect')).bound).toBe(true)
    const started = performance.now()
    expect(await run('waitFor', 'Continuar', 'shadow')).toMatchObject({ state: 'verified', engine: 'playwright' })
    const coldMs = Math.round(performance.now() - started)
    expect(await run('waitFor', 'Dentro', 'frame')).toMatchObject({ state: 'verified', engine: 'playwright' })
    const driverCount = () =>
      app.evaluate(
        ({ app: main }) => main.getAppMetrics().filter((m) => m.name === 'OXESpace Browser accessibility').length
      )
    await expect.poll(driverCount).toBe(1)
    const control = page.getByTestId('browser-automation-bar')
    const samples: number[] = []
    for (let i = 0; i < 50; i++) {
      const elapsed = await control.evaluate(async (node) => {
        const pause = Array.from(node.querySelectorAll('button')).find((el) => el.textContent === 'Pause')
        if (!pause) throw Error('Missing pause control')
        const start = performance.now()
        pause.click()
        while (!node.textContent?.includes('Resume')) {
          if (performance.now() - start > 1500) throw Error('Pause did not respond')
          await new Promise<number>((resolve) => requestAnimationFrame(resolve))
        }
        return performance.now() - start
      })
      samples.push(elapsed)
      expect((await run('status')).availability).toBe('paused')
      await control.getByRole('button', { name: 'Resume', exact: true }).press('Enter')
      await expect(control.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    }
    await expect(run('waitFor', 'Continuar', 'expired')).rejects.toThrow(/stale_target/)
    await run('inspect')
    expect((await run('waitFor', 'Dentro', 'restart')).state).toBe('verified')
    // Exercise the packaged MCP registry with the disposable terminal's own execution.
    // Keep credentials, targets and raw results inside the terminal process.
    const script = join(repo, 'probe.cjs')
    writeFileSync(
      script,
      String.raw`
const env = process.env
const headers = {'Content-Type':'application/json', Authorization:'Bearer '+env.OXESPACE_MCP_TOKEN,
  'X-OXE-Workspace-Id':env.OXESPACE_WORKSPACE_ID, 'X-OXE-Execution-Id':env.OXESPACE_EXECUTION_ID,
  'X-OXE-Execution-Token':env.OXESPACE_EXECUTION_TOKEN}
async function call(args) {
  const response = await fetch('http://127.0.0.1:'+env.OXESPACE_MCP_PORT+'/rpc', {
    method:'POST', headers, signal:AbortSignal.timeout(15000),
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'oxespace_preview_interact',arguments:args}})
  })
  const {result}=await response.json()
  const text=result.content[0].text
  if(text.includes('private-fixture')) throw Error('masking')
  const body=JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}')+1))
  if(result.isError) throw Error(args.action==='inspect' && body.error.code==='PREVIEW_ACTION_FAILED' ? 'inspect-refused' : 'action-refused')
  return body.data
}
async function check(){
  const page = await call({action:'inspect'})
  if(!page.targetToken) throw Error('binding')
  const args={action:'waitFor',role:'button',name:'Dentro',condition:'enabled',operationId:'terminal-role',
    expectedUrl:process.argv[2],targetToken:page.targetToken}
  const result = await call(args)
  return result.state==='verified' && result.observed.engine==='playwright' ? 'verified' : 'unexpected'
}
check().catch(err=>['masking','binding','inspect-refused','action-refused'].includes(err.message)?err.message:'transport')
  .then(status=>require('node:fs').writeFileSync(process.argv[3],status))
`
    )
    const checkTerminal = async (label: string) => {
      const output = join(repo, label + '.txt')
      await page.locator('[data-testid="pane-container"] .xterm').first().click()
      await page.keyboard.type('node "' + script + '" "' + url + '" "' + output + '"')
      await page.keyboard.press('Enter')
      await expect.poll(() => (existsSync(output) ? readFileSync(output, 'utf8') : ''), { timeout: 35000 }).not.toBe('')
      return readFileSync(output, 'utf8')
    }
    expect(await checkTerminal('granted')).toBe('verified')
    await control.getByRole('button', { name: 'End access' }).click()
    expect(await checkTerminal('revoked')).toBe('inspect-refused')
    await expect.poll(async () => (await run('status')).availability).toBe('access_required')
    await expect.poll(driverCount).toBe(0)
    const p95 = [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]
    writeFileSync(test.info().outputPath('pause.json'), JSON.stringify({ coldMs, samples, p95 }))
    console.log(
      '[browser-qualification]',
      JSON.stringify({ coldMs, n: samples.length, p95, max: Math.max(...samples) })
    )
    expect(p95).toBeLessThan(100)
  } finally {
    server.close()
    await app.close()
  }
})
