import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { launchReal, openRepo, quitReal, realProfile } from './acceptance/real-app'
import { launchForPerf, packagedExecutable } from './helpers/perf-launch'
import { togglePanel } from './helpers/panels'

test('X7 · native Browser visibility transitions', async () => {
  test.skip(process.env.OXE_BROWSER_STRESS !== '1', 'Run explicitly on a quiet desktop')
  const cycles = Number(process.env.OXE_BROWSER_STRESS_CYCLES ?? 250)
  if (!Number.isSafeInteger(cycles) || cycles < 1 || cycles > 10000) throw Error('Invalid cycle count')
  test.setTimeout(60000 + cycles * 1500)
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      req.url === '/widget'
        ? '<script>location.hash="child"; parent.postMessage("child-ready",location.origin)</script>'
        : '<script>onmessage=e=>{if(e.data==="child-ready")document.title="Widget ready"}</script><iframe src="/widget"></iframe>'
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address?.port}/`
  const profile = realProfile('browser-frame', {
    OXESPACE_LOCALE: 'en-US',
    ...(process.env.OXESPACE_BROWSER_AUTOMATION === undefined
      ? {}
      : { OXESPACE_BROWSER_AUTOMATION: process.env.OXESPACE_BROWSER_AUTOMATION })
  })
  const launched = await (
    packagedExecutable()
      ? launchForPerf(profile.env).then(async (app) => ({ app, page: await app.firstWindow() }))
      : launchReal(profile)
  ).catch((error) => {
    server.close()
    throw error
  })
  const { app, page } = launched
  try {
    await openRepo(page, profile.repo)
    await togglePanel(page, 'Browser')
    const input = page.locator('.web-preview-address-input')
    await input.fill(url)
    await input.press('Enter')
    const ownerKey = (await page.locator('.web-preview-panel').getAttribute('data-browser-owner'))!
    const active = () =>
      page.evaluate(async (key) => {
        const session = await window.oxe.browserPreview!.session({ ownerKey: key, action: 'open' })
        return session.tabs.find((tab) => tab.id === session.activeTabId)
      }, ownerKey)
    await expect.poll(active).toMatchObject({ title: 'Widget ready', url })
    await expect(input).toHaveValue(url)
    await app.evaluate(
      ({ webContents }, base) =>
        webContents
          .getAllWebContents()
          .find((view) => view.getURL() === base)!
          .executeJavaScript('location.hash="inbox"'),
      url
    )
    await expect(input).toHaveValue(url + '#inbox')
    // A renderer screenshot alone cannot detect a native child covering the next chat.
    const visible = () =>
      app.evaluate(
        ({ BrowserWindow, WebContentsView }, base) =>
          BrowserWindow.getAllWindows()
            .flatMap((win) => win.contentView.children)
            .some(
              (view) =>
                view instanceof WebContentsView && view.webContents.getURL().startsWith(base) && view.getVisible()
            ),
        url
      )
    await expect.poll(visible).toBe(true)
    const views = page.getByRole('tablist', { name: 'Application view' })

    const stats: Record<string, number[]> = { chat: [], code: [], modal: [], restore: [] }
    await page.evaluate(() => {
      document.addEventListener(
        'pointerdown',
        () => {
          document.documentElement.dataset.qaPointer = String(Date.now())
        },
        true
      )
    })
    stats.chatFromPointer = []
    stats.codeFromPointer = []
    const check = async (key: string, expected: boolean, start: number) => {
      await expect.poll(visible, { intervals: [8, 12, 16, 20], timeout: 3000 }).toBe(expected)
      stats[key].push(Math.round(performance.now() - start))
      if (key === 'chat' || key === 'code') {
        const observed = Date.now()
        const pointer = await page.evaluate(() => Number(document.documentElement.dataset.qaPointer))
        expect(pointer).toBeGreaterThan(0)
        stats[key + 'FromPointer'].push(observed - pointer)
      }
    }
    await page.evaluate(() => {
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      menu.id = 'qa-menu'
      menu.style.cssText = 'position:fixed;inset:0'
      document.body.append(menu)
    })
    await expect.poll(visible).toBe(false)
    await page.evaluate(() => {
      document.querySelector('#qa-menu')!.remove()
    })
    await expect.poll(visible).toBe(true)
    for (let i = 0; i < cycles; i++) {
      let t = performance.now()
      await views.getByRole('tab', { name: 'Chat', exact: true }).click()
      await check('chat', false, t)
      t = performance.now()
      await views.getByRole('tab', { name: 'Code', exact: true }).click()
      await check('code', true, t)
      await expect(input).toHaveValue(url + '#inbox')
      t = performance.now()
      await page.evaluate(() => {
        const d = document.createElement('dialog')
        d.id = 'qa'
        d.textContent = 'Review request'
        document.body.append(d)
        d.showModal()
      })
      await check('modal', false, t)
      t = performance.now()
      await page.evaluate(() => document.querySelector('dialog#qa')!.remove())
      await check('restore', true, t)
    }
    const summary = Object.fromEntries(
      Object.entries(stats).map(([k, v]) => [
        k,
        { n: v.length, p95: [...v].sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1], max: Math.max(...v) }
      ])
    )
    console.log('[stress]', JSON.stringify(summary))
    writeFileSync(test.info().outputPath('visibility.json'), JSON.stringify({ summary, stats }))
    await test
      .info()
      .attach('visibility.json', { body: JSON.stringify({ summary, stats }), contentType: 'application/json' })
  } finally {
    server.close()
    if (packagedExecutable()) await app.close()
    else await quitReal(app)
  }
})
