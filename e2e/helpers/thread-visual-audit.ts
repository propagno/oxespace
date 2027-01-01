import { expect, type Locator, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export async function checkRunningCommand(liveActivity: Locator): Promise<void> {
  await expect(liveActivity).toContainText('Running command')
  await expect(liveActivity.getByLabel(/^Step elapsed /)).toBeVisible()
  await expect(liveActivity.getByLabel(/^Turn elapsed /)).toContainText('Turn ·')
  expect(await liveActivity.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
}

export async function checkUsageFailureCard(page: Page): Promise<void> {
  const failureCard = page.locator('.thread-failure-card')
  await expect(failureCard.getByText('Usage allowance exhausted', { exact: true })).toBeVisible()
  await failureCard.locator('summary').filter({ hasText: /^Technical details$/ }).click()
  await expect(failureCard.getByLabel('Technical details', { exact: true })).toContainText('hit the session usage limit')
  await expect(failureCard.getByText(/^Session · 5 hours · 100% used · Resets in (59m|60m|1h)$/)).toBeVisible()
  await expect(failureCard.locator('.thread-usage-window time')).toHaveCount(2)
  await failureCard.getByRole('button', { name: 'Refresh usage', exact: true }).click()
  await expect(failureCard.getByText(/^Weekly · 72% used · Resets in (23h|24h)$/)).toBeVisible()
  for (const width of [900, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(failureCard.getByRole('button', { name: 'Refresh usage', exact: true })).toBeVisible()
    expect(await failureCard.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: `test-results/thread-failure-usage-${width}.png` })
  }
  await failureCard.locator(':scope > summary').click()
  await expect(failureCard).not.toHaveAttribute('open')
}

/** Optional measurements at existing visual checkpoints; no provider inference. */
export async function recordThreadVisualAudit(page: Page, checkpoint: string): Promise<void> {
  const output = process.env.OXESPACE_VISUAL_AUDIT_OUTPUT
  if (!output) return
  const metrics = await page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && s.visibility !== 'hidden' && s.display !== 'none'
    }
    const foreground = document.querySelector('[role="dialog"]') ?? document.body
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    const rgb = (value: string) => {
      const components = value.match(/[\d.]+/g)?.map(Number) ?? []
      if (value.startsWith('color(srgb ')) return components.map((number, index) => index < 3 ? number * 255 : number)
      return value.startsWith('rgb') ? components : []
    }
    const luminance = (c: number[]) => c.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
    const contrast: Array<{ text: string; ratio: number; fontSize: string; color: string; background: string }> = []
    for (const el of foreground.querySelectorAll('p,small,label,button,span,h1,h2,h3')) {
      if (!visible(el) || !el.textContent?.trim() || el.children.length || el.closest('[disabled]')) continue
      const style = getComputedStyle(el), color = rgb(style.color)
      let node: Element | null = el, background = ''
      // Only opaque text on an opaque ancestor is measured. Layered alpha needs manual review.
      while (node) { const value = getComputedStyle(node).backgroundColor, components = rgb(value); if (components.length === 3 || components[3] === 1) { background = value; break }; if (components[3] > 0) break; node = node.parentElement }
      if (!background || color.length < 3 || color.length === 4 && color[3] !== 1) continue
      const a = luminance(color), b = luminance(rgb(background)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
      const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && parseInt(style.fontWeight) >= 700
      if (ratio < (large ? 3 : 4.5)) contrast.push({ text: el.textContent.trim().slice(0, 70), ratio: Math.round(ratio * 100) / 100, fontSize: style.fontSize, color: style.color, background })
    }
    const controls = [...foreground.querySelectorAll('button,input,select,[role="separator"]')].filter(visible).map(el => ({ name: el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent?.trim().slice(0, 70), tag: el.tagName, ...box(el), disabled: el.hasAttribute('disabled') }))
    return { viewport: { width: innerWidth, height: innerHeight }, theme: document.documentElement.dataset.theme, pageOverflow: document.documentElement.scrollWidth > innerWidth,
      geometry: Object.fromEntries(['.thread-heading','.thread-timeline','.thread-composer','.thread-workbench','.thread-navigation-item','[role="dialog"]'].map(selector => { const el = document.querySelector(selector); return [selector, el ? box(el) : null] })),
      smallControls: controls.filter(c => !c.disabled && (c.width < 28 || c.height < 28)), unnamedControlCandidates: controls.filter(c => !c.name), contrastCandidates: contrast.slice(0, 40),
      nativeSelects: [...foreground.querySelectorAll('select')].filter(visible).map(el => ({ label: el.getAttribute('aria-label'), ...box(el) })), mountedRows: document.querySelectorAll('.thread-virtual-row').length }
  })
  mkdirSync(dirname(output), { recursive: true })
  appendFileSync(output, JSON.stringify({ checkpoint, ...metrics }) + '\n')
}

