import { expect, test } from '@playwright/test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { killApp, launchApp } from './helpers/perf-harness'

test('loopback preview embeds a child frame while retaining its script restrictions', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/html',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'; script-src 'none'"
    })
    response.end('<p>preview</p><script>document.querySelector("p").textContent="unexpected"</script><span>loaded</span>')
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing preview listener')
    const { page, app, pid } = await launchApp({ mockNative: false })
    try {
      await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
      await page.evaluate(port => {
        const frame = document.createElement('iframe')
        frame.id = 'preview-fixture'
        frame.src = 'http://127.0.0.1:' + port + '/'
        document.body.append(frame)
      }, address.port)
      const preview = page.frameLocator('#preview-fixture')
      await expect(preview.locator('span')).toHaveText('loaded')
      await expect(preview.locator('p')).toHaveText('preview')
    } finally {
      await killApp(app, pid)
    }
  } finally {
    server.close()
  }
})
