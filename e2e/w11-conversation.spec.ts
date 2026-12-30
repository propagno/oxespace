import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

test('W11 · context, local sharing and returning to a message during another turn', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'en-US', density: 'compact' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1260, 860)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const field = page.locator('.thread-composer-shell:visible textarea:visible')
    const trigger = page.locator('.thread-context-trigger:visible')
    await field.fill('Keep my draft')
    await trigger.press('Enter')
    await expect(page.getByRole('menuitem', { name: /Attach image/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()

    const publish = async (value: string) => app.evaluate((_ctx, text) => {
      const restricted = { enabled: true, implemented: true, availability: 'supported', authorized: false }
      const extra = { capabilities: { features: { attachments: restricted, mcp: restricted, projectChanges: restricted } } }
      const events = [
        { id: 'p1', type: 'message', role: 'user', text: 'Read this', attachments: [
          { id: 'fixture-only', name: 'example.png', bytes: 42, mimeType: 'image/png' }
        ] },
        { id: 'a1', type: 'message', role: 'assistant', text: 'Completed answer', phase: 'final' },
        { type: 'completed', status: 'completed' },
        { id: 'p2', type: 'message', role: 'user', text: 'Continue' },
        { id: 'a2', type: 'message', role: 'assistant', text }
      ]
      ;(globalThis as unknown as { applyThreadState: (state: unknown) => void })
        .applyThreadState({ title: 'Context audit', status: 'running', events, extra })
    }, value)
    await publish('Streaming one')
    const timeline = page.locator('.thread-timeline:visible')
    await expect(timeline).toContainText('Streaming one')
    await trigger.press('Enter')
    const menu = page.getByRole('menu')
    await expect(menu.getByRole('menuitem', { name: /Mention a file/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /Attach image|Git diff|MCP|^Tools$/i })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('restricted.png') })
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    const share = timeline.locator('[data-action="share"]')
    await expect(share).toHaveCount(1)
    await share.press('Enter')
    const preview = page.getByRole('textbox', { name: 'Text to share' })
    await expect(preview).toHaveValue('Completed answer')
    await preview.fill('Redacted')
    await publish('Streaming two')
    await expect(timeline).toContainText('Streaming two')
    await expect(preview).toHaveValue('Redacted')
    await page.screenshot({ path: info.outputPath('share.png') })
    await page.keyboard.press('Escape')
    await expect(share).toBeFocused()
    await expect(timeline).toContainText('Completed answer')

    const attachment = timeline.getByRole('button', { name: 'example.png', exact: true })
    await attachment.focus()
    const top = await timeline.evaluate(el => el.scrollTop)
    await attachment.press('Enter')
    const media = page.getByTestId('media-lightbox')
    await expect(media).toBeVisible()
    await expect.poll(() => media.evaluate(node => node.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(media).toBeHidden()
    await expect(attachment).toBeFocused()
    await expect.poll(async () => Math.abs(await timeline.evaluate(el => el.scrollTop) - top)).toBeLessThanOrEqual(1)
    await expect(field).toHaveValue('Keep my draft')
    expect(await app.evaluate(() => (globalThis as unknown as { e2eThreadSends: string[] }).e2eThreadSends)).toEqual(['Start'])
  } finally { await app.close() }
})
