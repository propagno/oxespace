import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { launchReal, openRepo, quitReal, realProfile } from './acceptance/real-app'
import { togglePanel } from './helpers/panels'

test('Browser keeps iframe history changes out of the tab and follows top-level history', async () => {
  test.setTimeout(90_000)
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(req.url === '/widget'
      ? '<script>location.hash="child"; parent.postMessage("child-ready",location.origin)</script>'
      : '<script>onmessage=e=>{if(e.data==="child-ready")document.title="Widget ready"}</script><iframe src="/widget"></iframe>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address?.port}/`
  const profile = realProfile('browser-frame', { OXESPACE_LOCALE: 'en-US' })
  const { app, page } = await launchReal(profile)
  try {
    await openRepo(page, profile.repo)
    await togglePanel(page, 'Browser')
    const input = page.locator('.web-preview-address-input')
    await input.fill(url)
    await input.press('Enter')
    const ownerKey = (await page.locator('.web-preview-panel').getAttribute('data-browser-owner'))!
    const active = () => page.evaluate(async key => {
      const session = await window.oxe.browserPreview!.session({ ownerKey: key, action: 'open' })
      return session.tabs.find(tab => tab.id === session.activeTabId)
    }, ownerKey)
    await expect.poll(active).toMatchObject({ title: 'Widget ready', url })
    await expect(input).toHaveValue(url)
    await app.evaluate(({ webContents }, base) => webContents.getAllWebContents()
      .find(view => view.getURL() === base)!.executeJavaScript('location.hash="inbox"'), url)
    await expect(input).toHaveValue(url + '#inbox')
    await expect.poll(active).toMatchObject({ url: url + '#inbox' })
  } finally {
    await quitReal(app)
    server.close()
  }
})
