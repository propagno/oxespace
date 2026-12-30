import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchApp, resizeWindow } from './helpers/launch'

test('W15 · native Windows title bar preserves the app across window commands', async ({ browserName }, info) => {
  test.skip(process.platform !== 'win32', 'Windows caption controls')
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page } = await launchApp({ realClock: true })
  try {
    await resizeWindow(app, 1000, 740)
    const bar = page.locator('.workbench-titlebar')
    await expect(bar).toBeVisible()
    const state = () => app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return { id: win.id, minimized: win.isMinimized(), maximized: win.isMaximized(), bounds: win.getBounds() }
    })
    const initial = await state()
    const region = await bar.evaluate(el => {
      const overlay = (navigator as Navigator & { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
      const { x, width, height } = overlay.getTitlebarAreaRect()
      const right = [...el.querySelectorAll('button')].map(btn => btn.getBoundingClientRect().right)
      return { available: x + width, height, right: Math.max(...right), window: innerWidth, drag: getComputedStyle(el).getPropertyValue('-webkit-app-region') }
    })
    expect(region.drag).toBe('drag')
    expect(region.height).toBeGreaterThan(0)
    expect(region.available).toBeLessThan(region.window)
    expect(region.right).toBeLessThanOrEqual(region.available)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize())
    await expect.poll(state).toMatchObject({ id: initial.id, maximized: true })
    const maximized = await state()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize())
    await expect.poll(state).toMatchObject({ maximized: false, bounds: initial.bounds })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
    await expect.poll(state).toMatchObject({ minimized: true })
    const minimized = await state()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
    await expect.poll(state).toEqual(initial)
    await expect(bar).toBeVisible()
    writeFileSync(info.outputPath('windows.json'), JSON.stringify({ initial, region, maximized, minimized, restored: await state() }))
  } finally { await app.close() }
  expect(page.isClosed()).toBe(true)
})
