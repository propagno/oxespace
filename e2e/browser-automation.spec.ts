import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { _electron as electron, chromium, expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PreviewAutomation } from '../electron/main/services/browser-preview/preview-automation'
import { layoutAtWidth, setAppearance } from './helpers/launch'
import { togglePanel } from './helpers/panels'
import { withoutBrowserApproval } from './helpers/browser-approval'

const points = [2, 12.5, 27]
const player = `<!doctype html><meta charset="utf-8"><title>Review fixture</title>
<style>body{margin:0;background:#132236;color:white;font:15px system-ui} video{display:block;width:100%;max-width:320px}h2,p{margin:12px}</style>
<video muted playsinline aria-label="Montagem" src="/timing.mp4"></video>
<h2>Revisão de montagem</h2><p>30 s · 30 fps</p>
<select aria-label="Idioma"><option value="en">English</option><option value="pt">Português</option></select>
<label>Buscar<input type=search id=query></label><label><input type=checkbox id=active>Ativos</label>
<button type=button id=details>Detalhes</button><h3 id=summary hidden>Cliente RN-42</h3>
<div id="host"></div><video style="margin-top:1800px" muted src="/timing.mp4"></video>
<script>
document.querySelector('#details').addEventListener('click',()=>document.querySelector('#summary').hidden=false)
document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<button>Continuar</button><span id="choice">Revisar</span><button aria-labelledby="choice"></button>'
for(const v of document.querySelectorAll('video')){
 for(const name of ['play','pause','seeked'])v.addEventListener(name,()=>fetch('/log/'+(v===document.querySelector('video')?'main':'other')+'/'+name))
}
</script>`
async function fixture() {
  const media = readFileSync(join(process.cwd(), 'e2e/fixtures/browser-timing.mp4'))
  const events: string[] = []
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/log/')) {
      if (!req.headers.cookie?.includes('qa-session=fixture-only')) {
        res.writeHead(403)
        res.end()
        return
      }
      events.push(req.url)
      res.writeHead(204)
      res.end()
      return
    }
    if (req.url === '/timing.mp4') {
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
      const start = Number(range?.[1] ?? 0),
        end = Math.min(Number(range?.[2] || media.length - 1), media.length - 1)
      if (start > end) {
        res.writeHead(416)
        res.end()
        return
      }
      res.writeHead(range ? 206 : 200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': 'video/mp4',
        ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + media.length } : {})
      })
      res.end(media.subarray(start, end + 1))
      return
    }
    res.setHeader('Set-Cookie','qa-session=fixture-only; HttpOnly; SameSite=Strict; Path=/')
    res.setHeader('Content-Type', 'text/html')
    res.end(player)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing fixture port')
  return {
    events,
    url: 'http://127.0.0.1:' + address.port + '/',
    close: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}