export async function checkComposerLayout(page: Page, message: Locator): Promise<void> {
  const wideGeometry = await page.evaluate(() => {
    const view = document.querySelector('.thread-view')!.getBoundingClientRect()
    const column = document.querySelector('.thread-reading-column')!
    const reading = column.getBoundingClientRect()
    const padding = getComputedStyle(column)
    const composer = document.querySelector('.thread-composer-column')!.getBoundingClientRect()
    return {
      // The column's content box: what messages, cards and code are laid out in.
      leftOffset: reading.left + parseFloat(padding.paddingLeft) - composer.left,
      rightOffset: reading.right - parseFloat(padding.paddingRight) - composer.right,
      readingWidth: reading.width - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight),
      composerWidth: composer.width,
      viewWidth: view.width,
      readingCenterDelta: Math.abs((reading.left + reading.width / 2) - (view.left + view.width / 2)),
      composerCenterDelta: Math.abs((composer.left + composer.width / 2) - (view.left + view.width / 2))
    }
  })
  expect(Math.abs(wideGeometry.leftOffset)).toBeLessThanOrEqual(1)
  expect(Math.abs(wideGeometry.rightOffset)).toBeLessThanOrEqual(1)
  expect(Math.abs(wideGeometry.readingWidth - wideGeometry.composerWidth)).toBeLessThanOrEqual(1)
  expect(Math.abs(wideGeometry.composerWidth - 860)).toBeLessThanOrEqual(1)
  expect(wideGeometry.viewWidth).toBeGreaterThan(wideGeometry.readingWidth)
  // The timeline reserves an 8px scrollbar gutter, so its visual center may
  // differ by half that gutter while remaining aligned with the composer.
  expect(wideGeometry.readingCenterDelta).toBeLessThanOrEqual(5)
  expect(wideGeometry.composerCenterDelta).toBeLessThanOrEqual(5)
  await page.screenshot({ path: 'test-results/thread-wide-layout-1440.png' })
  const inputHeight = (await message.boundingBox())!.height
  await page.getByRole('button', { name: 'Expand message field' }).press('Enter')
  await expect(message).toBeFocused()
  await expect(message).toHaveValue('Unsent draft')
  await expect.poll(async () => (await message.boundingBox())!.height).toBeGreaterThan(inputHeight)
  await page.getByRole('button', { name: 'Collapse message field' }).press('Space')
  await expect(message).toBeFocused()
  await expect(message).toHaveValue('Unsent draft')
  await expect.poll(async () => (await message.boundingBox())!.height).toBe(inputHeight)
}

export async function checkCompactConversationDrafts(page: Page): Promise<void> {
  const splitView = page.getByRole('group', { name: 'Side-by-side conversations' }).and(page.locator('.thread-grid'))
  await expect(splitView).toBeVisible()
  const paneSwitch = splitView.locator('.thread-compact-switch')
  await expect(paneSwitch).toBeVisible()
  await expect(page.getByRole('button', { name: /^Unread conversation History conversation 69/ })).toHaveCount(0)
  const cells = page.locator('.thread-cell')
  await expect(cells).toHaveCount(2)
  await paneSwitch.getByRole('button').last().click()
  await cells.nth(1).getByRole('textbox').fill('Independent draft')
  await paneSwitch.getByRole('button').first().click()
  await expect(cells.first().getByRole('textbox')).toHaveValue('Unsent draft')
  await paneSwitch.getByRole('button').last().click()
  await expect(cells.nth(1).getByRole('textbox')).toHaveValue('Independent draft')
}
