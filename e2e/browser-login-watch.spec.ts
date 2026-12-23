import { expect, test, type Page } from '@playwright/test'
import { loginWatch, stopLoginWatch } from '../electron/main/services/browser-preview/session-login'

test.skip(!process.env.OXE_BROWSER_REFERENCE, 'Opt in to the independent Chromium reference browser')
test.use({ channel: process.env.OXE_BROWSER_REFERENCE })

async function detector(page: Page, initial: string) {
  await page.setContent(initial)
  const cdp = await page.context().newCDPSession(page)
  const { frameTree } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'login-test'
  })
  async function evaluate(expression: string) {
    const reply = await cdp.send('Runtime.evaluate', {
      expression, contextId: executionContextId, returnByValue: true, awaitPromise: true
    })
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
    return reply.result.value as unknown
  }
  await evaluate('globalThis.answer = ' + loginWatch + '; true')
  return {
    result: () => evaluate('globalThis.answer'),
    stop: () => evaluate(stopLoginWatch),
    pending: () => evaluate('typeof globalThis.__oxeStopLogin === "function"')
  }
}

test('detects a visible password field without returning its text', async ({ page }) => {
  const watch = await detector(page, '<input type="password" value="synthetic-fixture">')
  expect(await watch.result()).toBe(true)
  expect(await watch.pending()).toBe(false)
})

test('a SPA can reveal MFA without loading another document', async ({ page }) => {
  const watch = await detector(page, '<section hidden><input autocomplete="section-test one-time-code"></section>')
  expect(await watch.pending()).toBe(true)
  await page.locator('section').evaluate(node => node.removeAttribute('hidden'))
  expect(await watch.result()).toBe(true)
})

test('detects a dynamically inserted login, including a near-continuous stream of other updates', async ({ page }) => {
  const watch = await detector(page, '<main></main>')
  await page.evaluate(() => {
    const main = document.querySelector('main')!
    main.insertAdjacentHTML('beforeend', '<input type="password">')
    const id = setInterval(() => main.append('x'), 10)
    setTimeout(() => clearInterval(id), 800)
  })
  expect(await watch.result()).toBe(true)
})

test('an OTP field gaining focus inside an open shadow root requests human control', async ({ page }) => {
  const watch = await detector(page, '<main></main>')
  await page.evaluate(() => {
    const root = document.querySelector('main')!.attachShadow({ mode: 'open' })
    root.innerHTML = '<input autocomplete="one-time-code">'
    root.querySelector('input')!.focus()
  })
  expect(await watch.result()).toBe(true)
})

test('normal inputs and hidden credentials keep access until explicitly stopped', async ({ page }) => {
  const watch = await detector(page, '<input type="password" style="visibility:hidden"><input type="search">')
  await page.locator('input[type="search"]').fill('synthetic query')
  expect(await watch.pending()).toBe(true)
  await watch.stop()
  expect(await watch.result()).toBe(false)
  expect(await watch.pending()).toBe(false)
})

test('closing the page releases the monitor without a login signal', async ({ page }) => {
  const watch = await detector(page, '<main></main>')
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
  expect(await watch.result()).toBe(false)
})
