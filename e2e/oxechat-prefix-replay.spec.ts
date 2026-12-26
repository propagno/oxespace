import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

// Reproduce the gap between a three-character first batch and legible Markdown.
// The two clocks below are both in the renderer. Never collect actual conversation text.
test('distinguishes the first IPC batch from the first readable response frame', async () => {
  test.skip(process.env.OXE_CHAT_BENCH !== '1', 'Opt-in Electron replay')
  test.setTimeout(90_000)
  const { app, page, workspaceRoot } = await launchApp({ realClock: true })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    await page.locator('.thread-message-assistant').first().waitFor()
    await page.bringToFront()
    for (const [index, prefix] of ['Oi!', '   ', '###'].entries()) {
      const id = 'prefix-' + index
      const marker = 'Response' + index
      await app.evaluate((_, { id }) => {
        const g = globalThis as unknown as { applyThreadState: (state: unknown) => void }
        g.applyThreadState({ status: 'running', title: 'Replay', events: [
          { type: 'message', role: 'user', id: 'user-' + id, text: id }
        ] })
      }, { id })
      await expect(page.locator('.thread-message-user').last()).toContainText(id)
      await expect(page.locator('.thread-message-assistant')).toHaveCount(0)
      const probe = await page.evaluateHandle(({ id, marker }) => {
        const times: number[] = []
        const offsets: number[] = []
        let rawHeading = false
        let first = 0
        let end = 0
        const stop = window.oxe.thread!.onStream!(event => {
          for (const chunk of event.chunks) if (chunk.id === id) {
            times.push(performance.now())
            offsets.push(chunk.at)
          }
        })
        const start = performance.now()
        const result = new Promise<{ times: number[]; offsets: number[]; rawHeading: boolean; first: number; end: number }>(resolve => {
          function read() {
            const row = document.querySelector('.thread-message-assistant')
            const rect = row?.getBoundingClientRect()
            const now = performance.now()
            if (rect && rect.width && rect.bottom > 0 && rect.top < innerHeight) {
              const text = row?.textContent ?? ''
              if (text.includes('###')) rawHeading = true
              if (text.includes('Oi!') || text.includes(marker)) first ||= now
              if (text.includes(marker)) end = now
            }
            if ((!end || times.length < 2) && now - start < 5000) requestAnimationFrame(read)
            else { stop(); resolve({ times, offsets, rawHeading, first, end }) }
          }
          requestAnimationFrame(read)
        })
        return { result }
      }, { id, marker })
      await app.evaluate(async ({ BrowserWindow }, { id, prefix, marker }) => {
        const g = globalThis as unknown as { applyThreadState: (state: unknown) => void }
        let text = ''
        for (const part of [prefix, ' ' + marker]) {
          if (text) await new Promise(resolve => setTimeout(resolve, 240))
          const chunks = [{ id, at: text.length, text: part }]
          for (const win of BrowserWindow.getAllWindows()) win.webContents.send('thread:stream', { threadId: 'e2e-thread', chunks })
          text += part
          g.applyThreadState({ status: 'running', title: 'Replay', events: [
            { type: 'message', role: 'user', id: 'user-' + id, text: id },
            { type: 'message', role: 'assistant', id, text }
          ] })
        }
      }, { id, prefix, marker })
      const { times, offsets, rawHeading, first, end } = await probe.evaluate(handle => handle.result)
      await probe.dispose()
      expect(times).toHaveLength(2)
      expect(offsets).toEqual([0, prefix.length])
      expect(rawHeading).toBe(false)
      expect(first).toBeGreaterThan(0)
      expect(end).toBeGreaterThanOrEqual(first)
      const answer = page.locator('.thread-message-assistant')
      await expect(answer).toHaveCount(1)
      await expect(answer).toContainText(marker)
      if (index === 0) {
        await expect(answer).toContainText('Oi!')
        expect(first).toBeLessThan(times[1])
      } else {
        expect(first).toBe(end)
        if (index === 2) await expect(answer.getByRole('heading', { level: 3 })).toContainText(marker)
      }
      console.log('[prefix]', JSON.stringify({ index, gapMs: times[1] - times[0],
        firstMs: first - times[0], afterSecondMs: end - times[1] }))
    }
  } finally {
    await app.close()
  }
})
