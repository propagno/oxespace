import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState, THREAD_STATES } from './helpers/thread-fixtures'

for (const appearance of ['dark', 'light'] as const) {
  test('Backspace keeps the conversation stable ' + appearance, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90_000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US' })
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await resizeWindow(app, appearance === 'dark' ? 1400 : 940, 850)
      const field = page.locator('textarea[data-thread-composer]:visible')
      await field.focus()
      await page.evaluate(async () => { await document.fonts.ready })
      const read = () => field.evaluate(async el => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const box = el.getBoundingClientRect()
        const timeline = document.querySelector('.thread-timeline')!
        return {
          y: box.y, height: box.height, bottom: timeline.getBoundingClientRect().bottom,
          scrollTop: timeline.scrollTop,
          overflow: el.scrollHeight > el.clientHeight + 1
        }
      })
      const empty = await read()
      const short = 'a mensagem a ser apagada'
      await field.fill(short)
      await field.press('End')
      expect(await read()).toEqual(empty)
      for (let i = 1; i <= short.length; i++) {
        await field.press('Backspace')
        expect(await read(), 'Backspace ' + i).toEqual(empty)
        if (i === 3) await page.screenshot({ path: info.outputPath('input.png') })
      }
      await expect(field).toHaveValue('')
      await expect(field).toBeFocused()

      const wrapped = 'bloco '.repeat(65)
      await field.fill(wrapped)
      const grown = await read()
      expect(grown.height).toBeGreaterThan(empty.height)
      for (let i = 1; i <= 3; i++) {
        await field.press('Backspace')
        await expect(field).toHaveValue(wrapped.slice(0, -i))
        expect((await read()).height).toBeGreaterThan(empty.height)
      }
      await field.fill('ok')
      expect(await read()).toEqual(empty)
      await field.fill('bloco '.repeat(320))
      expect((await read()).overflow).toBe(true)
      await field.fill('um\ndois\ntrês\nquatro')
      expect((await read()).height).toBeGreaterThan(empty.height)
      await field.press('ControlOrMeta+a')
      await field.press('Backspace')
      await expect(field).toHaveValue('')
      expect(await read()).toEqual(empty)

      // A longer conversation must also stay put when reading earlier messages.
      await setThreadState(app, workspaceRoot, 'anatomy')
      const timeline = page.locator('.thread-timeline')
      await expect(page.getByTestId('thread-dock-changes')).toBeVisible()
      await field.fill('abc')
      await timeline.press('End')
      await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeGreaterThan(400)
      await field.focus()
      // Synthetic scrollTop assignments do not cancel follow mode. Scroll as a reader would.
      await timeline.hover({ position: { x: 12, y: 100 } })
      const end = await timeline.evaluate(el => el.scrollTop)
      const settled = await timeline.evaluateHandle(el => {
        const done = new Promise<void>(resolve => el.addEventListener('scrollend', () => resolve(), { once: true }))
        return () => done
      })
      await page.mouse.wheel(0, -Math.floor(end / 2))
      await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeLessThan(end - 150)
      await settled.evaluate(done => done())
      await settled.dispose()
      const reading = await read()
      expect(reading.scrollTop).toBeGreaterThan(0)
      expect(reading.scrollTop).toBeLessThan(end - 150)
      for (let i = 0; i < 3; i++) {
        await field.press('Backspace')
        expect(await read()).toEqual(reading)
      }
      await expect(field).toHaveValue('')
      const state = THREAD_STATES.anatomy
      const previous = typeof state.events === 'function' ? state.events({ root: workspaceRoot }) : state.events
      for (const text of ['Streaming first part', 'Streaming first part and another paragraph']) {
        await app.evaluate((_electron, payload) => {
          ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
        }, {
          title: state.title, status: 'running', turnFiles: state.turnFiles,
          turns: [...(state.turns ?? []), { id: 'anatomy-t3', sequence: 3, status: 'running' }],
          events: [...previous, { type: 'message', id: 'q3', role: 'user', text: 'Continue' },
            { type: 'message', id: 'a3', role: 'assistant', text }]
        })
        await expect(timeline).toContainText(text)
        expect(Math.abs((await read()).scrollTop - reading.scrollTop)).toBeLessThanOrEqual(1)
      }
    } finally { await app.close() }
  })
}