for (const surface of ['Code', 'Chat'])
  test(
    'V01 · ' + surface + ' native MCP controls a real guest and returns evidence of the requested frame',
    async ({ browserName }, info) => {
      expect(browserName).toBe('chromium')
      const measurePauses = process.env.OXE_BROWSER_PAUSE_STRESS === '1'
      test.setTimeout(measurePauses ? 360000 : 120000)
      const pt = surface === 'Chat' && process.env.OXE_BROWSER_PT === '1'
      const root = mkdtempSync(join(tmpdir(), 'oxe-video-')),
        repo = join(root, 'repo')
      mkdirSync(repo)
      const handlers = join(root, 'handlers.mjs')
      await build({
        entryPoints: ['electron/main/mcp-internal/tool-registry.ts'],
        outfile: handlers,
        bundle: true,
        platform: 'node',
        format: 'esm',
        external: ['electron']
      })
      const { events, url, close } = await fixture()
      const env = { ...process.env }
      delete env.OXESPACE_BROWSER_AUTOMATION
      const app = await electron.launch({
        args: [join(process.cwd(), 'e2e/electron-main.cjs')],
        env: {
          ...env,
          OXESPACE_LOCALE: pt ? 'pt-BR' : 'en-US',
          OXESPACE_E2E_PREVIEW_HANDLERS: handlers,
          OXESPACE_E2E_PREVIEW_SERVICE: '1',
          OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
          OXESPACE_E2E_MOCK_NATIVE: '1',
          OXESPACE_DB_PATH: join(root, 'db.sqlite3')
        }
      })
      try {
        const page = await app.firstWindow()
        await page.waitForURL(/index\.html/)
        await app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          win.show()
          win.focus()
        })
        if (pt) await setAppearance(page, 'dark')
        // Give the real guest a consistent initial viewport for pointer hit-testing.
        await layoutAtWidth(app, page, 1440, 900)
        await page.getByTestId('btn-new-workspace').click()
        await page.getByTestId('wizard-dir-input').fill(repo)
        await page.getByTestId('wizard-launch-btn').click()
        if (surface === 'Chat') {
          await installThreadFixtures(app, repo)
          await registerThreadProject(app, page, repo)
          await openThreadWithState(app, page, repo, 'conversation')
          await page
            .locator('.thread-header-panel')
            .and(page.getByRole('button', { name: /Browser|Preview|Navegador|Prévia/i }))
            .first()
            .click({ timeout: 10000 })
        } else await togglePanel(page, 'Browser')
        const panel = page.locator('.web-preview-panel:visible')
        const ownerKey = (await panel.getAttribute('data-browser-owner'))!
        const qaProfile = process.env.OXE_BROWSER_AUTH_QA === '1'
        if (qaProfile) {
          const options = panel.locator('.browser-options summary')
          await options.click()
          const keep = panel.getByLabel(pt ? 'Manter login' : 'Keep login')
          await keep.click()
          await expect(keep).toBeChecked()
          const slot = panel.getByRole('combobox',{name:pt ? 'Perfil de login' : 'Login profile'})
          await slot.selectOption('reseller')
          await expect(slot).toHaveValue('reseller')
          await panel.screenshot({path:info.outputPath('profile.png')})
          await options.click()
        }
        const panelReadyAt = surface === 'Code' ? await page.evaluate(() => performance.now()) : 0
        const address = page.locator('.web-preview-address-input')
        await address.fill(url)
        await address.press('Enter')
        const workspaceId = (await page.getByTestId('browser-preview-native').getAttribute('data-workspace-id'))!
        const drive = (args: Record<string, unknown>, capture = false) =>
          app.evaluate(
            async ({ nativeImage }, { args, workspaceId, repo, capture, ownerKey }) => {
              const g = globalThis as unknown as {
                previewHandlers: Promise<typeof import('../electron/main/mcp-internal/tool-registry')>
                preview: PreviewAutomation
                identity?: { kind: 'pane' | 'thread'; id: string }
              }
              const { findTool } = await g.previewHandlers
              const owner = (g.identity ??= ownerKey.startsWith('thread:')
                ? { kind: 'thread', id: ownerKey.slice(7) }
                : { kind: 'pane', id: 'test-pane' })
              const execution = { workspaceId, canonicalRoot: repo, access: 'full-access', owner }
              const tool = findTool(capture ? 'oxespace_capture_web_preview' : 'oxespace_preview_interact')!
              const response = await tool.handler(args, {
                workspaceId,
                executionId: 'test',
                executionToken: 'test',
                executions: { authenticate: () => execution },
                workspaceServ: {
                  list: () => [{ rootPath: repo }],
                  get: () => ({ id: workspaceId, rootPath: repo, panes: [owner] })
                },
                documentation: async () => ({ preview: g.preview })
              } as never)
              if (capture) {
                const png = (response.content[0] as { data: string }).data
                const pixel = nativeImage
                  .createFromBuffer(Buffer.from(png, 'base64'))
                  .crop({ x: 10, y: 10, width: 1, height: 1 })
                  .toBitmap()
                return { rgb: [pixel[2], pixel[1], pixel[0]], png }
              }
              const body = JSON.parse((response.content[0] as { text: string }).text)
              return body.data ?? body.error
            },
            { args, workspaceId, repo, capture, ownerKey }
          )
        if (qaProfile) {
          await expect(panel.getByLabel(pt ? 'Acesso de documentação dos agentes' : 'Agent documentation access')).toBeChecked()
          await expect.poll(async () => (await drive({action:'status'})).profile).toBe('reseller')
          const check = {action:'inspect',expectedProfile:'reseller',accountLabel:'Revisão de montagem'}
          const wrong = await drive({...check,expectedProfile:'admin'})
          expect(wrong.accountCheck).toBe('profile_mismatch')
          expect(wrong.snapshot).toBeUndefined()
          const absent = await drive({...check,accountLabel:'Cliente RN-42'})
          expect(absent.accountCheck).toBe('not_confirmed')
          expect(absent.targetToken).toBeUndefined()
          const blocked = await drive({action:'click',selector:'#details',expectedUrl:url})
          expect(blocked.code).toBe('PREVIEW_ACTION_FAILED')
          expect((await drive(check)).accountCheck).toBe('label_visible')
        }
        await expect.poll(async () => (await drive({ action: 'status' })).capabilities).toContain('mediaSeek')
        await expect.poll(async () => (await drive({ action: 'status' })).loading).toBe(false)
        expect((await drive({ action: 'status' })).capabilities).toHaveLength(16)
        const inspected = await drive({ action: 'inspect' })
        const { targetToken, snapshot } = inspected
        const ref = snapshot.elements.find((el: { label: string }) => el.label === 'Montagem').ref
        const invoke = (action: string, extra: Record<string, unknown> = {}) =>
          drive({ action, expectedUrl: url, targetToken, operationId: action, ...extra })
        const located = await invoke('locate', { role: 'button', name: 'Continuar' })
        expect(located.state).toBe('verified')
        expect(
          (await invoke('locate', { role: 'button', name: 'Revisar', operationId: 'labelledby' })).observed.matched
        ).toBe(true)
        expect((await invoke('mediaState', { ref })).observed.duration).toBeCloseTo(30, 1)
        // The access hint must stay clear of the native guest while the agent works.
        const mode = page.getByRole('combobox', { name: pt ? 'Controle do agente' : 'Agent control' })
        if (surface === 'Chat') {
          await panel.getByLabel(pt ? 'Acesso de documentação dos agentes' : 'Agent documentation access').press('Tab')
          await expect(mode).toBeFocused()
        } else {
          await page.mouse.move(1, 1)
          // TitleTooltips intentionally discards pointerover for 450 ms after a click.
          // Count navigation time toward that interval, then send one real hover.
          await page.waitForFunction(start => performance.now() - start >= 450, panelReadyAt)
          await mode.hover()
        }
        await expect(page.getByRole('tooltip')).toHaveAttribute('data-side', 'top')
        expect((await drive({action:'status'})).availability).toBe('ready')
        expect((await invoke('mediaPlay', { ref })).state).toBe('verified')
        expect((await invoke('mediaPause', { ref })).state).toBe('verified')
        const report = []
        for (const [index, seconds] of points.entries()) {
          const input = { ref, seconds, operationId: 'seek' + index }
          const result = await invoke('mediaSeek', input)
          expect(result).toMatchObject({ state: 'verified', observed: { framePresented: true } })
          expect(Math.abs(result.observed.currentTime - seconds)).toBeLessThanOrEqual(0.1)
          expect(await invoke('mediaSeek', input)).toEqual(result)
          const { rgb, png } = await drive({ targetToken }, true)
          expect(rgb[index]).toBeGreaterThan(210)
          writeFileSync(info.outputPath('frame-' + index + '.png'), Buffer.from(png, 'base64'))
          report.push({ seconds, rgb, result })
        }
        await expect.poll(() => events.filter((e) => e === '/log/main/seeked').length).toBe(3)
        expect(events.some((e) => e.includes('other'))).toBe(false)
        await expect.poll(async () => (await drive({action:'network'})).requests).toEqual(
          expect.arrayContaining([expect.objectContaining({method:'GET',status:204,outcome:'response'})]))
        const network = await drive({action:'network'})
        expect(network.report.captures.length).toBeGreaterThanOrEqual(3)
        expect(JSON.stringify(network)).not.toMatch(/fixture-only|qa-session|\/log\/main/)
        if (qaProfile) expect(network.report.lastAccountCheck).toBe('label_visible')
        writeFileSync(info.outputPath('network.json'),JSON.stringify(network,null,2))
        await expect(page.getByTestId('approval-dialog')).toHaveCount(0)
        await page.screenshot({ path: info.outputPath('controls.png') })
        const windowPng = await app.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64')
        )
        writeFileSync(info.outputPath('window.png'), Buffer.from(windowPng, 'base64'))
        const deferred = await invoke('waitFor', {
          role: 'button',
          name: 'Revisar',
          condition: 'enabled',
          defer: true,
          operationId: 'deferred1'
        })
        expect(deferred.state).toBe('pending')
        await expect
          .poll(async () => (await invoke('operationResult', { operationId: 'deferred1' })).state, { timeout: 12000 })
          .toBe('verified')
        const roleState = await invoke('waitFor', { role: 'button', name: 'Continuar', condition: 'enabled' })
        expect(roleState).toMatchObject({ state: 'verified', observed: { engine: 'playwright', matched: true } })
        expect((await invoke('mediaSeek', { ref, seconds: 44, operationId: 'out-of-range' })).state).toBe(
          'outside_seekable'
        )
        const field = snapshot.elements.find((e:{label:string})=>e.label==='Buscar').ref
        const active = snapshot.elements.find((e:{label:string})=>e.label==='Ativos').ref
        expect((await invoke('focus',{ref:field})).state).toBe('verified')
        expect((await invoke('typeText',{ref:field,text:'Aurora'})).state).toBe('verified')
        expect((await invoke('check',{ref:active})).observed.checked).toBe(true)
        expect((await invoke('uncheck',{ref:active})).observed.checked).toBe(false)
        expect((await invoke('diagnostics')).observed.viewport.width).toBeGreaterThan(0)
        expect((await invoke('waitFor',{by:'label',name:'Buscar',condition:'visible',operationId:'label'})).state).toBe('verified')
        const details={selector:'#details',expectRole:'heading',expectName:'Cliente RN-42',expectCondition:'visible',operationId:'details'}
        const clickDetails = () => withoutBrowserApproval(page, 'click #details', () => invoke('click', details))
        const receipt=await clickDetails()
        expect(receipt.state).toBe('verified')
        expect(await clickDetails()).toEqual(receipt)
        await expect(page.getByRole('button', {
          name: pt ? 'Copiar teste Playwright apenas para botões comuns' : 'Copy Playwright test for common buttons only'
        })).toBeVisible()
        const crop=await drive({targetToken,selector:'#query'},true)
        expect(crop.png).toBeTruthy()
        for (let index=0; index<100; index++) {
          const action=index%2===0?'check':'uncheck'
          const result=await invoke(action,{ref:active,operationId:'routine-'+index})
          expect(result).toMatchObject({state:'verified',approvalMs:0,observed:{checked:index%2===0}})
        }
        await expect(page.getByTestId('approval-dialog')).toHaveCount(0)
        const select = snapshot.elements.find((el: { label: string }) => el.label === 'Idioma').ref
        const dialog = page.getByTestId('approval-dialog')
        const selected = await withoutBrowserApproval(page,'select option',()=>invoke('selectOption',{ref:select,option:'pt'}))
        expect(selected).toMatchObject({state:'verified',approvalMs:0})
        const fixtureScript = (script: string) => app.evaluate(({ webContents }, { target, script }) =>
          webContents.getAllWebContents().find(item => item.getURL() === target)!.executeJavaScript(script),
          { target: url, script })
        await fixtureScript(`
          const panel = document.createElement('section')
          panel.id = 'guard-fixtures'
          panel.innerHTML = '<form action="/delete"><button id="queryBtn">Filtrar</button></form>' +
            '<div data-action="remove"><button id="actionBtn">Detalhes</button></div>' +
            '<button id="invisible" style="opacity:0">Detalhes</button>'
          panel.addEventListener('click', event => { event.preventDefault(); panel.dataset.called = 'yes' })
          panel.insertAdjacentHTML('beforeend', '<button>Salvar</button><button>Salvar</button>' +
            '<label>Search<input type=search value="private-fixture-value"></label>' +
            '<input hidden type=password aria-label="Access key" value="private-fixture-key">')
          document.body.prepend(panel)
          window.scrollTo(0, document.body.scrollHeight)
          true
        `)
        for (const name of ['Buscar', 'Search']) {
          const fieldResult = await invoke('locate', { by: 'label', name, operationId: 'field-' + (name === 'Buscar' ? 'pt' : 'en') })
          expect(fieldResult.observed.matched).toBe(true)
          expect(JSON.stringify(fieldResult)).not.toContain('private-fixture')
        }
        expect((await invoke('locate', { role: 'button', name: 'Salvar', operationId: 'duplicate' })).state)
          .toBe('ambiguous_target')
        expect((await invoke('waitFor', { role: 'button', name: 'Salvar', condition: 'visible', operationId: 'duplicate-wait' })).state)
          .toBe('ambiguous_target')
        const secret = await invoke('locate', { by: 'label', name: 'Access key', operationId: 'secret' })
        expect(secret.observed?.matched).not.toBe(true)
        expect(JSON.stringify(secret)).not.toContain('private-fixture')
        await fixtureScript('window.scrollTo(0,0);true')
        // A denial turns off automatic authorization for subsequent operations.
        // Exercise the covered-target guard while routine clicks are still enabled.
        const hidden = await invoke('click', { selector: '#invisible', operationId: 'hidden-control' })
        expect(hidden.state).not.toBe('verified')
        // Verify the synthetic submission is dispatched exactly once without a permission dialog.
        const submit = await withoutBrowserApproval(page,'form submission',()=>invoke('click',{selector:'#queryBtn',operationId:'full-submit'}))
        expect(submit.dispatched).toBe(true)
        await expect.poll(()=>fixtureScript("document.getElementById('guard-fixtures').dataset.called")).toBe('yes')
        await fixtureScript("delete document.getElementById('guard-fixtures').dataset.called;true")
        await expect(mode).toHaveValue('autonomous')
        await mode.selectOption('assisted')
        await expect(mode).toHaveValue('assisted')
        // The 100 routine actions and autonomous form checks nearly fill the 128 receipts.
        // Use a new execution for assisted denials, login interruption, pagination and pause.
        await app.evaluate(() => {
          const state = globalThis as unknown as { identity: { kind: string; id: string } }
          state.identity = { ...state.identity }
        })
        const assisted = await drive({action:'inspect'})
        for (const id of ['queryBtn', 'actionBtn']) {
          await expect.poll(async () => (await drive({ action: 'status' })).availability).toBe('ready')
          const attempt = invoke('click', { targetToken:assisted.targetToken, selector: '#' + id, operationId: 'guard-' + id })
          await dialog.locator('[data-intent="deny"]').first().click({ timeout: 8000 })
          expect(await attempt).toMatchObject({ code: 'PREVIEW_ACTION_FAILED', message: 'User declined browser action' })
          await expect(dialog).toHaveCount(0)
        }
        // A login challenge cancels an already visible request without recording a user denial.
        await expect.poll(async () => (await drive({ action: 'status' })).availability).toBe('ready')
        const interrupted = invoke('click', { targetToken:assisted.targetToken, selector: '#queryBtn', operationId: 'login-interrupt' })
        await expect(dialog).toBeVisible()
        await fixtureScript("document.querySelector('#guard-fixtures input[type=password]').hidden = false; true")
        await expect(dialog).toHaveCount(0)
        expect(await interrupted).toMatchObject({ code: 'PREVIEW_ACTION_FAILED', message: expect.stringContaining('Preview approval cancelled') })
        expect(await drive({ action: 'status' })).toMatchObject({ availability: 'access_required', tabId: null })
        expect(await fixtureScript("document.getElementById('guard-fixtures').dataset.called || 'untouched'")).toBe('untouched')
        await fixtureScript("document.getElementById('guard-fixtures').remove(); true")
        const restoreAccess = panel.getByLabel(pt ? 'Acesso de documentação dos agentes' : 'Agent documentation access')
        await expect(restoreAccess).not.toBeChecked()
        await restoreAccess.click()
        await page.getByRole('button', { name: pt ? 'Permitir acesso' : 'Allow access', exact: true }).click()
        await expect(restoreAccess).toBeChecked()
        await mode.selectOption('autonomous')
        await expect(mode).toHaveValue('autonomous')
        await fixtureScript(`
          document.body.insertAdjacentHTML('beforeend','<section id="sparse">' + '<button hidden></button>'.repeat(600) + '<button>Final item</button></section>')
          true`)
        const sparse = await drive({action:'inspect'})
        expect(sparse.snapshot.elements).toContainEqual(expect.objectContaining({label:'Final item'}))
        await fixtureScript("document.getElementById('sparse').remove();true")
        writeFileSync(info.outputPath('review.json'), JSON.stringify({ events, report }, null, 2))
        await app.evaluate(({webContents},target)=>webContents.getAllWebContents().find(item=>item.getURL()===target)!.executeJavaScript(
          `document.body.insertAdjacentHTML('beforeend','<section role="grid">'+Array.from({length:10000},(_,i)=>'<div role="row">Row '+i+'</div>').join('')+'</section>');true`),url)
        const firstPage=await drive({action:'inspect'})
        expect(firstPage.snapshot.elements.length).toBeLessThanOrEqual(100)
        expect(Buffer.byteLength(JSON.stringify(firstPage.snapshot))).toBeLessThanOrEqual(30000)
        expect(firstPage.snapshot.nextOffset).toBeGreaterThan(0)
        const more=await drive({action:'inspect',offset:firstPage.snapshot.nextOffset})
        expect(more.snapshot.elements[0].index).toBeGreaterThanOrEqual(firstPage.snapshot.nextOffset)
        await mode.selectOption('assisted')
        await expect(mode).toHaveValue('assisted')
        const fresh = await drive({ action: 'inspect' })
        const activeRef = fresh.snapshot.elements.find((el: { label: string }) => el.label === 'Montagem').ref
        const approval = invoke('mediaPlay', {
          targetToken: fresh.targetToken,
          operationId: 'assisted-play',
          ref: activeRef
        })
        await dialog.locator('[data-intent="allow"]').click({ timeout: 8000 })
        expect((await approval).state).toBe('verified')
        await expect(dialog).toHaveCount(0)
        const waiting = await invoke('waitFor', {
          targetToken: fresh.targetToken,
          operationId: 'interrupt',
          role: 'button',
          name: 'Missing',
          condition: 'visible',
          defer: true
        })
        expect(waiting).toMatchObject({ state: 'pending' })
        const bar = page.getByTestId('browser-automation-bar')
        const pauseButton = bar.getByRole('button', { name: pt ? 'Pausar' : 'Pause', exact: true })
        await pauseButton.press('Enter')
        const resumeButton = bar.getByRole('button', { name: pt ? 'Retomar' : 'Resume' })
        await expect(resumeButton).toBeVisible()
        await bar.screenshot({ path: info.outputPath('paused.png') })
        const paused = await drive({ action: 'status' })
        expect(paused).toMatchObject({ availability: 'paused', tabId: null })
        expect(Object.keys(paused).sort()).toEqual(['availability', 'contractVersion', 'next', 'tabId'])
        await resumeButton.press('Space')
        await expect(pauseButton).toBeVisible()
        expect((await invoke('mediaPlay', { ref, operationId: 'stale' })).code).toBe('PREVIEW_ACTION_FAILED')
        expect(
          (await invoke('operationResult', { targetToken: fresh.targetToken, operationId: 'interrupt' })).code
        ).toBe('PREVIEW_ACTION_FAILED')
        if (measurePauses) {
          // Keep the pause stress series in its own execution budget as well.
          await app.evaluate(() => {
            const state = globalThis as unknown as { identity: { kind: string; id: string } }
            state.identity = { ...state.identity }
          })
          const timings: number[] = []
          for (let index = 0; index < 100; index++) {
            const { targetToken } = await drive({ action: 'inspect' })
            const operationId = 'pause-stress-' + index
            const pendingWait = await invoke('waitFor', {
              targetToken, operationId, role: 'button', name: 'Missing', condition: 'visible', defer: true
            })
            expect(pendingWait, operationId).toMatchObject({ state: 'pending' })
            await pauseButton.evaluate(button => {
              button.addEventListener('keydown', () => {
                const start = performance.now()
                const initial = button.textContent
                delete button.dataset.qaPause
                const frame = () => {
                  if (button.textContent !== initial) button.dataset.qaPause = String(performance.now() - start)
                  else if (button.isConnected && performance.now() - start < 5000) requestAnimationFrame(frame)
                }
                requestAnimationFrame(frame)
              }, { once: true })
            })
            await pauseButton.press('Enter')
            await expect(resumeButton).toHaveAttribute('data-qa-pause', /[0-9]/)
            timings.push(Number(await resumeButton.getAttribute('data-qa-pause')))
            expect(await drive({ action: 'status' })).toMatchObject({ availability: 'paused', tabId: null })
            await resumeButton.press('Space')
            await expect(pauseButton).toBeVisible()
            expect((await invoke('operationResult', { targetToken, operationId })).code).toBe('PREVIEW_ACTION_FAILED')
          }
          const sorted = [...timings].sort((a, b) => a - b)
          console.log('[pause]', surface, JSON.stringify({ n: timings.length, p50: sorted[49], p95: sorted[94], max: sorted[99] }))
          await info.attach('pause.json', { body: JSON.stringify(timings), contentType: 'application/json' })
          expect(sorted[94]).toBeLessThan(100)
        }
        if (surface === 'Code') {
          const before = await app.evaluate(({ webContents }, target) => {
            const guest = webContents.getAllWebContents().find((item) => item.getURL() === target)!
            const id = guest.id
            guest.forcefullyCrashRenderer()
            return id
          }, url)
          await expect(panel.getByLabel('Agent documentation access')).not.toBeChecked()
          const retry = panel.getByRole('button', { name: 'Retry', exact: true })
          await expect(retry).toBeVisible()
          await panel.screenshot({ path: info.outputPath('recovery.png') })
          await retry.click()
          await expect
            .poll(() =>
              app.evaluate(
                ({ webContents }, { url, before }) =>
                  webContents
                    .getAllWebContents()
                    .some((item) => item.id !== before && item.getURL() === url && !item.isLoading()),
                { url, before }
              )
            )
            .toBe(true)
        } else {
          await bar.getByRole('button', { name: pt ? 'Encerrar acesso' : 'End access' }).click()
        }
        const access = page.getByLabel(pt ? 'Acesso de documentação dos agentes' : 'Agent documentation access')
        await expect(access).not.toBeChecked()
        expect(await drive({ action: 'status' })).toMatchObject({ availability: 'access_required', tabId: null })
        expect((await drive({ action: 'inspect' })).code).toBe('PREVIEW_ACTION_FAILED')
      } finally {
        await app.close()
        close()
      }
    }
  )

test('V01 · reference player in a fresh Chromium context', async () => {
  test.skip(!process.env.OXE_BROWSER_REFERENCE, 'Explicit opt-in for the independent installed browser')
  const browser = await chromium.launch({ channel: process.env.OXE_BROWSER_REFERENCE })
  const { url, close, events } = await fixture()
  try {
    const page = await browser.newPage()
    await page.goto(url)
    const video = page.locator('video').first()
    await video.evaluate((v) => (v as HTMLVideoElement).play())
    await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0.5)
    await video.evaluate((v) => (v as HTMLVideoElement).pause())
    for (const time of points) {
      const rgb = await video.evaluate(async (element, t) => {
        const v = element as HTMLVideoElement
        await new Promise<void>((resolve) => {
          v.addEventListener('seeked', () => resolve(), { once: true })
          v.currentTime = t
        })
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(v, 0, 0)
        return Array.from(ctx.getImageData(10, 10, 1, 1).data)
      }, time)
      expect(rgb[points.indexOf(time)]).toBeGreaterThan(210)
    }
    await expect.poll(() => events.filter((e) => e === '/log/main/seeked').length).toBe(3)
  } finally {
    await browser.close()
    close()
  }
})
