import { expect, test, type Page } from '@playwright/test'
import { operationScript } from '../electron/main/services/browser-preview/preview-dom'
import type { PreviewRequest } from '../electron/main/services/browser-preview/preview-automation'

test.skip(!process.env.OXE_BROWSER_REFERENCE, 'Opt in to the independent Chromium reference browser')
test.use({ channel: process.env.OXE_BROWSER_REFERENCE })

// Main-world handlers model a reactive page. Drive the actual operation script in a separate world.
async function form(page: Page, html: string) {
  await page.setContent(html)
  const cdp = await page.context().newCDPSession(page)
  const { frameTree } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'form-test'
  })
  const evaluate = async (expression: string) => {
    const reply = await cdp.send('Runtime.evaluate', {
      expression, contextId: executionContextId, returnByValue: true, awaitPromise: true
    })
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
    return reply.result.value as Record<string, unknown>
  }
  await evaluate("globalThis.__oxeBound = {nonce:'form',items:[new WeakRef(document.querySelector('#field'))]};true")
  return async (input: PreviewRequest) => {
    const request = { ...input, ref: 'e1' }
    const probe = await evaluate(operationScript(request, 'form', true))
    return probe.reason ? probe : evaluate(operationScript(request, 'form', false, probe))
  }
}

test('typing appends Unicode text and a checkbox can be toggled without extra clicks', async ({ page }) => {
  const type = await form(page, '<input id="field" type="search" aria-label="Buscar" value="A">')
  expect(await type({ action: 'typeText', text: 'ção 🌵' })).toMatchObject({ typed: true })
  await expect(page.locator('#field')).toHaveValue('Ação 🌵')
  const toggle = await form(page, '<input id="field" type="checkbox" aria-label="Active">')
  expect(await toggle({ action: 'check' })).toMatchObject({ checked: true })
  expect(await toggle({ action: 'check' })).toMatchObject({ checked: true })
  expect(await toggle({ action: 'uncheck' })).toMatchObject({ checked: false })
})

for (const change of ['overlay', 'relabel', 'caret', 'remove', 'deferred'] as const) {
  test('typing stops after an input handler changes the target · ' + change, async ({ page }) => {
    const type = await form(page, '<input id="field" aria-label="Search" type="search">')
    await page.evaluate(change => {
      const field = document.querySelector<HTMLInputElement>('#field')!
      field.addEventListener('input', () => {
        document.body.dataset.value = field.value
        if (change === 'overlay') document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;inset:0"></div>')
        if (change === 'relabel') field.setAttribute('aria-label', 'Senha')
        if (change === 'caret') field.setSelectionRange(0, 0)
        if (change === 'remove') field.remove()
        if (change === 'deferred') queueMicrotask(() => { field.readOnly = true })
      })
    }, change)
    expect(await type({ action: 'typeText', text: change === 'remove' ? 'a' : 'abc' })).toMatchObject({ reason: 'unknown_outcome' })
    await expect(page.locator('body')).toHaveAttribute('data-value', 'a')
  })
}

const select = '<select id="field" aria-label="Idioma"><option value="en">English</option><option value="pt">Português</option></select>'
test('selection emits input then change only if the option changes', async ({ page }) => {
  const choose = await form(page, select)
  await page.evaluate(() => {
    document.body.dataset.events = ''
    for (const type of ['input', 'change']) document.addEventListener(type, () => { document.body.dataset.events += type })
  })
  for (let i = 0; i < 2; i++) expect(await choose({ action: 'selectOption', option: 'pt' })).toMatchObject({ selected: true })
  await expect(page.locator('body')).toHaveAttribute('data-events', 'inputchange')
})

test('a rerender during selection does not send change to the detached control', async ({ page }) => {
  const choose = await form(page, select)
  await page.evaluate(() => {
    const field = document.querySelector('#field')!
    field.addEventListener('input', () => field.replaceWith(field.cloneNode(true)))
    field.addEventListener('change', () => { document.body.dataset.stale = 'yes' })
  })
  expect(await choose({ action: 'selectOption', option: 'pt' })).toMatchObject({ reason: 'unknown_outcome' })
  await expect(page.locator('body')).not.toHaveAttribute('data-stale', 'yes')
})

for (const [option, reason] of [
  ['<option disabled value="pt">Português</option>', 'not_actionable'],
  ['<option value="pt">PT</option><option value="pt">BR</option>', 'ambiguous_target']
]) {
  test('selection rejects invalid options before approval · ' + reason, async ({ page }) => {
    const choose = await form(page, '<select id="field"><option value="en">English</option>' + option + '</select>')
    expect(await choose({ action: 'selectOption', option: 'pt' })).toMatchObject({ reason })
    await expect(page.locator('#field')).toHaveValue('en')
  })
}
