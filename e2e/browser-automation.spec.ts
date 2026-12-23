import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { _electron as electron, chromium, expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PreviewAutomation } from '../electron/main/services/browser-preview/preview-automation'
import { setAppearance } from './helpers/launch'
import { togglePanel } from './helpers/panels'

const points = [2, 12.5, 27]
const player = `<!doctype html><meta charset="utf-8"><title>Review fixture</title>
<style>body{margin:0;background:#132236;color:white;font:15px system-ui} video{display:block;width:100%;max-width:320px}h2,p{margin:12px}</style>
<video muted playsinline aria-label="Montagem" src="/timing.mp4"></video>
<h2>Revisão de montagem</h2><p>30 s · 30 fps</p>
<select aria-label="Idioma"><option value="en">English</option><option value="pt">Português</option></select>
<div id="host"></div><video style="margin-top:1800px" muted src="/timing.mp4"></video>
<script>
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
      test.setTimeout(120000)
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
        await expect.poll(async () => (await drive({ action: 'status' })).capabilities).toContain('mediaSeek')
        await expect.poll(async () => (await drive({ action: 'status' })).loading).toBe(false)
        expect((await drive({ action: 'status' })).capabilities).toHaveLength(10)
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
        const select = snapshot.elements.find((el: { label: string }) => el.label === 'Idioma').ref
        const pending = invoke('selectOption', { ref: select, option: 'pt' })
        const dialog = page.getByTestId('approval-dialog')
        await dialog.locator('[data-intent="allow"]').click({ timeout: 8000 })
        expect((await pending).state).toBe('verified')
        await expect(dialog).toHaveCount(0)
        writeFileSync(info.outputPath('review.json'), JSON.stringify({ events, report }, null, 2))
        const mode = page.getByRole('combobox', { name: pt ? 'Controle do agente' : 'Agent control' })
        await expect(mode).toHaveValue('autonomous')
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
        expect(waiting.state).toBe('pending')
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
