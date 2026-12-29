import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

type TableProbe = {
  applyThreadState: (state: unknown) => void
  extendTable: (count: number, done: boolean) => void
}

for (const profile of [
  { locale: 'en', appearance: 'light', provider: 'codex' },
  { locale: 'pt-BR', appearance: 'dark', provider: 'claude' }
] as const) {
  test('large live table preserves draft and row order · ' + profile.provider, async () => {
    test.skip(process.env.OXE_CHAT_BENCH !== '1', 'Opt-in Electron qualification')
    test.setTimeout(90_000)
    const { app, page, workspaceRoot } = await launchApp({
      locale: profile.locale, appearance: profile.appearance, realClock: true
    })
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await page.locator('.thread-message-assistant').first().waitFor()
      await app.evaluate(({ ipcMain }, provider) => {
        const probe = globalThis as unknown as TableProbe
        ipcMain.removeHandler('thread:send')
        ipcMain.handle('thread:send', (event, threadId: string, text: string) => {
          const id = 'table-answer'
          let previous = ''
          probe.extendTable = (count, done) => {
            const answer = '| Item | Qtd | Estado | Tempo |\n| --- | ---: | --- | ---: |\n' +
              Array.from({ length: count }, (_, i) => '| item-' + i + ' | ' + i + ' | ok | 12 ms |\n').join('')
            event.sender.send('thread:stream', { threadId, chunks: [
              { id, at: previous.length, text: answer.slice(previous.length) }
            ] })
            previous = answer
            probe.applyThreadState({ provider, status: done ? 'idle' : 'running', title: 'Table probe', events: [
              { type: 'message', role: 'user', id: 'table-user', text },
              { type: 'message', role: 'assistant', id, text: answer }
            ] })
          }
          probe.extendTable(50, false)
        })
      }, profile.provider)
      const composer = page.locator('[data-ui="composer"] textarea:visible').last()
      await composer.fill('Table probe')
      await composer.press('Enter')
      const region = page.locator('[data-ui="md-table"]')
      const rows = region.locator('tbody tr')
      await expect(rows).toHaveCount(50)
      await app.evaluate(() => (globalThis as unknown as TableProbe).extendTable(250, false))
      await composer.press('x')
      await expect(composer).toHaveValue('x')
      await expect(rows).toHaveCount(100)
      await app.evaluate(() => (globalThis as unknown as TableProbe).extendTable(500, true))
      await expect(page.locator('[data-ui="md-table-frame"]')).toContainText('500')
      await expect(region).toHaveAttribute('tabindex', '0')
      const more = region.locator('button')
      for (let i = 2; i <= 5; i++) {
        await more.press('Enter')
        await expect(rows).toHaveCount(i * 100)
      }
      await expect(more).toHaveCount(0)
      expect(await rows.evaluateAll(nodes => nodes.map(row => row.querySelector('td')?.textContent)))
        .toEqual(Array.from({ length: 500 }, (_, i) => 'item-' + i))
      await expect(composer).toHaveValue('x')
    } finally { await app.close() }
  })
}
